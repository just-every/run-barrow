import type { Bindings } from '../../auth.server'
import { canonicalJson, sha256, type Json } from '../../modules/import-kit/src/d1/index'
import { audit, commit } from '../access'
import { companyEmail } from '../company-policy'
import { locationValue, type LocationValue } from '../locations'
import { fail, text, type Actor } from '../model'
import { platformCsv } from './platform-csv'
import { platformOwner } from './platform-history'
import { stableId, validateAccountValue, type AccountValue } from './validation'

const system = 'shopify-b2b'
const requiredHeaders = ['First Name', 'Last Name', 'Email', 'Default Address Company']
const maxMappings = 25

type Selection = { row: number; companyId: string; pierCustomerId: string; shipTo: boolean; companyName?: string }
export type ShopifyB2BInput = { shop: string; file: { name: string; csv: string }; selections: Selection[] }
type PlannedAccount = { row: number; id: string; value: AccountValue; shipTo?: LocationValue }
type Target = { id: string; value_json: string; revision: string }
type Receipt = { id: string; actor_id: string; source_json: string; report_json: string }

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
  const manifestHash = hash({ shop, file: { name: input.file.name, csv: sha256(input.file.csv) }, selections })
  return { shop, rows, selected, conflicting, manifestHash }
}

// New accounts must have independent email and Pier identities. Use the same
// predicates in the write batch so a concurrent native edit cannot claim either.
const occupied = `
  EXISTS(SELECT 1 FROM bw_accounts
    WHERE id<>? AND (lower(trim(json_extract(value_json,'$.email')))=? OR json_extract(value_json,'$.pierCustomerId')=?))
  OR EXISTS(SELECT 1 FROM oa_operators WHERE lower(trim(email))=?)
  OR EXISTS(SELECT 1 FROM bw_company_members WHERE email_key=?)
  OR EXISTS(SELECT 1 FROM bw_company_invites WHERE email_key=? AND status IN ('requested','collision'))`
const retired = `EXISTS(SELECT 1 FROM bw_platform_imports p,json_each(p.scope_json) scope
  WHERE p.system=? AND p.source_json='{}' AND scope.value=?)`
const identityArgs = ({ id, value }: PlannedAccount) => [id, value.email, value.pierCustomerId, value.email, value.email, value.email]

async function prepare(db: D1Database, actor: Actor, source: ReturnType<typeof readSource>) {
  const { shop, rows, selected, conflicting, manifestHash } = source
  const errors: string[] = []
  const plan: Array<PlannedAccount & { previous: Target | null }> = []
  const companies = new Set<string>()
  const pierIds = new Set<string>()
  // Historical account emails may predate the native normalized email key.
  const accountEmails = selected.size
    ? (await db.prepare("SELECT id, json_extract(value_json,'$.email') AS email FROM bw_accounts").all<{ id: string; email: string }>()).results
    : []
  const reviewedRows = rows.map(row => ({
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
      const account = { row: row.row, id, value, ...(shipTo ? { shipTo } : {}) }
      const [previous, conflicts] = await Promise.all([
        db.prepare('SELECT id,value_json,revision FROM bw_accounts WHERE id=?').bind(id).first<Target>(),
        db.prepare(`SELECT (${occupied}) AS occupied, (${retired}) AS retired`)
          .bind(...identityArgs(account), system, id).first<{ occupied: number; retired: number }>(),
      ])
      if (conflicts?.retired) fail('IMPORT_SHOPIFY', 'The previous source custody was erased.')
      if (previous) {
        const native: AccountValue = JSON.parse(previous.value_json)
        if (native.providerReferences?.[system] !== value.providerReferences?.[system] || native.lifecycle === 'closed'
          || native.email !== value.email || native.pierCustomerId !== value.pierCustomerId)
          fail('IMPORT_SHOPIFY', 'This Shopify company is already linked or closed. Review the existing account in Barrow.')
      } else if (conflicts?.occupied || accountEmails.some(native => native.id !== id && companyEmail(native.email) === value.email)) {
        fail('IMPORT_SHOPIFY', 'This email or Pier customer is already in use. Review it in Barrow before importing.')
      }
      companies.add(companyId)
      pierIds.add(pierCustomerId)
      plan.push({ ...account, previous })
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error)) throw error
      errors.push(`Row ${row.row}: ${error.message}`)
    }
  }
  const accounts = plan.map(({ row, id, value, shipTo, previous }) => ({
    row, id, name: value.name, email: value.email, pierCustomerId: value.pierCustomerId,
    reference: value.providerReferences![system], action: previous ? 'preserve' as const : 'create' as const,
    ...(!previous && shipTo ? { shipTo } : {}),
  }))
  const report = {
    source: { rows: rows.length, selected: selected.size, skipped: rows.length - selected.size },
    planned: { accounts: accounts.filter(row => row.action === 'create').length,
      preserved: accounts.filter(row => row.action === 'preserve').length, shipTos: accounts.filter(row => row.shipTo).length },
    accounts, errors, matches: selected.size > 0 && !errors.length && plan.length === selected.size,
  }
  const fingerprint = hash({ system, version: 1, actor: actor.id, manifestHash, targets: plan.map(row => row.previous) })
  return { rows: reviewedRows, plan, report, fingerprint }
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
  const findReceipt = () => db.prepare('SELECT id,actor_id,source_json,report_json FROM bw_platform_imports WHERE system=? AND fingerprint=?')
    .bind(system, fingerprint).first<Receipt>()
  const replay = (receipt: Receipt) => {
    if (receipt.actor_id !== actor.id || JSON.parse(receipt.source_json).manifestHash !== source.manifestHash)
      fail('IMPORT_CHANGED', 'The approved source changed or its retained custody was erased. Review a fresh export.')
    return { id: receipt.id, replayed: true, ...JSON.parse(receipt.report_json) }
  }
  const previous = await findReceipt()
  if (previous) return replay(previous)

  const result = await prepare(db, actor, source)
  if (result.fingerprint !== fingerprint) {
    const winner = await findReceipt()
    if (winner) return replay(winner)
    fail('IMPORT_CHANGED', 'Source, mapping or native state changed. Review the import again.')
  }
  if (!result.report.matches) fail('IMPORT_UNRESOLVED', 'Resolve the selected rows’ review errors before applying.')
  const statements: D1PreparedStatement[] = []
  for (const account of result.plan) {
    if (account.previous) {
      statements.push(db.prepare(`INSERT INTO bw_guard SELECT CASE WHEN NOT (${retired})
        AND EXISTS(SELECT 1 FROM bw_accounts WHERE id=? AND revision=? AND value_json=?) THEN 1 ELSE 0 END`)
        .bind(system, account.id, account.id, account.previous.revision, account.previous.value_json))
      continue
    }
    statements.push(
      db.prepare(`INSERT INTO bw_guard SELECT CASE WHEN NOT (${occupied}) AND NOT (${retired}) THEN 1 ELSE 0 END`)
        .bind(...identityArgs(account), system, account.id),
      db.prepare('INSERT INTO bw_accounts VALUES(?,?,?)').bind(account.id, JSON.stringify(account.value), fingerprint),
      // Only an explicit native invitation may grant access to this account.
      db.prepare('INSERT INTO bw_company_legacy_accounts VALUES(?)').bind(account.id),
    )
    if (account.shipTo) {
      const id = crypto.randomUUID()
      statements.push(db.prepare("INSERT INTO bw_locations(id,account_id,kind,value_json,revision,is_default) VALUES(?,?,'ship-to',?,?,1)")
        .bind(id, account.id, JSON.stringify(account.shipTo), fingerprint))
    }
  }
  const id = crypto.randomUUID()
  statements.push(
    db.prepare('INSERT INTO bw_platform_imports VALUES(?,?,?,?,?,?,?,?,?)')
      .bind(id, fingerprint, system, source.shop, JSON.stringify(result.plan.map(row => row.id)),
        JSON.stringify({ manifestHash: source.manifestHash }), JSON.stringify(result.report), actor.id, new Date().toISOString()),
    audit(db, actor, id, 'import.approved', { source: system, revision: fingerprint,
      reason: JSON.stringify({ reason, source: result.report.source, planned: result.report.planned }) }),
  )
  try {
    await commit(db, actor, statements)
  } catch (error) {
    const winner = await findReceipt()
    if (winner) return replay(winner)
    if (error instanceof Error && /(?:CHECK|UNIQUE) constraint/.test(error.message))
      fail('IMPORT_CHANGED', 'Native state changed during apply. Review the import again.')
    throw error
  }
  return { id, replayed: false, ...result.report }
}
