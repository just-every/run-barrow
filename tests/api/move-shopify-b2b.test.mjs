import { runScenarios } from './scenarios.mjs'
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { installation } from './harness.mjs';

const door = '/api/barrow/imports/shopify-b2b';
const csv = await readFile(new URL('../../fixtures/shopify-b2b-customers.csv', import.meta.url), 'utf8');
const file = { name: 'customers_export.csv', csv: '\ufeff' + csv.replaceAll('\n', '\r\n') };
const select = (row, companyId, pierCustomerId, extra = {}) => ({
  row, companyId, pierCustomerId, shipTo: false, ...extra,
});
const input = {
  shop: 'northwind-goods.myshopify.com', file,
  selections: [
    select(2, '3778915041302', 'pier-cedre', { shipTo: true }),
    select(3, '3778915041303', 'pier-field-notes'),
    select(11, '3778915041311', 'pier-wildglass', { companyName: 'Wildglass Studio' }),
  ],
};
const approve = (source, preview) => ({
  ...source, fingerprint: preview.fingerprint, reason: 'Reviewed primary contacts and exact Pier customer IDs.',
});

async function verifyShopifyProfileImport(t) {
  const h = await installation();
  t.after(() => h.close());
  const inspection = await h.api(door + '/preview', { ...input, selections: [] });
  assert.equal(inspection.source.rows, 15);
  assert.equal(inspection.matches, false);
  assert.match(inspection.rows.find(row => row.row === 5).issue, /valid email/);
  assert.match(inspection.rows.find(row => row.row === 12).issue, /Conflicting/);
  assert.match(inspection.rows.find(row => row.row === 14).issue, /Conflicting/);
  assert.match(inspection.rows.find(row => row.row === 16).issue, /Duplicate of row 3/);

  const preview = await h.api(door + '/preview', input);
  assert.equal(preview.matches, true, preview.errors.join('\n'));
  assert.deepEqual(preview.source, { rows: 15, selected: 3, skipped: 12 });
  assert.deepEqual(preview.planned, { accounts: 3, preserved: 0, shipTos: 1 });
  const [cedre, fieldNotes, wildglass] = preview.accounts;
  assert.equal(cedre.name, 'Maison « Cèdre », Inc.');
  assert.equal(cedre.email, 'orders@maisoncedre.example');
  assert.equal(cedre.shipTo.line2, 'Suite "B"');
  assert.equal(cedre.shipTo.zip, '02108');
  assert.equal(fieldNotes.name, 'Field Notes "Mercantile"');
  assert.equal(wildglass.name, 'Wildglass Studio');
  const omitted = new Map(preview.unimportedFields.map(row => [row.row, row.fields]));
  for (const field of ['First Name', 'Last Name', 'Total Spent', 'Total Orders', 'Note', 'Tax Exempt',
    'Accepts Email Marketing', 'Accepts SMS Marketing', 'Tags', 'customer.metafields.wholesale.approved_on'])
    assert.ok(omitted.get(2).includes(field), field);
  assert.ok(!omitted.get(2).some(field => ['Email', 'Default Address Company', 'Default Address Zip'].includes(field)));
  assert.ok(omitted.get(3).includes('Default Address Address1'));
  assert.ok(!omitted.get(3).includes('Default Address Address2'));
  assert.equal((await h.api('/api/barrow/export.json')).accounts.length, 0);

  const approval = approve(input, preview);
  const responses = await Promise.all([h.api(door + '/apply', approval), h.api(door + '/apply', approval)]);
  assert.equal(responses[0].id, responses[1].id);
  assert.deepEqual(responses.map(row => row.replayed).sort(), [false, true]);
  assert.equal((await h.api(door + '/apply', approval)).replayed, true);
  const repeatedPreview = await h.api(door + '/preview', input);
  const repeated = await h.api(door + '/apply', approve(input, repeatedPreview));
  assert.equal(repeated.id, responses[0].id);
  assert.equal(repeated.replayed, true);
  const revisedExport = { ...input, file: { ...file, name: 'customers_export_2.csv' } };
  const revisedPreview = await h.api(door + '/preview', revisedExport);
  assert.deepEqual(revisedPreview.planned, { accounts: 0, preserved: 3, shipTos: 0 });
  assert.ok(revisedPreview.unimportedFields.find(row => row.row === 2).fields.includes('Default Address Zip'));
  await h.api(door + '/apply', approve(revisedExport, revisedPreview));

  const exported = await h.api('/api/barrow/export.json');
  assert.deepEqual(exported.accounts.map(row => row.id).sort(), preview.accounts.map(row => row.id).sort());
  const { value } = await h.api('/api/barrow/accounts/by-id/' + cedre.id);
  assert.deepEqual(value, {
    name: cedre.name, email: cedre.email, pierCustomerId: 'pier-cedre', termsDays: 0,
    minimumCents: 0, prices: [], currency: 'USD', lifecycle: 'on-hold',
    providerReferences: { 'shopify-b2b': 'northwind-goods.myshopify.com/3778915041302' },
  });
  const { locations } = await h.api('/api/barrow/locations?accountId=' + cedre.id);
  assert.equal(locations.length, 1);
  assert.equal(locations[0].kind, 'ship-to');
  assert.equal(locations[0].isDefault, true);
  assert.deepEqual(locations[0].value, cedre.shipTo);
  assert.equal(exported.companyusers.length, 0);
  assert.equal(exported.companyinvitations.length, 0);
  assert.equal(exported.orders.length, 0);
  assert.equal(h.mail.deliveries.length, 0);
  assert.equal(exported.sourceimports.length, 2);
  const receipt = exported.sourceimports.find(row => row.id === responses[0].id);
  assert.deepEqual(JSON.parse(receipt.report_json).unimportedFields, preview.unimportedFields);
  assert.equal(JSON.parse(receipt.source_json).fileSha256, createHash('sha256').update(file.csv).digest('hex'));
  assert.doesNotMatch(JSON.stringify(exported.sourceimports), /jules@|2026-08-19|Dock B/);

  const unrelated = await h.command('account.save', {
    id: 'unrelated-trade', value: { name: 'Juniper Cabinet', email: 'buyer@juniper-cabinet.example',
      pierCustomerId: 'pier-juniper-cabinet', termsDays: 30, minimumCents: 0, prices: [] },
  });
  const buyer = { as: await h.signIn(unrelated.value.email) };
  const buyerState = await h.api('/api/barrow/state', undefined, buyer);
  assert.deepEqual(buyerState.accounts.map(account => account.id), [unrelated.id]);
  await h.api('/api/barrow/accounts/by-id/' + cedre.id, undefined, { ...buyer, status: 404 });
  await h.api('/api/barrow/locations?accountId=' + cedre.id, undefined, { ...buyer, status: 404 });
  assert.equal((await h.request('/api/barrow/export/sourceimports.csv', buyer)).status, 403);

  assert.equal((await h.command('account.invite', { accountId: fieldNotes.id })).status, 'invitation requested');
  const invitation = h.mail.requests.find(row => row.message.to.includes(fieldNotes.email)
    && row.message.subject === 'Your company buyer invitation');
  assert.ok(invitation, 'The native invite action sends a company invitation');
  const link = new URL(invitation.message.text.match(/https?:\/\/[^\s<>]+\/app\?[^\s<>]+/)[0]);
  const accept = { invitationId: link.searchParams.get('companyInvitation'), token: link.searchParams.get('companyToken') };
  const invited = { as: await h.signIn(fieldNotes.email, 'existing') };
  await h.api('/api/barrow/accounts/by-id/' + fieldNotes.id, undefined, { ...invited, status: 404 });
  await h.command('company.accept', accept, { ...buyer, status: 404 });
  await h.command('company.accept', accept, invited);
  assert.deepEqual((await h.api('/api/barrow/state', undefined, invited)).accounts.map(row => row.id), [fieldNotes.id]);
  await h.api('/api/barrow/accounts/by-id/' + cedre.id, undefined, { ...invited, status: 404 });

  const closing = await h.api('/api/barrow/accounts/by-id/' + wildglass.id);
  await h.command('account.save', { ...closing, value: { ...closing.value, lifecycle: 'closed' } });
  const closed = await h.command('account.invite', { accountId: wildglass.id }, { status: 409 });
  assert.equal(closed.error.code, 'ACCOUNT_CLOSED');
  assert.ok(!h.mail.requests.some(row => row.message.to.includes(wildglass.email)));

  await h.command('account.erase', { accountId: cedre.id, confirm: 'ERASE' });
  const refused = await h.api(door + '/apply', approval, { status: 409 });
  assert.match(refused.error.message, /custody was erased/);
  const erasedSource = await h.api(door + '/preview', input);
  assert.match(erasedSource.errors.join('\n'), /Row 2.*custody was erased/);
  const otherCompany = await h.api(door + '/preview', { ...input, selections: [input.selections[1]] });
  assert.equal(otherCompany.matches, true);
  assert.deepEqual(otherCompany.planned, { accounts: 0, preserved: 1, shipTos: 0 });
}

async function verifyShopifyScope(t) {
  const h = await installation();
  t.after(() => h.close());
  const other = await installation();
  t.after(() => other.close());

  const invalid = { ...input, selections: [
    select(5, '2', 'pier-no-email'),
    select(10, '3', 'pier-north-spruce', { shipTo: true }),
    select(14, '4', 'pier-red-clay'),
    select(16, '5', 'pier-duplicate'),
  ] };
  const unresolved = await h.api(door + '/preview', invalid);
  assert.equal(unresolved.matches, false);
  assert.deepEqual(unresolved.errors.map(message => message.split(':')[0]), ['Row 5', 'Row 10', 'Row 14', 'Row 16']);
  assert.match(unresolved.errors[1], /US default address/);
  await h.api(door + '/apply', approve(invalid, unresolved), { status: 409 });
  await h.api(door + '/preview', { ...input, file: { ...file, csv: 'First Name,Email\nLee,lee@example.test' } }, { status: 400 });

  const good = await h.api(door + '/preview', input);
  const approval = approve(input, good);
  await h.api(door + '/apply', approval, { headers: { origin: 'https://other.example.test' }, status: 403 });
  await other.api(door + '/apply', approval, { status: 409 });
  await h.api(door + '/apply', { ...approval, shop: 'other-store.myshopify.com' }, { status: 409 });

  const incumbent = await h.command('account.save', {
    id: 'existing-trade', value: { name: 'Already in Barrow', email: 'existing@example.test',
      pierCustomerId: 'pier-field-notes', termsDays: 21, minimumCents: 1500, prices: [] },
  });
  const conflicting = await h.api(door + '/preview', input);
  assert.equal(conflicting.matches, false);
  assert.match(conflicting.errors[0], /Row 3.*already in use/);
  await h.api(door + '/apply', approval, { status: 409 });
  const after = await h.api('/api/barrow/accounts/by-id/' + incumbent.id);
  assert.deepEqual(after, incumbent);
  assert.equal((await h.api('/api/barrow/export.json')).accounts.length, 1);
  assert.equal((await other.api('/api/barrow/export.json')).accounts.length, 0);

  const buyer = { as: await h.signIn('existing@example.test') };
  await h.api(door + '/preview', input, { ...buyer, status: 403 });
  await h.api(door + '/apply', approval, { ...buyer, status: 403 });
  await h.api('/api/barrow/accounts/by-id/' + good.accounts[0].id, undefined, { ...buyer, status: 404 });
}

async function verifyShopifyDuplicateReview(t) {
  const h = await installation();
  t.after(() => h.close());
  const value = { name: 'Ｍaison   « CÈDRE », Inc.', email: 'native@example.test',
    pierCustomerId: 'pier-native', termsDays: 30, minimumCents: 0, prices: [] };
  const incumbent = await h.command('account.save', { value });
  const combined = { ...input, selections: [input.selections[0],
    { ...input.selections[1], companyName: 'Maison « Cèdre », Inc.' }] };
  const preview = await h.api(door + '/preview', combined);
  assert.equal(preview.matches, true);
  assert.deepEqual(preview.duplicateCompanies, [
    { row: 2, native: [{ id: incumbent.id, revision: incumbent.revision }], sourceRows: [3] },
    { row: 3, native: [{ id: incumbent.id, revision: incumbent.revision }], sourceRows: [2] },
  ]);
  assert.ok(preview.unimportedFields.find(row => row.row === 3).fields.includes('Default Address Company'));

  const changed = await h.command('account.save', { ...incumbent, value: { ...value, termsDays: 45 } });
  await h.api(door + '/apply', approve(combined, preview), { status: 409 });
  const updated = await h.api(door + '/preview', combined);
  assert.equal(updated.duplicateCompanies[0].native[0].revision, changed.revision);
  await h.api(door + '/apply', approve(combined, updated));
  assert.deepEqual(await h.api('/api/barrow/accounts/by-id/' + incumbent.id), changed);
  assert.equal((await h.api('/api/barrow/export.json')).accounts.length, 3);
}

test("Shopify B2B move-in applies reviewed profiles and refuses ambiguous or stale approvals", async t => {
 await runScenarios(t, [
  ["Shopify B2B CSV reviews profiles, creates held accounts once and leaves access and commercial authority untouched", verifyShopifyProfileImport],
  ["Shopify B2B move-in refuses ambiguous rows, other companies’ identities and approvals from a different installation", verifyShopifyScope],
  ["Shopify B2B approvals bind normalized duplicate names and their current account revisions", verifyShopifyDuplicateReview],
 ])
})
