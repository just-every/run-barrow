import { bookCurrencyCodes } from '../currency-codes'
import { useEffect, useState } from 'react'
import { request, errorMessage } from './api'
import { Notice } from './primitives'
import { day, money, type Account, type Catalogue, type Order, type RunCommand } from './types'
import type { prebookPaymentSchedule } from '../deposits'
import type { Season } from '../prebooks'
import { prebookRows } from '../prebook-view'

type Published={seasons:Season[];revision:string|null}
const depositLabel=(season:Season)=>season.depositCents===undefined?`${season.depositBps/100}%`:money(season.depositCents,season.currency)
export function PrebookSettings({version,run,busy}:{version:unknown;run:RunCommand;busy:boolean}) {
 const [data,setData]=useState<Published|null>(null),[error,setError]=useState('')
 const [form,setForm]=useState({id:'',name:'',opensAt:'',closesAt:'',minimumCents:'0',currency:'USD'})
 const [depositType,setDepositType]=useState<'depositBps'|'depositCents'>('depositBps')
 const [deposit,setDeposit]=useState('0')
 const [windows,setWindows]=useState([{id:'first',name:'First shipment',shipDate:'',cancelAfter:''},{id:'second',name:'Second shipment',shipDate:'',cancelAfter:''}]),[reason,setReason]=useState('')
 useEffect(()=>{let live=true;void request<Published>('/api/barrow/prebook-seasons').then(value=>{if(live)setData(value)}).catch(cause=>{if(live)setError(errorMessage(cause))});return()=>{live=false}},[version])
 return <details className="br-card br-stack"><summary>Settings: seasonal prebooks</summary><section className="br-stack" aria-label="Seasonal prebook settings"><h2>Publish a buying season</h2>
  <p>Publish fixed or percentage deposits and ship windows. Each promised ship date sets the window’s balance due date.</p>
  {error&&<Notice error>{error}</Notice>}
  <form className="br-stack" onSubmit={event=>{event.preventDefault();void run('prebook.publish',{...form,minimumCents:Number(form.minimumCents),[depositType]:Number(deposit),revision:data?.revision??null,windows,reason})}}>
   <div className="br-form-grid">{(['id','name','opensAt','closesAt','minimumCents'] as const).map((key,index)=><label key={key}>{['Season ID','Season name','Opens at with timezone','Closes at with timezone','Season minimum in minor units'][index]}<input required type={index>3?'number':'text'} min={0} value={form[key]} placeholder={index===2||index===3?'2027-03-01T00:00:00Z':undefined} onChange={event=>setForm({...form,[key]:event.target.value})}/></label>)}
    <label>Deposit type<select aria-label="Deposit type" value={depositType} onChange={event=>{setDepositType(event.target.value==='depositCents'?'depositCents':'depositBps');setDeposit('0')}}><option value="depositBps">Percentage</option><option value="depositCents">Fixed amount</option></select></label>
    <label>{depositType==='depositBps'?'Deposit in basis points':'Fixed deposit in minor units'}<input required type="number" min={0} max={depositType==='depositBps'?10000:1000000000} value={deposit} onChange={event=>setDeposit(event.target.value)}/></label>
    <label>Season currency<select value={form.currency} onChange={event=>setForm({...form,currency:event.target.value})}>{bookCurrencyCodes.map(code=><option key={code}>{code}</option>)}</select></label></div>
   {windows.map((window,index)=><fieldset className="br-stack" key={index}><legend>Ship window {index+1}</legend><div className="br-form-grid">{(['id','name','shipDate','cancelAfter'] as const).map((key,i)=><label key={key}>{['Window ID','Window name','Ship date','Cancel after'][i]}<input required type={i>1?'date':'text'} value={window[key]} onChange={event=>setWindows(windows.map((row,j)=>j===index?{...row,[key]:event.target.value}:row))}/></label>)}</div></fieldset>)}
   <div className="br-actions"><button type="button" className="br-secondary" disabled={windows.length>=8} onClick={()=>setWindows([...windows,{id:`window-${windows.length+1}`,name:'',shipDate:'',cancelAfter:''}])}>Add ship window</button></div>
   <label>Season decision reason<input required value={reason} onChange={event=>setReason(event.target.value)}/></label><div className="br-actions"><button disabled={busy||!data}>Publish season</button></div>
  </form>
  {data?.seasons.map(season=><article className="br-card br-stack" key={season.id}><h3>{season.name}</h3><p>{season.state} · {season.opensAt} to {season.closesAt} · minimum {money(season.minimumCents,season.currency)} · deposit {depositLabel(season)}</p><ul>{season.windows.map(window=><li key={window.id}>{window.name}: {window.shipDate} through {window.cancelAfter}</li>)}</ul>{season.state==='published'&&<button className="br-secondary" disabled={busy||!reason.trim()} onClick={()=>void run('prebook.close',{id:season.id,revision:data.revision,reason})}>Close {season.name}</button>}</article>)}
 </section></details>
}
export function PrebookOrder({account,version,run,busy,onPrepared}:{account:Account;version:unknown;run:RunCommand;busy:boolean;onPrepared:()=>void}) {
 const [data,setData]=useState<Published|null>(null),[catalogue,setCatalogue]=useState<Catalogue|null>(null),[error,setError]=useState(''),[seasonId,setSeasonId]=useState(''),[reference,setReference]=useState('')
 const [choices,setChoices]=useState<Record<string,{quantity:string;windowId:string}>>({})
 useEffect(()=>{let live=true;setChoices({});setError('');void Promise.all([request<Published>(`/api/barrow/prebook-seasons?${new URLSearchParams({accountId:account.id})}`),request<Catalogue>(`/api/barrow/catalogue?${new URLSearchParams({accountId:account.id,...(account.buyingProfile?{profileId:account.buyingProfile.id}:{})})}`)]).then(([publication,items])=>{if(live){setData(publication);setCatalogue(items)}}).catch(cause=>{if(live)setError(errorMessage(cause))});return()=>{live=false}},[account.id,account.buyingProfile?.id,version])
 const seasons=data?.seasons.filter(row=>row.state==='published'&&row.currency===(account.buyingProfile?.currency??account.value.currency??'USD'))??[],season=seasons.find(row=>row.id===seasonId)
 const selected=(catalogue?.items??[]).filter(item=>Number(choices[item.sku]?.quantity)>0)
 return <section className="br-card br-stack" aria-label="Seasonal prebook order"><h2>Order a future season</h2><p>Available-now stock stays separate. A prebook checks live incoming supply and records a commitment; only Pier confirms allocation when a linked window is released.</p>
  {error&&<Notice error>{error}</Notice>}
  <form className="br-stack" onSubmit={event=>{event.preventDefault();void run('order.prepare',{accountId:account.id,profileId:account.buyingProfile?.id,reference,prebook:{seasonId,windowIds:selected.map(item=>choices[item.sku].windowId)},lines:selected.map(item=>({sku:item.sku,quantity:Number(choices[item.sku].quantity)}))}).then(ok=>{if(ok)onPrepared()})}}>
   <label>Buying season<select aria-label="Buying season" value={seasonId} onChange={event=>{setSeasonId(event.target.value);setChoices({})}}><option value="">Select a published season</option>{seasons.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
   {season&&<><p>Intake {season.opensAt} to {season.closesAt} · minimum {money(season.minimumCents,season.currency)} · deposit requirement {depositLabel(season)}. Review the deposit and dated balances on the prepared order before submission.</p><label>Prebook PO reference<input value={reference} onChange={event=>setReference(event.target.value)}/></label>
    {catalogue?.items.map(item=><fieldset className="br-stack" key={item.sku}><legend>{item.sku} · {item.name}</legend><p>Available now: {item.available} {item.unit}. Incoming: {item.incoming?.map(row=>`${row.quantity} on ${row.date??'date unknown'}`).join('; ')||'none recorded'}.</p><div className="br-form-grid"><label>{item.sku} prebook quantity<input type="number" min={0} step={1} value={choices[item.sku]?.quantity??''} onChange={event=>setChoices({...choices,[item.sku]:{windowId:choices[item.sku]?.windowId??'',quantity:event.target.value}})}/></label><label>{item.sku} ship window<select aria-label={`${item.sku} ship window`} value={choices[item.sku]?.windowId??''} onChange={event=>setChoices({...choices,[item.sku]:{quantity:choices[item.sku]?.quantity??'',windowId:event.target.value}})}><option value="">Select ship window</option>{season.windows.map(window=><option key={window.id} value={window.id}>{window.name} · {window.shipDate} to {window.cancelAfter}</option>)}</select></label></div></fieldset>)}
    <div className="br-actions"><button disabled={busy||!selected.length||selected.some(item=>!choices[item.sku]?.windowId)}>Prepare seasonal prebook</button></div></>}
  </form>
 </section>
}

function PaymentSchedule({order}:{order:Order}) {
 const {id,revision,status}=order,prebook=order.prebook!
 const [balance,setBalance]=useState<Awaited<ReturnType<typeof prebookPaymentSchedule>>|null>(null)
 const [error,setError]=useState(''),[refresh,setRefresh]=useState(0)
 useEffect(()=>{
  if(status!=='approved')return
  let live=true
  setBalance(null);setError('')
  void request<Awaited<ReturnType<typeof prebookPaymentSchedule>>>(`/api/barrow/orders/${encodeURIComponent(id)}/payment-schedule`)
   .then(value=>{if(live)setBalance(value)})
   .catch(cause=>{if(live)setError(errorMessage(cause))})
  return ()=>{live=false}
 },[id,revision,status,refresh])
 const currency=prebook.season.currency
 return <section className="br-stack" aria-label="Payment schedule">
  <h5>Payment schedule</h5>
  <p>The schedule covers merchandise. The scheduled balances assume each window receives its listed deposit share. Only verified payment allocations reduce open principal.</p>
  <ul>{prebook.paymentSchedule?.map(row=>{
   const window=prebook.season.windows.find(window=>window.id===row.windowId)
   const current=balance?.windows.find(window=>window.windowId===row.windowId)
   return <li key={row.windowId}>
    <strong>{window?.name}</strong>
    <p>{money(row.totalCents,currency)} total · {money(row.depositCents,currency)} deposit share</p>
    <p>Scheduled balance {money(row.balanceCents,currency)} due {day(row.dueOn)}</p>
    {current&&<p>Applied {money(current.appliedCents,currency)} · {current.status==='settled'?'Settled':`${current.status==='due'?'Due':'Open'} ${money(current.remainingCents,currency)}`}</p>}
   </li>
  })}</ul>
  {error&&<Notice error>{error}</Notice>}
  {status==='approved'&&<div className="br-actions"><button className="br-secondary" onClick={()=>setRefresh(value=>value+1)}>Refresh balances</button></div>}
 </section>
}
export function PrebookCommitment({order,canOperate,run,busy}:{order:Order;canOperate:boolean;run:RunCommand;busy:boolean}) {
 const [windowId,setWindowId]=useState(''),[estimatedDate,setDate]=useState(''),[reason,setReason]=useState('')
 const rows=prebookRows(order as unknown as import('../model').Order),pending=order.prebook?.windows.filter(window=>!window.releaseId)??[]
 return <section className="br-stack" aria-label={`Seasonal commitment ${order.id}`}><h4>{order.prebook?.season.name} commitment</h4><p>Deposit requirement: {money(order.prebook!.depositCents,order.currency??'USD')}.</p>
  {order.prebook?.paymentSchedule&&<PaymentSchedule order={order}/>}
  <p>Each release has its own stock allocation and shipment status.</p>
  <ul>{rows.map(row=><li key={`${row.windowId}:${row.sku}`}><strong>{row.sku} · {row.window}</strong><p>Committed {row.committed} · released {row.released} · outstanding {row.outstanding} {row.unit}</p><p>Agreed {row.shipDate} to {row.cancelAfter} · estimated {row.estimatedDate}{row.backordered?' · backordered':''}{row.releaseId?` · release ${row.releaseId}`:''}</p>{row.history.map((entry,index)=><p key={index}>{entry.at}: {entry.from} → {entry.to} · {entry.reason}</p>)}</li>)}</ul>
  {canOperate&&order.status==='approved'&&pending.length>0&&<div className="br-stack"><label>Commitment window<select aria-label="Commitment window" value={windowId} onChange={event=>setWindowId(event.target.value)}><option value="">Choose an unreleased window</option>{pending.map(window=><option key={window.id} value={window.id}>{order.prebook!.season.windows.find(row=>row.id===window.id)?.name}</option>)}</select></label><label>Release or delay reason<input value={reason} onChange={event=>setReason(event.target.value)}/></label><div className="br-actions"><button disabled={busy||!windowId||!reason.trim()} onClick={()=>void run('prebook.release',{orderId:order.id,windowId,revision:order.revision,reason})}>Release selected window</button></div><label>New estimated ship date<input type="date" value={estimatedDate} onChange={event=>setDate(event.target.value)}/></label><div className="br-actions"><button className="br-secondary" disabled={busy||!windowId||!reason.trim()||!estimatedDate} onClick={()=>void run('prebook.delay',{orderId:order.id,windowId,revision:order.revision,reason,estimatedDate})}>Record delayed style</button></div></div>}
 </section>
}
