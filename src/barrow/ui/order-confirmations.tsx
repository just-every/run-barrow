import { useEffect, useState } from 'react'
import type { Confirmation } from '../confirmations'
import { request, errorMessage } from './api'
import { confirmationChange } from './confirmation-details'
import { ConfirmationLayoutTools } from './confirmation-layouts'
import { money, when, type Order } from './types'

type Emails = Record<string, { status: string; at: string }>
type Records = { confirmations: Confirmation[]; emails: Emails }

export function OrderConfirmations({ order, supplier, numberShown, onChanged }: {
 order: Order; supplier: boolean; numberShown?: number; onChanged?: (id: string, revision: string) => void
}) {
 const [layout, setLayout] = useState('')
 const [open, setOpen] = useState(false)
 const [records, setRecords] = useState<Records>()
 const [error, setError] = useState('')
 const path = `/api/barrow/orders/${encodeURIComponent(order.id)}/confirmations`
 useEffect(() => {
  if (!open) return
  let current = true
  setRecords(undefined)
  setError('')
  void request<Records>(path).then(value => {
   if (current) setRecords(value)
  }).catch(cause => { if (current) setError(errorMessage(cause)) })
  return () => { current = false }
 }, [open, path, order.revision])

 // The endpoint orders snapshots by number. Times can be equal, including on restore.
 const latest = records?.confirmations.at(-1)
 const stale = latest && (numberShown !== undefined ? latest.number !== numberShown :
  order.status === 'submitted' && latest.snapshot.orderRevision !== order.revision)
 useEffect(() => {
  if (stale) onChanged?.(order.id, order.revision)
 }, [stale, order.id, order.revision, onChanged])
 return <details className="br-details" onToggle={event => setOpen(event.currentTarget.open)}>
  <summary>Order confirmations</summary>
  {error && <p role="alert">{error} Close and reopen to retry.</p>}
  {!records && !error && <p>Loading confirmations…</p>}
  {records && !latest && <p>No confirmation was recorded for this historical order.</p>}
  {stale && <p role="alert">The latest confirmation and this order view have different revisions. Refresh Orders before taking action.</p>}
  {records && latest && <>
   <p>{latest.stage === 'accepted' ? 'The supplier accepted these quantities.' : order.status === 'submitted' ? 'The latest quantities are awaiting supplier review.' : 'This order has no recorded acceptance confirmation.'} Stock and email status are separate.</p>
   {records.emails[latest.number]?.status === 'rejected' && <p>Rejected refers to email only. This can also happen when sending is turned off.</p>}
   {supplier && <ConfirmationLayoutTools selected={layout} onSelect={setLayout} />}
   {[...records.confirmations].reverse().map(({ number, stage, at, snapshot }) => {
    const currency = snapshot.currency ?? 'AUD', email = records.emails[number]
    return <section key={number} className="br-stack" aria-label={`Confirmation C${number}`}>
     <p><strong>{number === latest.number ? 'Latest' : 'Earlier'} · {order.id}-C{number}</strong><br />
      {stage} · {when(at)}{snapshot.season && ` · ${snapshot.season}`}<br />
      Order revision {snapshot.orderRevision}<br />
      Total {money(snapshot.totalCents, currency)}</p>
     {snapshot.changes && <p>{confirmationChange(snapshot)}</p>}
     <details open={number === latest.number}>
      <summary>All {snapshot.lines.length} lines in C{number}</summary>
      <ol>{snapshot.lines.map((line, index) => <li key={index}>
       <strong>{line.sku}</strong> · {line.quantity} {line.unit ?? 'units'}
       {line.baseQuantity && line.baseUnit !== line.unit && ` = ${line.baseQuantity} ${line.baseUnit ?? 'base units'}`}
       {snapshot.priceDisplay?.confirmation !== 'retail' && ` · ${money(line.lineCents ?? line.quantity * line.unitCents, currency)}`}
      </li>)}</ol>
     </details>
     <p className="br-quiet-text">Email to the account contact: {email ? `${email.status} · ${when(email.at)}` : 'not recorded'}</p>
     <p><a href={`${path}/${number}.pdf`} download>Download confirmation {number} PDF</a>{' · '}
      <a href={`${path}/${number}.csv${layout ? `?layout=${encodeURIComponent(layout)}` : ''}`} download>Download confirmation {number} CSV</a></p>
    </section>
   })}
   <p>Each revision records the seller identity, lines with their style, color, size, image and ship window, addresses, delivery and payment terms. Configured wholesale and MSRP columns follow the recorded document preferences. Recorded variant images appear in the PDF. Accepted sales terms appear where the account had assigned terms. Tax is not calculated.</p>
  </>}
 </details>
}
