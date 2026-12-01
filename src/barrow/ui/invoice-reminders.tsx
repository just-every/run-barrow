import { useEffect, useState } from 'react'
import type { FinanceRow } from '../finance-report'
import type { invoiceReminderContacts, invoiceReminderRows } from '../invoice-reminders'
import { errorMessage, request } from './api'
import { Notice } from './primitives'

type Reminder = Awaited<ReturnType<typeof invoiceReminderRows>>[number]
type Contacts = Awaited<ReturnType<typeof invoiceReminderContacts>>
const labels: Record<Reminder['status'],string> = {
 scheduled: 'Scheduled', uncertain: 'Sender outcome unknown', accepted: 'Accepted by mail provider',
 local: 'Recorded in local outbox', stopped: 'Stopped', failed: 'Send failed', restored: 'Restored history',
}
type Invoice = Pick<FinanceRow,'accountId'|'orderId'|'invoiceNumber'|'sourceRevision'|'overdueDays'|'outstandingCents'>

export function InvoiceReminder({ row, reminder, today, asOf }: { row: Invoice; reminder?: Reminder; today: string; asOf: string }) {
 const [open, setOpen] = useState(false), [contacts, setContacts] = useState<Contacts | null>(null)
 const [contactId, setContactId] = useState(''), [sendOn, setSendOn] = useState(today)
 const [busy, setBusy] = useState(false), [error, setError] = useState(''), [saved, setSaved] = useState<Reminder>()
 const current = reminder ?? saved
 useEffect(() => {
  if (!open || current) return
  let active = true
  void request<Contacts>('/api/barrow/invoice-reminder-contacts?' + new URLSearchParams({accountId:row.accountId, orderId:row.orderId}))
   .then(value => { if (active) setContacts(value) })
   .catch(cause => { if (active) setError(errorMessage(cause)) })
  return () => { active = false }
 }, [open, current, row.accountId, row.orderId])
 if (current) return <p><strong>Reminder {labels[current.status].toLowerCase()}</strong> · {current.sendOn} ({current.timeZone}). {current.reason}</p>
 if (asOf !== today || row.overdueDays <= 0 || row.outstandingCents <= 0) return null
 async function schedule() {
  setBusy(true); setError('')
  try {
   const {result} = await request<{result:Reminder}>('/api/barrow/commands', {
    type:'invoice-reminder.schedule', payload:{ accountId:row.accountId, orderId:row.orderId, sourceRevision:row.sourceRevision, contactId, sendOn },
   })
   setSaved(result)
  } catch (cause) { setError(errorMessage(cause)) } finally { setBusy(false) }
 }
 return <details className="br-details" onToggle={event => setOpen(event.currentTarget.open)}>
  <summary>Schedule overdue reminder</summary>
  {error && <Notice error>{error}</Notice>}
  {contacts ? contacts.length ? <form className="br-stack" aria-label={`Schedule reminder for ${row.invoiceNumber}`} onSubmit={event => { event.preventDefault(); void schedule() }}>
   <label>Opted-in billing contact<select required value={contactId} onChange={event => setContactId(event.target.value)}>
    <option value="">Choose a contact</option>{contacts.map(contact => <option key={contact.id} value={contact.id}>{contact.name} · {contact.email}</option>)}
   </select></label>
   <label>Send on<input type="date" required min={today} value={sendOn} onChange={event => setSendOn(event.target.value)} /></label>
   <p className="br-quiet-text">One reminder per invoice. Barrow assigns you the follow-up and rechecks the balance, promises and contact consent on the send date.</p>
   <button disabled={busy || !contactId || !sendOn}>{busy ? 'Scheduling…' : 'Schedule and assign to me'}</button>
  </form> : <p>No authorized billing contacts have opted in for this invoice.</p> : !error && <p role="status">Reading billing contacts…</p>}
 </details>
}

type Preference = { enabled: boolean; email: string }
export function InvoiceReminderPreference({ accountId }: { accountId: string }) {
 const [preference, setPreference] = useState<Preference>(), [busy, setBusy] = useState(false)
 const [error, setError] = useState(''), [status, setStatus] = useState('')
 useEffect(() => {
  let active = true
  void request<Preference>('/api/barrow/invoice-reminder-preference?' + new URLSearchParams({accountId}))
   .then(value => { if (active) setPreference(value) })
   .catch(cause => { if (active) setError(errorMessage(cause)) })
  return () => { active = false }
 }, [accountId])
 async function save(enabled: boolean) {
  setBusy(true); setError(''); setStatus('')
  try {
   const {result} = await request<{result:Preference}>('/api/barrow/commands', {
    type:'invoice-reminder.consent', payload:{accountId, enabled},
   })
   setPreference(result); setStatus(result.enabled ? 'Invoice reminder emails enabled.' : 'Invoice reminder emails turned off.')
  } catch (cause) { setError(errorMessage(cause)) } finally { setBusy(false) }
 }
 return <section className="br-card br-stack">
  <h2>Invoice reminder emails</h2>
  {error && <Notice error>{error}</Notice>}
  {preference && <label><input type="checkbox" checked={preference.enabled} disabled={busy}
   onChange={event => void save(event.target.checked)} /> Receive overdue invoice reminders at {preference.email}</label>}
  {status && <Notice>{status}</Notice>}
 </section>
}
