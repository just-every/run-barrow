import assert from 'node:assert/strict'
import test from 'node:test'
import { submitNuorder } from '../../scripts/move-nuorder.mjs'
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
 const session = {origin:h.origin,session:h.cookie}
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
 const preview = await timed('Company and buyer preview', () => submitNuorder('people',people,session))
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
 const applied = await timed('Company and buyer apply', () => submitNuorder('people',people,{...session,fingerprint:preview.fingerprint,reason:applyReason}))
 assert.equal(applied.replayed,false)
 assert.equal(h.mail.requests.length, mailBefore)
 assert.equal((await h.api('/api/barrow/accounts/by-id/firth-00036')).value.lifecycle,'closed')
 const detail = await timed('Product and order preview', () => submitNuorder('history',history,session))
 assert.ok(detail.matches, JSON.stringify(detail.errors))
 assert.deepEqual(detail.source,{documents:120,lines:240,lists:0,listLines:0})
 assert.deepEqual(detail.totals,[{currency:'USD',orders:120,quotes:0,totalCents:2520000,shippingCents:72000,quantity:720,openQuantity:240}])
 assert.equal(detail.catalog.source.products,3)
 assert.equal(detail.catalog.source.archivedProducts,1)
 assert.deepEqual(detail.catalog.retainedLinks.map(row=>[row.entity,row.sourceId,row.column]),[
  ['product','001234567890','SPEC SHEET'],['order','000101','PACKING LIST LINK'],
 ])
 const attach = (report, source=history, opts) => h.api(historyDoor+'/apply',{...source,fingerprint:report.fingerprint,reason:applyReason},opts)
 await timed('Product and order apply', () => submitNuorder('history',history,{...session,fingerprint:detail.fingerprint,reason:applyReason}))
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
