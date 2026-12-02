import { useEffect, useState } from 'react'
import { request, errorMessage } from './api'
import { AccountPicker, Notice } from './primitives'
import { money, type Account } from './types'
import type { readAccountCredit } from '../credit-policy'
type Credit=Awaited<ReturnType<typeof readAccountCredit>>
type ReviewDraft=NonNullable<Credit['reviewDraft']>
const draftStatus:Record<ReviewDraft['status'],string>={
 ready:'Ready for a finance decision.',
 pending:'Payment is pending. Keep the hold active until finance can review verified evidence.',
 stale:'Draft is stale. Ask the sponsored agent to prepare a fresh review.',
 decided:'Finance recorded a decision on this draft.',
 closed:'This finance review is closed.',
}
function CreditReview({draft}:{draft:ReviewDraft}) {
 const basis=draft.basis,currency=basis.currency as 'USD'
 return <section className="br-card br-stack" aria-label="Agent finance review draft" style={{overflowWrap:'anywhere'}}>
  <h3>Agent finance review draft</h3>
  <p role="status">{draftStatus[draft.status]}</p>
  <p>{draft.recommendation}</p>
  <p><a href={basis.orderPath}>Checkout {basis.orderId}</a> · {basis.holdKind==='limit'?'Credit limit exceeded':`${basis.holdKind} credit hold`}</p>
  {basis.holdReason&&<p>{basis.holdReason} · Expires {basis.holdExpiresAt}</p>}
  <p>Current exposure {money(basis.exposureCents,currency)} · With checkout {money(basis.projectedCents,currency)} · Credit limit {money(basis.limitCents,currency)}</p>
  <h4>Open invoices</h4>
  {basis.openInvoices.length ? <ul>{basis.openInvoices.map(invoice=><li key={invoice.orderId}><a href={invoice.path}>Invoice for {invoice.orderId}</a> · {money(invoice.amountCents,currency)} outstanding</li>)}</ul> : <p>No open invoices in this currency.</p>}
  <h4>Payment evidence</h4>
  {basis.payments.length ? <ul>{basis.payments.map(payment=><li key={payment.id}><a href={payment.path}>Payment {payment.providerPaymentId}</a> · {money(payment.amountCents,currency)} · {payment.verifiedCapturedAt?`Verified capture ${payment.verifiedCapturedAt}`:'Pending verification'}
   {payment.allocations.map(allocation=><p key={allocation.id}>{money(allocation.amountCents,currency)} allocated to {allocation.orderId}</p>)}
  </li>)}</ul> : <p>No verified captures or pending provider payments in this currency.</p>}
  <p>Prepared by {draft.label} · {draft.model} · run {draft.runId}</p>
 </section>
}
export function CreditBalance({accountId,version}:{accountId:string;version?:unknown}) {
 const [value,setValue]=useState<Credit|null>(null),[error,setError]=useState(''),[requested,setRequested]=useState(false),[requesting,setRequesting]=useState(false)
 useEffect(()=>{let live=true;setValue(null);setError('');setRequested(false);void request<Credit>(`/api/barrow/account-credit?accountId=${encodeURIComponent(accountId)}`).then(value=>{if(live)setValue(value)}).catch(error=>{if(live)setError(errorMessage(error))});return()=>{live=false}},[accountId,version])
 async function review(){setRequesting(true);setError('');try{await request('/api/barrow/commands',{type:'credit-policy.request',payload:{accountId}});setRequested(true)}catch(error){setError(errorMessage(error))}finally{setRequesting(false)}}
 return <section aria-label="Available account credit" className="br-card br-stack">{error&&<Notice error>{error}</Notice>}{value&&<><p>Credit exposure: {money(value.exposureCents,value.currency as 'USD')} · Available credit: {value.availableCents===null?'not configured':money(value.availableCents,value.currency as 'USD')} · Net {value.termsDays} days</p><p>{value.explanation}</p>{value.policy===undefined&&value.configured&&<button type="button" disabled={requesting||requested} onClick={()=>void review()}>{requested?'Finance review requested':'Request finance review'}</button>}</>}</section>
}
export function CreditSettings({accounts,ownerId,ownerLabel}:{accounts:Account[];ownerId:string;ownerLabel:string}) {
 const [notice,setNotice]=useState('')
 const [accountId,setAccountId]=useState(accounts[0]?.id??''),[value,setValue]=useState<Credit|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 const [selfService,setSelfService]=useState(false)
 const [limit,setLimit]=useState(''),[terms,setTerms]=useState('30'),[reason,setReason]=useState(''),[orderId,setOrderId]=useState(''),[ceiling,setCeiling]=useState(''),[kind,setKind]=useState('overdue'),[expires,setExpires]=useState('')
 function apply(value:Credit){setValue(value);setLimit(String(value.limitCents??0));setTerms(String(value.termsDays));setSelfService(value.policy?.selfService===true&&!value.policy.selfServiceRestored)}
 async function reload(){if(!accountId)return;setError('');setNotice('');try{apply(await request<Credit>(`/api/barrow/account-credit?accountId=${encodeURIComponent(accountId)}`))}catch(error){setError(errorMessage(error))}}
 useEffect(()=>{let current=true;setValue(null);setError('');if(accountId)void request<Credit>(`/api/barrow/account-credit?accountId=${encodeURIComponent(accountId)}`).then(value=>{if(current)apply(value)}).catch(error=>{if(current)setError(errorMessage(error))});return()=>{current=false}},[accountId])
 async function decide(type:string,draft?:ReviewDraft){setBusy(true);setError('');setNotice('');try{const result=await request<{result:Credit}>('/api/barrow/commands',{type,payload:{accountId,revision:value?.revision??null,exposureFingerprint:value?.fingerprint,currency:value?.currency,limitCents:Number(limit),termsDays:Number(terms),...(type==='credit-policy.save'?{selfService}:{}),kind,expiresAt:expires?new Date(expires).toISOString():'',ownerId,orderId:draft?.basis.orderId??orderId,reviewDraftId:draft?.id,ceilingCents:Number(ceiling),reason}});apply(result.result);setNotice('Credit decision recorded.')}catch(error){setError(errorMessage(error))}finally{setBusy(false)}}
 return <section className="br-card br-stack" aria-label="Credit settings"><h2>Credit settings</h2><AccountPicker accounts={accounts} value={accountId} onChange={id=>{if(!busy)setAccountId(id)}}/>{error&&<Notice error>{error}</Notice>}{notice&&<Notice>{notice}</Notice>}{value&&<><CreditBalance accountId={accountId} version={value}/>{value.policy?.hold&&<p>{value.held?'Active':'Released or expired'} hold: {value.policy.hold.kind} · {value.policy.hold.reason} · expires {value.policy.hold.expiresAt} · responsible owner {value.policy.hold.ownerId===ownerId?ownerLabel:'recorded finance operator'}</p>}{value.policy?.releases.map(release=><p key={release.orderId}>Release recorded for {release.orderId} · maximum exposure {money(release.ceilingCents,value.currency as 'USD')}</p>)}{value.policy?.accountRelease&&<p>Account release recorded · maximum exposure {money(value.policy.accountRelease.ceilingCents,value.currency as 'USD')}</p>}<p>Open commitments: {money(value.openOrdersCents,value.currency as 'USD')} · Unpaid invoices: {money(value.unpaidInvoicesCents,value.currency as 'USD')} · Unapplied seasonal principal: {money(value.depositsCents,value.currency as 'USD')}</p><p>Unapplied cash does not reduce invoice exposure. Review the current sources before approving a release.</p><ul aria-label="Credit exposure sources">{value.sources.map(source=><li key={source.orderId}><a href={source.path}>{source.orderId}</a> · {source.kind} · {money(source.amountCents,value.currency as 'USD')}</li>)}</ul><p>Amounts are integer {value.currency} cents. A release covers current exposure up to its recorded ceiling; any source change requires a new decision. An optional order ID limits it to that unchanged order. The owner-granted credit allowance bounds finance decisions.</p>{value.reviewDraft&&<CreditReview draft={value.reviewDraft}/>}<label>Decision reason<textarea aria-label="Decision reason" value={reason} onChange={event=>setReason(event.target.value)}/></label><details><summary>Terms and credit limit</summary><div className="br-form-grid"><label>Credit limit cents<input type="number" min="0" value={limit} onChange={event=>setLimit(event.target.value)}/></label><label>Net terms days<input type="number" min="0" max="365" value={terms} onChange={event=>setTerms(event.target.value)}/></label></div><label><input type="checkbox" checked={selfService} onChange={event=>setSelfService(event.target.checked)} /> Allow self-service net-terms checkout for this account</label><button disabled={busy||!reason} onClick={()=>void decide('credit-policy.save')}>Save credit settings</button></details><details><summary>Hold and controlled release</summary><div className="br-stack"><label>Hold kind<select value={kind} onChange={event=>setKind(event.target.value)}><option value="overdue">Overdue</option><option value="manual">Manual</option><option value="provider">Provider</option></select></label><label>Hold expiry<input type="datetime-local" value={expires} onChange={event=>setExpires(event.target.value)}/></label><p>Responsible owner for a new hold: {ownerLabel}</p><button disabled={busy||!reason||!expires} onClick={()=>void decide('credit-policy.hold')}>Impose credit hold</button><label>Release order ID (optional)<input value={orderId} onChange={event=>setOrderId(event.target.value)}/></label><label>Maximum resulting exposure cents<input type="number" min="0" value={ceiling} onChange={event=>setCeiling(event.target.value)}/></label><button disabled={busy||!reason||!ceiling} onClick={()=>void decide('credit-policy.release')}>Approve conditional release</button>{value.reviewDraft?.status==='ready'&&<button disabled={busy||!reason||!ceiling} onClick={()=>void decide('credit-policy.release',value.reviewDraft!)}>Approve release for the drafted checkout</button>}</div></details><button className="br-secondary" disabled={busy} onClick={()=>void reload()}>Reload credit settings</button></>}</section>
}
