import { nativeOrderNoticeStatements } from './order-notices'
import { preparePrebook, prebookAdmission, prebookWindowCommand, prebookCommission, prebookWarehouseAdmission } from './prebooks'
import { digest } from './access'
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
import { fail,text,Problem,requirePerson,requireSupplier,actorLabel,supplier,supplierDate,type Actor,type Order,type Account } from './model'
import { activeAccountGuard, requireActiveAccount } from './account-profile'
import { now } from './clock'
import { reviewReorder } from './reorders'
import { conversionSnapshot } from './currency'
import { priceLine } from './pricing'
import { sellingUnits } from './units'
import { prepareLines } from './unit-lines'
import { purchaseDetails, buyerSku, purchaseRelease, lineWindow, promiseDate } from './purchase'
import { readDocument, documentStatement, carryDocument } from './documents'
import { locationSnapshot } from './locations'
import { acceptDelivery, deliveryTotal, freightQuote, selectDelivery, shippingGuard } from './shipping'
import { freshnessLimit, staleStock } from './freshness'
import { termsAtSubmission, termsAtCompanyRelease } from './sales-terms'
import { approvalNoticeStatements } from './approval-notices'
export async function readOrder(db:D1Database,actor:Actor,id:string):Promise<Order> {
 const row=await db.prepare('SELECT value_json,revision FROM bw_orders WHERE id=?').bind(id).first<any>()
 if(!row) fail('NOT_FOUND','Order not found.',404)
 const order={...JSON.parse(row.value_json),revision:row.revision}
 await account(db,actor,order.accountId)
 await companyOrderRead(db,actor,order)
 return order
}
// AUTO-002: what a transition does to approval notices and the supplier's approval task, in the same batch.
const noticeClosing:Record<string,string>={'order.company-step-approved':'The step was decided; the request moved to its next step.','order.company-approved':'Company approval released the request to the supplier.','order.company-withdrawn':'The request was withdrawn to a draft; every approval so far is void.','order.company-approval-voided':'A material change voided the approvals; the request is a draft again.'}
async function approvalEffects(env:Bindings,order:Order,action:string) {
 const notices=action.startsWith('order.company-')||order.status==='awaiting-company-approval'?await approvalNoticeStatements(env.DB,order,await now(),noticeClosing[action]??`The request is now ${order.status}.`):[]
 const task=action==='order.approved'?[env.DB.prepare("UPDATE bw_followups SET value_json=json_set(value_json,'$.status','closed','$.resolution',?),revision=? WHERE id=? AND json_extract(value_json,'$.status')='open'").bind('Supplier approved the order; its approval task is resolved.',crypto.randomUUID(),`approval:${order.id}`)]:[]
 return [...notices,...task]
}
async function save(env:Bindings,actor:Actor,order:Order,action:string,guards:D1PreparedStatement[]=[],reason?:string,changes?:LineChange[]) {
 const previousOrder=await readOrder(env.DB,actor,order.id)
 const previous=order.revision,next=crypto.randomUUID(); order={...order,revision:next}
 const accepted = action==='order.approved'||action==='order.reserved'&&Boolean(order.checkout)
 const confirmations = accepted||['order.submitted','order.submitted-release','order.company-approved','order.revised'].includes(action) ? await confirmationStatements(env.DB,actor,order,accepted?'accepted':action==='order.revised'?'revised':'submitted',changes) : []
 const placing=action==='order.checkout-requested'
 await commit(env.DB,actor,[await deltaMutationGuard(env.DB,order.accountId),...(placing||['order.submitted','order.submitted-release','order.company-approved'].includes(action)?[await deltaEntryGuard(env.DB,order.accountId)]:[]),...guards,...(placing||['order.submitted','order.submitted-release','order.company-approved','order.company-step-approved','order.company-approval-requested','order.approved','order.revised'].includes(action)?await admitCredit(env,order):[]),...(placing||['order.submitted','order.submitted-release','order.company-approved','order.company-approval-requested','order.approved','order.revised','shipping.selected'].includes(action)?await buyingOrderGuards(env.DB,actor,order):[]),...confirmations,...await approvalEffects(env,order,action),env.DB.prepare('UPDATE bw_orders SET value_json=?,revision=? WHERE id=? AND revision=?').bind(JSON.stringify(order),next,order.id,previous),changed(env.DB),...await nativeOrderNoticeStatements(env.DB,order,action,previousOrder),audit(env.DB,actor,order.id,action,{accountId:order.accountId,orderId:order.id,revision:next,source:'order.command',reason:reason??({
  'order.submitted':'Buyer submitted the prepared commercial snapshot for supplier review.',
  'order.document-attached':'Attached the supporting PO document to the draft.',
  'order.submitted-release':'Submitted as an explicitly authorized numbered release of a PO already on order.',
  'order.approved':'Supplier approved the submitted revision for stock reservation.',
  'order.checkout-requested':'Buyer placed the reviewed net-terms order under the account credit policy. Pier acknowledgment is pending.',
  'order.reserved':'Pier acknowledged reservation of every requested unit.',
  'order.shortfall':'Pier acknowledged a stock shortfall; invoicing remains blocked.',
  'order.release-requested':'Supplier cancelled the order; its Pier stock release is requested and the units stay unpromised until Pier confirms.',
  'order.released':'Pier acknowledged the stock release; the cancelled order holds no stock.',
 } as Record<string,string>)[action]??action})])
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
async function recordReservation(env:Bindings,actor:Actor,order:Order,result:any) {
 if(typeof result?.id!=='string' || typeof result?.reference!=='string') fail('PIER_RESPONSE','Pier returned an incomplete reservation. Retry the same order.',502)
 const full=fullyReserved(result,order.lines)
 order={...order,pierOrderId:result.id,pierReference:result.reference,reservation:result.lines,status:full?'approved':'shortfall'}
 if(full && !order.invoice) {
  const at=await now(),issuedAt=supplierDate(at),due=new Date(issuedAt+'T00:00:00Z');due.setUTCDate(due.getUTCDate()+order.termsDays)
  order.invoice={number:`BAR-${order.id}`,issuedAt,dueAt:due.toISOString().slice(0,10)}
  if(order.checkout)order.approvedAt=at.toISOString()
 }
 return save(env,actor,order,full?'order.reserved':'order.shortfall')
}
async function recordRelease(env:Bindings,actor:Actor,order:Order,result:any) {
 if(!released(result)) fail('RELEASE_PENDING','Pier has not confirmed the release. The units stay out of promiseable stock; retry the release.',502)
 const lines=result.lines.map((l:any)=>({itemId:l.itemId,quantity:l.quantity,dispatched:l.dispatched,cancelled:l.cancelled,reserved:l.reserved}))
 return save(env,actor,{...order,status:'cancelled',release:{...order.release!,confirmedAt:(await now()).toISOString(),lines}},'order.released')
}
/** A waiting request returns to an unsubmitted draft; nothing it was approved on carries over. */
function backToDraft(order:Order):Order {
 const {companyPreparedBy,companyRequestedAt,approvalRoute,submittedBy,termsAcceptance,poRelease,...rest}=order
 return {...rest,status:'draft'}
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
  !order.prebook&&!order.prebookRelease&&!order.quote&&!order.fromSubstitution&&!order.agentProposal ? policy : null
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
 const offers=await catalogue(env,selected),date=supplierDate(await now())
 const repriced=applyPromotions(prepareLines(order.lines,offers.items,date,false),(await promotionSettings(env.DB)).offers,selected.id,date)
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
 requirePerson(actor)
 let order=await readOrder(env.DB,actor,text(p.orderId,'Order'))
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
  try {
   if(selected.revision!==order.accountRevision)fail('PRICE_CHANGED','The account changed. The purchaser must prepare a new draft.')
   await assertCurrentPricing(env,actor,selected,order,true)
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
  if(decision&&!decision.last)return save(env,actor,{...order,approvalRoute:{...route!,stepRequestedAt:at}},'order.company-step-approved',[approval.guard,approval.preparerGuard,activeAccountGuard(env.DB,selected),shippingGuard(env.DB,order.delivery)],`Step ${decision.step} (${decision.label}) approved${how}: ${text(p.reason,'Company approval reason',1000)}`)
  const release=await purchaseRelease(env.DB,actor,order,p.release,at),terms=await termsAtCompanyRelease(env,actor,selected,order,p.termsAcceptance,at)
  return save(env,actor,{...order,status:'submitted',...(route?{approvalRoute:route}:{}),...(release.poRelease?{poRelease:release.poRelease}:{}),companyApprovedBy:actor.id,companyApprovedAt:at,...(terms.acceptance?{termsAcceptance:terms.acceptance}:{})},'order.company-approved',[...prebookGuards,release.guard,approval.guard,approval.preparerGuard,activeAccountGuard(env.DB,selected),shippingGuard(env.DB,order.delivery),terms.guard,...terms.statements],`${decision?`Final step ${decision.step} (${decision.label}) approved${how}: `:''}${text(p.reason,'Company approval reason',1000)}`)
 }
 if(type==='order.withdraw') {
  if(order.status!=='awaiting-company-approval')fail('COMPANY_APPROVAL','Only a request waiting for company approval can be withdrawn.')
  if(p.revision!==order.revision)fail('CHANGED','Refresh the exact order before withdrawing it.')
  const member=await requireCompanyRight(env.DB,actor,order.accountId,'purchasing')
  if(!member||member.userId!==order.companyPreparedBy&&!member.rights.includes('administrator'))fail('FORBIDDEN','Only the person who submitted this request or a company administrator can withdraw it.',403)
  return save(env,actor,backToDraft(order),'order.company-withdrawn',[companyRightsGuard(env.DB,member)],`Withdrew the unapproved request; every approval so far is void and a resubmission needs fresh approval: ${text(p.reason,'Withdrawal reason',1000)}`)
 }
 if(type==='shipping.select' || type==='shipping.quote') {
  if(order.status!=='draft')fail('SHIPPING_LOCKED','Delivery changes require a new reviewed draft.')
  const selected=(await orderBuyingProfile(env.DB,actor,await account(env.DB,actor,order.accountId),order)).selected,context={currency:order.currency??'AUD',account:selected,lines:order.lines,shipTo:order.shipTo,quotes:order.freightQuotes}
  if(type==='shipping.quote') {
   const quoted=await freightQuote(env,actor,context,p)
   return save(env,actor,{...order,delivery:undefined,totalCents:deliveryTotal(order.lines),freightQuotes:[...(order.freightQuotes??[]),quoted]},'shipping.quoted',[],`Merchant freight quote: ${quoted.cents} USD cents; ${quoted.reason}`)
  }
  const delivery=await selectDelivery(env,context,p)
  return save(env,actor,{...order,delivery,totalCents:deliveryTotal(order.lines,delivery)},'shipping.selected',[],'Selected delivery for review; buyer acceptance is still required at submission.')
 }
 if(type==='order.submit'||placing) {
  if(placing&&order.status!=='draft') {
   if(!order.checkout||order.checkout.reviewRevision!==p.revision||order.submittedBy!==actor.id)fail('CHECKOUT_CHANGED','Review the current order before placing it.')
   return reserveCheckout(env,actor,order)
  }
  if(order.campaign)await (await import('./campaigns')).campaignRecipient(env,actor,order.campaign.deliveryId)
  if(order.status!=='draft') return order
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
  await assertCurrentPricing(env,actor,selected,order,true)
  const prebookGuards=await prebookAdmission(env,selected,order,true)
  const stale=staleStock(order,await freshnessLimit(env.DB),await now())
  if(stale) fail('STOCK_STALE',stale)
  await admitCredit(env,order)
  if(order.delivery && (['owner','admin'].includes(actor.role)||actor.staff))fail('BUYER_REQUIRED','The account buyer must accept the final delivery before ordering.',403)
  // REP-001: a rep prepares for the buyer's approval. Where the account has a signed-in buyer, that buyer submits, so the company's own limits and approvers apply and a rep cannot stand in for them.
  if(actor.staff&&await activeBuyerExists(env.DB,order.accountId))fail('BUYER_REQUIRED','This account has a buyer. Your prepared order waits for the buyer to review and submit it under the company’s own approval policy.',403)
  const delivery=await acceptDelivery(env,actor,{currency:order.currency??'AUD',account:selected,lines:order.lines,shipTo:order.shipTo,quotes:order.freightQuotes},order.delivery,p.deliveryAcknowledged)
  const at=(await now()).toISOString(),release=await purchaseRelease(env.DB,actor,order,p.release,at),terms=await termsAtSubmission(env,actor,selected,order.id,p.termsAcceptance,at)
  const submission=await companySubmission(env,actor,{...order,delivery,totalCents:deliveryTotal(order.lines,delivery),status:'submitted',submittedBy:actor.id,...(release.poRelease?{poRelease:release.poRelease}:{}),...(terms.acceptance?{termsAcceptance:terms.acceptance}:{})})
  if(p.expectCompanyApproval===true&&!submission.waiting)fail('CHECKOUT_APPROVAL_CHANGED','Company approval is no longer required. Review the available checkout options again.')
  const guards=[...prebookGuards,submission.guard,...(submission.routeGuard?[submission.routeGuard]:[]),activeAccountGuard(env.DB,selected),shippingGuard(env.DB,delivery),release.guard,terms.guard,...terms.statements]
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
  const revision=await revisedOrder(env,actor,order,p)
  return save(env,actor,revision.order,'order.revised',revision.guards,revision.reason,revision.changes)
 }
 if(type==='order.attach') {
  if(order.status!=='draft') fail('DOCUMENT_LOCKED','Attach the PO document before the order is submitted.')
  const document=await readDocument(p),{contentBase64,...meta}=document
  return save(env,actor,{...order,document:{...meta,uploadedBy:actor.id,uploadedAt:(await now()).toISOString()}},'order.document-attached',[documentStatement(env,order.id,document)])
 }
 requireSupplier(actor)
 if(type==='order.stock-exception') {
  // STK-002: a supplier's recorded decision to accept this draft's stock observation past the freshness limit.
  if(order.status!=='draft') fail('STOCK_EXCEPTION','Record a stock exception on a draft before it is submitted.')
  const reason=text(p.reason,'Exception reason',240)
  return save(env,actor,{...order,stockException:{by:actor.id,at:(await now()).toISOString(),reason}},'order.stock-exception',[],`Supplier accepted stock observed ${order.preparedAt} past the freshness limit: ${reason}`)
 }
 if(order.prebookRelease?.restored&&type==='order.approve')fail('RESTORED','Restored seasonal releases cannot initiate stock effects.')
 if(order.pierOrigin!==await pierOrigin(env)) fail('PIER_CHANGED','Reconnect the original Pier installation before reserving or reconciling this order.')
 if(type==='order.approve') {
  await linkedReplacementGuard(env,actor,order)
  if(order.fromSubstitution) {
   const original=await readOrder(env.DB,actor,order.fromSubstitution.orderId),offer=original.substitutions?.find(offer=>offer.number===order.fromSubstitution!.number)
   if(original.status!=='cancelled'||!original.release?.confirmedAt||offer?.status!=='accepted'||offer.replacementId!==order.id)fail('SUBSTITUTION_RELEASE','Confirm the original stock release before reserving the accepted replacement.')
  }
  if(order.status==='approved'||order.status==='shortfall') return order
  if(order.checkout&&order.status==='reserving')return reserveCheckout(env,actor,order)
  if(order.prebookRelease)await prebookWarehouseAdmission(env,await account(env.DB,actor,order.accountId))
  if(order.status==='submitted') {
   const selected=(await orderBuyingProfile(env.DB,actor,await account(env.DB,actor,order.accountId),order)).selected
   requireActiveAccount(selected)
   if(selected.revision!==order.accountRevision&&!order.prebookRelease) fail('PRICE_CHANGED','The account changed. Prepare and submit a new draft before approval.')
   if(!order.prebookRelease)await assertCurrentPricing(env,actor,selected,order)
   const prebookGuards=await prebookAdmission(env,selected,order,false)
   const approvedAt=(await now()).toISOString(), commissions=order.prebookRelease?await prebookCommission(env.DB,order):await commissionSnapshot(env.DB,selected,order,approvedAt)
   order=await save(env,actor,{...order,status:order.prebook?'approved':'reserving',approvedBy:actor.id,approvedAt},'order.approved',[...prebookGuards,activeAccountGuard(env.DB,selected),commissions.guard,env.DB.prepare('INSERT INTO bw_order_commissions(order_id,value_json) VALUES(?,?)').bind(order.id,JSON.stringify(commissions.snapshot))])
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
 if(type==='order.cancel') {
  // STK-004: cancelling an allocated, unshipped order asks Pier to release its stock; only Pier's acknowledgment clears it.
  if(order.status==='cancelled') return order
  if(order.status==='approved'||order.status==='shortfall') {
   const reason=text(p.reason,'Cancellation reason',160)
   const upstream=await pierOrder(env,order)
   if(upstream.lines.some((l:any)=>decimal(l.dispatched)>0n)) fail('SHIPPED','Pier has dispatched units on this order. Shipped units cannot be cancelled; return them instead.')
   const held=upstream.lines.filter((l:any)=>decimal(l.reserved)>0n).map((l:any)=>({itemId:l.itemId,quantity:l.reserved}))
   order=await save(env,actor,{...order,status:'releasing',release:{reason,requestedBy:actor.id,requestedAt:(await now()).toISOString(),held}},'order.release-requested')
  }
  if(order.status!=='releasing') fail('CANCEL','Only an approved or short order holding Pier stock can be cancelled here.')
  return recordRelease(env,actor,order,await releaseOrder(env,order))
 }
 fail('NOT_FOUND','Unknown order command.',404)
}

async function prepareOrder(env:Bindings,actor:Actor,p:any,context?:Awaited<ReturnType<typeof reviewReorder>>,plan?:SellThroughAcceptance,basis?:{accountRevision:string;currency:string}) {
  const base=context?.selected ?? await account(env.DB,actor,text(p.accountId,'Account'))
  const profile=await resolveBuyingProfile(env.DB,actor,base,p.profileId??base.buyingProfile?.id),selected=profile.selected
  requireActiveAccount(selected)
  if(basis&&basis.accountRevision!==base.revision)fail('CHANGED','The account revision changed. Refresh before preparing a draft.')
  if(basis&&basis.currency!==(selected.value.currency??'USD'))fail('CURRENCY','The requested currency differs from the current price book.',400)
  if(plan&&(selected.revision!==plan.review.accountRevision||JSON.stringify(selected.buyingProfile)!==JSON.stringify(plan.review.buyingProfile)))fail('SELLTHROUGH_CHANGED','The account changed; review the plan again.')
  const campaign=await (await import('./campaigns')).campaignOrder(env,actor,p)
  const sheet=p.lineSheetId===undefined?undefined:await (await import('./line-sheets')).sheetForOrder(env,actor,p,selected)
  const entryGuard=await deltaEntryGuard(env.DB,selected.id)
  const member=await requireCompanyRight(env.DB,actor,selected.id,'purchaser')
  if(!Array.isArray(p.lines)||!p.lines.length||p.lines.length>100) fail('LINES','Choose between one and 100 lines.',400)
  if(p.lines.some((line:any)=>line.profileId!==undefined&&line.profileId!==(selected.buyingProfile?.id??'')||line.brandId!==undefined&&line.brandId!==selected.buyingProfile?.brandId))fail('SELLER_MIX','Every cart line must belong to its selected buying profile.')
  const available=context?.available ?? await catalogue(env,selected)
  const today=supplierDate(await now()),unpromoted=await withVariantAttributes(env.DB,prepareLines(p.lines,available.items,today,!p.prebook).map((line,index)=>({...line,...buyerSku(p.lines[index]),...lineWindow(p.lines[index],today)}))),details=purchaseDetails(p,today)
  const lines=applyPromotions(unpromoted,(await promotionSettings(env.DB)).offers,selected.id,today)
  const totalCents=lines.reduce((sum,line)=>sum+line.lineCents!,0)
  if(!Number.isSafeInteger(totalCents)) fail('MONEY','Order total is outside the supported exact-cent range.',400)
  const prebook=await preparePrebook(env,selected,p.prebook,lines,totalCents)
  if(plan&&totalCents!==plan.totalCents)fail('SELLTHROUGH_CHANGED','Current pricing changed; review the plan again.')
  if(totalCents<selected.value.minimumCents) fail('MINIMUM','The order is below this customer’s minimum order value.')
  // Preparing from a draft replaces it: the old draft is marked superseded by this one, so it leaves Drafts and is never offered again.
  const replaced=p.replaces===undefined?undefined:await readOrder(env.DB,actor,text(p.replaces,'Replaced draft',100))
  if(replaced) {
   requirePerson(actor)
   if((replaced.buyingProfile?.id??'')!==(selected.buyingProfile?.id??''))fail('SELLER_MIX','A cart cannot mix buying profiles or sellers. Start a separate cart.')
   if(replaced.accountId!==selected.id) fail('REPLACES','A draft can only be replaced by an order for the same trade account.',400)
   if(!['draft','awaiting-company-approval'].includes(replaced.status)) fail('REPLACES','This draft was already submitted or replaced. Refresh your orders.')
  }
  // ACC-003: the chosen (or default) bill-to and ship-to are copied whole; later location edits never reach this order.
  const billTo=await locationSnapshot(env.DB,selected,'bill-to',p.billToId),shipTo=await locationSnapshot(env.DB,selected,'ship-to',p.shipToId)
  await requireCompanyRight(env.DB,actor,selected.id,'purchaser',shipTo?.id)
  if(member&&member.locations!=='all'&&!shipTo)fail('FORBIDDEN','Choose one of your permitted ship-to locations.',403)
  const id=await nextNumber(env.DB),revision=crypto.randomUUID()
  const policy=await creditPolicy(env.DB,selected.id)
  const order:Order={...(campaign?{campaign}:{}),creditPolicySnapshot:creditSignature(policy),...(prebook?{prebook,season:prebook.season.name}:{}),usdConversion:conversionSnapshot(selected,await now()),...(plan?{sellThrough:(({guards,...saved})=>saved)(plan)}:{}),...(selected.buyingProfile?{buyingProfile:selected.buyingProfile}:{}),id,accountId:selected.id,accountRevision:selected.revision,customerName:selected.value.name,pierCustomerId:selected.value.pierCustomerId,pierOrigin:(await pierOrigin(env))!,reference:p.reference?text(p.reference,'Customer reference',100):'',...details,...(replaced?.document?{document:replaced.document}:{}),...(p.deliveryLocation?{deliveryLocation:text(p.deliveryLocation,'Delivery location',240)}:{}),...(billTo?{billTo}:{}),...(shipTo?{shipTo}:{}),...(context?{reorderedFrom:context.review.orderId,reorderReview:{fingerprint:context.review.fingerprint,acknowledgedBy:actor.id,acknowledgedAt:(await now()).toISOString(),differences:context.review}}:{}),lines,totalCents,...(selected.value.priceDisplay?{priceDisplay:selected.value.priceDisplay}:{}),...(sheet?{lineSheet:{id:sheet.id,revision:sheet.revision},season:sheet.season}:{}),currency:available.currency,termsDays:policy?.termsDays??selected.value.termsDays,status:'draft',...(replaced?{replaces:replaced.id}:{}),preparedBy:actorLabel(actor),...(supplier(actor)&&!actor.agent?{preparedAs:(actor.staff?.role??actor.role) as NonNullable<Order['preparedAs']>}:{}),preparedAt:(await now()).toISOString(),revision}
  const retired=crypto.randomUUID()
  const supersede=replaced?[env.DB.prepare('UPDATE bw_orders SET value_json=?,revision=? WHERE id=? AND revision=?').bind(JSON.stringify({...replaced,status:'superseded',supersededBy:id,revision:retired}),retired,replaced.id,replaced.revision),changed(env.DB),audit(env.DB,actor,replaced.id,'order.superseded',{accountId:selected.id,orderId:replaced.id,revision:retired,source:'order.prepare',reason:`Replaced by newly reviewed draft ${id}.`}),env.DB.prepare('UPDATE bw_approval_notices SET closed_at=?,closed_reason=? WHERE order_id=? AND closed_at IS NULL').bind(new Date().toISOString(),`Superseded by revised request ${id}; it needs fresh approval at every step.`,replaced.id)]:[]
  await commit(env.DB,actor,[...(plan?.guards??[]),profile.guard,entryGuard,companyRightsGuard(env.DB,member),activeAccountGuard(env.DB,selected),...(sheet?[env.DB.prepare("INSERT INTO bw_guard(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM bw_line_sheets WHERE id=? AND revision=? AND json_extract(value_json,'$.state')='published') THEN 1 ELSE 0 END").bind(sheet.id,sheet.revision)]:[]),env.DB.prepare('INSERT INTO bw_orders VALUES(?,?,?,?)').bind(id,selected.id,JSON.stringify(order),revision),audit(env.DB,actor,id,'order.prepared',{accountId:selected.id,orderId:id,revision,source:context?'order.reorder':'order.prepare',reason:context?`Prepared from acknowledged comparison of ${context.review.orderId}.`:'Prepared a current-price draft; no stock reserved.'}),...(replaced?.document?[carryDocument(env,replaced.id,id)]:[]),...(plan?[audit(env.DB,actor,id,'sellthrough.accepted',{accountId:selected.id,orderId:id,revision,source:'order.sellthrough',reason:'Buyer explicitly authorized a POS export and accepted its exact dated arithmetic and edited quantities; one draft, zero contacts and no stock effect.'})]:[]),...supersede])
  return order
}
