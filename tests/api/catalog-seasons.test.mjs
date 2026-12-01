import test from 'node:test';
import assert from 'node:assert/strict';
import { imageSha, jpeg } from '../fixtures/confirmation-image.mjs';
import { editSeasonalWorkbook, seasonalPier } from '../fixtures/seasonal-catalog.mjs';
import { accountValue, installation } from './harness.mjs';

const seasons = '/api/barrow/catalog-maintenance/seasons';
const ownerWorkbook = '/api/barrow/catalog-maintenance/export.xlsx';
const catalogue = account => '/api/barrow/catalogue?accountId=' + account;
const price = sku => ({ sku, unitCents: 6200, minQty: 1 });

async function editedWorkbook(h, cells) {
 const response = await h.request(ownerWorkbook);
 assert.equal(response.status, 200);
 const bytes = new Uint8Array(await response.arrayBuffer());
 return { name: 'seasonal-assortment.xlsx', base64: editSeasonalWorkbook(bytes, cells).toString('base64') };
}

test('CAT-008: a named buyer previews a staged season, the assortment switches on time, and retired open lines retain their descriptions for review', async t => {
 const before = '2027-02-01T16:00:00.000Z';
 const effectiveAt = '2027-02-15T14:30:00.000Z';
 const pierItems = [
  { id: 'oat', sku: 'OAT-1', name: 'Original toasted oat granola', unit: 'case' },
  { id: 'rye', sku: 'RYE-1', name: 'Seeded rye crisps', barcode: '000043', unit: 'case' },
 ];
 const source = seasonalPier(pierItems, ['cedar-pier', 'wren-pier'], {
  purchaseOrders: [{
   id: 'oat-incoming', status: 'committed', promiseDate: '2027-02-10', destinationWarehouse: 'New York',
   lines: [{ itemId: 'oat', quantity: '10', received: '0' }],
  }],
 });
 const h = await installation({ ...source, bindings: { ...source.bindings, BARROW_TEST_CLOCK: before } });
 t.after(() => h.close());

 await h.command('account.save', { id: 'cedar', value: { ...accountValue('cedar-pier'), prices: [price('OAT-1'), price('RYE-1')] } });
 await h.command('account.save', { id: 'wren', value: { ...accountValue('wren-pier', 'wren@example.test'), name: 'Wren Market', prices: [{ ...price('OAT-1'), unitCents: 8700 }] } });
 const cedar = { as: await h.signIn('buyer@example.test') };
 const wren = { as: await h.signIn('wren@example.test') };
 const buyerId = (await h.api('/api/barrow/state', undefined, cedar)).actor.id;
 const otherBuyerId = (await h.api('/api/barrow/state', undefined, wren)).actor.id;
 const variants = await h.command('variant.attributes', {
  revision: null, variants: [{ sku: 'RYE-1', style: 'Rye', color: 'Natural', size: 'Case' }],
 });
 await h.command('variant.image', { revision: variants.revision, sku: 'RYE-1', contentBase64: jpeg.toString('base64') });
 const winterAt = '2027-02-02T00:00:00.000Z';
 const winter = await h.api(seasons + '/stage', {
  accountId: 'cedar', name: 'Winter 2027', effectiveAt: winterAt, revision: null,
  workbook: await editedWorkbook(h, { C2: 'Winter oats', D2: 'Natural', E2: 'Case', I2: imageSha, I3: '', J3: 'removed' }),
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
 assert.equal(savedBefore.lines[0].image.sha256, imageSha);
 const oldDraft = await prepare('cedar', 'OAT-1', cedar, 'UNSUBMITTED');
 const other = await prepare('wren', 'OAT-1', wren, 'OTHER-COMPANY');
 await h.command('order.submit', { orderId: other.id, revision: other.revision }, wren);
 await h.command('catalog.refresh', { accountId: 'cedar' });
 const search = '/api/barrow/catalogue/search?accountId=cedar';
 assert.deepEqual((await h.api(search, undefined, cedar)).items.map(item => item.sku), ['OAT-1']);

 const sheet = await h.command('sheet.publish', {
  accountId: 'cedar', name: 'Winter line sheet', season: 'Winter 2027', display: 'wholesale',
  shipStart: '2027-02-01', shipEnd: '2027-02-28', skus: ['OAT-1'],
  presentation: { title: 'Winter oats', introduction: 'Winter item selection.', sections: [{ title: 'Oats', text: 'Our winter case.', skus: ['OAT-1'] }] },
 });
 const sheetUrl = '/api/barrow/line-sheets/' + sheet.id;
 const sheetPdf = async (url, who) => {
  const response = await h.request(url + '.pdf', who);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/pdf');
  return Buffer.from(await response.arrayBuffer()).toString('latin1');
 };
 assert.match(await sheetPdf(sheetUrl, cedar), /\/Subtype \/Image/);
 const campaign = await h.command('campaign.save', {
  name: 'Wren suggestion', subject: 'Your winter selection', message: 'View the case in your own catalog.',
  source: { kind: 'sheet', id: sheet.id }, filters: { accountIds: ['wren'] },
 });
 const sent = await h.command('campaign.send', { id: campaign.id, revision: campaign.revision });
 assert.equal(sent.deliveries.length, 1);
 assert.equal(sent.deliveries[0].account_id, 'wren');
 assert.doesNotMatch(await sheetPdf('/api/barrow/line-sheets/' + sent.deliveries[0].sheet_id, wren), /\/Subtype \/Image/);

 const workbook = await editedWorkbook(h, {
  J2: 'removed', B3: 'spring-variant-43', C3: 'Spring crisps', D3: 'Gold', E3: 'Case',
  F3: '{"finish":"gold & brown"}', G3: 'Snacks|Crackers', H3: 'Spring 2027',
 });
 const stageInput = { accountId: 'cedar', name: 'Spring 2027', effectiveAt, workbook, revision: null };
 assert.equal((await h.api(seasons + '/stage', stageInput, { ...cedar, status: 403 })).error.code, 'FORBIDDEN');
 assert.equal((await h.api(seasons + '/stage', { ...stageInput, effectiveAt: '2027-02-30T14:30Z' }, { status: 400 })).error.code, 'INPUT');
 const staged = await h.api(seasons + '/stage', stageInput);
 const storedDraft = JSON.parse((await h.db.prepare('SELECT value_json FROM bw_settings WHERE key=?').bind('catalog-season-draft:cedar').first()).value_json);
 assert.equal(storedDraft.variants.find(row => row.sku === 'OAT-1').listing, 'removed');
 const rye = storedDraft.variants.find(row => row.sku === 'RYE-1');
 assert.deepEqual([rye.variantKey, rye.attributes, rye.categories, rye.assortments, rye.mediaSha256, rye.itemId, rye.sourceName, rye.barcode], [
  'spring-variant-43', { finish: 'gold & brown' }, ['Crackers', 'Snacks'], ['Spring 2027'], imageSha, 'rye', 'Seeded rye crisps', '000043',
 ]);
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
 await h.command('prebook.publish', {
  id: 'winter-intake', name: 'Winter intake', opensAt: '2027-02-01T00:00:00.000Z', closesAt: '2027-02-10T00:00:00.000Z',
  revision: null, reason: 'Publish winter commitments', minimumCents: 0, depositBps: 0,
  windows: [{ id: 'ship', name: 'Winter shipment', shipDate: '2027-02-20', cancelAfter: '2027-02-25' }],
 });
 const prebookDraft = await h.command('order.prepare', {
  accountId: 'cedar', reference: 'WINTER-PREBOOK', prebook: { seasonId: 'winter-intake', windowIds: ['ship'] },
  lines: [{ sku: 'OAT-1', quantity: 2 }],
 }, cedar);
 const prebook = await h.command('order.submit', { orderId: prebookDraft.id, revision: prebookDraft.revision }, cedar);
 assert.equal((await h.api(seasons + '/schedule', { ...selection, fingerprint: preview.fingerprint }, { status: 409 })).error.code, 'CATALOG_CHANGED');
 const reviewed = await h.api(seasons + '/preview', selection);
 assert.deepEqual(reviewed.retirements, [...preview.retirements, {
  id: prebook.id, reference: 'WINTER-PREBOOK', kind: 'prebook',
  lines: [{ sku: 'OAT-1', description: 'Original toasted oat granola', style: 'Winter oats', remaining: '2', unit: 'case' }],
 }]);
 const outcomes = await Promise.all(Array.from({ length: 2 }, () => h.request(seasons + '/schedule', {
  method: 'POST', body: { ...selection, fingerprint: reviewed.fingerprint },
 })));
 assert.deepEqual(outcomes.map(response => response.status).sort(), [200, 409]);
 const scheduled = await outcomes.find(response => response.ok).json();
 assert.deepEqual(scheduled, staged);
 assert.equal((await h.api(seasons + '?accountId=cedar')).draft, null);

 await h.configure({ BARROW_TEST_CLOCK: '2027-02-15T14:29:59.999Z' });
 const beforeBoundary = await h.api(catalogue('cedar'), undefined, cedar);
 assert.deepEqual(beforeBoundary.items.map(item => item.sku), ['OAT-1']);
 assert.deepEqual(beforeBoundary.catalogSeason, winter);
 const retirementUrl = seasons + '/retirements?accountId=cedar&revision=' + scheduled.revision;
 assert.deepEqual((await h.api(retirementUrl)).retirements, reviewed.retirements);
 assert.equal((await h.api(retirementUrl, undefined, { ...wren, status: 403 })).error.code, 'FORBIDDEN');
 assert.equal((await h.api(retirementUrl.replace('cedar', 'wren'), undefined, { status: 404 })).error.code, 'NOT_FOUND');

 pierItems[0].name = 'Renamed in Pier';
 await h.configure({ BARROW_TEST_CLOCK: effectiveAt });
 assert.deepEqual((await h.api(seasons + '?accountId=cedar')).active, scheduled);
 const live = await h.api(catalogue('cedar'), undefined, cedar);
 assert.deepEqual(live.catalogSeason, scheduled);
 assert.deepEqual(live.items.map(item => [item.sku, item.style, item.color, item.size]), [['RYE-1', 'Spring crisps', 'Gold', 'Case']]);
 const stockWatches = accountId => '/api/barrow/stock-watches?accountId=' + accountId;
 assert.deepEqual((await h.api(stockWatches('cedar'), undefined, cedar)).skus, ['RYE-1']);
 assert.deepEqual((await h.api(stockWatches('wren'), undefined, wren)).skus, ['OAT-1']);
 assert.equal((await h.command('stock.watch', { accountId: 'cedar', sku: 'OAT-1', kind: 'prebook' }, { ...cedar, status: 404 })).error.code, 'NOT_FOUND');
 const pastSheet = await h.api(sheetUrl, undefined, cedar);
 assert.deepEqual(pastSheet.catalogSeason, winter);
 assert.deepEqual(pastSheet.items.map(item => [item.name, item.eligible]), [['Original toasted oat granola', false]]);
 assert.match(await sheetPdf(sheetUrl, cedar), /\/Subtype \/Image/);
 assert.deepEqual((await h.api(catalogue('wren'), undefined, wren)).items.map(item => [item.sku, item.unitCents]), [['OAT-1', 8700]]);
 assert.equal((await h.api(search, undefined, { ...cedar, status: 409 })).error.code, 'CATALOG_REFRESH');
 await h.command('catalog.refresh', { accountId: 'cedar' });
 assert.deepEqual((await h.api(search + '&style=Spring+crisps', undefined, cedar)).items.map(item => item.sku), ['RYE-1']);

 assert.equal((await prepare('cedar', 'OAT-1', cedar, 'AFTER-SPRING-OLD', 409)).error.code, 'PRICE');
 assert.equal((await h.command('order.submit', { orderId: oldDraft.id, revision: oldDraft.revision }, { ...cedar, status: 409 })).error.code, 'PRICE');
 const spring = await prepare('cedar', 'RYE-1', cedar, 'AFTER-SPRING');
 assert.deepEqual(spring.catalogSeason, scheduled);
 assert.equal(spring.lines[0].style, 'Spring crisps');
 assert.equal(spring.lines[0].catalogRevision, scheduled.revision);
 await h.command('order.submit', { orderId: spring.id, revision: spring.revision }, cedar);
 const sales = await h.api('/api/barrow/reports/sales?from=2027-02-01&to=2027-02-15');
 assert.equal(sales.rows.find(row => row.orderId === spring.id).season, 'Spring 2027');
 assert.ok(sales.bySeason.some(group => group.name === 'Spring 2027' && group.totals[0].bookedCents === 12400));
 assert.deepEqual(await h.api('/api/barrow/orders/' + initial.id, undefined, cedar), savedBefore);
 assert.deepEqual((await h.api(retirementUrl)).retirements, reviewed.retirements);
});
