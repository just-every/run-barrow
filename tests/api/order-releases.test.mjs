import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { installation, accountValue, supplierDay } from './harness.mjs';
import pier from '../agent-door/pier-edge.mjs';

test('ORD-013: a buyer splits one cart across three stores and retries only the lost Pier handoff', async t => {
 const origin = 'https://release-stock.example.test', session = 'synthetic-pier-session';
 const attempts = new Map(), handoffs = new Map();
 let loseCommand;
 const h = await installation({
  bindings: { PIER_ORIGIN: origin, PIER_SESSION: session },
  async networkEdge(request) {
   if (new URL(request.url).origin !== origin) return;
   const body = request.method === 'POST' ? await request.clone().json() : undefined;
   const response = await pier.fetch(request, { fixture: { cookie: session } });
   if (body?.type !== 'order.create') return response;
   assert.equal(response.status, 200);
   attempts.set(body.commandId, (attempts.get(body.commandId) ?? 0) + 1);
   handoffs.set(body.commandId, body.payload);
   if (body.commandId === loseCommand && attempts.get(body.commandId) === 1) throw new Error('Synthetic transport failure after Pier accepted the command');
   return response;
  },
 });
 t.after(() => h.close());
 const price = { sku:'LINEN', unitCents: 4500, minQty: 1 };
 await h.command('account.save', { id: 'cedar', value: { ...accountValue('juniper'), minimumCents: 8000, prices: [price] } });
 await h.command('account.save', { id: 'birch', value: { ...accountValue('custody-review', 'birch@example.test'), name: 'Birch Stores', prices: [price] } });
 const buyer = { as: await h.signIn('buyer@example.test') }, other = { as: await h.signIn('birch@example.test') };
 const addresses = [
  { name: 'Brooklyn', line1: '88 Court Street', city: 'Brooklyn', state: 'NY', zip: '11201' },
  { name: 'Newark', line1: '1 Market Street', city: 'Newark', state: 'NJ', zip: '07102' },
  { name: 'Trenton', line1: '97 State Street', city: 'Trenton', state: 'NJ', zip: '08608' },
 ];
 const save = (accountId, value, who) => h.command('location.save', { accountId, kind: 'ship-to', value }, who);
 const stores = [];
 for (const address of addresses) stores.push(await save('cedar', address, buyer));
 const foreign = await save('birch', { ...addresses[0], name: 'Birch Brooklyn' }, other);
 const limitedEmail = 'brooklyn-buyer@example.test';
 await h.command('company.invite', { accountId: 'cedar', email: limitedEmail, name: 'Brooklyn buyer',
  policy: { rights: ['purchaser'], locations: [stores[0].id], perOrderLimitCents: null, approvalLimitCents: null },
  reason: 'Restrict this purchaser to the Brooklyn store.' }, buyer);
 const limited = { as: await h.signIn(limitedEmail, 'existing') };
 const invitation = h.mail.requests.findLast(row => row.message.subject === 'Your company buyer invitation' && row.message.to.includes(limitedEmail)).message;
 const inviteLink = new URL(invitation.text.match(/https?:\/\/[^\s<>]+\/app\?[^\s<>]+/)[0]);
 await h.command('company.accept', { invitationId: inviteLink.searchParams.get('companyInvitation'), token: inviteLink.searchParams.get('companyToken') }, limited);
 const method = (id, state, baseCents) => ({ id, name: id.toUpperCase(), kind: 'parcel', accountIds: [], states: [state], warehouses: [], minCents: 0, maxCents: null, baseCents, handlingCents: 100, freeOverCents: null, transitMinDays: 2, transitMaxDays: 5, quoteRequired: false });
 await h.command('shipping.settings', { revision: null, methods: [method('ny', 'NY', 800), method('nj', 'NJ', 1500)] });
 await h.command('terms.publish', { series: 'trade', title: 'Trade sales terms', body: 'Payment within 30 days.' });
 await h.command('terms.assign', { accountId: 'cedar', series: 'trade', requireAcceptance: true });

 const lines = quantity => [{ sku: 'LINEN', quantity }];
 const requestedDates = [supplierDay(8), supplierDay(8), supplierDay(14)];
 const cancelDates = [supplierDay(10), supplierDay(10), supplierDay(16)];
 const references = ['PO-SPRING', 'PO-SPRING', 'PO-SOUTH'];
 const quantities = [2, 3, 4];
 const releases = stores.map((store, index) => ({
  shipToId: store.id, reference: references[index], requestedDate: requestedDates[index], cancelAfter: cancelDates[index], lines: lines(quantities[index]),
 }));
 const input = { accountId: 'cedar', cart: lines(9), releases };
 const preview = (payload = input, who = buyer) => h.command('order.release-preview', payload, who);
 const weak = await preview({ ...input, releases: [ { ...releases[0], lines: lines(1) }, releases[1], { ...releases[2], lines: lines(5) } ] });
 assert.deepEqual([weak.releases[0].merchandiseCents, weak.releases[0].minimumCents], [4500, 8000]);
 const confirmPayload = (review, payload = input) => ({ ...payload, fingerprint: review.fingerprint, key: randomUUID(), acknowledged: true, deliveries: review.releases.map(release => release.shipping.options[0]), termsAcceptance: { version: 1, accepted: true } });
 const weakInput = { ...input, releases: [ { ...releases[0], lines: lines(1) }, releases[1], { ...releases[2], lines: lines(5) } ] };
 assert.equal((await h.command('order.release-confirm', confirmPayload(weak, weakInput), { ...buyer, status: 409 })).error.code, 'MINIMUM');
 assert.equal((await preview({ ...input, cart: lines(10) }, { ...buyer, status: 400 })).error.code, 'ALLOCATION');
 assert.equal((await preview({ ...input, releases: [{ ...releases[0], shipToId: foreign.id }, ...releases.slice(1)] }, { ...buyer, status: 400 })).error.code, 'LOCATION');
 assert.equal((await preview(input, { ...other, status: 404 })).error.code, 'NOT_FOUND');
 assert.equal((await preview(input, { ...limited, status: 403 })).error.code, 'FORBIDDEN');
 const review = await preview();
 assert.equal(review.currency, 'USD');
 assert.deepEqual(review.releases.map(release => [release.shipTo.line1, release.reference, release.requestedDate, release.cancelAfter, release.merchandiseCents, release.minimumCents, release.shipping.options[0].totalCents]),
  addresses.map((address, index) => [address.line1, references[index], requestedDates[index], cancelDates[index], quantities[index] * 4500, 8000, index ? 1600 : 900]));
 assert.equal((await h.api('/api/barrow/state', undefined, buyer)).orders.length, 0);
 assert.equal(attempts.size, 0);

 const payload = confirmPayload(review);
 assert.equal((await h.command('order.release-confirm', { ...payload, fingerprint: 'stale' }, { ...buyer, status: 409 })).error.code, 'RELEASE_CHANGED');
 assert.equal((await h.api('/api/barrow/state', undefined, buyer)).orders.length, 0);
 const confirmed = await h.command('order.release-confirm', payload, buyer);
 assert.equal(confirmed.orders.length, 3);
 assert.deepEqual(confirmed.problems, []);
 assert.ok(confirmed.orders.every(order => order.status === 'submitted'));
 assert.deepEqual(await h.command('order.release-confirm', payload, buyer), confirmed);
 assert.equal(attempts.size, 0, 'buyers cannot initiate the Pier handoff');
 const groupPath = `/api/barrow/order-release-groups/${confirmed.id}`;
 assert.equal((await h.request(groupPath, other)).status, 404);
 assert.equal((await h.request(groupPath, buyer)).status, 200);
 assert.deepEqual((await h.api(groupPath, undefined, limited)).orders.map(order => order.id), [confirmed.orders[0].id]);
 assert.equal((await h.command('order.release-approve', { groupId: confirmed.id }, { ...buyer, status: 403 })).error.code, 'FORBIDDEN');

 loseCommand = `barrow-${confirmed.orders[1].id}`;
 const approve = () => h.command('order.release-approve', { groupId: confirmed.id });
 const pending = await approve();
 assert.deepEqual(pending.orders.map(order => order.status), ['approved', 'reserving', 'approved']);
 assert.deepEqual(pending.problems.map(problem => problem.orderId), [confirmed.orders[1].id]);
 assert.match(pending.problems[0].message, /Pier did not answer|Pier refused the request/);
 assert.deepEqual((await h.api(groupPath, undefined, buyer)).orders.map(order => order.status), ['approved', 'reserving', 'approved']);
 const finished = await approve();
 assert.deepEqual(finished.orders.map(order => order.status), ['approved', 'approved', 'approved']);
 assert.deepEqual(finished.problems, []);
 assert.deepEqual(await approve(), finished);
 assert.deepEqual(confirmed.orders.map(order => attempts.get(`barrow-${order.id}`)), [1, 2, 1]);

 const { orders: upstream } = await (await pier.fetch(new Request(origin + '/api/pier/state', { headers: { cookie: session, origin } }), { fixture: { cookie: session } })).json();
 assert.equal(upstream.length, 3);
 const accepted = [];
 for (const [index, release] of finished.orders.entries()) {
  const order = await h.api(`/api/barrow/orders/${release.id}`, undefined, buyer);
  accepted.push(order);
  assert.deepEqual([order.releaseGroup.id, order.releaseGroup.reference, order.releaseGroup.position], [confirmed.id, confirmed.reference, index + 1]);
  assert.deepEqual([order.shipTo.id, order.shipTo.line1, order.shipTo.zip, order.requestedDate, order.cancelAfter, order.reference],
   [stores[index].id, addresses[index].line1, addresses[index].zip, requestedDates[index], cancelDates[index], references[index]]);
  assert.deepEqual([order.currency, order.totalCents, order.delivery.totalCents, order.lines[0].quantity, order.termsAcceptance.version],
   ['USD', quantities[index] * 4500 + (index ? 1600 : 900), index ? 1600 : 900, quantities[index], 1]);
  assert.ok(order.invoice);
  assert.deepEqual(upstream.filter(row => row.id === order.pierOrderId).map(row => [row.customerId, row.lines[0].quantity]), [['juniper', String(quantities[index])]]);
  assert.equal(handoffs.get(`barrow-${release.id}`).promiseDate, requestedDates[index]);
 }
 assert.equal(accepted[1].poRelease.of, accepted[0].id);

 const exported = await h.api('/api/barrow/export.json', undefined, buyer);
 assert.deepEqual(exported.orders.map(order => JSON.parse(order.releaseGroup).id), Array(3).fill(confirmed.id));
 assert.match(await (await h.request('/api/barrow/export/orders.csv', buyer)).text(), /releaseGroup/);
 assert.equal((await h.api('/api/barrow/export.json', undefined, other)).orders.length, 0);
});
