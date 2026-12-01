import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { offlineDraftFixture } from './offline-draft-fixture.mjs';

test('REP-003: offline sync is a scoped, idempotent draft command that checks changed assortment and credit', async t => {
 const { h, rep, items, prices, terms, upstream } = await offlineDraftFixture(t);
 const catalogue = () => h.api('/api/barrow/catalogue?accountId=cedar&offline=1', undefined, rep.who);
 const draft = async sku => {
  const { items, currency, offline } = await catalogue();
  const item = items.find(item => item.sku === sku);
  return {
   key: randomUUID(), actorId: rep.id, accountId: 'cedar', currency, creditRevision: offline.creditRevision, termsDays: offline.termsDays,
   reference: `Market ${sku}`, lines: [{ sku, quantity: 2, buyerSku: `BUY-${sku}` }],
   prices: [{ sku, itemId: item.itemId, unit: item.unit, unitCents: item.unitCents, lineCents: 2 * item.unitCents }],
  };
 };
 const sync = (payload, options = {}) => h.command('order.sync-draft', payload, { ...rep.who, ...options });
 const changed = async (payload, code, status = 409, options) => {
  assert.equal((await sync(payload, { status, ...options })).error.code, code);
 };
 const unchanged = await draft('OAT-1');
 const [saved, replay] = await Promise.all([sync(unchanged), sync(unchanged)]);
 assert.deepEqual(replay, saved);
 await changed({ ...unchanged, reference: 'Different basket' }, 'OFFLINE_DRAFT_KEY');
 await changed({ ...unchanged, accountId: 'birch' }, 'NOT_FOUND', 404);
 await changed(unchanged, 'FORBIDDEN', 403, { as: h.cookie });

 const retired = await draft('RYE-1');
 await prices(rows => rows.filter(row => row.sku !== 'RYE-1'));
 await changed(retired, 'ASSORTMENT_CHANGED');
 const changedUnit = await draft('TEA-1');
 items.find(item => item.sku === 'TEA-1').unit = 'box';
 await changed(changedUnit, 'ASSORTMENT_CHANGED');
 const staleTerms = await draft('TEA-1');
 await terms(15);
 await changed(staleTerms, 'CREDIT_CHANGED');
 const staleCredit = await draft('TEA-1');
 await h.command('credit-policy.save', { accountId: 'cedar', revision: null, currency: 'USD', limitCents: 3000, termsDays: 15, reason: 'Reviewed market credit.' });
 await changed(staleCredit, 'CREDIT_CHANGED');
 await changed(await draft('TEA-1'), 'CREDIT_LIMIT');
 assert.deepEqual(await sync(unchanged), saved, 'a lost acknowledgment replays even after commercial inputs change');
 const orders = (await h.api('/api/barrow/orders/history', undefined, rep.who)).orders;
 assert.deepEqual(orders.map(({ id, status, preparedBy, submittedBy, pierOrderId }) => [id, status, preparedBy, submittedBy, pierOrderId]), [[saved.id, 'draft', rep.id, undefined, undefined]]);
 assert.equal(orders[0].termsDays, unchanged.termsDays);
 assert.equal(orders[0].lines[0].buyerSku, 'BUY-OAT-1');
 assert.ok(upstream.length && upstream.every(([method]) => method === 'GET'));
});
