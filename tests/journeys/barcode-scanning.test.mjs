import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { accountValue, activateStaff, installation, stock } from '../api/harness.mjs';
import pierEdge from '../agent-door/pier-edge.mjs';
import { signedContext } from './browser-helpers.mjs';

const smallCode = '012345678905';
const mediumCode = 'synthetic-barrow-blue-m';
const unlistedCode = '036000291452';
const unknownCode = '042100005264';
const notFound = 'Code not found. Search by SKU or style instead.';

// Encode the sample UPC-A digits with quiet zones in the test camera frames.
function bars(code) {
 const left = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
 const right = left.map(pattern => pattern.replace(/[01]/g, bit => bit === '1' ? '0' : '1'));
 return `101${[...code.slice(0, 6)].map(digit => left[digit]).join('')}01010${[...code.slice(6)].map(digit => right[digit]).join('')}101`;
}

async function launchBrowser(t) {
 const browser = await chromium.launch({ headless: true, ...(process.env.BARROW_CHROMIUM_EXECUTABLE ? { executablePath: process.env.BARROW_CHROMIUM_EXECUTABLE } : {}), args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'] });
 t.after(() => browser.close());
 return browser;
}

const search = page => page.getByRole('textbox', { name: 'Scan or type SKU', exact: true });
const scanner = page => page.getByRole('textbox', { name: 'Scan barcode to add', exact: true });
async function scan(page, code) {
 await scanner(page).pressSequentially(code);
 await scanner(page).press('Enter');
}

async function tagCamera(page) {
 // Feed pixels through MediaStream; the production decoder reads the frames.
 await page.addInitScript(() => {
  const canvas = document.createElement('canvas');
  canvas.width = 640; canvas.height = 360;
  const context = canvas.getContext('2d');
  window.drawTag = pattern => {
   context.fillStyle = '#fff'; context.fillRect(0, 0, 640, 360);
   context.fillStyle = '#000';
   for (let index = 0; index < pattern.length; index++) if (pattern[index] === '1') context.fillRect(130 + index * 4, 95, 4, 170);
  };
  window.drawTag('');
  navigator.mediaDevices.getUserMedia = async () => {
   const stream = canvas.captureStream(0);
   window.tagTrack = stream.getVideoTracks()[0];
   const drawTag = window.drawTag;
   window.drawTag = pattern => { drawTag(pattern); window.tagTrack.requestFrame(); };
   window.drawTag('');
   return stream;
  };
 });
 return code => page.evaluate(pattern => window.drawTag(pattern), code ? bars(code) : '');
}

test('a buyer and rep scan exact hang-tag variants into the selected account in valid pack quantities', async t => {
 const pier = await installation({ pier: true }); t.after(() => pier.close());
 const base = await stock(pier);
 const other = await pier.command('party.save', { name: 'Birch Market', kind: 'customer' });
 const variants = [];
 for (const [size, barcode] of [['S', smallCode], ['M', mediumCode], ['XL', unlistedCode]]) {
  variants.push(await pier.command('item.save', { sku: `TEE-BLUE-${size}`, name: `Blue linen tee ${size}`, barcode, unit: 'each', packSize: '1' }));
 }
 const po = await pier.command('po.draft', { supplierId: base.supplier.id, promiseDate: '2026-10-20', reason: 'Synthetic hang-tag stock', lines: variants.map(item => ({ itemId: item.id, quantity: '12', price: '5.00' })) });
 await pier.command('po.approve', { poId: po.id, version: po.version });
 await pier.command('po.commit', { poId: po.id, version: po.version });
 await pier.command('receipt.create', { poId: po.id, supplierReference: 'synthetic-barrow-hang-tags', lines: po.lines.map(line => ({ poLineId: line.id, locationId: base.location.id, quantity: '12', cost: '5.00' })) });

 const h = await installation({ built: true, https: true, bindings: { PIER_ORIGIN: pier.origin, PIER_SESSION: pier.cookie } }); t.after(() => h.close());
 await h.command('account.save', { id: 'cedar', value: { ...accountValue(base.customer.id), minimumCents: 0, prices: [
  { sku: 'TEE-BLUE-S', unitCents: 1000, minQty: 1 },
  { sku: 'TEE-BLUE-M', unitCents: 1200, minQty: 4, casePack: 3, increment: 2 },
 ] } });
 await h.command('account.save', { id: 'birch', value: { ...accountValue(other.id, 'birch@example.test'), name: 'Birch Market', minimumCents: 0, prices: [{ sku: 'TEE-BLUE-XL', unitCents: 1500, minQty: 1 }] } });
 const buyer = { as: await h.signIn('buyer@example.test') };
 const rep = await activateStaff(h, 'hang-tag-rep@example.test', { role: 'rep', accounts: ['cedar', 'birch'], warehouses: [], reports: [], discountLimitCents: 0, stockExceptionLimitCents: 0 });

 const browser = await launchBrowser(t);
 const buyerContext = await signedContext(browser, h, buyer.as); t.after(() => buyerContext.close());
 const buyerPage = await buyerContext.newPage();
 await buyerPage.setViewportSize({ width: 390, height: 844 });
 const present = await tagCamera(buyerPage);
 await buyerPage.goto(h.origin + '/app');
 const quantity = (page, size) => page.getByRole('spinbutton', { name: `${size} quantity for Blue linen tee`, exact: true });
 await buyerPage.getByRole('button', { name: 'Scan with camera', exact: true }).click();
 await expect(buyerPage.getByText('Hold a barcode in view.', { exact: true })).toBeVisible();
 await present(smallCode);
 await expect(quantity(buyerPage, 'S')).toHaveValue('1');
 // The same visible tag must survive several decode attempts as one scan.
 await buyerPage.waitForTimeout(650);
 await expect(quantity(buyerPage, 'S')).toHaveValue('1');
 await present('');
 await expect(buyerPage.getByText('Hold a barcode in view.', { exact: true })).toBeVisible();
 await present(smallCode);
 await expect(quantity(buyerPage, 'S')).toHaveValue('2');
 await present(unlistedCode);
 await expect(buyerPage.getByText(notFound, { exact: true })).toBeVisible();
 await expect(quantity(buyerPage, 'S')).toHaveValue('2');
 await expect(quantity(buyerPage, 'M')).toHaveValue('');
 await expect(quantity(buyerPage, 'XL')).toHaveCount(0);
 await buyerPage.getByRole('button', { name: 'Close camera', exact: true }).click();
 await expect(scanner(buyerPage)).toBeFocused();
 await expect.poll(() => buyerPage.evaluate(() => window.tagTrack.readyState)).toBe('ended');

 const repContext = await signedContext(browser, h, rep.who.as); t.after(() => repContext.close());
 const repPage = await repContext.newPage();
 await repPage.goto(h.origin + '/app');
 const picker = repPage.getByRole('group', { name: 'Trade account selection', exact: true }).getByLabel('Trade account', { exact: true });
 await picker.selectOption('cedar');
 await expect(scanner(repPage)).toBeEnabled();
 await scanner(repPage).focus();
 await scan(repPage, mediumCode);
 await expect(quantity(repPage, 'M')).toHaveValue('6');
 await expect(scanner(repPage)).toBeFocused();
 await scan(repPage, mediumCode);
 await expect(quantity(repPage, 'M')).toHaveValue('12');
 await scan(repPage, mediumCode);
 await expect(repPage.getByText('TEE-BLUE-M: Only 12 available.', { exact: true })).toBeVisible();
 for (const code of [unknownCode, unlistedCode]) {
  await scan(repPage, code);
  await expect(repPage.getByText(notFound, { exact: true })).toBeVisible();
  await expect(quantity(repPage, 'M')).toHaveValue('12');
  await expect(quantity(repPage, 'S')).toHaveValue('');
 }
 // The zero-prefixed EAN form identifies the same UPC-A variant.
 await scan(repPage, `0${smallCode}`);
 await expect(quantity(repPage, 'S')).toHaveValue('1');
 await repPage.getByRole('button', { name: 'Prepare draft', exact: true }).click();
 await expect(repPage.locator('article.br-order').first()).toContainText('Prepared on the buyer’s behalf');
 const { orders } = await h.api('/api/barrow/orders/history?status=draft&accountId=cedar', undefined, rep.who);
 assert.equal(orders.length, 1);
 assert.deepEqual(Object.fromEntries(orders[0].lines.map(line => [line.sku, line.quantity])), { 'TEE-BLUE-S': 1, 'TEE-BLUE-M': 12 });

 await repPage.getByRole('button', { name: 'Order pad', exact: true }).click();
 await picker.selectOption('birch');
 await expect(quantity(repPage, 'XL')).toHaveValue('');
 await scan(repPage, unlistedCode);
 await expect(quantity(repPage, 'XL')).toHaveValue('1');
});

test('SKU search and barcode scans keep their own targets even when the same text names both', async t => {
 const provider = 'https://inventory.example.test';
 const session = 'synthetic-barrow-scan';
 const h = await installation({ built: true, https: true, bindings: { PIER_ORIGIN: provider, PIER_SESSION: session }, networkEdge: async request => {
  if (new URL(request.url).origin !== provider) return;
  const response = await pierEdge.fetch(request, { fixture: { cookie: session } });
  if (!response.ok) return response;
  const state = await response.json();
  for (const item of state.items) item.barcode = item.sku === 'LINEN' ? 'HEMP' : smallCode;
  state.items.push({ id: 'unlisted', sku: 'UNLISTED', name: 'Unlisted runner', barcode: unlistedCode, unit: 'each', archived: false });
  return Response.json(state);
 } });
 t.after(() => h.close());
 await h.command('account.save', { id: 'juniper', value: { ...accountValue('juniper'), minimumCents: 0, prices: [
  { sku: 'LINEN', unitCents: 1000, minQty: 4, casePack: 3, increment: 2 },
  { sku: 'HEMP', unitCents: 1200, minQty: 1 },
 ] } });
 const browser = await launchBrowser(t);
 const context = await signedContext(browser, h, await h.signIn('buyer@example.test')); t.after(() => context.close());
 const page = await context.newPage();
 await page.setViewportSize({ width: 390, height: 844 });
 const present = await tagCamera(page);
 await page.goto(h.origin + '/app');
 const linen = page.getByRole('spinbutton', { name: /quantity for Linen table runner/ });
 const hemp = page.getByRole('spinbutton', { name: /quantity for Hemp table runner/ });

 await search(page).fill('HEMP');
 await search(page).press('Enter');
 await expect(hemp).toBeFocused();
 await expect(linen).toHaveValue('');
 await expect(hemp).toHaveValue('');

 await scan(page, 'HEMP');
 await expect(linen).toHaveValue('6');
 await expect(hemp).toHaveValue('');
 await scanner(page).press('Enter');
 await expect(linen).toHaveValue('6');
 await scan(page, 'HEMP');
 await expect(linen).toHaveValue('12');
 await scan(page, 'LINEN');
 await expect(scanner(page)).toHaveAttribute('aria-invalid', 'true');
 await expect(page.getByText(notFound, { exact: true })).toBeVisible();
 await expect(linen).toHaveValue('12');

 await page.getByRole('button', { name: 'Scan with camera', exact: true }).press('Enter');
 await expect(page.getByRole('button', { name: 'Close camera', exact: true })).toBeFocused();
 await expect(page.getByText('Hold a barcode in view.', { exact: true })).toBeVisible();
 assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
 await present(smallCode);
 await expect(hemp).toHaveValue('1');
 await page.waitForTimeout(650);
 await expect(hemp).toHaveValue('1');
 await present('');
 await expect(page.getByText('Hold a barcode in view.', { exact: true })).toBeVisible();
 await present(smallCode);
 await expect(hemp).toHaveValue('2');
 await present(unlistedCode);
 await expect(page.getByText(notFound, { exact: true })).toBeVisible();
 await expect(hemp).toHaveValue('2');
 await expect(linen).toHaveValue('12');
 await page.getByRole('button', { name: 'Close camera', exact: true }).press('Enter');
 await expect(scanner(page)).toBeFocused();
 await expect.poll(() => page.evaluate(() => window.tagTrack.readyState)).toBe('ended');

 await page.getByRole('button', { name: 'Prepare draft', exact: true }).click();
 await expect(page.locator('article.br-order').first()).toBeVisible();
 const { orders } = await h.api('/api/barrow/orders/history?status=draft&accountId=juniper');
 assert.equal(orders.length, 1);
 assert.deepEqual(Object.fromEntries(orders[0].lines.map(line => [line.sku, line.quantity])), { LINEN: 12, HEMP: 2 });

 const offer = { sku: 'LINEN', unit: 'each', quantity: 6, buyerSku: 'Buyer linen code' };
 const form = await h.command('cart.form', { accountId: 'juniper', layout: 'vertical', cart: [offer] });
 const replay = await h.command('cart.preview', { accountId: 'juniper', mode: 'merge', csv: form.csv, cart: [offer] });
 assert.equal(replay.ready, true);
 assert.deepEqual(replay.cart, [{ ...offer, quantity: 12 }]);

 const csv = `sku,barcode,quantity\nLINEN,${unknownCode},6\nUNKNOWN,HEMP,6\n,LINEN,6\nLINEN,${smallCode},6\nRETIRED,RETIRED,0`;
 const refused = await h.command('cart.preview', { accountId: 'juniper', mode: 'replace', csv });
 assert.equal(refused.ready, false);
 assert.equal(refused.cart, undefined);
 assert.deepEqual(refused.rows.map(row => row.status), ['error', 'error', 'error', 'error', 'blank']);
 assert.deepEqual(refused.rows.slice(0, 3).map(row => row.message), [unknownCode, 'UNKNOWN', 'LINEN'].map(code => `${code} is not on this account’s price list.`));
 assert.match(refused.rows[3].message, /name different products/);
});
