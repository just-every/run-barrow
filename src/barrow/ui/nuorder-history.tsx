import { useEffect, useState } from 'react'
import type { NuorderOrderPage } from '../imports/nuorder-history-view'
import { errorMessage, request } from './api'
import { money } from './types'

export function NuorderHistory({accountId}: {accountId:string}) {
 const [page,setPage] = useState(0), [result,setResult] = useState<NuorderOrderPage>(), [error,setError] = useState('')
 useEffect(() => {
  if (!page) return
  let current = true
  setError('')
  setResult(undefined)
  void request<NuorderOrderPage>('/api/barrow/order-import-history?' + new URLSearchParams({page:String(page),...(accountId ? {accountId} : {})}))
   .then(value=>{if(current)setResult(value)})
   .catch(cause=>{if(current)setError(errorMessage(cause))})
  return ()=>{current = false}
 }, [accountId,page])
 return <details className="br-card br-stack" onToggle={event=>{if(event.currentTarget.open&&!page)setPage(1)}}>
  <summary>Imported NuORDER orders</summary>
  {error && <p role="alert">{error}</p>}
  {result && <section className="br-stack" aria-label="Imported NuORDER orders">
   {result.orders.length === 0 && <p>No imported orders in this view.</p>}
   {result.orders.map(order=><article key={order.key} className="br-card br-stack">
    <h3>NuORDER {order.id}</h3>
    <p>{order.accountId} · {order.status} · {order.date}</p>
    {order.po && <p>PO {order.po}</p>}
    {(order.shipStart || order.shipEnd) && <p>Ship window {order.shipStart || 'unspecified'} to {order.shipEnd || 'unspecified'}</p>}
    <p>{money(order.totalCents,order.currency)} including {money(order.shippingCents,order.currency)} shipping</p>
    <ul>{order.lines.map(line=><li key={line.sku}>{line.sku} · {line.quantity} units at {money(line.unitCents,order.currency)}{line.openQuantity === undefined ? '' : ` · ${line.openQuantity} open`}</li>)}</ul>
   </article>)}
   <div className="br-actions">
    <button type="button" className="br-secondary" disabled={page<=1 || result.page!==page} onClick={()=>setPage(value=>value-1)}>Previous imported orders</button>
    <button type="button" className="br-secondary" disabled={!result.hasNext || result.page!==page} onClick={()=>setPage(value=>value+1)}>Next imported orders</button>
   </div>
  </section>}
 </details>
}
