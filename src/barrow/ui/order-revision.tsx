import { useEffect, useState } from 'react'
import { supplierDate } from '../model'
import { revisedLines, revisionQuantities } from '../revision-lines'
import { measuredUnit, quantityMicro, sellingUnits } from '../units'
import { errorMessage, request } from './api'
import { lineChangeText } from './confirmation-details'
import { OrderTerms, type TermsChoice } from './sales-terms'
import { money, type Catalogue, type Order, type RunCommand } from './types'

function review(order: Order, values: Record<number, string>, catalogue: Catalogue) {
 if (catalogue.account.revision !== order.accountRevision) throw Error('The price list or terms changed. Prepare a new draft for review.')
 const changes = order.lines.flatMap((line, index) => {
  const value = values[index]
  if (value === undefined) return []
  // Validate the input text before converting it or comparing numeric equivalents.
  try { quantityMicro(value) }
  catch (cause) { throw Error(`Line ${index + 1} · ${line.sku}. ${errorMessage(cause)}`) }
  const quantity = Number(value)
  return quantity === line.quantity ? [] : [{ line: index, quantity }]
 })
 if (!changes.length) return null
 const result = revisedLines(order, revisionQuantities(order.lines, changes), catalogue.items,
  supplierDate(new Date(catalogue.observedAt)), catalogue.offline?.promotions ?? [], catalogue.account.value.minimumCents)
 return { changes, result }
}

// ORD-011 slice. Read current units only when the buyer opens this order for correction.
export function OrderRevision({ order, busy, run }: { order: Order; busy: boolean; run: RunCommand }) {
 const [open, setOpen] = useState(false)
 const [quantities, setQuantities] = useState<Record<number, string>>({})
 const [terms, setTerms] = useState<TermsChoice>()
 const [catalogue, setCatalogue] = useState<Catalogue>()
 const [error, setError] = useState('')
 const profileId = order.buyingProfile?.id
 useEffect(() => {
  if (!open) return
  let current = true
  setCatalogue(undefined)
  setError('')
  const query = new URLSearchParams({ accountId: order.accountId, ...(profileId ? { profileId } : {}), offline: '1' })
  void request<Catalogue>(`/api/barrow/catalogue?${query}`).then(value => {
   if (current) setCatalogue(value)
  }).catch(cause => { if (current) setError(errorMessage(cause)) })
  return () => { current = false }
 }, [open, order.accountId, profileId, order.revision])

 let preview: ReturnType<typeof review> = null, problem = ''
 if (catalogue) try { preview = review(order, quantities, catalogue) }
 catch (cause) { problem = errorMessage(cause) }
 const currency = order.currency ?? 'AUD'
 async function save() {
  if (!preview || !terms || busy) return
  const done = await run('order.revise', { orderId: order.id, revision: order.revision, changes: preview.changes, termsAcceptance: terms.payload })
  if (done) setQuantities({})
 }
 return <details className="br-details" onToggle={event => {
  if (event.target !== event.currentTarget) return
  setOpen(event.currentTarget.open)
  if (!event.currentTarget.open) { setTerms(undefined); setCatalogue(undefined) }
 }}>
  <summary>Revise quantities before acceptance</summary>
  {open && <div className="br-stack">
   <p>Change only the wrong quantities. Saving keeps this order number and records a new confirmation for supplier review. Earlier confirmations remain available.</p>
   {error && <p role="alert">{error} Close and reopen to retry.</p>}
   {!error && !catalogue && <p role="status">Checking current selling units…</p>}
   {catalogue && order.lines.map((line, index) => {
    const item = catalogue.items.find(item => item.sku === line.sku)
    const unit = item && sellingUnits(item).find(unit => unit.code === (line.unit ?? item.unit))
    const measured = unit && measuredUnit(unit)
    return <label key={index}>Line {index + 1} · {line.sku}{line.size ? ` · ${line.style} ${line.color} ${line.size}` : ''} ({line.unit ?? 'units'})
     <input type="number" min={measured ? '0.000001' : 1} step={measured ? '0.000001' : 1} max={1000000}
      inputMode={measured ? 'decimal' : 'numeric'} value={quantities[index] ?? String(line.quantity)} disabled={busy || !!line.quote}
      onChange={event => { const value = event.target.value; setQuantities(current => ({ ...current, [index]: value })) }} />
     <small>{line.quote ? 'Fixed by the accepted quote.' : measured ? 'Up to six decimal places. The conversion must be exact.' : 'Whole units only.'}</small>
    </label>
   })}
   {problem && <p role="alert">{problem}</p>}
   {preview && <div role="status">
    {preview.result.changes.map(change => <p key={change.line}>{lineChangeText(change, currency)}</p>)}
    <strong>Order total {money(order.totalCents, currency)} → {money(preview.result.totalCents, currency)}</strong>
    <p>Barrow checks the current catalog again when you save.</p>
   </div>}
   <OrderTerms accountId={order.accountId} profileId={profileId} supplier={false} onChange={setTerms} />
   <div className="br-actions"><button type="button" disabled={busy || !preview || !terms || (terms.required && !terms.payload)} onClick={() => void save()}>Save revised quantities</button></div>
  </div>}
 </details>
}
