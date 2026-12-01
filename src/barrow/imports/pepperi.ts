import { Buffer } from 'node:buffer'
import { canonicalJson, sha256 } from '../../modules/import-kit/src/d1/index'
import type { Bindings } from '../../auth.server'
import { audit, commit } from '../access'
import { companyEmail } from '../company-policy'
import { fail, text, type Actor } from '../model'
import { binaryWorkbook } from './nuorder-xls'
import { platformOwner } from './platform-history'
import { stableId, validateAccountValue, type AccountValue } from './validation'
import { workbookSheets } from './wizcommerce'

const system = 'pepperi'

type PepperiInput = {
  tenant: string
  workbook: { name: string; base64: string }
  accounts: Record<string, { pierCustomerId: string; email?: string }>
  columns?: Partial<Record<Column, string>>
}
type Candidate = { code: string; row: number; id: string; value: AccountValue }
type SkippedField = { column: number; heading: string; populatedRows: number }
type Reconciliation = {
  source: { rows: number; accounts: number; totalsByCurrency: Record<string, never> }
  planned: { accounts: number; totalsByCurrency: Record<string, never> }
  repeatedRows: number
}
export type PepperiReport = {
  fingerprint: string
  sourceRows: number
  companies: Candidate[]
  duplicates: string[]
  skippedFields: SkippedField[]
  reconciliation: Reconciliation
  errors: string[]
}

const columnNames = {
  code: ['Account ID', 'ExternalID'],
  name: ['Name', 'Account Name'],
  email: ['Email', 'Email Address', 'E-mail'],
  city: ['City'],
  state: ['State'],
}
type Column = keyof typeof columnNames

async function readSource(input: PepperiInput) {
  const tenant = stableId(input?.tenant, 'Pepperi organization ID')
  const file = input?.workbook
  if (!file || typeof file.name !== 'string' || file.name.length > 200 || typeof file.base64 !== 'string')
    fail('IMPORT_WORKBOOK', 'Choose a Pepperi Accounts XLS or XLSX workbook.', 400)
  const sheets = /\.xls$/i.test(file.name) ? binaryWorkbook(file) : await workbookSheets(file)
  if (sheets.length !== 1)
    fail('IMPORT_SHEET', 'Supply the single-sheet Pepperi Accounts export for standalone customers.', 400)
  const { data } = sheets[0]
  if (data.length > 501) fail('IMPORT_ROWS', 'Supply at most 500 worksheet rows after the header.', 400)
  const rows = data.slice(1)
  const width = Math.max(...data.map(row => row.length), 0)
  const headers = Array.from({ length: width }, (_, index) => {
    const cell = data[0]?.[index]
    return typeof cell === 'string' ? cell.trim() : ''
  })
  if (headers.some(header => header.length > 160 || /[\u0000-\u001f\u007f]/u.test(header)))
    fail('IMPORT_COLUMNS', 'Use workbook headers of at most 160 characters without line breaks or control characters.', 400)
  const namedHeaders = headers.filter(Boolean)
  if (new Set(namedHeaders).size !== namedHeaders.length)
    fail('IMPORT_COLUMNS', 'Pepperi Accounts headers must be unique.', 400)
  const choices = input.columns ?? {}
  if (typeof choices !== 'object' || Array.isArray(choices) ||
      Object.entries(choices).some(([key, name]) => !Object.hasOwn(columnNames, key) || typeof name !== 'string' || !namedHeaders.includes(name)))
    fail('IMPORT_COLUMNS', 'Custom code, name, email, city and state mappings must name existing workbook headers.', 400)
  const column = (names: string[], required = false) => {
    const indexes = names.map(name => headers.indexOf(name)).filter(index => index >= 0)
    if (indexes.length > 1 || required && !indexes.length)
      fail('IMPORT_COLUMNS', `Use one Pepperi column named ${names.join(' or ')}.`, 400)
    return indexes[0] ?? -1
  }
  const selected = (key: Column, required = false) => column(choices[key] ? [choices[key]] : columnNames[key], required)
  const codes = selected('code', true)
  const names = selected('name', true)
  const emails = selected('email')
  const cities = selected('city')
  const states = selected('state')
  const parents = column(['Parent ExID', 'ParentExternalID', 'Parent External ID'])
  const used = [codes, names, emails, cities, states, parents].filter(index => index >= 0)
  const mapped = new Set(used)
  if (used.length !== mapped.size) fail('IMPORT_COLUMNS', 'Map each workbook header to only one account field.', 400)
  const populated = (cell: unknown) => cell != null && cell !== ''
  const skippedFields = headers.flatMap((heading, index) => {
    if (mapped.has(index)) return []
    const populatedRows = rows.filter(cells => populated(cells[index])).length
    return heading || populatedRows ? [{ column: index + 1, heading, populatedRows }] : []
  })
  const mappings = input.accounts
  if (!mappings || typeof mappings !== 'object' || Array.isArray(mappings))
    fail('IMPORT_MAPPING', 'Supply the exact Pier customer ID for each Pepperi Account ID.', 400)

  const companies = new Map<string, Candidate>()
  const emailRows = new Map<string, number>()
  const pierRows = new Map<string, number>()
  const duplicates: string[] = []
  let sourceRows = 0
  for (const [index, cells] of rows.entries()) {
    if (!cells.some(populated)) continue
    sourceRows++
    const row = index + 2
    const label = `Pepperi worksheet row ${row}`
    const get = (column: number) => {
      const value = cells[column]
      if (value == null) return ''
      if (typeof value !== 'string') fail('IMPORT_CELL', `${label}: ${headers[column]} must be text.`, 400)
      return value.trim()
    }
    if (get(parents)) fail('IMPORT_BRANCH', `${label}: parent accounts and branches need separate review.`, 400)
    const code = text(get(codes), `${label} Account ID`, 100)
    const mapping = Object.hasOwn(mappings, code) && mappings[code]
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) ||
        Object.keys(mapping).some(key => key !== 'pierCustomerId' && key !== 'email'))
      fail('IMPORT_MAPPING', `${label} (${code}): supply a Pier customer ID in the account mapping.`, 400)

    const exportedEmail = companyEmail(get(emails))
    const mappedEmail = typeof mapping.email === 'string' ? companyEmail(mapping.email) : ''
    if ((mapping.email !== undefined && !mappedEmail) || (exportedEmail && mappedEmail && exportedEmail !== mappedEmail))
      fail('IMPORT_EMAIL', `${label} (${code}): supply an email only for a blank export field or use the same email as the workbook.`, 400)
    const city = get(cities), state = get(states)
    let value: AccountValue
    try {
      value = validateAccountValue({
        name: get(names), email: exportedEmail || mappedEmail, pierCustomerId: mapping.pierCustomerId,
        termsDays: 0, minimumCents: 0, prices: [], lifecycle: 'on-hold',
        providerReferences: { pepperi: code }, ...(city && { city }), ...(state && { state }),
      })
    } catch (error) {
      fail('IMPORT_ACCOUNT', `${label} (${code}): ${(error as Error).message}`, 400)
    }
    const previous = companies.get(code)
    if (previous) {
      if (canonicalJson(previous.value) !== canonicalJson(value))
        fail('IMPORT_DUPLICATE', `${label} conflicts with row ${previous.row} for Account ID ${code}.`, 400)
      duplicates.push(`Row ${row} repeats the account data from row ${previous.row} (${code}).`)
      continue
    }
    const emailRow = emailRows.get(value.email), pierRow = pierRows.get(value.pierCustomerId)
    if (emailRow || pierRow)
      fail('IMPORT_DUPLICATE', `${label} shares an email or Pier customer ID with row ${emailRow || pierRow}.`, 400)
    emailRows.set(value.email, row)
    pierRows.set(value.pierCustomerId, row)
    const id = `pepperi-${sha256(canonicalJson([tenant, code]))}`
    companies.set(code, { code, row, id, value })
  }
  if (!companies.size || companies.size > 200) fail('IMPORT_ROWS', 'Supply between 1 and 200 distinct Pepperi accounts.', 400)
  for (const code of Object.keys(mappings))
    if (!companies.has(code)) fail('IMPORT_MAPPING', `The account mapping includes ${code}, which is absent from the workbook.`, 400)

  const candidates = [...companies.values()]
  const workbook = { name: file.name, base64: file.base64, sha256: sha256(Buffer.from(file.base64, 'base64')) }
  const fingerprint = sha256(canonicalJson([system, 1, tenant, workbook.sha256, used, candidates]))
  const reconciliation = {
    source: { rows: sourceRows, accounts: companies.size, totalsByCurrency: {} },
    planned: { accounts: candidates.length, totalsByCurrency: {} },
    repeatedRows: duplicates.length,
  }
  const report: PepperiReport = { fingerprint, sourceRows, companies: candidates, duplicates, skippedFields, reconciliation, errors: [] }
  const sourceJson = JSON.stringify({ workbook, accounts: candidates.map(({ id, value }) => ({ accountId: id, email: value.email })) })
  const reportJson = JSON.stringify(report)
  if (Buffer.byteLength(sourceJson) + Buffer.byteLength(reportJson) > 1_900_000)
    fail('IMPORT_SIZE', 'Split the workbook into smaller batches to retain the source and review together.', 400)
  return { tenant, report, sourceJson, reportJson }
}

// Use the same identity checks for the read-only preview and the apply transaction.
const conflicts = `SELECT json_extract(c.value,'$.row') AS row FROM json_each(?) c WHERE
  EXISTS(SELECT 1 FROM bw_accounts a WHERE a.id=json_extract(c.value,'$.id')
    OR json_extract(a.value_json,'$.email')=json_extract(c.value,'$.value.email')
    OR json_extract(a.value_json,'$.pierCustomerId')=json_extract(c.value,'$.value.pierCustomerId'))
  OR EXISTS(SELECT 1 FROM bw_company_members m WHERE m.state IN ('invited','active')
    AND m.email_key=json_extract(c.value,'$.value.email'))
  OR EXISTS(SELECT 1 FROM bw_platform_imports p, json_each(p.scope_json) scope
    WHERE p.system='pepperi' AND scope.value=json_extract(c.value,'$.id'))`

type Receipt = { id: string; actor_id: string; retired: number }
function receipt(db: D1Database, fingerprint: string) {
  return db.prepare("SELECT id,actor_id,report_json='{}' AS retired FROM bw_platform_imports WHERE system=? AND fingerprint=?")
    .bind(system, fingerprint).first<Receipt>()
}

function replay(saved: Receipt, actor: Actor, report: PepperiReport) {
  if (saved.retired) fail('IMPORT_RETIRED', 'This Pepperi import was retired after erasure.')
  if (saved.actor_id !== actor.id) fail('IMPORT_RESTORED', 'This Pepperi import approval belongs to a previous owner identity.')
  return { ...report, id: saved.id, replayed: true }
}

export async function previewPepperi(env: Bindings, actor: Actor, input: PepperiInput) {
  platformOwner(actor)
  const { report } = await readSource(input)
  const saved = await receipt(env.DB, report.fingerprint)
  if (saved) return replay(saved, actor, report)
  const { results } = await env.DB.prepare(conflicts).bind(JSON.stringify(report.companies)).all<{ row: number }>()
  return { ...report, errors: results.map(({ row }) =>
    `Row ${row} matches an existing or retired account ID, email, or Pier customer ID. Manage that account in Accounts.`) }
}

export async function applyPepperi(env: Bindings, actor: Actor, input: PepperiInput & { fingerprint: string; reason: string }) {
  platformOwner(actor)
  const { tenant, report, sourceJson, reportJson } = await readSource(input)
  const reason = text(input.reason, 'Approval reason', 1000)
  if (report.fingerprint !== input.fingerprint) fail('IMPORT_CHANGED', 'Source or mappings changed. Review a new Pepperi preview.')
  const db = env.DB
  const saved = await receipt(db, report.fingerprint)
  if (saved) return replay(saved, actor, report)
  const id = crypto.randomUUID()
  const rows = JSON.stringify(report.companies)
  try {
    await commit(db, actor, [
      db.prepare(`INSERT INTO bw_guard(value) SELECT CASE WHEN NOT EXISTS(${conflicts}) THEN 1 ELSE 0 END`).bind(rows),
      db.prepare(`INSERT INTO bw_accounts(id,value_json,revision)
        SELECT json_extract(value,'$.id'),json_extract(value,'$.value'),? FROM json_each(?)`).bind(report.fingerprint, rows),
      // Only explicit native company invitations may grant access to imported accounts.
      db.prepare(`INSERT INTO bw_company_legacy_accounts(account_id)
        SELECT json_extract(value,'$.id') FROM json_each(?)`).bind(rows),
      db.prepare('INSERT INTO bw_platform_imports VALUES(?,?,?,?,?,?,?,?,?)')
        .bind(id, report.fingerprint, system, tenant, JSON.stringify(report.companies.map(company => company.id)),
          sourceJson, reportJson, actor.id, new Date().toISOString()),
      audit(db, actor, id, 'import.approved', {
        source: system, revision: report.fingerprint, reason: JSON.stringify({ reason, ...report.reconciliation }),
      }),
    ])
  } catch (error) {
    const winner = await receipt(db, report.fingerprint)
    if (winner) return replay(winner, actor, report)
    if (/CHECK constraint|UNIQUE constraint/.test((error as Error).message))
      fail('IMPORT_CHANGED', 'An account ID, email or Pier customer ID is already in use, or your access changed. Preview again.')
    throw error
  }
  return { ...report, id, replayed: false }
}
