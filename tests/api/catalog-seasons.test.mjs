import test from 'node:test';
import assert from 'node:assert/strict';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { accountValue, installation } from './harness.mjs';

const seasons = '/api/barrow/catalog-maintenance/seasons';
const ownerWorkbook = '/api/barrow/catalog-maintenance/export.xlsx';
const catalogue = account => '/api/barrow/catalogue?accountId=' + account;
const price = sku => ({ sku, unitCents: 6200, minQty: 1 });

async function editedWorkbook(h, cells) {
 const response = await h.request(ownerWorkbook);
 assert.equal(response.status, 200);
 const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
 const sheet = 'xl/worksheets/sheet1.xml';
 let xml = strFromU8(files[sheet]);
 for (const [cell, text] of Object.entries(cells)) {
  const pattern = new RegExp(`<c r="${cell}"[^>]*>[\\s\\S]*?</c>`);
  assert.match(xml, pattern);
  xml = xml.replace(pattern, `<c r="${cell}" t="inlineStr"><is><t>${text}</t></is></c>`);
 }
 files[sheet] = strToU8(xml);
 return { name: 'seasonal-assortment.xlsx', base64: Buffer.from(zipSync(files)).toString('base64') };
}

test('CAT-008: a named buyer previews a staged season, the assortment switches on time, and retired open lines retain their descriptions for review', async t => {
 const before = '2027-02-01T16:00:00.000Z';
 const effectiveAt = '2027-02-15T14:30:00.000Z';
 const pierOrigin = 'https://stock.example.test';
 const pierItems = [
  { id: 'oat', sku: 'OAT-1', name: 'Original toasted oat granola', unit: 'case' },
  { id: 'rye', sku: 'RYE-1', name: 'Seeded rye crisps', unit: 'case' },
 ];
 const h = await installation({
  bindings: { PIER_ORIGIN: pierOrigin, PIER_SESSION: 'synthetic-pier-session', BARROW_TEST_CLOCK: before },
  networkEdge: request => {
   if (new URL(request.url).origin !== pierOrigin) return;
   assert.equal(request.method, 'GET');
   assert.equal(new URL(request.url).pathname, '/api/pier/state');
   return Response.json({
    items: pierItems,
    parties: [{ id: 'cedar-pier', kind: 'customer' }, { id: 'wren-pier', kind: 'customer' }],
    locations: [{ id: 'bin', kind: 'bin', warehouse: 'New York' }],
    positions: pierItems.map(item => ({ itemId: item.id, locationId: 'bin', status: 'sellable', available: '24' })),
    orders: [],
   });
  },
 });
 t.after(() => h.close());

 await h.command('account.save', { id: 'cedar', value: { ...accountValue('cedar-pier'), prices: [price('OAT-1'), price('RYE-1')] } });
 await h.command('account.save', { id: 'wren', value: { ...accountValue('wren-pier', 'wren@example.test'), name: 'Wren Market', prices: [price('OAT-1')] } });
 const cedar = { as: await h.signIn('buyer@example.test') };
 const wren = { as: await h.signIn('wren@example.test') };
 const buyerId = (await h.api('/api/barrow/state', undefined, cedar)).actor.id;
 const otherBuyerId = (await h.api('/api/barrow/state', undefined, wren)).actor.id;
 const winterAt = '2027-02-02T00:00:00.000Z';
 const winter = await h.api(seasons + '/stage', {
  accountId: 'cedar', name: 'Winter 2027', effectiveAt: winterAt, revision: null,
  workbook: await editedWorkbook(h, { C2: 'Winter oats', D2: 'Natural', E2: 'Case', J3: 'removed' }),
 });
 const winterInput = { accountId: 'cedar', buyerId, revision: winter.revision };
 const winterPreview = await h.api(seasons + '/preview', winterInput);
 await h.api(seasons + '/schedule', { ...winterInput, fingerprint: winterPreview.fingerprint });
 await h.configure({ BARROW_TEST_CLOCK: winterAt });
 const prepare = (accountId, sku, as, reference, status) => h.command('order.prepare', { accountId, reference, lines: [{ sku, quantity: 2 }] }, { ...as, status });
 const initial = await prepare('cedar', 'OAT-1', cedar, 'BEFORE-SPRING');
 const submitted = await h.command('order.submit', { orderId: initial.id, revision: initial.revision }, cedar);
 const savedBefore = await h.api('/api/barrow/orders/' + initial.id, undefined, cedar);
 assert.equal(savedBefore.lines[0].name, 'Original toasted oat granola');
 await prepare('cedar', 'OAT-1', cedar, 'UNSUBMITTED');
 const other = await prepare('wren', 'OAT-1', wren, 'OTHER-COMPANY');
 await h.command('order.submit', { orderId: other.id, revision: other.revision }, wren);
 await h.command('catalog.refresh', { accountId: 'cedar' });
 const search = '/api/barrow/catalogue/search?accountId=cedar';
 assert.deepEqual((await h.api(search, undefined, cedar)).items.map(item => item.sku), ['OAT-1']);

 const workbook = await editedWorkbook(h, { J2: 'removed', C3: 'Spring crisps', D3: 'Gold', E3: 'Case', H3: 'Spring 2027' });
 const stageInput = { accountId: 'cedar', name: 'Spring 2027', effectiveAt, workbook, revision: null };
 assert.equal((await h.api(seasons + '/stage', stageInput, { ...cedar, status: 403 })).error.code, 'FORBIDDEN');
 assert.equal((await h.api(seasons + '/stage', { ...stageInput, effectiveAt: '2027-02-30T14:30Z' }, { status: 400 })).error.code, 'INPUT');
 const staged = await h.api(seasons + '/stage', stageInput);
 const selection = { accountId: 'cedar', buyerId, revision: staged.revision };
 const workspace = await h.api(seasons + '?accountId=cedar');
 assert.deepEqual(workspace.draft, staged);
 assert.deepEqual(workspace.active, winter);
 assert.deepEqual(workspace.buyers.map(person => person.id), [buyerId]);
 assert.equal((await h.api(seasons + '/preview', { ...selection, buyerId: otherBuyerId }, { status: 404 })).error.code, 'NOT_FOUND');
 const preview = await h.api(seasons + '/preview', selection);
 assert.deepEqual(preview.buyer, { id: buyerId, name: 'Trade buyer' });
 assert.deepEqual(preview.items.map(({ sku, style, unitCents }) => [sku, style, unitCents]), [['RYE-1', 'Spring crisps', 6200]]);
 assert.deepEqual(preview.retirements, [{
  id: submitted.id, reference: 'BEFORE-SPRING', kind: 'order',
  lines: [{ sku: 'OAT-1', description: 'Original toasted oat granola', style: 'Winter oats', remaining: '2', unit: 'case' }],
 }]);
 assert.equal((await h.api(seasons + '/schedule', { ...selection, fingerprint: 'stale-review' }, { status: 409 })).error.code, 'CATALOG_CHANGED');
 const scheduled = await h.api(seasons + '/schedule', { ...selection, fingerprint: preview.fingerprint });
 assert.deepEqual(scheduled, staged);
 assert.equal((await h.api(seasons + '?accountId=cedar')).draft, null);

 await h.configure({ BARROW_TEST_CLOCK: '2027-02-15T14:29:59.999Z' });
 const beforeBoundary = await h.api(catalogue('cedar'), undefined, cedar);
 assert.deepEqual(beforeBoundary.items.map(item => item.sku), ['OAT-1']);
 assert.deepEqual(beforeBoundary.catalogSeason, winter);
 const retirementUrl = seasons + '/retirements?accountId=cedar&revision=' + scheduled.revision;
 assert.deepEqual((await h.api(retirementUrl)).retirements, preview.retirements);
 assert.equal((await h.api(retirementUrl, undefined, { ...wren, status: 403 })).error.code, 'FORBIDDEN');
 assert.equal((await h.api(retirementUrl.replace('cedar', 'wren'), undefined, { status: 404 })).error.code, 'NOT_FOUND');

 pierItems[0].name = 'Renamed in Pier';
 await h.configure({ BARROW_TEST_CLOCK: effectiveAt });
 assert.deepEqual((await h.api(seasons + '?accountId=cedar')).active, scheduled);
 const live = await h.api(catalogue('cedar'), undefined, cedar);
 assert.deepEqual(live.catalogSeason, scheduled);
 assert.deepEqual(live.items.map(item => item.sku), ['RYE-1']);
 assert.deepEqual((await h.api(catalogue('wren'), undefined, wren)).items.map(item => item.sku), ['OAT-1']);
 assert.equal((await h.api(search, undefined, { ...cedar, status: 409 })).error.code, 'CATALOG_REFRESH');
 await h.command('catalog.refresh', { accountId: 'cedar' });
 assert.deepEqual((await h.api(search + '&style=Spring+crisps', undefined, cedar)).items.map(item => item.sku), ['RYE-1']);

 assert.equal((await prepare('cedar', 'OAT-1', cedar, 'AFTER-SPRING-OLD', 409)).error.code, 'PRICE');
 const spring = await prepare('cedar', 'RYE-1', cedar, 'AFTER-SPRING');
 assert.deepEqual(spring.catalogSeason, scheduled);
 assert.equal(spring.lines[0].style, 'Spring crisps');
 assert.equal(spring.lines[0].catalogRevision, scheduled.revision);
 await h.command('order.submit', { orderId: spring.id, revision: spring.revision }, cedar);
 const sales = await h.api('/api/barrow/reports/sales?from=2027-02-01&to=2027-02-15');
 assert.equal(sales.rows.find(row => row.orderId === spring.id).season, 'Spring 2027');
 assert.ok(sales.bySeason.some(group => group.name === 'Spring 2027' && group.totals[0].bookedCents === 12400));
 assert.deepEqual(await h.api('/api/barrow/orders/' + initial.id, undefined, cedar), savedBefore);
 assert.deepEqual((await h.api(retirementUrl)).retirements, preview.retirements);
});
