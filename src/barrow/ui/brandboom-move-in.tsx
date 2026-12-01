import { useRef, useState } from 'react'
import type { BrandboomPreview } from '../imports/brandboom'
import { errorMessage, request } from './api'
import { Notice } from './primitives'

type Workbook = { name: string; base64: string }
type Mapping = { pierCustomerId?: string; email?: string }
type Applied = { id: string; replayed: boolean }
const endpoint = '/api/barrow/imports/brandboom-customers'

function readWorkbook(file: File): Promise<Workbook> {
 if (!/\.xls$/i.test(file.name) || file.size > 1024 * 1024) throw new Error('Choose a Brandboom customer XLS export of at most 1 MiB.')
 return new Promise((resolve, reject) => {
  const reader = new FileReader()
  reader.onerror = () => reject(new Error('This customer workbook could not be read.'))
  reader.onload = () => resolve({ name: file.name, base64: String(reader.result).split(',')[1] })
  reader.readAsDataURL(file)
 })
}

export function BrandboomMoveIn({ reload }: { reload: () => Promise<void> }) {
 const [workbook, setWorkbook] = useState<Workbook | null>(null)
 const [tenant, setTenant] = useState('')
 const [mappings, setMappings] = useState<Record<string, Mapping>>({})
 const [draft, setDraft] = useState<BrandboomPreview | null>(null)
 const [review, setReview] = useState<BrandboomPreview | null>(null)
 const [reason, setReason] = useState('')
 const [applied, setApplied] = useState<Applied | null>(null)
 const [busy, setBusy] = useState(false)
 const [error, setError] = useState('')
 const lock = useRef(false)

 async function perform(action: () => Promise<void>) {
  if (lock.current) return
  lock.current = true
  setBusy(true)
  setError('')
  try { await action() } catch (cause) { setError(errorMessage(cause)) }
  finally { lock.current = false; setBusy(false) }
 }

 function changeMapping(code: string, mapping: Mapping) {
  setMappings(previous => ({ ...previous, [code]: { ...(Object.hasOwn(previous, code) ? previous[code] : {}), ...mapping } }))
  setReview(null)
  setApplied(null)
 }

 const input = { tenant: tenant.trim(), workbook, mappings }
 async function preview() {
  setReview(null)
  setApplied(null)
  const report = await request<BrandboomPreview>(endpoint + '/preview', input)
  setDraft(report)
  setReview(report)
 }

 async function apply() {
  if (!review || review.errors.length || !reason.trim()) return
  const result = await request<Applied>(endpoint + '/apply', { ...input, reason: reason.trim(), fingerprint: review.fingerprint })
  setApplied(result)
  await reload()
 }

 return <section className="br-card br-stack" aria-label="Brandboom customers" aria-busy={busy}>
  <h2>Brandboom customers</h2>
  <p>Upload the workbook from Brandboom’s <strong>Customers → Download Customers</strong>. Review the customer and location mappings before applying.</p>
  <label>Brandboom source account<input value={tenant} maxLength={100} disabled={busy} onChange={event => {
   setTenant(event.target.value); setDraft(null); setReview(null); setMappings({}); setApplied(null)
  }} /><small>Use the same source account name or ID for every export from this Brandboom account.</small></label>
  <label>Brandboom customer XLS<input type="file" accept=".xls,application/vnd.ms-excel" disabled={busy} onChange={event => {
   const file = event.target.files?.[0]
   event.target.value = ''
   if (!file) return
   setWorkbook(null); setMappings({}); setDraft(null); setReview(null); setApplied(null)
   void perform(async () => setWorkbook(await readWorkbook(file)))
  }} /></label>
  {workbook && <p>{workbook.name}</p>}
  {draft?.accounts.map(account => <fieldset key={account.code} className="br-stack" disabled={busy}>
   <legend>{account.name || account.code} · {account.code} {account.alreadyImported && '(already imported)'}</legend>
   <label>Pier customer ID<input value={Object.hasOwn(mappings, account.code) ? mappings[account.code].pierCustomerId ?? '' : ''}
    maxLength={100} onChange={event => changeMapping(account.code, { pierCustomerId: event.target.value })} /></label>
   {account.emails.length === 1 ? <p>Account email {account.emails[0]}</p>
    : account.emails.length > 1 ? <label>Account email<select value={Object.hasOwn(mappings, account.code) ? mappings[account.code].email ?? '' : ''}
     onChange={event => changeMapping(account.code, { email: event.target.value })}>
     <option value="">Choose an exported email</option>
     {account.emails.map(email => <option key={email}>{email}</option>)}
    </select></label>
    : <label>Reviewed account email<input type="email" maxLength={254}
     value={Object.hasOwn(mappings, account.code) ? mappings[account.code].email ?? '' : ''}
     onChange={event => changeMapping(account.code, { email: event.target.value })} /></label>}
   {review && account.retainedEmails.length > 0 && <p>The original workbook keeps the other emails ({account.retainedEmails.join(', ')}).</p>}
   {account.addresses.length > 0 && <details className="br-details">
    <summary>Review billing and shipping locations</summary>
    <ul>{account.addresses.map(({ row, subCode, kind, value }) => <li key={`${row}-${kind}`}>
     <strong>{kind === 'bill-to' ? 'Bill-to' : 'Ship-to'}</strong>
     {' · '}{value.name}{subCode && ` (${subCode})`}{' · '}
     {[value.line1, value.line2, value.city, [value.state, value.zip].join(' ')].filter(Boolean).join(', ')}
    </li>)}</ul>
   </details>}
  </fieldset>)}
  <div className="br-actions"><button type="button" disabled={busy || !workbook || !tenant.trim()} onClick={() => void perform(preview)}>Preview Brandboom import</button></div>
  {error && <Notice error>{error}</Notice>}
  {review && <div className="br-stack" role="region" aria-label="Brandboom import preview">
   <p>{review.counts.sourceRows} source rows ({review.counts.repeatedRows} repeated), {review.counts.customers} customers and {review.counts.sourceLocations} bill-to or ship-to entries. {review.counts.newAccounts} accounts and {review.counts.newLocations} locations planned for creation.</p>
   <p>{review.counts.locations} unique US locations, {review.counts.repeatedLocations} repeated location entries and {review.counts.addressesRetainedOnly} location entries kept in the original workbook only.</p>
   {review.errors.length > 0 && <Notice error><ul>{review.errors.map((message, index) => <li key={index}>{message}</li>)}</ul></Notice>}
   {review.warnings.length > 0 && <ul>{review.warnings.map((message, index) => <li key={index}>{message}</li>)}</ul>}
   {review.retainedColumns.length > 0 && <p>The original workbook keeps these additional columns ({review.retainedColumns.join(', ')}).</p>}
   <p>Separate setup or exports are needed for {review.missing.join(', ')}.</p>
   {review.errors.length === 0 && <>
    <p>New accounts start on hold. Review prices and terms in Accounts before inviting buyers through Company users.</p>
    <label>Brandboom approval reason<textarea rows={2} maxLength={1000} value={reason} disabled={busy}
     onChange={event => setReason(event.target.value)} /></label>
    <div className="br-actions"><button type="button" disabled={busy || !reason.trim()}
     onClick={() => void perform(apply)}>Apply reviewed Brandboom import</button></div>
   </>}
  </div>}
  {applied && <Notice>{applied.replayed ? 'This workbook and mapping were already applied.' : 'Brandboom import completed.'} Import reference {applied.id}.</Notice>}
 </section>
}
