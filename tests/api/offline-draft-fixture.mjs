import assert from 'node:assert/strict';
import { accountValue, activateStaff, installation } from './harness.mjs';

export async function offlineDraftFixture(t, options = {}) {
 const items = [
  { id: 'oat', sku: 'OAT-1', name: 'Toasted oat granola', unit: 'case' },
  { id: 'rye', sku: 'RYE-1', name: 'Rye crisps', unit: 'case' },
  { id: 'tea', sku: 'TEA-1', name: 'Black tea', unit: 'case' },
 ];
 const origin = 'https://inventory.example.test';
 const parties = [{ id: 'cedar-customer', kind: 'customer' }, { id: 'birch-customer', kind: 'customer' }];
 const available = new Map(items.map(item => [item.sku, '12']));
 const upstream = [];
 const h = await installation({
  ...options,
  bindings: { PIER_ORIGIN: origin, PIER_SESSION: 'synthetic-inventory-session' },
  networkEdge(request) {
   const url = new URL(request.url);
   if (url.origin !== origin) return;
   upstream.push([request.method, url.pathname]);
   assert.deepEqual(upstream.at(-1), ['GET', '/api/pier/state']);
   return Response.json({
    parties, items, locations: [{ id: 'shelf', kind: 'bin', warehouse: 'New York' }], orders: [],
    positions: items.map(item => ({ itemId: item.id, locationId: 'shelf', status: 'sellable', available: available.get(item.sku) })),
   });
  },
 });
 t.after(() => h.close());
 const prices = items.map(({ sku }) => ({ sku, unitCents: 2000, minQty: 1 }));
 let cedar = await h.command('account.save', { id: 'cedar', value: { ...accountValue(parties[0].id), minimumCents: 0, prices, territory: 'East' } });
 await h.command('account.save', { id: 'birch', value: { ...accountValue(parties[1].id, 'birch@example.test'), name: 'Birch Hollow', prices, territory: 'West' } });
 const rep = await activateStaff(h, 'market-rep@example.test', { role: 'rep', accounts: [], warehouses: [], reports: [], discountLimitCents: 0, stockExceptionLimitCents: 0 });
 await h.command('rep.assign', { userId: rep.id, kind: 'territory', target: 'East', reason: 'The rep sells the East.' });
 return {
  h, rep, available, upstream, items,
  async prices(update) {
   cedar = await h.command('account.save', { ...cedar, value: { ...cedar.value, prices: update(cedar.value.prices) } });
  },
  async terms(termsDays) {
   cedar = await h.command('account.save', { ...cedar, value: { ...cedar.value, termsDays } });
  },
 };
}
