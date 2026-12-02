import { useState } from 'react'
import type { BrandboomInput, BrandboomReview } from '../imports/brandboom'
import { errorMessage, request } from './api'
import { JsonDetail, Notice } from './primitives'

const files = {products:'Product XLS',customers:'Customer XLS',orders:'Order CSV or Excel'} as const
type FileKind = keyof typeof files
export type BrandboomFiles = Partial<Pick<BrandboomInput,FileKind>>
type OpenTotal = {currency:string;sourceOrders:number;plannedOrders:number;sourceCents:number;plannedCents:number}
export type BrandboomReport = Pick<BrandboomReview,'customers'|'locations'|'diagnostics'> & {openTotals:OpenTotal[];products:Array<{id:string;sku:string;style:string;color:string;size:string;sourceUnitCents?:number}>}

export function BrandboomFileFields({busy,onFile}:{busy:boolean;onFile:(kind:FileKind,file:File)=>void}) {
 return <>
  <p>In Brandboom, use Products → Export Products with Edit Products permission and Customers → Download Customers. An account owner can enable CSV or Excel downloads in Account Settings. Choose a detailed order template with customer ID, SKU or style/option/size, order and shipment status, currency, quantities and prices. Include remaining quantities for partially shipped orders.</p>
  <p>Upload exports from one showroom. In the mapping below, enter the exact Brandboom customer IDs and their Barrow account IDs. Review the addresses, variant SKUs and order values before applying.</p>
  {Object.entries(files).map(([kind,label])=><label key={kind}>{label}<input type="file" accept={kind==='orders'?'.csv,.xls,.xlsx':'.xls'} disabled={busy} onChange={event=>{
   const file=event.target.files?.[0]
   if(file)onFile(kind as FileKind,file)
  }} /></label>)}
  <p><a href="https://run-barrow.com/docs/move-in">Brandboom export and mapping guide</a></p>
 </>
}

export async function brandboomFile(file:File) {
 if(file.size>1048576)throw new Error('Choose an export of at most 1 MiB.')
 const bytes=new Uint8Array(await file.arrayBuffer())
 let binary=''
 for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192))
 return {name:file.name,base64:btoa(binary)}
}

function Diagnostics({diagnostics}:{diagnostics:BrandboomReport['diagnostics']}) {
 return <><h4>Source field diagnostics</h4><ul>{diagnostics.map((item,index)=><li key={index}><strong>{item.code==='MISSING_IMAGE'?'Missing image':item.code==='MISSING_LOOKBOOK'?'Missing lookbook':item.field}</strong> · {item.file}{item.row? ` row ${item.row}`:''} · {item.field}. {item.message}</li>)}</ul></>
}

export function BrandboomReviewDetails({data}:{data:BrandboomReport}) {
 return <>
  <div className="br-table-wrap"><table>
   <caption>Open order merchandise values, in exact currency cents</caption>
   <thead><tr><th scope="col">Currency</th><th scope="col">Source orders</th><th scope="col">Planned orders</th><th scope="col">Source cents</th><th scope="col">Planned cents</th></tr></thead>
   <tbody>{data.openTotals.map(row=><tr key={row.currency}><th scope="row">{row.currency}</th><td>{row.sourceOrders}</td><td>{row.plannedOrders}</td><td>{row.sourceCents}</td><td>{row.plannedCents}</td></tr>)}</tbody>
  </table></div>
  <div className="br-table-wrap"><table>
   <caption>Brandboom customer ID mappings</caption>
   <thead><tr><th scope="col">Source ID</th><th scope="col">Company</th><th scope="col">Barrow account</th></tr></thead>
   <tbody>{data.customers.map(customer=><tr key={customer.sourceId}><th scope="row">{customer.sourceId}</th><td>{customer.name}</td><td>{customer.accountId}</td></tr>)}</tbody>
  </table></div>
  <div className="br-table-wrap"><table>
   <caption>Billing and shipping address review</caption>
   <thead><tr><th scope="col">Customer ID</th><th scope="col">Barrow account</th><th scope="col">Use</th><th scope="col">Address</th></tr></thead>
   <tbody>{data.locations.map(location=><tr key={location.sourceId}><th scope="row">{location.customerId}</th><td>{location.accountId}</td><td>{location.kind==='bill-to'?'Billing':'Shipping'}</td><td>{[location.value.name,location.value.line1,location.value.line2,location.value.city,location.value.state,location.value.zip].filter(Boolean).join(', ')}</td></tr>)}</tbody>
  </table></div>
  <JsonDetail label="Review style and variant SKU mappings" value={data.products} />
  <Diagnostics diagnostics={data.diagnostics} />
 </>
}

type JournalRow = {id:string;tenant:string;fingerprint:string;created_at:string;source_json:string;report_json:string}
export function BrandboomJournal({busy}:{busy:boolean}) {
 const [jobs,setJobs]=useState<JournalRow[]|null>(null)
 const [loading,setLoading]=useState(false)
 const [error,setError]=useState('')
 async function load() {
  setLoading(true);setError('')
  try {setJobs((await request<{imports:JournalRow[]}>('/api/barrow/imports/brandboom')).imports)}
  catch(cause) {setError(errorMessage(cause))}
  finally {setLoading(false)}
 }
 function download(file:{name:string;base64:string}) {
  const bytes=Uint8Array.from(atob(file.base64),character=>character.charCodeAt(0))
  const url=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}))
  const link=document.createElement('a');link.href=url;link.download=file.name;link.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
 }
 return <div className="br-stack">
  <div className="br-heading-row"><h3>Brandboom import journal</h3><button className="br-secondary" disabled={busy||loading} onClick={()=>void load()}>{jobs?'Refresh Brandboom journal':'Load Brandboom journal'}</button></div>
  {error&&<Notice error>{error}</Notice>}
  {jobs?.length===0&&<p>No Brandboom imports yet.</p>}
  {jobs?.map(job=>{
   const source=JSON.parse(job.source_json) as {artifacts?:Array<{name:string;base64:string}>}
   const report=JSON.parse(job.report_json) as {brandboom?:BrandboomReport}
   return <details key={job.id}>
    <summary>{job.tenant} · {job.created_at} · {job.id}</summary>
    <p>Approved fingerprint <span className="br-mono">{job.fingerprint}</span></p>
    {source.artifacts?<div className="br-actions">{source.artifacts.map((file,index)=><button key={index} className="br-secondary" onClick={()=>download(file)}>Download {file.name}</button>)}</div>:<p>Original source custody was retired.</p>}
    {report.brandboom&&<Diagnostics diagnostics={report.brandboom.diagnostics} />}
   </details>
  })}
 </div>
}
