import { audit, changed, commit } from './access'
import { account } from './accounts'
import { now } from './clock'
import { requireCompanyRight } from './company-policy'
import { fail, requirePerson, supplierDate, text, type Actor, type Order } from './model'

type CertificateRow = {
 id: string; account_id: string; reference: string; state: string; effective_on: string; expires_on: string
 ship_to_ids: string; registered_by: string; registered_at: string; revision: string
 review_status: 'pending' | 'approved' | 'declined'; reviewed_by: string | null; reviewed_at: string | null; review_reason: string | null
}
const certificate = (row: CertificateRow) => ({
 id: row.id, accountId: row.account_id, reference: row.reference, state: row.state, effectiveOn: row.effective_on, expiresOn: row.expires_on,
 shipToIds: JSON.parse(row.ship_to_ids) as string[], revision: row.revision, status: row.review_status,
 registeredBy: row.registered_by, registeredAt: row.registered_at,
 review: row.reviewed_at ? { by: row.reviewed_by!, at: row.reviewed_at, reason: row.review_reason! } : null,
})
export type ResaleCertificate = ReturnType<typeof certificate>
export type ResaleCoverage =
 | { status: 'uncovered'; asOf: string }
 | { status: 'covered' | 'expired' | 'pending' | 'not-yet-effective'; asOf: string; certificateId: string; reference: string; effectiveOn: string; expiresOn: string }

const canReviewResaleCertificates = (actor: Actor) => ['owner', 'admin'].includes(actor.role)

async function registerAccess(db: D1Database, actor: Actor, accountId: unknown) {
 requirePerson(actor)
 const selected = await account(db, actor, text(accountId, 'Account'))
 if (!canReviewResaleCertificates(actor) && actor.staff) fail('FORBIDDEN', 'Only the supplier owner or an administrator can review resale certificates.', 403)
 const member = await requireCompanyRight(db, actor, selected.id, 'administrator')
 return { selected, member }
}

export async function resaleCertificatesForAccounts(db: D1Database, accountIds: string[]) {
 if (!accountIds.length) return []
 const { results } = await db.prepare('SELECT * FROM bw_resale_certificates WHERE account_id IN (SELECT value FROM json_each(?)) ORDER BY rowid DESC')
  .bind(JSON.stringify(accountIds)).all<CertificateRow>()
 return results.map(certificate)
}

export async function readResaleCertificates(db: D1Database, actor: Actor, accountId: string) {
 const { selected } = await registerAccess(db, actor, accountId)
 return { certificates: await resaleCertificatesForAccounts(db, [selected.id]), asOf: supplierDate(await now()) }
}

function validityDate(value: unknown, label: string) {
 const date = text(value, label, 10)
 const instant = Date.parse(date + 'T00:00:00Z')
 if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(instant) || new Date(instant).toISOString().slice(0, 10) !== date)
  fail('DATE', `${label} must be a valid YYYY-MM-DD date.`, 400)
 return date
}

const invalidShipTos = `SELECT 1 FROM json_each(?) AS requested WHERE NOT EXISTS (
  SELECT 1 FROM bw_locations WHERE id=requested.value AND account_id=? AND kind='ship-to'
  AND archived=0 AND json_extract(value_json,'$.state')=?
 )`

export async function resaleCertificateCommand(db: D1Database, actor: Actor, type: 'resale-certificate.register' | 'resale-certificate.review', p: any) {
 const { selected, member } = await registerAccess(db, actor, p.accountId)
 const revision = crypto.randomUUID(), at = (await now()).toISOString()
 const context = { accountId: selected.id, revision, source: type }
 if (type === 'resale-certificate.register') {
  if (!member) fail('FORBIDDEN', 'A company administrator must register the resale certificate.', 403)
  if (selected.value.lifecycle === 'closed') fail('FORBIDDEN', 'This trade account is closed.', 403)
  const reference = text(p.reference, 'Certificate reference', 80), state = text(p.state, 'State', 2).toUpperCase()
  const effectiveOn = validityDate(p.effectiveOn, 'Effective date'), expiresOn = validityDate(p.expiresOn, 'Expiry date')
  if (effectiveOn > expiresOn) fail('DATE', 'The expiry date must be on or after the effective date.', 400)
  if (!Array.isArray(p.shipToIds) || !p.shipToIds.length || p.shipToIds.length > 100) fail('LOCATION', 'Choose between 1 and 100 ship-tos covered by this certificate.', 400)
  const shipToIds: string[] = p.shipToIds.map((value: unknown) => text(value, 'Ship-to', 60))
  const ids = JSON.stringify([...new Set(shipToIds)])
  if (await db.prepare(invalidShipTos).bind(ids, selected.id, state).first()) fail('LOCATION', 'Choose current ship-tos in the certificate’s state and this company.', 400)
  const id = crypto.randomUUID()
  await commit(db, { ...actor, company: member }, [
   db.prepare(`INSERT INTO bw_resale_certificates(id,account_id,reference,state,effective_on,expires_on,ship_to_ids,registered_by,registered_at,revision)
    SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM bw_accounts WHERE id=? AND revision=?) AND NOT EXISTS(${invalidShipTos})`)
    .bind(id, selected.id, reference, state, effectiveOn, expiresOn, ids, actor.id, at, revision, selected.id, selected.revision, ids, selected.id, state),
   changed(db),
   audit(db, actor, id, 'resale-certificate.registered', { ...context, reason: 'Company administrator registered a resale certificate for review.' }),
  ])
  return certificate({ id, account_id: selected.id, reference, state, effective_on: effectiveOn, expires_on: expiresOn,
   ship_to_ids: ids, registered_by: actor.id, registered_at: at, revision, review_status: 'pending', reviewed_by: null, reviewed_at: null, review_reason: null })
 }
 if (!canReviewResaleCertificates(actor)) fail('FORBIDDEN', 'Only the supplier owner or an administrator can review resale certificates.', 403)
 const id = text(p.id, 'Certificate', 60)
 const prior = await db.prepare('SELECT * FROM bw_resale_certificates WHERE id=? AND account_id=?').bind(id, selected.id).first<CertificateRow>()
 if (!prior) fail('NOT_FOUND', 'Certificate not found.', 404)
 if (prior.revision !== p.revision || prior.review_status !== 'pending') fail('CHANGED', 'This certificate has changed or already been reviewed. Refresh the register.')
 const status = p.decision
 if (status !== 'approved' && status !== 'declined') fail('INPUT', 'Approve or decline this certificate.', 400)
 const reason = text(p.reason, 'Review reason', 500)
 if (status === 'approved' && await db.prepare(invalidShipTos).bind(prior.ship_to_ids, selected.id, prior.state).first())
  fail('LOCATION', 'The listed ship-tos changed. Decline this certificate so the buyer can register it with current locations.')
 await commit(db, actor, [
  db.prepare(`UPDATE bw_resale_certificates SET review_status=?,reviewed_by=?,reviewed_at=?,review_reason=?,revision=?
   WHERE id=? AND account_id=? AND revision=? AND review_status='pending' AND (?='declined' OR NOT EXISTS(${invalidShipTos}))`)
   .bind(status, actor.id, at, reason, revision, id, selected.id, prior.revision, status, prior.ship_to_ids, selected.id, prior.state),
  changed(db),
  audit(db, actor, id, `resale-certificate.${status}`, { ...context, reason: `Supplier ${status} the registered resale certificate.` }),
 ])
 return certificate({ ...prior, review_status: status, reviewed_by: actor.id, reviewed_at: at, review_reason: reason, revision })
}

/** Current evidence only. Use the order's ship-to snapshot and require it to still be active in the same state. */
export async function orderResaleCoverage(db: D1Database, orders: Order[]): Promise<Record<string, ResaleCoverage>> {
 const places = orders.flatMap(order => order.shipTo?.state ? [{
  orderId: order.id, accountId: order.accountId, shipToId: order.shipTo.id, state: order.shipTo.state,
 }] : [])
 const coverage = new Map<string, ResaleCoverage>()
 if (!places.length) return {}
 const asOf = supplierDate(await now())
 const { results } = await db.prepare(`WITH candidates AS (
  SELECT json_extract(w.value,'$.orderId') AS order_id, c.id, c.reference, c.effective_on, c.expires_on,
   CASE WHEN c.review_status='pending' THEN 2 WHEN c.effective_on>?2 THEN 3 WHEN c.expires_on<?2 THEN 4 ELSE 1 END AS priority,
   c.rowid AS position
  FROM json_each(?1) w
  JOIN bw_locations l ON l.id=json_extract(w.value,'$.shipToId') AND l.account_id=json_extract(w.value,'$.accountId')
   AND l.kind='ship-to' AND l.archived=0 AND json_extract(l.value_json,'$.state')=json_extract(w.value,'$.state')
  JOIN bw_resale_certificates c ON c.account_id=l.account_id AND c.state=json_extract(w.value,'$.state')
   AND EXISTS(SELECT 1 FROM json_each(c.ship_to_ids) WHERE value=l.id)
  WHERE c.review_status='approved' OR (c.review_status='pending' AND c.expires_on>=?2)
 ), ranked AS (
  SELECT *, row_number() OVER(PARTITION BY order_id ORDER BY priority, expires_on DESC, position DESC) AS rank FROM candidates
 ) SELECT order_id, id, reference, effective_on, expires_on, priority FROM ranked WHERE rank=1`)
 .bind(JSON.stringify(places), asOf).all<{ order_id: string; id: string; reference: string; effective_on: string; expires_on: string; priority: 1 | 2 | 3 | 4 }>()
 for (const { orderId } of places) coverage.set(orderId, { status: 'uncovered', asOf })
 const statuses = { 1: 'covered', 2: 'pending', 3: 'not-yet-effective', 4: 'expired' } as const
 for (const row of results) coverage.set(row.order_id, { status: statuses[row.priority], asOf, certificateId: row.id, reference: row.reference, effectiveOn: row.effective_on, expiresOn: row.expires_on })
 return Object.fromEntries(coverage)
}
