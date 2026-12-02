import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { csv, wizWorkbook } from './wizcommerce-fixture.mjs'
import { nuorderInput } from './nuorder-fixture.mjs'
import { sparkFixture } from './sparklayer-fixture.mjs'
import { fileURLToPath } from 'node:url'
import { installation, stock } from './harness.mjs'
import { brandAdminManifests, buyerPolicy, codes, primary } from './nuorder-brand-admin-fixture.mjs'

const peopleDoor = '/api/barrow/imports/nuorder-companies'
const historyDoor = '/api/barrow/imports/nuorder'
const applyReason = 'Owner compared the downloaded rows and reviewed buyer access and exact mappings.'
const counts = async h => (await h.api('/api/barrow/export.json')).manifest.counts

test('NuORDER Brand Admin exports reconcile every row and carry active buyers without invitation or mail', {timeout:180000}, async t => {
 const started = performance.now()
 const pier = await installation({pier:true})
 t.after(() => pier.close())
 const products = await stock(pier,'120')
 const stocked = (await pier.api('/api/pier/state')).items.find(item => item.sku === 'OAT-1')
 await pier.command('item.save',{...stocked, name:'Firth Linen — Café', barcode:'001234567890'})
 await pier.command('item.save',{sku:'FLAX-1', name:'Firth Linen — Café', unit:'each', packSize:'1', barcode:'001234567891'})
 const customers = {}
 for (const code of codes) customers[code] = (await pier.command('party.save',{name:'Firth stockist '+code,kind:'customer'})).id
 const h = await installation({bindings:{PIER_ORIGIN:pier.origin, PIER_SESSION:pier.cookie}})
 t.after(() => h.close())
 const prices = [{sku:'OAT-1',unitCents:6500,msrpCents:13000,minQty:1},{sku:'FLAX-1',unitCents:1850,msrpCents:3700,minQty:1}]
 await h.command('account.save',{id:'seed-book',value:{name:'Reviewed USD price sheet 01',email:'book@example.com',pierCustomerId:products.customer.id,termsDays:30,minimumCents:10000,prices}})
 // One buyer already uses the native identity. The other four use ordinary sign-in after import.
 const establishedSession = await h.signIn(primary(1))
 const {people,history} = await brandAdminManifests(customers)
 const directory = await mkdtemp(join(tmpdir(),'nuorder-files-'))
 t.after(()=>rm(directory,{recursive:true,force:true}))
 const sessionFile = join(directory,'owner-session')
 await writeFile(sessionFile,h.cookie,{mode:0o600})
 for (const [kind,input,fields] of [['people',people,['companies','buyers']],['history',history,['products','orders']]]) {
  const manifest = {...input}
  for (const field of fields) {
   const {name,columns} = input[field]
   const path = fileURLToPath(new URL('../fixtures/nuorder/brand-admin/'+name,import.meta.url))
   manifest[field] = {path,columns}
  }
  await writeFile(join(directory,kind+'.json'),JSON.stringify(manifest))
 }
 async function runFile(kind,approval) {
  const args=['scripts/move-nuorder.mjs','--kind',kind,'--base',h.origin,'--manifest',join(directory,kind+'.json'),'--session-file',sessionFile]
  if (approval) args.push('--apply',approval.fingerprint,'--reason',applyReason)
  const {stdout}=await promisify(execFile)(process.execPath,args)
  return JSON.parse(stdout)
 }
 const before = await counts(h)
 const pierCustody = async () => {
  const {orders,positions,items,parties,purchaseOrders} = await pier.api('/api/pier/state')
  return {orders,positions,items,parties,purchaseOrders}
 }
 const beforePier = await pierCustody()
 const mailBefore = h.mail.requests.length
 const roomBefore = performance.now()
 const timed = async (label, operation) => {
  const start = performance.now()
  const result = await operation()
  t.diagnostic(`${label} ${Math.round(performance.now() - start)} ms`)
  return result
 }
 t.diagnostic(`Fresh Barrow and Pier with reviewed mappings ${Math.round(roomBefore - started)} ms`)
 const preview = await timed('Company and buyer preview', () => runFile('people'))
 assert.ok(preview.matches, JSON.stringify(preview.errors))
 assert.deepEqual(preview.source,{companies:36,buyers:71,locations:110,repAssignments:0,priceLists:36,catalogAssignments:0,buyerRepAssignments:71})
 assert.equal(preview.companyRows,74)
 assert.deepEqual(preview.planned,{companies:36,buyers:68,locations:108,repAssignments:0,priceLists:36,catalogAssignments:0,newCompanies:36,newLocations:108,newInvitations:0,newMembers:68,buyerRepAssignments:0})
 const repOmissions = preview.omissions.filter(row=>row.entity==='buyerRepAssignments')
 assert.equal(repOmissions.length,71)
 assert.ok(repOmissions.every(row=>row.reason==='SALES REP 1 retained only; Barrow assigns reps at company scope'))
 assert.deepEqual(preview.omissions.filter(row=>row.entity!=='buyerRepAssignments').map(({entity,reason}) => [entity,reason]), [
  ['locations','Barrow only supports US delivery and billing addresses.'],['locations','Repeated source address'],
  ['buyers','Reviewed source buyer is inactive'],['buyers','Export does not establish current access; owner verification absent'],
  ['buyers','Repeated source buyer email'],
 ])
 const applyPeople = (report, source=people, opts) => h.api(peopleDoor+'/apply', {...source,fingerprint:report.fingerprint,reason:applyReason,approveActiveMemberships:true},opts)
 assert.deepEqual(await counts(h), before)
 assert.equal(h.mail.requests.length, mailBefore)
 await h.api(peopleDoor+'/apply', {...people,fingerprint:preview.fingerprint,reason:applyReason,approveInvitations:true}, {status:400})
 const changed = structuredClone(people)
 changed.buyerAccess[primary(1)].policy.perOrderLimitCents = 1
 assert.equal((await applyPeople(preview, changed, {status:409})).error.code,'IMPORT_CHANGED')
 const collision = structuredClone(people)
 collision.buyers.csv = collision.buyers.csv.replace(primary(1), 'owner@example.test')
 delete collision.buyerAccess[primary(1)]
 collision.buyerAccess['owner@example.test'] = {state:'active', policy:buyerPolicy}
 const unsafe = await h.api(peopleDoor+'/preview', collision)
 assert.equal(unsafe.matches,false)
 assert.ok(unsafe.errors.some(error => error.includes('conflicts with native account access')))
 assert.deepEqual(await counts(h), before)
 const applied = await timed('Company and buyer apply', () => runFile('people',preview))
 assert.equal(applied.replayed,false)
 assert.equal(h.mail.requests.length, mailBefore)
 assert.equal((await h.api('/api/barrow/accounts/by-id/firth-00036')).value.lifecycle,'closed')
 const detail = await timed('Product and order preview', () => runFile('history'))
 assert.ok(detail.matches, JSON.stringify(detail.errors))
 assert.deepEqual(detail.source,{documents:120,lines:240,lists:0,listLines:0})
 assert.deepEqual(detail.totals,[{currency:'USD',orders:120,quotes:0,totalCents:2520000,shippingCents:72000,quantity:720,openQuantity:240}])
 assert.equal(detail.catalog.source.products,3)
 assert.equal(detail.catalog.source.archivedProducts,1)
 assert.deepEqual(detail.catalog.retainedLinks.map(row=>[row.entity,row.sourceId,row.column]),[
  ['product','001234567890','SPEC SHEET'],['order','000101','PACKING LIST LINK'],
 ])
 const attach = (report, source=history, opts) => h.api(historyDoor+'/apply',{...source,fingerprint:report.fingerprint,reason:applyReason},opts)
 await timed('Product and order apply', () => runFile('history',detail))
 assert.equal(h.mail.requests.length, mailBefore)
 const after = await timed('Read native receipts', () => h.api('/api/barrow/export.json'))
 const deltas = Object.fromEntries(['accounts','companyusers','locations','prices','companyinvitations','orders','sourceimports','sourcehistory'].map(kind=>[kind,after.manifest.counts[kind]-before[kind]]))
 assert.deepEqual(deltas,{accounts:36,companyusers:68,locations:108,prices:72,companyinvitations:0,orders:0,sourceimports:2,sourcehistory:120})
 assert.equal(after.companyusers.filter(item=>item.state==='active').length,68)
 assert.deepEqual((await h.db.prepare("SELECT 1 FROM oa_operators WHERE email IN ('assistant-01@example.com','assistant-02@example.com')").all()).results,[])
 const catalogAfter = await h.api('/api/barrow/catalog-maintenance/export.json')
 assert.equal(catalogAfter.listings.length,3)
 const archivedProduct = (await h.api('/api/barrow/catalog-maintenance/export.json')).listings.find(row => row.sku==='FLAX-OLD')
 assert.equal(archivedProduct.listing,'removed')
 const {history: orders} = await h.api(historyDoor)
 assert.equal(orders.length,120)
 assert.equal(orders.reduce((sum,row)=>sum+row.value.lines.length,0),240)
 const first = orders.find(row=>row.source_id==='000101').value
 assert.deepEqual({date:first.date, facts:first.sourceFacts, status:first.status, amount:first.totalCents, lines:first.lines.map(line=>[line.sku,line.quantity,line.openQuantity,line.unitCents])},
  {date:'2026-11-01T01:30:00-04:00',facts:{po:'PO-雪-0001',shipStart:'2026-11-15',shipEnd:'2026-12-15'},status:'APPROVED',amount:21000,lines:[['OAT-1',2,1,6500],['FLAX-1',4,3,1850]]})
 assert.equal(orders.find(row=>row.source_id==='000102').value.date,'2026-11-01T01:30:00-05:00')
 assert.equal(first.originals[0].fields.NOTES, 'Emboss “Café, 雪”.\nLeave at receiving until 16:00 local. ' + 'Pack separately. '.repeat(40))
 const retained = (await h.api(historyDoor)).imports.find(row=>row.system==='nuorder')
 const description = JSON.parse(retained.source_json).catalog.products[0].original.DESCRIPTION
 assert.equal(description, 'Étoffe lin, « neige » — woven for spring.\n' + 'Cut in small batches and woven on a restored loom. '.repeat(48))
 await timed('Replay both original file batches', async () => {
  const samePeople = await h.api(peopleDoor+'/preview', people), sameHistory = await h.api(historyDoor+'/preview', history)
  assert.equal(samePeople.fingerprint,preview.fingerprint)
  assert.equal(sameHistory.fingerprint,detail.fingerprint)
  assert.equal((await applyPeople(samePeople)).id,applied.id)
  assert.equal((await attach(sameHistory)).replayed,true)
 })
 const replayedExport = await h.api('/api/barrow/export.json')
 replayedExport.manifest.exportedAt = after.manifest.exportedAt
 assert.deepEqual(replayedExport,after)
 assert.deepEqual(await h.api('/api/barrow/catalog-maintenance/export.json'),catalogAfter)
 assert.equal(h.mail.requests.length, mailBefore)
 assert.deepEqual(await pierCustody(),beforePier)
 const otherFile = structuredClone(history)
 otherFile.orders.csv = otherFile.orders.csv.replace('PO-雪-0001','PO-edited')
 assert.equal((await attach(detail,otherFile,{status:409})).error.code,'IMPORT_CHANGED')
 await timed('Check five owner and buyer records', async () => {
  const names = ['Café 雪','Björk & Rós','São Brás','Woven ☀','Maison Coquelicot']
  for (const [i,code] of codes.slice(0,5).entries()) {
   const accountId = 'firth-'+code, number=i+1, actor = {as:i ? await h.signIn(primary(number),'existing') : establishedSession}
   const member = (await h.api('/api/barrow/state',undefined,actor)).actor.company
   assert.equal(member.state,'active')
   assert.equal(member.name,`${names[i]} Buyer ${String(number).padStart(2,'0')}`)
   assert.deepEqual({rights:member.rights,locations:member.locations,perOrderLimitCents:member.perOrderLimitCents,approvalLimitCents:member.approvalLimitCents},buyerPolicy)
   assert.deepEqual(await h.api('/api/barrow/company/members?accountId='+accountId,undefined,actor), await h.api('/api/barrow/company/members?accountId='+accountId))
   const owner = await h.api('/api/barrow/accounts/by-id/'+accountId)
   const account = await h.api('/api/barrow/accounts/by-id/'+accountId,undefined,actor)
   assert.deepEqual(account,owner)
   assert.deepEqual(account.value,{name:`${names[i]} Retail ${String(number).padStart(2,'0')}`,email:primary(number),currency:'USD',pierCustomerId:customers[code],termsDays:number%2===0?15:30,minimumCents:10000,prices,providerReferences:{nuorder:code}})
   const catalogue = await h.api('/api/barrow/catalogue?accountId='+accountId,undefined,actor)
   assert.deepEqual(catalogue.items.map(row=>[row.name,row.barcode,row.unitCents]), [['Firth Linen — Café','001234567890',6500],['Firth Linen — Café','001234567891',1850]])
   const locs = await h.api('/api/barrow/locations?accountId='+accountId,undefined,actor)
   assert.deepEqual(locs,await h.api('/api/barrow/locations?accountId='+accountId))
   assert.deepEqual(locs.locations.map(({value,isDefault,kind})=>[kind,value.name,value.line1,value.line2??'',value.city,value.state,value.zip,isDefault]), [
    ['bill-to','Mill & Café',`${number} Old Mill Road`,'Unit 2','Boston','MA','02108',true],
    ['ship-to','Mill & Café',`${number} Old Mill Road`,'Unit 2','Boston','MA','02108',false],
    ['ship-to','East Dock',`${number} River Lane`,'','Brooklyn','NY','11201',true],
   ])
   await h.api('/api/barrow/accounts/by-id/firth-00036',undefined,{...actor,status:404})
   await h.api(historyDoor,undefined,{...actor,status:403})
   const ownHistory = await h.api('/api/barrow/order-import-history?accountId='+accountId,undefined,actor)
   assert.deepEqual(ownHistory,await h.api('/api/barrow/order-import-history?accountId='+accountId))
   const placed = ownHistory.orders.find(order=>order.id===String(100+number).padStart(6,'0'))
   assert.deepEqual(placed,{
    key:orders.find(row=>row.source_id===placed.id).id,id:placed.id,accountId,currency:'USD',totalCents:21000,shippingCents:600,
    status:['APPROVED','SHIPPED','CANCELLED','PENDING'][(number-1)%4],
    date:['2026-11-01T01:30:00-04:00','2026-11-01T01:30:00-05:00'][i]??'2026-11-03',
    po:`PO-雪-${String(number).padStart(4,'0')}`,shipStart:'2026-11-15',shipEnd:'2026-12-15',
    lines:[{sku:'OAT-1',quantity:2,unitCents:6500,openQuantity:[1,4,5].includes(number)?1:0},
     {sku:'FLAX-1',quantity:4,unitCents:1850,openQuantity:[1,4,5].includes(number)?3:0}],
   })
   assert.deepEqual((await h.api('/api/barrow/order-import-history?accountId=firth-00035',undefined,actor)).orders,[])
   assert.deepEqual(await h.api('/api/barrow/company/invitations',undefined,actor),{invitations:[]})
  }
 })
 assert.equal(h.mail.requests.slice(mailBefore).filter(row=>row.message.subject?.includes('invitation')).length,0)
})

test('Brand Admin reviews preserve commercial and identity boundaries across files', async t => {
 const {h,pier,products} = await sparkFixture(t)
 const native = await h.api('/api/barrow/accounts/by-id/cedar')
 const headers = ['COMPANY CODE','NAME','CURRENCY CODE','ACTIVE','PAYMENT TERMS','PRICE SHEET','ADDRESS TYPE','ADDRESS LINE 1','ADDRESS CITY','ADDRESS STATE','ADDRESS ZIP','ADDRESS COUNTRY','DEFAULT BILLING','DEFAULT SHIPPING','DEFAULT DISCOUNT','SURCHARGE']
 const company = ['store-1','Cedar','USD','Y','Net 30','','BOTH','1 Mill St','Boston','MA','02108','USA','Y','Y','','']
 const people = (fields = {}) => {
  const rows = [headers,headers.map((k,i)=>fields[k] ?? company[i])]
  const {base64} = wizWorkbook('split',{entityOnly:true,entities:{Companies:rows}})
  return {
   layout:'brand-admin',tenant:'reviewed-brand',effectiveOn:'2026-12-02',
   companies:{name:'companies.xlsx',sheet:'Companies',base64},
   buyers:{name:'buyers.csv',csv:csv([['CUSTOMER CODE','NAME','EMAIL'],['store-1','Cedar Buyer',native.value.email]])},
   accounts:{'store-1':{id:'cedar',pierCustomerId:products.customer.id,email:native.value.email}},
   buyerAccess:{},
  }
 }
 const preview = input => h.api(peopleDoor+'/preview',input)
 const apply = (input,report,options) => h.api(peopleDoor+'/apply',{...input,fingerprint:report.fingerprint,approveActiveMemberships:true,reason:applyReason},options)
 const reviewHistory = input => h.api(historyDoor+'/preview',input)
 const saveHistory = (input,report,options) => h.api(historyDoor+'/apply',{...input,fingerprint:report.fingerprint,reason:applyReason},options)
 await t.test('a blank source price sheet cannot redenominate a native book', async () => {
  const input = people({'CURRENCY CODE':'CAD'})
  const report = await preview(input)
  assert.equal(report.matches,false)
  await apply(input,report,{status:409})
  assert.deepEqual(await h.api('/api/barrow/accounts/by-id/cedar'),native)
 })
 await t.test('book reconciliation preserves sums above the safe integer range', async () => {
  const book = 'large-reviewed-book'
  const prices = [{sku:'A',minQty:1,unitCents:Number.MAX_SAFE_INTEGER},{sku:'B',minQty:1,unitCents:2}]
  await h.command('account.save',{id:book,value:{...native.value,name:'Separate price source',email:'large@example.test',pierCustomerId:book,prices}})
  const input = people({'PRICE SHEET':'Large'})
  input.priceLists = {Large:book}
  const report = await preview(input)
  assert.equal(report.matches,true,JSON.stringify(report.errors))
  assert.equal(String(report.totals[0].unitCents),'9007199254740993')
  assert.deepEqual(report.plannedTotals,report.totals)
 })
 await t.test('nonzero source price adjustments require resolution before activating prices', async () => {
  for (const field of ['DEFAULT DISCOUNT','SURCHARGE']) {
   const input = people({[field]:'20'})
   const report = await preview(input)
   assert.equal(report.matches,false)
   assert.ok(report.errors.some(message=>message.includes(field) && message.includes('store-1')))
   await apply(input,report,{status:409})
  }
 })
 await t.test('the published NET30 term is thirty days', async () => {
  const report = await preview(people({'PAYMENT TERMS':'NET30'}))
  assert.equal(report.matches,true)
  assert.equal(report.companies[0].termsDays,30)
 })
 await t.test('an untyped US address supplies both native defaults', async () => {
  const report = await preview(people({'ADDRESS TYPE':''}))
  assert.deepEqual(report.locations.map(p=>[p.kind,p.value.zip,p.isDefault]),[['bill-to','02108',true],['ship-to','02108',true]])
  assert.equal(report.source.locations,2)
  assert.equal(report.omissions.filter(x=>x.entity==='locations').length,0)
 })
 const former = await h.signIn(native.value.email)
 await h.api('/api/barrow/state',undefined,{as:former})
 await t.test('a retained-only buyer with existing native access needs reconciliation', async () => {
  const input = people()
  input.buyerAccess[native.value.email] = {state:'inactive'}
  const report = await preview(input)
  assert.equal(report.matches,false)
  await apply(input,report,{status:409})
  assert.equal((await h.api('/api/barrow/state',undefined,{as:former})).actor.company.state,'active')
 })

 const input = people({'DEFAULT BILLING':'N','DEFAULT SHIPPING':'N'})
 input.accounts['store-1'] = {id:'new-shop',email:'new-shop@example.test',pierCustomerId:'new-shop'}
 input.buyers.csv = csv([['CUSTOMER CODE','NAME','EMAIL'],['store-1','Buyer','new-shop@example.test']])
 const approved = await preview(input)
 assert.equal(approved.matches,true,JSON.stringify(approved.errors))
 await apply(input,approved)
 const history = nuorderInput()
 history.tenant = input.tenant
 delete history.lists
 delete history.images
 await t.test('history must agree with the company file on its account mapping', async () => {
  const report = await reviewHistory(history)
  assert.equal(report.matches,false)
  await saveHistory(history,report,{status:409})
  assert.equal((await h.api(historyDoor)).history.length,0)
 })
 await t.test('a new tenant or customer code cannot take over an imported account', async () => {
  for (const change of ['tenant','code']) {
   const changed = structuredClone(input)
   if (change==='tenant') changed.tenant='second-brand'
   else {
    changed.companies={name:'companies.csv',csv:csv([headers,['renamed',...company.slice(1)]])}
    changed.buyers.csv=changed.buyers.csv.replace('store-1','renamed')
    changed.accounts={renamed:changed.accounts['store-1']}
   }
   const report=await preview(changed)
   assert.equal(report.matches,false)
   await apply(changed,report,{status:409})
  }
 })
 history.authority.customers['store-1']='new-shop'
 await t.test('orders keep their historical unit prices when the current book no longer sells the SKU', async () => {
  const report = await reviewHistory(history)
  assert.equal(report.matches,true,JSON.stringify(report.errors))
  await saveHistory(history,report)
  const orders=(await h.api(historyDoor)).history
  assert.deepEqual(orders.map(o=>o.value.lines[0].unitCents).sort(),[6500,7000])
  assert.deepEqual((await h.api('/api/barrow/accounts/by-id/new-shop')).value.prices,[])
 })
 await t.test('archived source customers keep their historical orders with a closed empty book', async () => {
  const archived = people({ACTIVE:'N'})
  archived.tenant='archive'
  archived.accounts={'store-1':{id:'closed-shop',email:'closed@example.test',pierCustomerId:'closed-shop'}}
  archived.buyers.csv=input.buyers.csv.replace('new-shop@example.test','closed@example.test')
  await apply(archived,await preview(archived))
  const past=structuredClone(history)
  past.tenant=archived.tenant
  past.authority.customers['store-1']='closed-shop'
  const report=await reviewHistory(past)
  assert.equal(report.matches,true,JSON.stringify(report.errors))
  await saveHistory(past,report)
  assert.equal((await h.api('/api/barrow/order-import-history?accountId=closed-shop')).orders.length,2)
  assert.equal((await h.api('/api/barrow/accounts/by-id/closed-shop')).value.lifecycle,'closed')
 })

 // Use an independent order batch on a stocked account for catalog and legacy receipts.
 const catalog=nuorderInput()
 delete catalog.lists
 delete catalog.images
 await t.test('a supplied but unrecognized history file cannot disappear from the receipt', async () => {
  const mistyped={...catalog,invoices:{name:'balances.csv',csv:'Invoice,Balance\nI-1,120.00\n'}}
  const response=await h.request(historyDoor+'/preview',{method:'POST',body:mistyped})
  assert.equal(response.status,400)
  assert.equal((await response.json()).error.code,'IMPORT_SOURCE')
 })
 const orderReport=await reviewHistory(catalog)
 assert.equal(orderReport.matches,true,JSON.stringify(orderReport.errors))
 const receipt=await saveHistory(catalog,orderReport)
 await t.test('a pre-upgrade receipt cannot attest to unverified file bytes', async () => {
  await h.db.prepare("UPDATE bw_platform_imports SET source_json=json_remove(source_json,'$.manifestHash') WHERE id=?").bind(receipt.id).run()
  const changed=structuredClone(catalog)
  changed.orders.csv=changed.orders.csv.replace('PO-100','changed')
  await saveHistory(changed,orderReport,{status:409})
  assert.equal((await h.api(historyDoor)).history.find(o=>o.import_id===receipt.id && o.source_id==='NU-1').value.sourceFacts.po,'PO-100')
 })
 await t.test('disabled and cancelled products stay unavailable for sale', async () => {
  for (const flag of ['DISABLED','CANCELLED ','CANCELLED']) {
   const restricted=structuredClone(catalog)
   restricted.products.csv=csv([['Product ID','Style Number','Color','Size','Archived','Case Pack','Increment',flag],['product-1','OAT','Natural','Case','N',2,2,'Y']])
   const report=await reviewHistory(restricted)
   assert.equal(report.matches,true,JSON.stringify(report.errors))
   await saveHistory(restricted,report)
   const listing=(await h.api('/api/barrow/catalog-maintenance/export.json')).listings.find(p=>p.sku==='OAT-1')
   assert.equal(listing.listing,'removed')
   assert.equal((await h.api('/api/barrow/catalogue?accountId=cedar')).items.some(p=>p.sku==='OAT-1'),false)
  }
 })
 await t.test('a product import preserves other native attributes and unrelated listing revisions', async () => {
  const door='/api/barrow/catalog-maintenance'
  const columns=['sku','variantKey','style','color','size','attributes','categories','assortments','mediaSha256','listing']
  const rows=[columns,['OAT-1','product-1','OAT','Natural','Case','{"material":"linen"}','','','','listed'],
   ['FLAX-ARCHIVE','retired','Flax','Blue','Case','{}','','','','removed']]
  await pier.command('item.save',{sku:'FLAX-ARCHIVE',name:'Separate variant',unit:'case',packSize:'1'})
  const {base64}=wizWorkbook('split',{entityOnly:true,entities:{Catalog:rows}})
  const workbook={name:'native.xlsx',base64}
  const review=await h.api(door+'/preview',{workbook})
  assert.equal(review.canApply,true,JSON.stringify(review.issues))
  await h.api(door+'/apply',{workbook,fingerprint:review.fingerprint,reason:applyReason,approveRemoved:true})
  const before=(await h.api(door+'/export.json')).listings.find(row=>row.sku==='FLAX-ARCHIVE')
  const changed=structuredClone(catalog)
  changed.products.csv=changed.products.csv.replace('Spring 2027','Summer 2027')
  await saveHistory(changed,await reviewHistory(changed))
  const after=(await h.api(door+'/export.json')).listings
  assert.equal(after.find(row=>row.sku==='OAT-1').attributes.material,'linen')
  assert.deepEqual(after.find(row=>row.sku==='FLAX-ARCHIVE'),before)
 })
 await t.test('the catalog maintenance workbook can preserve an imported Pier tombstone', async () => {
  const retired=nuorderInput('csv',{retired:true})
  delete retired.lists
  delete retired.images
  await saveHistory(retired,await reviewHistory(retired))
  const file=await h.request('/api/barrow/catalog-maintenance/export.xlsx')
  const workbook={name:'review.xlsx',base64:Buffer.from(await file.arrayBuffer()).toString('base64')}
  const report=await h.api('/api/barrow/catalog-maintenance/preview',{workbook})
  assert.equal(report.canApply,true,JSON.stringify(report.issues))
 })
 await t.test('history pagination uses the instant in an offset-bearing order date', async () => {
  const dated=structuredClone(catalog)
  dated.orders.csv=dated.orders.csv.replaceAll('NU-1','A-later').replaceAll('NU-2','Z-earlier')
   .replace('2026-10-01','2026-11-01T01:15:00-05:00').replace('2026-10-02','2026-11-01T01:45:00-04:00')
  await saveHistory(dated,await reviewHistory(dated))
  const page=await h.api('/api/barrow/order-import-history?accountId=cedar')
  assert.deepEqual(page.orders.slice(0,2).map(order=>order.id),['A-later','Z-earlier'])
 })
 await t.test('the file command identifies an invalid export value and the row to correct', async () => {
  const dir=await mkdtemp(join(tmpdir(),'barrow-files-'))
  try {
   await writeFile(join(dir,'owner-session'),h.cookie,{mode:0o600})
   const manifest=people()
   manifest.companies={path:'companies.csv'}
   manifest.buyers={path:'buyers.csv'}
   await writeFile(join(dir,'manifest.json'),JSON.stringify(manifest))
   await writeFile(join(dir,'companies.csv'),csv([headers,company.map((v,i)=>headers[i]==='ACTIVE'?'UNKNOWN':v)]))
   await writeFile(join(dir,'buyers.csv'),input.buyers.csv)
   await assert.rejects(promisify(execFile)(process.execPath,['scripts/move-nuorder.mjs','--kind','people','--base',h.origin,'--manifest',join(dir,'manifest.json'),'--session-file',join(dir,'owner-session')]),error=>{
    assert.equal(error.code,1)
    assert.match(error.stderr,/row 2.*ACTIVE/i)
    return true
   })
  } finally {await rm(dir,{recursive:true,force:true})}
 })
})

test('malformed private manifest data stays out of command diagnostics', async () => {
 const dir=await mkdtemp(join(tmpdir(),'barrow-manifest-'))
 try {
  const path=join(dir,'manifest.json')
  await writeFile(path,'PRIVATE-CUSTOMER-DETAIL')
  await assert.rejects(promisify(execFile)(process.execPath,['scripts/move-nuorder.mjs','--kind','people','--base','http://localhost','--manifest',path,'--session-file',join(dir,'unused')]),error=>{
   assert.equal(error.code,1)
   assert.doesNotMatch(error.stderr,/PRIVATE|CUSTOMER/)
   assert.match(error.stderr,/manifest.*JSON/i)
   return true
  })
 } finally {await rm(dir,{recursive:true,force:true})}
})
