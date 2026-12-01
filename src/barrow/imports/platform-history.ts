import {checkPepperiTargets,parsePepperi,type PepperiInput} from './pepperi'
import {planNuorderReceivables} from './nuorder-receivables'
import {parseNuorder,type NuorderInput} from './nuorder'
import {planNuorderCatalog,nuorderCatalogStatements} from './nuorder-catalog'
import {planWizNative} from './wizcommerce-native'
import {parseWizCommerce,type WizInput} from './wizcommerce'
import type { Bindings } from '../../auth.server'
import { audit, commit } from '../access'
import { effectiveBook } from '../currency'
import { fail, text, type Actor } from '../model'
import { canonicalJson, sha256 } from '../../modules/import-kit/src/d1/index'
import { validateAccountValue, type AccountValue } from './validation'
import { parseSparkLayer, type SparkInput, type PlatformSource, type HistoryDocument } from './sparklayer'

function retainedSource(source:PlatformSource) {
 return source.catalog?{...source,catalog:{...source.catalog,images:source.catalog.images.map(({image,...file})=>{const {base64,...reference}=image;return {...file,image:reference}}),heldImages:source.catalog.heldImages.map(({image,...file})=>{const {base64,...reference}=image;return {...file,image:reference}})}}:source
}
const hash=(value:unknown)=>sha256(canonicalJson(value as any))
type PlatformInput=SparkInput|WizInput|NuorderInput|PepperiInput
type Platform=PlatformSource['system']
function reviewedInput(input:PlatformInput&{fingerprint?:string;reason?:string}) {
 const {fingerprint,reason,...review}=input
 return review
}
function currencyTotals(rows: Array<{currency:string;type:string;totalCents:number;shippingCents:number;quantity:number;openQuantity?:number}>,includeOpen=false) {
 return [...new Set(rows.map(row=>row.currency))].sort().map(currency=>{
  const docs=rows.filter(row=>row.currency===currency)
  return {currency,orders:docs.filter(row=>row.type==='order').length,quotes:docs.filter(row=>row.type==='quote').length,
   totalCents:docs.reduce((n,row)=>n+row.totalCents,0),shippingCents:docs.reduce((n,row)=>n+row.shippingCents,0),
   quantity:docs.reduce((n,row)=>n+row.quantity,0),...(includeOpen?{openQuantity:docs.reduce((n,row)=>n+(row.openQuantity??0),0)}:{})}
 })
}
function documentTotals(documents: HistoryDocument[],includeOpen=false) {
 return currencyTotals(documents.map(doc=>({...doc,quantity:doc.lines.reduce((n,line)=>n+line.quantity,0),
  openQuantity:doc.lines.reduce((n,line)=>n+(line.openQuantity??0),0)})),includeOpen)
}
function statusTotals(rows: Array<Pick<HistoryDocument,'currency'|'type'|'status'|'totalCents'>>) {
 const groups=new Map<string,{currency:string;type:string;status:string;count:number;totalCents:number}>()
 for(const {currency,type,status,totalCents} of rows) {
  const key=JSON.stringify([currency,type,status])
  const group=groups.get(key)??{currency,type,status,count:0,totalCents:0}
  group.count++
  group.totalCents+=totalCents
  groups.set(key,group)
 }
 return [...groups.keys()].sort().map(key=>groups.get(key)!)
}
function pepperiCustomerKeys(facts?: HistoryDocument['sourceFacts']) {
 return [facts?.customerExternalId&&`external:${facts.customerExternalId}`,facts?.customerInternalId&&`internal:${facts.customerInternalId}`]
  .filter((key): key is string=>typeof key==='string'&&key.length>0)
}
export function platformOwner(actor:Actor) {if(actor.agent||actor.staff||actor.role!=='owner')fail('FORBIDDEN','Only the signed-in owner may review incumbent source history.',403)}
const docKey=(source:PlatformSource,id:string,type:string)=>hash([source.system,source.tenant,id,source.system==='wizcommerce'&&type!=='list'?'document':type])
function normalizedHistory(doc:HistoryDocument) {
 const {originals,label:ignoredLabel,...document}=doc as HistoryDocument&{label?:string}
 return {...document,lines:document.lines.map(({original,row,...line})=>line)}
}
const snapshot=async(db:D1Database,query:string)=>(await db.prepare(query).all<any>()).results
async function prepare(env:Bindings,actor:Actor,input:PlatformInput,system:Platform='sparklayer') {
 platformOwner(actor)
 const db=env.DB
 const latest=system==='nuorder'?await db.prepare("SELECT source_json FROM bw_platform_imports WHERE system='nuorder' AND tenant=? ORDER BY created_at DESC,id DESC LIMIT 1").bind(text((input as NuorderInput)?.tenant,'Source tenant',100)).first<{source_json:string}>():null
 const retained=latest?JSON.parse(latest.source_json).catalog?.heldImages??[]:[]
 const retainedHashes=[...new Set<string>(retained.filter((file:any)=>!file.image.base64).map((file:any)=>file.image.sha256))]
 if(retainedHashes.length){const present=(await db.prepare('SELECT sha256 FROM bw_product_images WHERE sha256 IN (SELECT value FROM json_each(?))').bind(JSON.stringify(retainedHashes)).all<{sha256:string}>()).results;if(present.length!==retainedHashes.length)fail('IMPORT_IMAGES','Retained media bytes are unavailable; restore the complete owner archive before applying.')}
 const source=system==='nuorder'?await parseNuorder(input as NuorderInput,retained):system==='wizcommerce'?await parseWizCommerce(input as WizInput):system==='pepperi'?await parsePepperi(input as PepperiInput):parseSparkLayer(input as SparkInput)
 if(system==='pepperi')source.approvalHash=hash(reviewedInput(input))
 const queries={...(system==='nuorder'?{settings:"SELECT key,value_json,revision FROM bw_settings WHERE key IN ('catalog-maintenance','variant-attributes') ORDER BY key"}:{}),accounts:'SELECT id,value_json,revision FROM bw_accounts ORDER BY id',lists:'SELECT * FROM bw_lists ORDER BY id',history:'SELECT * FROM bw_import_history ORDER BY id',links:'SELECT * FROM bw_import_lists ORDER BY system,tenant,source_id',locations:'SELECT * FROM bw_locations ORDER BY id',imports:'SELECT id,system,tenant,source_json FROM bw_platform_imports ORDER BY id'}
 if(system==='pepperi') {
  queries.history="SELECT * FROM bw_import_history WHERE system='pepperi' ORDER BY id"
  queries.imports="SELECT id,system,tenant,'' AS source_json FROM bw_platform_imports WHERE system='pepperi' ORDER BY id"
 }
 const native=Object.fromEntries(await Promise.all(Object.entries(queries).map(async([kind,query])=>[kind,await snapshot(db,query)]))) as Record<keyof typeof queries,any[]>
 const errors:string[]=[],activation=source.activation?planWizNative(source.tenant,source.activation,{accounts:native.accounts,locations:native.locations,imports:native.imports},errors):undefined
 const accounts=activation?.accounts??new Map(native.accounts.map(row=>[row.id,row])),catalog=source.catalog?await planNuorderCatalog(env,source.catalog,errors):undefined,scope=[...new Set([...source.documents,...source.lists].map(row=>row.accountId).concat(source.relatedAccounts??[]))].sort()
 const receivables=source.catalog?await planNuorderReceivables(db,source.catalog.receivables,errors):undefined
 const updates=new Map<string,any>()
 const pepperiAccounts=new Map<string,AccountValue>()
 const at=new Date()
 if(source.pepperi)for(const row of native.accounts) {
  const value=JSON.parse(row.value_json) as AccountValue
  if(value.lifecycle!=='closed')pepperiAccounts.set(row.id,effectiveBook({id:row.id,revision:row.revision,value},at).value)
 }
 const pepperi=source.pepperi?checkPepperiTargets(source.pepperi,pepperiAccounts,errors):undefined
 if(source.pepperi)for(const customer of source.pepperi.customers)
  if(customer.accountId&&!pepperiAccounts.has(customer.accountId))errors.push(`Mapped account ${customer.accountId} is missing or closed.`)
 const blockedPepperiOrders=new Set<string>()
 const retainedPepperi=pepperi?native.history.filter(row=>row.tenant===source.tenant).map(row=>({ ...row, facts:JSON.parse(row.value_json).sourceFacts as HistoryDocument['sourceFacts'] })):[]
 const customerAccounts=new Map<string,Set<string>>()
 function recordCustomer(accountId:string,keys:string[]) {
  for(const key of keys) {
   const owners=customerAccounts.get(key)??new Set<string>()
   owners.add(accountId)
   customerAccounts.set(key,owners)
  }
 }
 for(const row of retainedPepperi)recordCustomer(row.account_id,pepperiCustomerKeys(row.facts))
 for(const id of scope){const row=accounts.get(id);if(!row)errors.push(`Missing mapped account ${id}`);else if(JSON.parse(row.value_json).lifecycle==='closed')errors.push(`Mapped account ${id} is closed; do not restore retired source custody`)}
 for(const book of source.catalog?.priceBooks??[]) {
  const account=accounts.get(book.accountId);if(!account)continue
  const value=JSON.parse(account.value_json)
  if(value.priceRevisions?.length||value.prices.some((price:any)=>price.units?.length||price.pricing)){errors.push(`Account ${book.accountId} has dated book revisions, configured selling units or pricing rules; review these through the native account door before replacing its book`);continue}
  value.currency=book.currency;value.prices=book.prices.map(price=>({...price}));updates.set(book.accountId,value)
 }
 for(const doc of source.documents) {
  const account=accounts.get(doc.accountId)
  if(!account || pepperi&&!pepperiAccounts.has(doc.accountId)){if(pepperi)blockedPepperiOrders.add(doc.id);continue}
  const value=pepperiAccounts.get(account.id)??updates.get(account.id)??JSON.parse(account.value_json)
  for(const line of doc.lines) {
   const price=value.prices.find((price:any)=>price.sku===line.sku)
   if(!price){errors.push(`Account ${account.id} has no mapped price SKU ${line.sku}`);if(pepperi)blockedPepperiOrders.add(doc.id);continue}
   for(const key of ['casePack','increment'] as const)if(line[key]!==undefined) {
    const prior=updates.get(account.id)?.prices.find((p:any)=>p.sku===line.sku)?.[key]
    if(prior!==undefined&&prior!==line[key])errors.push(`Conflicting source ${key} for ${line.sku}`)
    price[key]=line[key];updates.set(account.id,value)
   }
  }
 }
 // Product-level pack rules also apply to entitled SKUs absent from order lines.
 // A source product never creates a price or widens an account's assortment.
 for(const accountId of scope)if(source.catalog) {
  const account=accounts.get(accountId);if(!account)continue
  const value=updates.get(accountId)??JSON.parse(account.value_json)
  for(const product of source.catalog.products) {
   const price=value.prices.find((price:any)=>price.sku===product.sku);if(!price)continue
   for(const key of ['casePack','increment'] as const)if(product[key]!==undefined){price[key]=product[key];updates.set(accountId,value)}
  }
 }
 const documents=source.documents.map(doc=>{
  const sourceKeys=doc.sourceFacts
  const internalId=sourceKeys?.internalId,externalId=sourceKeys?.externalId
  const key=pepperi?docKey(source,internalId?'internal:'+internalId:'external:'+externalId,doc.type):docKey(source,doc.id,doc.type)
  const prior=native.history.find(row=>row.id===key)
  const alias=retainedPepperi.some(row=>row.id!==key&&(internalId&&internalId===row.facts?.internalId || externalId&&externalId===row.facts?.externalId))
  const { originals, ...reviewedDocument }=doc
  const contentHash=hash(pepperi?reviewedDocument:['wizcommerce','nuorder'].includes(source.system)?normalizedHistory(doc):doc)
  if(alias||prior&&prior.content_hash!==contentHash&&!(source.system==='nuorder'&&hash(normalizedHistory(JSON.parse(prior.value_json)))===contentHash)) {
   errors.push(`Source ${doc.type} ${doc.id} changed after import; preserve history and review a distinct source revision`)
   blockedPepperiOrders.add(doc.id)
  }
  if(pepperi&&!blockedPepperiOrders.has(doc.id)) {
   const keys=pepperiCustomerKeys(sourceKeys)
   if(keys.some(key=>[...customerAccounts.get(key)??[]].some(accountId=>accountId!==doc.accountId))) {
    errors.push(`Pepperi order ${doc.id} maps a customer key to a different Barrow account.`)
    blockedPepperiOrders.add(doc.id)
   } else recordCustomer(doc.accountId,keys)
  }
  return {id:key,value:doc,contentHash,exists:Boolean(prior)}
 }).filter(row=>!pepperi||!blockedPepperiOrders.has(row.value.id))
 for(const [id,value] of updates)updates.set(id,validateAccountValue(value))
 if(pepperi) {
  const rules=new Map(pepperi.mapped.map(item=>[item.sku,item]))
  for(const accountId of new Set(documents.filter(doc=>!doc.exists).map(doc=>doc.value.accountId))) {
   const value=pepperiAccounts.get(accountId)!
   const prices=value.prices.map(price=>{
    const {casePack=price.casePack,increment=price.increment}=rules.get(price.sku)??{}
    if(casePack===price.casePack&&increment===price.increment)return price
    return {...price,...(casePack===undefined?{}:{casePack}),...(increment===undefined?{}:{increment})}
   })
   if(!prices.some((price,index)=>price!==value.prices[index]))continue
   if(value.priceRevisions?.length) {
    errors.push(`Account ${accountId} has a dated price book. Review its case packs and increments through Accounts before importing.`)
    continue
   }
   try {updates.set(accountId,validateAccountValue({...value,prices}))}
   catch(error) {
    if(!(error instanceof Error)||!('code' in error)||error.code!=='ACCOUNT_PRICE_RULE')throw error
    errors.push(`Account ${accountId} — ${error.message} Review its minimum and quantity rules in Accounts.`)
   }
  }
 }
 const plannedLists=source.lists.map(list=>{
  const id=docKey(source,list.id,'list'),contentHash=hash(list),prior=native.links.find(row=>row.system===source.system&&row.tenant===source.tenant&&row.source_id===list.id)
  if(prior&&prior.content_hash!==contentHash)errors.push(`Source list ${list.id} changed after import; preserve native edits and use a distinct source ID`)
  if(!prior&&native.lists.some(row=>row.account_id===list.accountId&&row.created_by===actor.id&&row.name.toLowerCase()===list.name.toLowerCase()))errors.push(`A private list named ${list.name} already exists; choose another source name`)
  const value={name:list.name,shared:false,createdBy:actor.id,createdAt:'',updatedBy:actor.id,updatedAt:'',lines:list.lines}
  return {id,sourceId:list.id,accountId:list.accountId,contentHash,value,exists:Boolean(prior)}
 })
 for(const id of scope)if(native.lists.filter(row=>row.account_id===id&&row.created_by===actor.id).length+plannedLists.filter(list=>list.accountId===id&&!list.exists).length>50)errors.push(`Account ${id} exceeds the fifty private lists limit`)
 if(new Set(plannedLists.map(list=>list.accountId+':'+list.value.name.toLowerCase())).size!==plannedLists.length)errors.push('Source lists repeat a name on one account')
 const plannedDocuments=pepperi?documents.map(doc=>doc.value):source.documents
 const pepperiOrders=source.pepperi?.orders.map(order=>({...order,type:'order' as const}))
 const plannedTotals=documentTotals(plannedDocuments,system==='nuorder')
 const totals=pepperiOrders?currencyTotals(pepperiOrders):plannedTotals
 const counts={documents:documents.length,lines:source.documents.reduce((n,doc)=>n+doc.lines.length,0),lists:plannedLists.length,listLines:source.lists.reduce((n,list)=>n+list.lines.length,0)}
 const parentStyles=source.pepperi?.items.filter(item=>item.parent).length??0
 const sourceCounts=source.pepperi?{...counts,documents:source.pepperi.orders.length,lines:source.pepperi.orders.reduce((n,order)=>n+order.lineCount,0),
  variants:source.pepperi.items.filter(item=>!item.parent).length,parentStyles}:counts
 const plannedCounts=pepperi?{...counts,lines:documents.reduce((n,doc)=>n+doc.value.lines.length,0),variants:pepperi.mapped.length,
  parentStyles}:counts
 const byStatus=statusTotals(pepperiOrders??source.documents)
 const entityCounts=source.entities?{customers:source.entities.customers.length,addresses:source.entities.addresses.length,...(source.entities.contacts?.length?{contacts:source.entities.contacts.length}:{}),websiteUsers:source.entities.users.length}:undefined
 const quantityRules=[...updates].flatMap(([accountId,value])=>value.prices.flatMap((price:any)=>{const before=JSON.parse(accounts.get(accountId)!.value_json).prices.find((p:any)=>p.sku===price.sku);const previous={casePack:before?.casePack??null,increment:before?.increment??null},planned={casePack:price.casePack??null,increment:price.increment??null};return JSON.stringify(previous)===JSON.stringify(planned)?[]:[{accountId,sku:price.sku,previous,planned}]}))
 const priceBooks=source.catalog?.priceBooks.map(book=>{const planned=updates.get(book.accountId);return {accountId:book.accountId,currency:book.currency,sourceRows:book.prices.length,plannedRows:planned?.prices.length??0,sourceUnitCents:book.prices.reduce((sum,price)=>sum+price.unitCents,0),plannedUnitCents:planned?.prices.reduce((sum:number,price:any)=>sum+price.unitCents,0)??0}})
 const pepperiReport=source.pepperi?{sheet:source.pepperi.sheet,columns:source.pepperi.columns,items:source.pepperi.items,
  orders:source.pepperi.orders,customers:source.pepperi.customers}:undefined
 const report={...(pepperiReport?{pepperi:pepperiReport,plannedByStatus:statusTotals(plannedDocuments)}:{}),...(receivables?{receivables:receivables.report}:{}),...(catalog?{catalog:catalog.report,priceBooks}:{}),...(activation?{nativeEntities:activation.report}:{}),quantityRules,...(source.invitationCandidates?{invitationCandidates:source.invitationCandidates}:{}),...(entityCounts?{entities:entityCounts}:{}),byStatus,source:sourceCounts,planned:{...plannedCounts,newDocuments:documents.filter(doc=>!doc.exists).length,newLists:plannedLists.filter(list=>!list.exists).length},totals,plannedTotals,matches:!errors.length,scope:source.scope,incomplete:source.incomplete,missing:source.missing,rejectedFields:source.rejectedFields??[] as string[],errors,label:system==='pepperi'?'Retain Pepperi items and order history and apply the reviewed case packs and increments to mapped account prices. Historical orders do not request stock.':system==='nuorder'?'Reviewed native catalog metadata, supplied current price books and quantity rules; orders remain retained source history; no stock reservation, invoice, payment, invitation or outreach':activation?'Reviewed native customers and locations; retained document history; no stock reservation, invoice, payment, invitation or outreach':'Retained source history only; no stock reservation, invoice, payment, invitation or outreach'}
 const custody=retainedSource(source)
 if(pepperi&&new TextEncoder().encode(JSON.stringify(custody)+JSON.stringify(report)).length>1900000) {
  errors.push('Split the Pepperi source into smaller batches so the original files and review can be retained.')
  report.matches=false
 }
 const fingerprint=hash({input:reviewedInput(input),native,source:custody,report,receivables:receivables?.fingerprint??null})
 return {source,native,queries,scope,documents,plannedLists,updates,activation,catalog,receivables,report,fingerprint,pepperi}
}
export async function previewPlatform(env:Bindings,actor:Actor,input:PlatformInput,system:Platform='sparklayer') {
 const {report,fingerprint,pepperi}=await prepare(env,actor,input,system)
 return {...report,fingerprint,...(pepperi?{pepperi:{...report.pepperi,accounts:pepperi.accounts,skus:pepperi.skus}}:{})}
}
export async function readPlatform(env:Bindings,actor:Actor,system?:'pepperi') {
 platformOwner(actor)
 const filter=system?" WHERE system='pepperi'":''
 return {imports:await snapshot(env.DB,`SELECT * FROM bw_platform_imports${filter} ORDER BY created_at,id`),
  history:(await snapshot(env.DB,`SELECT * FROM bw_import_history${filter} ORDER BY id`)).map(row=>({...row,value:JSON.parse(row.value_json),value_json:undefined}))}
}
export async function applyPlatform(env:Bindings,actor:Actor,input:PlatformInput&{fingerprint:string;reason:string},system:Platform='sparklayer') {
 platformOwner(actor)
 const fingerprint=text(input?.fingerprint,'Reviewed fingerprint',64),reason=text(input?.reason,'Approval reason',1000)
 if(!/^[a-f0-9]{64}$/.test(fingerprint))fail('IMPORT_APPROVAL','Supply the exact reviewed fingerprint.',400)
 async function replay() {
  const prior=await env.DB.prepare('SELECT system,source_json FROM bw_platform_imports WHERE fingerprint=?').bind(fingerprint).first<{system:string;source_json:string}>()
  if(!prior)return
  if(system==='pepperi'&&(prior.system!==system||JSON.parse(prior.source_json).approvalHash!==hash(reviewedInput(input))))
   fail('IMPORT_CHANGED','Source or mappings changed. Preview and approve the new fingerprint.')
  return {replayed:true,fingerprint}
 }
 const previous=await replay()
 if(previous)return previous
 const {fingerprint:actual,source,native,queries,scope,documents,plannedLists,updates,activation,catalog,receivables,report}=await prepare(env,actor,input,system)
 if(actual!==fingerprint) {
  if(system==='pepperi'){const winner=await replay();if(winner)return winner}
  fail('IMPORT_CHANGED','Source, mappings or native records changed. Preview and approve the new fingerprint.')
 }
 if(report.errors.length)fail('IMPORT_UNRESOLVED','Resolve every reported source and target error before apply.')
 const db=env.DB,id=crypto.randomUUID(),at=new Date().toISOString(),statements:D1PreparedStatement[]=[]
 for(const [kind,query] of Object.entries(queries)) {
  const rows=native[kind as keyof typeof native],columns=Object.keys(rows[0]??({settings:{key:0,value_json:0,revision:0},accounts:{id:0,value_json:0,revision:0},lists:{id:0,account_id:0,name:0,created_by:0,value_json:0,revision:0},history:{id:0,system:0,tenant:0,source_id:0,document_type:0,account_id:0,value_json:0,content_hash:0,import_id:0},links:{system:0,tenant:0,source_id:0,list_id:0,content_hash:0,account_id:0},locations:{id:0,account_id:0,kind:0,value_json:0,revision:0,is_default:0,archived:0},imports:{id:0,system:0,tenant:0,source_json:0}}[kind as keyof typeof native]))
  statements.push(db.prepare(`INSERT INTO bw_guard(value) SELECT CASE WHEN (SELECT json_group_array(json_array(${columns.join(',')})) FROM (${query}))=? THEN 1 ELSE 0 END`).bind(JSON.stringify(rows.map(row=>columns.map(c=>row[c])))))
 }
 if(receivables)statements.push(...receivables.guards)
 if(catalog)statements.push(...nuorderCatalogStatements(db,catalog,actor.id,at,fingerprint))
 for(const customer of activation?.creates??[]) {
  const value=updates.get(customer.accountId)??customer.value
  statements.push(db.prepare('INSERT INTO bw_accounts VALUES(?,?,?)').bind(customer.accountId,JSON.stringify(value),fingerprint),db.prepare('INSERT INTO bw_company_legacy_accounts VALUES(?)').bind(customer.accountId),audit(db,actor,customer.accountId,'account.saved',{accountId:customer.accountId,revision:fingerprint,source:'wizcommerce.apply',reason}))
 }
 const defaults=new Set(native.locations.filter(row=>row.is_default&&!row.archived).map(row=>row.account_id+':'+row.kind))
 for(const place of activation?.places.filter(row=>!row.exists)??[]) {
  const key=place.accountId+':'+place.kind,isDefault=place.kind!=='contact'&&!defaults.has(key)
  if(isDefault)defaults.add(key)
  statements.push(db.prepare('INSERT INTO bw_locations(id,account_id,kind,value_json,revision,is_default) VALUES(?,?,?,?,?,?)').bind(place.id,place.accountId,place.kind,JSON.stringify(place.value),fingerprint,isDefault?1:0),audit(db,actor,place.id,'location.added',{accountId:place.accountId,revision:fingerprint,source:'wizcommerce.apply',reason}))
 }
 for(const row of documents.filter(doc=>!doc.exists))statements.push(db.prepare('INSERT INTO bw_import_history VALUES(?,?,?,?,?,?,?,?,?)').bind(row.id,source.system,source.tenant,row.value.id,row.value.type,row.value.accountId,JSON.stringify({...row.value,label:'retained source history'}),row.contentHash,id))
 for(const row of plannedLists.filter(list=>!list.exists)) {
  const value={...row.value,createdAt:at,updatedAt:at}
  statements.push(db.prepare('INSERT INTO bw_lists VALUES(?,?,?,?,?,?)').bind(row.id,row.accountId,value.name,actor.id,JSON.stringify(value),fingerprint),db.prepare('INSERT INTO bw_import_lists VALUES(?,?,?,?,?,?)').bind(source.system,source.tenant,row.sourceId,row.id,row.contentHash,row.accountId))
 }
 for(const [accountId,value] of updates)if(native.accounts.some(row=>row.id===accountId)&&JSON.stringify(value)!==accountsValue(native.accounts,accountId))statements.push(db.prepare('UPDATE bw_accounts SET value_json=?,revision=? WHERE id=?').bind(JSON.stringify(value),fingerprint,accountId))
 const sourceJson=JSON.stringify(retainedSource(source)),reportJson=JSON.stringify(report)
 const auditReason=system==='pepperi'?JSON.stringify({reason,source:report.source,planned:report.planned,totals:report.totals,plannedTotals:report.plannedTotals}):reason
 statements.push(db.prepare('INSERT INTO bw_platform_imports VALUES(?,?,?,?,?,?,?,?,?)').bind(id,fingerprint,source.system,source.tenant,JSON.stringify(scope),sourceJson,reportJson,actor.id,at),audit(db,actor,id,'import.approved',{revision:fingerprint,source:`${source.system}.apply`,reason:auditReason}))
 try {await commit(db,actor,statements)}catch(error) {
  const message=(error as Error).message
  if(message.includes('UNIQUE constraint')||system==='pepperi'&&message.includes('CHECK constraint')){const winner=await replay();if(winner)return winner}
  if(message.includes('CHECK constraint'))fail('IMPORT_CHANGED','Native records changed during apply; preview again.')
  throw error
 }
 return {id,fingerprint,...report}
}
const accountsValue=(rows:any[],id:string)=>rows.find(row=>row.id===id)?.value_json
