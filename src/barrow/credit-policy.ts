import { unappliedPrincipal } from './deposits'
import type { CardPayment } from './card-model'
import type { Bindings } from '../auth.server'
import { account } from './accounts'
import { audit, commit, digest } from './access'
import { creditAuthority } from './credit-access'
import { creditRecords, financialGuard, invoiceOutstanding } from './credit-ledger'
import { fail, integer, Problem, requirePerson, text, type Actor, type Order } from './model'
import { requireCompanyRight, companyRightsGuard } from './company-policy'
import { supplierDate } from './model'
import { now } from './clock'
import { grantGuard, readProposalGrant } from './proposal-grants'
import type { FollowupValue } from './followups'

type Hold = { kind:'overdue'|'manual'|'provider'; reason:string; expiresAt:string; ownerId:string }
type Release = { orderId?:string; commercial?:string; fingerprint:string; ceilingCents:number; by:string; at:string; reason:string; reviewDraftId?:string; paymentFingerprint?:string }
export type CreditPolicy = { currency:string; limitCents:number; termsDays:number; selfService?:boolean; selfServiceRestored?:true; hold?:Hold; releases:Release[]; accountRelease?:Release; revision:string }
const key = (id:string) => `credit-policy:${id}`
export async function creditPolicy(db:D1Database,id:string):Promise<CreditPolicy|null> {
 const row=await db.prepare('SELECT value_json,revision FROM bw_settings WHERE key=?').bind(key(id)).first<{value_json:string;revision:string}>()
 return row?{...JSON.parse(row.value_json),revision:row.revision}:null
}
export const creditSignature=(policy:CreditPolicy|null)=>policy?JSON.stringify([policy.currency,policy.limitCents,policy.termsDays]):'unconfigured'
export const selfServiceEnabled=(policy:CreditPolicy|null)=>policy?.selfService===true&&!policy.selfServiceRestored
export function creditPolicyGuard(db:D1Database,id:string,policy:CreditPolicy|null) {
 return db.prepare("INSERT INTO bw_guard(value) SELECT CASE WHEN COALESCE((SELECT revision FROM bw_settings WHERE key=?),'')=? THEN 1 ELSE 0 END").bind(key(id),policy?.revision??'')
}
export async function selfServiceAccounts(db:D1Database,ids:string[]) {
 if(!ids.length)return []
 const rows=await db.prepare("SELECT key FROM bw_settings WHERE key IN (SELECT 'credit-policy:'||value FROM json_each(?)) AND json_extract(value_json,'$.selfService')=1 AND COALESCE(json_extract(value_json,'$.selfServiceRestored'),0)=0").bind(JSON.stringify(ids)).all<{key:string}>()
 return rows.results.map(row=>row.key.slice('credit-policy:'.length))
}
export async function assertCreditSignature(db:D1Database,order:Order) {
 if((order.creditPolicySnapshot??'unconfigured')!==creditSignature(await creditPolicy(db,order.accountId)))fail('CREDIT_CHANGED','Finance credit policy changed. Prepare a fresh draft and obtain fresh company approvals.')
}
function commercial(order:Order) {
 // The buyer's acknowledgment adds attribution, leaving the reviewed delivery and charges intact.
 const {acceptedBy,acceptedAt,...delivery}=order.delivery??{}
 return JSON.stringify([order.id,order.currency,order.totalCents,order.termsDays,order.lines,order.delivery?delivery:undefined])
}
export async function creditExposure(db:D1Database,accountId:string,currency:string,excludeOrderId='',records?:Awaited<ReturnType<typeof creditRecords>>) {
 const financial=records??await creditRecords(db)
 // No-charge service orders have no invoice or credit commitment.
 const rows=await db.prepare("SELECT value_json,revision FROM bw_orders WHERE account_id=? AND json_extract(value_json,'$.fromReturn') IS NULL ORDER BY id").bind(accountId).all<{value_json:string;revision:string}>()
 const sources=rows.results.map(row=>({...JSON.parse(row.value_json),revision:row.revision}) as Order).filter(order=>order.id!==excludeOrderId&&(order.currency??'AUD')===currency).flatMap(order=>{
  const invoiced=!!order.invoice
  if(!invoiced&&!['awaiting-company-approval','submitted','reserving','shortfall','approved','releasing'].includes(order.status))return []
  // Linked releases carry their own debt; retain only the unreleased commitment here.
  const committedCents=order.prebook?order.prebook.windows.filter(window=>!window.releaseId).reduce((sum,window)=>sum+window.lineIndexes.reduce((amount,index)=>amount+(order.lines[index].lineCents??order.lines[index].unitCents*order.lines[index].quantity),0),0):order.totalCents
  const amountCents=invoiced?invoiceOutstanding(order.id,order.totalCents,financial):committedCents
  return [{orderId:order.id,revision:order.revision,kind:invoiced?'invoice':'open-order',amountCents,path:`/api/barrow/orders/${order.id}`}]
 })
 const exposureCents=sources.reduce((sum,row)=>sum+row.amountCents,0)
 if(!Number.isSafeInteger(exposureCents))fail('MONEY','Credit exposure exceeds the exact-cent range.')
 // Unapplied cash is disclosed separately; only explicit allocations reduce invoice exposure.
 const deposits=(await db.prepare("SELECT p.value_json FROM bw_card_payments p JOIN bw_orders o ON o.id=p.order_id WHERE p.account_id=? AND json_extract(p.value_json,'$.state')='captured' AND json_extract(o.value_json,'$.prebook') IS NOT NULL").bind(accountId).all<{value_json:string}>()).results.map(row=>JSON.parse(row.value_json) as CardPayment).filter(row=>row.currency===currency)
 const depositsCents=deposits.reduce((sum,row)=>sum+unappliedPrincipal(row,financial),0)
 const fingerprint=await digest(JSON.stringify([currency,sources,financial.allocations.filter(row=>row.accountId===accountId),financial.applications.filter(row=>row.accountId===accountId)]))
 return {accountId,currency,exposureCents,openOrdersCents:sources.filter(row=>row.kind==='open-order').reduce((sum,row)=>sum+row.amountCents,0),unpaidInvoicesCents:sources.filter(row=>row.kind==='invoice').reduce((sum,row)=>sum+row.amountCents,0),depositsCents,sources,fingerprint}
}
export async function creditGuards(db:D1Database,id:string,policy:CreditPolicy|null) {
 const rows=await db.prepare("SELECT id,revision FROM bw_orders WHERE account_id=? AND json_extract(value_json,'$.fromReturn') IS NULL ORDER BY id").bind(id).all<{id:string;revision:string}>()
 return [creditPolicyGuard(db,id,policy),db.prepare("INSERT INTO bw_guard(value) SELECT CASE WHEN (SELECT json_group_array(json_array(id,revision)) FROM (SELECT id,revision FROM bw_orders WHERE account_id=? AND json_extract(value_json,'$.fromReturn') IS NULL ORDER BY id))=? THEN 1 ELSE 0 END").bind(id,JSON.stringify(rows.results.map(row=>[row.id,row.revision]))),...await financialGuard(db)]
}
async function releaseGuards(db:D1Database,release:Release,accountId:string) {
 // A revoked or narrowed finance grant cannot authorize acceptance later.
 const guards:D1PreparedStatement[]=[]
  const person=await db.prepare("SELECT role,status,version FROM oa_operators WHERE id=?").bind(release.by).first<{role:string;status:string;version:number}>()
  if(!person||person.status!=='active')fail('CREDIT_RELEASE_STALE','Finance release authority ended. Request a new decision.')
  guards.push(db.prepare("INSERT INTO bw_guard(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND status='active' AND version=? AND role=?) THEN 1 ELSE 0 END").bind(release.by,person.version,person.role))
  if(!['owner','admin'].includes(person.role)) {
   const grant=await db.prepare("SELECT policy_json,state,native_version,revision FROM bw_staff_members WHERE user_id=?").bind(release.by).first<{policy_json:string;state:string;native_version:number;revision:string}>()
   const policy=grant?JSON.parse(grant.policy_json):null
   if(!grant||grant.state!=='active'||grant.native_version!==person.version||policy?.role!=='finance'||policy.creditLimitCents<release.ceilingCents||policy.accounts!=='all'&&!policy.accounts?.includes(accountId))fail('CREDIT_RELEASE_STALE','Finance release authority changed. Request a new decision.')
   guards.push(db.prepare("INSERT INTO bw_guard(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM bw_staff_members WHERE user_id=? AND revision=? AND state='active') THEN 1 ELSE 0 END").bind(release.by,grant.revision))
  }
 return guards
}
const reviewId = (id:string) => `credit-review:${id}`
const checkoutStatuses = ['draft','awaiting-company-approval','submitted']
const finance = (actor:Actor) => ['owner','admin'].includes(actor.role)||actor.staff?.role==='finance'
const reviewPath = (id:string) => `/api/barrow/account-credit?accountId=${encodeURIComponent(id)}`
const paymentRows = 'SELECT id,value_json,revision FROM bw_card_payments WHERE account_id=? ORDER BY id'
const reviewOrder = async (db:D1Database,id:string,orderId:string) => {
 const row = await db.prepare('SELECT value_json,revision FROM bw_orders WHERE account_id=? AND id=?').bind(id,orderId).first<{value_json:string;revision:string}>()
 return row ? {...JSON.parse(row.value_json),revision:row.revision} as Order : null
}
async function creditReviewPayments(db:D1Database,id:string,currency:string) {
 const rows = (await db.prepare(paymentRows).bind(id).all<{id:string;value_json:string;revision:string}>()).results
 const payments = rows.flatMap(row=>{
  const payment = JSON.parse(row.value_json) as CardPayment
  if(payment.currency!==currency||!payment.providerPaymentId) return []
  const captured = payment.state==='captured'&&!!payment.capturedAt
  const pending = !payment.restored&&['authorized','requires_action'].includes(payment.state)
  return captured||pending ? [{
   id:row.id,orderId:payment.orderId,path:`/api/barrow/payments/${encodeURIComponent(row.id)}`,providerPaymentId:payment.providerPaymentId,
   amountCents:payment.amountCents,state:payment.state,verifiedCapturedAt:captured?payment.capturedAt!:null,revision:row.revision,
  }] : []
 })
 const fingerprint = await digest(JSON.stringify(payments))
 const guard = db.prepare(`INSERT INTO bw_guard(value) SELECT CASE WHEN
  (SELECT json_group_array(json_array(id,revision)) FROM (${paymentRows}))=? THEN 1 ELSE 0 END`)
  .bind(id,JSON.stringify(rows.map(row=>[row.id,row.revision])))
 return {payments,fingerprint,guard}
}
export async function creditReviewBasis(db:D1Database,id:string,orderId:string,policy:CreditPolicy) {
 const order = await reviewOrder(db,id,orderId)
 if(!order)fail('NOT_FOUND','Credit review checkout not found.',404)
 if(!checkoutStatuses.includes(order.status)||order.currency!==policy.currency)fail('CREDIT_REVIEW','Choose a current unaccepted checkout in the credit policy currency.')
 const balances = await creditRecords(db,id)
 const [exposure,payment] = await Promise.all([creditExposure(db,id,policy.currency,'',balances),creditReviewPayments(db,id,policy.currency)])
 const prior = exposure.sources.find(source=>source.orderId===orderId)
 const projectedCents = exposure.exposureCents-(prior?.amountCents??0)+order.totalCents
 if(!Number.isSafeInteger(projectedCents))fail('MONEY','Resulting exposure exceeds the exact-cent range.')
 const hold = policy.hold&&Date.parse(policy.hold.expiresAt)>(await now()).getTime()?policy.hold:null
 const holdKind = hold?.kind??(projectedCents>policy.limitCents?'limit':null)
 const releaseBasis = prior?await creditExposure(db,id,policy.currency,orderId,balances):exposure
 const release = matchingRelease(policy,order,releaseBasis.fingerprint,projectedCents,payment.fingerprint)
 let released = false
 if(release)try{await releaseGuards(db,release,id);released=true}catch(error){if(!(error instanceof Problem))throw error}
 const basis = {
  accountId:id,orderId,orderPath:`${reviewPath(id)}&checkoutId=${encodeURIComponent(orderId)}`,orderRevision:order.revision,orderCents:order.totalCents,
  ...(hold?{holdReason:hold.reason,holdExpiresAt:hold.expiresAt}:{}),
  currency:policy.currency,policyRevision:policy.revision,holdKind,held:!!holdKind&&!released,limitCents:policy.limitCents,
  exposureCents:exposure.exposureCents,projectedCents,availableCents:policy.limitCents-exposure.exposureCents,exposureFingerprint:exposure.fingerprint,
  unappliedDepositsCents:exposure.depositsCents,
  openInvoices:exposure.sources.filter(source=>source.kind==='invoice'&&source.amountCents>0).map(source=>({...source,path:`/api/barrow/invoices/${encodeURIComponent(source.orderId)}.csv`})),
  openOrders:exposure.sources.filter(source=>source.kind==='open-order'),
  payments:payment.payments.map(receipt=>({...receipt,allocations:balances.allocations.filter(row=>row.accountId===id&&row.paymentId===receipt.id&&row.currency===policy.currency).map(row=>({id:row.id,orderId:row.orderId,amountCents:row.amountCents}))})),
 }
 return {basis,fingerprint:await digest(JSON.stringify(basis)),paymentFingerprint:payment.fingerprint,guard:payment.guard}
}
function matchingRelease(policy:CreditPolicy,order:Order,fingerprint:string,projectedCents:number,paymentFingerprint?:string) {
 const matches = (release:Release) => release.fingerprint===fingerprint&&projectedCents<=release.ceilingCents
  &&(!release.paymentFingerprint||release.paymentFingerprint===paymentFingerprint)
 const basis=commercial(order),legacyBasis=JSON.stringify([order.id,order.currency,order.totalCents,order.termsDays,order.lines,order.delivery])
 return policy.releases.find(row=>row.orderId===order.id&&(row.commercial===basis||row.commercial===legacyBasis)&&matches(row))
  ??(policy.accountRelease&&matches(policy.accountRelease)?policy.accountRelease:undefined)
}
type CreditReviewBasis = Awaited<ReturnType<typeof creditReviewBasis>>['basis']
export type CreditReviewDraft = {
 id:string;grantId:string;agentId:string;sponsorId:string;label:string;model:string;runId:string;reportedCostCents:number
 createdAt:string;fingerprint:string;basis:CreditReviewBasis;recommendation:string
}
export async function creditReviewTask(db:D1Database,id:string) {
 const row = await db.prepare('SELECT value_json,revision FROM bw_followups WHERE id=? AND account_id=?').bind(reviewId(id),id).first<{value_json:string;revision:string}>()
 return row ? {value:JSON.parse(row.value_json) as FollowupValue,revision:row.revision} : null
}
export async function readCreditReviewCheckout(env:Bindings,actor:Actor,id:string,orderId:string) {
 requirePerson(actor)
 if(!finance(actor))fail('FORBIDDEN','Only authorized finance may read the credit review checkout.',403)
 await account(env.DB,actor,id)
 const draft=(await creditReviewTask(env.DB,id))?.value.creditReviewDraft
 const order=draft?.basis.orderId===orderId?await reviewOrder(env.DB,id,orderId):null
 if(!order)fail('NOT_FOUND','Credit review checkout not found.',404)
 return {id:order.id,revision:order.revision,reference:order.reference,status:order.status,currency:order.currency,totalCents:order.totalCents}
}
export async function newCreditReview(env:Bindings,selected:Awaited<ReturnType<typeof account>>,at:Date,reason:string):Promise<FollowupValue> {
 const owner = await env.DB.prepare("SELECT id FROM oa_operators WHERE status='active' AND role='owner' ORDER BY id LIMIT 1").first<{id:string}>()
 if(!owner)fail('CREDIT_REVIEW','An active installation owner must receive this request.')
 const id = selected.id
 return {id:reviewId(id),kind:'credit',accountId:id,sourceId:id,sourcePath:reviewPath(id),title:`Credit review for ${selected.value.name}`,reason,priority:1,createdAt:at.toISOString(),ownerId:owner.id,nextContactDate:supplierDate(at),status:'open',contacts:[]}
}
async function draftAuthority(db:D1Database,draft:CreditReviewDraft) {
 const grant = await readProposalGrant(db,draft.grantId)
 if(!grant?.creditReview||grant.accountId!==draft.basis.accountId||grant.authorizerId!==draft.sponsorId)return null
 const agent = db.prepare('SELECT 1 FROM agent_door_agents WHERE id=? AND sponsor=? AND revoked=0').bind(draft.agentId,draft.sponsorId)
 if(!await agent.first())return null
 const guard = grantGuard(db,grant)
 try{await db.batch([guard,db.prepare('DELETE FROM bw_guard')])}catch{return null}
 return [guard,db.prepare('INSERT INTO bw_guard(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM agent_door_agents WHERE id=? AND sponsor=? AND revoked=0) THEN 1 ELSE 0 END').bind(draft.agentId,draft.sponsorId)]
}
async function draftStatus(db:D1Database,draft:CreditReviewDraft,policy:CreditPolicy|null) {
 if(policy?.releases.some(release=>release.reviewDraftId===draft.id))return {status:'decided' as const}
 if(!policy||policy.revision!==draft.basis.policyRevision||!await draftAuthority(db,draft))return {status:'stale' as const}
 try {
  const current = await creditReviewBasis(db,draft.basis.accountId,draft.basis.orderId,policy)
  if(!current.basis.held||current.fingerprint!==draft.fingerprint)return {status:'stale' as const}
  return {status:current.basis.payments.some(payment=>!payment.verifiedCapturedAt)?'pending' as const:'ready' as const}
 } catch(error) {
  if(!(error instanceof Problem))throw error
  return {status:'stale' as const}
 }
}
export async function readAccountCredit(env:Bindings,actor:Actor,id:string) {
 requirePerson(actor);const selected=await account(env.DB,actor,id),policy=await creditPolicy(env.DB,id)
 const value=await creditExposure(env.DB,id,policy?.currency??selected.value.currency??'USD')
 let released=!!policy?.accountRelease&&policy.accountRelease.fingerprint===value.fingerprint&&value.exposureCents<=policy.accountRelease.ceilingCents
 if(released)try{await releaseGuards(env.DB,policy!.accountRelease!,id)}catch{released=false}
 const held=!!policy?.hold&&Date.parse(policy.hold.expiresAt)>(await now()).getTime()&&!released
 const review=finance(actor)?await creditReviewTask(env.DB,id):null
 const draft=review?.value.creditReviewDraft
 const reviewDraft=draft?{...draft,reviewId:review!.value.id,...(review!.value.status==='open'?await draftStatus(env.DB,draft,policy):{status:'closed' as const})}:null
 return {...value,configured:!!policy,limitCents:policy?.limitCents??null,availableCents:policy?policy.limitCents-value.exposureCents:null,termsDays:policy?.termsDays??selected.value.termsDays,revision:policy?.revision??null,held,released,releaseCeilingCents:released?policy!.accountRelease!.ceilingCents:null,explanation:released?'Finance recorded a conditional release. Current exposure is rechecked on acceptance.':held?'Credit hold: contact finance to request a reviewed release.':'Orders above available credit require a finance decision.',...(finance(actor)?{policy,reviewDraft}:{}),sources:actor.staff||['owner','admin'].includes(actor.role)?value.sources:[]}
}
export async function admitCredit(env:Bindings,order:Order,transferringFrom?:Order) {
 const policy=await creditPolicy(env.DB,order.accountId),guards=await creditGuards(env.DB,order.accountId,policy)
 if(!policy)return guards
 await assertCreditSignature(env.DB,order)
 if(order.currency!==policy.currency)fail('CREDIT_CURRENCY','The order currency differs from the finance credit currency. Ask finance to review it.')
 // A new seasonal release transfers an already counted window, rather than adding a second commitment.
 const value=await creditExposure(env.DB,order.accountId,policy.currency,transferringFrom?'':order.id),projected=value.exposureCents+(transferringFrom?0:order.totalCents)
 if(!Number.isSafeInteger(projected))fail('MONEY','Resulting exposure exceeds the exact-cent range.')
 const held=!!policy.hold&&Date.parse(policy.hold.expiresAt)>(await now()).getTime()
 if(held||projected>policy.limitCents) {
  const payment=policy.releases.some(row=>row.orderId===order.id&&row.paymentFingerprint)?await creditReviewPayments(env.DB,order.accountId,policy.currency):null
  const release=matchingRelease(policy,order,value.fingerprint,projected,payment?.fingerprint)
  if(!release)fail(held?'CREDIT_HOLD':'CREDIT_LIMIT',`${held?'Credit hold: contact finance for release.':'Available credit is insufficient; request finance approval.'} Current exposure ${value.exposureCents} ${policy.currency} cents; this order ${order.totalCents}; limit ${policy.limitCents}.`)
  if(release.paymentFingerprint&&payment)guards.push(payment.guard)
  guards.push(...await releaseGuards(env.DB,release,order.accountId))
 }
 return guards
}
export async function creditPolicyCommand(env:Bindings,actor:Actor,type:string,p:any) {
 requirePerson(actor);const id=text(p.accountId,'Account'),selected=await account(env.DB,actor,id),before=await creditPolicy(env.DB,id)
 if(type==='credit-policy.request') {
  const member=await requireCompanyRight(env.DB,actor,id,'purchaser'),existing=await creditReviewTask(env.DB,id)
  if(existing?.value.status==='open')return {id:existing.value.id,status:'open'}
  const revision=crypto.randomUUID(),reason='Buyer or rep requested a finance credit review from checkout.'
  const task=await newCreditReview(env,selected,await now(),reason)
  await commit(env.DB,actor,[companyRightsGuard(env.DB,member),env.DB.prepare("INSERT INTO bw_followups(id,account_id,value_json,revision) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET value_json=excluded.value_json,revision=excluded.revision WHERE json_extract(bw_followups.value_json,'$.status')='closed'").bind(task.id,id,JSON.stringify(task),revision),audit(env.DB,actor,id,type,{accountId:id,revision,source:type,reason})])
  return {id:task.id,status:'open'}
 }
 if(!finance(actor))fail('FORBIDDEN','Only authorized finance may change credit settings, holds or releases.',403)
 if(p.revision!==(before?.revision??null))fail('CHANGED','Reload current credit settings before deciding.')
 const reason=text(p.reason,'Finance decision reason',500),revision=crypto.randomUUID(),at=(await now()).toISOString()
 const guards=await creditGuards(env.DB,id,before)
 let after:CreditPolicy
 if(type==='credit-policy.save') {
  const currency=text(p.currency,'Credit currency',3),limitCents=integer(p.limitCents,'Credit limit cents'),termsDays=integer(p.termsDays,'Net terms days',0,365)
  if(currency!==(selected.value.currency??'USD'))fail('CREDIT_CURRENCY','Credit currency must match the account currency.')
  creditAuthority(actor,id,limitCents,currency)
  if(p.selfService!==undefined&&typeof p.selfService!=='boolean')fail('INPUT','Choose whether to allow self-service net-terms checkout.',400)
  if(p.selfService===true&&(currency!=='USD'||!termsDays||!limitCents))fail('CHECKOUT_POLICY','Self-service checkout requires USD credit, positive net days and a positive credit limit.',400)
  const selfService=currency==='USD'&&termsDays>0&&limitCents>0&&(p.selfService??selfServiceEnabled(before))
  const restored=before?.selfServiceRestored&&p.selfService===undefined
  after={currency,limitCents,termsDays,...(restored?{selfService:true,selfServiceRestored:true as const}:selfService?{selfService}:{}),releases:[],...(before?.hold?{hold:before.hold}:{}),revision}
 } else {
  if(!before)fail('CREDIT_POLICY','Finance must configure terms and limit first.')
  after={...before,revision,releases:[],accountRelease:undefined}
  if(type==='credit-policy.hold') {
   creditAuthority(actor,id,before.limitCents,before.currency)
   if(!['manual','overdue','provider'].includes(p.kind)||!Number.isFinite(Date.parse(p.expiresAt))||Date.parse(p.expiresAt)<=Date.parse(at))fail('INPUT','Choose a hold kind and a future expiry.',400)
   const ownerId=text(p.ownerId,'Hold owner')
   const owner=await env.DB.prepare("SELECT role FROM oa_operators WHERE id=? AND status='active'").bind(ownerId).first<{role:string}>()
   if(!owner||!['owner','admin'].includes(owner.role)&&ownerId!==actor.id)fail('INPUT','Name yourself as the authorized finance owner, or an active supplier owner or admin.',400)
   after.hold={kind:p.kind,reason,expiresAt:new Date(p.expiresAt).toISOString(),ownerId}
  } else if(type==='credit-policy.release') {
   const order=p.orderId?await reviewOrder(env.DB,id,p.orderId):null
   if(p.orderId&&!order)fail('NOT_FOUND','Release order not found.',404)
   if(order&&!checkoutStatuses.includes(order.status))fail('CREDIT_RELEASE','Only a current unaccepted order may receive a release.')
   if(order&&order.currency!==before.currency)fail('CREDIT_CURRENCY','Release cannot change currency.')
   const reviewed=await creditExposure(env.DB,id,before.currency)
   if(p.exposureFingerprint!==reviewed.fingerprint)fail('CREDIT_REVIEW_CHANGED','Credit exposure sources changed. Reload credit settings and review them before approving a release.')
   const value=order?await creditExposure(env.DB,id,before.currency,order.id):reviewed,ceilingCents=integer(p.ceilingCents,'Maximum resulting exposure cents')
   creditAuthority(actor,id,ceilingCents,before.currency)
   if(ceilingCents<value.exposureCents+(order?.totalCents??0))fail('CREDIT_LIMIT','The release ceiling is below current resulting exposure.')
   let draftBinding:Pick<Release,'reviewDraftId'|'paymentFingerprint'> = {}
   if(p.reviewDraftId!==undefined) {
    const task=await creditReviewTask(env.DB,id),draft=task?.value.creditReviewDraft
    if(!order||!draft||task?.value.status!=='open'||draft.id!==p.reviewDraftId||draft.basis.orderId!==order.id||draft.basis.policyRevision!==before.revision)
     fail('CREDIT_DRAFT_STALE','Review a fresh agent draft for this checkout before approving its release.')
    const authority=await draftAuthority(env.DB,draft)
    const current=await creditReviewBasis(env.DB,id,order.id,before)
    if(!authority||!current.basis.held||current.fingerprint!==draft.fingerprint)
     fail('CREDIT_DRAFT_STALE','Credit sources or agent authority changed. Review a fresh agent draft.')
    if(current.basis.payments.some(payment=>!payment.verifiedCapturedAt))
     fail('CREDIT_PAYMENT_PENDING','A pending payment cannot support a release from this draft. Review verified payment evidence first.')
    guards.push(...authority,current.guard,env.DB.prepare('INSERT INTO bw_guard(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM bw_followups WHERE id=? AND revision=?) THEN 1 ELSE 0 END').bind(task.value.id,task.revision))
    draftBinding={reviewDraftId:draft.id,paymentFingerprint:current.paymentFingerprint}
   }
   const release={...(order?{orderId:order.id,commercial:commercial(order)}:{}),...draftBinding,fingerprint:value.fingerprint,ceilingCents,by:actor.id,at,reason}
   if(order)after.releases=[...before.releases.filter(row=>row.orderId!==order.id),release]
   else after.accountRelease=release
  } else fail('COMMAND','Unknown credit policy decision.',404)
 }
 const checkoutChanged=selfServiceEnabled(before)!==selfServiceEnabled(after)
 await commit(env.DB,actor,[...guards,env.DB.prepare('INSERT INTO bw_settings(key,value_json,revision) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,revision=excluded.revision').bind(key(id),JSON.stringify(after),revision),audit(env.DB,actor,id,type,{accountId:id,...(p.orderId?{orderId:p.orderId}:{}),revision,source:type,reason:checkoutChanged?`${reason} Supplier ${selfServiceEnabled(after)?'enabled':'disabled'} self-service net-terms checkout.`:p.reviewDraftId&&type==='credit-policy.release'?`Agent finance review draft ${p.reviewDraftId}. ${reason}`:reason})])
 return readAccountCredit(env,actor,id)
}
