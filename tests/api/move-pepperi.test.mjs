import { runScenarios } from './scenarios.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { accountValue, installation } from './harness.mjs'
import { pepperiInput } from './pepperi-fixture.mjs'

const base = '/api/barrow/imports/pepperi'
async function fixture(t) {
  const pierRequests = []
  const h = await installation({
    bindings: { PIER_ORIGIN: 'https://stock.example.test', PIER_SESSION: 'synthetic-stock-session' },
    networkEdge: request => {
      if (new URL(request.url).hostname === 'stock.example.test') {
        pierRequests.push(request.method)
        return new Response(null, { status: 503 })
      }
    },
  })
  t.after(() => h.close())
  const account = accountValue('cedar-in-pier')
  await h.command('account.save', { id: 'cedar', value: {
    ...account, prices: [{...account.prices[0], minQty: 3}, {sku: 'TEA-1', unitCents: 1175, minQty: 2}],
  } })
  await h.command('account.save', { id: 'other', value: { ...account, name: 'Other Shop', email: 'other@example.test', pierCustomerId: 'other-in-pier' } })
  return { h, pierRequests }
}

async function verifyPepperiHistory(t) {
  const { h, pierRequests } = await fixture(t)
  const input = pepperiInput()
  const before = await h.api('/api/barrow/accounts/by-id/cedar')
  const other = await h.api('/api/barrow/accounts/by-id/other')
  const report = await h.api(base + '/preview', input)
  assert.equal(report.matches, true, JSON.stringify(report.errors))
  assert.deepEqual(report.source, { documents: 2, lines: 2, lists: 0, listLines: 0, variants: 2, parentStyles: 1 })
  assert.deepEqual(report.planned, { ...report.source, newDocuments: 2, newLists: 0 })
  assert.deepEqual(report.totals, report.plannedTotals)
  assert.deepEqual(report.byStatus, report.plannedByStatus)
  assert.deepEqual(report.totals.map(row => [row.currency, row.quantity, row.totalCents, row.shippingCents]), [
    ['CAD', 4, 3440, 0], ['USD', 6, 8235, 825],
  ])
  assert.deepEqual(report.pepperi.items.map(item => [item.id, item.itemCode, item.parent, item.sku]), [
    ['201','PP-OATS',true,''], ['202','PP-OATS-B',false,'OAT-1'], ['203','PP-TEA',false,'TEA-1'],
  ])
  assert.deepEqual(report.quantityRules.map(rule => [rule.sku, rule.planned]), [
    ['OAT-1', {casePack: 6, increment: 3}], ['TEA-1', {casePack: 4, increment: 2}],
  ])
  assert.equal(report.pepperi.orders[0].name, 'pp-order-12.txt')
  assert.equal((await h.api(base)).history.length, 0)
  assert.deepEqual(await h.api('/api/barrow/accounts/by-id/cedar'), before)

  const approved = { ...input, fingerprint: report.fingerprint, reason: 'Reviewed mapped items and exact source totals.' }
  const transaction = await Promise.all([h.api(base + '/apply', approved), h.api(base + '/apply', approved)])
  assert.equal(transaction.filter(result => result.replayed).length, 1)
  const first = transaction.find(result => result.id)
  assert.equal(first.fingerprint, report.fingerprint)
  assert.equal((await h.api(base + '/apply', approved)).replayed, true)
  const reexported = pepperiInput('xls')
  reexported.orders[0].name = 'pp-order-12.xml'
  const again = await h.api(base + '/preview', reexported)
  assert.equal(again.matches, true)
  assert.equal(again.planned.newDocuments, 0)
  assert.deepEqual(again.quantityRules, [])
  await h.api(base + '/apply', { ...reexported, fingerprint: again.fingerprint, reason: 'Reviewed the same orders and binary Excel item export.' })
  const { history, imports } = await h.api(base)
  assert.equal(imports.length, 2)
  const order = history.find(row => row.source_id === 'PP-12').value
  assert.equal(history.length, 2)
  assert.equal(order.label, 'retained source history')
  assert.equal(order.sourceFacts.customerExternalId, 'PP-CEDAR')
  assert.equal(order.sourceFacts.internalId, '5512')
  assert.equal(order.lines[0].original.ItemExternalID, 'PP-OATS-B')
  assert.equal(order.lines[0].quantity, 6)
  assert.equal(order.lines[0].unitCents, 1235)
  assert.equal(JSON.parse(imports.find(row => row.id === first.id).source_json).artifacts[1].xml, input.orders[0].xml)
  assert.deepEqual((await h.api('/api/barrow/accounts/by-id/cedar')).value.prices, [
    {sku:'OAT-1',unitCents:6500,minQty:3,casePack:6,increment:3},
    {sku:'TEA-1',unitCents:1175,minQty:2,casePack:4,increment:2},
  ])
  assert.deepEqual(await h.api('/api/barrow/accounts/by-id/other'), other)
  const exported = await h.api('/api/barrow/export.json')
  assert.equal(exported.orders.length, 0)
  assert.equal(exported.lists.length, 0)
  assert.equal(exported.sourcehistory.length, 2)
  const event = (await h.api('/api/barrow/audit?action=import.approved')).events.find(event => event.revision === report.fingerprint)
  assert.deepEqual(JSON.parse(event.reason), {
    reason: approved.reason, source: report.source, planned: report.planned, totals: report.totals, plannedTotals: report.plannedTotals,
  })
  assert.deepEqual(pierRequests, [])
}

async function verifyPepperiReviewRefusals(t) {
  const { h } = await fixture(t)
  const input = pepperiInput()
  const unresolved = await h.api(base + '/preview', { ...input, customers: {}, variants: {} })
  assert.equal(unresolved.matches, false)
  assert.match(unresolved.errors.join(' '), /Map Pepperi customer PP-CEDAR/)
  assert.match(unresolved.errors.join(' '), /Map Pepperi variant 202/)
  assert.equal(unresolved.source.documents, 2)
  assert.equal(unresolved.planned.documents, 0)
  assert.equal(unresolved.totals.length, 2)
  assert.deepEqual(unresolved.plannedTotals, [])
  assert.equal(unresolved.byStatus.reduce((sum, row) => sum + row.count, 0), 2)
  assert.deepEqual(unresolved.plannedByStatus, [])
  assert.equal((await h.api(base + '/apply', {
    ...input, customers: {}, variants: {}, fingerprint: unresolved.fingerprint, reason: 'Unresolved',
  }, { status: 409 })).error.code, 'IMPORT_UNRESOLVED')

  const changed = structuredClone(input)
  changed.orders[0].xml = changed.orders[0].xml.replace('82.35', '82.36')
  const mismatch = await h.api(base + '/preview', changed)
  assert.equal(mismatch.matches, false)
  assert.match(mismatch.errors.join(' '), /grand total 8236 does not match the reconciled 8235 cents/)
  assert.equal(mismatch.planned.documents, 1)

  for (const xml of ['item,quantity\n202,6', '<!DOCTYPE SalesTransaction SYSTEM "https://ignored.example.test/file"><SalesTransaction/>', '<SalesTransaction></wrong>']) {
    const response = await h.api(base + '/preview', { ...input, orders: [{ name: 'export.txt', xml }] }, { status: 400 })
    assert.equal(response.error.code, 'IMPORT_PEPPERI_XML')
  }

  const wrongTarget = await h.api(base + '/preview', { ...input, customers: {'PP-CEDAR': 'other'} })
  assert.match(wrongTarget.errors.join(' '), /Account other has no mapped price SKU TEA-1/)
  assert.deepEqual((await h.api(base + '/preview', input)).rejectedFields, [
    'Item column “Description” is retained in the workbook only.', 'Item column “Variant Color” is retained in the workbook only.',
    'Order field “SalesTransaction/TransactionHeader/AccountFields/AccountName” is retained in the XML only.',
  ])
  const mixedSymbols = structuredClone(input)
  mixedSymbols.orders[1].xml = mixedSymbols.orders[1].xml.replace('<Currency>CAD</Currency>', '<Currency>€</Currency>')
  assert.equal((await h.api(base + '/preview', mixedSymbols, { status: 400 })).error.code, 'IMPORT_CURRENCY')
  const conflictingItem = structuredClone(input)
  conflictingItem.orders[0].xml = conflictingItem.orders[0].xml.replace('<ItemWrntyID>202</ItemWrntyID>', '<ItemWrntyID>299</ItemWrntyID>')
  const conflictingReference = await h.api(base + '/preview', conflictingItem)
  assert.match(conflictingReference.errors.join(' '), /conflicting Pepperi item references/)
  assert.equal(conflictingReference.planned.documents, 1)
  const conflictingRule = await h.api(base + '/preview', { ...input, orders: [input.orders[0]], customers: {'PP-CEDAR': 'other'} })
  assert.match(conflictingRule.errors.join(' '), /no quantity satisfies this minimum, case pack and increment/)
  const report = await h.api(base + '/preview', input)
  const approved = { ...input, fingerprint: report.fingerprint, reason: 'Reviewed' }
  assert.equal((await h.api(base + '/apply', { ...approved, orders: changed.orders }, { status: 409 })).error.code, 'IMPORT_CHANGED')
  assert.equal((await h.api(base)).imports.length, 0)
  await h.api(base + '/apply', approved)
  assert.equal((await h.api(base + '/apply', { ...approved, orders: changed.orders }, { status: 409 })).error.code, 'IMPORT_CHANGED')

  const collision = structuredClone(input)
  collision.orders[0].xml = collision.orders[0].xml.replaceAll('PP-12', 'PP-99')
  const after = await h.api(base + '/preview', collision)
  assert.match(after.errors.join(' '), /Source order PP-99 changed after import/)
  assert.equal((await h.api(base)).history.length, 2)
  const buyer = { as: await h.signIn('buyer@example.test') }
  assert.equal((await h.request(base, buyer)).status, 403)
  assert.equal((await h.request(base + '/preview', { ...buyer, method: 'POST', body: input })).status, 403)
  assert.equal((await h.request(base + '/apply', { ...buyer, method: 'POST', body: approved })).status, 403)
}

async function verifyPepperiMappingOwnership(t) {
  const { h } = await fixture(t)
  const input = pepperiInput()
  const second = {
    name: 'pp-order-14.txt',
    xml: input.orders[0].xml.replaceAll('PP-12', 'PP-14').replaceAll('5512', '5514').replaceAll('PP-CEDAR', 'PP-NORTH'),
  }
  const batch = { ...input, orders: [...input.orders, second], customers: { ...input.customers, 'PP-NORTH': 'other' } }
  const withinBatch = await h.api(base + '/preview', batch)
  assert.equal(withinBatch.matches, false)
  assert.match(withinBatch.errors.join(' '), /Pepperi order PP-14 maps a customer key to a different Barrow account/)

  const reviewed = await h.api(base + '/preview', input)
  await h.api(base + '/apply', { ...input, fingerprint: reviewed.fingerprint, reason: 'Approved Cedar history.' })
  const other = await h.api('/api/barrow/accounts/by-id/other')
  const laterBatch = { ...batch, orders: [second], customers: { 'PP-NORTH': 'other' } }
  const later = await h.api(base + '/preview', laterBatch)
  assert.equal(later.matches, false)
  assert.equal(later.planned.documents, 0)
  assert.match(later.errors.join(' '), /Pepperi order PP-14 maps a customer key to a different Barrow account/)
  assert.equal((await h.api(base + '/apply', { ...laterBatch, fingerprint: later.fingerprint, reason: 'Conflicting mapping.' }, { status: 409 })).error.code, 'IMPORT_UNRESOLVED')
  assert.equal((await h.api(base)).history.length, 2)
  assert.deepEqual(await h.api('/api/barrow/accounts/by-id/other'), other)

  const internalOnly = { ...input, orders: [{
    ...second,
    xml: second.xml.replace('<ExternalID>PP-14</ExternalID>', '').replace('<TransactionExternalID>PP-14</TransactionExternalID>', '')
      .replace('<AccountExternalID>PP-NORTH</AccountExternalID>', '').replace('<Quantity>6</Quantity>', ''),
  }], customers: { '1198': 'cedar' } }
  const corrected = await h.api(base + '/preview', internalOnly)
  assert.equal(corrected.matches, true, JSON.stringify(corrected.errors))
  assert.equal(corrected.pepperi.orders[0].id, '5514')
  assert.equal(corrected.pepperi.orders[0].quantity, 6)
  await h.api(base + '/apply', { ...internalOnly, fingerprint: corrected.fingerprint, reason: 'Matched the existing customer by internal ID.' })

  const west = accountValue('west-in-pier', 'west@example.test')
  await h.command('account.save', { id: 'west', value: { ...west, name: 'West Shop', prices: [{ ...west.prices[0], minQty: 3 }] } })
  const distinct = { ...internalOnly, orders: [{ ...second, xml: internalOnly.orders[0].xml.replaceAll('5514', '5515').replace('1198', '1199') }],
    customers: { '1199': 'west' } }
  const separateCustomer = await h.api(base + '/preview', distinct)
  assert.equal(separateCustomer.matches, true, JSON.stringify(separateCustomer.errors))
}

test("Pepperi history reconciles Excel and XML and fences invalid or conflicting mappings", async t => {
 await runScenarios(t, [
  ["Pepperi Excel and outbound XML named .txt reconcile units and cents and replay without another order or stock request", verifyPepperiHistory],
  ["Pepperi reports mismatches and refuses unmapped, changed, malformed and unauthorized batches", verifyPepperiReviewRefusals],
  ["Pepperi stops conflicting customer mappings within a batch and across later batches", verifyPepperiMappingOwnership],
 ])
})
