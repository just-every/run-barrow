import type { Bindings } from '../../auth.server.ts'
import { ToolRefusal, type ToolContext, type ToolDefinition } from '../../modules/agent-door/index.ts'
import { audit, changed, commit } from '../access.ts'
import { now } from '../clock.ts'
import { creditGuards, creditPolicy, creditReviewBasis, creditReviewTask, newCreditReview, type CreditReviewDraft } from '../credit-policy.ts'
import { fail, integer, text } from '../model.ts'
import { grantSpendStatements, readProposalGrant } from '../proposal-grants.ts'
import { native } from './native.ts'
import { proposalActor } from './proposals.ts'
import { readAccount } from './records.ts'

async function creditCheckout(env:Bindings,args:Record<string,unknown>,ctx:ToolContext) {
 const grantId = String(args.grantId), accountId = String(args.accountId), orderId = String(args.orderId)
 const actor = await proposalActor(env,grantId,ctx)
 const grant = await readProposalGrant(env.DB,grantId)
 if(!grant?.creditReview||grant.accountId!==accountId)throw new ToolRefusal('not_found')
 const order = await env.DB.prepare('SELECT revision FROM bw_orders WHERE account_id=? AND id=?').bind(accountId,orderId).first<{revision:string}>()
 if(!order)throw new ToolRefusal('not_found')
 return {actor,grant,accountId,orderId,revision:order.revision}
}

export function creditResolutionTool(env:Bindings):ToolDefinition {
 const identifier = {type:'string',minLength:1,maxLength:160}
 return {
  name:'barrow.credit.review',
  title:'Draft a credit-hold resolution',
  description:'Explain one held checkout from current invoices, exposure and recorded payment evidence, and draft a review for finance.',
  scope:'proposals:submit',readOnly:false,classes:['standard'],clauses:['AGT-003','AGT-008'],untrusted:true,revisionType:'string',
  inputSchema:{type:'object',additionalProperties:false,required:['grantId','accountId','orderId','model','runId','reportedCostCents'],
   properties:{grantId:identifier,accountId:identifier,orderId:identifier,model:identifier,runId:identifier,reportedCostCents:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER}}},
  outputSchema:{type:'object'},
  revision:async(args,ctx)=>(await creditCheckout(env,args,ctx)).revision,
  target:async(args,ctx)=>({kind:'order',id:(await creditCheckout(env,args,ctx)).orderId}),
  classify:async(args,ctx)=>{
   await creditCheckout(env,args,ctx)
   return [{class:'standard',facts:{measure:1}}]
  },
  summary:async(args,ctx)=>native(async()=>{
   const {accountId,orderId}=await creditCheckout(env,args,ctx)
   const policy=await creditPolicy(env.DB,accountId)
   if(!policy)fail('CREDIT_REVIEW','Finance must configure a credit policy first.')
   const {fingerprint}=await creditReviewBasis(env.DB,accountId,orderId,policy)
   return {target:{id:orderId},items:[`Finance review for account ${accountId}`,`Financial source fingerprint ${fingerprint}`]}
  }),
  run:async(args,ctx)=>native(async()=>{
   const {actor,grant,accountId,orderId}=await creditCheckout(env,args,ctx)
   const [selected,policy,task] = await Promise.all([readAccount(env,accountId,ctx),creditPolicy(env.DB,accountId),creditReviewTask(env.DB,accountId)])
   if(!policy)fail('CREDIT_REVIEW','Finance must configure a credit policy first.')
   const guards = await creditGuards(env.DB,accountId,policy)
   const {basis,fingerprint,guard} = await creditReviewBasis(env.DB,accountId,orderId,policy)
   if(!basis.held)fail('CREDIT_REVIEW','This checkout is no longer held by the current credit policy.')
   const at=await now(),base=task?.value.status==='open'?task.value:await newCreditReview(env,selected,at,'Sponsored agent requested a finance credit review from checkout.')
   const draft:CreditReviewDraft={
    id:ctx.operationId,grantId:grant.id,agentId:ctx.agent.id,sponsorId:actor.id,label:ctx.actor.label,
    model:text(args.model,'Model',160),runId:text(args.runId,'Run ID',160),reportedCostCents:integer(args.reportedCostCents,'Reported external cost cents'),
    createdAt:at.toISOString(),fingerprint,basis,
    recommendation:basis.payments.some(payment=>!payment.verifiedCapturedAt)
     ?'Keep the hold in place. Confirm the pending payment and review its allocation against the open invoices before considering a release.'
     :'Ask finance to review the open invoices, verified allocations and resulting exposure before deciding on an order-specific release.',
   }
   const revision=crypto.randomUUID()
   const write=env.DB.prepare(`INSERT INTO bw_followups(id,account_id,value_json,revision) VALUES(?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET value_json=excluded.value_json,revision=excluded.revision WHERE bw_followups.revision=?`)
    .bind(base.id,accountId,JSON.stringify({...base,creditReviewDraft:draft}),revision,task?.revision??null)
   await commit(env.DB,actor,[
    ...guards,guard,...grantSpendStatements(env.DB,grant,draft.reportedCostCents,0),write,changed(env.DB),
    audit(env.DB,actor,base.id,'credit-policy.review-drafted',{accountId,orderId,revision,source:'barrow.credit.review',
     reason:'A sponsored agent drafted a finance review from native financial evidence. The review makes no payment or credit decision.'}),
   ])
   return {result:{...draft,reviewId:base.id,reviewPath:base.sourcePath}}
  }),
 }
}
