import {parseBrandboom,type BrandboomInput} from './brandboom'
import {planNuorderReceivables} from './nuorder-receivables'
import {parseNuorder,type NuorderInput} from './nuorder'
import {planNuorderCatalog,nuorderCatalogStatements} from './nuorder-catalog'
import {planPlatformNative} from './wizcommerce-native'
import {parseWizCommerce,type WizInput} from './wizcommerce'
import type { Bindings } from '../../auth.server'
import { audit, commit } from '../access'
import { fail, text, type Actor } from '../model'
import { canonicalJson, sha256 } from '../../modules/import-kit/src/d1/index'
import { validateAccountValue } from './validation'
import { parseSparkLayer, type SparkInput, type PlatformSource, type HistoryDocument } from './sparklayer'

type PlatformInput=SparkInput|WizInput|NuorderInput|BrandboomInput
type Platform=PlatformSource['system']

function retainedSource(source:PlatformSource) {
 if(source.system==='brandboom'){
  // Orders have their own journal rows. Store each export once and keep compact mapping evidence here.
  const {documents,brandboom,errors,catalog,...rest}=source
  return {...rest,catalog:catalog?.products.map(({original,...product})=>product)}
 }
 return source.catalog?{...source,catalog:{...source.catalog,images:source.catalog.images.map(({image,...file})=>{const {base64,...reference}=image;return {...file,image:reference}}),heldImages:source.catalog.heldImages.map(({image,...file})=>{const {base64,...reference}=image;return {...file,image:reference}})}}:source
}
const hash=(value:unknown)=>sha256(canonicalJson(value as any))
const reviewInput=(input:PlatformInput&{fingerprint?:string;reason?:string})=>{
 const {fingerprint,reason,...manifest}=input
 return manifest
}
export function platformOwner(actor:Actor) {if(actor.agent||actor.staff||actor.role!=='owner')fail('FORBIDDEN','Only the signed-in owner may review incumbent source history.',403)}
const docKey=(source:PlatformSource,id:string,type:string)=>hash([source.system,source.tenant,id,source.system==='wizcommerce'&&type!=='list'?'document':type])
function normalizedHistory(doc:HistoryDocument) {
 const {originals,label:ignoredLabel,...document}=doc as HistoryDocument&{label?:string}
 return {...document,lines:document.lines.map(({original,row,...line})=>line)}
}
const snapshot=async(db:D1Database,query:string,values:string[])=>(await db.prepare(query).bind(...values).all<any>()).results
async function prepare(env:Bindings,actor:Actor,input:PlatformInput,system:Platform='sparklayer') {
 platformOwner(actor)
 const db=env.DB
 const latest=system==='nuorder'?await db.prepare("SELECT source_json FROM bw_platform_imports WHERE system='nuorder' AND tenant=? ORDER BY created_at DESC,id DESC LIMIT 1").bind(text((input as NuorderInput)?.tenant,'Source tenant',100)).first<{source_json:string}>():null
 const retained=latest?JSON.parse(latest.source_json).catalog?.heldImages??[]:[]
 const retainedHashes=[...new Set<string>(retained.filter((file:any)=>!file.image.base64).map((file:any)=>file.image.sha256))]
 if(retainedHashes.length){const present=(await db.prepare('SELECT sha256 FROM bw_product_images WHERE sha256 IN (SELECT value FROM json_each(?))').bind(JSON.stringify(retainedHashes)).all<{sha256:string}>()).results;if(present.length!==retainedHashes.length)fail('IMPORT_IMAGES','Retained media bytes are unavailable; restore the complete owner archive before applying.')}
 const source=system==='nuorder'?await parseNuorder(input as NuorderInput,retained):system==='wizcommerce'?await parseWizCommerce(input as WizInput):system==='brandboom'?await parseBrandboom(input as BrandboomInput):parseSparkLayer(input as SparkInput)
 // The Brandboom guard needs identities, mappings and history digests. Leave the raw export bytes out of later snapshots.
 const importQuery=system==='brandboom'?`SELECT id,system,tenant,CASE WHEN source_json='{}' THEN '{}'
  ELSE json_object('activation',json_extract(source_json,'$.activation'),'catalog',json_extract(source_json,'$.catalog'),
   'relatedAccounts',json_extract(source_json,'$.relatedAccounts')) END AS source_json
  FROM bw_platform_imports WHERE system='brandboom' AND tenant=? ORDER BY id`:"SELECT id,system,tenant,source_json FROM bw_platform_imports WHERE system<>'brandboom' ORDER BY id"
 const historyQuery=system==='brandboom'?"SELECT id,content_hash FROM bw_import_history WHERE system='brandboom' AND tenant=? ORDER BY id":"SELECT * FROM bw_import_history WHERE system<>'brandboom' ORDER BY id"
 const queryValues=(kind:string)=>system==='brandboom'&&['imports','history'].includes(kind)?[source.tenant]:[]
 const queries={...(source.catalog?{settings:"SELECT key,value_json,revision FROM bw_settings WHERE key IN ('catalog-maintenance','variant-attributes') ORDER BY key"}:{}),accounts:'SELECT id,value_json,revision FROM bw_accounts ORDER BY id',lists:'SELECT * FROM bw_lists ORDER BY id',history:historyQuery,links:'SELECT * FROM bw_import_lists ORDER BY system,tenant,source_id',locations:'SELECT * FROM bw_locations ORDER BY id',imports:importQuery}
 const native=Object.fromEntries(await Promise.all(Object.entries(queries).map(async([kind,query])=>[kind,await snapshot(db,query,queryValues(kind))]))) as Record<keyof typeof queries,any[]>
 const errors=[...source.errors??[]],activation=source.activation?planPlatformNative(system==='brandboom'?'brandboom':'wizcommerce',source.tenant,source.activation,{accounts:native.accounts,locations:native.locations,imports:native.imports},errors):undefined
 const accounts=activation?.accounts??new Map(native.accounts.map(row=>[row.id,row])),catalog=source.catalog?await planNuorderCatalog(env,source.catalog,errors,system==='brandboom'?source.tenant:undefined):undefined,scope=[...new Set([...source.documents,...source.lists].map(row=>row.accountId).concat(source.relatedAccounts??[]))].sort()
 const receivables=system==='nuorder'&&source.catalog?await planNuorderReceivables(db,source.catalog.receivables,errors):undefined
 const updates=new Map<string,any>()
 const brandboomPrior=system==='brandboom'?native.imports.filter(row=>row.system===system&&row.tenant===source.tenant).map(row=>JSON.parse(row.source_json)):[]
 const previousProducts=new Map<string,{sku:string;casePack?:number;increment?:number}>()
 for(const prior of brandboomPrior)for(const product of prior.catalog??[])previousProducts.set(product.id,product)
 if(system==='brandboom')for(const product of source.catalog!.products){
  const previous=previousProducts.get(product.id)
  if(previous&&previous.sku!==product.sku)errors.push(`Source variant ${product.id} cannot be assigned to another native SKU`)
  if(previous&&['casePack','increment'].some(key=>previous[key as 'casePack'|'increment']!==product[key as 'casePack'|'increment']))
   errors.push(`Source quantity rules for ${product.id} changed after import; review them in Accounts`)
 }
 for(const id of scope){const row=accounts.get(id);if(!row)errors.push(`Missing mapped account ${id}`);else if(JSON.parse(row.value_json).lifecycle==='closed')errors.push(`Mapped account ${id} is closed; do not restore retired source custody`)}
 for(const book of source.catalog?.priceBooks??[]) {
  const account=accounts.get(book.accountId);if(!account)continue
  const value=JSON.parse(account.value_json)
  if(value.priceRevisions?.length||value.prices.some((price:any)=>price.units?.length||price.pricing)){errors.push(`Account ${book.accountId} has dated book revisions, configured selling units or pricing rules; review these through the native account door before replacing its book`);continue}
  value.currency=book.currency;value.prices=book.prices.map(price=>({...price}));updates.set(book.accountId,value)
 }
 for(const doc of system==='brandboom'?[]:source.documents) {
  const account=accounts.get(doc.accountId);if(!account)continue
  const value=updates.get(account.id)??JSON.parse(account.value_json)
  for(const line of doc.lines) {
   const price=value.prices.find((price:any)=>price.sku===line.sku)
   if(!price){errors.push(`Account ${account.id} has no mapped price SKU ${line.sku}`);continue}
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
   if(system==='brandboom'&&product.archived)continue
   if(system==='brandboom'&&brandboomPrior.some(prior=>prior.relatedAccounts?.includes(accountId)&&prior.catalog?.some((row:{id:string})=>row.id===product.id)))continue
   const price=value.prices.find((price:any)=>price.sku===product.sku);if(!price)continue
   for(const key of ['casePack','increment'] as const)if(product[key]!==undefined){price[key]=product[key];updates.set(accountId,value)}
  }
 }
 for(const [id,value] of updates)updates.set(id,validateAccountValue(value))
 const documents=source.documents.map(doc=>{
  const id=docKey(source,doc.id,doc.type),contentHash=hash(['wizcommerce','nuorder','brandboom'].includes(source.system)?normalizedHistory(doc):doc),prior=native.history.find(row=>row.id===id)
  const conflict=Boolean(prior&&prior.content_hash!==contentHash&&!(source.system==='nuorder'&&hash(normalizedHistory(JSON.parse(prior.value_json)))===contentHash))
  if(conflict)errors.push(`Source ${doc.type} ${doc.id} changed after import; preserve history and review a distinct source revision`)
  return {id,value:doc,contentHash,exists:Boolean(prior),conflict}
 })
 const plannedLists=source.lists.map(list=>{
  const id=docKey(source,list.id,'list'),contentHash=hash(list),prior=native.links.find(row=>row.system===source.system&&row.tenant===source.tenant&&row.source_id===list.id)
  if(prior&&prior.content_hash!==contentHash)errors.push(`Source list ${list.id} changed after import; preserve native edits and use a distinct source ID`)
  if(!prior&&native.lists.some(row=>row.account_id===list.accountId&&row.created_by===actor.id&&row.name.toLowerCase()===list.name.toLowerCase()))errors.push(`A private list named ${list.name} already exists; choose another source name`)
  const value={name:list.name,shared:false,createdBy:actor.id,createdAt:'',updatedBy:actor.id,updatedAt:'',lines:list.lines}
  return {id,sourceId:list.id,accountId:list.accountId,contentHash,value,exists:Boolean(prior)}
 })
 for(const id of scope)if(native.lists.filter(row=>row.account_id===id&&row.created_by===actor.id).length+plannedLists.filter(list=>list.accountId===id&&!list.exists).length>50)errors.push(`Account ${id} exceeds the fifty private lists limit`)
 if(new Set(plannedLists.map(list=>list.accountId+':'+list.value.name.toLowerCase())).size!==plannedLists.length)errors.push('Source lists repeat a name on one account')
 const brandboom=source.brandboom
 const eligible=brandboom?documents.filter(({value:doc,conflict})=>{
  const account=accounts.get(doc.accountId),value=account&&JSON.parse(account.value_json)
  return value&&value.lifecycle!=='closed'&&doc.lines.every(line=>catalog?.availableSkus.has(line.sku))&&
   !conflict
 }):documents
 const currencies=[...new Set(source.documents.map(doc=>doc.currency))].sort()
 const currencyTotals=(rows:HistoryDocument[])=>currencies.map(currency=>{const docs=rows.filter(doc=>doc.currency===currency);return {currency,orders:docs.filter(doc=>doc.type==='order').length,quotes:docs.filter(doc=>doc.type==='quote').length,totalCents:docs.reduce((n,doc)=>n+doc.totalCents,0),shippingCents:docs.reduce((n,doc)=>n+doc.shippingCents,0),quantity:docs.reduce((n,doc)=>n+doc.lines.reduce((n,line)=>n+line.quantity,0),0),...(system==='nuorder'||brandboom?{openQuantity:docs.reduce((n,doc)=>n+doc.lines.reduce((n,line)=>n+(line.openQuantity??0),0),0)}:{})}})
 const totals=currencyTotals(source.documents),plannedDocs=eligible.map(row=>row.value)
 const plannedTotals=brandboom?currencyTotals(plannedDocs):totals
 const countsFor=(rows:HistoryDocument[])=>({documents:rows.length,lines:rows.reduce((n,doc)=>n+doc.lines.length,0),lists:plannedLists.length,listLines:source.lists.reduce((n,list)=>n+list.lines.length,0)})
 const counts=countsFor(source.documents)
 const openTotals=brandboom?currencies.map(currency=>{
  const isOpen=(doc:HistoryDocument)=>doc.currency===currency&&brandboom.openValues[doc.id].state!=='closed'&&doc.lines.some(line=>line.openQuantity)
  const docs=source.documents.filter(doc=>isOpen(doc)||doc.currency===currency&&Boolean(brandboom.openValues[doc.id].reportedCents))
  const planned=plannedDocs.filter(isOpen)
  return {currency,sourceOrders:docs.length,plannedOrders:planned.length,
   sourceCents:docs.reduce((sum,doc)=>sum+(brandboom.openValues[doc.id].reportedCents??brandboom.openValues[doc.id].cents),0),
   plannedCents:planned.reduce((sum,doc)=>sum+doc.lines.reduce((n,line)=>n+(line.openQuantity??0)*line.unitCents,0),0)}
 }):undefined
 const statusKeys=[...new Set(source.documents.map(doc=>JSON.stringify([doc.currency,doc.type,doc.status])))].sort()
 const statusTotals=(rows:HistoryDocument[])=>statusKeys.map(key=>{const [currency,type,status]=JSON.parse(key),docs=rows.filter(doc=>doc.currency===currency&&doc.type===type&&doc.status===status);return {currency,type,status,count:docs.length,totalCents:docs.reduce((n,doc)=>n+doc.totalCents,0)}})
 const byStatus=statusTotals(source.documents)
 const entityCounts=source.entities?{customers:source.entities.customers.length,addresses:source.entities.addresses.length,...(source.entities.contacts?.length?{contacts:source.entities.contacts.length}:{}),websiteUsers:source.entities.users.length}:undefined
 const quantityRules=[...updates].flatMap(([accountId,value])=>value.prices.flatMap((price:any)=>{const before=JSON.parse(accounts.get(accountId)!.value_json).prices.find((p:any)=>p.sku===price.sku);const previous={casePack:before?.casePack??null,increment:before?.increment??null},planned={casePack:price.casePack??null,increment:price.increment??null};return JSON.stringify(previous)===JSON.stringify(planned)?[]:[{accountId,sku:price.sku,previous,planned}]}))
 const nativeEntities=activation&&{...activation.report,
  source:brandboom?{...activation.report.source,addresses:brandboom.addressCount}:activation.report.source}
 const priceBooks=source.catalog?.priceBooks.map(book=>{const planned=updates.get(book.accountId);return {accountId:book.accountId,currency:book.currency,sourceRows:book.prices.length,plannedRows:planned?.prices.length??0,sourceUnitCents:book.prices.reduce((sum,price)=>sum+price.unitCents,0),plannedUnitCents:planned?.prices.reduce((sum:number,price:any)=>sum+price.unitCents,0)??0}})
 const brandboomReport=brandboom&&{openTotals,plannedByStatus:statusTotals(plannedDocs),customers:brandboom.customers,locations:brandboom.locations,diagnostics:brandboom.diagnostics,
  products:source.catalog?.products.map(({original,...product})=>({
   ...product,pierItemId:catalog?.items?.find(item=>item.sku===product.sku)?.id??null,
  }))}
 const report={...(brandboomReport?{brandboom:brandboomReport}:{}),...(receivables?{receivables:receivables.report}:{}),...(catalog?{catalog:catalog.report,priceBooks}:{}),...(nativeEntities?{nativeEntities}:{}),quantityRules,...(source.invitationCandidates?{invitationCandidates:source.invitationCandidates}:{}),...(entityCounts?{entities:entityCounts}:{}),byStatus,source:counts,planned:{...(brandboom?countsFor(plannedDocs):counts),newDocuments:eligible.filter(doc=>!doc.exists).length,newLists:plannedLists.filter(list=>!list.exists).length},totals,plannedTotals,matches:!errors.length,scope:source.scope,incomplete:source.incomplete,missing:source.missing,rejectedFields:source.rejectedFields??[] as string[],errors,label:system==='brandboom'?'Reviewed Brandboom customers, locations and product mappings. Orders are retained history.':system==='nuorder'?'Reviewed native catalog metadata, supplied current price books and quantity rules; orders remain retained source history; no stock reservation, invoice, payment, invitation or outreach':activation?'Reviewed native customers and locations; retained document history; no stock reservation, invoice, payment, invitation or outreach':'Retained source history only; no stock reservation, invoice, payment, invitation or outreach'}
 if(brandboom&&new TextEncoder().encode(JSON.stringify(retainedSource(source))+JSON.stringify(report)).length>1500000)
  fail('IMPORT_SIZE','Brandboom original files and review exceed the journal limit; split the export into smaller matching batches.',400)
 const fingerprint=hash({input:reviewInput(input),native,source:retainedSource(source),report,receivables:receivables?.fingerprint??null})
 return {source,native,queries,queryValues,scope,documents,plannedLists,updates,activation,catalog,receivables,report,fingerprint}
}
export async function previewPlatform(env:Bindings,actor:Actor,input:PlatformInput,system:Platform='sparklayer') {const p=await prepare(env,actor,input,system);return {...p.report,fingerprint:p.fingerprint}}
export async function readPlatform(env:Bindings,actor:Actor,system?:Platform) {
 platformOwner(actor)
 const imports=env.DB.prepare(`SELECT * FROM bw_platform_imports ${system?'WHERE system=?':''} ORDER BY created_at,id`)
 const history=env.DB.prepare(`SELECT * FROM bw_import_history ${system?'WHERE system=?':''} ORDER BY id`)
 const [jobs,documents]=await Promise.all([(system?imports.bind(system):imports).all<any>(),(system?history.bind(system):history).all<any>()])
 return {imports:jobs.results,history:documents.results.map(row=>({...row,value:JSON.parse(row.value_json),value_json:undefined}))}
}
export async function applyPlatform(env:Bindings,actor:Actor,input:PlatformInput&{fingerprint:string;reason:string},system:Platform='sparklayer') {
 platformOwner(actor)
 const fingerprint=text(input.fingerprint,'Reviewed fingerprint',64),reason=text(input.reason,'Approval reason',1000)
 if(!/^[a-f0-9]{64}$/.test(fingerprint))fail('IMPORT_APPROVAL','Supply the exact reviewed fingerprint.',400)
 const previous=await env.DB.prepare('SELECT id,source_json FROM bw_platform_imports WHERE fingerprint=? AND system=?').bind(fingerprint,system).first<{id:string;source_json:string}>()
 if(previous){
  if(system==='brandboom'){
   if(previous.source_json==='{}')fail('IMPORT_RETIRED','This Brandboom import was retired.')
   if(JSON.parse(previous.source_json).manifestDigest!==hash(reviewInput(input)))fail('IMPORT_CHANGED','Source or mappings changed. Preview and approve a new fingerprint.')
  }
  return {replayed:true,fingerprint}
 }
 const {fingerprint:actual,source,native,queries,queryValues,scope,documents,plannedLists,updates,activation,catalog,receivables,report}=await prepare(env,actor,input,system)
 if(actual!==fingerprint)fail('IMPORT_CHANGED','Source, mappings or native records changed. Preview and approve the new fingerprint.')
 if(report.errors.length)fail('IMPORT_UNRESOLVED','Resolve every reported source and target error before apply.')
 const db=env.DB,id=crypto.randomUUID(),at=new Date().toISOString(),statements:D1PreparedStatement[]=[]
 for(const [kind,query] of Object.entries(queries)) {
  const rows=native[kind as keyof typeof native],columns=Object.keys(rows[0]??({settings:{key:0,value_json:0,revision:0},accounts:{id:0,value_json:0,revision:0},lists:{id:0,account_id:0,name:0,created_by:0,value_json:0,revision:0},history:system==='brandboom'?{id:0,content_hash:0}:{id:0,system:0,tenant:0,source_id:0,document_type:0,account_id:0,value_json:0,content_hash:0,import_id:0},links:{system:0,tenant:0,source_id:0,list_id:0,content_hash:0,account_id:0},locations:{id:0,account_id:0,kind:0,value_json:0,revision:0,is_default:0,archived:0},imports:{id:0,system:0,tenant:0,source_json:0}}[kind as keyof typeof native]))
  statements.push(db.prepare(`INSERT INTO bw_guard(value) SELECT CASE WHEN (SELECT json_group_array(json_array(${columns.join(',')})) FROM (${query}))=? THEN 1 ELSE 0 END`).bind(...queryValues(kind),JSON.stringify(rows.map(row=>columns.map(c=>row[c])))))
 }
 if(receivables)statements.push(...receivables.guards)
 if(catalog&&(system!=='brandboom'||catalog.changed))statements.push(...nuorderCatalogStatements(db,catalog,actor.id,at,fingerprint))
 for(const customer of activation?.creates??[]) {
  const value=updates.get(customer.accountId)??customer.value
  statements.push(db.prepare('INSERT INTO bw_accounts VALUES(?,?,?)').bind(customer.accountId,JSON.stringify(value),fingerprint),db.prepare('INSERT INTO bw_company_legacy_accounts VALUES(?)').bind(customer.accountId),audit(db,actor,customer.accountId,'account.saved',{accountId:customer.accountId,revision:fingerprint,source:`${system}.apply`,reason}))
 }
 const defaults=new Set(native.locations.filter(row=>row.is_default&&!row.archived).map(row=>row.account_id+':'+row.kind))
 for(const place of activation?.places.filter(row=>!row.exists)??[]) {
  const key=place.accountId+':'+place.kind,isDefault=place.kind!=='contact'&&!defaults.has(key)
  if(isDefault)defaults.add(key)
  statements.push(db.prepare('INSERT INTO bw_locations(id,account_id,kind,value_json,revision,is_default) VALUES(?,?,?,?,?,?)').bind(place.id,place.accountId,place.kind,JSON.stringify(place.value),fingerprint,isDefault?1:0),audit(db,actor,place.id,'location.added',{accountId:place.accountId,revision:fingerprint,source:`${system}.apply`,reason}))
 }
 for(const row of documents.filter(doc=>!doc.exists))statements.push(db.prepare('INSERT INTO bw_import_history VALUES(?,?,?,?,?,?,?,?,?)').bind(row.id,source.system,source.tenant,row.value.id,row.value.type,row.value.accountId,JSON.stringify({...row.value,label:'retained source history'}),row.contentHash,id))
 for(const row of plannedLists.filter(list=>!list.exists)) {
  const value={...row.value,createdAt:at,updatedAt:at}
  statements.push(db.prepare('INSERT INTO bw_lists VALUES(?,?,?,?,?,?)').bind(row.id,row.accountId,value.name,actor.id,JSON.stringify(value),fingerprint),db.prepare('INSERT INTO bw_import_lists VALUES(?,?,?,?,?,?)').bind(source.system,source.tenant,row.sourceId,row.id,row.contentHash,row.accountId))
 }
 for(const [accountId,value] of updates)if(native.accounts.some(row=>row.id===accountId)&&JSON.stringify(value)!==accountsValue(native.accounts,accountId))statements.push(db.prepare('UPDATE bw_accounts SET value_json=?,revision=? WHERE id=?').bind(JSON.stringify(value),fingerprint,accountId))
 const custody=retainedSource(source)
 const savedSource=system==='brandboom'?{...custody,manifestDigest:hash(reviewInput(input))}:custody
 statements.push(db.prepare('INSERT INTO bw_platform_imports VALUES(?,?,?,?,?,?,?,?,?)').bind(id,fingerprint,source.system,source.tenant,JSON.stringify(scope),JSON.stringify(savedSource),JSON.stringify(report),actor.id,at),audit(db,actor,id,'import.approved',{revision:fingerprint,source:`${source.system}.apply`,reason:system==='brandboom'?
  JSON.stringify({reason,fingerprint,source:report.source,planned:report.planned,totals:report.totals,openTotals:report.brandboom?.openTotals,nativeEntities:report.nativeEntities,products:report.catalog?.planned}):reason}))
 try {await commit(db,actor,statements)}catch(error) {
  const message=(error as Error).message
  if(message.includes('UNIQUE constraint')||system==='brandboom'&&message.includes('CHECK constraint')){
   const winner=await db.prepare("SELECT id FROM bw_platform_imports WHERE fingerprint=? AND system=? AND source_json<>'{}'").bind(fingerprint,system).first()
   if(winner)return {replayed:true,fingerprint}
  }
  if(message.includes('CHECK constraint'))fail('IMPORT_CHANGED','Native records changed during apply; preview again.')
  throw error
 }
 return {id,fingerprint,...report}
}
const accountsValue=(rows:any[],id:string)=>rows.find(row=>row.id===id)?.value_json
