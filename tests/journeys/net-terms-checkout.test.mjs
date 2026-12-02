import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { installation, stock, accountValue, archive, restore } from '../api/harness.mjs';
import pierEdge from '../agent-door/pier-edge.mjs';
import { captureWidths, signedContext } from './browser-helpers.mjs';

async function acceptCompanyInvitation(h, email) {
 const buyer = { as: await h.signIn(email, 'existing') };
 const invitation = h.mail.requests.findLast(row => row.message.subject === 'Your company buyer invitation' && row.message.to.includes(email)).message;
 const link = new URL(invitation.text.match(/https?:\/\/[^\s<>]+\/app\?[^\s<>]+/)[0]);
 await h.command('company.accept', { invitationId: link.searchParams.get('companyInvitation'), token: link.searchParams.get('companyToken') }, buyer);
 return buyer;
}

async function checkoutStock(t) {
 // The normal journey uses real, pinned Pier. The existing boundary fixture can
 // also run the Barrow browser flow when that test dependency is unavailable.
 if (process.env.BARROW_CHECKOUT_PIER_EDGE === '1') {
  const origin = 'https://pier.example.test', cookie = 'pier=synthetic-checkout';
  const forward = async request => {
   const response = await pierEdge.fetch(request, { fixture: { cookie } });
   if (response.ok && new URL(request.url).pathname === '/api/pier/state') {
    return Response.json({ shipments: [], returns: [], ...await response.json() });
   }
   return response;
  };
  return { origin, cookie, forward, otherId: 'custody-review', value: {
   ...accountValue('juniper'), prices: [{ sku: 'LINEN', unitCents: 6500, minQty: 2 }],
  }, state: async () => (await forward(new Request(origin + '/api/pier/state', { headers: { cookie, origin } }))).json() };
 }
 const pier = await installation({ pier: true });
 t.after(() => pier.close());
 const { customer } = await stock(pier);
 const other = await pier.command('party.save', { name: 'Birch Stores', kind: 'customer' });
 return { origin: pier.origin, cookie: pier.cookie, otherId: other.id, value: accountValue(customer.id), state: () => pier.api('/api/pier/state'),
  forward: async request => pier.raw(new URL(request.url).pathname, {
   method: request.method, headers: { cookie: request.headers.get('cookie'), origin: request.headers.get('origin'), 'content-type': 'application/json' },
   ...(request.method === 'POST' ? { body: await request.text() } : {}),
  }) };
}

test('buyer reviews net terms and recovers one Pier reservation; company approval and a finance hold reserve nothing', async t => {
 const pier = await checkoutStock(t);
 let loseResponse = true;
 let shortfallCommand, shortfallPierId;
 const reservationCommands = [];
 const withShortfall = order => ({ ...order, lines: [{ ...order.lines[0], reserved: '1', backorder: '1' }] });
 const h = await installation({ built: true, https: true, bindings: { PIER_ORIGIN: pier.origin, PIER_SESSION: pier.cookie }, async networkEdge(request) {
  if (new URL(request.url).origin !== pier.origin) return;
  const body = request.method === 'POST' ? await request.clone().json() : undefined;
  const response = await pier.forward(request);
  // Observe a one-unit shortage at the Pier boundary until operations refresh.
  if (response.ok && shortfallCommand && shortfallPierId && new URL(request.url).pathname === '/api/pier/state') {
   const state = await response.json();
   const lineId = state.orders.find(order => order.id === shortfallPierId).lines[0].id;
   return Response.json({
    ...state,
    orders: state.orders.map(order => order.id === shortfallPierId ? withShortfall(order) : order),
    reservations: (state.reservations ?? []).map(row => row.orderLineId === lineId ? { ...row, quantity: '1000000' } : row),
   });
  }
  if (body?.type !== 'order.create') return response;
  reservationCommands.push(body.commandId);
  if (loseResponse && response.ok) {
   loseResponse = false;
   return new Response(null, { status: 503 });
  }
  if (response.ok && body.commandId === shortfallCommand) {
   const data = await response.json();
   shortfallPierId = data.result.id;
   return Response.json({ ...data, result: withShortfall(data.result) });
  }
  return response;
 } });
 t.after(() => h.close());
 await h.command('account.save', { id: 'cedar', value: pier.value });
 await h.command('account.save', { id: 'birch', value: { ...pier.value, pierCustomerId: pier.otherId, name: 'Birch Stores', email: 'birch@example.test' } });
 const buyer = { as: await h.signIn('buyer@example.test') }, other = { as: await h.signIn('birch@example.test') };
 const shipTo = await h.command('location.save', { accountId: 'cedar', kind: 'ship-to', value: { name: 'Main shop', line1: '25 Broadway', city: 'New York', state: 'NY', zip: '10004' } });
 await h.command('shipping.settings', { revision: null, methods: [{
  id: 'parcel', name: 'Shop delivery', kind: 'parcel', accountIds: ['cedar'], states: ['NY'], warehouses: [], minCents: 0, maxCents: null,
  baseCents: 1500, handlingCents: 250, freeOverCents: null, transitMinDays: 2, transitMaxDays: 5, quoteRequired: false,
 }] });
 const prepare = (reference, quantity = 2) => h.command('order.prepare', {
  accountId: 'cedar', shipToId: shipTo.id, reference, lines: [{ sku: pier.value.prices[0].sku, quantity }],
 }, buyer);
 const reviewPath = order => `/api/barrow/orders/${order.id}/checkout`;
 const read = order => h.api(`/api/barrow/orders/${order.id}`, undefined, buyer);
 const checkout = order => ({ orderId: order.id, revision: order.revision, netTermsAcknowledged: true, deliveryAcknowledged: true });
 const before = await prepare('Before opt-in');
 assert.equal((await h.api(reviewPath(before), undefined, buyer)).mode, 'supplier-review');
 assert.equal((await h.command('order.checkout', checkout(before), { ...buyer, status: 409 })).error.code, 'CHECKOUT_POLICY');
 const policyInput = { accountId: 'cedar', revision: null, currency: 'USD', limitCents: 200000, termsDays: 30, reason: 'Approved this company for self-service net-30 purchases.' };
 await h.command('credit-policy.save', { ...policyInput, selfService: true }, { ...buyer, status: 403 });

 const browser = await chromium.launch({ headless: true, ...(process.env.BARROW_CHROMIUM_PATH ? { executablePath: process.env.BARROW_CHROMIUM_PATH } : {}), args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'] });
 t.after(() => browser.close());
 const ownerContext = await signedContext(browser, h), buyerContext = await signedContext(browser, h, buyer.as);
 t.after(() => ownerContext.close()); t.after(() => buyerContext.close());
 const owner = await ownerContext.newPage(), page = await buyerContext.newPage();
 await owner.goto(h.origin + '/app');
 if (new URL(owner.url()).pathname === '/setup') {
  await owner.getByLabel('Your name').fill('Supplier owner');
  await owner.getByRole('checkbox').check();
  await owner.getByRole('button', { name: 'Finish setup', exact: true }).click();
 }
 await owner.getByRole('button', { name: 'Data', exact: true }).click();
 const settings = owner.getByRole('region', { name: 'Credit settings', exact: true });
 await settings.getByLabel('Trade account', { exact: true }).selectOption('cedar');
 await settings.getByText('Terms and credit limit', { exact: true }).click();
 await settings.getByLabel('Credit limit cents', { exact: true }).fill(String(policyInput.limitCents));
 await settings.getByLabel('Net terms days', { exact: true }).fill('30');
 await settings.getByLabel('Allow self-service net-terms checkout for this account').check();
 await settings.getByLabel('Decision reason', { exact: true }).fill(policyInput.reason);
 await settings.getByRole('button', { name: 'Save credit settings', exact: true }).click();
 await expect(settings).toContainText('Credit decision recorded.');
 assert.equal((await h.api(reviewPath(before), undefined, buyer)).mode, 'draft-changed');

 const draft = await prepare('Eligible checkout'), waiting = await prepare('Approval needed', 3), held = await prepare('Held checkout');
 assert.equal((await h.request(reviewPath(draft), other)).status, 404);
 assert.equal((await h.command('order.checkout', checkout(draft), { ...other, status: 404 })).error.code, 'NOT_FOUND');
 assert.equal((await h.command('order.checkout', checkout(draft), { status: 403 })).error.code, 'BUYER_REQUIRED');
 assert.equal((await h.api(reviewPath(draft), undefined, buyer)).mode, 'delivery');

 await page.goto(h.origin + '/app');
 await page.getByRole('button', { name: 'Orders', exact: true }).click();
 const card = order => page.locator('article.br-order').filter({ hasText: `Reference: ${order.reference}` });
 async function chooseDelivery(order) {
  const target = card(order);
  await target.getByRole('radio', { name: /Shop delivery/ }).check();
  await target.getByRole('button', { name: 'Use this delivery option' }).click();
  await target.getByLabel(/I accept Shop delivery/).check();
  return read(order);
 }
 const selected = await chooseDelivery(draft);
 const order = card(draft);
 assert.equal((await h.command('order.checkout', checkout(draft), { ...buyer, status: 409 })).error.code, 'CHECKOUT_CHANGED');
 assert.equal((await h.command('order.checkout', { ...checkout(selected), netTermsAcknowledged: false }, { ...buyer, status: 409 })).error.code, 'CHECKOUT_ACCEPTANCE');
 assert.equal((await h.command('order.checkout', { ...checkout(selected), deliveryAcknowledged: false }, { ...buyer, status: 409 })).error.code, 'SHIPPING_ACCEPTANCE');
 await order.getByRole('button', { name: 'Review net-terms checkout' }).click();
 const review = order.getByRole('region', { name: 'Net-terms checkout' });
 await expect(review).toContainText('Ship to Main shop, 25 Broadway');
 await expect(review).toContainText('USD 147.50 before tax, including USD 17.50 for delivery and handling');
 await expect(order.getByRole('region', { name: 'Order delivery' })).toContainText('delivery + USD 2.50 handling');
 const place = review.getByRole('button', { name: 'Place order on net terms' });
 await expect(place).toBeDisabled();
 await review.getByLabel(/I accept Net 30 payment terms/).check();
 await captureWidths(page, 'net-terms-review');
 await place.click();

 await expect(order.getByText('reserving', { exact: true })).toBeVisible();
 await expect(order.getByText('Checkout is recorded. Pier has yet to confirm stock for this order.')).toBeVisible();
 assert.equal((await pier.state()).orders.length, 1);
 assert.equal((await read(draft)).invoice, undefined);
 const confirmations = () => h.api(`/api/barrow/orders/${draft.id}/confirmations`, undefined, buyer);
 assert.deepEqual((await confirmations()).confirmations, []);
 const fulfillment = () => h.api('/api/barrow/reports/fulfillment');
 assert.ok((await fulfillment()).exceptions.some(row => row.orderId === draft.id));
 const timeline = await h.api(`/api/barrow/orders/${draft.id}/timeline`, undefined, buyer);
 assert.ok(timeline.entries.some(entry => entry.state === 'Net-terms checkout: reservation pending'));
 const destination = await installation({ bindings: { PIER_ORIGIN: pier.origin, PIER_SESSION: pier.cookie }, async networkEdge(request) {
  if (new URL(request.url).origin !== pier.origin) return;
  assert.equal(request.method, 'GET', 'Restored checkout must not send a stock command');
  return pier.forward(request);
 } });
 t.after(() => destination.close());
 await restore(destination, await archive(h));
 const restored = await destination.api('/api/barrow/account-credit?accountId=cedar');
 assert.equal(restored.policy.selfService, true);
 assert.equal(restored.policy.selfServiceRestored, true);
 const restoredOrder = await destination.api(`/api/barrow/orders/${draft.id}`);
 assert.deepEqual(restoredOrder.checkout, { ...(await read(draft)).checkout, restored: true });
 assert.equal((await destination.command('order.approve', { orderId: draft.id }, { status: 409 })).error.code, 'RESTORED');
 assert.equal((await destination.api('/api/barrow/diagnostics')).handoffs.find(item => item.orderId === draft.id).action, 'Check the original reservation in Pier');
 await destination.command('account.invite', { accountId: 'cedar' });
 const restoredBuyer = await acceptCompanyInvitation(destination, 'buyer@example.test');
 assert.equal((await destination.api(reviewPath(waiting), undefined, restoredBuyer)).mode, 'supplier-review');
 const saved = await destination.command('credit-policy.save', { ...policyInput, revision: restored.revision });
 assert.equal(saved.policy.selfServiceRestored, true);
 const reenabled = await destination.command('credit-policy.save', { ...policyInput, revision: saved.revision, selfService: true });
 assert.equal(reenabled.policy.selfServiceRestored, undefined);
 assert.equal((await destination.api(reviewPath(waiting), undefined, restoredBuyer)).mode, 'delivery');
 assert.equal((await pier.state()).orders.length, 1);
 await order.getByRole('button', { name: 'Retry checkout' }).click();
 await expect(order.getByText('approved', { exact: true })).toBeVisible();
 await expect(order.getByRole('link', { name: 'Download invoice CSV' })).toBeVisible();
 const accepted = await read(draft);
 assert.equal(accepted.termsDays, 30);
 assert.equal(accepted.totalCents, 14750);
 assert.equal((Date.parse(accepted.invoice.dueAt) - Date.parse(accepted.invoice.issuedAt)) / 86400000, 30);
 const replay = await h.command('order.checkout', checkout(selected), buyer);
 assert.equal(replay.revision, accepted.revision);
 assert.deepEqual(reservationCommands, [`barrow-${draft.id}`, `barrow-${draft.id}`]);
 const reserved = (await pier.state()).orders;
 assert.equal(reserved.length, 1);
 assert.equal(reserved[0].id, accepted.pierOrderId);
 assert.deepEqual(reserved[0].lines.map(line => line.reserved), ['2']);
 assert.deepEqual((await confirmations()).confirmations.map(record => record.stage), ['accepted']);
 assert.equal((await fulfillment()).lines.find(row => row.orderId === draft.id).allocated, '2');
 const returnRequest = await h.command('return.request', { orderId: draft.id, line: 1, quantity: 1, reason: 'Report the damaged item', condition: 'Damaged' }, { ...buyer, status: 409 });
 assert.equal(returnRequest.error.code, 'RETURN_LIMIT', 'Self-service orders reach the existing dispatched-quantity check');
 const exportedOrders = who => h.api('/api/barrow/export.json', undefined, who);
 assert.deepEqual((await exportedOrders(buyer)).orders.find(row => row.id === draft.id).checkout, accepted.checkout);
 assert.ok(!(await exportedOrders(other)).orders.some(row => row.id === draft.id));
 const csv = await (await h.request('/api/barrow/export/orders.csv', buyer)).text();
 assert.ok(csv.split(/\r?\n/, 1)[0].endsWith('"checkout"'));
 assert.ok(csv.includes(accepted.checkout.policyRevision));

 const approverEmail = 'purchasing-lead@example.test';
 await h.command('company.invite', { accountId: 'cedar', email: approverEmail, name: 'Purchasing lead',
  policy: { rights: ['approver'], locations: 'all', perOrderLimitCents: 0, approvalLimitCents: 200000 }, reason: 'Assign a separate company approver.' }, buyer);
 const approver = await acceptCompanyInvitation(h, approverEmail);
 const approverId = (await h.api('/api/barrow/state', undefined, approver)).actor.id;
 const needsApproval = await chooseDelivery(waiting);
 assert.equal((await h.command('order.submit', { ...checkout(needsApproval), expectCompanyApproval: true }, { ...buyer, status: 409 })).error.code, 'CHECKOUT_APPROVAL_CHANGED');
 assert.equal((await read(waiting)).status, 'draft');
 await h.command('company.route.save', { accountId: 'cedar', revision: null, rules: [{
  id: 'large', name: 'Large purchases', locations: 'all', aboveCents: 20000, steps: [{ label: 'Company review', approvers: [approverId] }],
 }], reason: 'Review larger purchases before requesting supplier approval.' }, buyer);
 assert.equal((await h.command('order.checkout', checkout(needsApproval), { ...buyer, status: 409 })).error.code, 'CHECKOUT_APPROVAL');
 const approvalCard = card(waiting);
 await approvalCard.getByRole('button', { name: 'Review net-terms checkout' }).click();
 await approvalCard.getByRole('button', { name: 'Request company approval' }).click();
 await expect(approvalCard.getByText('awaiting-company-approval', { exact: true })).toBeVisible();
 await expect(approvalCard.locator('[data-approval-status]')).toContainText('Company review');
 await expect(approvalCard.locator('[data-approval-status]')).toContainText('Purchasing lead');
 await expect(approvalCard.getByRole('button', { name: 'Approve company purchase' })).toHaveCount(0);
 assert.equal((await pier.state()).orders.length, 1);

 const heldSelected = await chooseDelivery(held);
 const policy = await h.api('/api/barrow/account-credit?accountId=cedar');
 const ownerId = (await h.api('/api/barrow/state')).actor.id;
 const hold = await h.command('credit-policy.hold', { accountId: 'cedar', revision: policy.revision, kind: 'manual', expiresAt: '2099-12-31T12:00:00Z', ownerId, reason: 'Finance needs to review this account before new orders.' });
 assert.equal((await h.command('order.checkout', checkout(heldSelected), { ...buyer, status: 409 })).error.code, 'CREDIT_HOLD');
 await page.setViewportSize({ width: 390, height: 1000 });
 const heldCard = card(held);
 await heldCard.getByRole('button', { name: 'Review net-terms checkout' }).click();
 await expect(heldCard.getByRole('region', { name: 'Net-terms checkout' })).toContainText('Credit hold');
 await expect(heldCard.getByRole('button', { name: 'Place order on net terms' })).toHaveCount(0);
 await heldCard.getByRole('button', { name: 'Request finance review' }).click();
 await expect(heldCard.getByRole('button', { name: 'Finance review requested' })).toBeVisible();
 assert.equal((await read(held)).status, 'draft');
 assert.equal((await pier.state()).orders.length, 1);
 assert.equal(reservationCommands.length, 2);
 await captureWidths(page, 'net-terms-credit-hold');
 await h.command('credit-policy.release', { accountId: 'cedar', revision: hold.revision, exposureFingerprint: hold.fingerprint, orderId: held.id, ceilingCents: 200000, reason: 'Finance reviewed the exact delivered total and approved this order only.' });
 await heldCard.getByRole('button', { name: 'Refresh checkout review' }).click();
 await heldCard.getByLabel(/I accept Net 30 payment terms/).check();
 await heldCard.getByRole('button', { name: 'Place order on net terms' }).click();
 await expect(heldCard.getByText('approved', { exact: true })).toBeVisible();
 assert.equal((await read(heldSelected)).totalCents, 14750);
 assert.equal((await pier.state()).orders.length, 2);
 assert.deepEqual(reservationCommands, [`barrow-${draft.id}`, `barrow-${draft.id}`, `barrow-${held.id}`]);

 const short = await prepare('Short checkout');
 await page.reload();
 await page.getByRole('button', { name: 'Orders', exact: true }).click();
 const shortSelected = await chooseDelivery(short);
 const shortPolicy = await h.api('/api/barrow/account-credit?accountId=cedar');
 await h.command('credit-policy.release', { accountId: 'cedar', revision: shortPolicy.revision, exposureFingerprint: shortPolicy.fingerprint, orderId: short.id, ceilingCents: 200000, reason: 'Finance approved this exact order for the shortfall review.' });
 shortfallCommand = `barrow-${short.id}`;
 const shortOrder = await h.command('order.checkout', checkout(shortSelected), buyer);
 assert.equal(shortOrder.status, 'shortfall');
 assert.equal(shortOrder.invoice, undefined);
 assert.equal((await fulfillment()).lines.find(row => row.orderId === short.id).backordered, '1');
 assert.deepEqual((await h.api(`/api/barrow/orders/${short.id}/confirmations`, undefined, buyer)).confirmations, []);
 shortfallCommand = undefined;
 const replenished = await h.command('order.refresh', { orderId: short.id });
 assert.equal(replenished.status, 'approved');
 assert.ok(replenished.invoice);
 assert.equal(reservationCommands.filter(id => id === `barrow-${short.id}`).length, 1);
});
