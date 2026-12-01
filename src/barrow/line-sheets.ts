import { type BookCurrency } from './currency-codes'
import { resolveBuyingProfile, orderBuyingProfile, type BuyingProfileSnapshot } from './buying-profiles'
import { catalogXlsx } from './catalog-maintenance-workbook'
import type { Bindings } from '../auth.server'
import { account } from './accounts'
import { audit, commit, changed } from './access'
import { supplierDate, fail, integer, requirePerson, text, type Actor, type Account } from './model'
import { companyRightsGuard, requireCompanyRight } from './company-policy'
import { catalogue } from './pier'
import { now } from './clock'
import { csvText } from './cart-csv'
import { previewCart, orderForm } from './cart-import'
import { displayMode, marginBps, priceLabels, type PriceDisplay } from './price-display'
import { textPdf, imagePdf, type PdfEntry } from './pdf'
import { editorialMediaResponse, presentation, type EditorialMedia, type Presentation } from './presentation'
import { variantAttributes } from './variant-attributes'
import { readImages, type ImageRef } from './product-images'
import { catalogSetting, catalogStore } from './catalog-maintenance-model'
import { catalogSeasonGuard } from './catalog-seasons'

export type Sheet = {catalogSeason?: import('./catalog-seasons').CatalogSeason;buyingProfile?:BuyingProfileSnapshot;campaignId?:string;suggestions?:{sku:string;quantity:number;unit?:string}[];presentation?:Presentation;editorialMedia?:EditorialMedia[];imageRefs?:Record<string,ImageRef>;id:string;revision:string;accountId:string;name:string;season:string;display:PriceDisplay;state:'published'|'revoked';publishedAt:string;publishedBy:string;bookRevision:string;bookEffectiveFrom?:string;currency:BookCurrency;shipStart:string;shipEnd:string;items:Awaited<ReturnType<typeof catalogue>>['items'];packs:{id:string;name:string;kind:'run'|'assortment';lines:{sku:string;quantity:number}[]}[]}
function merchant(actor:Actor) {
 requirePerson(actor)
 if(!['owner','admin'].includes(actor.role)&&actor.staff?.role!=='sales-manager')fail('FORBIDDEN','Only the supplier owner, admin or scoped sales manager may publish or revoke line sheets.',403)
}
export async function storedSheet(env:Bindings,actor:Actor,id:string,includeRevoked=false):Promise<Sheet> {
 requirePerson(actor)
 const row=await env.DB.prepare('SELECT value_json,revision FROM bw_line_sheets WHERE id=?').bind(id).first<{value_json:string;revision:string}>()
 if(!row)fail('NOT_FOUND','Line sheet not found.',404)
 const sheet={...JSON.parse(row.value_json),revision:row.revision} as Sheet
 await account(env.DB,actor,sheet.accountId)
 await requireCompanyRight(env.DB,actor,sheet.accountId,'purchasing')
 await resolveBuyingProfile(env.DB,actor,await account(env.DB,actor,sheet.accountId),sheet.buyingProfile?.id)
 if(sheet.state!=='published'&&!includeRevoked)fail('NOT_FOUND','Line sheet not found.',404)
 return sheet
}
/** Seasonal sheets freeze their book. Lookbooks reference their original assortment in the current book. */
async function offered(env:Bindings,actor:Actor,sheet:Sheet) {
 const selected=(await resolveBuyingProfile(env.DB,actor,await account(env.DB,actor,sheet.accountId),sheet.buyingProfile?.id)).selected,live=await catalogue(env,selected),catalog=await catalogStore(env.DB)
 const lookbook=sheet.presentation?.lookbook
 const removed=new Set(catalog.listings.filter(row=>row.listing==='removed').map(row=>row.sku))
 const currentBySku=new Map(live.items.filter(row=>!removed.has(row.sku)).map(row=>[row.sku,row]))
 const items=sheet.items.map(item=>{
  const candidate=currentBySku.get(item.sku)
  const current=lookbook||candidate?.itemId===item.itemId ? candidate : undefined
  return {...(lookbook&&current?current:item),eligible:Boolean(current),available:current?.available??'0',warehouses:current?.warehouses??[],incoming:current?.incoming??[]}
 })
 return {selected,catalogue:{...live,items,currency:lookbook?live.currency:sheet.currency}}
}
function publicSheet(sheet:Sheet,{selected,catalogue:{items,currency,catalogSeason}}:Awaited<ReturnType<typeof offered>>) {
 const content=sheet.presentation&&{...sheet.presentation,sections:sheet.presentation.sections.map((section,index)=>{
  const media=sheet.editorialMedia?.[index],path=`/api/barrow/line-sheets/${sheet.id}/media/${index}`
  return {...section,...(media?.image?{image:{src:path+'/image',alt:media.image.alt}}:{}),...(media?.video?{video:{src:path+'/video',label:media.video.label}}:{})}
 })}
 return {catalogSeason:sheet.presentation?.lookbook?catalogSeason:sheet.catalogSeason,buyingProfile:sheet.presentation?.lookbook?selected.buyingProfile:sheet.buyingProfile,campaignId:sheet.campaignId,suggestions:sheet.suggestions,id:sheet.id,revision:sheet.revision,accountId:sheet.accountId,name:sheet.name,season:sheet.season,display:sheet.display,currency,shipStart:sheet.shipStart,shipEnd:sheet.shipEnd,publishedAt:sheet.publishedAt,packs:sheet.packs,presentation:content,items:items.map(item=>{
  const showPrice=!sheet.presentation?.lookbook||item.eligible
  return {itemId:item.itemId,eligible:item.eligible,sku:item.sku,name:item.name,barcode:item.barcode,unit:item.unit,minQty:item.minQty,casePack:item.casePack,increment:item.increment,available:item.available,incoming:item.incoming,...(showPrice&&sheet.display!=='retail'?{unitCents:item.unitCents}:{}),...(showPrice&&sheet.display!=='wholesale'?{msrpCents:item.msrpCents??null}:{}),...(showPrice&&sheet.display==='both'?{marginBps:marginBps(item.unitCents,item.msrpCents)}:{})}
 })}
}
export async function listSheets(env:Bindings,actor:Actor,accountId:string) {
 requirePerson(actor)
 const base=await account(env.DB,actor,accountId)
 await requireCompanyRight(env.DB,actor,accountId,'purchasing')
 const rows=await env.DB.prepare("SELECT id,revision,json_remove(value_json,'$.editorialMedia') AS value_json FROM bw_line_sheets WHERE account_id=? ORDER BY rowid DESC").bind(accountId).all<{id:string;revision:string;value_json:string}>()
 const visible=[]
 for(const row of rows.results){
  const s=JSON.parse(row.value_json) as Sheet,lookbook=s.presentation?.lookbook===true
  if(s.state!=='published'&&!(['owner','admin'].includes(actor.role)&&!actor.staff))continue
  try{
   const {selected}=await resolveBuyingProfile(env.DB,actor,base,s.buyingProfile?.id)
   visible.push({id:row.id,revision:row.revision,name:s.name,season:s.season,state:s.state,display:s.display,currency:lookbook?selected.value.currency??'USD':s.currency,lookbook})
  }catch{continue}
 }
 return {sheets:visible}
}
export async function readSheet(env:Bindings,actor:Actor,id:string) {
 const sheet=await storedSheet(env,actor,id),live=await offered(env,actor,sheet)
 return {...publicSheet(sheet,live),observedAt:live.catalogue.observedAt}
}
export async function sheetMedia(env:Bindings,actor:Actor,request:Request,id:string,index:number,type:'image'|'video') {
 const sheet=await storedSheet(env,actor,id),file=sheet.editorialMedia?.[index]?.[type]
 if(!file)fail('NOT_FOUND','Lookbook media not found.',404)
 return editorialMediaResponse(request,type,file.contentBase64)
}
export function publishedSheetGuard(db:D1Database,sheet:Sheet) {
 return db.prepare("INSERT INTO bw_guard(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM bw_line_sheets WHERE id=? AND revision=? AND json_extract(value_json,'$.state')='published') THEN 1 ELSE 0 END").bind(sheet.id,sheet.revision)
}
export function listedSheetItemsGuard(db:D1Database,lines:{sku:string}[]) {
 return db.prepare(`INSERT INTO bw_guard(value) SELECT CASE WHEN NOT EXISTS(
  SELECT 1 FROM bw_settings s,json_each(s.value_json) item WHERE s.key=? AND json_extract(item.value,'$.listing')='removed'
  AND json_extract(item.value,'$.sku') IN (SELECT value FROM json_each(?))
 ) THEN 1 ELSE 0 END`).bind(catalogSetting,JSON.stringify(lines.map(line=>line.sku)))
}
export async function lookbookOrderListingGuards(db:D1Database,accountId:string,sheetId:string,lines:{sku:string}[]) {
 const lookbook=await db.prepare("SELECT 1 FROM bw_line_sheets WHERE id=? AND account_id=? AND json_extract(value_json,'$.presentation.lookbook')=1").bind(sheetId,accountId).first()
 if(!lookbook)return []
 const removed=new Set((await catalogStore(db)).listings.filter(row=>row.listing==='removed').map(row=>row.sku))
 if(lines.some(line=>removed.has(line.sku)))fail('PRICE_CHANGED','A lookbook item was retired. Prepare a new draft with the current assortment.')
 return [listedSheetItemsGuard(db,lines)]
}
export async function sheetDownload(env:Bindings,actor:Actor,id:string,format:'pdf'|'csv'|'xlsx') {
 const sheet=await storedSheet(env,actor,id)
 return sheetDocument(env,actor,sheet,format)
}
export async function sheetDocument(env:Bindings,actor:Actor,sheet:Sheet,format:'pdf'|'csv'|'xlsx'){
 const live=await offered(env,actor,sheet)
 let body:string|Uint8Array<ArrayBuffer>
 if(format==='xlsx'){const items=publicSheet(sheet,live).items;body=catalogXlsx([['SKU','Currency',...(sheet.display!=='retail'?['Wholesale minor units']:[]),...(sheet.display!=='wholesale'?['MSRP minor units']:[])],...items.map(item=>[item.sku,live.catalogue.currency,...(sheet.display!=='retail'?[String(item.unitCents??'')]:[]),...(sheet.display!=='wholesale'?[String(item.msrpCents??'')]:[])])])}
 else if(format==='csv')body=orderForm(live.selected,live.catalogue.items.filter(item=>!sheet.presentation?.lookbook||item.eligible),{layout:'matrix'}).csv
 else body=textPdf([sheet.name,...(sheet.buyingProfile?[`${sheet.buyingProfile.brandName} | Seller ${sheet.buyingProfile.seller.legalName} | Profile ${sheet.buyingProfile.name}`]:[]),`${sheet.season} | Account ${sheet.accountId} | Revision ${sheet.revision}`,`Ship window ${sheet.shipStart} to ${sheet.shipEnd} | ${sheet.currency}`,...live.catalogue.items.flatMap(item=>[`${item.sku} | ${item.name}`,priceLabels(item,sheet.currency,sheet.display),`Available ${item.available} ${item.unit}; minimum ${item.minQty}${item.casePack?`; case pack ${item.casePack}`:''}${item.increment?`; increment ${item.increment}`:''}`]),...sheet.packs.flatMap(pack=>[`${pack.kind}: ${pack.name}`,pack.lines.map(line=>`${line.sku} x ${line.quantity}`).join(', ')]),'Availability is observed, never reserved. Order totals use wholesale prices only.'].flatMap(line=>line.match(/.{1,82}(?:\s|$)|.{1,82}/g)?.map(part=>part.trimEnd())??['']))
 if(format==='pdf'&&sheet.presentation){
  const {items,currency}=live.catalogue,profile=sheet.presentation.lookbook?live.selected.buyingProfile:sheet.buyingProfile
  const entries:PdfEntry[]=[...(profile?[`Seller ${profile.seller.legalName} | ${profile.currency}`]:[]),sheet.presentation.title,sheet.presentation.introduction,`${sheet.name} | ${currency} | Account ${sheet.accountId}`]
  for(const section of sheet.presentation.sections){entries.push(section.title,section.text);for(const sku of section.skus){const item=items.find(item=>item.sku===sku)!;entries.push(`${sku} | ${item.name} | ${item.eligible?'Live stock '+item.available:'Unavailable'}`);if(item.eligible||!sheet.presentation.lookbook)entries.push(priceLabels(item,currency,sheet.display));const image=sheet.imageRefs?.[sku];if(image)entries.push({image:image.sha256})}}
  const wrapped=entries.flatMap<PdfEntry>(entry=>typeof entry==='string'?entry.match(/.{1,82}(?:\s|$)|.{1,82}/g)?.map(part=>part.trimEnd())??['']:[entry])
  body=imagePdf(wrapped,await readImages(env.DB,Object.values(sheet.imageRefs??{})))
 }
 return new Response(body,{headers:{'content-type':format==='pdf'?'application/pdf':format==='xlsx'?'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'text/csv; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','content-disposition':`attachment; filename="line-sheet-${sheet.id}.${format}"`}})
}
const date=(v:unknown)=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v)fail('INPUT','Use valid YYYY-MM-DD ship dates.',400);return v}
export async function sheetCommand(env:Bindings,actor:Actor,type:string,p:any) {
 requirePerson(actor)
 if(type==='sheet.publish') {
  merchant(actor)
  const base=await account(env.DB,actor,text(p.accountId,'Account')),profile=await resolveBuyingProfile(env.DB,actor,base,p.profileId),selected=profile.selected,live=await catalogue(env,selected)
  const skus=p.skus
  if(!Array.isArray(skus)||!skus.length||skus.length>100||new Set(skus).size!==skus.length||skus.some(sku=>!live.items.some(item=>item.sku===sku)))fail('INPUT','Choose distinct eligible variant SKUs for this recipient.',400)
  const shipStart=date(p.shipStart),shipEnd=date(p.shipEnd)
  if(shipEnd<shipStart)fail('INPUT','Ship end must follow ship start.',400)
  if(p.packs!==undefined&&(!Array.isArray(p.packs)||p.packs.length>30))fail('INPUT','Use up to 30 size runs or fixed assortment packs.',400)
  const packs:Sheet['packs']=(p.packs??[]).map((pack:any)=>{
   if(!['run','assortment'].includes(pack?.kind)||!Array.isArray(pack.lines)||!pack.lines.length||pack.lines.length>100)fail('INPUT','Each pack needs a kind and exact SKU quantities.',400)
   const lines=pack.lines.map((line:any)=>({sku:text(line.sku,'Pack SKU',100),quantity:integer(line.quantity,'Pack quantity',1,10000)}))
   if(new Set(lines.map((line:{sku:string})=>line.sku)).size!==lines.length||lines.some((line:{sku:string})=>!skus.includes(line.sku)))fail('INPUT','Pack variants must be distinct sheet SKUs.',400)
   return {id:text(pack.id,'Pack ID',100),name:text(pack.name,'Pack name',100),kind:pack.kind,lines}
  })
  if(new Set(packs.map(pack=>pack.id)).size!==packs.length)fail('INPUT','Use unique pack IDs.',400)
  const editorial=await presentation(p.presentation,skus),attributes=await variantAttributes(env.DB)
  const items=live.items.filter(item=>skus.includes(item.sku))
  const imageRefs=Object.fromEntries(items.flatMap(item=>{
   const image=item.catalogRevision ? item.image : attributes.variants[item.sku]?.image
   return image?[[item.sku,image]]:[]
  }))
  const id=crypto.randomUUID(),revision=crypto.randomUUID(),sheet:Sheet={...(live.catalogSeason?{catalogSeason:live.catalogSeason}:{}),...(selected.buyingProfile?{buyingProfile:selected.buyingProfile}:{}),...(editorial?{...editorial,imageRefs}:{}),id,revision,accountId:selected.id,name:text(p.name,'Sheet name',100),season:text(p.season,'Season',80),display:displayMode(p.display),state:'published',publishedAt:(await now()).toISOString(),publishedBy:actor.id,bookRevision:selected.revision,bookEffectiveFrom:activeBookDate(selected,await now()),currency:live.currency,shipStart,shipEnd,items,packs}
  await commit(env.DB,actor,[profile.guard,catalogSeasonGuard(env.DB,selected.id,await now(),live.catalogSeason?.revision),env.DB.prepare('INSERT INTO bw_guard(value) SELECT CASE WHEN (SELECT revision FROM bw_accounts WHERE id=?)=? THEN 1 ELSE 0 END').bind(selected.id,selected.revision),...(sheet.presentation?.lookbook?[listedSheetItemsGuard(env.DB,sheet.items)]:[]),env.DB.prepare('INSERT INTO bw_line_sheets VALUES(?,?,?,?)').bind(id,selected.id,JSON.stringify(sheet),revision),audit(env.DB,actor,id,'sheet.published',{accountId:selected.id,revision,source:type,reason:`Published ${sheet.name} for this account only, using ${sheet.currency} book ${selected.revision}.`})])
  return {id,revision}
 }
 const sheet=await storedSheet(env,actor,text(p.sheetId,'Line sheet'),type==='sheet.revoke')
 if(p.revision!==sheet.revision)fail('CHANGED','Refresh this line sheet before continuing.')
 if(type==='sheet.revoke') {
  merchant(actor)
  const revision=crypto.randomUUID()
  await commit(env.DB,actor,[env.DB.prepare('UPDATE bw_line_sheets SET value_json=?,revision=? WHERE id=? AND revision=?').bind(JSON.stringify({...sheet,state:'revoked',revision}),revision,sheet.id,sheet.revision),changed(env.DB),audit(env.DB,actor,sheet.id,'sheet.revoked',{accountId:sheet.accountId,revision,source:type,reason:'Supplier revoked this recipient share; every sheet, PDF, form and order door refuses it.'})])
  return {id:sheet.id,revision,state:'revoked'}
 }
 if(type==='sheet.view') {
  const skus=sheet.presentation?.lookbook?new Set(sheet.presentation.sections.flatMap(section=>section.skus)):new Set(sheet.items.map(item=>item.sku))
  if(!['open','view'].includes(p.kind)||!Array.isArray(p.skus)||p.skus.length>100||new Set(p.skus).size!==p.skus.length||p.skus.some((sku:string)=>!skus.has(sku)))fail('INPUT','Record an open or view with only this share’s product SKUs.',400)
  // Only actual buyer activity enters the per-buyer report; supplier previews are not buyer opens.
  if(!['owner','admin'].includes(actor.role)&&!actor.staff){
   const member=await requireCompanyRight(env.DB,actor,sheet.accountId,'purchasing')
   const profile=await resolveBuyingProfile(env.DB,actor,await account(env.DB,actor,sheet.accountId),sheet.buyingProfile?.id)
   await commit(env.DB,actor,[publishedSheetGuard(env.DB,sheet),companyRightsGuard(env.DB,member),profile.guard,env.DB.prepare('INSERT INTO bw_sheet_events VALUES(?,?,?,?,?,?,?)').bind(crypto.randomUUID(),sheet.id,sheet.accountId,actor.id,p.kind,JSON.stringify(p.skus),(await now()).toISOString())])
  }
  return {recorded:true}
 }
 if(type==='sheet.preview') {
  const live=await offered(env,actor,sheet)
  let input=p.csv
  if(input===undefined){
   if(!Array.isArray(p.lines)||p.lines.length>100||p.packs!==undefined&&(!Array.isArray(p.packs)||p.packs.length>30))fail('INPUT','Choose variant quantities or fixed packs.',400)
   const lines=p.lines.map((line:any)=>({sku:text(line.sku,'SKU',100),quantity:integer(line.quantity,'Quantity',1,1000000),...(line.unit?{unit:text(line.unit,'Selling unit',32)}:{})}))
   for(const chosen of p.packs??[]){const pack=sheet.packs.find(pack=>pack.id===chosen.id);if(!pack)fail('INPUT','Pack is not on this sheet.',400);const n=integer(chosen.quantity,'Pack count',1,10000);lines.push(...pack.lines.map(line=>({sku:line.sku,quantity:line.quantity*n})))}
   input=csvText([['sku','unit','quantity'],...lines.map((line:{sku:string;quantity:number;unit?:string})=>[line.sku,line.unit??'',line.quantity])])
  }
  const items=sheet.presentation?.lookbook?live.catalogue.items.filter(item=>item.eligible):live.catalogue.items
  return previewCart(live.selected,{...live.catalogue,items},{...p,csv:input,paste:undefined})
 }
 fail('COMMAND','Unknown line-sheet action.',404)
}
/** Preparation checks the active share. A seasonal sheet also requires its frozen book revision. */
export async function sheetForOrder(env:Bindings,actor:Actor,p:any,selected:Account) {
 const sheet=await storedSheet(env,actor,text(p.lineSheetId,'Line sheet'))
 if(sheet.buyingProfile?.id!==selected.buyingProfile?.id)fail('SELLER_MIX','This sheet belongs to a different buying profile.')
 if(sheet.accountId!==selected.id)fail('NOT_FOUND','Line sheet not found.',404)
 if(!sheet.presentation?.lookbook){
  await orderBuyingProfile(env.DB,actor,await account(env.DB,actor,selected.id),sheet)
  if(sheet.revision!==p.lineSheetRevision||sheet.bookRevision!==selected.revision||sheet.bookEffectiveFrom!==activeBookDate(selected,await now()))fail('CHANGED','The recipient book or sheet changed. Ask the supplier to publish a current sheet before preparing.')
 }else if(sheet.revision!==p.lineSheetRevision)fail('CHANGED','Refresh this lookbook before preparing.')
 const removed=new Set((await catalogStore(env.DB)).listings.filter(row=>row.listing==='removed').map(row=>row.sku))
 if(!Array.isArray(p.lines)||p.lines.some((line:any)=>!sheet.items.some(item=>item.sku===line?.sku)))fail('INPUT','Order only variants on this line sheet.',400)
 if(p.lines.some((line:any)=>removed.has(line.sku)))fail('UNAVAILABLE','A selected presentation or line-sheet item is no longer available.')
 return sheet
}

function activeBookDate(account:Account,at:Date){return account.value.priceRevisions?.filter(row=>row.effectiveFrom<=supplierDate(at)).at(-1)?.effectiveFrom}
