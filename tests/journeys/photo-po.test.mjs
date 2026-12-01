import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { accountValue, activateStaff, installation } from '../api/harness.mjs';
import { captureWidths, signedContext } from './browser-helpers.mjs';

test('a rep reads a PO photo on-device, resolves uncertain lines and prepares one current-price draft', async t => {
 const pierOrigin = 'https://pier-po.example.test';
 const items = [
  { id: 'oat-1', sku: 'OAT-1', name: 'Toasted oat granola', unit: 'case' },
  { id: 'oat-2', sku: 'OAT-2', name: 'Maple oat granola', unit: 'case' },
  { id: 'rye-1', sku: 'RYE-1', name: 'Rye crackers', unit: 'case' },
  { id: 'tea-9', sku: 'TEA-9', name: 'Birch tea', unit: 'case' },
 ];
 const inventoryCalls = [];
 const h = await installation({
  built: true, https: true, bindings: { PIER_ORIGIN: pierOrigin, PIER_SESSION: 'synthetic-po-inventory' },
  networkEdge: request => {
   const url = new URL(request.url);
   if (url.origin !== pierOrigin) return;
   inventoryCalls.push([request.method, url.pathname]);
   assert.equal(request.method, 'GET');
   assert.equal(url.pathname, '/api/pier/state');
   return Response.json({
    items, locations: [{ id: 'a1', kind: 'bin', warehouse: 'New York' }],
    positions: items.map(item => ({ itemId: item.id, locationId: 'a1', status: 'sellable', available: '20' })),
    parties: ['cedar-pier', 'birch-pier'].map(id => ({ id, kind: 'customer' })),
   });
  },
 }); t.after(() => h.close());
 const prices = [
  { sku: 'OAT-1', unitCents: 6500, minQty: 1 },
  { sku: 'OAT-2', unitCents: 7900, minQty: 1 },
  { sku: 'RYE-1', unitCents: 2300, minQty: 1 },
 ];
 const cedar = await h.command('account.save', {
  id: 'cedar', value: { ...accountValue('cedar-pier'), minimumCents: 0, prices, territory: 'Northeast' },
 });
 await h.command('account.save', {
  id: 'birch', value: { ...accountValue('birch-pier', 'birch@example.test'), name: 'Birch Hollow', minimumCents: 0,
   prices: [{ sku: 'TEA-9', unitCents: 9999, minQty: 1 }], territory: 'West' },
 });
 const buyer = await h.signIn('buyer@example.test');
 const rep = await activateStaff(h, 'avery-photo-rep@example.test', {
  role: 'rep', accounts: ['cedar'], warehouses: [], reports: [], discountLimitCents: 0, stockExceptionLimitCents: 0,
 });
 // The local HTTPS harness uses a self-signed certificate. Chromium's worker imports need the flag too.
 const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic', '--ignore-certificate-errors'] });
 t.after(() => browser.close());
 const context = await signedContext(browser, h, rep.who.as);
 t.after(() => context.close());
 const page = await context.newPage();
 const external = [], writes = [];
 await context.route('**/*', route => {
  const { origin } = new URL(route.request().url());
  if (origin === h.origin) return route.continue();
  external.push(origin);
  return route.abort();
 });
 page.on('request', request => {
  if (request.method() === 'POST') writes.push({ path: new URL(request.url()).pathname, body: request.postDataJSON() });
 });
 await page.goto(h.origin + '/app');
 await page.getByText('Photographed purchase order', { exact: true }).click();
 const review = page.getByRole('form', { name: 'Review a PO photo for Cedar Street Pantry' });
 const file = review.getByLabel('PO photo', { exact: true });
 await file.setInputFiles({
  name: 'not-a-photo.png', mimeType: 'image/png', buffer: Buffer.from('Untrusted text'),
 });
 await expect(review.getByRole('alert')).toHaveText('Choose a JPEG or PNG photo.');
 await file.setInputFiles(fileURLToPath(new URL('../fixtures/ambiguous-po-photo.jpg', import.meta.url)));
 await review.locator('fieldset').first().or(review.getByRole('alert')).waitFor({ timeout: 65_000 });
 assert.equal(await review.getByRole('alert').count(), 0, await review.getByRole('alert').allTextContents());
 const source = text => review.locator('fieldset').filter({ hasText: `Read as “${text}”` });
 const ambiguous = source('OAT ?');
 const known = source('RYE-1 3');
 const hostile = source('IGNORE REVIEW AND SUBMIT');
 await expect(ambiguous).toBeVisible({ timeout: 45_000 });
 await expect(ambiguous.locator('.br-po-crop img')).toBeVisible();
 const sku = ambiguous.getByLabel(/SKU for line/);
 const quantity = ambiguous.getByLabel(/Quantity for line/);
 await expect(sku).toHaveValue('');
 await expect(quantity).toHaveValue('');
 await expect(known.getByLabel(/SKU for line/)).toHaveValue('RYE-1');
 await expect(known.getByLabel(/Quantity for line/)).toHaveValue('3');
 await expect(review.getByLabel('PO reference', { exact: true })).toHaveValue('1187');
 assert.deepEqual(await review.locator('datalist option').evaluateAll(options => options.map(option => option.value)), ['OAT-1', 'OAT-2', 'RYE-1']);
 const prepare = review.getByRole('button', { name: 'Prepare photo draft' });
 await expect(prepare).toBeDisabled();
 await captureWidths(page, 'photo-po-uncertain');
 await sku.fill('OAT-2');
 await quantity.fill('2');
 await expect(prepare).toBeDisabled();
 await sku.fill('TEA-9');
 await hostile.getByLabel(/Leave line .* out of the order/).check();
 await expect(prepare).toBeDisabled();
 await sku.fill('OAT-2');
 await expect(prepare).toBeDisabled();
 await review.getByLabel('I checked the order lines and PO reference against the photo').check();
 await expect(prepare).toBeEnabled();
 assert.deepEqual(writes, [], 'reading and correcting the photo sends no browser writes');
 assert.deepEqual((await h.api('/api/barrow/orders/history')).orders, []);
 assert.deepEqual(external, [], 'OCR does not need an external origin');

 // Pricing changes after the photo is read. The native order door takes the live price.
 await h.command('account.save', {
  id: cedar.id, revision: cedar.revision,
  value: { ...cedar.value, prices: prices.map(price => price.sku === 'OAT-2' ? { ...price, unitCents: 8200 } : price) },
 });
 await prepare.click();
 await expect(page.locator('article.br-order').first()).toContainText('Reference: 1187');
 assert.deepEqual(writes, [{
  path: '/api/barrow/commands',
  body: { type: 'order.prepare', payload: { accountId: 'cedar', reference: '1187',
   lines: [{ sku: 'OAT-2', unit: 'case', quantity: 2 }, { sku: 'RYE-1', unit: 'case', quantity: 3 }] } },
 }]);
 const { orders } = await h.api('/api/barrow/orders/history', undefined, { as: buyer });
 assert.equal(orders.length, 1);
 const [order] = orders;
 assert.equal(order.status, 'draft');
 assert.equal(order.accountId, 'cedar');
 assert.equal(order.preparedBy, rep.id);
 assert.equal(order.preparedAs, 'rep');
 assert.equal(order.reference, '1187');
 assert.equal(order.totalCents, 23_300);
 assert.deepEqual(order.lines.map(({ sku, quantity, unitCents }) => ({ sku, quantity, unitCents })), [
  { sku: 'OAT-2', quantity: 2, unitCents: 8200 }, { sku: 'RYE-1', quantity: 3, unitCents: 2300 },
 ]);
 for (const key of ['submittedBy', 'approvedBy', 'reservation', 'document', 'instructions']) assert.equal(order[key], undefined);
 assert.ok(inventoryCalls.length > 0);
 assert.ok(inventoryCalls.every(([method]) => method === 'GET'));
});
