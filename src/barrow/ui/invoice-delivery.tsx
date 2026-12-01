import { useState, type FormEvent } from 'react'
import type { InvoiceDelivery } from '../invoice-delivery'
import { errorMessage, request } from './api'
import { when } from './types'

const labels: Record<InvoiceDelivery['receipts'][number]['status'], string> = {
 accepted: 'Accepted by mail provider',
 rejected: 'Rejected by mail provider',
 rate_limited: 'Rate limited by mail provider',
 uncertain: 'Mail provider outcome uncertain',
 unconfirmed: 'Send started, outcome unconfirmed',
 development: 'Development mail suppressed',
 'not-configured': 'Mail sending unavailable',
}

export function InvoiceDeliveryPanel({orderId,busy}:{orderId:string;busy:boolean}) {
 const [delivery,setDelivery] = useState<InvoiceDelivery>()
 const [recipientId,setRecipientId] = useState('')
 const [pending,setPending] = useState(false)
 const [error,setError] = useState('')
 const path = `/api/barrow/invoices/${encodeURIComponent(orderId)}/delivery`

 async function load() {
  setError('')
  try { setDelivery(await request<InvoiceDelivery>(path)) }
  catch (error) { setError(errorMessage(error)) }
 }

 async function send(event:FormEvent<HTMLFormElement>) {
  event.preventDefault()
  setPending(true)
  setError('')
  try {
   const {result} = await request<{result:InvoiceDelivery['receipts'][number]}>('/api/barrow/commands',{type:'invoice.send',payload:{orderId,recipientId}})
   setDelivery(current => current && {...current,receipts:[result,...current.receipts.filter(receipt => receipt.id !== result.id)]})
   setRecipientId('')
  } catch (error) {
   setError(errorMessage(error))
  } finally {
   setPending(false)
  }
 }

 const available = delivery?.contacts.filter(contact => !delivery.receipts.some(receipt => receipt.id === contact.deliveryId ||
  delivery.mailMode === 'development' && receipt.id === contact.deliveryId+':development')) ?? []
 return <details className="br-details" onToggle={event => { if (event.currentTarget.open) void load() }}>
  <summary>Invoice delivery</summary>
  <div className="br-stack" aria-busy={pending}>
   {error && <p role="alert">{error}</p>}
   {!delivery && !error && <p>Loading invoice delivery…</p>}
   {delivery && <div role="status">
    {delivery.receipts.length ? <ul>{delivery.receipts.map(receipt => {
     const contact = delivery.contacts.find(contact => contact.deliveryId === receipt.id || contact.deliveryId+':development' === receipt.id)
     return <li key={receipt.id}>{contact?.name ?? 'Previous finance contact'} · {labels[receipt.status]} · {when(receipt.at)}</li>
    })}</ul> : <p>No invoice email attempts recorded.</p>}
   </div>}
   {delivery?.canSend && available.length > 0 && (delivery.mailMode === 'unavailable' ?
    <p role="status">Invoice email is unavailable. An outbound mail sender must be configured.</p> : <form className="br-stack" onSubmit={send}>
    <label>Buyer finance contact
     <select value={recipientId} onChange={event => setRecipientId(event.target.value)} disabled={pending || busy}>
      <option value="">Choose a finance contact</option>
      {available.map(contact => <option key={contact.id} value={contact.id}>{contact.name} · {contact.email}</option>)}
     </select>
    </label>
    <button type="submit" disabled={pending || busy || !available.some(contact => contact.id === recipientId)}>Send invoice email</button>
   </form>)}
   {delivery?.canSend && available.length === 0 && <p>{delivery.contacts.length ? 'Every eligible finance contact has a recorded send attempt.' : 'No eligible buyer finance contacts for this order.'}</p>}
  </div>
 </details>
}
