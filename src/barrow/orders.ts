import { catalogSeasonGuard } from './catalog-seasons'
import { nativeOrderNoticeStatements } from './order-notices'
import { preparePrebook, prebookAdmission, prebookWindowCommand, prebookCommission, prebookWarehouseAdmission } from './prebooks'
import { digest } from './access'
import { canonicalJson } from '../modules/import-kit/src/d1/index'
import { sellThroughReview, sellThroughDate, sellThroughBuyer, sellThroughOutcomes, type SellThroughAcceptance } from './sell-through'
import { applyPromotions, promotionSettings } from './promotions'
import { admitCredit, creditPolicy, creditPolicyGuard, creditSignature, assertCreditSignature, selfServiceEnabled } from './credit-policy'
import { resolveBuyingProfile, orderBuyingProfile, buyingOrderGuards } from './buying-profiles'
import { deltaEntryGuard, deltaMutationGuard } from './imports/delta-entry'
import { linkedReplacementGuard } from './proposal-approval'
import { readStaffGrant,staffAccountAllowed } from './staff-policy'
import { companySubmission } from './company-purchase'
import { companyOrderRead } from './company-access'
import { routeDecision,decidedEntry } from './company-approval'
import { activeBuyerExists, companyRightsGuard, requireCompanyRight, requireCompanyApproval } from './company-policy'
import { commissionSnapshot } from './commission-rules'
import { confirmationStatements, type LineChange } from './confirmations'
import { emailLatestConfirmation } from './confirmation-mail'
import { revisedOrder } from './order-revisions'
import { withVariantAttributes } from './variant-attributes'
import type { Bindings } from '../auth.server'
import { account } from './accounts'
import { audit,changed,commit } from './access'
import { catalogue,reserveOrder,pierState,pierOrigin,fullyReserved,pierOrder,releaseOrder,released,decimal } from './pier'
import { fail,integer,text,Problem,requirePerson,requireSupplier,actorLabel,supplier,supplierDate,type Actor,type Order,type Account,type CancellationRequest } from './model'
import { activeAccountGuard, requireActiveAccount } from './account-profile'
import { now } from './clock'
import { reviewReorder } from './reorders'
import { conversionSnapshot } from './currency'
import { priceLine } from './pricing'
import { sellingUnits } from './units'
import { prepareLines } from './unit-lines'
import { purchaseDetails, buyerSku, purchaseRelease, lineWindow, promiseDate } from './purchase'
import { readDocument, documentStatement, carryDocument } from './documents'
import { locationSnapshot, locationGuard } from './locations'
import { acceptDelivery, deliveryTotal, freightQuote, selectDelivery, shippingGuard } from './shipping'
import { freshnessLimit, staleStock } from './freshness'
import { termsAtSubmission, termsAtCompanyRelease } from './sales-terms'
import { approvalNoticeStatements } from './approval-notices'
import { offlinePrices, type OfflineDraft } from './offline-draft'
export async function readOrder(db:D1Database,actor:Actor,id:string):Promise<Order> {
 const row=await db.prepare('SELECT value_json,revision FROM bw_orders WHERE id=?').bind(id).first<any>()
 if(!row) fail('NOT_FOUND','Order not found.',404)
 const order={...JSON.parse(row.value_json),revision:row.revision}
 await account(db,actor,order.accountId)
 await companyOrderRead(db,actor,order)
 return order
}

type OrderReceipt = { id: string; requestHash: string }

// Reuse the existing audit event's primary key. It commits with the order and
// any confirmation, so a rejected write never consumes the buyer's request ID.
async function buyerRequest(env: Bindings, actor: Actor, action: 'order.prepared' | 'order.revised', payload: any, write: (receipt?: OrderReceipt) => Promise<Order>) {
 if (payload.requestId === undefined || actor.agent || actor.door || supplier(actor)) return write()
 if (typeof payload.requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(payload.requestId)) fail('INPUT', 'Use a plain order request ID.', 400)
 const id = await digest(JSON.stringify([action, actor.id, payload.requestId]))
 const requestHash = await digest(canonicalJson(payload))
 async function replay() {
  const event = await env.DB.prepare(`SELECT subject_id, json_extract(context_json,'$.revision') revision,
   json_extract(context_json,'$.requestHash') request_hash FROM bw_audit WHERE id=? AND actor_id=? AND action=?`)
   .bind(id, actor.id, action).first<{ subject_id: string; revision: string; request_hash: string }>()
  if (!event) return null
  if (event.request_hash !== requestHash) fail('CHANGED', 'That request already saved different details. Review the order before making another change.')
  const current = await readOrder(env.DB, actor, event.subject_id)
  await requireCompanyRight(env.DB, actor, current.accountId, 'purchaser', current.shipTo?.id)
  if (current.revision !== event.revision) fail('CHANGED', `This request was saved, but ${current.id} has changed since. Review the latest order.`)
  return current
 }
 const saved = await replay()
 if (saved) return saved
 try {
  return await write({ id, requestHash })
 } catch (error) {
  // A second copy can arrive while the first is still validating.
  const concurrent = await replay()
  if (concurrent) return concurrent
  throw error
 }
}
// AUTO-002: what a transition does to approval notices and the supplier's approval task, in the same batch.
const noticeClosing:Record<string,string>={'order.company-step-approved':'The step was decided; the request moved to its next step.','order.company-approved':'Company approval released the request to the supplier.','order.company-withdrawn':'The request was withdrawn to a draft; every approval so far is void.','order.company-approval-voided':'A material change voided the approvals; the request is a draft again.'}
async function approvalEffects(env:Bindings,order:Order,action:string) {
 const notices=action.startsWith('order.company-')||order.status==='awaiting-company-approval'?await approvalNoticeStatements(env.DB,order,await now(),noticeClosing[action]??`The request is now ${order.status}.`):[]
 const task=action==='order.approved'?[env.DB.prepare("UPDATE bw_followups SET value_json=json_set(value_json,'$.status','closed','$.resolution',?),revision=? WHERE id=? AND json_extract(value_json,'$.status')='open'").bind('Supplier approved the order; its approval task is resolved.',crypto.randomUUID(),`approval:${order.id}`)]:[]
 return [...notices,...task]
}
async function save(env:Bindings,actor:Actor,order:Order,action:string,guards:D1PreparedStatement[]=[],reason?:string,changes?:LineChange[],receipt?:OrderReceipt) {
 const previousOrder=await readOrder(env.DB,actor,order.id)
 const previous=order.revision,next=crypto.randomUUID(); order={...order,revision:next}
 const accepted = action==='order.approved'||action==='order.reserved'&&Boolean(order.checkout)
 const confirmations = accepted||['order.submitted','order.submitted-release','order.company-approved','order.revised'].includes(action) ? await confirmationStatements(env.DB,actor,order,accepted?'accepted':action==='order.revised'?'revised':'submitted',changes) : []
 const placing=action==='order.checkout-requested'
 const creditGuards=!order.fromReturn&&(placing||['order.submitted','order.submitted-release','order.company-approved','order.company-step-approved','order.company-approval-requested','order.approved','order.revised'].includes(action))?await admitCredit(env,order):[]
 // Service replacements use the seller already accepted on the original order.
 const profileGuards=!order.fromReturn&&(placing||['order.submitted','order.submitted-release','order.company-approved','order.company-approval-requested','order.approved','order.revised','shipping.selected'].includes(action))?await buyingOrderGuards(env.DB,actor,order):[]
 await commit(env.DB,actor,[await deltaMutationGuard(env.DB,order.accountId),...(placing||['order.submitted','order.submitted-release','order.company-approved'].includes(action)?[await deltaEntryGuard(env.DB,order.accountId)]:[]),...guards,...creditGuards,...profileGuards,...confirmations,...await approvalEffects(env,order,action),env.DB.prepare('UPDATE bw_orders SET value_json=?,revision=? WHERE id=? AND revision=?').bind(JSON.stringify(order),next,order.id,previous),changed(env.DB),...await nativeOrderNoticeStatements(env.DB,order,action,previousOrder),audit(env.DB,actor,order.id,action,{accountId:order.accountId,orderId:order.id,revision:next,source:'order.command',reason:reason??({
  'order.submitted':'Buyer submitted the prepared commercial snapshot for supplier review.',
  'order.document-attached':'Attached the supporting PO document to the draft.',
  'order.submitted-release':'Submitted as an explicitly authorized numbered release of a PO already on order.',
  'order.approved':'Supplier approved the submitted revision for stock reservation.',
  'order.checkout-requested':'Buyer placed the reviewed net-terms order under the account credit policy. Pier acknowledgment is pending.',
  'order.reserved':'Pier acknowledged reservation of every requested unit.',
  'order.shortfall':'Pier acknowledged a stock shortfall; invoicing remains blocked.',
  'order.release-requested':'Supplier cancelled the order; its Pier stock release is requested and the units stay unpromised until Pier confirms.',
  'order.released':'Pier acknowledged the stock release; the cancelled order holds no stock.',
 } as Record<string,string>)[action]??action,...(receipt && {requestHash:receipt.requestHash})},receipt?.id)])
 if(confirmations.length)await emailLatestConfirmation(env,order.id)
 return order
}
// Orders read as people say them: the next number after the highest one written (JV-10438 → JV-10439); a new book starts at ORD-10001.
export async function nextNumber(db:D1Database) {
 const rows=await db.prepare('SELECT id FROM bw_orders').all<{id:string}>()
 let prefix='ORD',top=10000
 for(const {id} of rows.results) {
  const match=/^([A-Z]{1,8})-(\d{1,9})$/.exec(id)
  if(match && Number(match[2])>=top) { prefix=match[1]; top=Number(match[2]) }
 }
 return `${prefix}-${top+1}`
}
// A linked order is executable only while its original claim retains the live buyer resolution.
async function returnReplacementGuard(db:D1Database,order:Order) {
 const link=order.fromReturn!
 const predicate=`id=? AND account_id=? AND order_id=?
  AND json_extract(value_json,'$.line')=? AND json_extract(value_json,'$.replacement.revision')=?
  AND json_extract(value_json,'$.replacement.resolution.orderId')=? AND COALESCE(json_extract(value_json,'$.restored'),0)=0`
 const args=[link.claimId,order.accountId,link.orderId,link.line,link.offerRevision,order.id]
 if(!await db.prepare(`SELECT 1 FROM bw_return_claims WHERE ${predicate}`).bind(...args).first())
  fail('REPLACEMENT_RESOLUTION','The original return has no live acceptance for this replacement.',409)
 return db.prepare(`INSERT INTO bw_guard(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM bw_return_claims WHERE ${predicate}) THEN 1 ELSE 0 END`).bind(...args)
}
async function recordReservation(env:Bindings,actor:Actor,order:Order,result:any) {
 if(typeof result?.id!=='string' || typeof result?.reference!=='string') fail('PIER_RESPONSE','Pier returned an incomplete reservation. Retry the same order.',502)
 const full=fullyReserved(result,order.lines)
 order={...order,pierOrderId:result.id,pierReference:result.reference,reservation:result.lines,status:full?'approved':'shortfall'}
 if(full && !order.invoice && !order.fromReturn) {
  const at=await now(),issuedAt=supplierDate(at),due=new Date(issuedAt+'T00:00:00Z');due.setUTCDate(due.getUTCDate()+order.termsDays)
  order.invoice={number:`BAR-${order.id}`,issuedAt,dueAt:order.prebookRelease?.balanceDueOn??due.toISOString().slice(0,10)}
  if(order.checkout)order.approvedAt=at.toISOString()
 }
 return save(env,actor,order,full?'order.reserved':'order.shortfall')
}
async function recordRelease(env:Bindings,actor:Actor,order:Order,result:any) {
 if(!released(result)) fail('RELEASE_PENDING','Pier has not confirmed the release. The units stay out of promiseable stock; retry the release.',502)
 const lines=result.lines.map((l:any)=>({itemId:l.itemId,quantity:l.quantity,dispatched:l.dispatched,cancelled:l.cancelled,reserved:l.reserved}))
 return save(env,actor,{...order,status:'cancelled',release:{...order.release!,confirmedAt:(await now()).toISOString(),lines}},'order.released')
}
async function unshippedPierOrder(env:Bindings,order:Order) {
 const upstream=await pierOrder(env,order)
 if(upstream.lines.some((line:any)=>decimal(line.dispatched)>0n)) {
  fail('SHIPPED','Pier has dispatched units on this order. Open Returns and claims for this order to request a return.')
 }
 return upstream
}
async function requestCancellation(env:Bindings,actor:Actor,order:Order,p:any) {
 if(supplier(actor))fail('FORBIDDEN','A buyer must request cancellation for their company.',403)
 await requireCompanyRight(env.DB,actor,order.accountId,'purchaser',order.shipTo?.id)
 const reason=text(p.reason,'Cancellation reason',160),request=order.cancellationRequest
 if(request&&request.id===p.revision&&request.requestedBy===actor.id&&request.reason===reason)return order
 if(request&&!request.decision)fail('CANCELLATION_PENDING','The supplier is already reviewing a cancellation request for this order.')
 if(order.status!=='approved'||!order.pierOrderId||order.prebook)fail('CANCEL','Request cancellation of an accepted order with a Pier reservation.')
 if(p.revision!==order.revision)fail('CHANGED','Refresh the order before requesting cancellation.')
 if(order.pierOrigin!==await pierOrigin(env))fail('PIER_CHANGED','Reconnect the original Pier installation before checking whether this order has shipped.')
 await unshippedPierOrder(env,order)
 const cancellationRequest={id:order.revision,requestedBy:actor.id,reason}
 return save(env,actor,{...order,cancellationRequest},'order.cancellation-requested',[],reason)
}
async function cancelOrder(env:Bindings,actor:Actor,order:Order,reason?:string) {
 if(order.status==='cancelled')return order
 const returnGuard=order.fromReturn?await returnReplacementGuard(env.DB,order):null
 if(order.status==='approved'||order.status==='shortfall') {
  const cancellationReason=text(reason,'Cancellation reason',160)
  const upstream=await unshippedPierOrder(env,order)
  const held=upstream.lines.filter((line:any)=>decimal(line.reserved)>0n).map((line:any)=>({itemId:line.itemId,quantity:line.reserved}))
  const request=order.cancellationRequest
  const decision:CancellationRequest['decision']=request&&!request.decision?{outcome:'approved',reason:cancellationReason}:undefined
  order=await save(env,actor,{
   ...order,status:'releasing',release:{reason:cancellationReason,requestedBy:actor.id,requestedAt:(await now()).toISOString(),held},
   ...(request&&decision?{cancellationRequest:{...request,decision}}:{}),
  },decision?'order.cancellation-approved':'order.release-requested',returnGuard?[returnGuard]:[],decision?.reason)
 }
 if(order.status!=='releasing')fail('CANCEL','Only an approved or short order holding Pier stock can be cancelled here.')
 return recordRelease(env,actor,order,await releaseOrder(env,order))
}
async function decideCancellation(env:Bindings,actor:Actor,order:Order,p:any) {
 const request=order.cancellationRequest, outcome=p.decision
 if(outcome!=='approved'&&outcome!=='declined')fail('INPUT','Choose whether to approve or decline cancellation.',400)
 if(!request||request.id!==p.requestId)fail('CHANGED','Refresh the order before reviewing its latest cancellation request.')
 if(request.decision&&request.decision.outcome!==outcome)fail('CANCELLATION_DECIDED','This cancellation request already has a supplier decision.')
 if(outcome==='declined') {
  if(request.decision)return order
  const reason=text(p.reason,'Decision reason',160)
  return save(env,actor,{...order,cancellationRequest:{...request,decision:{outcome,reason}}},'order.cancellation-declined',[],reason)
 }
 if(order.status==='cancelled')return order
 if(order.pierOrigin!==await pierOrigin(env))fail('PIER_CHANGED','Reconnect the original Pier installation before releasing this order.')
 return cancelOrder(env,actor,order,p.reason)
}
/** A waiting request returns to an unsubmitted draft; nothing it was approved on carries over. */
function backToDraft(order:Order):Order {
 const {companyPreparedBy,companyRequestedAt,approvalRoute,submittedBy,termsAcceptance,poRelease,...rest}=order
 return {...rest,status:'draft'}
}
/** Editing or submitting a release ends automatic submission of its original review. */
function reviewedRelease(order: Order) {
 if (!order.releaseGroup?.pendingSubmission) return order
 const { pendingSubmission, ...releaseGroup } = order.releaseGroup
 return { ...order, releaseGroup }
}
async function voidApproval(env:Bindings,actor:Actor,order:Order,reason:string) {
 await save(env,actor,{...backToDraft(order),approvalVoided:{at:(await now()).toISOString(),reason}},'order.company-approval-voided',[],`A material change voided the approvals on this request: ${reason}`)
}
/** The ship-to snapshot must still be the company's current location, unedited and unarchived. */
async function assertSameAddress(db:D1Database,order:Order,kind:'shipTo'|'billTo'='shipTo') {
 const location=order[kind]
 if(!location)return
 const row=await db.prepare('SELECT revision,archived FROM bw_locations WHERE id=? AND account_id=?').bind(location.id,order.accountId).first<{revision:string;archived:number}>()
 if(!row||row.archived||row.revision!==location.revision)fail('ADDRESS_CHANGED',`The ${kind==='shipTo'?'ship-to':'bill-to'} address changed after this request was prepared. The purchaser must prepare a new draft.`)
}
function checkoutAddressGuards(db:D1Database,order:Order) {
 return [order.shipTo,order.billTo].flatMap(location=>location?[db.prepare('INSERT INTO bw_guard(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM bw_locations WHERE id=? AND account_id=? AND revision=? AND archived=0) THEN 1 ELSE 0 END').bind(location.id,order.accountId,location.revision)]:[])
}
async function checkoutPolicy(env:Bindings,order:Order) {
 const policy=await creditPolicy(env.DB,order.accountId)
 return policy&&selfServiceEnabled(policy)&&policy.currency===order.currency&&
  !order.fromReturn&&!order.prebook&&!order.prebookRelease&&!order.quote&&!order.fromSubstitution&&!order.agentProposal ? policy : null
}
function checkoutBuyer(actor:Actor) {
 requirePerson(actor)
 if(supplier(actor))fail('BUYER_REQUIRED','Only the account buyer can place a self-service order.',403)
}
function checkoutDelivery(order:Order) {
 return order.delivery&&order.delivery.totalCents!==null&&(order.delivery.kind==='pickup'||order.shipTo)
}
export async function checkoutReview(env:Bindings,actor:Actor,id:string) {
 checkoutBuyer(actor)
 const order=await readOrder(env.DB,actor,id)
 await requireCompanyRight(env.DB,actor,order.accountId,'purchaser',order.shipTo?.id)
 if(order.status!=='draft'||!await checkoutPolicy(env,order))return {mode:'supplier-review' as const}
 try {
  await admitCredit(env,order)
  await assertSameAddress(env.DB,order)
  await assertSameAddress(env.DB,order,'billTo')
 } catch(error) {
  if(error instanceof Problem&&['CREDIT_HOLD','CREDIT_LIMIT','CREDIT_RELEASE_STALE'].includes(error.code))return {mode:'finance-review' as const,message:error.message}
  if(error instanceof Problem&&['CREDIT_CHANGED','ADDRESS_CHANGED'].includes(error.code))return {mode:'draft-changed' as const,message:error.message}
  throw error
 }
 if(!checkoutDelivery(order))return {mode:'delivery' as const}
 const submission=await companySubmission(env,actor,order)
 return {mode:submission.waiting?'company-approval' as const:'place' as const,revision:order.revision}
}
async function reserveCheckout(env:Bindings,actor:Actor,order:Order) {
 if(order.status!=='reserving')return order
 if(order.checkout?.restored)fail('RESTORED','Restored pending checkout cannot initiate a stock reservation.')
 if(order.pierOrigin!==await pierOrigin(env))fail('PIER_CHANGED','Reconnect the original Pier installation before reserving this order.')
 const result=await reserveOrder(env,order.id,order.pierCustomerId,order.lines,promiseDate(order))
 try { return await recordReservation(env,actor,order,result) } catch(error) {
  const latest=await readOrder(env.DB,actor,order.id)
  if(latest.checkout?.reviewRevision===order.checkout?.reviewRevision&&latest.pierOrderId===result.id)return latest
  throw error
 }
}
async function assertCurrentPricing(env:Bindings,actor:Actor,selected:Account,order:Order,submission=false) {
 // PRI-007: read current Pier at every admission. Submission revalidates the whole cart;
 // approval checks current commercial terms, then Pier's reservation is authoritative for stock shortfalls.
 selected=(await orderBuyingProfile(env.DB,actor,selected,order)).selected
 const listingGuards=order.lineSheet?await (await import('./line-sheets')).lookbookOrderListingGuards(env.DB,order.accountId,order.lineSheet.id,order.lines):[]
 const offers=await catalogue(env,selected),date=supplierDate(await now())
 const priced=prepareLines(order.lines,offers.items,date,false)
 const repriced=order.showProspect?priced:applyPromotions(priced,(await promotionSettings(env.DB)).offers,selected.id,date)
 if(!order.quote&&JSON.stringify(repriced.map(l=>[l.lineCents,l.promotion]))!==JSON.stringify(order.lines.map(l=>[l.lineCents,l.promotion])))fail('PRICE_CHANGED','Promotion eligibility or precedence changed. Prepare a new draft for review.')
 for(const line of order.lines){
  const offer=offers.items.find(item=>item.sku===line.sku),unit=offer?sellingUnits(offer).find(unit=>unit.code===(line.unit??offer.unit)):undefined
  if(!unit)fail('PRICE_CHANGED','An item or selling unit changed. Prepare a new draft for review.')
  // ORD-004: a quoted line's negotiated price applies to its PRI-002 basis, which must still be the current rule.
  const current=priceLine(line.quantity,unit.unitCents,unit.pricing,date),basis=line.quote?{unitCents:line.quote.basisUnitCents,lineCents:line.quote.basisLineCents}:{...line,lineCents:line.promotion?priceLine(line.quantity,unit.unitCents,unit.pricing,date).lineCents:line.lineCents}
  if(current.unitCents!==basis.unitCents || current.lineCents!==(basis.lineCents??line.quantity*line.unitCents) || current.pricing?.reason!==line.pricing?.reason || JSON.stringify(current.pricing?.segments)!==JSON.stringify(line.pricing?.segments) || current.pricing?.discountBps!==line.pricing?.discountBps) fail('PRICE_CHANGED','The effective pricing rule changed. Prepare a new draft for review.')
 }
 if(submission) {
  const lines=prepareLines(order.lines,offers.items,date,!order.prebook)
  if(lines.reduce((sum,line)=>sum+line.lineCents!,0)<selected.value.minimumCents)fail('MINIMUM','The order is below this customer’s minimum order value.')
 }
 return listingGuards
}
export async function orderCommand(env:Bindings,actor:Actor,type:string,p:any,basis?:{accountRevision:string;currency:string}) {
 if(type==='order.sellthrough-outcomes')return sellThroughOutcomes(env,actor,await readOrder(env.DB,actor,text(p.orderId,'Order')))
 if(type==='order.sellthrough-preview'||type==='order.sellthrough') {
  if(type==='order.sellthrough-preview')return (await sellThroughReview(env,actor,p)).review
  await sellThroughBuyer(env,actor,text(p.accountId,'Account'))
  const key=text(p.key,'Acceptance key',100)
  if(!/^[a-zA-Z0-9_-]+$/.test(key))fail('INPUT','Use a plain acceptance key.',400)
  const requestHash=await digest(JSON.stringify(p))
  const accepted=async()=>{
   const row=await env.DB.prepare("SELECT value_json FROM bw_orders WHERE json_extract(value_json,'$.sellThrough.key')=?").bind(`${actor.id}:${key}`).first<{value_json:string}>()
   if(!row)return null
   const previous=JSON.parse(row.value_json) as Order
   if(previous.accountId!==p.accountId||previous.sellThrough?.requestHash!==requestHash)fail('SELLTHROUGH_KEY','This acceptance key already belongs to a different reviewed basket.')
   return previous
  }
  const previous=await accepted();if(previous)return previous
  const {review,guards}=await sellThroughReview(env,actor,p)
  if(p.acknowledged!==true||p.fingerprint!==review.fingerprint)fail('SELLTHROUGH_CHANGED','Review the exact feed, quantities, date, commitments and current catalogue before accepting.')
  if(review.blockers.length)fail('SELLTHROUGH_BLOCKED',review.blockers.join(' '))
  const plan:SellThroughAcceptance={key:`${actor.id}:${key}`,requestHash,fingerprint:review.fingerprint,acceptedBy:actor.id,acceptedAt:(await now()).toISOString(),requestedDate:review.requestedDate,totalCents:review.totalCents,review,guards}
  try{return await prepareOrder(env,actor,{accountId:review.accountId,profileId:review.buyingProfile?.id,reference:p.reference,requestedDate:review.requestedDate,lines:review.lines.filter(line=>line.quantity>0)},undefined,plan)}catch(error){const replay=await accepted();if(replay)return replay;throw error}
 }

 if(type==='order.reorder-preview' || type==='order.reorder') {
  requirePerson(actor)
  const context=await reviewReorder(env,actor,p)
  if(type==='order.reorder-preview') return context.review
  if(p.acknowledged!==true || p.fingerprint!==context.review.fingerprint) fail('REORDER_CHANGED','Review the current differences and explicitly acknowledge them before preparing a reorder.')
  if(context.review.blockers.length) fail('REORDER_BLOCKED',context.review.blockers.join(' '))
  return prepareOrder(env,actor,{accountId:context.selected.id,profileId:context.selected.buyingProfile?.id,reference:p.reference,deliveryLocation:context.review.deliveryLocation,shipToId:context.review.shipToId,lines:context.review.lines.map(line=>({sku:line.sku,unit:line.unit,quantity:line.quantity}))},context)
 }
 if(type==='order.prepare') return prepareOrder(env,actor,p,undefined,undefined,basis)
 if(type==='order.sync-draft') return syncDraft(env,actor,p)
 requirePerson(actor)
 let order=await readOrder(env.DB,actor,text(p.orderId,'Order'))
 if(type==='order.cancel-request')return requestCancellation(env,actor,order,p)
 if(type==='order.sellthrough-contact') {
  requireSupplier(actor)
  if(actor.staff&&!['rep','sales-manager'].includes(actor.staff.role))fail('FORBIDDEN','Only sales staff may review contact cadence.',403)
  if(!order.sellThrough)fail('NOT_FOUND','This order has no accepted sell-through plan.',404)
  if(['cancelled','superseded','releasing'].includes(order.status))fail('SELLTHROUGH_CLOSED','Review contact only for an active plan.')
  if(p.revision!==order.revision)fail('CHANGED','Refresh the order before reviewing its contact date.')
  if(p.acknowledged!==true)fail('SELLTHROUGH_REVIEW','Explicitly review the next contact date; no outreach is sent.')
  const nextContactDate=sellThroughDate(p.nextContactDate,'Next contact date'),at=await now()
  if(nextContactDate<supplierDate(at))fail('INPUT','Choose today or a later contact date.',400)
  return save(env,actor,{...order,sellThrough:{...order.sellThrough,contact:{nextContactDate,reviewedBy:actor.id,reviewedAt:at.toISOString()}}},'sellthrough.contact-reviewed',[],`Rep reviewed next contact on ${nextContactDate}; zero messages sent and no purchase executed.`)
 }

 if(order.fromReturn&&['shipping.select','order.revise'].includes(type))fail('REPLACEMENT_FIXED','The buyer accepted this exact no-charge replacement.',409)
 const placing=type==='order.checkout'
 if(placing)checkoutBuyer(actor)
 if(placing||['order.submit','order.attach','shipping.select','order.revise'].includes(type))await requireCompanyRight(env.DB,actor,order.accountId,'purchaser',order.shipTo?.id)
 if(type==='prebook.release'||type==='prebook.delay')return prebookWindowCommand(env,actor,type,p,order)
 if(type==='order.company-approve') {
  if(order.status!=='awaiting-company-approval')fail('COMPANY_APPROVAL','This order is not awaiting company approval.')
  if(p.revision!==order.revision)fail('CHANGED','Refresh the exact order before company approval.')
  if(order.preparedBy===actor.id)fail('SELF_APPROVAL','The preparer cannot approve their own order.',403)
  // ACC-007: the frozen route names this step's approvers, delegates and escalation people, in order and one person per step.
  const decision=order.approvalRoute?await routeDecision(env.DB,actor,order as Order&{approvalRoute:NonNullable<Order['approvalRoute']>}):null
  const approval=await requireCompanyApproval(env.DB,actor,{...order,preparedBy:order.companyPreparedBy??order.preparedBy})
  const selected=(await orderBuyingProfile(env.DB,actor,await account(env.DB,actor,order.accountId),order)).selected;requireActiveAccount(selected)
  const prebookGuards=await prebookAdmission(env,selected,order,true)
  let listingGuards:D1PreparedStatement[]
  try {
   if(selected.revision!==order.accountRevision)fail('PRICE_CHANGED','The account changed. The purchaser must prepare a new draft.')
   listingGuards=await assertCurrentPricing(env,actor,selected,order,true)
   await assertSameAddress(env.DB,order)
   await assertCreditSignature(env.DB,order)
  } catch(error) {
   // A material price or address change voids every approval so far: the request returns to a draft for a fresh review.
   if(error instanceof Problem&&['PRICE_CHANGED','ADDRESS_CHANGED','CREDIT_CHANGED'].includes(error.code)) await voidApproval(env,actor,order,error.message)
   throw error
  }
  const stale=staleStock(order,await freshnessLimit(env.DB),await now());if(stale)fail('STOCK_STALE',stale)
  const at=(await now()).toISOString(),entry=decision?decidedEntry(decision,actor,at):null,route=order.approvalRoute&&entry?{...order.approvalRoute,decided:[...order.approvalRoute.decided,entry]}:undefined
  const how=decision?`${decision.via==='delegate'?` as delegate for ${decision.delegatedFrom}`:decision.via==='escalation'?' by escalation':''}`:''
  const shippingGuards=order.prebook?.paymentSchedule?[]:[shippingGuard(env.DB,order.delivery)]
  if(decision&&!decision.last)return save(env,actor,{...order,approvalRoute:{...route!,stepRequestedAt:at}},'order.company-step-approved',[...listingGuards,approval.guard,approval.preparerGuard,activeAccountGuard(env.DB,selected),...shippingGuards],`Step ${decision.step} (${decision.label}) approved${how}: ${text(p.reason,'Company approval reason',1000)}`)
  const release=await purchaseRelease(env.DB,actor,order,p.release,at),terms=await termsAtCompanyRelease(env,actor,selected,order,p.termsAcceptance,at)
  return save(env,actor,{...order,status:'submitted',...(route?{approvalRoute:route}:{}),...(release.poRelease?{poRelease:release.poRelease}:{}),companyApprovedBy:actor.id,companyApprovedAt:at,...(terms.acceptance?{termsAcceptance:terms.acceptance}:{})},'order.company-approved',[...prebookGuards,...listingGuards,release.guard,approval.guard,approval.preparerGuard,activeAccountGuard(env.DB,selected),...shippingGuards,terms.guard,...terms.statements],`${decision?`Final step ${decision.step} (${decision.label}) approved${how}: `:''}${text(p.reason,'Company approval reason',1000)}`)
 }
 if(type==='order.withdraw') {
  if(order.status!=='awaiting-company-approval')fail('COMPANY_APPROVAL','Only a request waiting for company approval can be withdrawn.')
  if(p.revision!==order.revision)fail('CHANGED','Refresh the exact order before withdrawing it.')
  const member=await requireCompanyRight(env.DB,actor,order.accountId,'purchasing')
  if(!member||member.userId!==order.companyPreparedBy&&!member.rights.includes('administrator'))fail('FORBIDDEN','Only the person who submitted this request or a company administrator can withdraw it.',403)
  return save(env,actor,backToDraft(order),'order.company-withdrawn',[companyRightsGuard(env.DB,member)],`Withdrew the unapproved request; every approval so far is void and a resubmission needs fresh approval: ${text(p.reason,'Withdrawal reason',1000)}`)
 }
 if(type==='shipping.select' || type==='shipping.quote') {
  if(order.prebook?.paymentSchedule)fail('PREBOOK_IMMUTABLE','This prebook uses the published seasonal payment schedule.')
  if(order.status!=='draft')fail('SHIPPING_LOCKED','Delivery changes require a new reviewed draft.')
  const selected=(await orderBuyingProfile(env.DB,actor,await account(env.DB,actor,order.accountId),order)).selected,context={currency:order.currency??'AUD',account:selected,lines:order.lines,shipTo:order.shipTo,quotes:order.freightQuotes}
  if(type==='shipping.quote') {
   const quoted=await freightQuote(env,actor,context,p)
   return save(env,actor,{...reviewedRelease(order),delivery:undefined,totalCents:deliveryTotal(order.lines),freightQuotes:[...(order.freightQuotes??[]),quoted]},'shipping.quoted',[],`Merchant freight quote: ${quoted.cents} USD cents; ${quoted.reason}`)
  }
  const delivery=await selectDelivery(env,context,p)
  return save(env,actor,{...reviewedRelease(order),delivery,totalCents:deliveryTotal(order.lines,delivery)},'shipping.selected',[],'Selected delivery for review; buyer acceptance is still required at submission.')
 }
 if(type==='order.submit'||placing) {
  if(order.releaseGroup&&p.revision!==undefined&&p.revision!==order.revision)fail('CHANGED','This release changed. Check its current status and retry.')
  if(placing&&order.status!=='draft') {
   if(!order.checkout||order.checkout.reviewRevision!==p.revision||order.submittedBy!==actor.id)fail('CHECKOUT_CHANGED','Review the current order before placing it.')
   return reserveCheckout(env,actor,order)
  }
  if(order.campaign)await (await import('./campaigns')).campaignRecipient(env,actor,order.campaign.deliveryId)
  if(order.status!=='draft') return order
  if(order.showProspect && supplier(actor))fail('BUYER_REQUIRED','The approved buyer must confirm and submit this show draft.',403)
  if((placing||p.revision!==undefined)&&p.revision!==order.revision)fail('CHECKOUT_CHANGED','The draft changed. Review the current order before continuing.')
  const policy=placing?await checkoutPolicy(env,order):null
  if(placing) {
   if(!policy)fail('CHECKOUT_POLICY','This order requires supplier review under the current net-terms policy.')
   if(!checkoutDelivery(order))fail('CHECKOUT_DELIVERY','Select a priced delivery option and confirm the delivery address or pickup before placing the order.')
   if(p.netTermsAcknowledged!==true)fail('CHECKOUT_ACCEPTANCE','Review and accept the net terms and total before placing the order.')
   await assertSameAddress(env.DB,order)
   await assertSameAddress(env.DB,order,'billTo')
   if(order.pierOrigin!==await pierOrigin(env))fail('PIER_CHANGED','Reconnect the original Pier installation before placing this order.')
  }
  const selected=(await orderBuyingProfile(env.DB,actor,await account(env.DB,actor,order.accountId),order)).selected
  requireActiveAccount(selected)
  if(selected.revision!==order.accountRevision) fail('PRICE_CHANGED','The price list or terms changed. Prepare a new draft for review.')
  const listingGuards=await assertCurrentPricing(env,actor,selected,order,true)
  const prebookGuards=await prebookAdmission(env,selected,order,true)
  const stale=staleStock(order,await freshnessLimit(env.DB),await now())
  if(stale) fail('STOCK_STALE',stale)
  await admitCredit(env,order)
  if(order.delivery && (['owner','admin'].includes(actor.role)||actor.staff))fail('BUYER_REQUIRED','The account buyer must accept the final delivery before ordering.',403)
  // REP-001: a rep prepares for the buyer's approval. Where the account has a signed-in buyer, that buyer submits, so the company's own limits and approvers apply and a rep cannot stand in for them.
  if(actor.staff&&await activeBuyerExists(env.DB,order.accountId))fail('BUYER_REQUIRED','This account has a buyer. Your prepared order waits for the buyer to review and submit it under the company’s own approval policy.',403)
  const scheduledPrebook=Boolean(order.prebook?.paymentSchedule)
  const delivery=scheduledPrebook?undefined:await acceptDelivery(env,actor,{currency:order.currency??'AUD',account:selected,lines:order.lines,shipTo:order.shipTo,quotes:order.freightQuotes},order.delivery,p.deliveryAcknowledged)
  const shippingGuards=scheduledPrebook?[]:[shippingGuard(env.DB,delivery)]
  if(order.releaseGroup)await assertSameAddress(env.DB,order)
  const at=(await now()).toISOString(),release=await purchaseRelease(env.DB,actor,order,p.release,at),terms=await termsAtSubmission(env,actor,selected,order.id,p.termsAcceptance,at)
  const submission=await companySubmission(env,actor,{...reviewedRelease(order),delivery,totalCents:deliveryTotal(order.lines,delivery),status:'submitted',submittedBy:actor.id,...(release.poRelease?{poRelease:release.poRelease}:{}),...(terms.acceptance?{termsAcceptance:terms.acceptance}:{})})
  if(p.expectCompanyApproval===true&&!submission.waiting)fail('CHECKOUT_APPROVAL_CHANGED','Company approval is no longer required. Review the available checkout options again.')
  const guards=[...prebookGuards,...listingGuards,submission.guard,...(submission.routeGuard?[submission.routeGuard]:[]),activeAccountGuard(env.DB,selected),...(order.releaseGroup&&order.shipTo?[locationGuard(env.DB,order.shipTo)]:[]),...shippingGuards,release.guard,terms.guard,...terms.statements]
  if(policy) {
   if(submission.waiting)fail('CHECKOUT_APPROVAL','Request the company’s outstanding approval before this order can proceed.')
   const commissions=await commissionSnapshot(env.DB,selected,submission.order,at)
   const checkout={reviewRevision:order.revision,policyRevision:policy.revision,requestedAt:at}
   try {
    order=await save(env,actor,{...submission.order,status:'reserving',checkout},'order.checkout-requested',[...guards,creditPolicyGuard(env.DB,order.accountId,policy),...checkoutAddressGuards(env.DB,order),commissions.guard,env.DB.prepare('INSERT INTO bw_order_commissions(order_id,value_json) VALUES(?,?)').bind(order.id,JSON.stringify(commissions.snapshot))])
   } catch(error) {
    const latest=await readOrder(env.DB,actor,order.id)
    if(latest.checkout?.reviewRevision!==p.revision||latest.submittedBy!==actor.id)throw error
    order=latest
   }
   return reserveCheckout(env,actor,order)
  }
  return save(env,actor,submission.order,submission.waiting?'order.company-approval-requested':release.poRelease?'order.submitted-release':'order.submitted',guards,terms.acceptance?`Buyer submitted the prepared commercial snapshot for supplier review, with sales terms "${terms.acceptance.series}" version ${terms.acceptance.version} accepted (${terms.acceptance.how==='buyer'?'buyer acceptance in the portal':'on-device signature captured by supplier staff'}).`:undefined)
 }
 if(type==='order.revise') {
  if(order.prebook||order.prebookRelease)fail('PREBOOK_IMMUTABLE','Seasonal commitments and their fixed release lines cannot be revised through the immediate-order door.')
  return buyerRequest(env,actor,'order.revised',p,async receipt=>{
   const revision=await revisedOrder(env,actor,order,p)
   try {
    return await save(env,actor,revision.order,'order.revised',revision.guards,revision.reason,revision.changes,receipt)
   } catch (error) {
    // Another reader can save between validation and the guarded update.
    if (!(error instanceof Problem) && (await readOrder(env.DB,actor,order.id)).revision !== order.revision)
     fail('CHANGED','The order changed while you were editing it. Review the latest quantities before retrying.')
    throw error
   }
  })
 }
 if(type==='order.attach') {
  if(order.status!=='draft') fail('DOCUMENT_LOCKED','Attach the PO document before the order is submitted.')
  const document=await readDocument(p),{contentBase64,...meta}=document
  return save(env,actor,{...order,document:{...meta,uploadedBy:actor.id,uploadedAt:(await now()).toISOString()}},'order.document-attached',[documentStatement(env,order.id,document)])
 }
 requireSupplier(actor)
 if(type==='order.cancel-decide')return decideCancellation(env,actor,order,p)
 if(type==='order.stock-exception') {
  // STK-002: a supplier's recorded decision to accept this draft's stock observation past the freshness limit.
  if(order.status!=='draft') fail('STOCK_EXCEPTION','Record a stock exception on a draft before it is submitted.')
  const reason=text(p.reason,'Exception reason',240)
  return save(env,actor,{...order,stockException:{by:actor.id,at:(await now()).toISOString(),reason}},'order.stock-exception',[],`Supplier accepted stock observed ${order.preparedAt} past the freshness limit: ${reason}`)
 }
 if(order.prebookRelease?.restored&&type==='order.approve')fail('RESTORED','Restored seasonal releases cannot initiate stock effects.')
 if(order.pierOrigin!==await pierOrigin(env)) fail('PIER_CHANGED','Reconnect the original Pier installation before reserving or reconciling this order.')
 if(type==='order.approve') {
  if(order.status==='submitted' && p.revision!==undefined && p.revision!==order.revision)
   fail('CHANGED','The submitted order changed. Review the latest quantities and confirmation before approving.')
  await linkedReplacementGuard(env,actor,order)
  if(order.fromSubstitution) {
   const original=await readOrder(env.DB,actor,order.fromSubstitution.orderId),offer=original.substitutions?.find(offer=>offer.number===order.fromSubstitution!.number)
   if(original.status!=='cancelled'||!original.release?.confirmedAt||offer?.status!=='accepted'||offer.replacementId!==order.id)fail('SUBSTITUTION_RELEASE','Confirm the original stock release before reserving the accepted replacement.')
  }
  if(order.status==='approved'||order.status==='shortfall') return order
  if(order.checkout&&order.status==='reserving')return reserveCheckout(env,actor,order)
  if(order.prebookRelease)await prebookWarehouseAdmission(env,await account(env.DB,actor,order.accountId))
  const returnGuard=order.fromReturn?await returnReplacementGuard(env.DB,order):null
  if(order.status==='submitted') {
   const base=await account(env.DB,actor,order.accountId),approvedAt=(await now()).toISOString()
   let guards:D1PreparedStatement[]
   if(returnGuard) {
    requireActiveAccount(base)
    if(base.value.pierCustomerId!==order.pierCustomerId)fail('PIER_CHANGED','Restore the original Pier customer link before approving this replacement.')
    guards=[activeAccountGuard(env.DB,base),returnGuard]
   } else {
    const selected=(await orderBuyingProfile(env.DB,actor,base,order)).selected
    requireActiveAccount(selected)
    if(selected.revision!==order.accountRevision&&!order.prebookRelease) fail('PRICE_CHANGED','The account changed. Prepare and submit a new draft before approval.')
    const listingGuards=order.prebookRelease?[]:await assertCurrentPricing(env,actor,selected,order)
    const prebookGuards=await prebookAdmission(env,selected,order,false)
    const commissions=order.prebookRelease?await prebookCommission(env.DB,order):await commissionSnapshot(env.DB,selected,order,approvedAt)
    guards=[...prebookGuards,...listingGuards,activeAccountGuard(env.DB,selected),commissions.guard,env.DB.prepare('INSERT INTO bw_order_commissions(order_id,value_json) VALUES(?,?)').bind(order.id,JSON.stringify(commissions.snapshot))]
   }
   order=await save(env,actor,{...order,status:order.prebook?'approved':'reserving',approvedBy:actor.id,approvedAt},'order.approved',guards)
  }
  if(order.prebook&&order.status==='approved')return order
  if(order.status!=='reserving') fail('APPROVAL','The customer must review and submit this draft first.')
  // Current approver authority must still hold before an external stock effect.
  const approver=await env.DB.prepare("SELECT id,email,role,version FROM oa_operators WHERE id=? AND status='active'").bind(order.approvedBy!).first<any>()
  if(approver&&!['owner','admin'].includes(approver.role)){
   const grant=await readStaffGrant(env.DB,{...approver,agent:false})
   if(!grant||!['sales-manager','operations'].includes(grant.role)||grant.warehouses!=='all'||!staffAccountAllowed(grant,order.accountId))fail('APPROVAL_REVOKED','The recorded approver no longer has authority.')
  }
  if(!approver) fail('APPROVAL_REVOKED','The recorded approver no longer has authority.')
  const result=await reserveOrder(env,order.id,order.pierCustomerId,order.lines,promiseDate(order))
  return recordReservation(env,actor,order,result)
 }
 if(type==='order.refresh') {
  if(!order.pierOrderId) fail('RESERVATION','Approve this order or retry its pending approval first.')
  if(order.status==='approved'||order.status==='cancelled') return order
  if(order.status==='releasing') {
   const upstream=await pierOrder(env,order)
   return released(upstream) ? recordRelease(env,actor,order,upstream) : order
  }
  const state=await pierState(env),result=state.orders.find((o:any)=>o.id===order.pierOrderId)
  if(!result) fail('PIER_ORDER','The recorded Pier order is missing. Check the stock desk.')
  return recordReservation(env,actor,order,result)
 }
 if(type==='order.cancel')return cancelOrder(env,actor,order,p.reason)
 fail('NOT_FOUND','Unknown order command.',404)
}

async function syncDraft(env:Bindings,actor:Actor,p:OfflineDraft) {
 requirePerson(actor)
 if(p.actorId!==actor.id)fail('FORBIDDEN','Sign in as the person who queued this draft.',403)
 const key=text(p.key,'Offline draft key',100)
 if(!/^[a-zA-Z0-9_-]+$/.test(key))fail('INPUT','Use a plain offline draft key.',400)
 const accountId=text(p.accountId,'Account')
 const base=await account(env.DB,actor,accountId)
 await resolveBuyingProfile(env.DB,actor,base,p.profileId??base.buyingProfile?.id)
 await requireCompanyRight(env.DB,actor,accountId,'purchaser')
 if(!Array.isArray(p.lines)||!p.lines.length||p.lines.length>100||p.lines.some(line=>!line||typeof line!=='object'))fail('LINES','Choose between one and 100 lines.',400)
 if(!Array.isArray(p.prices)||p.prices.length!==p.lines.length||p.prices.some(price=>!price||!Number.isSafeInteger(price.unitCents)||!Number.isSafeInteger(price.lineCents))||p.creditRevision!==null&&typeof p.creditRevision!=='string')fail('INPUT','Queue the draft with the prices and credit observed in the order pad.',400)
 if(p.termsDays!==undefined)integer(p.termsDays,'Observed payment terms',0,365)
 // Accept only the ordinary, base-unit draft fields from this door.
 const input={
  accountId, profileId:p.profileId, reference:p.reference, deliveryLocation:p.deliveryLocation, shipToId:p.shipToId,
  requestedDate:p.requestedDate, cancelAfter:p.cancelAfter, instructions:p.instructions,
  lines:p.lines.map(({sku,quantity,buyerSku})=>({sku,quantity,buyerSku})),
 }
 const request=[input,p.currency,p.creditRevision,p.prices,...(p.termsDays===undefined?[]:[p.termsDays])]
 const receipt={key:`${actor.id}:${key}`,requestHash:await digest(JSON.stringify(request))}
 const replay=async()=>{
  const row=await env.DB.prepare("SELECT id,value_json FROM bw_orders WHERE account_id=? AND json_extract(value_json,'$.offlineDraft.key')=?").bind(accountId,receipt.key).first<{id:string;value_json:string}>()
  if(!row)return null
  const order=await readOrder(env.DB,actor,row.id)
  await requireCompanyRight(env.DB,actor,accountId,'purchaser',order.shipTo?.id)
  if(JSON.parse(row.value_json).offlineDraft.requestHash!==receipt.requestHash)fail('OFFLINE_DRAFT_KEY','This offline draft already synced with different details. Check Orders for the saved draft.')
  return {id:order.id}
 }
 const saved=await replay()
 if(saved)return saved
 try {
  const order=await prepareOrder(env,actor,input,undefined,undefined,undefined,{draft:p,receipt})
  return {id:order.id}
 } catch(error) {
  // A concurrent request may have committed the same draft while this one was validating.
  const saved=await replay()
  if(saved)return saved
  throw error
 }
}

async function prepareOrder(env:Bindings,actor:Actor,p:any,context?:Awaited<ReturnType<typeof reviewReorder>>,plan?:SellThroughAcceptance,basis?:{accountRevision:string;currency:string},offline?:DraftPreparation['offline']) {
 const prepare = async (receipt?: OrderReceipt) => {
  const draft=await buildOrderDraft(env,actor,p,{context,plan,basis,offline})
  await commit(env.DB,actor,orderDraftStatements(env,actor,draft,receipt))
  return draft.order
 }
 return context || plan || basis || offline || p.prebook ? prepare() : buyerRequest(env,actor,'order.prepared',p,prepare)
}

type ProspectDraft = { account: Account; shipTo: NonNullable<Order['shipTo']>; applicationId: string }

export async function prepareProspectDraft(env: Bindings, actor: Actor, prospect: ProspectDraft, p: { reference: string; lines: { sku: string; quantity: number }[] }) {
 const draft=await buildOrderDraft(env,actor,p,{prospect})
 return {order:draft.order,statements:orderDraftStatements(env,actor,draft)}
}

type DraftPreparation = {
 prospect?: ProspectDraft
 context?: Awaited<ReturnType<typeof reviewReorder>>
 plan?: SellThroughAcceptance
 basis?: {accountRevision:string;currency:string}
 offline?: {draft:OfflineDraft;receipt:{key:string;requestHash:string}}
 release?: {id:string;available:Awaited<ReturnType<typeof catalogue>>}
}

export async function buildOrderDraft(env:Bindings,actor:Actor,p:any,{context,plan,basis,release,offline,prospect}:DraftPreparation) {
  const base=prospect?.account ?? context?.selected ?? await account(env.DB,actor,text(p.accountId,'Account'))
  const profile=await resolveBuyingProfile(env.DB,actor,base,p.profileId??base.buyingProfile?.id),selected=profile.selected
  requireActiveAccount(selected)
  if(basis&&basis.accountRevision!==base.revision)fail('CHANGED','The account revision changed. Refresh before preparing a draft.')
  if(basis&&basis.currency!==(selected.value.currency??'USD'))fail('CURRENCY','The requested currency differs from the current price book.',400)
  if(plan&&(selected.revision!==plan.review.accountRevision||JSON.stringify(selected.buyingProfile)!==JSON.stringify(plan.review.buyingProfile)))fail('SELLTHROUGH_CHANGED','The account changed; review the plan again.')
  const campaign=await (await import('./campaigns')).campaignOrder(env,actor,p)
  const share=p.lineSheetId===undefined?undefined:await import('./line-sheets').then(async ({sheetForOrder,publishedSheetGuard,listedSheetItemsGuard})=>{
   const sheet=await sheetForOrder(env,actor,p,selected)
   return {sheet,guards:[publishedSheetGuard(env.DB,sheet),...(sheet.presentation?.lookbook?[listedSheetItemsGuard(env.DB,p.lines)]:[])]}
  })
  const sheet=share?.sheet
  const entryGuard=await deltaEntryGuard(env.DB,selected.id)
  const member=await requireCompanyRight(env.DB,actor,selected.id,'purchaser')
  if(!Array.isArray(p.lines)||!p.lines.length||p.lines.length>100) fail('LINES','Choose between one and 100 lines.',400)
  if(p.lines.some((line:any)=>line.profileId!==undefined&&line.profileId!==(selected.buyingProfile?.id??'')||line.brandId!==undefined&&line.brandId!==selected.buyingProfile?.brandId))fail('SELLER_MIX','Every cart line must belong to its selected buying profile.')
  const available=release?.available ?? context?.available ?? await catalogue(env,selected)
  const today=supplierDate(await now()),details=purchaseDetails(p,today)
  if(offline) {
   for(const [index,line] of offline.draft.lines.entries()) {
    const offer=available.items.find(item=>item.sku===line.sku)
    const expected=offline.draft.prices[index]
    if(!offer||offer.itemId!==expected.itemId||offer.unit!==expected.unit)fail('ASSORTMENT_CHANGED',`${line.sku} is no longer offered in the same selling unit for this account. Remove or replace it in the draft.`)
   }
   if(offline.draft.currency!==available.currency)fail('PRICE_CHANGED',`The price book now uses ${available.currency}. Review the current prices before syncing.`)
  }
  const unpromoted=await withVariantAttributes(env.DB,prepareLines(p.lines,available.items,today,!p.prebook&&!prospect).map((line,index)=>({...line,...buyerSku(p.lines[index]),...lineWindow(p.lines[index],today)})))
  const promotions=await promotionSettings(env.DB)
  const lines=prospect?unpromoted:applyPromotions(unpromoted,promotions.offers,selected.id,today)
  if(offline) {
   for(const [index,current] of offlinePrices(lines).entries()) {
    const expected=offline.draft.prices[index]
    if(current.sku!==expected.sku||current.unitCents!==expected.unitCents||current.lineCents!==expected.lineCents)fail('PRICE_CHANGED',`${current.sku} changed from ${expected.lineCents} to ${current.lineCents} ${available.currency} cents for this quantity. Review the current price before syncing.`)
   }
  }
  const totalCents=lines.reduce((sum,line)=>sum+line.lineCents!,0)
  if(!Number.isSafeInteger(totalCents)) fail('MONEY','Order total is outside the supported exact-cent range.',400)
  const prebook=await preparePrebook(env,selected,p.prebook,lines,totalCents)
  if(plan&&totalCents!==plan.totalCents)fail('SELLTHROUGH_CHANGED','Current pricing changed; review the plan again.')
  if(!release&&totalCents<selected.value.minimumCents) fail('MINIMUM','The order is below this customer’s minimum order value.')
  // Preparing from a draft replaces it: the old draft is marked superseded by this one, so it leaves Drafts and is never offered again.
  const replaced=p.replaces===undefined?undefined:await readOrder(env.DB,actor,text(p.replaces,'Replaced draft',100))
  if(replaced) {
   requirePerson(actor)
   if(replaced.showProspect && supplier(actor))fail('BUYER_REQUIRED','The approved buyer must review and confirm this show draft.',403)
   if((replaced.buyingProfile?.id??'')!==(selected.buyingProfile?.id??''))fail('SELLER_MIX','A cart cannot mix buying profiles or sellers. Start a separate cart.')
   if(replaced.accountId!==selected.id) fail('REPLACES','A draft can only be replaced by an order for the same trade account.',400)
   if(!['draft','awaiting-company-approval'].includes(replaced.status)) fail('REPLACES','This draft was already submitted or replaced. Refresh your orders.')
  }
  // ACC-003: the chosen (or default) bill-to and ship-to are copied whole; later location edits never reach this order.
  const billTo=prospect?undefined:await locationSnapshot(env.DB,selected,'bill-to',p.billToId)
  const shipTo=prospect?.shipTo??await locationSnapshot(env.DB,selected,'ship-to',p.shipToId)
  await requireCompanyRight(env.DB,actor,selected.id,'purchaser',shipTo?.id)
  if(member&&member.locations!=='all'&&!shipTo)fail('FORBIDDEN','Choose one of your permitted ship-to locations.',403)
  const id=release?.id ?? await nextNumber(env.DB),revision=crypto.randomUUID()
  const policy=await creditPolicy(env.DB,selected.id)
  const termsDays=policy?.termsDays??selected.value.termsDays
  if(offline) {
   const observed=offline.draft
   if(observed.termsDays!==undefined&&observed.termsDays!==termsDays)fail('CREDIT_CHANGED',`Payment terms changed from ${observed.termsDays} to ${termsDays} days. Review the current terms before syncing.`)
   if(observed.creditRevision!==(policy?.revision??null))fail('CREDIT_CHANGED','Credit settings changed. Review the account’s current terms or contact finance before syncing.')
  }
  const order:Order={...(prospect?{showProspect:{applicationId:prospect.applicationId}}:{}),...(available.catalogSeason?{catalogSeason:available.catalogSeason,season:available.catalogSeason.name}:{}),...(campaign?{campaign}:{}),creditPolicySnapshot:creditSignature(policy),...(prebook?{prebook,season:prebook.season.name}:{}),usdConversion:conversionSnapshot(selected,await now()),...(plan?{sellThrough:(({guards,...saved})=>saved)(plan)}:{}),...(selected.buyingProfile?{buyingProfile:selected.buyingProfile}:{}),id,accountId:selected.id,accountRevision:selected.revision,customerName:selected.value.name,pierCustomerId:selected.value.pierCustomerId,pierOrigin:(await pierOrigin(env))!,reference:p.reference?text(p.reference,'Customer reference',100):'',...details,...(replaced?.document?{document:replaced.document}:{}),...(p.deliveryLocation?{deliveryLocation:text(p.deliveryLocation,'Delivery location',240)}:{}),...(billTo?{billTo}:{}),...(shipTo?{shipTo}:{}),...(context?{reorderedFrom:context.review.orderId,reorderReview:{fingerprint:context.review.fingerprint,acknowledgedBy:actor.id,acknowledgedAt:(await now()).toISOString(),differences:context.review}}:{}),lines,totalCents,...(selected.value.priceDisplay?{priceDisplay:selected.value.priceDisplay}:{}),...(sheet?{lineSheet:{id:sheet.id,revision:sheet.revision},season:sheet.season}:{}),currency:available.currency,termsDays,status:'draft',...(replaced?{replaces:replaced.id}:{}),preparedBy:actorLabel(actor),...(supplier(actor)&&!actor.agent?{preparedAs:(actor.staff?.role??actor.role) as NonNullable<Order['preparedAs']>}:{}),preparedAt:(await now()).toISOString(),revision}
  const offlineGuards=offline?[
   ...await admitCredit(env,order),
   env.DB.prepare("INSERT INTO bw_guard(value) SELECT CASE WHEN COALESCE((SELECT revision FROM bw_settings WHERE key=?),'')=? THEN 1 ELSE 0 END").bind(`credit-policy:${selected.id}`,offline.draft.creditRevision??''),
   env.DB.prepare("INSERT INTO bw_guard(value) SELECT CASE WHEN COALESCE((SELECT revision FROM bw_settings WHERE key='promotions'),'')=? THEN 1 ELSE 0 END").bind(promotions.revision??''),
  ]:[]
  const catalogGuard=catalogSeasonGuard(env.DB,selected.id,await now(),available.catalogSeason?.revision)
  return {order,selected,replaced,member,entryGuard,profile,share,context,plan,offline,offlineGuards,catalogGuard,prospect}
}

export function orderDraftStatements(env:Bindings,actor:Actor,draft:Awaited<ReturnType<typeof buildOrderDraft>>,receipt?:OrderReceipt) {
  const {order,selected,replaced,member,entryGuard,profile,share,context,plan,offline,offlineGuards,catalogGuard,prospect}=draft
  const {id,revision}=order
  const retired=crypto.randomUUID()
  if(replaced?.releaseGroup)order.releaseGroup=reviewedRelease(replaced).releaseGroup
  const supersede=replaced?[env.DB.prepare('UPDATE bw_orders SET value_json=?,revision=? WHERE id=? AND revision=?').bind(JSON.stringify({...replaced,status:'superseded',supersededBy:id,revision:retired}),retired,replaced.id,replaced.revision),changed(env.DB),audit(env.DB,actor,replaced.id,'order.superseded',{accountId:selected.id,orderId:replaced.id,revision:retired,source:'order.prepare',reason:`Replaced by newly reviewed draft ${id}.`}),env.DB.prepare('UPDATE bw_approval_notices SET closed_at=?,closed_reason=? WHERE order_id=? AND closed_at IS NULL').bind(new Date().toISOString(),`Superseded by revised request ${id}; it needs fresh approval at every step.`,replaced.id)]:[]
  const record=offline?{...order,offlineDraft:offline.receipt}:order
  const prepared=audit(env.DB,actor,id,'order.prepared',{
   accountId:selected.id,orderId:id,revision,...(receipt && {requestHash:receipt.requestHash}),
   source:prospect?'application.approve':offline?'order.sync-draft':order.releaseGroup?'order.release-confirm':context?'order.reorder':'order.prepare',
   reason:prospect?'Prepared the approved show prospect basket for its buyer to review.':context?`Prepared from acknowledged comparison of ${context.review.orderId}.`:'Prepared a current-price draft; no stock reserved.'
  },receipt?.id)
  return [...(plan?.guards??[]),...offlineGuards,profile.guard,entryGuard,companyRightsGuard(env.DB,member),activeAccountGuard(env.DB,selected),catalogGuard,...(order.releaseGroup&&order.shipTo?[locationGuard(env.DB,order.shipTo)]:[]),...(share?.guards??[]),...supersede,env.DB.prepare('INSERT INTO bw_orders VALUES(?,?,?,?)').bind(id,selected.id,JSON.stringify(record),revision),prepared,...(replaced?.document?[carryDocument(env,replaced.id,id)]:[]),...(plan?[audit(env.DB,actor,id,'sellthrough.accepted',{accountId:selected.id,orderId:id,revision,source:'order.sellthrough',reason:'Buyer explicitly authorized a POS export and accepted its exact dated arithmetic and edited quantities; one draft, zero contacts and no stock effect.'})]:[])]
}
