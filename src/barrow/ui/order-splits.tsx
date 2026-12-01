import { useEffect, useId, useState } from 'react'
import type { splitRows } from '../order-splits'
import { request, errorMessage } from './api'
import { day, money, terms, type Order, type RunCommand } from './types'

type Choice = { laterDate: string; early: Record<string, string> }
type BasketLine = { sku: string; unit?: string; quantity: number }
const lineKey = (line: BasketLine) => JSON.stringify([line.sku, line.unit ?? ''])

function draftChoice(draft?: Order): Choice {
 const first = draft?.split?.windows[0]
 const early: [string,string][] = []
 for (const line of first?.lines ?? []) {
  early.push([lineKey(line), String(line.quantity)])
  if (line.unit === line.baseUnit) early.push([lineKey({sku:line.sku, quantity:line.quantity}), String(line.quantity)])
 }
 return { laterDate:draft?.split?.windows[1]?.shipDate ?? '', early:Object.fromEntries(early) }
}

export function useSplitChoice(draft?: Order, accountId?: string) {
 const [split, setSplit] = useState(Boolean(draft?.split))
 const [choice, setChoice] = useState(() => draftChoice(draft))
 useEffect(() => {
  setSplit(Boolean(draft?.split))
  setChoice(draftChoice(draft))
 }, [draft?.id, accountId])
 return {
  fields:{ split, setSplit, choice, setChoice },
  payload: (lines: BasketLine[]) => split ? { split:{ laterDate:choice.laterDate, nowQuantities:lines.map(line=>Number(choice.early[lineKey(line)] ?? 0)) } } : { shipmentPreference:'ship-complete' },
 }
}

export function SplitChoice({ fields, lines, disabled }: { fields: ReturnType<typeof useSplitChoice>['fields']; lines: BasketLine[]; disabled: boolean }) {
 const { split, setSplit, choice, setChoice } = fields
 const id = useId()
 return <fieldset className="br-stack" disabled={disabled}>
  <legend>Shipment preference</legend>
  <label htmlFor={id}>Delivery plan</label>
  <select id={id} value={split?'split':'complete'} onChange={event=>setSplit(event.target.value==='split')}>
   <option value="complete">Ship complete</option><option value="split">Split delivery with a dated backorder</option>
  </select>
  {!split && <p>Request one shipment once every line is available. Barrow checks availability at approval. The stock desk controls dispatch.</p>}
  {split && <>
   <p>Choose which whole selling units ship first. The remainder needs dated incoming supply in Pier. SKU minimums and increments apply to each release. The order minimum applies once.</p>
   <label>Later ship date<input type="date" value={choice.laterDate} onChange={event=>setChoice({...choice,laterDate:event.target.value})}/></label>
   {lines.map((line, index)=><label key={index}>{line.sku}{line.unit?` · ${line.unit}`:''} quantity to ship first<input type="number" min={0} max={line.quantity} step={1} value={choice.early[lineKey(line)] ?? ''} onChange={event=>setChoice({...choice,early:{...choice.early,[lineKey(line)]:event.target.value}})}/></label>)}
   <p>Any freight and handling selected in Orders is billed on the first release. Barrow issues each release’s invoice after Pier confirms its full dispatch.</p>
  </>}
 </fieldset>
}

type Release = ReturnType<typeof splitRows>[number]
export function SplitReleases({ order, canOperate, finance, busy, run, reload, acknowledgement }: {
 order: Order; canOperate: boolean; finance: boolean; busy: boolean; run: RunCommand; reload: Order[]
 acknowledgement?: { accepted:boolean; change:(accepted:boolean)=>void }
}) {
 const [result, setResult] = useState<{revision:string; rows:Release[]}>()
 const [error, setError] = useState('')
 const {id:orderId, revision} = order
 useEffect(()=>{
  let active=true
  setError('')
  void request<{releases:Release[]}>(`/api/barrow/orders/${encodeURIComponent(orderId)}/releases`).then(value=>{if(active)setResult({revision,rows:value.releases})}).catch(error=>{if(active)setError(errorMessage(error))})
  return ()=>{ active=false }
 },[orderId,revision,reload])
 const rows = result?.revision===revision ? result.rows : undefined
 return <section className="br-stack" aria-label="Split delivery releases">
  <h3>Split delivery releases</h3>
  <p>Freight and handling are billed once on the first release. Each release is invoiced after Pier confirms dispatch, on {terms(order.termsDays).toLowerCase()} terms.</p>
  {error && <p role="alert">{error}</p>}
  {!rows&&!error&&<p role="status">Loading delivery releases…</p>}
  {rows?.map(row=><article className="br-card" key={row.id}>
   <h4>{row.windowId==='now'?'First release':'Later release'} · {day(row.shipDate)}</h4>
   <ul>{row.lines.map(line=><li key={line.sourceLine}>{line.sku} · {line.quantity} {line.unit}</li>)}</ul>
   <p>Freight and handling {money(row.freightCents,row.currency)} · Release total {money(row.totalCents,row.currency)}</p>
   <p>Shipped {row.shipped} · Allocated {row.allocated} · Backordered {row.backordered} · Cancelled {row.cancelled} · Outstanding {row.outstanding} base units</p>
   {row.history.map(entry=><p key={entry.revision}>Cancelled {entry.quantity} {order.lines[entry.line]?.unit} of {order.lines[entry.line]?.sku} · {entry.reason}</p>)}
   {row.releaseId&&<p>Fulfillment order {row.releaseId}{row.sourceOrderId?` · Pier order ${row.sourceOrderId}`:''}</p>}
   {finance&&row.invoice&&row.releaseId&&<a href={`/api/barrow/invoices/${encodeURIComponent(row.releaseId)}.csv`} download>Download {row.invoice.number} CSV</a>}
   {canOperate&&order.status==='approved'&&!row.restored&&<div className="br-actions">
    {!row.releaseId&&row.lines.length>0&&<button type="button" disabled={busy} onClick={()=>void run('split.release',{orderId,windowId:row.windowId,revision:order.revision,reason:'Supplier reviewed the agreed release for fulfillment.'})}>Create {row.windowId==='now'?'first':'later'} release order</button>}
    {!row.releaseId&&row.windowId==='later'&&row.lines.map(line=><button className="br-secondary" type="button" key={line.sourceLine} disabled={busy} onClick={()=>{
     const count=window.prompt(`How many ${line.unit??'units'} of ${line.sku} should be cancelled?`)
     if(!count?.trim())return
     const reason=window.prompt('Why cancel these units?')
     if(reason?.trim())void run('split.cancel',{orderId,windowId:row.windowId,revision:order.revision,line:line.sourceLine+1,quantity:Number(count),reason})
    }}>Cancel later quantity of {line.sku}{line.unit?` (${line.unit})`:''}</button>)}
    {row.releaseId&&row.releaseStatus==='submitted'&&<button type="button" disabled={busy} onClick={()=>void run('order.approve',{orderId:row.releaseId})}>Approve &amp; reserve {row.windowId==='now'?'first':'later'} release</button>}
    {row.releaseId&&row.releaseStatus==='reserving'&&!row.sourceOrderId&&<button type="button" disabled={busy} onClick={()=>void run('order.approve',{orderId:row.releaseId})}>Retry {row.windowId==='now'?'first':'later'} release reservation</button>}
    {row.sourceOrderId&&row.releaseStatus!=='cancelled'&&<button className="br-secondary" type="button" disabled={busy} onClick={()=>void run('order.refresh',{orderId:row.releaseId})}>Refresh {row.windowId==='now'?'first':'later'} release status</button>}
   </div>}
  </article>)}
  {Boolean(rows?.length)&&acknowledgement&&<label><input type="checkbox" checked={acknowledgement.accepted} disabled={busy} onChange={event=>acknowledgement.change(event.target.checked)} />I accept the quantities, dates, freight and billing for these releases.</label>}
 </section>
}
