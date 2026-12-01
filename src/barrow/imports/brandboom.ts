import type { Bindings } from '../../auth.server'
import { canonicalJson, sha256 } from '../../modules/import-kit/src/d1/index'
import { audit, commit } from '../access'
import { companyEmail } from '../company-policy'
import { fail, text, type Actor } from '../model'
import { parseBrandboomCustomers, type BrandboomWorkbook } from './brandboom-customers'
import { platformOwner } from './platform-history'
import { validateAccountValue } from './validation'

const system = 'brandboom-customers'
const hash = (value: unknown) => sha256(canonicalJson(value))
type Mapping = { pierCustomerId?: string; email?: string }
type Input = { tenant: string; workbook: BrandboomWorkbook; mappings?: Record<string, Mapping> }
type Approval = Input & { fingerprint: string; reason: string }
type Identity = { accountId: string; signature: string }
type Prior = { id: string; manifestHash: string | null; identities: string | null; scope: string }

const accountsQuery = `SELECT json_group_array(json_array(id,email,pier)) AS state FROM (
 SELECT id,json_extract(value_json,'$.email') AS email,json_extract(value_json,'$.pierCustomerId') AS pier
 FROM bw_accounts ORDER BY id)`
const membersQuery = `SELECT json_group_array(email) AS state FROM (
 SELECT email_key AS email FROM bw_company_members WHERE state IN ('active','invited')
 UNION SELECT o.email FROM oa_operators o WHERE o.role<>'member' OR o.id IN (SELECT user_id FROM bw_staff_members)
 ORDER BY email)`
const importsQuery = `SELECT json_group_array(json_object('id',id,'manifestHash',manifest_hash,'identities',identities,'scope',scope_json)) AS state FROM (
 SELECT id,json_extract(source_json,'$.manifestHash') AS manifest_hash,json_extract(source_json,'$.identities') AS identities,scope_json
 FROM bw_platform_imports WHERE system='brandboom-customers' AND tenant=? ORDER BY id)`
const missing = ['active buyer access', 'pricing and terms', 'products and lookbooks (including images)', 'orders and financial history']

function readInput(input: Input) {
 const tenant = text(input?.tenant, 'Brandboom source account', 100)
 if (!input.workbook || typeof input.workbook !== 'object' || typeof input.workbook.base64 !== 'string'
  || !input.workbook.base64 || input.workbook.base64.length > 1398104)
  fail('BRANDBOOM_WORKBOOK', 'Upload a Brandboom customer XLS workbook of at most 1 MiB.', 400)
 const workbook = { name: text(input.workbook.name, 'Workbook filename', 200), base64: input.workbook.base64 }
 const mappings = input.mappings ?? {}
 if (typeof mappings !== 'object' || Array.isArray(mappings) || Object.keys(mappings).length > 500)
  fail('BRANDBOOM_MAPPING', 'Supply mappings keyed by Brandboom Customer Code 1.', 400)
 for (const [code, mapping] of Object.entries(mappings)) {
  if (code.length > 100 || !mapping || typeof mapping !== 'object' || Array.isArray(mapping) || Object.keys(mapping).some(key => !['pierCustomerId', 'email'].includes(key))
   || (mapping.pierCustomerId !== undefined && (typeof mapping.pierCustomerId !== 'string' || mapping.pierCustomerId.length > 100))
   || (mapping.email !== undefined && (typeof mapping.email !== 'string' || mapping.email.length > 254)))
   fail('BRANDBOOM_MAPPING', 'Each mapping can supply a Pier customer ID and a reviewed account email.', 400)
 }
 return { tenant, workbook, mappings }
}

async function prepare(db: D1Database, input: ReturnType<typeof readInput>) {
 const { tenant, workbook, mappings } = input
 const source = parseBrandboomCustomers(workbook)
 const manifestHash = hash({ tenant, workbook: workbook.base64, mappings })
 const queries = [
  { sql: accountsQuery, params: [] },
  { sql: membersQuery, params: [] },
  { sql: importsQuery, params: [tenant] },
 ]
 const snapshots = (await db.batch<{ state: string }>(queries.map(query => db.prepare(query.sql).bind(...query.params))))
  .map(result => result.results[0].state)
 const nativeAccounts = JSON.parse(snapshots[0]) as [id: string, email: string, pier: string][]
 const reservedEmails = new Set((JSON.parse(snapshots[1]) as string[]).map(companyEmail))
 const prior = JSON.parse(snapshots[2]) as Prior[]
 const previousIdentities = new Map(prior.flatMap(job => Object.entries(JSON.parse(job.identities ?? '{}') as Record<string, Identity>)))
 const retiredAccounts = new Set(prior.filter(job => job.manifestHash === null).flatMap(job => JSON.parse(job.scope) as string[]))
 const existingBatch = prior.find(job => job.manifestHash === manifestHash)
 const errors = [...source.errors], warnings = [...source.warnings]
 const sourceCodes = new Set(source.customers.map(customer => customer.code))
 for (const code of Object.keys(mappings)) if (!sourceCodes.has(code)) errors.push(`Mapping for ${code} has no customer in this workbook.`)

 const emailOwners = new Map(nativeAccounts.map(([id, email]) => [companyEmail(email), id]))
 const pierOwners = new Map(nativeAccounts.map(([id, , pier]) => [pier, id]))
 const newAccounts: Array<{ id: string; value: ReturnType<typeof validateAccountValue> }> = []
 const newLocations: Array<{ id: string; accountId: string; kind: string; value: (typeof source.customers)[number]['addresses'][number]['value']; isDefault: number }> = []
 const identities = new Map<string, Identity>()
 const accounts = source.customers.map(customer => {
  const { code, name, emails, rows, addresses } = customer
  const mapping = Object.hasOwn(mappings, code) ? mappings[code] : undefined
  const accountId = `brandboom-${hash([tenant, code]).slice(0, 40)}`
  const previous = previousIdentities.get(code)
  const pierCustomerId = mapping?.pierCustomerId?.trim() ?? ''
  const email = companyEmail(mapping?.email ?? (emails.length === 1 ? emails[0] : ''))
  const retainedEmails = email ? emails.filter(candidate => candidate !== email) : []
  const label = `Customer ${code} (rows ${rows.join(', ')})`
  const startErrors = errors.length
  if (retiredAccounts.has(accountId)) errors.push(`${label}: an earlier import containing this customer was retired. Its source custody cannot be reactivated.`)
  if (!name) errors.push(`${label}: supply an Address Name.`)
  if (!pierCustomerId) errors.push(`${label}: enter its exact Pier customer ID.`)
  if (!email) errors.push(`${label}: choose or enter a reviewed account email.`)
  if (email && emails.length && !emails.includes(email))
   errors.push(`${label}: choose an email from this customer's exported cards.`)
  if (email && ((emailOwners.has(email) && emailOwners.get(email) !== accountId) || (!previous && reservedEmails.has(email))))
   errors.push(`${label}: the selected email belongs to another company or a supplier identity.`)
  if (pierCustomerId && pierOwners.has(pierCustomerId) && pierOwners.get(pierCustomerId) !== accountId)
   errors.push(`${label}: the Pier customer ID is already assigned to a different account.`)
  if (email) emailOwners.set(email, accountId)
  if (pierCustomerId) pierOwners.set(pierCustomerId, accountId)

  if (errors.length === startErrors) {
   try {
    const value = validateAccountValue({ name, email, pierCustomerId, lifecycle: 'on-hold', currency: 'USD', termsDays: 0,
     minimumCents: 0, prices: [], providerReferences: { brandboom: code } })
    const locations = addresses.map(({ subCode, kind, value }) => ({
     id: hash([system, accountId, subCode, kind]).slice(0, 60), accountId, kind, value,
    }))
    const signature = hash({ value, locations: [...locations].sort((a, b) => a.id.localeCompare(b.id)) })
    const exists = nativeAccounts.some(([id]) => id === accountId)
    identities.set(code, { accountId, signature })
    if (previous) {
     if (!exists || previous.accountId !== accountId || previous.signature !== signature)
      errors.push(`${label}: this source customer has already moved in. Review changes in Accounts and Locations.`)
    } else if (exists) {
     errors.push(`${label}: the destination account ID is already in use.`)
    } else {
     newAccounts.push({ id: accountId, value })
     const defaults = new Set<string>()
     for (const location of locations) {
      const isDefault = Number(!defaults.has(location.kind))
      defaults.add(location.kind)
      newLocations.push({ ...location, isDefault })
     }
    }
   } catch (cause) {
    if (!(cause instanceof Error) || !('code' in cause) || !String(cause.code).startsWith('ACCOUNT_')) throw cause
    errors.push(`${label}: ${cause.message}`)
   }
  }
  return { code, name, accountId, rows, emails, email, retainedEmails, pierCustomerId, addresses, alreadyImported: Boolean(previous) }
 })

 const counts = { sourceRows: source.rows, repeatedRows: source.repeatedRows, customers: accounts.length,
  sourceLocations: source.sourceLocations, locations: accounts.reduce((sum, account) => sum + account.addresses.length, 0),
  repeatedLocations: source.repeatedLocations, addressesRetainedOnly: source.skippedAddresses,
  newAccounts: newAccounts.length, newLocations: newLocations.length }
 const report = { counts, accounts, errors, warnings, retainedColumns: source.retainedColumns, missing }
 const fingerprint = hash({ system, version: 2, manifestHash, snapshots, report })
 return { report, fingerprint, manifestHash, existingBatch, queries, snapshots, identities, newAccounts, newLocations }
}

export async function previewBrandboom(env: Bindings, actor: Actor, input: Input) {
 platformOwner(actor)
 const result = await prepare(env.DB, readInput(input))
 return { ...result.report, fingerprint: result.fingerprint }
}

async function replay(db: D1Database, fingerprint: string, manifestHash: string) {
 const prior = await db.prepare(`SELECT id,json_extract(source_json,'$.manifestHash') AS manifestHash
  FROM bw_platform_imports WHERE system=? AND fingerprint=?`).bind(system, fingerprint).first<Pick<Prior, 'id' | 'manifestHash'>>()
 if (!prior) return null
 if (prior.manifestHash !== manifestHash) fail('BRANDBOOM_CHANGED', 'The reviewed workbook or mappings changed, or its custody was retired.')
 return { id: prior.id, fingerprint, replayed: true }
}

export async function applyBrandboom(env: Bindings, actor: Actor, input: Approval) {
 platformOwner(actor)
 const source = readInput(input), db = env.DB
 const fingerprint = text(input.fingerprint, 'Reviewed fingerprint', 64)
 const reason = text(input.reason, 'Approval reason', 1000)
 if (!/^[a-f0-9]{64}$/.test(fingerprint)) fail('IMPORT_APPROVAL', 'Supply the exact reviewed fingerprint.', 400)
 const manifestHash = hash({ tenant: source.tenant, workbook: source.workbook.base64, mappings: source.mappings })
 const prior = await replay(db, fingerprint, manifestHash)
 if (prior) return prior
 const plan = await prepare(db, source)
 if (plan.fingerprint !== fingerprint) fail('BRANDBOOM_CHANGED', 'The workbook, mappings or destination identities changed. Preview again.')
 if (plan.report.errors.length) fail('BRANDBOOM_UNRESOLVED', 'Resolve the errors in the Brandboom preview before applying.')
 if (plan.existingBatch) return { id: plan.existingBatch.id, fingerprint, replayed: true }

 const id = crypto.randomUUID()
 // Fence the reviewed identities and publish native rows and their source custody in one D1 transaction.
 const guards = plan.queries.map((query, index) => db.prepare(
  `INSERT INTO bw_guard(value) SELECT CASE WHEN (${query.sql})=? THEN 1 ELSE 0 END`).bind(...query.params, plan.snapshots[index]))
 const accounts = JSON.stringify(plan.newAccounts)
 const scope = plan.report.accounts.map(account => account.accountId)
 // Native company-user erasure matches email values in source custody, including alternate card emails.
 const contactEmails = [...new Set(plan.report.accounts.flatMap(({ emails, email }) => [...emails, email]))].sort()
 const custody = JSON.stringify({ manifestHash, workbook: source.workbook, identities: Object.fromEntries(plan.identities), contactEmails })
 try {
  await commit(db, actor, [
   ...guards,
   db.prepare(`INSERT INTO bw_accounts(id,value_json,revision)
    SELECT value->>'id',value->'value',? FROM json_each(?)`).bind(fingerprint, accounts),
   // Explicit native company invitations supersede the legacy automatic email bootstrap.
   db.prepare(`INSERT INTO bw_company_legacy_accounts(account_id)
    SELECT value->>'id' FROM json_each(?)`).bind(accounts),
   db.prepare(`INSERT INTO bw_locations(id,account_id,kind,value_json,revision,is_default)
    SELECT value->>'id',value->>'accountId',value->>'kind',value->'value',?,value->>'isDefault' FROM json_each(?)`)
    .bind(fingerprint, JSON.stringify(plan.newLocations)),
   db.prepare('INSERT INTO bw_platform_imports VALUES(?,?,?,?,?,?,?,?,?)').bind(id, fingerprint, system, source.tenant,
    JSON.stringify(scope), custody, JSON.stringify(plan.report), actor.id, new Date().toISOString()),
   audit(db, actor, id, 'import.approved', { revision: fingerprint, source: system,
    reason: JSON.stringify({ reason, counts: plan.report.counts }) }),
  ])
 } catch (cause) {
  const winner = await replay(db, fingerprint, manifestHash)
  if (winner) return winner
  if (cause instanceof Error && /(?:CHECK|UNIQUE) constraint/i.test(cause.message))
   fail('BRANDBOOM_CHANGED', 'The destination identities or owner session changed during apply. Preview again.')
  throw cause
 }
 return { id, fingerprint, replayed: false }
}

export type BrandboomPreview = Awaited<ReturnType<typeof previewBrandboom>>
