import { Buffer } from 'node:buffer'
import { locationValue } from '../locations'
import { fail, Problem, text } from '../model'
import { workbookTableRows } from './nuorder'
import { binaryWorkbook } from './nuorder-xls'
import { platformCsv, sourceMoney, sourceQuantity } from './platform-csv'
import type { HistoryDocument, PlatformSource } from './sparklayer'
import { stableId, validateAccountValue, type AccountValue } from './validation'
import { workbookSheets } from './wizcommerce'
import type { WizActivation } from './wizcommerce-native'

type File = {name:string;base64:string;sheet?:string;columns?:Record<string,string>}
export type BrandboomInput = {
 tenant:string
 products:File
 customers:File
 orders:File
 accounts:Record<string,string>
 skus?:Record<string,string>
 nativeAccounts?:Record<string,AccountValue>
 statuses?:Record<string,'open'|'closed'|'partial'>
 fullShowroom?:boolean
}
type Row = ReturnType<typeof platformCsv>[number]
type Diagnostic = {code:string;file:string;row?:number;field:string;message:string}
type OpenValue = {state:'open'|'closed'|'partial';cents:number;reportedCents?:number;reportedRow?:number}
export type BrandboomReview = {
 customers: Array<{sourceId:string;name:string;accountId:string}>
 locations: Array<WizActivation['places'][number]&{customerId:string;row:number}>
 diagnostics: Diagnostic[]
 addressCount:number
 openValues: Record<string,OpenValue>
}

const productHeaders = {
 sku:['SKU Number','SKU','Variant SKU'],style:['Style ID','Style Number'],color:['Option Code','Color'],size:['Size'],
 upc:['UPC'],season:['Season'],price:['Wholesale Price','Wholesale (USD)','Price'],casePack:['Case Pack'],increment:['Order Increment','Increment'],
 inactive:['Inactive'],
 image:['Image','Image URL'],lookbook:['Lookbook','Presentation'],
}
const customerHeaders = {
 id:['Customer Code 1','Customer Code','Customer ID'], addressId:['Customer Code 2','Sub-Code','Address ID'], name:['Company Name','Customer Name'],
 email:['Email','Email Address'],kind:['Type','Address Type'], addressName:['Address Name'],
 line1:['Address 1','Address Line 1','Address','Street Address'],line2:['Address 2','Address Line 2'],city:['City'],
 state:['State','State / Province'],zip:['Zip','ZIP','Zip Code','Postal Code'],country:['Country'],
}
const orderHeaders = {
 id:['Order ID','Order Number','Order #'],customerId:['Customer Code 1','Customer Code','Customer ID'],
 sku:['SKU Number','SKU','Variant SKU'],style:['Style ID','Style Number'],color:['Option Code','Color'],size:['Size'],
 status:['Order Status','Status'],shipmentStatus:['Shipment Status','Shipping Status'],currency:['Currency','Currency Code'],total:['Order Total','Total'],
 shipping:['Shipping Total','Shipping'],date:['Order Date','Date'],quantity:['Quantity','Qty'],price:['Unit Price','Wholesale Price','Price'],
 openQuantity:['Open Quantity','Remaining Quantity'],openTotal:['Open Merchandise Total'],po:['Customer PO','PO Number'],
}
const statusDefaults = {
 submitted:'open', confirmed:'open', approved:'open', processing:'open', 'in progress':'open',
 complete:'open', completed:'open', invoiced:'open',
 open:'closed', reopen:'closed', reopened:'closed', draft:'closed', shipped:'closed', fulfilled:'closed', cancelled:'closed', canceled:'closed', void:'closed', voided:'closed',
 'partially shipped':'partial', 'partially fulfilled':'partial',
} as const
const shipmentDefaults = {
 'not shipped':'open', 'pick-n-packed':'open', 'picked and packed':'open',
 partially:'partial', 'partially shipped':'partial', 'partially fulfilled':'partial', shipped:'closed', fulfilled:'closed',
} as const
const own = <T>(value:Record<string,T>|undefined,key:string) => value && Object.hasOwn(value,key) ? value[key] : undefined
const record = (value:unknown) => Boolean(value && typeof value==='object' && !Array.isArray(value))

async function table(file:File,kind:'products'|'customers'|'orders',diagnostics:Diagnostic[]) {
 const name=text(file?.name,`Brandboom ${kind} filename`,200)
 const filename=kind==='orders'?/^[^/\\]+\.(csv|xlsx?)$/i:/^[^/\\]+\.xls$/i
 if (!filename.test(name) || /[\u0000-\u001f\u007f]/.test(name) || typeof file.base64!=='string' || file.base64.length>1398104)
  fail('IMPORT_SOURCE', `Supply a plain Brandboom ${kind} file (${kind==='orders'?'CSV, XLS or XLSX':'XLS'}) of at most 1 MiB.`,400)
 const artifact:{name:string;base64:string;sheet?:string}={name,base64:file.base64}
 let rows:Row[]
 if (/\.csv$/i.test(name)) {
  if (file.sheet!==undefined) fail('IMPORT_SHEET',`${name}: CSV does not have a worksheet name.`,400)
  const bytes=Buffer.from(file.base64,'base64')
  if (bytes.toString('base64')!==file.base64) fail('IMPORT_CSV','Supply canonical base64 for the original CSV bytes.',400)
  let csv:string
  try {csv=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)}
  catch {fail('IMPORT_CSV','Supply a UTF-8 order CSV.',400)}
  rows=platformCsv({name,csv},'source-line')
 } else {
  const sheets=/\.xls$/i.test(name)?binaryWorkbook(artifact):await workbookSheets(artifact)
  const sheet=file.sheet?sheets.find(candidate=>candidate.sheet===file.sheet):sheets.length===1?sheets[0]:undefined
  if (!sheet) fail('IMPORT_SHEET',`${name}: select an exact worksheet name from ${sheets.map(candidate=>candidate.sheet).join(', ')}.`,400)
  artifact.sheet=sheet.sheet
  rows=workbookTableRows(name,sheet.data)
  for (const other of sheets.filter(candidate=>candidate!==sheet)) diagnostics.push({
   code:'RETAINED_SHEET',file:name,field:other.sheet,message:'This worksheet is retained in the original workbook.',
  })
 }
 if (!rows.length) fail('IMPORT_EMPTY',`${name}: supply a populated export.`,400)
 return {rows,artifact}
}

function reader<K extends string>(file:File,rows:Row[],defaults:Record<K,string[]>,diagnostics:Diagnostic[]) {
 const headers=Object.keys(rows[0].fields),overrides=file.columns
 if (overrides!==undefined && !record(overrides)) fail('IMPORT_COLUMNS','Supply a mapping object for column overrides.',400)
 for (const [key,column] of Object.entries(overrides??{})) {
  if (!Object.hasOwn(defaults,key) || !headers.includes(column)) fail('IMPORT_COLUMNS',`${file.name}: map ${key} to an existing header.`,400)
 }
 const columns=new Map(Object.entries<string[]>(defaults).map(([key,aliases])=>[key,own(overrides,key)??aliases.find(header=>headers.includes(header))]))
 const selected=[...columns.values()].filter(column=>column!==undefined),used=new Set(selected)
 if (used.size!==selected.length) fail('IMPORT_COLUMNS',`${file.name}: map each source column to only one field.`,400)
 for (const field of headers.filter(header=>!used.has(header))) {
  diagnostics.push({code:'RETAINED_FIELD',file:file.name,field,message:'This column is retained in the original file.'})
 }
 const field=(key:K)=>columns.get(key)??defaults[key][0]
 return {
  field,
  value:(row:Row,key:K)=>(row.fields[field(key)]??'').trim(),
  label:(row:Row,key:K)=>`${file.name} row ${row.row}, ${field(key)}`,
 }
}

function variantKey(style:string,color:string,size:string) {
 if ([style,color,size].some(value=>value.includes('|'))) fail('IMPORT_VARIANT','Style, option and size cannot contain a pipe in variant matching.',400)
 return [style,color,size].join('|')
}
function cents(value:bigint) {
 if (value>BigInt(Number.MAX_SAFE_INTEGER)) fail('IMPORT_MONEY','Open merchandise value exceeds the exact cents range; split the export.',400)
 return Number(value)
}

export async function parseBrandboom(input:BrandboomInput):Promise<PlatformSource> {
 const tenant=text(input?.tenant,'Brandboom showroom ID',100)
 if (!record(input.accounts) || [input.skus,input.nativeAccounts,input.statuses].some(value=>value!==undefined&&!record(value)) ||
     input.fullShowroom!==undefined&&typeof input.fullShowroom!=='boolean') {
  fail('IMPORT_MAPPING','Supply customer ID mappings and optional SKU, new account and status mapping objects.',400)
 }
 if (Object.values(input.statuses??{}).some(value=>!['open','closed','partial'].includes(value)))
  fail('IMPORT_STATUS','Map each custom status to open, closed or partial.',400)
 const diagnostics:Diagnostic[]=[],errors:string[]=[],missing:string[]=[]
 const productTable=await table(input.products,'products',diagnostics)
 const customerTable=await table(input.customers,'customers',diagnostics)
 const orderTable=await table(input.orders,'orders',diagnostics)
 const p=reader(input.products,productTable.rows,productHeaders,diagnostics)
 const c=reader(input.customers,customerTable.rows,customerHeaders,diagnostics)
 const o=reader(input.orders,orderTable.rows,orderHeaders,diagnostics)

 const variants=new Map<string,string>(),productMap=new Map<string,NonNullable<PlatformSource['catalog']>['products'][number]>()
 const mappedSkus=new Set<string>()
 for (const row of productTable.rows) {
  const style=text(p.value(row,'style'),p.label(row,'style'),100),color=p.value(row,'color'),size=p.value(row,'size')
  const variant=variantKey(style,color,size),sourceSku=p.value(row,'sku'),id=sourceSku||variant
  const sku=text(own(input.skus,id)??sourceSku,`${p.label(row,'sku')}: native SKU mapping for ${id}`,100)
  if (productMap.has(id) || mappedSkus.has(sku) || variants.has(variant))
   fail('IMPORT_DUPLICATE',`${p.label(row,'sku')}: each variant and mapped SKU must be unique.`,400)
  mappedSkus.add(sku);variants.set(variant,id)
  const wholesale=p.value(row,'price')
  const inactive=p.value(row,'inactive').toLowerCase()
  if (inactive&&!['true','t','yes','y','false','f','no','n'].includes(inactive))
   fail('IMPORT_PRODUCT',`${p.label(row,'inactive')}: use a Brandboom true or false value.`,400)
  const archived=['true','t','yes','y'].includes(inactive)
  productMap.set(id,{
   id,sku,style,color,size,upc:p.value(row,'upc'),season:p.value(row,'season'),archived,
   ...(wholesale?{sourceUnitCents:sourceMoney(wholesale,p.label(row,'price'))}:{}),
   ...(p.value(row,'casePack')?{casePack:sourceQuantity(p.value(row,'casePack'),p.label(row,'casePack'))}:{}),
   ...(p.value(row,'increment')?{increment:sourceQuantity(p.value(row,'increment'),p.label(row,'increment'))}:{}),
   original:row.fields,
  })
  diagnostics.push({code:'MISSING_IMAGE',file:input.products.name,row:row.row,field:p.field('image'),
   message:p.value(row,'image')?`Image reference for ${id} is retained; provide image files separately.`:`No usable image is supplied for ${id}.`})
 }
 diagnostics.push({code:'MISSING_LOOKBOOK',file:input.products.name,field:p.field('lookbook'),message:'The spreadsheets do not supply a reusable lookbook layout. Rebuild presentations in Line sheets.'})

 const customers=new Map<string,WizActivation['customers'][number]>(),locations:BrandboomReview['locations']=[]
 const customerEmails=new Map<string,Set<string>>()
 const addressKeys=new Set<string>()
 let addressCount=0
 for (const row of customerTable.rows) {
  const sourceId=text(c.value(row,'id'),c.label(row,'id'),100)
  const mapping=own(input.accounts,sourceId)
  if (!mapping) fail('IMPORT_MAPPING',`${c.label(row,'id')}: map exact customer ID ${sourceId} to a Barrow account.`,400)
  const accountId=stableId(mapping)
  const current=customers.get(sourceId),name=c.value(row,'name'),email=c.value(row,'email').toLowerCase()
  if (current?.name && name && current.name!==name)
   fail('IMPORT_JOIN',`${c.label(row,'id')}: repeated customer ID ${sourceId} has conflicting company names.`,400)
  customers.set(sourceId,{sourceId,accountId,name:current?.name||name,email:''})
  if (email) {
   const emails=customerEmails.get(sourceId)??new Set<string>()
   emails.add(email);customerEmails.set(sourceId,emails)
  }
  const address={name:c.value(row,'addressName')||name||sourceId,line1:c.value(row,'line1'),line2:c.value(row,'line2'),city:c.value(row,'city'),state:c.value(row,'state'),zip:c.value(row,'zip')}
  const type=c.value(row,'kind').toUpperCase()
  if (![address.line1,address.line2,address.city,address.state,address.zip,type].some(Boolean)) continue
  const addressId=c.value(row,'addressId')
  const kinds=type==='B'?['bill-to'] as const:type==='S'?['ship-to'] as const:type===''?['bill-to','ship-to'] as const:[]
  addressCount+=kinds.length||1
  const country=c.value(row,'country').toUpperCase()
  try {
   if (!kinds.length) fail('IMPORT_LOCATION','Use B for billing, S for shipping or a blank type for both.',400)
   if (country && !['US','USA','UNITED STATES','UNITED STATES OF AMERICA'].includes(country)) fail('IMPORT_LOCATION','Only US locations can be added. Review the source country.',400)
   const places=kinds.map(kind=>({
    // Customer Code 2 distinguishes separate locations.
    sourceId:JSON.stringify([sourceId,addressId,kind]),customerId:sourceId,accountId,kind,value:locationValue(kind,address),row:row.row,
   }))
   if (places.some(place=>addressKeys.has(place.sourceId))) fail('IMPORT_LOCATION','Repeat locations need distinct Customer Code 2 values.',400)
   for (const place of places) {
    addressKeys.add(place.sourceId);locations.push(place)
   }
  } catch (error) {
   if (!(error instanceof Problem)) throw error
   const field=error.message.includes('ZIP')?c.field('zip'):error.message.includes('US state')?c.field('state'):
    error.message.includes('country')?c.field('country'):error.message.includes('City')?c.field('city'):
    error.message.includes('Address line 1')?c.field('line1'):error.message.includes('Address line 2')?c.field('line2'):
    error.message.includes('Location name')?c.field('addressName'):error.message.includes('Customer Code 2')?c.field('addressId'):c.field('kind')
   diagnostics.push({code:'ADDRESS_REVIEW',file:input.customers.name,row:row.row,field,message:error.message})
   errors.push(`${input.customers.name} row ${row.row}, ${field}: ${error.message}`)
  }
 }
 const accountIds=new Set<string>()
 for (const customer of customers.values()) {
  if (accountIds.has(customer.accountId)) fail('IMPORT_MAPPING','Distinct Brandboom customer IDs require separate Barrow accounts.',400)
  accountIds.add(customer.accountId)
  const proposal=own(input.nativeAccounts,customer.accountId)
  if (proposal!==undefined) customer.value=validateAccountValue(proposal)
  const emails=[...customerEmails.get(customer.sourceId)??[]].sort()
  if (emails.length) {
   customer.sourceEmails=emails
   customer.email=customer.value&&emails.includes(customer.value.email)?customer.value.email:emails[0]
  }
  customer.name=text(customer.name||customer.value?.name||customer.sourceId,'Source company name',160)
  for (const kind of ['bill-to','ship-to']) if (!locations.some(place=>place.customerId===customer.sourceId&&place.kind===kind))
   missing.push(`Customer ${customer.sourceId} supplies no valid ${kind} address.`)
 }
 for (const id of Object.keys(input.nativeAccounts??{})) if (!accountIds.has(id))
  fail('IMPORT_MAPPING',`New account ${id} has no mapped Brandboom customer.`,400)

 const documents=new Map<string,HistoryDocument>(),openValues:BrandboomReview['openValues']=Object.create(null)
 for (const row of orderTable.rows) {
  const required=(key:keyof typeof orderHeaders,limit=100)=>text(o.value(row,key),o.label(row,key),limit)
  const id=required('id'),customerId=required('customerId'),customer=customers.get(customerId)
  if (!customer) fail('IMPORT_JOIN',`${o.label(row,'customerId')}: customer ${customerId} is absent from the customer export.`,400)
  const sourceSku=o.value(row,'sku'),style=o.value(row,'style'),byVariant=style?variants.get(variantKey(style,o.value(row,'color'),o.value(row,'size'))):undefined
  const product=productMap.get(sourceSku||byVariant||'')
  if (!product || sourceSku&&style&&byVariant!==sourceSku)
   fail('IMPORT_JOIN',`${o.label(row,'sku')}: SKU and style/option/size must identify one supplied variant.`,400)
  const status=required('status'),orderStatus=status.toLowerCase(),shipmentStatus=o.value(row,'shipmentStatus')
  const orderState=own(input.statuses,status)??own(statusDefaults,orderStatus)
  if (!orderState) fail('IMPORT_STATUS',`${o.label(row,'status')}: map ${status} to open, closed or partial.`,400)
  const shipmentState=shipmentStatus&&(own(input.statuses,shipmentStatus)??own(shipmentDefaults,shipmentStatus.toLowerCase()))
  if (shipmentStatus&&!shipmentState) fail('IMPORT_STATUS',`${o.label(row,'shipmentStatus')}: map ${shipmentStatus} to open, closed or partial.`,400)
  const state=orderState==='closed'?orderState:shipmentState||orderState
  const currency=required('currency').toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) fail('IMPORT_CURRENCY',`${o.label(row,'currency')}: supply a three-letter currency.`,400)
  const date=o.value(row,'date')
  if (date&&(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date))
   fail('IMPORT_DATE',`${o.label(row,'date')}: supply an ISO calendar date.`,400)
  const totalCents=sourceMoney(required('total'),o.label(row,'total')),shippingCents=sourceMoney(o.value(row,'shipping')||'0',o.label(row,'shipping'))
  const sourceFacts={customerId,po:o.value(row,'po'),openState:state,...(shipmentStatus?{shipmentStatus}:{})}
  const header={id,accountId:customer.accountId,type:'order' as const,currency,totalCents,shippingCents,status,tracking:'',date,sourceFacts}
  const previous=documents.get(id)
  if (previous&&Object.entries(header).some(([key,value])=>JSON.stringify(previous[key as keyof HistoryDocument])!==JSON.stringify(value)))
   fail('IMPORT_JOIN',`${o.label(row,'id')}: repeated lines disagree on order header ${id}.`,400)
  const document:HistoryDocument=previous??{...header,lines:[],originals:[]}
  const quantity=sourceQuantity(required('quantity'),o.label(row,'quantity')),unitCents=sourceMoney(required('price'),o.label(row,'price'))
  const remaining=o.value(row,'openQuantity')
  if (!shipmentStatus&&!remaining&&['complete','completed','invoiced'].includes(orderStatus)&&!own(input.statuses,status))
   fail('IMPORT_STATUS',`${o.label(row,'status')}: ${status} does not establish shipment. Export Shipment Status or Open Quantity, or explicitly map this status for the batch.`,400)
  const openQuantity=remaining===''?(state==='closed'?0:quantity):Number(remaining)
  if (state==='partial'&&remaining==='' || remaining!==''&&!/^(0|[1-9]\d*)$/.test(remaining) || openQuantity>quantity || state==='closed'&&openQuantity!==0)
   fail('IMPORT_QUANTITY',`${o.label(row,'openQuantity')}: use a whole quantity up to the ordered quantity, zero for closed orders and an explicit value for partial orders.`,400)
  const open=openValues[id]??={state,cents:0}
  open.cents=cents(BigInt(open.cents)+BigInt(openQuantity)*BigInt(unitCents))
  const reported=o.value(row,'openTotal')
  if (reported) {
   const amount=sourceMoney(reported,o.label(row,'openTotal'))
   if (open.reportedCents!==undefined && open.reportedCents!==amount)
    fail('IMPORT_JOIN',`${o.label(row,'openTotal')}: repeated lines disagree on the open merchandise total.`,400)
   open.reportedCents=amount
   open.reportedRow??=row.row
  }
  document.lines.push({sku:product.sku,quantity,unitCents,openQuantity,original:row.fields,row:row.row})
  document.originals.push(row);documents.set(id,document)
 }
 const sourceDocuments=[...documents.values()]
 for (const {id,lines} of sourceDocuments) {
  const {state,cents:calculated,reportedCents,reportedRow}=openValues[id]
  if (state!=='closed'&&reportedCents===undefined&&lines.some(line=>line.openQuantity)) {
   diagnostics.push({code:'OPEN_VALUE_DERIVED',file:input.orders.name,row:lines[0].row,field:o.field('openTotal'),
    message:`Order ${id} supplies no independent open value; the source figure is calculated from its lines.`})
  }
  if (reportedCents!==undefined&&reportedCents!==calculated) {
   const message=`Order ${id} reports ${reportedCents} open cents; its lines reconcile to ${calculated}.`
   diagnostics.push({code:'OPEN_VALUE_MISMATCH',file:input.orders.name,row:reportedRow,field:o.field('openTotal'),message})
   errors.push(message)
  }
 }
 for (const currency of new Set(sourceDocuments.map(doc=>doc.currency))) {
  const same=sourceDocuments.filter(doc=>doc.currency===currency)
  cents(same.reduce((sum,doc)=>sum+BigInt(openValues[doc.id].cents),0n))
  cents(same.reduce((sum,doc)=>sum+BigInt(openValues[doc.id].reportedCents??openValues[doc.id].cents),0n))
 }
 const products=[...productMap.values()]
 return {
  system:'brandboom',tenant,documents:sourceDocuments,lists:[],
  artifacts:[productTable.artifact,customerTable.artifact,orderTable.artifact],
  scope:{from:null,to:null,filters:[],fullTenant:input.fullShowroom===true},incomplete:input.fullShowroom!==true,
  missing:[...missing,'Image files and lookbook layouts require separate review.','Order history contains no operational releases or receivable balances.'],
  rejectedFields:diagnostics.filter(item=>['RETAINED_FIELD','RETAINED_SHEET'].includes(item.code)).map(item=>`${item.file}: ${item.field}`),
  catalog:{products,receivables:[],priceBooks:[],images:[],heldImages:[],imageRule:'',missingImages:[],columns:{products:Object.keys(productTable.rows[0].fields),orders:Object.keys(orderTable.rows[0].fields)}},
  relatedAccounts:[...accountIds],
  activation:{customers:[...customers.values()],places:locations.map(({customerId,row,...place})=>place)},
  brandboom:{
   customers:[...customers.values()].map(({sourceId,name,accountId})=>({sourceId,name,accountId})),locations,diagnostics,addressCount,openValues,
  },
  errors,
 }
}
