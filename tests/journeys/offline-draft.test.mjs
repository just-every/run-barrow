import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { supplierDay } from '../api/harness.mjs';
import { offlineDraftFixture } from '../api/offline-draft-fixture.mjs';
import { signedContext } from './browser-helpers.mjs';

test('a rep reconnects with three offline drafts, recovers a lost acknowledgment after reload, and sees two actionable conflicts', { timeout: 60_000 }, async t => {
 const { h, rep, prices, available, upstream } = await offlineDraftFixture(t, { built: true, https: true });
 const shipTo = await h.command('location.save', { accountId: 'cedar', kind: 'ship-to', value: { name: 'North store', line1: '202 Main Street', city: 'Columbia', state: 'SC', zip: '29201' } });
 const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] });
 t.after(() => browser.close());
 const context = await signedContext(browser, h, rep.who.as);
 const page = await context.newPage();
 const attempts = [];
 const responseLost = Promise.withResolvers();
 const dropResponse = Promise.withResolvers();
 t.after(() => dropResponse.resolve());
 await page.route('**/api/barrow/commands', async route => {
  const { type, payload } = route.request().postDataJSON();
  if (type !== 'order.sync-draft') return route.continue();
  attempts.push({ reference: payload.reference, key: payload.key });
  if (attempts.length !== 1) return route.continue();
  const response = await route.fetch();
  responseLost.resolve(await response.json());
  await dropResponse.promise;
  await route.abort('connectionreset');
 });
 await page.goto(h.origin + '/app');
 const quantity = name => page.getByRole('spinbutton', { name: new RegExp(`quantity for ${name}`) });
 const location = page.getByRole('combobox', { name: 'Ship to', exact: true });
 const deliveryLabel = page.getByRole('textbox', { name: 'Delivery location label', exact: true });
 const deliveryDetails = page.getByText('Delivery dates & instructions', { exact: true });
 const requestedDate = page.getByLabel('Requested delivery date (Eastern time)', { exact: true });
 const cancelAfter = page.getByLabel('Cancel if not shipped after (Eastern time)', { exact: true });
 const instructions = page.getByRole('textbox', { name: 'Instructions for the supplier', exact: true });
 const requested = supplierDay(7), cancel = supplierDay(14);
 await expect(quantity('Toasted oat granola')).toBeEditable();
 await expect(location).toBeEnabled();
 await context.setOffline(true);
 const queue = page.getByRole('region', { name: 'Offline drafts', exact: true });
 await expect(queue.getByText(/^Offline\./)).toBeVisible();
 const row = reference => queue.getByRole('listitem').filter({ hasText: reference });
 for (const [reference, product] of [['Unchanged PO', 'Toasted oat granola'], ['Changed price PO', 'Rye crisps'], ['Exhausted stock PO', 'Black tea']]) {
  await quantity(product).fill('2');
  await page.getByRole('textbox', { name: 'Your purchase order / reference' }).fill(reference);
  if (reference === 'Changed price PO') {
   await location.selectOption(shipTo.id);
   await deliveryLabel.fill('Rear receiving door');
   await deliveryDetails.click();
   await requestedDate.fill(requested);
   await cancelAfter.fill(cancel);
   await instructions.fill('Call before delivery');
  }
  await page.getByRole('button', { name: 'Save offline draft', exact: true }).click();
  await expect(row(reference)).toContainText('Queued');
 }
 assert.deepEqual(attempts, []);
 assert.deepEqual((await h.api('/api/barrow/orders/history')).orders, []);
 await prices(rows => rows.map(line => line.sku === 'RYE-1' ? { ...line, unitCents: 2500 } : line));
 available.set('TEA-1', '0');

 await context.setOffline(false);
 const first = await responseLost.promise;
 assert.ok(first.result?.id);
 await expect(row('Unchanged PO')).toContainText('Syncing…');
 dropResponse.resolve();
 await expect(row('Changed price PO')).toContainText('Needs review');
 await expect(row('Exhausted stock PO')).toContainText('Needs review');
 await page.reload();

 await expect(row('Unchanged PO')).toContainText(`Synced as draft ${first.result.id}`);
 await expect(queue.getByText('Needs review', { exact: true })).toHaveCount(2);
 await expect(row('Changed price PO')).toContainText(/RYE-1 changed from 4000 to 5000/);
 await expect(row('Exhausted stock PO')).toContainText(/TEA-1 no longer has enough promiseable stock/);
 const savedAttempts = attempts.filter(attempt => attempt.reference === 'Unchanged PO');
 assert.ok(savedAttempts.length >= 2);
 assert.ok(savedAttempts.every(attempt => attempt.key === savedAttempts[0].key));
 const orders = (await h.api('/api/barrow/orders/history')).orders;
 assert.deepEqual(orders.map(({ id, reference, status, submittedBy, pierOrderId }) => [id, reference, status, submittedBy, pierOrderId]),
  [[first.result.id, 'Unchanged PO', 'draft', undefined, undefined]]);
 assert.ok(upstream.length && upstream.every(([method]) => method === 'GET'));

 await expect(quantity('Rye crisps')).toBeEditable();
 await row('Changed price PO').getByRole('button', { name: 'Review draft', exact: true }).click();
 const review = page.getByRole('region', { name: 'Review offline draft', exact: true });
 await expect(review).toContainText(/RYE-1.*Saved line total USD\s*40.00.*Reviewed line total USD\s*50.00/);
 await expect(quantity('Rye crisps')).toHaveValue('2');
 await expect(page.getByRole('button', { name: 'Sync reviewed draft', exact: true })).toBeEnabled();
 await expect(location).toHaveValue(shipTo.id);
 await expect(deliveryLabel).toHaveValue('Rear receiving door');
 await deliveryDetails.click();
 await expect(requestedDate).toHaveValue(requested);
 await expect(cancelAfter).toHaveValue(cancel);
 await expect(instructions).toHaveValue('Call before delivery');
 await page.getByRole('button', { name: 'Sync reviewed draft', exact: true }).click();
 await expect(row('Changed price PO')).toContainText('Synced as draft');
 const reviewedOrders = (await h.api('/api/barrow/orders/history')).orders;
 const reviewed = reviewedOrders.find(order => order.reference === 'Changed price PO');
 assert.equal(reviewedOrders.length, 2);
 assert.deepEqual([reviewed.status, reviewed.totalCents, reviewed.shipTo.id, reviewed.deliveryLocation, reviewed.requestedDate, reviewed.cancelAfter, reviewed.instructions],
  ['draft', 5000, shipTo.id, 'Rear receiving door', requested, cancel, 'Call before delivery']);
 assert.ok(reviewedOrders.every(order => order.status === 'draft' && !order.submittedBy && !order.pierOrderId));
 await row('Exhausted stock PO').getByRole('button', { name: 'Review draft', exact: true }).click();
 await expect(review).toContainText('Exhausted stock PO');
 await expect(quantity('Black tea')).toBeEditable();
 await expect(quantity('Black tea')).toHaveValue('2');
 await expect(quantity('Black tea')).toHaveAccessibleDescription('Only 0 available.');
 await expect(quantity('Toasted oat granola')).toBeEditable();
 await expect(queue.getByText('Needs review', { exact: true })).toHaveCount(1);
 assert.ok(upstream.every(([method]) => method === 'GET'));
});
