import type { Bindings } from '../auth.server'
import { operatorMail } from '../mail.server.mjs'
import { createD1DevelopmentOutbox } from '../modules/mail/src/development/index.mjs'
import { account } from './accounts'
import { audit, changed, commit } from './access'
import { commercialAuditEvent } from './audit-event'
import { now } from './clock'
import { requireCompanyRight } from './company-policy'
import type { FollowupValue } from './followups'
import { fail, requirePerson, requireSupplier, text, type Actor } from './model'
import { calendarDate, invoiceOverdueDays, reportZone } from './report-zone'

type Reminder = {
 order_id: string; account_id: string; contact_id: string | null; consent_revision: string
 source_revision: string; invoice_number: string; currency: string; outstanding_cents: number
 paid_cents: number; credit_cents: number; captures: number; send_on: string; time_zone: string
 status: 'scheduled' | 'uncertain' | 'accepted' | 'local' | 'stopped' | 'failed' | 'restored'
 reason: string; revision: string; updated_at: string
}
type Basis = {
 orderRevision: string; invoiceNumber: string; issuedOn: string; dueOn: string; orderStatus: string
 lifecycle: string; currency: string; total: number; paid: number; credited: number; captures: number
 promise: number; exception: number; taskClosed: number; email: string | null; consentRevision: string | null
 suppressed: number
}
const currency = "coalesce(json_extract(o.value_json,'$.currency'),'AUD')"
const principal = (table: 'bw_card_allocations' | 'bw_credit_applications') => `(
 SELECT coalesce(sum(json_extract(f.value_json,'$.amountCents')),0) FROM ${table} f
 WHERE f.order_id=o.id AND f.account_id=o.account_id AND json_extract(f.value_json,'$.currency')=${currency}
)`
const paid = principal('bw_card_allocations'), credited = principal('bw_credit_applications')
const invoiceLocationAllowed = (policy: string) => `json_extract(${policy},'$.locations')='all'
 OR EXISTS(SELECT 1 FROM json_each(${policy},'$.locations') WHERE value=json_extract(o.value_json,'$.shipTo.id'))`
const contactJoin = `
 JOIN bw_company_members m ON m.account_id=c.account_id AND m.user_id=c.user_id AND m.state='active'
  AND m.erased_at IS NULL AND m.revision=c.member_revision
 JOIN oa_operators p ON p.id=c.user_id AND p.status='active' AND p.role='member' AND p.version=c.operator_version
  AND p.email=m.email
 WHERE EXISTS(SELECT 1 FROM json_each(m.policy_json,'$.rights') WHERE value='finance')`
// Read the same basis at review and inside the dispatch claim. A concurrent posting,
// opt-out or promise therefore either precedes the claim or changes it into a no-op.
const basisQuery = `
 WITH contact AS (
  SELECT c.revision,p.email,m.policy_json FROM bw_invoice_reminder_consent c ${contactJoin}
  AND c.account_id=? AND c.user_id=?
 )
 SELECT json_object(
  'orderRevision',o.revision,'invoiceNumber',json_extract(o.value_json,'$.invoice.number'),
  'issuedOn',json_extract(o.value_json,'$.invoice.issuedAt'),'dueOn',json_extract(o.value_json,'$.invoice.dueAt'),
  'orderStatus',json_extract(o.value_json,'$.status'),'lifecycle',coalesce(json_extract(a.value_json,'$.lifecycle'),'active'),
  'currency',${currency},'total',json_extract(o.value_json,'$.totalCents'),'paid',${paid},'credited',${credited},
  'captures',(SELECT count(*) FROM bw_card_payments cp WHERE cp.order_id=o.id AND cp.account_id=o.account_id
    AND json_extract(cp.value_json,'$.state')='captured' AND json_extract(cp.value_json,'$.capturedAt') IS NOT NULL
    AND json_extract(cp.value_json,'$.providerPaymentId') IS NOT NULL),
  'promise',EXISTS(SELECT 1 FROM bw_payment_promises pp WHERE pp.order_id=o.id AND pp.account_id=o.account_id
    AND (json_extract(pp.value_json,'$.state') IN ('open','missed') OR json_extract(pp.value_json,'$.pause.until')>=?)),
  'exception',EXISTS(SELECT 1 FROM bw_card_payments cp WHERE cp.account_id=o.account_id
    AND (cp.order_id=o.id OR cp.id IN (SELECT payment_id FROM bw_card_allocations WHERE order_id=o.id AND account_id=o.account_id))
    AND json_extract(cp.value_json,'$.exception.verifiedAt') IS NOT NULL
    AND (json_extract(cp.value_json,'$.exception.resolvedAt') IS NULL OR json_extract(cp.value_json,'$.exception.resolution') IS NULL)),
  'taskClosed',EXISTS(SELECT 1 FROM bw_followups WHERE id='invoice-reminder:'||o.id AND json_extract(value_json,'$.status')='closed'),
  'email',contact.email,'consentRevision',contact.revision,
  'suppressed',EXISTS(SELECT 1 FROM rer_mail_event_receipts e,json_each(e.event_json,'$.recipients') r
    WHERE json_extract(e.event_json,'$.status') IN ('bounced','complained','rejected') AND lower(r.value)=lower(contact.email))
 ) AS value
 FROM bw_orders o JOIN bw_accounts a ON a.id=o.account_id
 LEFT JOIN contact ON (${invoiceLocationAllowed('contact.policy_json')})
 WHERE o.id=? AND o.account_id=? AND json_extract(o.value_json,'$.invoice.number') IS NOT NULL`
const basisArgs = (accountId: string, orderId: string, contactId: string | null, today: string) => [accountId, contactId, today, orderId, accountId] as const
const finance = (actor: Actor) => {
 requirePerson(actor)
 requireSupplier(actor)
 if (actor.staff && actor.staff.role !== 'finance') fail('FORBIDDEN', 'Only finance staff, owners and admins manage invoice reminders.', 403)
}
const taskId = (orderId: string) => 'invoice-reminder:' + orderId
const balance = (basis: Basis) => basis.total - basis.paid - basis.credited
const publicReminder = (row: Reminder) => ({
 orderId: row.order_id, accountId: row.account_id, invoiceNumber: row.invoice_number, currency: row.currency,
 outstandingCents: row.outstanding_cents, sendOn: row.send_on, timeZone: row.time_zone, status: row.status,
 reason: row.reason, updatedAt: row.updated_at, revision: row.revision, sourceRevision: row.source_revision, followupId: taskId(row.order_id),
})
export async function invoiceReminderRows(db: D1Database, orderIds: readonly string[]) {
 if (!orderIds.length) return []
 return (await db.prepare('SELECT * FROM bw_invoice_reminders WHERE order_id IN (SELECT value FROM json_each(?)) ORDER BY order_id')
  .bind(JSON.stringify(orderIds)).all<Reminder>()).results.map(publicReminder)
}
export async function invoiceReminderContacts(env: Bindings, actor: Actor, accountId: string, orderId: string | null) {
 finance(actor)
 await account(env.DB, actor, text(accountId, 'Trade account'))
 return (await env.DB.prepare(`SELECT c.user_id AS id,m.display_name AS name,p.email FROM bw_invoice_reminder_consent c
  ${contactJoin} AND c.account_id=?
  AND (? IS NULL OR EXISTS(SELECT 1 FROM bw_orders o WHERE o.account_id=c.account_id AND o.id=?
   AND (${invoiceLocationAllowed('m.policy_json')})))
  ORDER BY m.display_name,c.user_id`).bind(accountId, orderId, orderId).all<{id:string;name:string;email:string}>()).results
}
async function billingContact(env: Bindings, actor: Actor, accountId: string) {
 requirePerson(actor)
 if (actor.role !== 'member' || actor.staff) fail('FORBIDDEN', 'A company billing contact must manage their own preference.', 403)
 return (await requireCompanyRight(env.DB, actor, text(accountId, 'Trade account'), 'finance'))!
}
export async function invoiceReminderPreference(env: Bindings, actor: Actor, accountId: string) {
 const member = await billingContact(env, actor, accountId)
 const row = await env.DB.prepare('SELECT revision FROM bw_invoice_reminder_consent WHERE account_id=? AND user_id=? AND operator_version=? AND member_revision=?')
  .bind(member.accountId, actor.id, actor.version, member.revision).first<{revision:string}>()
 return { enabled: !!row, email: actor.email }
}
export async function setInvoiceReminderPreference(env: Bindings, actor: Actor, input: {accountId:unknown; enabled:unknown}) {
 const accountId = text(input.accountId, 'Trade account')
 const member = await billingContact(env, actor, accountId)
 if (typeof input.enabled !== 'boolean') fail('INPUT', 'Choose whether to receive invoice reminders.', 400)
 const revision = crypto.randomUUID()
 const statement = input.enabled
  ? env.DB.prepare(`INSERT INTO bw_invoice_reminder_consent VALUES(?,?,?,?,?)
    ON CONFLICT(account_id,user_id) DO UPDATE SET operator_version=excluded.operator_version,member_revision=excluded.member_revision,revision=excluded.revision
    WHERE operator_version<>excluded.operator_version OR member_revision<>excluded.member_revision`)
    .bind(accountId, actor.id, actor.version, member.revision, revision)
  : env.DB.prepare('DELETE FROM bw_invoice_reminder_consent WHERE account_id=? AND user_id=?').bind(accountId, actor.id)
 const event = commercialAuditEvent(actor.id, accountId, 'invoice-reminder.consent', {
  accountId, revision, source: 'invoice-reminder.consent',
  reason: input.enabled ? 'The signed-in billing contact opted in to overdue invoice email.' : 'The signed-in billing contact withdrew overdue invoice email consent.',
 })
 await commit(env.DB, {...actor, company: member}, [statement, env.DB.prepare(event.sql.replace('VALUES(?,?,?,?,?,?)', 'SELECT ?,?,?,?,?,? WHERE changes()=1')).bind(...event.params)])
 return invoiceReminderPreference(env, actor, accountId)
}
function stopReason(basis: Basis | null, today: string, row?: Reminder) {
 if (!basis || basis.orderStatus !== 'approved' || basis.issuedOn > today || !(invoiceOverdueDays(today, basis.dueOn) > 0)) return 'The invoice is no longer eligible for an overdue reminder.'
 if (basis.lifecycle !== 'active') return 'The trade account is no longer active.'
 if (balance(basis) <= 0) return 'Verified allocations and applied credits cover the invoice.'
 if (row && (basis.paid !== row.paid_cents || basis.credited !== row.credit_cents || basis.captures !== row.captures)) return 'Payment or credit activity changed after scheduling. Review the current balance.'
 if (basis.promise) return 'A buyer promise or collection pause is active.'
 if (basis.exception) return 'A verified payment exception needs review.'
 if (!basis.consentRevision || row && basis.consentRevision !== row.consent_revision) return 'The billing contact no longer has matching permission and consent.'
 if (basis.suppressed) return 'The mail provider recorded a recipient suppression.'
 if (row && basis.orderRevision !== row.source_revision) return 'The invoice source changed after scheduling.'
 if (basis.taskClosed) return 'Finance closed the collection follow-up.'
 return null
}
export async function scheduleInvoiceReminder(env: Bindings, actor: Actor, input: {accountId:unknown; orderId:unknown; contactId:unknown; sourceRevision:unknown; sendOn:unknown}) {
 finance(actor)
 const accountId = text(input.accountId, 'Trade account'), orderId = text(input.orderId, 'Invoice order')
 await account(env.DB, actor, accountId)
 const contactId = text(input.contactId, 'Billing contact'), sendOn = text(input.sendOn, 'Reminder date', 10)
 const timeZone = await reportZone(env.DB), at = await now(), today = calendarDate(at, timeZone)
 const date = Date.parse(sendOn + 'T00:00:00Z')
 if (!/^\d{4}-\d{2}-\d{2}$/.test(sendOn) || !Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== sendOn || sendOn < today) fail('INPUT', 'Choose today or a future supplier-calendar date.', 400)
 const db = env.DB, args = basisArgs(accountId, orderId, contactId, today)
 const snapshot = (await db.prepare(basisQuery).bind(...args).first<{value:string}>())?.value
 if (!snapshot) fail('NOT_FOUND', 'Invoice not found for this trade account.', 404)
 const basis = JSON.parse(snapshot) as Basis
 if (basis.orderRevision !== input.sourceRevision) fail('REVISION', 'The invoice changed. Reload invoice aging before scheduling.', 409)
 const existing = await db.prepare('SELECT * FROM bw_invoice_reminders WHERE order_id=? AND account_id=?').bind(orderId, accountId).first<Reminder>()
 if (existing) {
  if (existing.contact_id === contactId && existing.send_on === sendOn) return publicReminder(existing)
  fail('REMINDER_EXISTS', 'This invoice already has a reminder record. Review its collection follow-up.', 409)
 }
 const blocked = stopReason(basis, today)
 if (blocked) fail('REMINDER_INELIGIBLE', blocked, 409)
 const revision = crypto.randomUUID(), stamp = at.toISOString(), id = taskId(orderId)
 const reason = 'Scheduled one overdue reminder after reviewing the invoice and the billing contact’s opt-in.'
 const task: FollowupValue = {
  id, kind: 'invoice-reminder', accountId, sourceId: orderId, sourcePath: '/api/barrow/orders/' + encodeURIComponent(orderId),
  title: 'Collect overdue invoice ' + basis.invoiceNumber, reason: 'Review invoice settlement and decide the next collection action.',
  priority: 2, ownerId: actor.id, nextContactDate: sendOn, status: 'open', createdAt: stamp, contacts: [],
 }
 await commit(db, actor, [
  db.prepare(`INSERT INTO bw_invoice_reminders
   SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE (${basisQuery})=?`)
   .bind(orderId, accountId, contactId, basis.consentRevision, basis.orderRevision, basis.invoiceNumber, basis.currency,
    balance(basis), basis.paid, basis.credited, basis.captures, sendOn, timeZone, 'scheduled', reason, revision, stamp, ...args, snapshot),
  changed(db),
  db.prepare('INSERT INTO bw_followups(id,account_id,value_json,revision) VALUES(?,?,?,?)').bind(id, accountId, JSON.stringify(task), revision),
  audit(db, actor, id, 'invoice-reminder.scheduled', {accountId, orderId, revision, source: basis.orderRevision, reason}),
 ])
 return (await invoiceReminderRows(db, [orderId]))[0]
}
function systemAudit(db: D1Database, row: Reminder, revision: string, action: string, reason: string) {
 const event = commercialAuditEvent('system:invoice-reminders', taskId(row.order_id), action, {
  accountId: row.account_id, orderId: row.order_id, revision, source: row.source_revision, reason,
 })
 return db.prepare(event.sql.replace('VALUES(?,?,?,?,?,?)', 'SELECT ?,?,?,?,?,? WHERE changes()=1')).bind(...event.params)
}
async function closeSettledFollowups(db: D1Database, stamp: string) {
 const settled = ` FROM bw_orders o WHERE o.id=? AND o.account_id=?
  AND json_extract(o.value_json,'$.invoice.number')=? AND ${currency}=?
  AND json_extract(o.value_json,'$.totalCents')<=${paid}+${credited}`
 const rows = await db.prepare(`SELECT r.* FROM bw_invoice_reminders r JOIN bw_followups f ON f.id='invoice-reminder:'||r.order_id
  JOIN bw_orders o ON o.id=r.order_id AND o.account_id=r.account_id
  WHERE r.status<>'restored' AND json_extract(f.value_json,'$.status')='open'
  AND json_extract(o.value_json,'$.invoice.number')=r.invoice_number AND ${currency}=r.currency
  AND json_extract(o.value_json,'$.totalCents')<=${paid}+${credited}
  ORDER BY r.order_id LIMIT 50`).all<Reminder>()
 for (const row of rows.results) {
  const id = taskId(row.order_id), revision = crypto.randomUUID(), reason = 'Verified allocations and applied credits cover the invoice.'
  await db.batch([
   db.prepare(`UPDATE bw_followups SET value_json=json_set(value_json,'$.status','closed','$.resolution',?,'$.resolvedBy','system:invoice-reminders','$.resolvedAt',?),revision=?
    WHERE id=? AND json_extract(value_json,'$.status')='open' AND EXISTS(SELECT 1${settled})`)
    .bind(reason, stamp, revision, id, row.order_id, row.account_id, row.invoice_number, row.currency),
   systemAudit(db, row, revision, 'invoice-reminder.settled', reason),
  ])
 }
}
function reminderMessage(row: Reminder, basis: Basis, sender: string) {
 const amount = new Intl.NumberFormat('en-US', {style:'currency',currency:row.currency,currencyDisplay:'code'}).format(row.outstanding_cents / 100)
 const summary = `Invoice ${row.invoice_number} was due on ${basis.dueOn}. Outstanding balance: ${amount}.`
 const instructions = 'Sign in to Barrow to review your account statement and manage billing email preferences.'
 return {
  deliveryId: taskId(row.order_id), from: sender, to: [basis.email!],
  subject: 'Overdue Barrow invoice ' + row.invoice_number, headers: {},
  text: summary + '\n\n' + instructions,
  html: '<p>' + summary.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`) + '</p><p>' + instructions + '</p>',
 }
}
export async function dispatchInvoiceReminders(env: Bindings) {
 const db = env.DB, at = await now(), stamp = at.toISOString()
 if (env.RER_DEMO === '1') return
 await closeSettledFollowups(db, stamp)
 const rows = await db.prepare("SELECT * FROM bw_invoice_reminders WHERE status='scheduled' AND send_on<=? ORDER BY send_on,order_id LIMIT 50")
  .bind(calendarDate(at, 'Pacific/Kiritimati')).all<Reminder>()
 const local = env.AUTH_LOCAL === 'true' && env.MAIL_PROVIDER === 'development'
 const hosted = env.AUTH_LOCAL !== 'true' && !!env.MAIL_API_KEY && !!env.MAIL_PROVIDER && !['none','development'].includes(env.MAIL_PROVIDER)
 for (const row of rows.results) {
  const today = calendarDate(at, row.time_zone)
  if (row.send_on > today) continue
  const args = basisArgs(row.account_id, row.order_id, row.contact_id, today)
  const snapshot = (await db.prepare(basisQuery).bind(...args).first<{value:string}>())?.value ?? null
  const basis = snapshot ? JSON.parse(snapshot) as Basis : null
  const blocked = stopReason(basis, today, row)
  if (!blocked && (!env.MAIL_FROM || !local && !hosted)) continue
  const revision = crypto.randomUUID()
  const status = blocked ? 'stopped' : local ? 'local' : 'uncertain'
  const reason = blocked ?? (local ? 'Recorded in the private local outbox.' : 'Submission claimed. Delivery is unknown until the sender responds.')
  const update = db.prepare(`UPDATE bw_invoice_reminders SET status=?,reason=?,revision=?,updated_at=? WHERE order_id=? AND revision=?
   AND status='scheduled' AND (${basisQuery}) IS ?`)
   .bind(status, reason, revision, stamp, row.order_id, row.revision, ...args, snapshot)
  const event = systemAudit(db, row, revision, 'invoice-reminder.' + (status === 'uncertain' ? 'claimed' : status), reason)
  if (!blocked && local) {
   // Reuse the outbox's validation and retention in the same D1 batch as the claim.
   // A stale claim or failed capture rolls back the status, audit and message together.
   const outbox = createD1DevelopmentOutbox({db: {
    prepare: sql => db.prepare(sql),
    batch: async statements => (await db.batch([
     update, event, changed(db), ...statements as D1PreparedStatement[], db.prepare('DELETE FROM bw_guard'),
    ])).slice(3, -1),
   }})
   try { await outbox.put(reminderMessage(row, basis!, env.MAIL_FROM!)) }
   catch { /* A rolled-back local write remains eligible for the next scheduled run. */ }
   continue
  }
  const [claim] = await db.batch([update, event])
  if (blocked || !claim.meta.changes) continue
  let outcomeStatus: Reminder['status'] = 'uncertain', result = 'The sender outcome is unknown. Review the follow-up before contacting the buyer again.'
  try {
   const sent = await operatorMail(env)?.send(reminderMessage(row, basis!, env.MAIL_FROM!))
   if (sent?.status === 'accepted') {
    outcomeStatus = 'accepted'; result = 'The mail provider accepted the reminder.'
   } else if (sent?.status === 'rejected' || sent?.status === 'rate_limited') {
    outcomeStatus = 'failed'; result = 'The mail provider did not accept the reminder. Review the follow-up.'
   }
  } catch { /* An interrupted submission is never automatically repeated. */ }
  const outcome = crypto.randomUUID()
  await db.batch([
   db.prepare('UPDATE bw_invoice_reminders SET status=?,reason=?,revision=?,updated_at=? WHERE order_id=? AND revision=?')
    .bind(outcomeStatus, result, outcome, (await now()).toISOString(), row.order_id, revision),
   systemAudit(db, row, outcome, 'invoice-reminder.' + outcomeStatus, result),
  ])
 }
}
