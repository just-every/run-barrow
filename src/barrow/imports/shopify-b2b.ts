import type { Bindings } from '../../auth.server'
import { canonicalJson, sha256, type Json } from '../../modules/import-kit/src/d1/index'
import { audit, commit } from '../access'
import { normalizedCompanyName } from '../account-profile'
import { companyEmail } from '../company-policy'
import { locationValue, type LocationValue } from '../locations'
import { fail, text, type Actor } from '../model'
import { platformCsv } from './platform-csv'
import { platformOwner } from './platform-history'
import { stableId, validateAccountValue, type AccountValue } from './validation'

const system = 'shopify-b2b'
const requiredHeaders = ['First Name', 'Last Name', 'Email', 'Default Address Company']
const shipToHeaders = ['Default Address Address1', 'Default Address Address2', 'Default Address City',
  'Default Address Province Code', 'Default Address Zip', 'Default Address Country Code']
const maxMappings = 25

type Selection = { row: number; companyId: string; pierCustomerId: string; shipTo: boolean; companyName?: string }
export type ShopifyB2BInput = { shop: string; file: { name: string; csv: string }; selections: Selection[] }
type PlannedAccount = { row: number; id: string; value: AccountValue; shipTo?: LocationValue }
type Target = { id: string; value_json: string; revision: string }
type Receipt = { id: string; fingerprint: string; actor_id: string; source_json: string; report_json: string }
type DirectoryEntry = { id: string; revision: string; name: string; email: string }

const hash = (value: Json) => sha256(canonicalJson(value))
const importedAccountId = (shop: string, companyId: string) => `shopify-${hash([shop, companyId]).slice(0, 40)}`

function readSource(input: ShopifyB2BInput) {
  const shop = text(input?.shop, 'Shopify store domain', 120).toLowerCase()
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/.test(shop))
    fail('IMPORT_SHOPIFY', 'Enter the source store’s myshopify.com domain.', 400)
  const source = platformCsv(input.file)
  if (!source.length || requiredHeaders.some(header => !Object.hasOwn(source[0].fields, header)))
    fail('IMPORT_SHOPIFY', 'Upload a nonempty Shopify Customers CSV with First Name, Last Name, Email and Default Address Company headers.', 400)
  if (!Array.isArray(input.selections) || input.selections.length > maxMappings)
    fail('IMPORT_SHOPIFY', `Select at most ${maxMappings} accounts per review.`, 400)

  const firstByEmail = new Map<string, { row: number; digest: string }>()
  const conflicting = new Set<number>()
  const rows = source.map(({ row, fields }) => {
    const email = companyEmail(fields.Email)
    const digest = hash(fields)
    const previous = email ? firstByEmail.get(email) : undefined
    if (previous && previous.digest !== digest) {
      conflicting.add(previous.row)
      conflicting.add(row)
    }
    if (email && !previous) firstByEmail.set(email, { row, digest })
    return {
      row, email, company: fields['Default Address Company'].trim(),
      populatedFields: Object.keys(fields).filter(header => fields[header].trim()),
      contact: [fields['First Name'].trim(), fields['Last Name'].trim()].filter(Boolean).join(' '),
      address: {
        line1: fields['Default Address Address1']?.trim() ?? '',
        line2: fields['Default Address Address2']?.trim() ?? '',
        city: fields['Default Address City']?.trim() ?? '',
        state: fields['Default Address Province Code']?.trim() ?? '',
        zip: fields['Default Address Zip']?.trim() ?? '',
        country: fields['Default Address Country Code']?.trim() ?? '',
      },
      duplicateOf: previous?.digest === digest ? previous.row : undefined,
    }
  })

  const selected = new Map<number, Selection>()
  for (const selection of input.selections) {
    if (!selection || !Number.isInteger(selection.row) || !rows.some(row => row.row === selection.row) || selected.has(selection.row)
      || typeof selection.companyId !== 'string' || typeof selection.pierCustomerId !== 'string'
      || typeof selection.shipTo !== 'boolean' || (selection.companyName !== undefined && typeof selection.companyName !== 'string'))
      fail('IMPORT_SHOPIFY', 'Each selection must map a distinct row with a Shopify company ID, Pier customer ID and ship-to choice.', 400)
    const { row, companyId, pierCustomerId, shipTo, companyName } = selection
    selected.set(row, { row, companyId: companyId.trim(), pierCustomerId: pierCustomerId.trim(), shipTo, companyName: companyName?.trim() ?? '' })
  }
  const selections = [...selected.values()].sort((a, b) => a.row - b.row)
  const fileSha256 = sha256(input.file.csv)
  const manifestHash = hash({ shop, file: { name: input.file.name, csv: fileSha256 }, selections })
  return { shop, rows, selected, conflicting, manifestHash, fileSha256 }
}

// New accounts must have independent email and Pier identities. Use the same
// predicates in the write batch so a concurrent native edit cannot claim either.
const occupied = `
  EXISTS(SELECT 1 FROM bw_accounts
    WHERE id<>incoming.id AND (lower(trim(json_extract(value_json,'$.email')))=incoming.email
      OR json_extract(value_json,'$.pierCustomerId')=incoming.pier))
  OR EXISTS(SELECT 1 FROM oa_operators WHERE lower(trim(email))=incoming.email)
  OR EXISTS(SELECT 1 FROM bw_company_members WHERE email_key=incoming.email)
  OR EXISTS(SELECT 1 FROM bw_company_invites WHERE email_key=incoming.email AND status IN ('requested','collision'))`
const retired = `EXISTS(SELECT 1 FROM bw_platform_imports p,json_each(p.scope_json) scope
  WHERE p.system='${system}' AND p.source_json='{}' AND scope.value=incoming.id)`
const identities = `incoming AS (
  SELECT json_extract(value,'$.id') AS id, json_extract(value,'$.email') AS email,
    json_extract(value,'$.pier') AS pier, json_extract(value,'$.previous.revision') AS revision,
    json_extract(value,'$.previous.value_json') AS value_json
  FROM json_each(?)
)`
const identityJson = (accounts: Array<PlannedAccount & { previous?: Target | null }>) =>
  JSON.stringify(accounts.map(({ id, value, previous }) => ({ id, email: value.email, pier: value.pierCustomerId, previous })))
const directoryQuery = `SELECT id,revision,json_extract(value_json,'$.name') AS name,
  json_extract(value_json,'$.email') AS email FROM bw_accounts ORDER BY id`

async function prepare(db: D1Database, actor: Actor, source: ReturnType<typeof readSource>) {
  const { shop, rows, selected, conflicting, manifestHash } = source
  const errors: string[] = []
  const candidates: PlannedAccount[] = []
  const companies = new Set<string>()
  const pierIds = new Set<string>()
  const reviewedRows = rows.map(({ populatedFields: _, ...row }) => ({
    ...row,
    issue: row.duplicateOf ? `Duplicate of row ${row.duplicateOf}.`
      : conflicting.has(row.row) ? 'Conflicting profiles share this email.'
      : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email) ? 'A valid email is required.' : '',
  }))
  for (const row of reviewedRows) {
    const selection = selected.get(row.row)
    if (!selection) continue
    try {
      if (row.issue) fail('IMPORT_SHOPIFY', row.issue, 400)
      const { companyId, pierCustomerId } = selection
      if (!/^[1-9]\d{0,24}$/.test(companyId))
        fail('IMPORT_SHOPIFY', 'Enter the numeric Shopify company ID.', 400)
      if (companies.has(companyId) || pierIds.has(pierCustomerId))
        fail('IMPORT_SHOPIFY', 'Select one primary contact per Shopify company and one distinct Pier customer per account.', 400)

      const name = selection.companyName || row.company
      if (!name) fail('IMPORT_SHOPIFY', 'Confirm the company name from Shopify.', 400)
      const value = validateAccountValue({
        name, email: row.email, pierCustomerId: stableId(pierCustomerId, 'Pier customer ID'),
        termsDays: 0, minimumCents: 0, prices: [], currency: 'USD', lifecycle: 'on-hold',
        providerReferences: { [system]: `${shop}/${companyId}` },
      })
      const id = importedAccountId(shop, companyId)
      let shipTo: LocationValue | undefined
      if (selection.shipTo) {
        if (row.address.country !== 'US')
          fail('IMPORT_SHOPIFY', 'A native ship-to requires a US default address.', 400)
        shipTo = locationValue('ship-to', { ...row.address, name: 'Shopify default address' })
      }
      companies.add(companyId)
      pierIds.add(pierCustomerId)
      candidates.push({ row: row.row, id, value, ...(shipTo ? { shipTo } : {}) })
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error)) throw error
      errors.push(`Row ${row.row}: ${error.message}`)
    }
  }

  const plan: Array<PlannedAccount & { previous: Target | null }> = []
  let directory: DirectoryEntry[] = []
  if (candidates.length) {
    const [targets, native] = await Promise.all([
      db.prepare(`WITH ${identities}
        SELECT incoming.id, target.value_json, target.revision, (${occupied}) AS occupied, (${retired}) AS retired
        FROM incoming LEFT JOIN bw_accounts target ON target.id=incoming.id`)
        .bind(identityJson(candidates)).all<{ id: string; value_json: string | null; revision: string | null; occupied: number; retired: number }>(),
      db.prepare(directoryQuery).all<DirectoryEntry>(),
    ])
    directory = native.results
    const byId = new Map(targets.results.map(target => [target.id, target]))
    const nativeKeys = new Set(directory.map(native => companyEmail(native.email)))
    for (const candidate of candidates) {
      const { id, value, row } = candidate
      const target = byId.get(id)!
      const previous = target.value_json !== null ? { id, value_json: target.value_json, revision: target.revision! } : null
      if (previous) {
        const native: AccountValue = JSON.parse(previous.value_json)
        if (native.providerReferences?.[system] !== value.providerReferences?.[system] || native.lifecycle === 'closed'
          || native.email !== value.email || native.pierCustomerId !== value.pierCustomerId) {
          errors.push(`Row ${row}: This Shopify company is already linked or closed. Review the existing account in Barrow.`)
          continue
        }
      } else if (target.retired) {
        errors.push(`Row ${row}: The previous source custody was erased.`)
        continue
      } else if (target.occupied || nativeKeys.has(value.email)) {
        errors.push(`Row ${row}: This email or Pier customer is already in use. Review it in Barrow before importing.`)
        continue
      }
      plan.push({ ...candidate, previous })
    }
  }
  const accounts = plan.map(({ row, id, value, shipTo, previous }) => ({
    row, id, name: previous ? (JSON.parse(previous.value_json) as AccountValue).name : value.name,
    email: value.email, pierCustomerId: value.pierCustomerId,
    reference: value.providerReferences![system], action: previous ? 'preserve' as const : 'create' as const,
    ...(!previous && shipTo ? { shipTo } : {}),
  }))
  const sourceRows = new Map(rows.map(row => [row.row, row]))
  const unimportedFields = accounts.flatMap(account => {
    const source = sourceRows.get(account.row)!
    const mapped = new Set<string>()
    if (account.action === 'create') {
      mapped.add('Email')
      if (account.name === source.company) mapped.add('Default Address Company')
      if (account.shipTo) for (const header of shipToHeaders) mapped.add(header)
    }
    const fields = source.populatedFields.filter(header => !mapped.has(header))
    return fields.length ? [{ row: account.row, fields }] : []
  })
  const creates = accounts.filter(account => account.action === 'create')
  const duplicateCompanies = creates.flatMap(account => {
    const name = normalizedCompanyName(account.name)
    const native = directory.filter(existing => normalizedCompanyName(existing.name) === name)
      .map(({ id, revision }) => ({ id, revision }))
    const sourceRows = creates.filter(other => other.row !== account.row && normalizedCompanyName(other.name) === name)
      .map(other => other.row)
    return native.length || sourceRows.length ? [{ row: account.row, native, sourceRows }] : []
  })
  const report = {
    source: { rows: rows.length, selected: selected.size, skipped: rows.length - selected.size },
    planned: { accounts: accounts.filter(row => row.action === 'create').length,
      preserved: accounts.filter(row => row.action === 'preserve').length, shipTos: accounts.filter(row => row.shipTo).length },
    accounts, unimportedFields, duplicateCompanies, errors, matches: selected.size > 0 && !errors.length && plan.length === selected.size,
  }
  const fingerprint = hash({ system, version: 2, actor: actor.id, manifestHash, plan, unimportedFields, duplicateCompanies })
  return { rows: reviewedRows, plan, report, fingerprint, directory }
}

export type ShopifyB2BPreview = Awaited<ReturnType<typeof previewShopifyB2B>>

export async function previewShopifyB2B(env: Bindings, actor: Actor, input: ShopifyB2BInput) {
  platformOwner(actor)
  const result = await prepare(env.DB, actor, readSource(input))
  return { ...result.report, rows: result.rows, fingerprint: result.fingerprint }
}

export async function applyShopifyB2B(env: Bindings, actor: Actor, input: ShopifyB2BInput & { fingerprint: string; reason: string }) {
  platformOwner(actor)
  const fingerprint = text(input?.fingerprint, 'Reviewed fingerprint', 64)
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) fail('IMPORT_APPROVAL', 'Review the import fingerprint before applying.', 400)
  const reason = text(input.reason, 'Approval reason', 1000)
  const source = readSource(input)
  const db = env.DB
  const id = hash([system, actor.id, source.manifestHash])
  const findReceipt = () => db.prepare('SELECT id,fingerprint,actor_id,source_json,report_json FROM bw_platform_imports WHERE system=? AND id=?')
    .bind(system, id).first<Receipt>()
  const replay = (receipt: Receipt) => {
    if (receipt.actor_id !== actor.id || JSON.parse(receipt.source_json).manifestHash !== source.manifestHash)
      fail('IMPORT_CHANGED', 'The approved source changed or its retained custody was erased. Review a fresh export.')
    return { id: receipt.id, replayed: true, ...JSON.parse(receipt.report_json) }
  }
  const previous = await findReceipt()
  if (previous?.fingerprint === fingerprint) return replay(previous)

  const result = await prepare(db, actor, source)
  if (result.fingerprint !== fingerprint) {
    const winner = await findReceipt()
    if (winner?.fingerprint === fingerprint) return replay(winner)
    fail('IMPORT_CHANGED', 'Source, mapping or native state changed. Review the import again.')
  }
  if (!result.report.matches) fail('IMPORT_UNRESOLVED', 'Resolve the selected rows’ review errors before applying.')
  if (previous) return replay(previous)
  const statements = [db.prepare(`WITH ${identities}
    INSERT INTO bw_guard(value) SELECT CASE WHEN NOT EXISTS(
      SELECT 1 FROM incoming LEFT JOIN bw_accounts target ON target.id=incoming.id
      WHERE CASE WHEN incoming.revision IS NULL THEN target.id IS NOT NULL OR (${occupied}) OR (${retired})
        ELSE target.id IS NULL OR target.revision<>incoming.revision OR target.value_json<>incoming.value_json END
    ) THEN 1 ELSE 0 END`).bind(identityJson(result.plan))]
  const newAccounts = result.plan.filter(account => !account.previous)
  if (newAccounts.length) {
    const values = JSON.stringify(newAccounts.map(({ id, value }) => ({ id, value })))
    statements.push(
      // Fence the normalized name and email checks that SQLite cannot reproduce.
      db.prepare(`INSERT INTO bw_guard(value) SELECT CASE WHEN
        (SELECT json_group_array(json_array(id,revision,name,email)) FROM (${directoryQuery}))=? THEN 1 ELSE 0 END`)
        .bind(JSON.stringify(result.directory.map(({ id, revision, name, email }) => [id, revision, name, email]))),
      db.prepare("INSERT INTO bw_accounts SELECT json_extract(value,'$.id'),json_extract(value,'$.value'),? FROM json_each(?)")
        .bind(fingerprint, values),
      // Only an explicit native invitation may grant access to this account.
      db.prepare("INSERT INTO bw_company_legacy_accounts SELECT json_extract(value,'$.id') FROM json_each(?)").bind(values),
    )
    const locations = newAccounts.flatMap(account => account.shipTo
      ? [{ id: crypto.randomUUID(), accountId: account.id, value: account.shipTo }] : [])
    if (locations.length) {
      statements.push(db.prepare(`INSERT INTO bw_locations(id,account_id,kind,value_json,revision,is_default)
        SELECT json_extract(value,'$.id'),json_extract(value,'$.accountId'),'ship-to',json_extract(value,'$.value'),?,1 FROM json_each(?)`)
        .bind(fingerprint, JSON.stringify(locations)))
    }
    for (const { id } of newAccounts)
      statements.push(audit(db, actor, id, 'account.saved', { accountId: id, revision: fingerprint, source: system, reason }))
    for (const { id, accountId } of locations)
      statements.push(audit(db, actor, id, 'location.added', { accountId, revision: fingerprint, source: system, reason }))
  }
  statements.push(
    db.prepare('INSERT INTO bw_platform_imports VALUES(?,?,?,?,?,?,?,?,?)')
      .bind(id, fingerprint, system, source.shop, JSON.stringify(result.plan.map(row => row.id)),
        JSON.stringify({ manifestHash: source.manifestHash, fileSha256: source.fileSha256 }), JSON.stringify(result.report), actor.id, new Date().toISOString()),
    audit(db, actor, id, 'import.approved', { source: system, revision: fingerprint,
      reason: JSON.stringify({ reason, source: result.report.source, planned: result.report.planned,
        duplicateCompanies: result.report.duplicateCompanies }) }),
  )
  try {
    await commit(db, actor, statements)
  } catch (error) {
    const winner = await findReceipt()
    if (winner?.fingerprint === fingerprint) return replay(winner)
    if (error instanceof Error && /(?:CHECK|UNIQUE) constraint/.test(error.message))
      fail('IMPORT_CHANGED', 'Native state changed during apply. Review the import again.')
    throw error
  }
  return { id, replayed: false, ...result.report }
}
