import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { accountValue, activateStaff, installation, stock } from '../api/harness.mjs';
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

 const browser = await chromium.launch({ headless: true, ...(process.env.BARROW_CHROMIUM_EXECUTABLE ? { executablePath: process.env.BARROW_CHROMIUM_EXECUTABLE } : {}), args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'] });
 t.after(() => browser.close());
 const buyerContext = await signedContext(browser, h, buyer.as); t.after(() => buyerContext.close());
 const buyerPage = await buyerContext.newPage();
 await buyerPage.setViewportSize({ width: 390, height: 844 });
 // Feed pixels through MediaStream; the production decoder reads the frames.
 await buyerPage.addInitScript(() => {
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
 await buyerPage.goto(h.origin + '/app');
 const search = page => page.getByRole('textbox', { name: 'Scan or type SKU', exact: true });
 const quantity = (page, size) => page.getByRole('spinbutton', { name: `${size} quantity for Blue linen tee`, exact: true });
 const present = code => buyerPage.evaluate(pattern => window.drawTag(pattern), code ? bars(code) : '');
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
 await expect(search(buyerPage)).toBeFocused();
 await expect.poll(() => buyerPage.evaluate(() => window.tagTrack.readyState)).toBe('ended');

 const repContext = await signedContext(browser, h, rep.who.as); t.after(() => repContext.close());
 const repPage = await repContext.newPage();
 await repPage.goto(h.origin + '/app');
 const picker = repPage.getByRole('group', { name: 'Trade account selection', exact: true }).getByLabel('Trade account', { exact: true });
 await picker.selectOption('cedar');
 const scan = async code => {
  await search(repPage).pressSequentially(code);
  await search(repPage).press('Enter');
 };
 await expect(search(repPage)).toBeEnabled();
 await search(repPage).focus();
 await scan(mediumCode);
 await expect(quantity(repPage, 'M')).toHaveValue('6');
 await expect(search(repPage)).toBeFocused();
 await scan(mediumCode);
 await expect(quantity(repPage, 'M')).toHaveValue('12');
 await scan(mediumCode);
 await expect(repPage.getByText('TEE-BLUE-M: Only 12 available.', { exact: true })).toBeVisible();
 for (const code of [unknownCode, unlistedCode]) {
  await scan(code);
  await expect(repPage.getByText(notFound, { exact: true })).toBeVisible();
  await expect(quantity(repPage, 'M')).toHaveValue('12');
  await expect(quantity(repPage, 'S')).toHaveValue('');
 }
 // The zero-prefixed EAN form identifies the same UPC-A variant.
 await scan(`0${smallCode}`);
 await expect(quantity(repPage, 'S')).toHaveValue('1');
 await repPage.getByRole('button', { name: 'Prepare draft', exact: true }).click();
 await expect(repPage.locator('article.br-order').first()).toContainText('Prepared on the buyer’s behalf');
 const { orders } = await h.api('/api/barrow/orders/history?status=draft&accountId=cedar', undefined, rep.who);
 assert.equal(orders.length, 1);
 assert.deepEqual(Object.fromEntries(orders[0].lines.map(line => [line.sku, line.quantity])), { 'TEE-BLUE-S': 1, 'TEE-BLUE-M': 12 });

 await repPage.getByRole('button', { name: 'Order pad', exact: true }).click();
 await picker.selectOption('birch');
 await expect(quantity(repPage, 'XL')).toHaveValue('');
 await scan(unlistedCode);
 await expect(quantity(repPage, 'XL')).toHaveValue('1');
});
