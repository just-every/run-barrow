import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { installation, stock, accountValue } from './harness.mjs';
import { runScenarios } from './scenarios.mjs';

async function verifySupplierRelease(t) {
 const pier = await installation({ pier: true }); t.after(() => pier.close());
 const products = await stock(pier, '24');
 const releases = []; let discard = true;
 // Network fault only: the authoritative Pier Worker executes every release; the first acknowledgment is lost.
 const proxy = createServer(async (request, response) => {
  try {
   const chunks = []; for await (const chunk of request) chunks.push(chunk);
   const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
   const upstream = await pier.request(request.url, { method: request.method, ...(body ? { body } : {}) });
   const bytes = Buffer.from(await upstream.arrayBuffer());
   if (body?.type === 'order.cancel') {
    releases.push(body.commandId);
    if (discard) { discard = false; assert.ok(upstream.ok); response.destroy(); return; }
   }
   response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/json' }); response.end(bytes);
  } catch (error) { response.destroy(error); }
 });
 proxy.listen(0, '127.0.0.1'); await once(proxy, 'listening');
 t.after(async () => { proxy.closeAllConnections(); await new Promise(resolve => proxy.close(resolve)); });
 const h = await installation({ bindings: { PIER_ORIGIN: `http://127.0.0.1:${proxy.address().port}`, PIER_SESSION: pier.cookie } }); t.after(() => h.close());
 await h.command('account.save', { id: 'cedar', value: accountValue(products.customer.id) });
 const birch = await pier.command('party.save', { name: 'Birch Lane Grocer', kind: 'customer' });
 await h.command('account.save', { id: 'birch', value: { ...accountValue(birch.id, 'other@example.test'), name: 'Birch Lane Grocer' } });
 const buyer = await h.signIn('buyer@example.test'), other = await h.signIn('other@example.test');
 const promiseable = async (as = other, accountId = 'birch') => (await h.api(`/api/barrow/catalogue?accountId=${accountId}`, undefined, { as })).items.find(item => item.sku === 'OAT-1');
 const place = async quantity => {
  const draft = await h.command('order.prepare', { accountId: 'cedar', lines: [{ sku: 'OAT-1', quantity }] }, { as: buyer });
  await h.command('order.submit', { orderId: draft.id }, { as: buyer });
  return h.command('order.approve', { orderId: draft.id });
 };
 const allocated = await place(5);
 assert.equal(allocated.status, 'approved'); assert.equal((await promiseable()).available, '19');

 // Only a supplier person may cancel, only orders that hold Pier stock, and every cancellation names a reason.
 assert.equal((await h.command('order.cancel', { orderId: allocated.id, reason: 'Buyer called' }, { as: buyer, status: 403 })).error.code, 'FORBIDDEN');
 assert.equal((await h.command('order.cancel', { orderId: allocated.id }, { status: 400 })).error.code, 'INPUT');
 const draft = await h.command('order.prepare', { accountId: 'cedar', lines: [{ sku: 'OAT-1', quantity: 2 }] }, { as: buyer });
 assert.equal((await h.command('order.cancel', { orderId: draft.id, reason: 'Not needed' }, { status: 409 })).error.code, 'CANCEL');
 assert.deepEqual(releases, []);

 // The release response is lost after Pier executes it: Barrow keeps the exception and holds the units out of promise.
 const lost = await h.command('order.cancel', { orderId: allocated.id, reason: 'Store closed for renovation' }, { status: 503 });
 assert.equal(lost.error.code, 'PIER_UNAVAILABLE');
 const upstreamOrder = () => pier.api('/api/pier/state').then(state => state.orders.find(order => order.id === allocated.pierOrderId));
 const executed = await upstreamOrder();
 assert.equal(executed.lines[0].cancelled, '5'); assert.equal(executed.lines[0].reserved, '0');
 let pending = (await h.api('/api/barrow/state')).orders.find(order => order.id === allocated.id);
 assert.equal(pending.status, 'releasing'); assert.equal(pending.release.confirmedAt, undefined);
 assert.deepEqual(pending.release.held, [{ itemId: allocated.lines[0].itemId, quantity: '5' }]);
 assert.equal(pending.release.reason, 'Store closed for renovation');
 assert.equal((await h.request(`/api/barrow/invoices/${allocated.id}.csv`, { as: buyer })).status, 409);
 const held = await promiseable();
 assert.equal(held.available, '19'); assert.equal(held.awaitingRelease, '5');
 assert.equal((await promiseable(buyer, 'cedar')).available, '19');

 // Repeating the cancel reuses the one release identity; Pier replays its outcome and releases nothing twice.
 const confirmed = await h.command('order.cancel', { orderId: allocated.id, reason: 'A different reason is ignored on retry' });
 assert.equal(confirmed.status, 'cancelled'); assert.ok(confirmed.release.confirmedAt);
 assert.equal(confirmed.release.reason, 'Store closed for renovation');
 assert.deepEqual(confirmed.release.lines.map(({ quantity, dispatched, cancelled, reserved }) => ({ quantity, dispatched, cancelled, reserved })), [{ quantity: '5', dispatched: '0', cancelled: '5', reserved: '0' }]);
 assert.deepEqual(releases, [`barrow-release-${allocated.id}`, `barrow-release-${allocated.id}`]);
 assert.deepEqual(await upstreamOrder(), executed);
 assert.deepEqual(await h.command('order.cancel', { orderId: allocated.id, reason: 'again' }), confirmed);
 assert.equal(releases.length, 2);
 const freed = await promiseable();
 assert.equal(freed.available, '24'); assert.equal(freed.awaitingRelease, undefined);
 assert.equal((await h.request(`/api/barrow/invoices/${allocated.id}.csv`, { as: buyer })).status, 409);
 const seen = (await h.api('/api/barrow/state', undefined, { as: buyer })).orders.find(order => order.id === allocated.id);
 assert.equal(seen.status, 'cancelled');
 assert.equal((await h.api('/api/barrow/state', undefined, { as: other })).orders.some(order => order.id === allocated.id), false);
 const trail = (await h.api(`/api/barrow/audit?orderId=${allocated.id}`)).events.map(event => event.action);
 assert.ok(trail.includes('order.release-requested') && trail.includes('order.released'));

 // A Pier-side refresh confirms an executed release without sending another command.
 const second = await place(4);
 discard = true;
 await h.command('order.cancel', { orderId: second.id, reason: 'Duplicate order' }, { status: 503 });
 assert.equal((await promiseable()).available, '20');
 const refreshed = await h.command('order.refresh', { orderId: second.id });
 assert.equal(refreshed.status, 'cancelled'); assert.equal(releases.length, 3);
 assert.equal((await promiseable()).available, '24');

 // Shipped units are never cancelled: a dispatched order refuses before any release is sent.
 const shipped = await place(3);
 const pierOrder = (await pier.api('/api/pier/state')).orders.find(order => order.id === shipped.pierOrderId);
 await pier.command('dispatch.create', { orderId: pierOrder.id, shipmentReference: 'SHIP-1', lines: [{ orderLineId: pierOrder.lines[0].id, quantity: '1' }] });
 assert.equal((await h.command('order.cancel', { orderId: shipped.id, reason: 'Too late' }, { status: 409 })).error.code, 'SHIPPED');
 assert.equal((await h.api('/api/barrow/state')).orders.find(order => order.id === shipped.id).status, 'approved');
 assert.equal(releases.length, 3);
}

async function verifyBuyerCancellation(t) {
 const orders = new Map(), releases = new Map(), attempts = [], shipments = [];
 let loseAcknowledgment = true;
 // Exercise the real Barrow HTTP and D1 doors. Only the external Pier HTTP boundary is controlled.
 const h = await installation({
  bindings: { PIER_ORIGIN: 'https://pier.example.test', PIER_SESSION: 'fixture=pier' },
  networkEdge: async request => {
   const url = new URL(request.url);
   if (url.origin !== 'https://pier.example.test') return;
   if (url.pathname === '/api/pier/state') {
    const reserved = [...orders.values()].reduce((sum, order) => sum + Number(order.lines[0].reserved), 0);
    const shipped = shipments.reduce((sum, shipment) => sum + Number(shipment.lines[0].quantity), 0);
    return Response.json({
     items: [{ id: 'oats', sku: 'OAT-1', name: 'Oats', unit: 'case' }],
     positions: [{ itemId: 'oats', locationId: 'shelf', status: 'sellable', available: String(24 - reserved - shipped) }],
     locations: [{ id: 'shelf', kind: 'bin', warehouse: 'New York' }],
     parties: ['cedar', 'birch'].map(id => ({ id, kind: 'customer' })), orders: [...orders.values()], shipments,
    });
   }
   assert.equal(url.pathname, '/api/pier/commands');
   const command = await request.json();
   if (command.type === 'order.create') {
    const id = `pier-${command.commandId}`;
    const order = { id, reference: id, lines: command.payload.lines.map(line => ({ ...line, reserved: line.quantity, dispatched: '0', cancelled: '0' })) };
    orders.set(id, order);
    return Response.json({ result: order });
   }
   assert.equal(command.type, 'order.cancel');
   attempts.push(command);
   const previous = releases.get(command.commandId);
   if (previous) {
    assert.deepEqual(command, previous.command);
    return Response.json({ result: previous.result });
   }
   const order = orders.get(command.payload.orderId);
   assert.equal(order.lines[0].dispatched, '0');
   order.lines[0] = { ...order.lines[0], reserved: '0', cancelled: order.lines[0].quantity };
   releases.set(command.commandId, { command, result: order });
   if (loseAcknowledgment) { loseAcknowledgment = false; return new Response(null, { status: 503 }); }
   return Response.json({ result: order });
  },
 });
 t.after(() => h.close());
 await h.command('account.save', { id: 'cedar', value: accountValue('cedar') });
 await h.command('account.save', { id: 'birch', value: { ...accountValue('birch', 'other@example.test'), name: 'Birch Lane Grocer' } });
 const buyer = { as: await h.signIn('buyer@example.test') }, other = { as: await h.signIn('other@example.test') };
 const available = async () => (await h.api('/api/barrow/catalogue?accountId=birch', undefined, other)).items.find(item => item.sku === 'OAT-1');
 const timeline = (id, options = buyer) => h.api(`/api/barrow/orders/${id}/timeline`, undefined, options);
 const draft = await h.command('order.prepare', { accountId: 'cedar', lines: [{ sku: 'OAT-1', quantity: 5 }] }, buyer);
 const requestPayload = { orderId: draft.id, revision: draft.revision, reason: 'Store closure' };
 await h.command('order.cancel-request', requestPayload, { ...buyer, status: 409 });
 await h.command('order.submit', { orderId: draft.id }, buyer);
 const accepted = await h.command('order.approve', { orderId: draft.id });
 const ask = { ...requestPayload, revision: accepted.revision };
 assert.equal(accepted.status, 'approved');
 assert.equal((await available()).available, '19');
 await h.command('order.cancel-request', ask, { ...other, status: 404 });
 const pending = await h.command('order.cancel-request', ask, buyer);
 assert.equal(pending.status, 'approved');
 assert.deepEqual(await h.command('order.cancel-request', ask, buyer), pending);
 const decision = { orderId: draft.id, requestId: pending.cancellationRequest.id, reason: 'The store will reopen' };
 await h.command('order.cancel-decide', { ...decision, decision: 'approved' }, { ...buyer, status: 403 });
 assert.equal(attempts.length, 0);
 assert.equal(orders.get(accepted.pierOrderId).lines[0].reserved, '5');
 assert.equal((await available()).available, '19');
 await timeline(draft.id, { ...other, status: 404 });
 const requested = (await timeline(draft.id)).entries.filter(event => event.state === 'Buyer requested cancellation');
 assert.equal(requested.length, 1);
 assert.equal(requested[0].owner, 'Trade buyer');
 assert.equal(requested[0].detail, ask.reason);

 const declined = await h.command('order.cancel-decide', { ...decision, decision: 'declined' });
 assert.deepEqual(await h.command('order.cancel-decide', { ...decision, decision: 'declined' }), declined);
 assert.equal((await available()).available, '19');
 assert.equal(attempts.length, 0);
 assert.ok((await timeline(draft.id)).entries.some(event => event.state === 'Supplier declined cancellation' && event.owner === 'Supplier' && event.detail === decision.reason));

 const renewed = await h.command('order.cancel-request', { ...ask, revision: declined.revision, reason: 'Closure is permanent' }, buyer);
 const approval = { ...decision, requestId: renewed.cancellationRequest.id, decision: 'approved', reason: 'Permanent closure confirmed' };
 await h.command('order.cancel-decide', { ...approval, requestId: decision.requestId }, { status: 409 });
 await h.command('order.cancel-decide', approval, { status: 503 });
 const unconfirmed = await available();
 assert.equal(unconfirmed.available, '19');
 assert.equal(unconfirmed.awaitingRelease, '5');
 const duringRelease = await timeline(draft.id);
 assert.equal(duringRelease.status, 'releasing');
 assert.ok(duringRelease.entries.some(event => event.state === 'Supplier approved cancellation: stock release requested' && event.owner === 'Supplier' && event.detail === approval.reason));
 assert.ok(!duringRelease.entries.some(event => event.state === 'Cancelled: stock released'));
 const cancelled = await h.command('order.cancel-decide', approval);
 assert.deepEqual(await h.command('order.cancel-decide', approval), cancelled);
 assert.equal(cancelled.status, 'cancelled');
 assert.equal(releases.size, 1);
 assert.deepEqual(attempts.map(command => command.commandId), [`barrow-release-${draft.id}`, `barrow-release-${draft.id}`]);
 assert.equal((await available()).available, '24');
 const confirmedStates = (await timeline(draft.id)).entries.map(event => event.state);
 assert.equal(confirmedStates.filter(state => state.startsWith('Supplier approved cancellation')).length, 1);
 assert.equal(confirmedStates.filter(state => state === 'Cancelled: stock released').length, 1);

 const next = await h.command('order.prepare', { accountId: 'cedar', lines: [{ sku: 'OAT-1', quantity: 3 }] }, buyer);
 await h.command('order.submit', { orderId: next.id }, buyer);
 const shippingOrder = await h.command('order.approve', { orderId: next.id });
 const shipmentRequest = { orderId: next.id, revision: shippingOrder.revision, reason: 'Duplicate shipment' };
 const waiting = await h.command('order.cancel-request', shipmentRequest, buyer);
 const pierOrder = orders.get(shippingOrder.pierOrderId);
 pierOrder.lines[0] = { ...pierOrder.lines[0], dispatched: '1', reserved: '2' };
 shipments.push({ orderId: pierOrder.id, reference: 'SHIP-1', createdAt: new Date().toISOString(), lines: [{ itemId: 'oats', quantity: '1' }] });
 const late = await h.command('order.cancel-decide', { ...approval, orderId: next.id, requestId: waiting.cancellationRequest.id }, { status: 409 });
 assert.equal(late.error.code, 'SHIPPED');
 assert.match(late.error.message, /Returns and claims/);
 const closed = await h.command('order.cancel-decide', { ...approval, orderId: next.id, requestId: waiting.cancellationRequest.id, decision: 'declined', reason: 'The order shipped' });
 const shipped = await h.command('order.cancel-request', { ...shipmentRequest, revision: closed.revision }, { ...buyer, status: 409 });
 assert.equal(shipped.error.code, 'SHIPPED');
 assert.match(shipped.error.message, /Returns and claims/);
 assert.equal((await h.api(`/api/barrow/orders/${next.id}/return-claims`, undefined, buyer)).canRequest, true);
 assert.equal(attempts.length, 2);
 assert.equal((await available()).available, '21');
}

test('STK-004 and ORD-011: stock release and buyer cancellation respect Pier authority', async t => {
 await runScenarios(t, [
  ['STK-004: a cancelled allocated order releases once in real Pier, stays unpromised until acknowledged, and shipped orders refuse', verifySupplierRelease],
  ['ORD-011: buyer requests leave stock reserved, supplier decisions reach the timeline, and release replay and shipped orders are safe', verifyBuyerCancellation],
 ]);
});
