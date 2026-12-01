import { OfflineDownload } from './offline-download'
import { Campaigns } from './campaigns'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { request, errorMessage } from './api'
import { Notice } from './primitives'
import { money, type Account, type CatalogueItem } from './types'
import { groupStyles } from './styles'
import type { readSheet } from '../line-sheets'
type Sheet=Awaited<ReturnType<typeof readSheet>>
const command=async(type:string,payload:unknown)=>(await request<{result:any}>('/api/barrow/commands',{type,payload})).result
const productAnchor=(sku:string)=>`sheet-product-${encodeURIComponent(sku)}`

function fileBase64(file:File):Promise<string> {
 return new Promise((resolve,reject)=>{
  const reader=new FileReader()
  reader.onload=()=>resolve(String(reader.result).split(',')[1])
  reader.onerror=()=>reject(new Error('The selected media file could not be read.'))
  reader.readAsDataURL(file)
 })
}

async function lookbookInput(data:FormData,collections:number[]) {
 const files=collections.flatMap(id=>[data.get(`image-${id}`),data.get(`video-${id}`)]).filter((file):file is File=>file instanceof File)
 if(files.reduce((sum,file)=>sum+file.size,0)>768*1024)throw new Error('Lookbook uploads are limited to 768 KiB combined.')
 const sections=await Promise.all(collections.map(async id=>{
  const image=data.get(`image-${id}`) as File,video=data.get(`video-${id}`) as File
  const hotspots=String(data.get(`hotspots-${id}`)).trim().split(/\r?\n/).filter(line=>line.trim()).map(line=>{
   const [sku,x,y,...extra]=line.split(',').map(part=>part.trim())
   if(!sku||!x||!y||extra.length)throw new Error('Enter each hotspot as SKU, horizontal %, vertical %.')
   return {sku,x:Number(x),y:Number(y)}
  })
  return {title:data.get(`title-${id}`),text:data.get(`text-${id}`),hotspots,
   ...(image.size?{image:{alt:data.get(`alt-${id}`),contentBase64:await fileBase64(image)}}:{}),
   ...(video.size?{video:{label:data.get(`video-label-${id}`),contentBase64:await fileBase64(video)}}:{}),
  }
 }))
 return {lookbook:true,title:data.get('lookbook-title'),introduction:data.get('introduction'),sections}
}

function EditorialPresentation({sheet}:{sheet:Sheet}) {
 const presentation=sheet.presentation!
 const products=new Map(sheet.items.map(item=>[item.sku,item]))
 return <section className="br-stack" aria-label={presentation.lookbook?'Shoppable lookbook':'Rebuilt presentation'}>
  <h3>{presentation.title}</h3>
  <p>{presentation.introduction}</p>
  {presentation.sections.map((section,index)=>{
   const {image,video,hotspots}=section
   const eligible=section.skus.filter(sku=>products.get(sku)?.eligible)
   return <section className="br-stack" key={index}>
    <h4 data-lookbook-empty={presentation.lookbook&&eligible.length===0?'':undefined}>{section.title}</h4>
    <p>{section.text}</p>
    {image&&<div className="br-lookbook-image">
     <img src={image.src} alt={image.alt}/>
     {hotspots?.map(({sku,x,y},index)=>{
      const style={left:`clamp(1rem, ${x}%, calc(100% - 1rem))`,top:`clamp(1rem, ${y}%, calc(100% - 1rem))`}
      const label=`${products.get(sku)?.name??sku} · ${sku}`
      return products.get(sku)?.eligible
       ? <a key={sku} className="br-lookbook-hotspot" data-lookbook-sku={sku} style={style} href={`#${productAnchor(sku)}`} aria-label={`View ${label}`}>{index+1}</a>
       : <span key={sku} className="br-lookbook-hotspot br-lookbook-unavailable" style={style} aria-hidden="true">{index+1}</span>
     })}
    </div>}
    {video&&<video className="br-lookbook-video" src={video.src} controls playsInline preload="metadata" aria-label={video.label}/>}
    {image?<ol>{section.skus.map(sku=><li key={sku}>{sku}{!products.get(sku)?.eligible&&' · Unavailable'}</li>)}</ol>
     :<div className="br-actions">{section.skus.map(sku=>products.get(sku)?.eligible
      ? <a key={sku} data-lookbook-sku={presentation.lookbook?sku:undefined} href={`#${productAnchor(sku)}`}>{sku} · View product</a>
      : <span key={sku}>{sku} · Unavailable</span>)}</div>}
   </section>
  })}
 </section>
}

/** Functional controls inherit the existing Barrow cards, forms and matrix; no new visual system. */
export function LineSheets({accounts,merchant,canCampaign=merchant,offlineRep=false,version,onPrepared}:{accounts:Account[];merchant:boolean;canCampaign?:boolean;offlineRep?:boolean;version:unknown;onPrepared:()=>void}) {
 const [accountId,setAccount]=useState(accounts[0]?.id??''),[list,setList]=useState<any[]>([]),[sheet,setSheet]=useState<Sheet|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[refresh,setRefresh]=useState(0)
 const [cart,setCart]=useState<any[]>([]),[corrections,setCorrections]=useState<Record<string,string>>({})
 const [quantities,setQuantities]=useState<Record<string,string>>({}),[packs,setPacks]=useState<Record<string,string>>({}),[preview,setPreview]=useState<any>(null),[mode,setMode]=useState('replace'),[paste,setPaste]=useState(''),[reference,setReference]=useState('')
 const [deliveryId,setDelivery]=useState<string|null>(null)
 const [publishingLookbook,setPublishingLookbook]=useState(false),[collections,setCollections]=useState([0])
 const nextCollection=useRef(1)
 const root=useRef<HTMLDivElement>(null)
 useEffect(()=>{if(!accountId)return;let current=true;setError('');setSheet(null);void request<any>(`/api/barrow/line-sheets?accountId=${encodeURIComponent(accountId)}`).then(value=>{if(current)setList(value.sheets)}).catch(cause=>{if(current)setError(errorMessage(cause))});return()=>{current=false}},[accountId,version,refresh])
 useEffect(()=>{const id=new URLSearchParams(window.location.search).get('campaignDelivery');if(!id)return;void action(async()=>{const value=await request<any>(`/api/barrow/campaign-deliveries/${id}`);setAccount(value.accountId);setDelivery(id);await open(value.id,id);setQuantities(Object.fromEntries((value.suggestions??[]).map((l:any)=>[l.sku,String(l.quantity)])))})},[])
 useEffect(()=>{
  if(!sheet||merchant)return
  const seen=new Set<string>(),pending=new Set<string>();let timer:ReturnType<typeof setTimeout>|undefined
  const observer=new IntersectionObserver(entries=>{
   let view=false
   for(const entry of entries)if(entry.isIntersecting){
    observer.unobserve(entry.target)
    const {sku,lookbookSku}=(entry.target as HTMLElement).dataset,product=lookbookSku??sku
    if(!product){view=true;continue}
    if(!seen.has(product)){seen.add(product);pending.add(product);view=true}
   }
   if(view&&!timer)timer=setTimeout(()=>{const skus=[...pending];pending.clear();timer=undefined;void command('sheet.view',{sheetId:sheet.id,revision:sheet.revision,kind:'view',skus}).catch(cause=>setError(errorMessage(cause)))},150)
  },{threshold:0.5})
  root.current?.querySelectorAll(sheet.presentation?.lookbook?'[data-lookbook-sku], [data-lookbook-empty]':'[data-sku]').forEach(el=>observer.observe(el))
  return()=>{observer.disconnect();if(timer)clearTimeout(timer)}
 },[sheet,merchant])
 async function action(work:()=>Promise<void>){setBusy(true);setError('');try{await work()}catch(cause){setError(errorMessage(cause));if((cause as {status?:number})?.status===404){setSheet(null);setPreview(null)}}finally{setBusy(false)}}
 async function open(id:string,recipientId:string|null=null){setDelivery(recipientId);await action(async()=>{const value=await request<Sheet>(`/api/barrow/line-sheets/${id}`);await command('sheet.view',{sheetId:value.id,revision:value.revision,kind:'open',skus:[]});setSheet(value);setPreview(null);setQuantities({});setPacks({});setPaste('');setCart([]);setCorrections({})})}
 async function publish(event:FormEvent<HTMLFormElement>){
  event.preventDefault()
  const data=new FormData(event.currentTarget)
  await action(async()=>{
   const lookbook=publishingLookbook?await lookbookInput(data,collections):undefined
   const editorial=String(data.get('presentation')||'').trim()
   const skus=lookbook?[...new Set(lookbook.sections.flatMap(section=>section.hotspots.map(spot=>spot.sku)))]:String(data.get('skus')).split(/[,\s]+/).filter(Boolean)
   await command('sheet.publish',{accountId,profileId:data.get('profileId')||undefined,name:data.get('name'),season:data.get('season'),display:data.get('display'),shipStart:data.get('shipStart'),shipEnd:data.get('shipEnd'),skus,packs:JSON.parse(String(data.get('packs')||'[]')),presentation:lookbook??(editorial?JSON.parse(editorial):undefined)})
   setRefresh(n=>n+1)
  })
 }
 async function review(){if(!sheet)return;await action(async()=>{const result=await command('sheet.preview',{sheetId:sheet.id,revision:sheet.revision,...(paste.trim()?{csv:paste}:{lines:Object.entries(quantities).filter(([,n])=>Number(n)>0).map(([sku,n])=>({sku,quantity:Number(n),...(sheet.suggestions?.find(l=>l.sku===sku)?.unit?{unit:sheet.suggestions.find(l=>l.sku===sku)!.unit}:{})})),packs:Object.entries(packs).filter(([,n])=>Number(n)>0).map(([id,n])=>({id,quantity:Number(n)}))}),mode,cart,set:corrections});setPreview(result)})}
 const rows=sheet?groupStyles(sheet.items.map(item=>({...item,unitCents:item.unitCents??0})) as CatalogueItem[],sheet.currency).rows:[]
 return <section className="br-stack" aria-label="Seasonal line sheets" ref={root}>
  {error&&<Notice error>{error}</Notice>}
  <label>Line-sheet account<select aria-label="Line-sheet account" value={accountId} onChange={e=>setAccount(e.target.value)} disabled={busy}>{accounts.map(a=><option key={a.id} value={a.id}>{a.value.name}</option>)}</select></label>
  {merchant&&accountId&&<>
   <details className="br-card"><summary>Import recipient price book</summary><form className="br-stack" onSubmit={e=>{e.preventDefault();const csv=String(new FormData(e.currentTarget).get('csv'));void action(async()=>{const account=await request<Account>(`/api/barrow/accounts/by-id/${encodeURIComponent(accountId)}`);await command('price-book.import',{accountId,revision:account.revision,csv});setRefresh(n=>n+1)})}}><label>Price book CSV<textarea name="csv" rows={6} required placeholder={'sku,currency,unitCents,msrpCents,minQty\nJV-2214-S,USD,4800,9600,1'}/></label><p>Use one currency per book. Rows replace the effective assortment. Blank MSRP clears it. Add casePack and increment to set packing rules or leave those columns out to keep the existing rules. These CSVs omit scheduled revisions, selling units and pricing adjustments. Publish a new sheet after book edits.</p><button disabled={busy}>Import price book</button><a href={`/api/barrow/price-book.csv?accountId=${encodeURIComponent(accountId)}`}>Export price book CSV</a><a href={`/api/barrow/price-book.csv?accountId=${encodeURIComponent(accountId)}&packing=1`}>Export price book with packing rules</a></form></details>
   <details className="br-card"><summary>Publish line sheet or lookbook</summary><form className="br-form-grid" onSubmit={e=>void publish(e)}>
    <label>Publication type<select value={publishingLookbook?'lookbook':'sheet'} onChange={e=>setPublishingLookbook(e.target.value==='lookbook')}><option value="sheet">Seasonal line sheet</option><option value="lookbook">Shoppable lookbook</option></select></label>
    <label>Buying profile ID (optional)<input name="profileId"/></label>
    <label>{publishingLookbook?'Share name':'Sheet name'}<input name="name" required maxLength={100}/></label><label>Season<input name="season" required maxLength={80}/></label>
    <label>Sheet prices<select aria-label="Sheet prices" name="display"><option value="both">Wholesale and MSRP with margin</option><option value="wholesale">Wholesale only</option><option value="retail">Retail only</option></select></label>
    <label>Ship start<input name="shipStart" type="date" required/></label><label>Ship end<input name="shipEnd" type="date" required/></label>
    {publishingLookbook?<>
     <label className="br-full">Lookbook title<input name="lookbook-title" required maxLength={100}/></label>
     <label className="br-full">Introduction<textarea name="introduction" required maxLength={3000} rows={3}/></label>
     {collections.map((id,index)=><fieldset key={id} className="br-full br-form-grid">
      <legend>Collection {index+1}</legend>
      <label>Collection title<input name={`title-${id}`} required maxLength={100}/></label>
      <label>Collection text<textarea name={`text-${id}`} required maxLength={3000} rows={3}/></label>
      <label>Editorial image (JPEG)<input name={`image-${id}`} type="file" accept="image/jpeg"/></label>
      <label>Image description<input name={`alt-${id}`} maxLength={200}/></label>
      <label>Editorial video (MP4)<input name={`video-${id}`} type="file" accept="video/mp4"/></label>
      <label>Video description<input name={`video-label-${id}`} maxLength={200}/></label>
      <label className="br-full">Product hotspots<textarea name={`hotspots-${id}`} required rows={4}/><small>One per line. Enter the exact SKU, horizontal position and vertical position as percentages. Example: JV-2214-S, 25, 50.</small></label>
      {collections.length>1&&<button type="button" className="br-secondary" onClick={()=>setCollections(rows=>rows.filter(row=>row!==id))}>Remove collection {index+1}</button>}
     </fieldset>)}
     <button type="button" className="br-secondary" disabled={busy||collections.length>=20} onClick={()=>setCollections([...collections,nextCollection.current++])}>Add collection</button>
     <p>Describe each uploaded file. Use JPEG images up to 200 KiB each and short MP4 clips, with up to 768 KiB of media per lookbook.</p>
    </>:<>
     <label className="br-full">Variant SKUs<textarea aria-label="Variant SKUs" name="skus" required rows={3}/><small>Exact eligible SKUs, separated by commas or whitespace.</small></label>
     <label className="br-full">Size runs and fixed assortment packs (optional JSON)<textarea name="packs" rows={5} placeholder={'[{"id":"run","name":"Small to large","kind":"run","lines":[{"sku":"JV-2214-S","quantity":1},{"sku":"JV-2214-M","quantity":2}]}]'}/></label>
     <label className="br-full">Presentation collections (optional JSON)<textarea name="presentation" rows={5} aria-label="Presentation collections"/><small>Title, introduction and sections with a title, text and exact sheet SKUs.</small></label>
    </>}
    <button disabled={busy}>Publish for this account</button>
    <p>Only this account’s signed-in purchasers and authorized supplier staff may open the share. {publishingLookbook?'Buyers see their current prices and availability.':'Publishing freezes the prices and columns. Availability stays live.'}</p>
   </form></details>
  </>}
  <div className="br-actions">{list.map(s=><button key={s.id} className="br-secondary" disabled={busy||s.state!=='published'} onClick={()=>void open(s.id)}>{s.name} · {s.season} · {s.currency}{s.state==='revoked'?' · Revoked':''}</button>)}</div>
  {canCampaign&&<Campaigns accountId={accountId} sheetId={sheet?.id} version={version}/>}
  {list.length===0&&<p>No published sheets for this account.</p>}
  {sheet&&<article className="br-card br-stack" aria-label={sheet.presentation?.lookbook?'Published lookbook':'Published line sheet'}>
   <h2>{sheet.name}</h2>{sheet.buyingProfile&&<p>{sheet.buyingProfile.brandName} · Seller {sheet.buyingProfile.seller.legalName} · {sheet.buyingProfile.currency}</p>}<p>{sheet.season} · {sheet.currency} · Ship {sheet.shipStart} to {sheet.shipEnd}</p><p className="br-quiet-text">Revision {sheet.revision}. Stock is observed, never reserved. Totals use wholesale only.</p>
   <div className="br-actions"><a href={`/api/barrow/line-sheets/${sheet.id}.pdf`}>Account PDF</a><a href={`/api/barrow/line-sheets/${sheet.id}.csv`}>Matrix order form CSV</a>{merchant&&<button className="br-secondary" disabled={busy} onClick={()=>void action(async()=>{await command('sheet.revoke',{sheetId:sheet.id,revision:sheet.revision});setRefresh(n=>n+1)})}>Revoke share</button>}</div>
   {offlineRep&&<OfflineDownload key={sheet.id+sheet.revision} accountId={sheet.accountId} sheetId={sheet.id} />}
   {sheet.presentation&&<EditorialPresentation sheet={sheet}/>}
   {rows.map(row=><div className="br-table-wrap" key={row.key}><table><caption>{row.name} · {row.key}</caption><thead><tr>{row.sizes.map(size=><th key={size} scope="col">{size}</th>)}</tr></thead><tbody><tr>{row.sizes.map(size=>{const item=sheet.items.find(i=>i.sku===row.cells[size].sku)!;return <td key={size} data-sku={item.sku} id={productAnchor(item.sku)} tabIndex={-1}>
    <p>{item.sku}{!item.eligible?' · Unavailable':''}</p>{item.unitCents!==undefined&&<p>Wholesale {money(item.unitCents,sheet.currency)}</p>}{'msrpCents'in item&&<p>MSRP {item.msrpCents===null?'absent':money(item.msrpCents!,sheet.currency)}</p>}{'marginBps'in item&&<p>Margin {item.marginBps===null?'absent':(item.marginBps!/100).toFixed(2)+'%'}</p>}
    <p>Available {item.available} {item.unit} · min. {item.minQty}{item.casePack?` · pack ${item.casePack}`:''}{item.increment?` · increment ${item.increment}`:''}</p>
    <label>{size} quantity for {row.name}{sheet.suggestions?.find(l=>l.sku===item.sku)?.unit?` in ${sheet.suggestions.find(l=>l.sku===item.sku)!.unit}`:''}<input type="number" min="0" step="1" value={quantities[item.sku]??''} disabled={busy||!item.eligible} onChange={e=>{setQuantities({...quantities,[item.sku]:e.target.value});setPreview(null);setCorrections({})}}/></label>
   </td>})}</tr></tbody></table></div>)}
   {sheet.packs.map(pack=><label key={pack.id}>{pack.name} · {pack.kind} ({pack.lines.map(l=>`${l.sku} × ${l.quantity}`).join(', ')})<input aria-label={`${pack.name} pack count`} type="number" min="0" step="1" value={packs[pack.id]??''} onChange={e=>{setPacks({...packs,[pack.id]:e.target.value});setPreview(null);setCorrections({})}}/></label>)}
   <details><summary>Upload filled order form</summary><input type="file" accept=".csv,text/csv" aria-label="Filled matrix order form" onChange={e=>{const file=e.target.files?.[0];if(file)void file.text().then(setPaste)}}/><label>Order form CSV<textarea value={paste} onChange={e=>{setPaste(e.target.value);setPreview(null)}} rows={5}/></label></details>
   <label>Cart choice<select value={mode} onChange={e=>{setMode(e.target.value);setPreview(null)}}><option value="replace">Replace cart</option><option value="merge">Merge into reviewed cart</option></select></label>
   <button disabled={busy} onClick={()=>void review()}>Preview sheet cart</button>
   {preview&&<section className="br-stack" aria-label="Line-sheet cart preview"><h3>Cart preview</h3>{preview.rows.filter((r:any)=>r.status==='error').map((r:any)=><p role="alert" key={r.ref}>{r.message}</p>)}{preview.lines.map((line:any)=><div key={line.key}><p>{line.sku} × {line.quantity} · Wholesale {money(line.lineCents,preview.currency)}{line.combined?` · ${line.combined}`:''}</p>{line.problem&&<p role="alert">{line.problem}</p>}{line.choices?.map((n:string)=><button key={n} disabled={busy} onClick={()=>void action(async()=>{setCorrections({...corrections,[line.key]:n});setPreview(await command('sheet.preview',{sheetId:sheet.id,revision:sheet.revision,csv:paste||undefined,lines:Object.entries(quantities).filter(([,q])=>Number(q)>0).map(([sku,q])=>({sku,quantity:Number(q),...(sheet.suggestions?.find(l=>l.sku===sku)?.unit?{unit:sheet.suggestions.find(l=>l.sku===sku)!.unit}:{})})),packs:Object.entries(packs).filter(([,q])=>Number(q)>0).map(([id,q])=>({id,quantity:Number(q)})),mode,set:{...corrections,[line.key]:n},cart}))})}>Use {n} for {line.sku}</button>)}</div>)}<p>Wholesale total {money(preview.totalCents,preview.currency)}</p><button disabled={busy||!preview.ready} onClick={()=>{setCart(preview.cart);setPreview(null)}}>Keep reviewed cart for merge</button><label>PO reference<input value={reference} onChange={e=>setReference(e.target.value)}/></label><button disabled={busy||!preview.ready||!preview.cart} onClick={()=>void action(async()=>{await command('order.prepare',{accountId:sheet.accountId,profileId:sheet.buyingProfile?.id,lineSheetId:sheet.id,lineSheetRevision:sheet.revision,...(deliveryId?{campaignDeliveryId:deliveryId}:{}),reference,requestedDate:sheet.shipStart,cancelAfter:sheet.shipEnd,lines:preview.cart});onPrepared()})}>Prepare sheet order</button></section>}
  </article>}
 </section>
}
