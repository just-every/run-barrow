import { useState } from 'react'
import { request, errorMessage } from './api'
import { Notice } from './primitives'
import { OrderTimeline } from './order-timeline'
import { ShipmentTracking } from './shipment-tracking'
import { money, type Order } from './types'
import type { readReturnClaims } from '../return-claims'

type Report=Awaited<ReturnType<typeof readReturnClaims>>
type Claim=Report['claims'][number]
function ReplacementReview({claim,report,busy,act}:{claim:Claim;report:Report;busy:boolean;act:(type:string,payload:Record<string,unknown>)=>Promise<void>}) {
 const [reason,setReason]=useState('')
 const offer=claim.replacement,orderId=offer?.resolution?.orderId
 const input={id:claim.id,revision:claim.revision}
 const shipTo=report.shipTo
 const destination=shipTo?[shipTo.name,shipTo.line1,shipTo.line2,shipTo.city,shipTo.state,shipTo.zip].filter(Boolean).join(', '):report.deliveryLocation
 const delivery=destination?`Original delivery location: ${destination}.`:'The original order has no recorded delivery location.'
 if(offer)return <section className="br-stack" aria-label="Replacement">
  <h5>No-charge replacement</h5>
  <p>{offer.quantity} {claim.basis.unit??'units'} of {claim.basis.sku}. Total charge {money(offer.totalCents,claim.currency??'AUD')}.</p>
  <p>{delivery}</p>
  <p>{offer.reason}</p>
  {offer.resolution?<><p>Resolution recorded. The buyer accepted replacement order {orderId} on {offer.resolution.at.slice(0,10)}.</p>
   <OrderTimeline order={{id:offer.resolution.orderId}} />
   <ShipmentTracking order={{id:offer.resolution.orderId}} />
  </>:<><p>Awaiting buyer acceptance.</p>
   {report.canAcceptReplacement&&!claim.restored&&<button disabled={busy} onClick={()=>void act('return.accept-replacement',{...input,offerRevision:offer.revision,acknowledged:true})}>Accept no-charge replacement</button>}
  </>}
 </section>
 if(!report.canReview||claim.restored||!claim.decision?.quantity)return null
 return <details><summary>Offer no-charge replacement</summary><div className="br-stack">
  <p>Offer {claim.decision.quantity} {claim.basis.unit??'units'} of {claim.basis.sku}. {delivery}</p>
  <label>Replacement reason<textarea value={reason} maxLength={2000} onChange={event=>setReason(event.target.value)} /></label>
  <button disabled={busy||!reason.trim()} onClick={()=>void act('return.offer-replacement',{...input,reason})}>Send replacement offer</button>
 </div></details>
}
type ReviewProps={claim:Claim;report:Report;busy:boolean;act:(type:string,payload:Record<string,unknown>)=>Promise<void>}

function ReceiptReview({claim,report,busy,act,row}:ReviewProps&{row:Claim['receipts'][number]}) {
 const [accepted,setAccepted]=useState(String(row.quantity)),[finding,setFinding]=useState(''),[creditReason,setCreditReason]=useState('')
 const args={id:claim.id,revision:claim.revision,returnId:row.returnId}
 return <div className="br-stack">
  <p>Pier receipt {row.returnId} · {row.quantity} selling units · {row.baseQuantity} physical units</p>
  {row.inspection?<p>Inspected {row.quantity} · accepted for credit {row.inspection.acceptedQuantity} · {row.inspection.reason}</p>:<p>Awaiting inspection.</p>}
  {row.credit&&<p>Invoice credit issued · {money(row.credit.amountCents,claim.currency??'AUD')} for {row.credit.quantity} selling units · {row.credit.id}</p>}
  {row.creditedSeparately&&<p>This receipt already has a separate invoice credit.</p>}
  {report.canReview&&!claim.restored&&claim.evidence.available&&!row.inspection&&<details><summary>Inspect matched receipt</summary><div className="br-stack">
   <label>Units accepted for credit<input type="number" min="0" max={row.quantity} value={accepted} onChange={e=>setAccepted(e.target.value)}/></label>
   <label>Inspection finding<textarea value={finding} maxLength={2000} onChange={e=>setFinding(e.target.value)}/></label>
   <button disabled={busy||accepted===''||!finding.trim()} onClick={()=>void act('return.inspect',{...args,acceptedQuantity:Number(accepted),reason:finding})}>Record inspection</button>
  </div></details>}
  {row.proposedCents!=null&&<p>Inspected credit ready for finance · {money(row.proposedCents,claim.currency??'AUD')}</p>}
  {row.canIssue&&<details><summary>Issue invoice credit</summary><div className="br-stack">
   <label>Credit reason<textarea value={creditReason} maxLength={1000} onChange={e=>setCreditReason(e.target.value)}/></label>
   <button disabled={busy||!creditReason.trim()} onClick={()=>void act('credit.issue',{orderId:claim.orderId,claimId:claim.id,claimRevision:claim.revision,returnId:row.returnId,amountCents:row.proposedCents,reason:creditReason})}>Confirm invoice credit</button>
  </div></details>}
 </div>
}

function ClaimReview({claim,report,busy,act}:ReviewProps) {
 const [approved,setApproved]=useState(String(claim.quantity)),[instructions,setInstructions]=useState(''),[reason,setReason]=useState(''),[receipt,setReceipt]=useState(''),[quantity,setQuantity]=useState('1')
 return <article className="br-card br-stack" aria-label={`Return case ${claim.id}`}>
  <h4>Return case · {claim.basis.sku}</h4><p>Case {claim.id}</p>
  <p>Original line {claim.line} · requested {claim.quantity} {claim.basis.unit??'units'} · {claim.reason} · condition: {claim.condition}</p>
  {!!claim.original&&<p>Replacement basis retained with its original order and line linkage.</p>}
  <p>{claim.evidence.reason}</p>
  {claim.decision?<><p>Approved {claim.decision.quantity} of {claim.quantity} · disputed {claim.disputedQuantity}</p><p>Instructions: {claim.decision.instructions}</p><p>Decision: {claim.decision.reason} · {report.people[claim.decision.by]??'Supplier reviewer'} · {claim.decision.at}</p></>:<p>Awaiting supplier authorization. The request changes no stock or money.</p>}
  {claim.disputeOpen&&<p>Disputed remainder stays open for supplier review.</p>}
  {claim.inspectionRejectedQuantity>0&&<p>Units declined for credit at inspection: {claim.inspectionRejectedQuantity}.{claim.inspectionReviewOpen&&' These units remain open for supplier review.'}</p>}
  {claim.receipts.map(row=><ReceiptReview key={row.returnId} row={row} claim={claim} report={report} busy={busy} act={act}/>)}
  {claim.creditProposal&&<p>Original-priced credit proposal: {money(claim.creditProposal.amountCents,claim.creditProposal.currency??'AUD')}. {claim.creditProposal.note}</p>}
  <ReplacementReview claim={claim} report={report} busy={busy} act={act} />
  {claim.restored&&<p>Restored history only. No return authority is restored.</p>}
  {report.canReview&&!claim.restored&&!claim.decision&&<details><summary>Review return quantities</summary><div className="br-stack">
   <label>Approved units<input type="number" min="0" max={claim.quantity} value={approved} onChange={e=>setApproved(e.target.value)}/></label>
   <label>Return instructions<textarea value={instructions} maxLength={2000} onChange={e=>setInstructions(e.target.value)}/></label>
   <label>Decision reason<textarea value={reason} maxLength={2000} onChange={e=>setReason(e.target.value)}/></label>
   <button disabled={busy||!instructions.trim()||!reason.trim()} onClick={()=>void act('return.decide',{id:claim.id,revision:claim.revision,orderRevision:claim.orderRevision,quantity:Number(approved),instructions,reason})}>Record return authorization</button>
  </div></details>}
  {report.canReview&&!claim.restored&&!!claim.decision?.quantity&&claim.receipts.reduce((total,row)=>total+row.quantity,0)<claim.decision.quantity&&<details><summary>Match physical return receipt</summary><div className="br-stack">
   <p>Record the receipt in Pier first. Matching it here makes no stock change and grants no credit.</p>
   <label>Pier return receipt ID<input value={receipt} onChange={e=>setReceipt(e.target.value)}/></label>
   <label>Received selling units<input type="number" min="1" max={claim.decision.quantity} value={quantity} onChange={e=>setQuantity(e.target.value)}/></label>
   <button disabled={busy||!receipt.trim()} onClick={()=>void act('return.reconcile',{id:claim.id,revision:claim.revision,receipts:[{returnId:receipt,quantity:Number(quantity)}]})}>Match recorded receipt</button>
  </div></details>}
  {claim.tasks.map((task:any)=><p key={task.id}>{task.title}: {task.status} · owner {report.people[task.ownerId]??'Former supplier'} · next contact {task.nextContactDate}{task.resolution?` · ${task.resolution}`:''}</p>)}
 </article>
}
export function ReturnClaims({order}:{order:Order}) {
 const [report,setReport]=useState<Report|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 const [line,setLine]=useState('1'),[quantity,setQuantity]=useState('1'),[reason,setReason]=useState(''),[condition,setCondition]=useState('')
 const load=async()=>setReport(await request<Report>(`/api/barrow/orders/${order.id}/return-claims`))
 async function act(type:string,payload:Record<string,unknown>) {
  setBusy(true);setError('')
  try{await request('/api/barrow/commands',{type,payload});await load();if(type==='return.request'){setReason('');setCondition('')}}catch(cause){setError(errorMessage(cause))}finally{setBusy(false)}
 }
 return <details id={`order-returns-${order.id}`} className="br-details" onToggle={e=>{if(e.target===e.currentTarget&&e.currentTarget.open)void load().catch(cause=>setError(errorMessage(cause)))}}>
  <summary>Returns and claims</summary><section className="br-stack" aria-label={`Returns for ${order.id}`}>
   <h3>Return requests</h3>{error&&<Notice error>{error}</Notice>}
   {report&&<>
    {report.canRequest&&<details><summary>Request a return</summary><div className="br-stack">
     <label>Original order line<select value={line} onChange={e=>setLine(e.target.value)}>{order.lines.map((row,index)=><option key={index} value={index+1}>{index+1} · {row.sku} · {row.quantity} {row.unit??'units'}</option>)}</select></label>
     <label>Requested units<input type="number" min="1" max={order.lines[Number(line)-1].quantity} value={quantity} onChange={e=>setQuantity(e.target.value)}/></label>
     <label>Return reason<textarea value={reason} maxLength={2000} onChange={e=>setReason(e.target.value)}/></label>
     <label>Goods condition<textarea value={condition} maxLength={2000} onChange={e=>setCondition(e.target.value)}/></label>
     <button disabled={busy||!reason.trim()||!condition.trim()} onClick={()=>void act('return.request',{orderId:order.id,line:Number(line),quantity:Number(quantity),reason,condition})}>Submit return request</button>
    </div></details>}
    <button className="br-secondary" disabled={busy} onClick={()=>void load().catch(cause=>setError(errorMessage(cause)))}>Reload return evidence</button>
    {!report.claims.length&&<p>No return requests for this order.</p>}
    {report.claims.map(claim=><ClaimReview key={`${claim.id}:${claim.revision}`} claim={claim} report={report} busy={busy} act={act}/>)}
   </>}
  </section>
 </details>
}
