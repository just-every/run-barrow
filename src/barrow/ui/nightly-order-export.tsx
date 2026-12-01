import { useEffect, useState } from 'react'
import type { Account } from '../model'
import type { readNightlyFeed } from '../feeds/nightly-settings'
import type { ConfirmationLayouts } from '../confirmation-layouts'
import type { SftpConfig } from '../feeds/types'
import { AccountPicker, Notice } from './primitives'
import { request, errorMessage } from './api'

type State = Awaited<ReturnType<typeof readNightlyFeed>>
const root='/api/barrow/feeds/nightly'
const initialConnection:SftpConfig={host:'',port:22,username:'',hostKey:'',secretId:'',importDirectory:'/imports',exportDirectory:'/exports',ackDirectory:'/acknowledgments'}
const fields=[
 ['host','SFTP host'],['port','SFTP port'],['username','SFTP username'],['hostKey','Server host-key fingerprint'],
 ['secretId','Server credential reference'],['importDirectory','Import directory'],['exportDirectory','Order export directory'],['ackDirectory','Acknowledgment directory'],
] as const
const failures:Record<string,string>={
 FEED_ORDER_CHANGED:'The native order changed. Review the retained export and reconcile with the ERP.',
 FEED_ACK_INVALID:'The ERP acknowledgment did not match the file identity, order revision or processed status.',
 FEED_DESTINATION_CONFLICT:'The destination has different data under this filename. Review the file on the SFTP server.',
 SFTP_HOST_KEY:'The server host key did not match the pinned fingerprint.',
 SFTP_SECRET:'The server credential reference is missing or invalid.',
}
const failure=(code:string)=>failures[code]??'The export run could not finish. Check SFTP access and retry the outstanding file.'

export function NightlyOrderExport({accounts}:{accounts:Account[]}) {
 const [accountId,setAccountId]=useState('')
 return <section className="br-card br-stack" aria-labelledby="nightly-order-export">
  <h2 id="nightly-order-export">Nightly order export</h2>
  <AccountPicker accounts={accounts} value={accountId} onChange={setAccountId}/>
  {accountId&&<NightlyFeedForm key={accountId} accountId={accountId}/>}
 </section>
}

function NightlyFeedForm({accountId}:{accountId:string}) {
 const [state,setState]=useState<State|null>(null),[layouts,setLayouts]=useState<ConfirmationLayouts|null>(null)
 const [connection,setConnection]=useState(initialConnection),[layoutId,setLayoutId]=useState('')
 const [reason,setReason]=useState(''),[hour,setHour]=useState('2'),[consent,setConsent]=useState(false)
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('')
 const path=`${root}?accountId=${encodeURIComponent(accountId)}`,schedule=state?.schedule
 useEffect(()=>{
  let current=true
  void request<State>(path).then(value=>{if(current){setState(value);if(value.schedule)setHour(String(value.schedule.hour))}}).catch(cause=>{if(current)setError(errorMessage(cause))})
  void request<ConfirmationLayouts>('/api/barrow/confirmation-layouts').then(value=>{
   if(current){setLayouts(value);setLayoutId(value.layouts.find(layout=>layout.id===value.defaultId&&layout.shape==='per-line')?.id??value.layouts.find(layout=>layout.shape==='per-line')?.id??'')}
  }).catch(cause=>{if(current)setError(errorMessage(cause))})
  return ()=>{current=false}
 },[path])
 async function act(work:()=>Promise<State>,message='') {
  setBusy(true);setError('');setNotice('')
  try {
   const next=await work()
   setState(next);setNotice(message)
   if(message){setConsent(false);setReason('')}
  }catch(cause){setError(errorMessage(cause))}finally{setBusy(false)}
 }
 function save(enabled:boolean) {
  void act(()=>request<State>(root,{accountId,revision:schedule?.revision,hour:Number(hour),enabled,consent,reason,
   ...(!schedule?{layoutId,connection}:{})}),enabled?'Nightly export schedule saved.':'Nightly export paused.')
 }
 return <>
  {error&&<Notice error>{error}</Notice>}
  {notice&&<Notice>{notice}</Notice>}
  {!state&&<p role="status">Loading the export schedule…</p>}
  {state&&<form className="br-stack" onSubmit={event=>{event.preventDefault();save(true)}}>
   {schedule?<p>{schedule.enabled?'Enabled':'Paused'} · {schedule.destination.host}:{schedule.destination.port}{schedule.destination.exportDirectory} · {schedule.layout?.name}.
    {schedule.enabled&&<> Next check <time dateTime={schedule.nextAt}>{schedule.nextAt.slice(0,16).replace('T',' ')} UTC</time>.</>}
   </p>:<>
    <p>Export one CSV per newly approved and fully reserved order. Supply a pinned host key and a credential reference configured in <code>BARROW_SFTP_SECRETS</code>.</p>
    <div className="br-grid">{fields.map(([key,label])=><label key={key}>{label}<input required
     type={key==='port'?'number':'text'} min={key==='port'?1:undefined} max={key==='port'?65535:undefined}
     value={connection[key]} onChange={event=>setConnection({...connection,[key]:key==='port'?Number(event.target.value):event.target.value})}/></label>)}</div>
    <label>Confirmation CSV layout<select required value={layoutId} onChange={event=>setLayoutId(event.target.value)}>
     <option value="">Choose a per-line layout</option>
     {layouts?.layouts.filter(layout=>layout.shape==='per-line').map(layout=><option key={layout.id} value={layout.id}>{layout.name}</option>)}
    </select></label>
   </>}
   <label>Nightly hour (UTC)<input type="number" required min="0" max="23" value={hour} onChange={event=>setHour(event.target.value)}/></label>
   <label>Reason for schedule change or retry<input required maxLength={500} value={reason} onChange={event=>setReason(event.target.value)}/></label>
   <label><input type="checkbox" checked={consent} onChange={event=>setConsent(event.target.checked)} style={{width:20,minHeight:20,marginRight:8}}/>Authorize automatic delivery and acknowledgment reads for this account.</label>
   <div className="br-actions">
    <button disabled={busy||schedule?.busy||!consent||!reason.trim()||(!schedule&&!layoutId)}>{schedule?.enabled?'Save nightly hour':'Enable nightly export'}</button>
    {schedule?.enabled&&<button type="button" className="br-secondary" disabled={busy||schedule.busy||!reason.trim()||hour===''} onClick={()=>save(false)}>Pause export</button>}
    <button type="button" className="br-secondary" disabled={busy} onClick={()=>void act(()=>request<State>(path))}>Refresh status</button>
   </div>
  </form>}
  {schedule&&state&&<>
   {schedule.busy&&<p role="status">An export run is in progress.</p>}
   {schedule.needsConsent&&<Notice>Owner authorization changed. Approve and save the schedule again to resume delivery.</Notice>}
   {schedule.lastError&&<Notice error>{failure(schedule.lastError)}</Notice>}
   <h3>Orders awaiting ERP acknowledgment</h3>
   {!state.awaiting.length?<p>No orders awaiting acknowledgment.</p>:<div className="br-table-wrap"><table>
    <thead><tr><th scope="col">Order</th><th scope="col">State</th><th scope="col">File</th><th scope="col">Action</th></tr></thead>
    <tbody>{state.awaiting.map(delivery=><tr key={delivery.id}>
     <th scope="row">{delivery.orderId}</th>
     <td>{delivery.state==='sent'?'Awaiting acknowledgment':'Pending delivery'}{delivery.error&&<p>{failure(delivery.error)}</p>}</td>
     <td><span style={{overflowWrap:'anywhere'}}>{delivery.filename}</span></td>
     <td><button type="button" className="br-secondary" disabled={busy||schedule.busy||!schedule.enabled||schedule.needsConsent||!reason.trim()}
      onClick={()=>void act(()=>request<State>(root+'/retry',{accountId,orderId:delivery.orderId,reason}),'Delivery status refreshed.')}>Retry retained file</button></td>
    </tr>)}</tbody>
   </table></div>}
   {state.next&&<button type="button" className="br-secondary" disabled={busy} onClick={()=>void act(()=>request<State>(path+'&after='+encodeURIComponent(state.next!)))}>Next outstanding orders</button>}
   {state.processed.length>0&&<details><summary>Recently processed orders</summary>
    <ul>{state.processed.map(delivery=><li key={delivery.id}>{delivery.orderId} · {delivery.processedAt}</li>)}</ul>
   </details>}
  </>}
 </>
}
