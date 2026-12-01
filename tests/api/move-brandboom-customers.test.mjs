import { runScenarios } from './scenarios.mjs'
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { installation } from './harness.mjs';
import { companyXls } from './nuorder-company-fixture.mjs';

const endpoint = '/api/barrow/imports/brandboom-customers';
const bytes = await readFile(new URL('../fixtures/brandboom/Customers.xls', import.meta.url));
const workbook = { name: 'Customers.xls', base64: bytes.toString('base64') };
const mappings = Object.fromEntries(['0007', ...Array.from({ length: 8 }, (_, index) => `BB-0${20 + index}`)]
 .map(code => [code, { pierCustomerId: `pier-${code.toLowerCase()}` }]));
mappings['0007'].email = 'ap@lune.example';
mappings['BB-022'].email = 'buy@juniper.example';
const source = { tenant: 'winter-showroom', workbook, mappings };
const approved = (input, preview) => ({ ...input, fingerprint: preview.fingerprint, reason: 'Reviewed customer and location mappings.' });

async function acceptCompanyInvitation(h, email, who) {
 const message = h.mail.requests.findLast(row => row.message.subject === 'Your company buyer invitation' && row.message.to.includes(email)).message;
 const invitation = new URL(message.text.match(/https?:\/\/[^\s<>]+\/app\?[^\s<>]+/)[0]);
 return h.command('company.accept', {
  invitationId: invitation.searchParams.get('companyInvitation'), token: invitation.searchParams.get('companyToken'),
 }, who);
}

function changeText(original, replacement) {
 assert.equal(original.length, replacement.length);
 const modified = Buffer.from(bytes);
 const index = modified.indexOf(original);
 assert.notEqual(index, -1);
 modified.write(replacement, index);
 return { ...workbook, base64: modified.toString('base64') };
}

async function verifyBrandboomCustomerLocations(t) {
 const h = await installation();
 t.after(() => h.close());
 const sample = await h.api(endpoint + '/preview', { tenant: source.tenant, workbook });
 assert.ok(sample.errors.some(error => error.includes('exact Pier customer ID')));
 assert.deepEqual(sample.accounts.find(row => row.code === '0007').emails, ['ap@lune.example', 'stock@lune.example']);

 const preview = await h.api(endpoint + '/preview', source);
 assert.deepEqual(preview.errors, []);
 assert.deepEqual(preview.counts, { sourceRows: 14, repeatedRows: 1, customers: 9, sourceLocations: 17, locations: 15,
  repeatedLocations: 0, addressesRetainedOnly: 2, newAccounts: 9, newLocations: 15 });
 assert.ok(preview.warnings.some(warning => warning.includes('identical to row')));
 assert.ok(preview.warnings.some(warning => warning.includes('Row 11 (BB-023)') && warning.includes('Only US locations')));
 assert.ok(preview.warnings.some(warning => warning.includes('BB-024') && warning.includes('no address')));
 assert.deepEqual(preview.retainedColumns, ['Phone', 'Date Added']);
 assert.deepEqual(preview.accounts.find(row => row.code === '0007').retainedEmails, ['stock@lune.example']);
 assert.ok(preview.missing.includes('orders and financial history'));
 assert.equal((await h.api('/api/barrow/export.json')).accounts.length, 0);
 const mailBefore = h.mail.deliveries.length;

 const apply = () => h.api(endpoint + '/apply', approved(source, preview));
 const applied = await Promise.all([apply(), apply()]);
 assert.equal(applied[0].id, applied[1].id);
 assert.deepEqual(applied.map(result => result.replayed).sort(), [false, true]);
 const audit = await h.db.prepare("SELECT context_json FROM bw_audit WHERE subject_id=? AND action='import.approved'").bind(applied[0].id).all();
 assert.equal(audit.results.length, 1);
 const context = JSON.parse(audit.results[0].context_json);
 assert.equal(context.revision, preview.fingerprint);
 assert.deepEqual(JSON.parse(context.reason), { reason: approved(source, preview).reason, counts: preview.counts });
 const current = await h.api(endpoint + '/preview', source);
 assert.equal(current.counts.newAccounts, 0);
 assert.equal(current.counts.newLocations, 0);
 assert.equal((await h.api(endpoint + '/apply', approved(source, current))).id, applied[0].id);

 const exported = await h.api('/api/barrow/export.json');
 assert.equal(exported.accounts.length, 9);
 assert.equal(exported.locations.length, 15);
 assert.equal(exported.sourceimports.filter(row => row.system === 'brandboom-customers').length, 1);
 assert.deepEqual(JSON.parse(exported.sourceimports.find(row => row.system === 'brandboom-customers').source_json).workbook, workbook);
 assert.equal(exported.orders.length, 0);
 assert.equal(exported.companyinvitations.length, 0);
 assert.equal(h.mail.deliveries.length, mailBefore);

 const luneId = preview.accounts.find(row => row.code === '0007').accountId;
 const { value } = await h.api('/api/barrow/accounts/by-id/' + luneId);
 assert.equal(value.name, 'Café "Lune", Mercantile');
 assert.equal(value.email, 'ap@lune.example');
 assert.equal(value.pierCustomerId, 'pier-0007');
 assert.equal(value.providerReferences.brandboom, '0007');
 assert.equal(value.lifecycle, 'on-hold');
 assert.equal(value.termsDays, 0);
 assert.deepEqual(value.prices, []);
 const { locations } = await h.api('/api/barrow/locations?accountId=' + luneId);
 assert.deepEqual(locations.map(row => [row.kind, row.value.zip, row.isDefault]), [
  ['bill-to', '02138', true], ['ship-to', '02109', true], ['ship-to', '02903', false],
 ]);
 assert.equal(locations[1].value.line2, 'Dock 2, rear');
 const alderId = preview.accounts.find(row => row.code === 'BB-020').accountId;
 assert.deepEqual((await h.api('/api/barrow/locations?accountId=' + alderId)).locations.map(row => row.kind), ['bill-to', 'ship-to']);
 assert.equal((await h.api('/api/barrow/accounts/by-id/' + preview.accounts.find(row => row.code === 'BB-022').accountId)).value.email, 'buy@juniper.example');
}

async function verifyBrandboomCustomerScope(t) {
 const h = await installation();
 t.after(() => h.close());
 const existing = await h.command('account.save', { id: 'native-company', value: {
  name: 'Native Company', email: 'native@example.test', pierCustomerId: 'pier-native', termsDays: 30, minimumCents: 500, prices: [],
 } });
 const nativeBuyer = { as: await h.signIn('native@example.test') };
 const preview = await h.api(endpoint + '/preview', source);
 const missingWorkbook = { ...source, workbook: { name: 'Customers.xls' } };
 await h.api(endpoint + '/preview', missingWorkbook, { status: 400 });
 await h.api(endpoint + '/apply', approved(missingWorkbook, preview), { status: 400 });
 const badWorkbook = { ...source, workbook: changeText('PVD', 'BOS') };
 const badCards = await h.api(endpoint + '/preview', badWorkbook);
 assert.ok(badCards.errors.some(error => error.includes('conflicts with row 3')));
 await h.api(endpoint + '/apply', approved(badWorkbook, badCards), { status: 409 });
 const conflicting = structuredClone(source);
 conflicting.mappings['BB-022'] = { email: existing.value.email, pierCustomerId: existing.value.pierCustomerId };
 const collision = await h.api(endpoint + '/preview', conflicting);
 assert.ok(collision.errors.some(error => error.includes('selected email belongs to another company')));
 assert.ok(collision.errors.some(error => error.includes('Pier customer ID is already assigned')));
 await h.api(endpoint + '/apply', approved(conflicting, collision), { status: 409 });
 const modified = structuredClone(source);
 modified.mappings['0007'].pierCustomerId = 'pier-other';
 await h.api(endpoint + '/apply', approved(modified, preview), { status: 409 });
 assert.equal((await h.api('/api/barrow/export.json')).accounts.length, 1);
 await h.api(endpoint + '/apply', approved(source, preview));

 const luneId = preview.accounts.find(row => row.code === '0007').accountId;
 const foreignEmail = { as: await h.signIn('ap@lune.example') };
 for (const who of [nativeBuyer, foreignEmail]) {
  await h.api(endpoint + '/preview', source, { ...who, status: 403 });
  await h.api(endpoint + '/apply', approved(source, preview), { ...who, status: 403 });
  await h.api('/api/barrow/accounts/by-id/' + luneId, undefined, { ...who, status: 404 });
  await h.api('/api/barrow/locations?accountId=' + luneId, undefined, { ...who, status: 404 });
  await h.api('/api/barrow/export/sourceimports.csv', undefined, { ...who, status: 403 });
 }
 assert.deepEqual((await h.api('/api/barrow/state', undefined, nativeBuyer)).accounts.map(row => row.id), [existing.id]);
 assert.deepEqual((await h.api('/api/barrow/state', undefined, foreignEmail)).accounts, []);
 assert.deepEqual(await h.api('/api/barrow/accounts/by-id/' + existing.id), existing);

 const shiftedTenant = { ...source, tenant: 'other-showroom' };
 const shifted = await h.api(endpoint + '/preview', shiftedTenant);
 assert.ok(shifted.errors.some(error => error.includes('another company')));
 await h.api(endpoint + '/apply', approved(shiftedTenant, shifted), { status: 409 });
 await h.command('account.invite', { accountId: luneId });
 await acceptCompanyInvitation(h, 'ap@lune.example', foreignEmail);
 assert.deepEqual((await h.api('/api/barrow/state', undefined, foreignEmail)).accounts.map(account => account.id), [luneId]);
 assert.equal((await h.api('/api/barrow/locations?accountId=' + luneId, undefined, foreignEmail)).locations.length, 3);
 await h.api('/api/barrow/locations?accountId=' + existing.id, undefined, { ...foreignEmail, status: 404 });

 const { members } = await h.api('/api/barrow/company/members?accountId=' + luneId);
 assert.deepEqual(members[0].rights, ['purchaser']);
 assert.equal(members[0].perOrderLimitCents, 0);
 await h.command('company.erase', { memberId: members[0].id, revision: members[0].revision, confirm: 'ERASE', reason: 'Owner reviewed source custody removal.' });
 assert.ok((await h.api('/api/barrow/export.json')).sourceimports.every(job => job.source_json === '{}'));
 await h.api(endpoint + '/apply', approved(source, preview), { status: 409 });
 const retired = await h.api(endpoint + '/preview', source);
 assert.ok(retired.errors.some(error => error.includes('retired')));

 const nextWorkbook = companyXls('Customers', [
  ['Type', 'Customer Code 1', 'Customer Code 2', 'Address Name', 'Email', 'Country', ''],
  ['', 'BB-100', '', 'Two Pines', 'one@two-pines.example', 'Canada', 'receiving@two-pines.example'],
  ['', 'BB-101', '', 'Two Pines', 'two@two-pines.example', '', ''],
 ]);
 const next = { ...source, workbook: nextWorkbook, mappings: { 'BB-100': { pierCustomerId: 'pier-bb-100' }, 'BB-101': { pierCustomerId: 'pier-bb-101' } } };
 const nextPreview = await h.api(endpoint + '/preview', next);
 assert.deepEqual(nextPreview.errors, []);
 assert.deepEqual(nextPreview.retainedColumns, ['Unnamed column 7']);
 assert.equal(nextPreview.counts.sourceLocations, 2);
 assert.equal(nextPreview.counts.addressesRetainedOnly, 2);
 assert.equal(nextPreview.counts.newAccounts, 2);
 assert.notEqual(nextPreview.accounts[0].accountId, nextPreview.accounts[1].accountId);
 const nextJob = await h.api(endpoint + '/apply', approved(next, nextPreview));
 await h.api(endpoint + '/apply', approved(source, preview), { status: 409 });
 const accountId = nextPreview.accounts[0].accountId;
 await h.command('company.invite', {
  accountId, email: 'receiving@two-pines.example', name: 'Receiving buyer', reason: 'Reviewed additional buyer.',
  policy: { rights: ['purchaser'], locations: 'all', perOrderLimitCents: 0, approvalLimitCents: 0 },
 });
 const receiving = { as: await h.signIn('receiving@two-pines.example', 'existing') };
 const nextMember = await acceptCompanyInvitation(h, 'receiving@two-pines.example', receiving);
 await h.command('company.erase', { memberId: nextMember.id, revision: nextMember.revision,
  confirm: 'ERASE', reason: 'Erase a company buyer whose email occurs only in a workbook-only field.' });
 const retiredJob = (await h.api('/api/barrow/export.json')).sourceimports.find(job => job.id === nextJob.id);
 assert.equal(retiredJob.source_json, '{}');
 assert.equal(retiredJob.report_json, '{}');
 await h.api(endpoint + '/apply', approved(next, nextPreview), { status: 409 });
}

test("Brandboom customer XLS imports reviewed locations and refuses conflicting cards", async t => {
 await runScenarios(t, [
  ["Brandboom XLS customer cards become held trade accounts with correctly scoped bill-to and ship-to locations", verifyBrandboomCustomerLocations],
  ["Brandboom move-in refuses conflicting cards, stale approvals and foreign company identities", verifyBrandboomCustomerScope],
 ])
})
