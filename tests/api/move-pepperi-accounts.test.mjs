import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { accountValue, archive, installation, restore } from './harness.mjs'

const base = '/api/barrow/imports/pepperi-accounts'
const fixture = new URL('../fixtures/pepperi/Accounts.xlsx', import.meta.url)

test('Pepperi Accounts export imports reviewed new companies exactly once and preserves company boundaries', async t => {
  const h = await installation()
  t.after(() => h.close())
  const native = await h.command('account.save', { id: 'existing', value: accountValue('pier-existing') })
  const buyer = { as: await h.signIn(native.value.email) }
  const mailBefore = h.mail.deliveries.length
  const bytes = await readFile(fixture)
  const accounts = Object.fromEntries(['0007', ...Array.from({ length: 12 }, (_, i) => `ST-${String(i + 2).padStart(3, '0')}`)]
    .map((code, i) => [code, { pierCustomerId: `pier-stockist-${i + 1}` }]))
  accounts['ST-003'].email = 'orders@despensaines.example'
  const input = { tenant: '12345', workbook: { name: 'Accounts.xlsx', base64: bytes.toString('base64') }, accounts }
  const preview = (source = input, opts) => h.api(base + '/preview', source, opts)
  const approve = (source, { fingerprint }) => ({
    ...source, fingerprint, reason: 'Reviewed Pepperi accounts and exact Pier customer mappings.',
  })
  const apply = (body, opts) => h.api(base + '/apply', body, opts)
  const count = async table => (await h.db.prepare(`SELECT count(*) AS n FROM ${table}`).first()).n

  const missingEmail = structuredClone(input)
  delete missingEmail.accounts['ST-003'].email
  assert.match((await preview(missingEmail, { status: 400 })).error.message, /row 4.*email/i)

  const workbook = unzipSync(bytes)
  const sheet = 'xl/worksheets/sheet1.xml'
  const xml = strFromU8(workbook[sheet])
  const lastDuplicate = xml.lastIndexOf('Orders@PleinAir.Example')
  assert.ok(lastDuplicate > xml.indexOf('Orders@PleinAir.Example'))
  workbook[sheet] = strToU8(xml.slice(0, lastDuplicate) + xml.slice(lastDuplicate).replace('Orders@PleinAir.Example', 'other@pleinair.example'))
  const conflicting = { ...input, workbook: { ...input.workbook, base64: Buffer.from(zipSync(workbook)).toString('base64') } }
  assert.match((await preview(conflicting, { status: 400 })).error.message, /row 16 conflicts with row 2/i)

  const report = await preview()
  assert.equal(report.sourceRows, 14)
  assert.equal(report.companies.length, 13)
  assert.deepEqual(report.errors, [])
  assert.match(report.duplicates[0], /Row 16.*row 2.*0007/)
  assert.deepEqual(report.skippedFields.map(field => field.heading), ['Phone', 'Creation Date', 'Price list name'])
  assert.equal(report.skippedFields.find(field => field.heading === 'Creation Date').populatedRows, 13)
  assert.deepEqual(report.reconciliation, {
    source: { rows: 14, accounts: 13, totalsByCurrency: {} },
    planned: { accounts: 13, totalsByCurrency: {} },
    repeatedRows: 1,
  })
  workbook[sheet] = strToU8(xml.replace('A1:I16', 'A1:J16')
    .replace(/<row r="2"[^>]*>.*?<\/row>/, row => row.replace('</row>', '<c r="J2" t="inlineStr"><is><t>Extra field</t></is></c></row>')))
  const unheaded = await preview({ ...input, workbook: { ...input.workbook, base64: Buffer.from(zipSync(workbook)).toString('base64') } })
  assert.deepEqual(unheaded.skippedFields.at(-1), { column: 10, heading: '', populatedRows: 1 })
  const [first, , third] = report.companies
  assert.equal(first.code, '0007')
  assert.deepEqual(first.value, {
    name: 'Café "Plein Air", Marché', email: 'orders@pleinair.example', pierCustomerId: 'pier-stockist-1',
    termsDays: 0, minimumCents: 0, prices: [], city: 'Montréal', state: 'QC',
    lifecycle: 'on-hold', providerReferences: { pepperi: '0007' },
  })
  assert.equal(third.value.email, 'orders@despensaines.example')
  assert.equal(report.companies.find(company => company.code === 'ST-011').value.city, undefined)
  const legacy = await readFile(new URL('../fixtures/pepperi/Accounts-custom.xls', import.meta.url))
  const custom = {
    ...input,
    workbook: { name: 'Accounts-custom.xls', base64: legacy.toString('base64') },
    columns: { code: 'Customer Number', name: 'Store' },
  }
  const legacyPreview = await preview(custom)
  assert.deepEqual(legacyPreview.companies, report.companies)
  await preview({ ...custom, columns: { code: 'Missing header' } }, { status: 400 })
  assert.equal(await count('bw_accounts'), 1)
  assert.equal(await count('bw_platform_imports'), 0)

  const changed = structuredClone(input)
  changed.accounts['0007'].pierCustomerId = 'pier-replacement'
  assert.equal((await apply(approve(changed, report), { status: 409 })).error.code, 'IMPORT_CHANGED')
  const nativeCollision = structuredClone(input)
  nativeCollision.accounts['0007'].pierCustomerId = native.value.pierCustomerId
  const collision = await preview(nativeCollision)
  assert.match(collision.errors[0], /Row 2.*Pier customer ID/)
  await apply(approve(nativeCollision, collision), { status: 409 })
  await preview(input, { ...buyer, status: 403 })
  await apply(approve(input, report), { ...buyer, status: 403 })
  await preview(input, { headers: { origin: 'https://elsewhere.example' }, status: 403 })
  assert.equal(await count('bw_accounts'), 1)

  const approved = approve(input, report)
  const results = await Promise.all([apply(approved), apply(approved)])
  assert.deepEqual(results.map(result => result.replayed).sort(), [false, true])
  assert.equal(results[0].id, results[1].id)
  assert.equal((await preview()).id, results[0].id)
  assert.equal(await count('bw_accounts'), 14)
  assert.equal(await count('bw_platform_imports'), 1)
  assert.equal(await count('bw_company_invites'), 0)
  assert.equal(h.mail.deliveries.length, mailBefore)
  const retainedImport = async owner => (await owner.api('/api/barrow/export.json')).sourceimports.find(row => row.id === results[0].id)
  const retained = await retainedImport(h)
  assert.deepEqual(JSON.parse(retained.source_json).workbook, {
    ...input.workbook, sha256: createHash('sha256').update(bytes).digest('hex'),
  })
  const approval = await h.db.prepare("SELECT actor_id, context_json FROM bw_audit WHERE action='import.approved' AND subject_id=?").bind(retained.id).first()
  assert.equal(approval.actor_id, retained.actor_id)
  const context = JSON.parse(approval.context_json)
  assert.equal(context.revision, report.fingerprint)
  assert.deepEqual(JSON.parse(context.reason), { reason: approved.reason, ...report.reconciliation })
  assert.equal((await h.api('/api/barrow/export.json', undefined, buyer)).sourceimports, undefined)
  const restored = await installation()
  t.after(() => restored.close())
  const lines = await archive(h)
  await restore(restored, lines)
  assert.deepEqual(await retainedImport(restored), retained)
  for (const company of report.companies) {
    const saved = await h.api('/api/barrow/accounts/by-id/' + company.id)
    assert.deepEqual(saved.value, company.value)
  }

  const otherTenant = { ...input, tenant: '98765' }
  const otherReport = await preview(otherTenant)
  assert.notEqual(otherReport.companies[0].id, first.id)
  assert.equal(otherReport.errors.length, 13)
  await apply(approve(otherTenant, otherReport), { status: 409 })
  await h.api('/api/barrow/accounts/by-id/' + first.id, undefined, { ...buyer, status: 404 })
  assert.deepEqual(await h.api('/api/barrow/accounts/by-id/existing'), native)

  const edited = await h.command('account.save', {
    id: first.id, revision: report.fingerprint, value: { ...first.value, termsDays: 30 },
  })
  assert.equal((await apply(approved)).replayed, true)
  assert.deepEqual(await h.api('/api/barrow/accounts/by-id/' + first.id), edited)
  await h.command('account.invite', { accountId: first.id })
  assert.equal(await count('bw_company_invites'), 1)
  const invited = { as: await h.signIn(first.value.email, 'existing') }
  await h.api('/api/barrow/accounts/by-id/' + first.id, undefined, { ...invited, status: 404 })
  await h.api('/api/barrow/accounts/by-id/existing', undefined, { ...invited, status: 404 })
  const message = h.mail.deliveries.find(({ message }) => message.subject === 'Your company buyer invitation').message
  const link = new URL(message.text.match(/https?:\/\/[^\s<>]+\/app\?[^\s<>]+/)[0])
  await h.command('company.accept', {
    invitationId: link.searchParams.get('companyInvitation'), token: link.searchParams.get('companyToken'),
  }, invited)
  assert.equal((await h.api('/api/barrow/accounts/by-id/' + first.id, undefined, invited)).id, first.id)
  await h.api('/api/barrow/accounts/by-id/' + third.id, undefined, { ...invited, status: 404 })
  await h.api('/api/barrow/accounts/by-id/existing', undefined, { ...invited, status: 404 })

  await h.command('account.erase', { accountId: third.id, confirm: 'ERASE' })
  assert.equal((await apply(approved, { status: 409 })).error.code, 'IMPORT_RETIRED')
  const retired = await retainedImport(h)
  assert.deepEqual([retired.source_json, retired.report_json], ['{}', '{}'])
  assert.equal(await count('bw_accounts'), 13)
  assert.match((await preview(changed)).errors.join(' '), /Row 4/)
})
