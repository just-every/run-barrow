import assert from 'node:assert/strict';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

export function seasonalPier(items, customerIds, { purchaseOrders = [] } = {}) {
 const origin = 'https://stock.example.test';
 return {
  bindings: { PIER_ORIGIN: origin, PIER_SESSION: 'fixture' },
  networkEdge(request) {
   const url = new URL(request.url);
   if (url.origin !== origin) return;
   assert.equal(request.method, 'GET');
   assert.equal(url.pathname, '/api/pier/state');
   return Response.json({
    items,
    parties: customerIds.map(id => ({ id, kind: 'customer' })),
    locations: [{ id: 'bin', kind: 'bin', warehouse: 'New York' }],
    positions: items.map(item => ({ itemId: item.id, locationId: 'bin', status: 'sellable', available: '24' })),
    purchaseOrders,
    orders: [],
   });
  },
 };
}

export function editSeasonalWorkbook(bytes, cells) {
 const files = unzipSync(bytes);
 const sheet = 'xl/worksheets/sheet1.xml';
 let xml = strFromU8(files[sheet]);
 for (const [cell, text] of Object.entries(cells)) {
  const pattern = new RegExp(`<c r="${cell}"[^>]*>[\\s\\S]*?</c>`);
  assert.match(xml, pattern);
  xml = xml.replace(pattern, () => `<c r="${cell}" t="inlineStr"><is><t>${text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</t></is></c>`);
 }
 files[sheet] = strToU8(xml);
 return Buffer.from(zipSync(files));
}
