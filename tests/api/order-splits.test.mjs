import test from 'node:test';
import assert from 'node:assert/strict';
import { activateStaff, archive, installation, restore, stock, accountValue } from './harness.mjs';

test('ORD-009: a buyer chooses six cases now and four later; Pier dispatches six and a retried cancellation leaves three outstanding', async t => {
 const start='2027-03-05T15:00:00Z', later='2027-04-05';
 const pier=await installation({pier:true});t.after(()=>pier.close());
 const product=await stock(pier,'6');
 const po=await pier.command('po.draft',{supplierId:product.supplier.id,promiseDate:later,destinationWarehouse:'New York',reason:'Four cases for later release',lines:[{itemId:product.item.id,quantity:'4',price:'20.00'}]});
 await pier.command('po.approve',{poId:po.id,version:po.version});
 await pier.command('po.commit',{poId:po.id,version:po.version});
 let dropNext=false;
 const h=await installation({bindings:{PIER_ORIGIN:pier.origin,PIER_SESSION:pier.cookie,BARROW_TEST_CLOCK:start},networkEdge:async request=>{
  if(!dropNext||new URL(request.url).pathname!=='/api/pier/commands')return;
  dropNext=false;
  const result=await pier.raw('/api/pier/commands',{method:'POST',headers:{cookie:pier.cookie,origin:pier.origin,'content-type':'application/json'},body:await request.text()});
  assert.equal(result.status,200);
  return new Response(null,{status:503});
 }});
 t.after(()=>h.close());
 const account=await h.command('account.save',{id:'cedar',value:{...accountValue(product.customer.id),warehouses:['New York']}});
 const otherParty=await pier.command('party.save',{kind:'customer',name:'Birch Stores'});
 await h.command('account.save',{id:'birch',value:{...accountValue(otherParty.id,'other@example.test'),name:'Birch Stores'}});
 const buyer={as:await h.signIn(account.value.email)}, other={as:await h.signIn('other@example.test')};
 await h.command('shipping.settings',{revision:null,methods:[{id:'parcel',name:'Ground parcel',kind:'parcel',accountIds:[],states:[],warehouses:[],minCents:0,maxCents:null,baseCents:1500,handlingCents:250,freeOverCents:null,transitMinDays:2,transitMaxDays:5,quoteRequired:false}]});
 await h.command('commission.settings',{revision:null,rules:[{id:'original',rep:'Case rep',from:'2020-01-01',rateBps:1000,basis:'shipment',splits:[{rep:'Case rep',shareBps:10000}]}],reason:'Freeze the shipment earning basis.'});
 await h.command('account.save',{id:account.id,revision:account.revision,value:{...account.value,assignedRep:'Case rep'}});
 const input={accountId:account.id,reference:'SPLIT-10',lines:[{sku:'OAT-1',quantity:10}]};
 const plan={laterDate:later,nowQuantities:[6]};
 assert.equal((await h.command('order.prepare',{...input,shipmentPreference:'ship-complete'},{...buyer,status:409})).error.code,'STOCK');
 assert.equal((await h.command('order.prepare',{...input,split:{...plan,laterDate:'2027-04-04'}},{...buyer,status:409})).error.code,'PREBOOK_CAPACITY');
 assert.equal((await h.command('order.prepare',{...input,split:{...plan,nowQuantities:[1]}},{...buyer,status:409})).error.code,'MINIMUM');
 let order=await h.command('order.prepare',{...input,split:plan},buyer);
 const read=async (opts=buyer)=>(await h.api(`/api/barrow/orders/${order.id}/releases`,undefined,opts)).releases;
 const shipping=(await h.api(`/api/barrow/shipping/options?orderId=${order.id}`,undefined,buyer)).options[0];
 order=await h.command('shipping.select',{orderId:order.id,...shipping},buyer);
 assert.deepEqual((await read()).map(row=>[row.shipDate,row.ordered,row.freightCents,row.totalCents]),[['2027-03-05','6',1750,40750],[later,'4',0,26000]]);
 assert.equal((await h.request(`/api/barrow/orders/${order.id}/releases`,other)).status,404);
 const submit={orderId:order.id,revision:order.revision,deliveryAcknowledged:true};
 assert.equal((await h.command('order.submit',submit,{...buyer,status:409})).error.code,'SPLIT_ACCEPTANCE');
 await h.command('order.submit',{...submit,splitAcknowledged:true},buyer);
 order=await h.command('order.approve',{orderId:order.id});
 assert.equal(order.status,'approved');
 assert.equal((await pier.api('/api/pier/state')).orders.length,0);
 assert.equal((await h.command('order.prepare',{...input,reference:'COMPETING',split:plan},{...buyer,status:409})).error.code,'PREBOOK_CAPACITY');
 const releasePayload={orderId:order.id,windowId:'now',revision:order.revision,reason:'Release the reviewed first six cases.'};
 assert.equal((await h.command('split.release',releasePayload,{...buyer,status:403})).error.code,'FORBIDDEN');
 assert.equal((await h.command('split.release',{...releasePayload,windowId:'later'},{status:409})).error.code,'SPLIT_DATE');
 const first=await h.command('split.release',releasePayload);
 assert.equal((await h.command('split.release',releasePayload)).releaseId,first.releaseId);
 order=first.order;
 dropNext=true;
 assert.equal((await h.command('order.approve',{orderId:first.releaseId},{status:503})).error.code,'PIER_UNAVAILABLE');
 const release=await h.command('order.approve',{orderId:first.releaseId});
 const upstream=(await pier.api('/api/pier/state')).orders;
 assert.deepEqual(upstream.map(row=>[row.id,row.lines[0].quantity,row.lines[0].reserved]),[[release.pierOrderId,'6','6']]);
 const invoicePath=`/api/barrow/invoices/${release.id}.csv`;
 assert.equal((await h.request(invoicePath,buyer)).status,409);
 await pier.command('dispatch.create',{orderId:release.pierOrderId,shipmentReference:'First six cases',lines:[{orderLineId:upstream[0].lines[0].id,quantity:'6'}]});
 const shipped=await h.command('order.refresh',{orderId:release.id});
 assert.equal((await h.command('order.refresh',{orderId:release.id})).revision,shipped.revision);
 const invoice=await h.request(invoicePath,buyer);
 assert.equal(invoice.status,200);
 const csv=await invoice.text();
 assert.match(csv,/"6","6500","39000","40750"/);
 assert.match(csv,/"SHIPPING".*"1750","1750","40750"/);
 assert.equal((await h.request(invoicePath,other)).status,404);

 const cancellation={orderId:order.id,windowId:'later',revision:order.revision,line:1,quantity:1,reason:'Buyer requested one fewer case before release.'};
 const reduced=await h.command('split.cancel',cancellation);
 assert.equal((await h.command('split.cancel',cancellation)).order.revision,reduced.order.revision);
 assert.equal((await h.command('split.cancel',{...cancellation,quantity:2},{status:409})).error.code,'CHANGED');
 const released=await read();
 assert.deepEqual(released.map(row=>[row.ordered,row.shipped,row.cancelled,row.allocated,row.backordered,row.outstanding,row.freightCents,row.history.length]),[['6','6','0','0','0','0',1750,0],['4','0','1','0','3','3',0,1]]);
 assert.equal((await pier.api('/api/pier/state')).orders.length,1);
 const commissions=await h.api('/api/barrow/reports/commissions?accountId=cedar');
 assert.deepEqual(commissions.rows.map(row=>[row.orderId,row.ruleId,row.netCents]),[[release.id,'original',3900]]);
 const report=await h.api('/api/barrow/reports/fulfillment?accountId=cedar');
 assert.deepEqual(report.releases.map(row=>[row.shipped,row.outstanding]),[['6','0'],['0','3']]);
 const exported=await h.api('/api/barrow/export.json',undefined,buyer);
 assert.deepEqual(exported.releases.map(row=>[row.id,row.sourceOrderId,row.currency,row.outstanding]),[[`${order.id}:now`,release.pierOrderId,'USD','0'],[`${order.id}:later`,null,'USD','3']]);
 assert.equal((await h.api('/api/barrow/export.json',undefined,other)).releases.length,0);
 assert.deepEqual(exported.manifest.totals.map(row=>[row.orderCents,row.invoiceCents]),[[66750,40750]]);
 const releaseCsv=await (await h.request('/api/barrow/export/releases.csv',buyer)).text();
 assert.match(releaseCsv,new RegExp(`${order.id}:later`));
 assert.match(releaseCsv,/""quantity"":3/);
 assert.match(releaseCsv,/""quantity"":1/);
 const sales=await h.api('/api/barrow/reports/sales?accountId=cedar');
 assert.deepEqual(sales.totals.map(row=>[row.bookedCents,row.shippedCents,row.invoicedCents,row.freightCents,row.invoicedFreightCents]),[[65000,39000,39000,1750,1750]]);
 assert.equal(await (await h.request(invoicePath,buyer)).text(),csv);

 await pier.command('receipt.create',{poId:po.id,supplierReference:'The four inbound cases arrived',lines:[{poLineId:po.lines[0].id,locationId:product.location.id,quantity:'4',cost:'20.00'}]});
 await h.configure({BARROW_TEST_CLOCK:'2027-04-05T15:00:00Z'});
 const second=await h.command('split.release',{orderId:order.id,windowId:'later',revision:reduced.order.revision,reason:'Release the three remaining cases on their date.'});
 const rest=await h.command('order.approve',{orderId:second.releaseId});
 assert.deepEqual([rest.lines[0].quantity,rest.totalCents,rest.reservation[0].reserved],[3,19500,'3']);
 assert.deepEqual((await read()).map(row=>[row.shipped,row.cancelled,row.allocated,row.outstanding]),[['6','0','0','0'],['0','1','3','3']]);
});

test('ORD-009: per-release quantity rules survive a Pier outage, cancellation replay and archive restore', async t => {
 const pierOrigin = 'http://127.0.0.1:9', laterDate = '2027-04-05';
 let offline = false;
 const h = await installation({
  bindings:{PIER_ORIGIN:pierOrigin,PIER_SESSION:'synthetic-test-session',BARROW_TEST_CLOCK:'2027-03-05T15:00:00Z'},
  networkEdge:request => {
   const url = new URL(request.url);
   if (url.origin !== pierOrigin) return;
   assert.equal(url.pathname, '/api/pier/state');
   if (offline) return new Response(null, { status:503 });
   return Response.json({
    items:[{id:'oats',sku:'OAT-1',name:'Granola',unit:'case'}], parties:[{id:'cedar',kind:'customer'}],
    locations:[{id:'shelf',kind:'bin',warehouse:'New York'}], positions:[{itemId:'oats',locationId:'shelf',status:'sellable',available:'6'}],
    purchaseOrders:[{id:'inbound',status:'committed',promiseDate:laterDate,destinationWarehouse:'New York',lines:[{itemId:'oats',quantity:'5',received:'0'}]}],
    orders:[],
   });
  },
 });
 t.after(() => h.close());
 const value = accountValue('cedar');
 value.prices[0] = {...value.prices[0],minQty:1,increment:2};
 await h.command('account.save', {id:'cedar',value});
 const otherAccount = accountValue('birch','birch@example.test');
 await h.command('account.save', {id:'birch',value:{...otherAccount,name:'Birch Stores'}});
 const buyer = {as:await h.signIn(value.email)};
 const otherBuyer = {as:await h.signIn(otherAccount.email)};
 const {who:operations} = await activateStaff(h,'warehouse@example.test',{
  role:'operations',accounts:['cedar'],warehouses:['New York'],reports:[],discountLimitCents:0,stockExceptionLimitCents:0,
 });
 const draft = await h.command('order.prepare', {accountId:'cedar',lines:[{sku:'OAT-1',quantity:10}],split:{laterDate,nowQuantities:[5]}}, buyer);
 await h.command('order.submit', {orderId:draft.id,revision:draft.revision,splitAcknowledged:true}, buyer);
 const order = await h.command('order.approve', {orderId:draft.id});

 offline = true;
 const cancel = {orderId:order.id,windowId:'later',revision:order.revision,line:1,quantity:2,reason:'Buyer requested two fewer cases.'};
 await h.command('split.cancel', cancel, {...operations,status:403});
 assert.equal((await h.command('split.cancel', {...cancel,quantity:1}, {status:409})).error.code,'QUANTITY');
 const reduced = await h.command('split.cancel', cancel);
 assert.equal((await h.command('split.cancel', cancel)).order.revision,reduced.order.revision);
 const url = `/api/barrow/orders/${order.id}/releases`;
 const source = (await h.api(url,undefined,buyer)).releases[1];
 assert.deepEqual([source.ordered,source.cancelled,source.outstanding],['5','2','3']);
 assert.equal((await h.request(url,otherBuyer)).status,404);
 assert.deepEqual((await h.api('/api/barrow/export.json',undefined,otherBuyer)).releases,[]);

 const target = await installation({bindings:{PIER_ORIGIN:pierOrigin,PIER_SESSION:'synthetic-test-session'}});
 t.after(() => target.close());
 await restore(target,await archive(h));
 const restored = (await target.api(url)).releases[1];
 assert.deepEqual(restored,{...source,restored:true});
 const originalPlan = (await h.api(`/api/barrow/orders/${order.id}`,undefined,buyer)).split;
 const restoredPlan = (await target.api(`/api/barrow/orders/${order.id}`)).split;
 assert.deepEqual(restoredPlan,{...originalPlan,restored:true});
 assert.equal((await target.command('split.cancel',{...cancel,revision:restored.revision},{status:409})).error.code,'SPLIT_STATE');
});
