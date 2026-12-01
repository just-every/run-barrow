import { useEffect, useState } from 'react'
import { request, errorMessage } from './api'
import { Notice } from './primitives'
type Data={skus:string[];watches:{id:string;sku:string;kind:string;active:number}[];notices:{id:string;sku:string;kind:string;created_at:string}[]}
export function StockAlerts({accountId}:{accountId:string}) {
 const [data,setData]=useState<Data|null>(null),[choice,setSku]=useState(''),[kind,setKind]=useState('stock'),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 const skus=data?.skus??[],sku=skus.includes(choice)?choice:skus[0]??''
 async function load(){setData(await request<Data>('/api/barrow/stock-watches?'+new URLSearchParams({accountId})))}
 useEffect(()=>{void load().catch(cause=>setError(errorMessage(cause)))},[accountId])
 async function change(type:string,selected:string,noticeKind=kind){setBusy(true);setError('');try{await request('/api/barrow/commands',{type,payload:{accountId,sku:selected,kind:noticeKind}});await load()}catch(cause){setError(errorMessage(cause))}finally{setBusy(false)}}
 return <section className="br-card br-stack" aria-label="Stock notices"><h2>Stock notices</h2>{error&&<Notice error>{error}</Notice>}<p>Request a private stock or prebook notice here. Review live availability and terms before ordering.</p><label>Product for stock notice<select value={sku} onChange={event=>setSku(event.target.value)}>{skus.map(value=><option key={value}>{value}</option>)}</select></label><label htmlFor="stock-notice-type">Notice type</label><select id="stock-notice-type" value={kind} onChange={event=>setKind(event.target.value)}><option value="stock">Back in stock</option><option value="prebook">Prebook window opens</option></select><div><button disabled={!sku||busy} onClick={()=>void change('stock.watch',sku)}>Notify me here</button></div>{data?.watches.filter(row=>row.active).map(row=><div className="br-actions" key={row.id}><span>{row.sku} · {row.kind==='prebook'?'Waiting for prebook window':'Waiting for stock'}</span><button className="br-secondary" disabled={busy} onClick={()=>void change('stock.unwatch',row.sku,row.kind)}>Cancel notice</button></div>)}{data?.notices.map(row=><p key={row.id} role="status">{row.kind==='prebook'?`${row.sku} prebook window is open.`:`${row.sku} is back in stock.`} Open your order pad to check current availability and terms.</p>)}</section>
}
