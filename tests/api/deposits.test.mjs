import test from 'node:test';
import { runScenarios } from './scenarios.mjs';
import assert from 'node:assert/strict';
import {csvRows} from './line-sheet-fixture.mjs';
import {paymentScheduleFixture,releasedDepositFixture} from './prebook-fixture.mjs';
import {activateStaff,archive,installation,restore,accountValue} from './harness.mjs';

async function verifyFixedPaymentSchedule(t) {
 const {h,edge,account,buyer,publication}=await paymentScheduleFixture(t);
 await h.command('prebook.publish',{...publication,depositBps:3000},{status:400});
 await h.command('prebook.publish',{...publication,depositCents:10.5},{status:400});
 const published=await h.command('prebook.publish',publication);
 const input={accountId:account.id,reference:'SPRING',prebook:{seasonId:publication.id,windowIds:['second','first']},lines:[{sku:'RYE-1',quantity:6},{sku:'OAT-1',quantity:8}]};
 const percentage=await h.command('prebook.publish',{...publication,id:'percentage',depositCents:undefined,depositBps:3333,revision:published.revision});
 const percentageDraft=await h.command('order.prepare',{...input,prebook:{seasonId:'percentage',windowIds:['first']},lines:[{sku:'OAT-1',quantity:1}]},buyer);
 assert.deepEqual(percentageDraft.prebook.paymentSchedule,[{windowId:'first',dueOn:'2027-03-05',totalCents:6500,depositCents:2167,balanceCents:4333}]);
 assert.equal((await h.command('order.prepare',{...input,lines:[{sku:'OAT-1',quantity:1}]},{...buyer,status:409})).error.code,'PREBOOK_DEPOSIT');
 const email=['schedule-purchaser','example.test'].join('@');
 await h.command('company.invite',{accountId:account.id,email,name:'Seasonal purchaser',policy:{rights:['purchaser'],locations:'all',perOrderLimitCents:20000,approvalLimitCents:null},reason:'Seasonal commitments above the limit require company approval.'},buyer);
 const purchaser={as:await h.signIn(email,'existing')};
 const message=h.mail.requests.findLast(row=>row.message.subject==='Your company buyer invitation'&&row.message.to.includes(email)).message;
 const invitation=new URL(message.text.match(/https?:\/\/[^\s<>]+\/app\?[^\s<>]+/)[0]);
 await h.command('company.accept',{invitationId:invitation.searchParams.get('companyInvitation'),token:invitation.searchParams.get('companyToken')},purchaser);
 let order=await h.command('order.prepare',input,purchaser);
 const schedule=[
  {windowId:'first',dueOn:'2027-03-05',totalCents:52000,depositCents:7429,balanceCents:44571},
  {windowId:'second',dueOn:'2027-03-10',totalCents:18000,depositCents:2572,balanceCents:15428},
 ];
 const orderPath='/api/barrow/orders/'+order.id,schedulePath=orderPath+'/payment-schedule';
 const read=()=>h.api(schedulePath,undefined,buyer);
 assert.deepEqual((await h.api(orderPath,undefined,buyer)).prebook.paymentSchedule,schedule);
 assert.equal(order.prebook.depositCents,10001);
 assert.equal(order.prebook.depositCents+schedule.reduce((sum,row)=>sum+row.balanceCents,0),order.totalCents);
 assert.equal((await h.command('shipping.select',{orderId:order.id},{...buyer,status:409})).error.code,'PREBOOK_IMMUTABLE');
 assert.deepEqual(await h.api('/api/barrow/shipping/options?orderId='+order.id,undefined,buyer),{required:false,options:[]});
 const waiting=await h.command('order.submit',{orderId:order.id},purchaser);
 assert.equal(waiting.status,'awaiting-company-approval');
 const submitted=await h.command('order.company-approve',{orderId:order.id,revision:waiting.revision,reason:'Company approved the reviewed seasonal commitment.'},buyer);
 assert.equal(submitted.status,'submitted');
 assert.equal(submitted.totalCents,70000);
 assert.equal(submitted.delivery,undefined);
 order=await h.command('order.approve',{orderId:order.id});
 const confirmations=await h.api(orderPath+'/confirmations',undefined,buyer);
 assert.deepEqual(confirmations.confirmations.map(row=>row.snapshot.paymentSchedule),[schedule,schedule]);
 const confirmationPath=`${orderPath}/confirmations/${confirmations.confirmations.at(-1).number}`;
 for(const extension of ['pdf','csv']){
  const response=await h.request(`${confirmationPath}.${extension}`,buyer);
  assert.equal(response.status,200);
  const document=await response.text();
  assert.match(document,/scheduled balance USD 445\.71[\s\S]*2027-03-05/);
  assert.match(document,/scheduled balance USD 154\.28[\s\S]*2027-03-10/);
 }
 const balances=async()=> (await read()).windows.map(row=>[row.status,row.appliedCents,row.remainingCents]);
 assert.deepEqual(await balances(),[['scheduled',0,52000],['scheduled',0,18000]]);
 await h.command('card.connect',{secretKey:'synthetic-barrow-1',consent:true,reason:'Owner reviewed the card merchant.',surchargeBps:200,allowedStates:['NY']});
 let payment=await h.command('card.prepare',{orderId:order.id},buyer);edge.complete(payment);
 payment=await h.command('card.refresh',{paymentId:payment.id},buyer);
 payment=await h.command('card.authorize',{paymentId:payment.id,consent:true,amountCents:10001,surchargeCents:payment.surchargeCents},buyer);
 payment=await h.command('card.capture',{paymentId:payment.id,reason:'Capture the approved fixed deposit.'});
 assert.equal(payment.amountCents,10001);
 await h.command('prebook.close',{id:publication.id,revision:percentage.revision,reason:'Close intake after accepting the commitment.'});
 await h.configure({BARROW_TEST_CLOCK:'2027-03-05T15:00:00Z'});
 assert.deepEqual(await balances(),[['due',0,52000],['scheduled',0,18000]]);
 order=(await h.command('prebook.delay',{orderId:order.id,revision:order.revision,windowId:'second',estimatedDate:'2027-03-12',reason:'The supplier updated its stock estimate.'})).order;
 const release=async windowId=>{
  const result=await h.command('prebook.release',{orderId:order.id,revision:order.revision,windowId,reason:'Release the promised stock.'});
  order=result.order;
  return h.command('order.approve',{orderId:result.releaseId});
 };
 const allocate=(invoice,amountCents,opts)=>h.command('card.allocate',{paymentId:payment.id,orderId:invoice.id,orderRevision:invoice.revision,sourceRevision:order.revision,amountCents,reason:'Apply verified deposit principal to this invoice.'},opts);
 const first=await release('first');
 assert.equal(first.invoice.dueAt,'2027-03-05');
 const intent=edge.intents.get(payment.providerPaymentId);intent.currency='cad';
 await allocate(first,7429,{status:409});
 assert.deepEqual(await balances(),[['due',0,52000],['scheduled',0,18000]]);
 intent.currency='usd';
 await allocate(first,7429);
 assert.deepEqual(await balances(),[['due',7429,44571],['scheduled',0,18000]]);
 await h.configure({BARROW_TEST_CLOCK:'2027-03-10T15:00:00Z'});
 assert.deepEqual(await balances(),[['due',7429,44571],['due',0,18000]]);
 await h.configure({BARROW_TEST_CLOCK:'2027-03-12T15:00:00Z'});
 const second=await release('second');
 assert.equal(second.invoice.dueAt,'2027-03-10');
 assert.equal(second.requestedDate,'2027-03-12');
 await allocate(second,2572);
 assert.deepEqual(await balances(),[['due',7429,44571],['due',2572,15428]]);
 assert.equal(edge.captures,1);
 assert.deepEqual((await h.api(orderPath,undefined,buyer)).prebook.paymentSchedule,schedule);
 const exported=await h.api('/api/barrow/export.json',undefined,buyer);
 assert.deepEqual(exported.orders.find(row=>row.id===order.id).prebook.paymentSchedule,schedule);
 const csv=await h.request('/api/barrow/export/orders.csv',buyer);
 assert.equal(csv.status,200);
 const csvText=await csv.text();
 for(const id of [order.id,first.id,second.id]){
  const row=exported.orders.find(row=>row.id===id),snapshot=row.prebook??row.prebookRelease;
  assert.ok(csvText.includes('"'+JSON.stringify(snapshot).replaceAll('"','""')+'"'));
 }
 const other=await h.command('account.save',{id:'other',value:{...account.value,name:'Other schedule buyer',pierCustomerId:'other-party',email:['other-schedule','example.test'].join('@')}});
 await h.api(schedulePath,undefined,{as:await h.signIn(other.value.email),status:404});
 const restored=await installation({bindings:{BARROW_TEST_CLOCK:'2027-03-12T15:00:00Z'}});t.after(()=>restored.close());
 await restore(restored,await archive(h));
 const restoredOrder=await restored.api(orderPath);
 assert.deepEqual(restoredOrder.prebook,{...order.prebook,restored:true});
 assert.deepEqual(await restored.api(orderPath+'/confirmations'),confirmations);
 assert.deepEqual(await restored.api(schedulePath),await read());
 assert.deepEqual((await restored.api(`/api/barrow/orders/${second.id}`)).prebookRelease,{...second.prebookRelease,restored:true});
}

async function verifyDepositAllocation(t) {
 const {h,pier,product,buyer,edge,commitment,payment,releases,allocation}=await releasedDepositFixture(t,{surchargeBps:200});
 assert.equal(payment.amountCents,21000);assert.equal(payment.surchargeCents,420);await h.command('followup.refresh',{});let queue=await h.api('/api/barrow/followups?view=all');const pending=queue.tasks.find(row=>row.id==='deposit-allocation:'+payment.id);assert.ok(pending&&pending.ownerId&&pending.status==='open');await h.command('followup.update',{id:pending.id,revision:pending.revision,close:true,resolution:'Cannot pretend the deposit is allocated.'},{status:409});assert.deepEqual(releases.map(row=>row.totalCents),[52000,18000]);assert.ok(releases.every(row=>row.invoice&&row.pierOrderId&&row.status==='approved'));
 const inventory=(await pier.api('/api/pier/state')).orders;assert.equal(inventory.length,2);
 let statement=await h.api('/api/barrow/statements/cedar?to=2100-12-31',undefined,buyer);assert.equal(statement.sections[0].unappliedCents,21000);assert.equal(statement.sections[0].closingCents,49000);
 assert.equal((await h.api('/api/barrow/account-credit?accountId=cedar')).exposureCents,70000);
 assert.ok((await h.api('/api/barrow/reports/commissions')).rows.every(row=>row.grossCents===0&&row.netCents===0));
 let policy=await h.command('credit-policy.save',{accountId:'cedar',revision:null,currency:'USD',limitCents:100000,termsDays:30,reason:'Review the exact seasonal invoice exposure.'});
 policy=await h.command('credit-policy.hold',{accountId:'cedar',revision:policy.revision,kind:'overdue',expiresAt:'2027-12-31T00:00:00Z',ownerId:(await h.api('/api/barrow/state')).actor.id,reason:'Only freshly reviewed finance exposure may release this account.'});
 let quote=await h.command('quote.request',{accountId:'cedar',lines:[{sku:'OAT-1',quantity:2}]},buyer);quote=await h.command('quote.propose',{quoteId:quote.id,revision:quote.revision,lines:[{sku:'OAT-1',quantity:2}],validUntil:'2027-12-31'});
 const reviewed=await h.api('/api/barrow/account-credit?accountId=cedar');
 policy=await h.command('credit-policy.release',{accountId:'cedar',revision:reviewed.revision,exposureFingerprint:reviewed.fingerprint,ceilingCents:83000,reason:'Review both invoices before a buyer may accept another quote.'});assert.equal(policy.released,true);

 await h.command('card.allocate',{...allocation(0,15000),sourceRevision:'synthetic-barrow-701'},{status:409});
 await h.command('card.allocate',{...allocation(0,15000),orderRevision:'synthetic-barrow-702'},{status:409});
 await h.command('card.allocate',allocation(0,15000),{...buyer,status:403});
 const {token}=await h.api('/api/barrow/agent-token',{}),agent={as:'',headers:{authorization:`Bearer ${token}`}};await h.command('card.allocate',allocation(0,15000),{...agent,status:403});
 // The provider boundary must still confirm this receipt before any money is allocated.
 const intent=edge.intents.get(payment.providerPaymentId);intent.currency='cad';await h.command('card.allocate',allocation(0,15000),{status:409});intent.currency='usd';
 const results=await Promise.all([0,1].map(index=>h.request('/api/barrow/commands',{method:'POST',body:{type:'card.allocate',payload:allocation(index,15000)}})));
 assert.deepEqual(results.map(row=>row.status).sort(),[200,409]);const winning=results.findIndex(row=>row.status===200),other=1-winning;
 const saved=(await results[winning].json()).result;assert.equal(saved.amountCents,15000);assert.equal(saved.sourceOrderId,commitment.id);assert.equal(saved.providerPaymentId,payment.providerPaymentId);
 assert.deepEqual(await h.command('card.allocate',allocation(winning,15000)),saved);
 assert.equal((await h.api('/api/barrow/account-credit?accountId=cedar')).held,true);
 assert.equal((await h.command('quote.accept',{quoteId:quote.id,number:1},{...buyer,status:409})).error.code,'CREDIT_HOLD');
 assert.equal((await h.command('credit-policy.release',{accountId:'cedar',revision:policy.revision,exposureFingerprint:reviewed.fingerprint,ceilingCents:68000,reason:'An earlier review cannot authorize changed allocations.'},{status:409})).error.code,'CREDIT_REVIEW_CHANGED');
 assert.equal((await h.api('/api/barrow/state')).orders.length,3);

 await h.command('card.allocate',allocation(winning,14999),{status:409});
 const second=await h.command('card.allocate',allocation(other,6000));assert.equal(second.amountCents,6000);
 for(const release of releases){const credit=await h.api('/api/barrow/credits?orderId='+release.id,undefined,buyer);assert.equal(credit.allocations.length,1);assert.equal(credit.depositReceipts[0].availableCents,0)}
 await h.command('followup.refresh',{});queue=await h.api('/api/barrow/followups?view=all');const resolved=queue.tasks.find(row=>row.id==='deposit-allocation:'+payment.id);assert.equal(resolved.status,'closed');assert.ok(resolved.resolution.includes(saved.id)&&resolved.resolution.includes(second.id));assert.equal(edge.captures,1);assert.deepEqual((await pier.api('/api/pier/state')).orders,inventory);
 assert.equal((await h.api('/api/barrow/payments/'+payment.id,undefined,buyer)).orderId,commitment.id);
 statement=await h.api('/api/barrow/statements/cedar?to=2100-12-31',undefined,buyer);const section=statement.sections[0];
 assert.deepEqual([section.invoicedCents,section.receivedCents,section.closingCents,section.unappliedCents],[70000,21420,49000,0]);assert.equal(section.entries.filter(row=>row.kind==='card-payment').length,1);assert.equal(section.entries.filter(row=>row.kind==='card-allocation').length,2);assert.equal(section.entries.filter(row=>row.kind==='card-allocation').reduce((sum,row)=>sum+row.appliedCents,0),21000);
 const csv=csvRows(await(await h.request('/api/barrow/statements/cedar.csv?to=2100-12-31',buyer)).text()).rows;assert.equal(csv.filter(row=>row.kind==='card-allocation').reduce((sum,row)=>sum+Number(row.applied_cents),0),21000);assert.equal(Number(csv.find(row=>row.kind==='closing').balance_cents),49000);assert.equal(Number(csv.find(row=>row.kind==='unapplied principal').unapplied_cents),0);
 for(const suffix of ['.csv','.pdf']){const body=Buffer.from(await(await h.request('/api/barrow/statements/cedar'+suffix+'?to=2100-12-31',buyer)).arrayBuffer()).toString();for(const value of [saved.id,second.id,payment.providerPaymentId])assert.ok(body.includes(value),suffix+' missing '+value)}
 const sales=await h.api('/api/barrow/reports/sales?from=2000-01-01&to=2100-12-31'),finance=await h.api('/api/barrow/reports/finance?asOf=2100-12-31');assert.deepEqual([sales.totals[0].bookedCents,sales.totals[0].paidCents,sales.totals[0].outstandingCents],[70000,21000,49000]);assert.deepEqual([finance.totals[0].invoicedCents,finance.totals[0].paidCents,finance.totals[0].totalCents],[70000,21000,49000]);assert.ok(finance.rows.every(row=>row.paymentSources.includes(payment.providerPaymentId)));
 const exposure=await h.api('/api/barrow/account-credit?accountId=cedar');assert.deepEqual([exposure.exposureCents,exposure.unpaidInvoicesCents,exposure.depositsCents],[49000,49000,0]);
 let commissions=await h.api('/api/barrow/reports/commissions');assert.equal(commissions.rows.reduce((sum,row)=>sum+row.grossCents,0),2100);assert.equal(commissions.rows.reduce((sum,row)=>sum+row.netCents,0),2100);assert.ok(commissions.rows.every(row=>row.paymentSources.includes(payment.providerPaymentId)));
 const account=await h.api('/api/barrow/accounts/by-id/cedar');await h.command('account.save',{id:account.id,revision:account.revision,value:{...account.value,assignedRep:'Replacement rep'}});
 const commissionPolicy=await h.api('/api/barrow/commissions');await h.command('commission.settings',{revision:commissionPolicy.revision,rules:[],reason:'Later policy cannot rewrite earned deposit allocations.'});assert.deepEqual((await h.api('/api/barrow/reports/commissions')).rows,commissions.rows);
 const correction=await h.command('credit.issue',{orderId:releases[0].id,kind:'price-correction',sourceReference:'synthetic-barrow-705',lines:[{line:1,quantity:8,amountCents:10400}],reason:'Correct unpaid original merchandise without reversing still-backed earned payment commission.'});
 const afterCorrection=await h.api('/api/barrow/reports/commissions');assert.equal(afterCorrection.rows.reduce((sum,row)=>sum+row.grossCents,0),2100);assert.equal(afterCorrection.rows.reduce((sum,row)=>sum+row.reversedCents,0),0);assert.equal(afterCorrection.rows.reduce((sum,row)=>sum+row.netCents,0),2100);
 const exported=await h.api('/api/barrow/export.json',undefined,buyer);assert.equal(exported.cardallocations.length,2);assert.equal(exported.manifest.counts.cardallocations,2);const amounts=exported.manifest.totals.find(row=>row.currency==='USD');assert.deepEqual([amounts.orders,amounts.orderCents,amounts.commitments,amounts.commitmentCents,amounts.releases,amounts.releaseCents,amounts.invoiceCents,amounts.allocatedCardCents],[3,70000,1,70000,2,70000,70000,21000]);assert.equal(exported.orders.find(row=>row.id===releases[0].id).prebookRelease.orderId,commitment.id);assert.ok(exported.cardallocations.every(row=>row.sourceOrderId===commitment.id&&row.providerPaymentId===payment.providerPaymentId));
 for(const path of ['/api/barrow/export/cardallocations.csv','/api/barrow/reports/sales.csv?from=2000-01-01&to=2100-12-31','/api/barrow/reports/finance.csv?asOf=2100-12-31','/api/barrow/reports/commissions.csv']){const response=await h.request(path);assert.equal(response.status,200);assert.ok((await response.text()).includes(payment.providerPaymentId))}
 const audit=await h.api('/api/barrow/audit?accountId=cedar&limit=200'),decisions=audit.events.filter(row=>row.action==='deposit.allocated');assert.equal(decisions.length,2);assert.ok(decisions.every(row=>row.actorId&&row.source===payment.id&&row.reason&&row.revision));
 const restored=await installation({networkEdge:edge.networkEdge});t.after(()=>restored.close());await restore(restored,await archive(h));await restored.command('card.allocate',allocation(0,15000),{status:409});assert.equal((await restored.api('/api/barrow/export.json')).cardallocations.length,2);assert.equal(edge.captures,1);
 // Returning six corrected cases leaves USD 104.00 of merchandise backing payment earning.
 const upstream=(await pier.api('/api/pier/state')).orders.find(row=>row.id===releases[0].pierOrderId);
 const shipment=await pier.command('dispatch.create',{orderId:upstream.id,shipmentReference:'synthetic-barrow-706',lines:[{orderLineId:upstream.lines[0].id,quantity:'8'}]});
 const received=await pier.command('return.create',{shipmentId:shipment.id,shipmentLineId:shipment.lines[0].id,locationId:product.location.id,quantity:'6',reason:'Receive six of the eight corrected cases.'});
 const returnInput={orderId:releases[0].id,returnId:received.id,lines:[{line:1,quantity:6}],reason:'Credit returned merchandise at its corrected price.'};
 const credit=await h.command('credit.issue',returnInput);assert.equal(credit.amountCents,31200);
 const returnedRows=(await h.api('/api/barrow/reports/commissions')).rows.filter(row=>row.orderId===releases[0].id);
 const expected=winning===0?[[900,276,624],[600,184,416]]:[[360,0,360],[240,0,240]];
 assert.deepEqual(returnedRows.map(row=>[row.grossCents,row.reversedCents,row.netCents]),expected);
 assert.ok(returnedRows.every(row=>row.creditIds.includes(correction.id)&&row.creditIds.includes(credit.id)&&row.returnIds.includes(received.id)&&row.paymentSources.includes(payment.providerPaymentId)));
 const [headers,...values]=(await(await h.request('/api/barrow/reports/commissions.csv')).text()).trim().split('\r\n').map(line=>[...line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g)].map(match=>match[1].replaceAll('""','"')));
 const commissionCsv=values.map(row=>Object.fromEntries(headers.map((name,index)=>[name,row[index]]))).filter(row=>row.orderId===releases[0].id);
 assert.deepEqual(commissionCsv.map(row=>[Number(row.grossCents),Number(row.reversedCents),Number(row.netCents)]),expected);
 await h.command('credit.issue',returnInput);
 assert.deepEqual((await h.api('/api/barrow/reports/commissions')).rows.filter(row=>row.orderId===releases[0].id),returnedRows);
 const afterReturn=await h.api('/api/barrow/credits?orderId='+releases[0].id);
 assert.equal(afterReturn.credits.filter(row=>row.orderId===releases[0].id).reduce((sum,row)=>sum+row.amountCents,0),41600);
 assert.equal(afterReturn.outstandingCents,winning===0?0:4400);assert.equal(edge.captures,1);
}

test('deposit review refuses foreign releases and stale finance authority without changing allocations or provider funds',async t=>{
 const {h,pier,buyer,payment,commitment,releases,allocation,edge}=await releasedDepositFixture(t,{surchargeBps:200});
 const policy={role:'finance',accounts:['cedar'],warehouses:[],reports:['finance'],discountLimitCents:0,stockExceptionLimitCents:0,creditLimitCents:5000,refundLimitCents:0};
 const {who:finance,id}=await activateStaff(h,['synthetic-barrow-703','example.test'].join('@'),policy);
 await h.command('card.allocate',allocation(0,5001),{...finance,status:403});const allowed=await h.command('card.allocate',allocation(0,5000),finance);assert.equal(allowed.actorId,id);const financial=await h.api('/api/barrow/export.json',undefined,finance);assert.equal(financial.cardpayments.length,1);assert.equal(financial.cardpayments[0].id,payment.id);assert.equal(financial.cardallocations.length,1);assert.equal(financial.orders.some(row=>row.id===commitment.id),false);assert.equal((await h.request('/api/barrow/payments/'+payment.id,finance)).status,200);assert.equal((await h.request('/api/barrow/orders/'+commitment.id,finance)).status,404);
 const grant=(await h.api('/api/barrow/staff/members')).members.find(row=>row.userId===id);await h.command('staff.update',{userId:id,revision:grant.revision,policy:{...policy,creditLimitCents:0},reason:'Owner revokes the deposit allocation allowance.'});await h.command('card.allocate',allocation(1,1000),{...finance,status:403});
 const party=await pier.command('party.save',{kind:'customer',name:'Other trade company'}),account=await h.command('account.save',{id:'other-deposit',value:{...accountValue(party.id,['synthetic-barrow-704','example.test'].join('@')),name:'Other trade company',minimumCents:0}});
 const other={as:await h.signIn(account.value.email)};assert.equal((await h.request('/api/barrow/payments/'+payment.id,other)).status,404);assert.equal((await h.request('/api/barrow/credits?orderId='+releases[0].id,other)).status,404);assert.equal((await h.api('/api/barrow/export.json',undefined,other)).cardallocations.length,0);
 const foreign=await h.command('order.prepare',{accountId:account.id,reference:'Other company invoice',lines:[{sku:'OAT-1',quantity:2}]},other);await h.command('order.submit',{orderId:foreign.id},other);await h.command('order.approve',{orderId:foreign.id});await h.command('card.allocate',{...allocation(1,1000),orderId:foreign.id},{status:409});
 // Another commitment in the same company is also outside this receipt's immutable source.
 const immediate=await h.command('order.prepare',{accountId:'cedar',reference:'Unrelated immediate invoice',lines:[{sku:'OAT-1',quantity:2}]},buyer);await h.command('order.submit',{orderId:immediate.id},buyer);await h.command('order.approve',{orderId:immediate.id});await h.command('card.allocate',{...allocation(1,1000),orderId:immediate.id},{status:409});
 const after=await h.api('/api/barrow/export.json');assert.equal(after.cardallocations.length,1);assert.equal(after.cardallocations[0].id,allowed.id);assert.equal(after.cardpayments.find(row=>row.id===payment.id).orderId,commitment.id);assert.equal(edge.captures,1);assert.equal(edge.refunds.size,0);
 await h.command('order.cancel',{orderId:releases[0].id,reason:'Supplier confirmed cancellation of this entirely unshipped release.'});
 const credit=await h.command('credit.issue',{orderId:releases[0].id,kind:'cancellation',lines:[{line:1,quantity:8}],reason:'Credit the original cancelled release and preserve its deposit receipt.'});
 const refund=await h.command('refund.request',{creditId:credit.id,revision:credit.revision,paymentId:payment.id,amountCents:5000,consent:true,reason:'Explicitly return this cancelled release’s paid deposit to its original card.'});assert.equal(refund.status,'pending');
 assert.equal((await h.api('/api/barrow/credits?orderId='+releases[1].id)).depositReceipts[0].availableCents,16000);
 await h.command('card.allocate',allocation(1,16001),{status:409});
 edge.refunds.get(refund.providerRefundId).status='failed';await edge.refundEvent(h,refund,{type:'refund.failed'});
 assert.equal((await h.api('/api/barrow/credits?orderId='+releases[1].id)).depositReceipts[0].availableCents,16000);
 await h.command('card.allocate',allocation(1,16000));
 const commissions=(await h.api('/api/barrow/reports/commissions')).rows;
 assert.equal(commissions.filter(row=>row.orderId===releases[0].id).reduce((sum,row)=>sum+row.grossCents,0),500);
 assert.equal(commissions.filter(row=>row.orderId===releases[0].id).reduce((sum,row)=>sum+row.reversedCents,0),500);
 assert.equal(commissions.filter(row=>row.orderId===releases[1].id).reduce((sum,row)=>sum+row.netCents,0),1600);
 assert.equal((await h.api('/api/barrow/statements/cedar?to=2100-12-31')).sections[0].refundedCents,0);
 assert.equal(edge.captures,1);assert.equal(edge.refunds.size,1);
});

test('Seasonal payment schedules reconcile verified deposits and allocations', async t => {
 await runScenarios(t, [
  ['fixed prebook deposits reconcile two dated balances and only verified allocations reduce open principal', verifyFixedPaymentSchedule],
  ['finance allocates one verified seasonal deposit across two acknowledged release invoices with exact cash, exposure, commission, exports and inert restore', verifyDepositAllocation],
 ]);
});
