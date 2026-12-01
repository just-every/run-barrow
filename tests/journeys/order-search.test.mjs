import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { accountValue, installation } from '../api/harness.mjs';
import { signedContext } from './browser-helpers.mjs';

test('RPT-006: Orders finds the recorded parcel by tracking number and loads the matching order detail', async t => {
 const h = await installation({ built: true, https: true });
 t.after(() => h.close());
 const account = await h.command('account.save', { id: 'cedar', value: accountValue('cedar-source') });
 const order = {
  id: 'tracked-order', accountId: account.id, accountRevision: account.revision,
  customerName: account.value.name, reference: 'CEDAR-PARCEL-PO', status: 'approved',
  preparedAt: '2026-10-01T12:00:00Z', currency: 'USD', totalCents: 13000, termsDays: 30,
  preparedBy: (await h.api('/api/barrow/state')).actor.id,
  lines: [{ itemId: 'granola', sku: 'OAT-1', name: 'Toasted oat granola', quantity: 2, unitCents: 6500 }],
 };
 await h.db.prepare('INSERT INTO bw_orders VALUES(?,?,?,?)')
  .bind(order.id, account.id, JSON.stringify(order), 'order-revision').run();
 for (const [id, code, shipmentId] of [['parcel-one', 'ZX-1042', 'dispatch-one'], ['parcel-two', 'ZX-1043', 'dispatch-two']]) {
  const trackerId = 'tracker-' + id;
  const parcel = { id, orderId: order.id, accountId: account.id, trackerId, code, shipmentId, carrier: 'UPS', warehouses: ['East'] };
  await h.db.prepare('INSERT INTO bw_tracking_packages VALUES(?,?,?,?,?,?)')
   .bind(id, order.id, account.id, trackerId, JSON.stringify(parcel), 'parcel-revision').run();
 }
 const browser = await chromium.launch({
  ...(process.env.BARROW_CHROMIUM_PATH ? { executablePath: process.env.BARROW_CHROMIUM_PATH } : {}),
  args: ['--no-sandbox'],
 });
 t.after(() => browser.close());
 const context = await signedContext(browser, h);
 try {
  const page = await context.newPage();
  for (const width of [1440, 390]) {
   await page.setViewportSize({ width, height: 1000 });
   await page.goto(h.origin + '/app');
   if (new URL(page.url()).pathname === '/setup') {
    await page.getByLabel('Your name').fill('Supplier owner');
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click();
   }
   await page.getByRole('button', { name: 'Orders', exact: true }).click();
   const search = page.getByRole('region', { name: 'Operational order search' });
   const tracking = search.getByLabel('Tracking number');
   await tracking.fill(' zx-1042 ');
   await search.getByRole('button', { name: 'Search', exact: true }).click();
   const result = search.getByRole('article');
   await expect(result).toHaveCount(1);
   await expect(result).toContainText('CEDAR-PARCEL-PO');
   await expect(result.getByRole('listitem')).toHaveText('UPS · ZX-1042 · Pier shipment dispatch-one · Parcel parcel-one');
   await result.getByText('Load order detail', { exact: true }).click();
   await expect(result).toContainText('Toasted oat granola');
   assert.equal(await search.evaluate(node => node.scrollWidth > node.clientWidth), false);
   await tracking.fill('ZX-0000');
   await search.getByRole('button', { name: 'Search', exact: true }).click();
   await expect(search.getByText('No orders match these filters.')).toBeVisible();
  }
 } finally {
  await context.close();
 }
});
