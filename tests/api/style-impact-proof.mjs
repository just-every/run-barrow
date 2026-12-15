import assert from 'node:assert/strict';
import { accountValue, activateStaff, archive, installation, restore } from './harness.mjs';

export async function proveStyleImpact(t) {
 const origin = 'https://inventory.example.test', orders = [];
 const items = [
  { id: 'moss', sku: 'RUNNER-MOSS', name: 'Runner in moss', unit: 'each' },
  { id: 'navy', sku: 'RUNNER-NAVY', name: 'Runner in navy', unit: 'each' },
 ];
 let shortfall = false, unavailable = false, mutations = 0;
 // The connected inventory edge supplies its own reservation and dispatch facts.
 const networkEdge = async request => {
  const url = new URL(request.url);
  if (url.origin !== origin) return;
  if (request.method === 'GET' && url.pathname === '/api/pier/state') {
   if (unavailable) return new Response(null, { status: 503 });
   return Response.json({
    items, orders, locations: [{ id: 'bin', kind: 'bin', warehouse: 'Main' }],
    parties: ['cedar-pier', 'wren-pier'].map(id => ({ id, kind: 'customer' })),
    positions: items.map(({ id }) => ({ itemId: id, locationId: 'bin', status: 'sellable', available: '100' })),
    purchaseOrders: [{ id: 'incoming', status: 'committed', promiseDate: '2031-05-31', destinationWarehouse: 'Main',
     lines: items.map(({ id }) => ({ itemId: id, quantity: '100', received: '0' })) }],
   });
  }
  assert.equal(url.pathname, '/api/pier/commands');
  const { type, commandId, payload } = await request.json();
  mutations++;
  if (type === 'order.cancel') return new Response(null, { status: 503 });
  assert.equal(type, 'order.create');
  const order = { id: commandId, reference: commandId, customerId: payload.customerId, promiseDate: payload.promiseDate,
   lines: payload.lines.map(line => ({ ...line, id: line.itemId, reserved: shortfall ? '6' : line.quantity,
    backorder: shortfall ? '4' : '0', dispatched: '0', cancelled: '0' })) };
  orders.push(order);
  return Response.json({ ok: true, result: order });
 };
 const h = await installation({ bindings: { PIER_ORIGIN: origin, PIER_SESSION: 'fixture-session', BARROW_TEST_CLOCK: '2031-06-01T15:00:00Z' }, networkEdge });
 t.after(() => h.close());
 const prices = items.map(({ sku }) => ({ sku, unitCents: 1200, minQty: 1 }));
 await h.command('account.save', { id: 'cedar', value: { ...accountValue('cedar-pier'), minimumCents: 0, prices } });
 await h.command('account.save', { id: 'wren', value: { ...accountValue('wren-pier', 'wren@example.test'), name: 'Wren Market',
  currency: 'CAD', minimumCents: 0, prices: [{ ...prices[0], unitCents: 1700 }] } });
 const cedar = { as: await h.signIn('buyer@example.test') }, wren = { as: await h.signIn('wren@example.test') };
 const variants = [{ sku: prices[0].sku, style: 'Linen Runner', color: 'Moss', size: 'Small' },
  { sku: prices[1].sku, style: 'Linen Runner', color: 'Navy', size: 'Large' }];
 const attributes = await h.command('variant.attributes', { revision: null, variants });
 const requestedDate = '2031-06-02', nextWindow = '2031-06-03';
 const prepare = (reference, extra = {}) => h.command('order.prepare', { accountId: 'cedar', reference, requestedDate,
  lines: [{ sku: prices[0].sku, quantity: 10 }], ...extra }, cedar);
 const submit = draft => h.command('order.submit', { orderId: draft.id }, cedar);
 const approve = order => h.command('order.approve', { orderId: order.id });
 shortfall = true;
 const partial = await approve(await submit(await prepare('PARTIAL', { requestedDate: nextWindow,
  lines: [{ sku: prices[0].sku, quantity: 10, requestedDate }] })));
 assert.equal(partial.status, 'shortfall');
 assert.equal(partial.invoice, undefined);
 Object.assign(orders[0].lines[0], { reserved: '3', dispatched: '3' });
 shortfall = false;
 const invoiced = await approve(await submit(await prepare('INVOICED')));
 assert.ok(invoiced.invoice);
 Object.assign(orders[1].lines[0], { reserved: '8', dispatched: '2' });
 await prepare('DRAFT');
 const outside = await submit(await prepare('OUTSIDE', { requestedDate: nextWindow }));

 const season = { id: 'summer', name: 'Summer', opensAt: '2031-05-01T00:00:00Z', closesAt: '2031-06-02T00:00:00Z',
  minimumCents: 0, depositBps: 0, windows: [{ id: 'early', name: 'Early', shipDate: requestedDate, cancelAfter: '2031-06-15' },
   { id: 'late', name: 'Late', shipDate: nextWindow, cancelAfter: '2031-06-15' }], reason: 'Seasonal order window' };
 const published = await h.command('prebook.publish', { ...season, revision: null });
 const parent = await approve(await submit(await prepare('SEASONAL', {
  lines: [{ sku: prices[0].sku, quantity: 4 }, { sku: prices[1].sku, quantity: 2 }],
  prebook: { seasonId: season.id, windowIds: ['early', 'late'] },
 })));
 const intake = await h.command('prebook.season', { ...season, id: 'summer-intake', opensAt: '2020-01-01T00:00:00Z', closesAt: '2040-01-01T00:00:00Z', revision: null });
 const book = await h.command('prebook.prepare', { accountId: 'wren', seasonId: intake.id, lines: [
  { sku: prices[0].sku, quantity: 2, requestedDate, cancelAfter: '2031-06-15' },
 ] }, wren);
 const committed = await h.command('prebook.commit', { prebookId: book.id, revision: book.revision }, wren);
 await h.command('prebook.close', { id: season.id, revision: published.revision, reason: 'Intake finished' });
 await h.configure({ BARROW_TEST_CLOCK: '2031-06-02T15:00:00Z' });
 const release = await h.command('prebook.release', { orderId: parent.id, windowId: 'early', revision: parent.revision, reason: 'Release the early window' });

 const path = '/api/barrow/orders/style-impact';
 const query = (filters = {}) => path + '?' + new URLSearchParams({ product: ' linen runner ', color: 'moss', size: 'small', from: requestedDate, to: requestedDate, ...filters });
 const read = (filters, who) => h.api(query(filters), undefined, who);
 const orderRows = async () => {
  const { success, results } = await h.db.prepare('SELECT * FROM bw_orders ORDER BY id').all();
  assert.equal(success, true);
  return results;
 };
 const rowsBefore = await orderRows();
 const preview = await read();
 assert.deepEqual(preview.issues, []);
 assert.deepEqual(preview.orders.map(row => row.id).sort(), [partial.id, release.releaseId, book.id].sort());
 assert.deepEqual(preview.orders.find(row => row.id === partial.id).lines,
  [{ sku: prices[0].sku, shipDate: requestedDate, quantity: '7', unit: 'each', wholesaleCents: 8400 }]);
 assert.equal(preview.orders.find(row => row.id === release.releaseId).prebookId, parent.id);
 assert.deepEqual(preview.accounts.map(({ accountId, currency, quantities, wholesaleCents }) => [accountId, currency, quantities[0].quantity, wholesaleCents]),
  [['cedar', 'USD', '11', 13200], ['wren', 'CAD', '2', 3400]]);
 assert.deepEqual(preview.currencies.map(({ currency, quantities, wholesaleCents }) => [currency, quantities[0].quantity, wholesaleCents]),
  [['CAD', '2', 3400], ['USD', '11', 13200]]);
 assert.deepEqual(await orderRows(), rowsBefore);
 assert.equal(mutations, 2, 'preview never sends Pier stock commands');

 const navy = await read({ from: nextWindow, to: nextWindow, color: 'Navy', size: 'Large' });
 assert.deepEqual(navy.orders.map(row => [row.id, row.lines[0].quantity]), [[parent.id, '2']]);
 assert.deepEqual((await read({ match: 'sku', product: prices[0].sku, from: nextWindow, to: nextWindow })).orders.map(row => row.id), [outside.id]);
 const fulfillment = (await h.api('/api/barrow/reports/fulfillment')).lines.find(row => row.orderId === partial.id);
 assert.deepEqual([fulfillment.shipped, fulfillment.allocated, fulfillment.backordered, fulfillment.outstanding], ['3', '3', '4', '7']);
 // Orders and committed intake prebooks keep their variant descriptions after a catalog edit.
 const edited = await h.command('variant.attributes', { revision: attributes.revision, variants: [{ ...variants[0], color: 'Green' }] });
 assert.deepEqual((await read()).orders.map(row => row.id).sort(), [partial.id, release.releaseId, book.id].sort());
 assert.deepEqual((await read({ color: 'Green' })).orders, []);
 const target = await installation();
 t.after(() => target.close());
 await restore(target, await archive(h));
 assert.deepEqual(await target.api('/api/barrow/prebooks/' + book.id), committed);
 const restored = await target.api(query());
 assert.deepEqual(restored.orders.find(row => row.id === book.id), preview.orders.find(row => row.id === book.id));

 const policy = { accounts: ['cedar'], warehouses: 'all', reports: [], discountLimitCents: 0, stockExceptionLimitCents: 0 };
 const manager = await activateStaff(h, 'sales-manager@example.test', { ...policy, role: 'sales-manager' });
 const rep = await activateStaff(h, 'sales-rep@example.test', { ...policy, role: 'rep' });
 const scoped = await read({ match: 'sku', product: prices[0].sku, color: '', size: '' }, manager.who);
 assert.deepEqual(scoped.orders.map(row => row.id).sort(), [partial.id, release.releaseId].sort());
 assert.deepEqual(scoped.accounts.map(row => row.accountId), ['cedar']);
 const warehouseManager = await activateStaff(h, 'warehouse-manager@example.test', { ...policy, role: 'sales-manager', warehouses: ['Main'] });
 await read({}, { ...warehouseManager.who, status: 403 });
 await read({}, { ...rep.who, status: 403 });
 await read({}, { ...cedar, status: 403 });
 await read({}, { as: '', status: 401 });
 await read({ from: '2031-02-29' }, { status: 400 });
 await read({ from: nextWindow }, { status: 400 });
 await h.command('variant.attributes', { revision: edited.revision, variants: [variants[0]] });
 const undated = await submit(await prepare('NO-SHIP-DATE', { requestedDate: undefined }));
 assert.deepEqual((await read()).issues.map(({ id, reason }) => [id, reason]),
  [[undated.id, 'No ship date is recorded, so the line cannot be placed in this window.']]);

 shortfall = true;
 const pending = await approve(await submit(await prepare('PENDING-CANCELLATION')));
 await h.command('order.cancel', { orderId: pending.id, reason: 'Buyer requested cancellation' }, { status: 503 });
 assert.equal((await h.api('/api/barrow/orders/' + pending.id)).status, 'releasing');
 assert.deepEqual((await read()).orders.find(row => row.id === pending.id).quantities, [{ unit: 'each', quantity: '10' }]);
 Object.assign(orders.find(order => order.id === pending.pierOrderId).lines[0], { reserved: '0', backorder: '0', cancelled: '10' });
 assert.ok(!(await read()).orders.some(row => row.id === pending.id));
 await h.command('order.refresh', { orderId: pending.id });

 unavailable = true;
 const incomplete = await read();
 assert.deepEqual(incomplete.orders.map(row => row.id).sort(), [release.releaseId, book.id].sort());
 assert.deepEqual(incomplete.issues.map(row => row.id).sort(), [partial.id, undated.id].sort());
 assert.equal(incomplete.currencies.find(row => row.currency === 'USD').wholesaleCents, 4800);
}
