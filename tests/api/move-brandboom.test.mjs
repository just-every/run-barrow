import test from 'node:test';
import assert from 'node:assert/strict';
import { brandboomCustomers, brandboomFixture, brandboomOrders } from './brandboom-fixture.mjs';

test('Brandboom maps duplicate company names by ID, reconciles open order values and retains original exports and diagnostics',async t=>{
 const {h,pier,input,endpoint,preview,apply}=await brandboomFixture(t);
 const mail=h.mail.deliveries.length,pierOrders=(await pier.api('/api/pier/state')).orders;
 const report=await preview();
 assert.equal(report.matches,true);
 assert.deepEqual(report.brandboom.customers,[
  {sourceId:'00301',name:'Cedar Street Pantry',accountId:'cedar'},
  {sourceId:'00302',name:'Cedar Street Pantry',accountId:'west'},
 ]);
 assert.deepEqual(report.brandboom.locations.map(({customerId,kind,value})=>[customerId,kind,value.line1]),[
  ['00301','bill-to','100 Court Street'],['00301','ship-to','200 Court Street'],
  ['00302','bill-to','300 Court Street'],['00302','ship-to','300 Court Street'],
 ]);
 assert.deepEqual(report.catalog.planned,{products:2,archivedProducts:0,images:0});
 assert.deepEqual(report.brandboom.openTotals,[
  {currency:'CAD',sourceOrders:1,plannedOrders:1,sourceCents:12000,plannedCents:12000},
  {currency:'USD',sourceOrders:1,plannedOrders:1,sourceCents:13000,plannedCents:13000},
 ]);
 assert.deepEqual(report.plannedTotals,report.totals);
 assert.deepEqual(report.brandboom.plannedByStatus,report.byStatus);
 assert.deepEqual(report.brandboom.diagnostics.map(({code,file,row,field})=>[code,file,row,field]),[
  ['RETAINED_FIELD','products.xls',undefined,'Inventory'],['RETAINED_FIELD','customers.xls',undefined,'Customer Note'],
  ['RETAINED_FIELD','orders.csv',undefined,'Buyer Note'],['MISSING_IMAGE','products.xls',2,'Image'],
  ['MISSING_IMAGE','products.xls',3,'Image'],['MISSING_LOOKBOOK','products.xls',undefined,'Lookbook'],
 ]);
 assert.equal((await h.api(endpoint)).imports.length,0);
 assert.equal((await h.request('/api/barrow/accounts/by-id/west')).status,404);
 assert.equal((await h.api('/api/barrow/locations?accountId=cedar')).locations.length,0);
 const applied=await apply(report);assert.ok(applied.id);
 assert.equal((await apply(report)).replayed,true);
 assert.equal((await apply(report,{...input,fullShowroom:true},409)).error.code,'IMPORT_CHANGED');

 const journal=await h.api(endpoint);
 assert.equal(journal.imports.length,1);
 const [{source_json,report_json,scope_json,fingerprint}]=journal.imports;
 assert.equal(fingerprint,report.fingerprint);
 assert.deepEqual(JSON.parse(scope_json),['cedar','west']);
 assert.deepEqual(JSON.parse(source_json).artifacts,[input.products,input.customers,{name:input.orders.name,base64:input.orders.base64}]);
 assert.deepEqual(JSON.parse(report_json).brandboom.diagnostics,report.brandboom.diagnostics);
 assert.deepEqual(journal.history.map(row=>[row.source_id,row.account_id,row.value.status]).sort(),[
  ['BB-100','cedar','Partially Shipped'],['BB-200','west','Ready to pack'],['BB-300','west','Shipped'],
 ]);
 const order=journal.history.find(row=>row.source_id==='BB-100').value;
 assert.deepEqual(order.lines.map(({sku,quantity,openQuantity,unitCents})=>[sku,quantity,openQuantity,unitCents]),[['OAT-1',4,2,6500]]);
 assert.equal(order.originals[0].fields['Buyer Note'],'Original, exact bytes');
 const cedar=await h.api('/api/barrow/accounts/by-id/cedar'),west=await h.api('/api/barrow/accounts/by-id/west');
 assert.equal(cedar.value.name,west.value.name);
 assert.deepEqual(cedar.value.prices,[{sku:'OAT-1',unitCents:6500,minQty:2,casePack:2,increment:2}]);
 assert.deepEqual((await h.api('/api/barrow/locations?accountId=west')).locations.map(location=>location.kind),['bill-to','ship-to']);
 const audit=(await h.api('/api/barrow/audit?action=import.approved')).events.find(event=>event.revision===report.fingerprint);
 assert.equal(audit.source,'brandboom.apply');
 assert.deepEqual(JSON.parse(audit.reason).openTotals,report.brandboom.openTotals);
 const exported=await h.api('/api/barrow/export.json');
 assert.equal(exported.sourceimports[0].source_json,source_json);
 assert.equal(exported.sourcehistory.length,3);
 assert.deepEqual((await h.api('/api/barrow/state')).orders,[]);
 assert.deepEqual((await pier.api('/api/pier/state')).orders,pierOrders);
 assert.equal(h.mail.deliveries.length,mail);
 const buyer={as:await h.signIn('buyer@example.test')};
 assert.equal((await h.request(endpoint,buyer)).status,403);
 assert.equal((await h.request(endpoint+'/preview',{...buyer,method:'POST',body:input})).status,403);
});

test('Brandboom reads detailed Excel orders, blocks address and balance differences and fences stale approval',async t=>{
 const {h,input,endpoint,preview,apply}=await brandboomFixture(t);
 const invalidAddress={...input,customers:brandboomCustomers('90210')};
 const invalid=await preview(invalidAddress);
 assert.equal(invalid.matches,false);
 assert.equal(invalid.nativeEntities.source.addresses,4);
 assert.equal(invalid.nativeEntities.planned.addresses,3);
 assert.deepEqual(invalid.brandboom.diagnostics.find(item=>item.code==='ADDRESS_REVIEW'),{
  code:'ADDRESS_REVIEW',file:'customers.xls',row:3,field:'Zip',message:'ZIP 90210 is not a NY ZIP code.',
 });
 assert.equal((await apply(invalid,invalidAddress,409)).error.code,'IMPORT_UNRESOLVED');
 const mismatchInput={...input,orders:brandboomOrders('xlsx','132.00')};
 const mismatch=await preview(mismatchInput);
 assert.equal(mismatch.matches,false);
 assert.deepEqual(mismatch.brandboom.openTotals[1],{
  currency:'USD',sourceOrders:1,plannedOrders:1,sourceCents:13200,plannedCents:13000,
 });
 assert.deepEqual(mismatch.brandboom.diagnostics.find(item=>item.code==='OPEN_VALUE_MISMATCH'),{
  code:'OPEN_VALUE_MISMATCH',file:'orders.xlsx',row:2,field:'Open Merchandise Total',message:'Order BB-100 reports 13200 open cents; its lines reconcile to 13000.',
 });
 assert.equal((await apply(mismatch,mismatchInput,409)).error.code,'IMPORT_UNRESOLVED');
 assert.equal((await h.api(endpoint)).imports.length,0);

 const xls=await preview({...input,orders:brandboomOrders('xls')});
 const excel={...input,orders:brandboomOrders('xlsx')};
 const report=await preview(excel);
 assert.deepEqual(xls.brandboom.openTotals,report.brandboom.openTotals);
 const cedar=await h.api('/api/barrow/accounts/by-id/cedar');
 await h.command('account.save',{id:cedar.id,revision:cedar.revision,value:{...cedar.value,termsDays:45}});
 assert.equal((await apply(report,excel,409)).error.code,'IMPORT_CHANGED');
 await apply(await preview(excel),excel);
 const retained=await h.api(endpoint);
 assert.deepEqual(JSON.parse(retained.imports[0].source_json).artifacts.at(-1),{
  name:excel.orders.name,base64:excel.orders.base64,sheet:excel.orders.sheet,
 });
 assert.equal((await preview(excel)).planned.newDocuments,0);
});
