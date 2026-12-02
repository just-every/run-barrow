import { orderNoticeStatements } from './order-notices'
import type { Bindings } from '../auth.server'
import { audit, changed, commit } from './access'
import { account } from './accounts'
import { activeAccountGuard, requireActiveAccount } from './account-profile'
import { companyRightsGuard, requireCompanyRight } from './company-policy'
import { confirmationStatements } from './confirmations'
import { creditAuthority } from './credit-access'
import { creditBasis } from './credit-basis'
import { creditRecords, financialGuard } from './credit-ledger'
import type { CreditLine,CreditNote } from './credit-model'
import { commissionSources } from './commission-source'
import { now } from './clock'
import { fail, integer, requirePerson, text, type Actor, type Order } from './model'
import { nextNumber, readOrder } from './orders'
import { deltaEntryGuard } from './imports/delta-entry'
import { decimal, format, pierOrigin, pierState } from './pier'
import { calendarDate, reportZone } from './report-zone'

type Inspection = { acceptedQuantity: number; reason: string; by: string; at: string; revision: string }
type Receipt = { returnId: string; quantity: number; baseQuantity: string; by: string; at: string; inspection?: Inspection }
type Event = { action: string; by: string; at: string; reason: string; revision: string }
type Replacement = {
 revision: string; quantity: number; totalCents: 0; reason: string; by: string; at: string;
 resolution?: { orderId: string; by: string; at: string }
}
export type ReturnClaim = {
 id: string; accountId: string; orderId: string; orderRevision: string; line: number; currency: Order['currency'];
 basis: Order['lines'][number]; original: unknown; pierOrigin: string; pierOrderId: string;
 quantity: number; reason: string; condition: string; createdBy: string; createdAt: string;
 decision?: { quantity: number; instructions: string; reason: string; by: string; at: string; requestRevision: string };
 receipts: Receipt[]; history: Event[]; revision: string; restored?: boolean; replacement?: Replacement
}
export const returnClaimCommands = ['return.request','return.revise','return.decide','return.reconcile','return.inspect','return.offer-replacement','return.accept-replacement']
const buyerCanAct = (actor: Actor) => !!actor.company?.rights.some(right=>right==='purchaser'||right==='approver')
const reviewer = (actor: Actor) => !actor.agent && !actor.staff && ['owner','admin'].includes(actor.role)
function review(actor: Actor) { if (!reviewer(actor)) fail('FORBIDDEN','A signed-in owner or admin must review returns. Functional return authority is not enabled.',403) }
export async function returnRecords(db: D1Database, orderId?: string): Promise<ReturnClaim[]> {
 const query='SELECT id,account_id,order_id,value_json,revision FROM bw_return_claims'
 const statement=orderId===undefined?db.prepare(query+' ORDER BY id'):db.prepare(query+' WHERE order_id=? ORDER BY id').bind(orderId)
 const rows=await statement.all<{id:string;account_id:string;order_id:string;value_json:string;revision:string}>()
 return rows.results.map(row=>({...JSON.parse(row.value_json),id:row.id,accountId:row.account_id,orderId:row.order_id,revision:row.revision}))
}
async function returnEpoch(db: D1Database) {
 return (await db.prepare('SELECT revision FROM bw_return_claim_epoch WHERE id=1').first<{revision:number}>())!.revision
}
// Until the approved units are fully matched, a receipt for the same item cannot establish a separate return.
function creditOverlaps(claim: ReturnClaim, receiptId: string, lines: CreditLine[]) {
 if(!lines.some(line=>line.basis.itemId===claim.basis.itemId))return false
 return claim.receipts.some(receipt=>receipt.returnId===receiptId)
  || claim.receipts.reduce((sum,receipt)=>sum+receipt.quantity,0)<(claim.decision?.quantity??0)
}
export async function returnCreditGuard(db: D1Database, order: Order, receiptId: string, lines: CreditLine[]) {
 const epoch=await returnEpoch(db),claims=await returnRecords(db,order.id)
 if(claims.some(claim=>claim.accountId===order.accountId&&claim.replacement?.resolution&&creditOverlaps(claim,receiptId,lines)))
  fail('RETURN_REPLACED','An accepted replacement covers this return or is still awaiting receipt matching for the same item.',409)
 return db.prepare('INSERT INTO bw_guard(value) SELECT CASE WHEN (SELECT revision FROM bw_return_claim_epoch WHERE id=1)=? THEN 1 ELSE 0 END').bind(epoch)
}
export const erasedAccount = (db:D1Database,accountId:string) => db.prepare("SELECT 1 FROM bw_account_erasure_journal WHERE account_id=? AND json_extract(receipt_json,'$.mode')='erase' LIMIT 1").bind(accountId).first()
export async function returnClaimForOrder(db: D1Database, order: Pick<Order,'id'|'accountId'>, id: string): Promise<ReturnClaim> {
 const row=await db.prepare('SELECT id,account_id,order_id,value_json,revision FROM bw_return_claims WHERE order_id=? AND account_id=? AND id=?').bind(order.id,order.accountId,id).first<{id:string;account_id:string;order_id:string;value_json:string;revision:string}>()
 if(!row)fail('NOT_FOUND','Return claim not found.',404)
 return {...JSON.parse(row.value_json),id:row.id,accountId:row.account_id,orderId:row.order_id,revision:row.revision}
}
export function returnClaimReceipt(claim: ReturnClaim, returnId: string) {
 const receipt=claim.receipts.find(row=>row.returnId===returnId)
 if(!receipt)fail('RETURN_RECEIPT','Match this Pier receipt to the claim first.',409)
 return receipt
}
export const legacyReturnCredit = (credit: CreditNote, returnId: string) =>
 (credit.kind??'return')==='return' && !credit.returnClaimId && credit.returnId===returnId

export const matchedReturnQuery = `SELECT 1 FROM bw_return_claims AS claim, json_each(claim.value_json,'$.receipts') AS receipt
 WHERE claim.order_id=? AND claim.account_id=? AND json_extract(receipt.value,'$.returnId')=?`

export function returnInvoiceMatches(order: Order, claim: ReturnClaim) {
 return !!order.invoice && ['approved','cancelled'].includes(order.status)
  && claim.accountId===order.accountId && claim.currency===(order.currency??'AUD')
  && JSON.stringify(claim.basis)===JSON.stringify(order.lines[claim.line-1])
}

const units = (claim: Pick<ReturnClaim,'basis'>, quantity: number) => {
 const base=decimal(claim.basis.baseQuantity??String(claim.basis.quantity))*BigInt(quantity)
 if(base%BigInt(claim.basis.quantity))fail('RETURN_UNITS','Choose selling units that map exactly to the accepted physical units.',400)
 return base/BigInt(claim.basis.quantity)
}
async function source(env: Bindings, order: Order) {
 const [state,origin]=await Promise.all([pierState(env),pierOrigin(env)])
 const sources=commissionSources(order,state,origin)
 return {state,origin,sources}
}
export async function returnObservation(env: Bindings, order: Order, claim: ReturnClaim) {
 try {
  const evidence=await source(env,order),linked=evidence.sources.get(claim.basis.itemId)
  if(!linked || claim.pierOrigin!==evidence.origin || claim.pierOrderId!==order.pierOrderId)throw Error('Source changed')
  if(new Set(claim.receipts.map(row=>row.returnId)).size!==claim.receipts.length)throw Error('Duplicate receipt allocation')
  for(const entry of claim.receipts) {
   const received=evidence.state.returns.find((row:any)=>row.id===entry.returnId)
   if(!received || !linked.returnIds.includes(entry.returnId) || decimal(received.quantity)<decimal(entry.baseQuantity))throw Error('Receipt unavailable')
  }
  const quantity=claim.receipts.reduce((sum,entry)=>sum+entry.quantity,0)
  return {available:true,quantity,reason:quantity?'Connected Pier receipts verified.':'Awaiting physical receipt in the connected Pier installation.'}
 } catch { return {available:false,quantity:0,reason:'Connected return evidence is unavailable or does not reconcile.'} }
}
async function proposal(env: Bindings, order: Order, claim: ReturnClaim, evidence: Awaited<ReturnType<typeof returnObservation>>, claims: ReturnClaim[], credits: CreditNote[]) {
 if(claim.replacement?.resolution || !evidence.available || !claim.decision?.quantity || evidence.quantity!==claim.decision.quantity || claim.receipts.some(row=>row.inspection))return null
 try {
  const previous=[...credits],lines=[]
  for(const receipt of claim.receipts) {
   if(previous.some(note=>(note.kind??'return')==='return'&&note.returnId===receipt.returnId))return null
   const basis=await creditBasis(env,order,{returnId:receipt.returnId,lines:[{line:claim.line,quantity:receipt.quantity}]},previous)
   if(claims.some(row=>row.replacement?.resolution&&creditOverlaps(row,receipt.returnId,basis.lines)))return null
   lines.push({returnId:receipt.returnId,quantity:receipt.quantity,amountCents:basis.amountCents})
   previous.push({orderId:order.id,kind:'return',lines:basis.lines} as any)
  }
  return {currency:claim.currency,amountCents:lines.reduce((sum,line)=>sum+line.amountCents,0),lines,note:'Proposal only. Inspection and a separate authorized credit decision are still required. No credit, refund or stock command has been issued.'}
 } catch { return null }
}
export function visibleReplacement(value: Replacement | undefined, actor: Actor) {
 if(!value || reviewer(actor))return value
 return {...value,by:'supplier',resolution:value.resolution?{...value.resolution,by:value.resolution.by===actor.id?actor.id:'company buyer'}:undefined}
}

async function receiptCredit(env: Bindings, actor: Actor, order: Order, claim: ReturnClaim, receipt: Receipt, available: boolean, credits: CreditNote[], claims: ReturnClaim[]) {
 const note=credits.find(row=>row.returnClaimId===claim.id&&row.returnId===receipt.returnId)
 const credit=note?{id:note.id,amountCents:note.amountCents,quantity:note.lines[0].quantity,currency:note.currency,createdAt:note.createdAt}:null
 const creditedSeparately=credits.some(row=>legacyReturnCredit(row,receipt.returnId))
 let proposedCents:number|null=null,canIssue=false
 if(!credit&&!creditedSeparately&&!claim.restored&&available&&receipt.inspection?.acceptedQuantity&&returnInvoiceMatches(order,claim)) {
  try {
   const basis=await creditBasis(env,order,{returnId:receipt.returnId,lines:[{line:claim.line,quantity:receipt.inspection.acceptedQuantity}]},credits)
   if(claims.some(row=>row.replacement?.resolution&&creditOverlaps(row,receipt.returnId,basis.lines)))fail('RETURN_REPLACED','An accepted replacement covers this return.',409)
   proposedCents=basis.amountCents
   creditAuthority(actor,claim.accountId,proposedCents,claim.currency??'AUD')
   canIssue=true
  } catch { /* An unavailable basis or insufficient finance authority leaves issuance disabled. */ }
 }
 const visible=reviewer(actor)?receipt:{...receipt,by:'supplier',inspection:receipt.inspection?{...receipt.inspection,by:'supplier'}:undefined}
 return {...visible,...(receipt.inspection||credit||creditedSeparately?{credit,creditedSeparately,proposedCents,canIssue}:{})}
}
export async function readReturnClaims(env: Bindings, actor: Actor, orderId: string) {
 requirePerson(actor)
 if(actor.staff&&actor.staff.role!=='finance')review(actor)
 const order=await readOrder(env.DB,actor,orderId),claims=(await returnRecords(env.DB,order.id)).filter(row=>row.accountId===order.accountId)
 const active=!(await erasedAccount(env.DB,order.accountId))
 const credits=claims.length?(await creditRecords(env.DB)).credits:[]
 const people=reviewer(actor)?Object.fromEntries((await env.DB.prepare('SELECT id,display_name FROM oa_operators').all<{id:string;display_name:string}>()).results.map(row=>[row.id,row.display_name])):{}
 const shown=await Promise.all(claims.map(async claim=>{
  const evidence=await returnObservation(env,order,claim),creditProposal=await proposal(env,order,claim,evidence,claims,credits)
  const receipts=await Promise.all(claim.receipts.map(receipt=>receiptCredit(env,actor,order,claim,receipt,active&&evidence.available,credits,claims)))
  const disputedQuantity=claim.decision?claim.quantity-claim.decision.quantity:0
  const inspectionRejectedQuantity=claim.receipts.reduce((sum,row)=>sum+(row.inspection?row.quantity-row.inspection.acceptedQuantity:0),0)
  const tasks=(await env.DB.prepare("SELECT value_json,revision FROM bw_followups WHERE account_id=? AND id IN (?,?,?) ORDER BY id").bind(order.accountId,`return:${claim.id}`,`return-dispute:${claim.id}`,`return-replacement:${claim.id}`).all<{value_json:string;revision:string}>()).results.map(row=>({...JSON.parse(row.value_json),revision:row.revision}))
  const disputeOpen=tasks.some(row=>row.id===`return-dispute:${claim.id}`&&row.status==='open')
  const inspectionReviewOpen=inspectionRejectedQuantity>0&&tasks.some(row=>row.id===`return:${claim.id}`&&row.status==='open')
  const visible=reviewer(actor)?claim:{...claim,history:claim.history.map(event=>({...event,by:event.by===actor.id?actor.id:event.action==='return.accept-replacement'?'company buyer':'supplier'})),createdBy:claim.createdBy===actor.id?actor.id:'company buyer',decision:claim.decision?{...claim.decision,by:'supplier'}:undefined}
  return {...visible,replacement:visibleReplacement(claim.replacement,actor),receipts,evidence,creditProposal,disputedQuantity,disputeOpen,inspectionRejectedQuantity,inspectionReviewOpen,tasks:reviewer(actor)?tasks:[]}
 }))
 return {orderId,shipTo:order.shipTo,deliveryLocation:order.deliveryLocation,canReview:reviewer(actor),canRequest:active&&(reviewer(actor)||buyerCanAct(actor)),canAcceptReplacement:active&&buyerCanAct(actor),claims:shown,people}
}

async function replacementOrder(db: D1Database, claim: ReturnClaim, original: Order, accountRevision: string, buyer: Actor): Promise<Order> {
 const offer=claim.replacement!,quantity=offer.quantity
 const {sku,name,itemId,unit,baseUnit,conversion,packContents,buyerSku,style,color,size}=claim.basis
 return {
  id:await nextNumber(db),accountId:claim.accountId,accountRevision,customerName:original.customerName,
  reference:`Replacement for ${original.id} · line ${claim.line}`,
  fromReturn:{claimId:claim.id,orderId:original.id,line:claim.line,offerRevision:offer.revision},
  lines:[{sku,name,itemId,unit,baseUnit,conversion,packContents,buyerSku,style,color,size,quantity,baseQuantity:format(units(claim,quantity)),minQty:1,unitCents:0,lineCents:0}],
  buyingProfile:original.buyingProfile,
  currency:claim.currency,totalCents:offer.totalCents,termsDays:original.termsDays,shipTo:original.shipTo,billTo:original.billTo,deliveryLocation:original.deliveryLocation,
  pierCustomerId:original.pierCustomerId,pierOrigin:claim.pierOrigin,status:'submitted',
  preparedBy:offer.by,preparedAt:offer.at,submittedBy:buyer.id,revision:crypto.randomUUID(),
 }
}

export async function returnClaimCommand(env: Bindings, actor: Actor, type: string, p: any) {
 requirePerson(actor)
 if(actor.staff)review(actor)
 if(!returnClaimCommands.includes(type))fail('COMMAND','Unknown return command.',400)
 const epoch=await returnEpoch(env.DB)
 const all=await returnRecords(env.DB),before=type==='return.request'?undefined:all.find(row=>row.id===p.id)
 if(type!=='return.request'&&!before)fail('NOT_FOUND','Return claim not found.',404)
 const order=await readOrder(env.DB,actor,before?.orderId??text(p.orderId,'Original order'))
 if(before&&before.accountId!==order.accountId)fail('NOT_FOUND','Return claim not found.',404)
 const accepted=order.approvedBy||order.checkout&&order.approvedAt&&order.submittedBy
 if(!order.invoice || !order.pierOrderId || !order.pierOrigin || !accepted)fail('RETURN_ORDER','Use an originally accepted and invoiced order.',409)
 if(before?.restored)fail('RETURN_RESTORED','Restored return records are history only; reconcile their authority with the supplier separately.',409)
 if(await erasedAccount(env.DB,order.accountId))fail('RETURN_ERASED','Erased account return records are history only.',409)
 const readClaim=async(id:string)=>(await readReturnClaims(env,actor,order.id)).claims.find(row=>row.id===id)
 const accepting=type==='return.accept-replacement'
 const membership=accepting?await requireCompanyRight(env.DB,actor,order.accountId,'purchasing',order.shipTo?.id):null
 if(accepting) {
  if(!membership)fail('BUYER_REQUIRED','A signed-in company buyer must accept the replacement.',403)
  if(p.acknowledged!==true || !before?.replacement || p.offerRevision!==before.replacement.revision)fail('REPLACEMENT_OFFER','Review and accept the recorded replacement offer.',409)
  if(before.replacement.resolution)return readClaim(before.id)
 }
 if(before&&before.revision!==p.revision)fail('REVISION','The return case changed. Reload before continuing.',409)
 const accountRow=await account(env.DB,actor,order.accountId)
 const guards=[env.DB.prepare('UPDATE bw_return_claim_epoch SET revision=revision+1 WHERE id=1 AND revision=?').bind(epoch),changed(env.DB),env.DB.prepare('INSERT INTO bw_guard(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM bw_orders WHERE id=? AND revision=?) THEN 1 ELSE 0 END').bind(order.id,order.revision),env.DB.prepare('INSERT INTO bw_guard(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM bw_accounts WHERE id=? AND revision=?) THEN 1 ELSE 0 END').bind(accountRow.id,accountRow.revision)]
 const at=(await now()).toISOString(),revision=crypto.randomUUID()
 let claim:ReturnClaim,linkedOrder:Order|undefined
 if(type==='return.offer-replacement'||accepting) {
  if(!accepting)review(actor)
  claim={...before!,revision}
  const quantity=claim.decision?.quantity
  if(!quantity)fail('RETURN_APPROVAL','Authorize return units before offering a replacement.',409)
  if(order.status!=='approved')fail('RETURN_ORDER','The original order must remain approved.',409)
  requireActiveAccount(accountRow)
  guards.push(activeAccountGuard(env.DB,accountRow))
  if(accountRow.value.pierCustomerId!==order.pierCustomerId)fail('PIER_CHANGED','Restore the original Pier customer link before offering or accepting a replacement.',409)
  guards.push(...await financialGuard(env.DB))
  const {credits}=await creditRecords(env.DB)
  if(credits.some(note=>note.orderId===order.id&&(note.kind??'return')==='return'&&creditOverlaps(claim,note.returnId,note.lines)))
   fail('RETURN_CREDITED','A return credit already covers these units or needs to be distinguished by receipt before a replacement can proceed.',409)
  if(accepting) {
   const offer=claim.replacement!
   guards.push(companyRightsGuard(env.DB,membership),await deltaEntryGuard(env.DB,order.accountId))
   linkedOrder=await replacementOrder(env.DB,claim,order,accountRow.revision,actor)
   claim.replacement={...offer,resolution:{orderId:linkedOrder.id,by:actor.id,at}}
  } else {
   if(claim.replacement)fail('REPLACEMENT_OFFER','This return already has an exact replacement offer.',409)
   claim.replacement={revision,quantity,totalCents:0,reason:text(p.reason,'Replacement reason',2000),by:actor.id,at}
  }
 } else if(type==='return.request'||type==='return.revise') {
  if(!reviewer(actor))await requireCompanyRight(env.DB,actor,order.accountId,'purchasing',order.shipTo?.id)
  if(before?.decision)fail('RETURN_DECIDED','A decided return preserves its original request.',409)
  const line=before?.line??integer(p.line,'Original line',1,order.lines.length),basis=order.lines[line-1],quantity=integer(p.quantity,'Requested units',1,basis.quantity)
  if(all.filter(row=>row.orderId===order.id&&row.line===line&&row.id!==before?.id).reduce((sum,row)=>sum+row.quantity,0)+quantity>basis.quantity)fail('RETURN_LIMIT','Requested quantities across cases exceed the original line.',409)
  claim={...(before??{}),id:before?.id??crypto.randomUUID(),accountId:order.accountId,orderId:order.id,orderRevision:order.revision,line,currency:order.currency??'AUD',basis,original:basis.substitutedFrom??order.fromSubstitution??null,pierOrigin:order.pierOrigin,pierOrderId:order.pierOrderId,quantity,reason:text(p.reason,'Return reason',2000),condition:text(p.condition,'Condition',2000),createdBy:before?.createdBy??actor.id,createdAt:before?.createdAt??at,receipts:[],history:before?.history??[],revision}
  // A return request records a claim, never a stock receipt or financial entitlement.
  const requested=units(claim,quantity)
  let available:Awaited<ReturnType<typeof source>>
  try{available=await source(env,order)}catch{fail('RETURN_SOURCE','Current dispatched quantities are unavailable; no return entitlement is inferred.',409)}
  const used=all.filter(row=>row.orderId===order.id&&row.basis.itemId===basis.itemId&&row.id!==before?.id).reduce((sum,row)=>sum+units(row,row.quantity),0n)
  if(used+requested>(available.sources.get(basis.itemId)?.dispatched??0n))fail('RETURN_LIMIT','Requested physical units exceed the connected order’s dispatched quantity.',409)
 } else {
  review(actor);claim={...before!,revision}
  if(type==='return.decide') {
   if(claim.decision)fail('RETURN_DECIDED','This request already has an attributed decision.',409)
   if(p.orderRevision!==order.revision || claim.orderRevision!==order.revision)fail('REVISION','The original order changed. Review its current accepted basis before deciding.',409)
   claim.decision={quantity:integer(p.quantity,'Approved units',0,claim.quantity),instructions:text(p.instructions,'Return instructions',2000),reason:text(p.reason,'Decision reason',2000),by:actor.id,at,requestRevision:before!.revision}
  } else if(type==='return.inspect') {
   const receipt=returnClaimReceipt(claim,text(p.returnId,'Physical return receipt'))
   if(receipt.inspection)fail('RETURN_INSPECTED','This matched receipt already has a recorded inspection.',409)
   if(!(await returnObservation(env,order,claim)).available)fail('RETURN_SOURCE','The matched Pier receipt must still reconcile before recording an inspection.',409)
   const acceptedQuantity=integer(p.acceptedQuantity,'Units accepted for credit',0,receipt.quantity)
   units(claim,acceptedQuantity)
   const inspection={acceptedQuantity,reason:text(p.reason,'Inspection finding',2000),by:actor.id,at,revision}
   claim.receipts=claim.receipts.map(row=>row===receipt?{...row,inspection}:row)
  } else {
   if(!claim.decision?.quantity)fail('RETURN_APPROVAL','Approve quantities before matching physical receipts.',409)
   const entries:unknown=p.receipts
   if(!Array.isArray(entries)||!entries.length)fail('INPUT','Choose distinct physical receipts.',400)
   const allocations=entries.map(row=>({returnId:text(row?.returnId,'Physical return receipt'),quantity:row.quantity}))
   if(new Set(allocations.map(row=>row.returnId)).size!==allocations.length)fail('INPUT','Choose distinct physical receipts.',400)
   let evidence:Awaited<ReturnType<typeof source>>
   try{evidence=await source(env,order)}catch{fail('RETURN_SOURCE','Connected return evidence is unavailable; the claim remains unresolved.',409)}
   const linked=evidence.sources.get(claim.basis.itemId)
   if(claim.pierOrigin!==evidence.origin || !linked)fail('RETURN_SOURCE','The connected source does not match the original order.',409)
   const additions:Receipt[]=[]
   for(const entry of allocations) {
    const {returnId}=entry,quantity=integer(entry.quantity,'Received selling units',1,claim.decision.quantity),base=units(claim,quantity)
    const existing=claim.receipts.find(row=>row.returnId===returnId)
    if(existing){if(existing.quantity!==quantity)fail('RETURN_RECEIPT','A reconciled receipt allocation is immutable.',409);continue}
    const received=evidence.state.returns.find((row:any)=>row.id===returnId)
    if(!received || !linked.returnIds.includes(returnId) || received.itemId!==claim.basis.itemId)fail('RETURN_SOURCE','Use an actual connected Pier return linked to this order line.',409)
    const used=all.flatMap(row=>row.pierOrigin===claim.pierOrigin?row.receipts.filter(receipt=>receipt.returnId===returnId):[]).reduce((sum,row)=>sum+decimal(row.baseQuantity),0n)
    if(used+base>decimal(received.quantity))fail('RETURN_RECEIPT','Receipt quantities are already allocated to another claim or exceed physical receipt.',409)
    additions.push({returnId,quantity,baseQuantity:format(base),by:actor.id,at})
   }
   if(claim.receipts.concat(additions).reduce((sum,row)=>sum+row.quantity,0)>claim.decision.quantity)fail('RETURN_LIMIT','Received quantities exceed this case’s approved quantities.',409)
   if(!additions.length)return (await readReturnClaims(env,actor,order.id)).claims.find(row=>row.id===claim.id)
   for(const receipt of additions) {
    const uncredited='SELECT 1 FROM bw_credit_notes WHERE return_id=?'
    if(await env.DB.prepare(uncredited).bind(receipt.returnId).first())fail('RETURN_CREDITED','This receipt already has a separate invoice credit.',409)
    guards.push(env.DB.prepare(`INSERT INTO bw_guard(value) SELECT CASE WHEN NOT EXISTS(${uncredited}) THEN 1 ELSE 0 END`).bind(receipt.returnId))
   }
   claim.receipts=[...claim.receipts,...additions]
  }
 }
 const reason = accepting?'Buyer accepted the no-charge replacement.':type==='return.reconcile'?'Matched physical return receipts; no inventory or financial command issued.':text(p.reason,'Reason',2000)
 claim.history=[...claim.history,{action:type,by:actor.id,at,reason,revision}]
 const statements=[...guards]
 if(before)statements.push(env.DB.prepare('UPDATE bw_return_claims SET value_json=?,revision=? WHERE id=? AND revision=?').bind(JSON.stringify(claim),revision,claim.id,before.revision),changed(env.DB))
 else statements.push(env.DB.prepare('INSERT INTO bw_return_claims VALUES(?,?,?,?,?)').bind(claim.id,claim.accountId,claim.orderId,JSON.stringify(claim),revision))
 const ownerId=(await env.DB.prepare("SELECT id FROM oa_operators WHERE status='active' AND role='owner' ORDER BY id LIMIT 1").first<{id:string}>())?.id
 if(!ownerId)fail('RETURN_OWNER','An active installation owner must own unresolved returns.',409)
 const today=calendarDate(new Date(at),await reportZone(env.DB))
 for(const [id,title,reason] of [[`return:${claim.id}`,'Return receipt review','Inspection and a separate disposition or credit decision remain unresolved.'],...(claim.decision&&claim.quantity>claim.decision.quantity?[[`return-dispute:${claim.id}`,'Disputed return remainder',`${claim.quantity-claim.decision.quantity} requested units remain disputed after partial authorization.`]]:[])]) {
  const value={id,kind:'return',accountId:claim.accountId,sourceId:claim.id,sourcePath:`/api/barrow/orders/${claim.orderId}/return-claims`,title,reason,priority:1,ownerId,nextContactDate:today,status:'open',createdAt:at,contacts:[]}
  statements.push(env.DB.prepare('INSERT OR IGNORE INTO bw_followups(id,account_id,value_json,revision) VALUES(?,?,?,?)').bind(id,claim.accountId,JSON.stringify(value),crypto.randomUUID()))
 }
 const replacementTask=`return-replacement:${claim.id}`
 if(type==='return.offer-replacement') {
  const value={id:replacementTask,kind:'return',accountId:claim.accountId,sourceId:claim.id,sourcePath:`/api/barrow/orders/${claim.orderId}/return-claims`,title:'Replacement offer',reason:'Awaiting buyer acceptance.',priority:1,ownerId,nextContactDate:today,status:'open',createdAt:at,contacts:[]}
  statements.push(env.DB.prepare('INSERT INTO bw_followups(id,account_id,value_json,revision) VALUES(?,?,?,?)').bind(replacementTask,claim.accountId,JSON.stringify(value),crypto.randomUUID()))
 }
 if(linkedOrder) {
  statements.push(
   env.DB.prepare('INSERT INTO bw_orders VALUES(?,?,?,?)').bind(linkedOrder.id,claim.accountId,JSON.stringify(linkedOrder),linkedOrder.revision),
   ...await confirmationStatements(env.DB,actor,linkedOrder,'submitted'),
   audit(env.DB,actor,linkedOrder.id,'order.submitted-replacement',{accountId:claim.accountId,orderId:linkedOrder.id,revision:linkedOrder.revision,source:type,reason}),
   env.DB.prepare("UPDATE bw_followups SET value_json=json_set(value_json,'$.status','closed','$.resolution',?,'$.resolvedBy',?,'$.resolvedAt',?),revision=? WHERE id=? AND json_extract(value_json,'$.status')='open'").bind(`Buyer accepted no-charge replacement order ${linkedOrder.id}.`,actor.id,at,crypto.randomUUID(),replacementTask),
   env.DB.prepare("UPDATE bw_followups SET value_json=json_set(value_json,'$.reason',?),revision=? WHERE id=? AND json_extract(value_json,'$.status')='open'").bind('Inspection and physical return disposition remain unresolved. The buyer accepted a no-charge replacement.',crypto.randomUUID(),`return:${claim.id}`),
  )
 }
 if(type==='return.decide')statements.push(...orderNoticeStatements(env.DB,order,{kind:'return',sourceId:claim.id,sourceRevision:revision,sourceOrigin:'Barrow',details:{requested:claim.quantity,approved:claim.decision!.quantity},at}))
 statements.push(audit(env.DB,actor,claim.id,type,{accountId:claim.accountId,orderId:claim.orderId,revision,source:type==='return.inspect'?p.returnId.trim():type,reason:claim.history.at(-1)!.reason}))
 try { await commit(env.DB,actor,statements) }
 catch (error) {
  if(linkedOrder) {
   const current=await readClaim(claim.id)
   if(!current?.restored && current?.replacement?.revision===p.offerRevision && current?.replacement?.resolution)return current
  }
  throw error
 }
 return readClaim(claim.id)
}
