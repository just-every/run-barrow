import { runScenarios } from './scenarios.mjs'
import {proveOrderNotices} from './order-notices-proof.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {expireServiceOrder,returnClaimsFixture} from './return-claims-fixture.mjs';
import {activateStaff,archive,installation,restore} from './harness.mjs';
const stockFacts=state=>Object.fromEntries(['orders','movements','returns','shipments','commands','positions','stockPositions','warehouseStocks','companyStocks'].map(key=>[key,state[key]]));

async function verifyInspectedCredit(t) {
 const f=await returnClaimsFixture(t),{h,pier,buyer,other,order}=f;
 const policy={role:'finance',accounts:['cedar'],warehouses:[],reports:['finance'],discountLimitCents:0,stockExceptionLimitCents:0,creditLimitCents:13000};
 const {who:finance,id:financeId}=await activateStaff(h,['synthetic-barrow-968','example.test'].join('@'),policy);
 const {who:limited}=await activateStaff(h,['synthetic-barrow-969','example.test'].join('@'),{...policy,creditLimitCents:12999});
 const {who:foreignFinance}=await activateStaff(h,['synthetic-barrow-970','example.test'].join('@'),{...policy,accounts:['wren']});
 let claim=await f.request();
 claim=await h.command('return.decide',{id:claim.id,revision:claim.revision,orderRevision:order.revision,quantity:2,instructions:'Bring two damaged units to the return desk.',reason:'Third unit remains disputed.'});
 const received=await f.receive(2);
 const inspect={id:claim.id,returnId:received.id,acceptedQuantity:2,reason:'Both received units match the documented damage.'};
 const issue={orderId:order.id,claimId:claim.id,returnId:received.id,amountCents:13000,reason:'Credit both inspected units at the original invoice price.'};
 await h.command('return.inspect',{...inspect,revision:claim.revision},{status:409});
 await h.command('return.reconcile',{id:claim.id,revision:claim.revision,receipts:[{returnId:received.id,quantity:1},{returnId:' '+received.id,quantity:1}]},{status:400});
 claim=await h.command('return.reconcile',{id:claim.id,revision:claim.revision,receipts:[{returnId:received.id,quantity:2}]});
 const matchedRevision=claim.revision;
 await h.command('credit.issue',{...issue,claimRevision:matchedRevision},{...finance,status:409});
 await h.command('credit.issue',{orderId:order.id,returnId:received.id,lines:[{line:1,quantity:2}],reason:'Missing claim inspection.'},{...finance,status:409});
 await h.command('return.inspect',{...inspect,revision:matchedRevision},{...buyer,status:403});
 await h.command('return.inspect',{...inspect,revision:matchedRevision},{...finance,status:403});
 await h.command('return.inspect',{...inspect,revision:matchedRevision,acceptedQuantity:3},{status:400});
 claim=await h.command('return.inspect',{...inspect,revision:matchedRevision});
 assert.equal(claim.receipts[0].inspection.acceptedQuantity,2);
 const payload={...issue,claimRevision:claim.revision};
 assert.equal((await f.claims(finance)).claims[0].receipts[0].canIssue,true);
 assert.equal((await f.claims(limited)).claims[0].receipts[0].canIssue,false);
 await h.api(`/api/barrow/orders/${order.id}/return-claims`,undefined,{...foreignFinance,status:404});
 await h.command('credit.issue',payload,{...foreignFinance,status:404});
 await h.command('credit.issue',payload,{...buyer,status:403});
 await h.command('credit.issue',payload,{...limited,status:403});
 await h.command('credit.issue',{...payload,claimRevision:matchedRevision},{...finance,status:409});
 await h.command('credit.issue',{...payload,amountCents:12999},{...finance,status:409});
 await h.command('credit.issue',{...payload,lines:[{line:1,quantity:3}]},{...finance,status:400});
 await h.configure({PIER_SESSION:undefined});
 await h.command('credit.issue',payload,{...finance,status:409});
 await h.configure({PIER_SESSION:pier.cookie});
 const financialPath='/api/barrow/credits?orderId='+order.id;
 assert.equal((await h.api(financialPath)).credits.length,0);
 const physical=stockFacts(await pier.api('/api/pier/state'));
 const concurrent=await Promise.all([1,2].map(()=>h.request('/api/barrow/commands',{method:'POST',as:finance.as,body:{type:'credit.issue',payload}})));
 assert.ok(concurrent.some(response=>response.ok));
 assert.ok(concurrent.every(response=>[200,409].includes(response.status)));
 const credit=await h.command('credit.issue',payload,finance);
 assert.deepEqual(await h.command('credit.issue',payload,finance),credit);
 await h.command('credit.issue',{...payload,reason:'Change the issued note.'},{...finance,status:409});
 await h.command('credit.issue',{...payload,lines:[{line:1,quantity:3}]},{...finance,status:400});
 assert.equal(credit.returnClaimId,claim.id);assert.equal(credit.returnId,received.id);
 assert.equal(credit.returnInspectionRevision,claim.receipts[0].inspection.revision);
 assert.equal(credit.actorId,financeId);assert.equal(credit.currency,'USD');assert.equal(credit.amountCents,13000);
 assert.deepEqual(credit.lines.map(row=>[row.line,row.quantity,row.basis.lineCents]),[[1,2,39000]]);
 const financial=await h.api(financialPath);
 assert.deepEqual(financial.credits.map(row=>row.id),[credit.id]);
 assert.deepEqual(financial.applications.map(row=>[row.creditId,row.amountCents]),[[credit.id,13000]]);
 assert.equal(financial.outstandingCents,order.totalCents-13000);
 const statement=(await h.api('/api/barrow/statements/cedar',undefined,buyer)).sections.find(row=>row.currency==='USD');
 assert.equal(statement.creditedCents,13000);assert.equal(statement.closingCents,order.totalCents-13000);
 assert.deepEqual(statement.entries.filter(row=>row.kind==='credit-note').map(row=>[row.id,row.amountCents]),[[credit.id,-13000]]);
 assert.ok((await (await h.request('/api/barrow/statements/cedar.csv',buyer)).text()).includes(credit.id));
 const visible=(await f.claims(buyer)).claims[0];
 assert.equal(visible.receipts[0].credit.id,credit.id);assert.equal(visible.receipts[0].credit.quantity,2);
 assert.equal(visible.receipts[0].inspection.by,'supplier');assert.equal(visible.receipts[0].canIssue,false);
 assert.equal(visible.disputedQuantity,1);assert.equal(visible.disputeOpen,true);assert.deepEqual(visible.tasks,[]);
 const {tasks}=(await f.claims()).claims[0];
 assert.equal(tasks.find(row=>row.id===`return:${claim.id}`).status,'closed');
 assert.equal(tasks.find(row=>row.id===`return-dispute:${claim.id}`).status,'open');
 await h.api(`/api/barrow/orders/${order.id}/return-claims`,undefined,{...other,status:404});
 assert.deepEqual(stockFacts(await pier.api('/api/pier/state')),physical);
 const audit=await h.api('/api/barrow/audit?search='+claim.id);
 assert.equal(audit.events.find(row=>row.action==='return.inspect').source,received.id);
 assert.equal(audit.events.filter(row=>row.action==='return.credited'&&row.source===credit.id).length,1);
 const exported=await h.api('/api/barrow/export.json',undefined,buyer);
 assert.equal(exported.creditnotes.find(row=>row.id===credit.id).returnClaimId,claim.id);
 assert.equal(JSON.parse(exported.returnclaims[0].receipts)[0].inspection.revision,credit.returnInspectionRevision);
 const csv=await (await h.request('/api/barrow/export/creditnotes.csv',buyer)).text();
 assert.ok(csv.includes(claim.id)&&csv.includes(credit.returnInspectionRevision));
 const returnCsv=await (await h.request('/api/barrow/export/returnclaims.csv',buyer)).text();
 assert.ok(returnCsv.includes(credit.returnInspectionRevision));

 const sourceExport=await h.api('/api/barrow/export.json');
 const restored=await installation();t.after(()=>restored.close());
 await restore(restored,await archive(h));
 const restoredExport=await restored.api('/api/barrow/export.json');
 const sourceClaim=sourceExport.returnclaims.find(row=>row.id===claim.id);
 assert.deepEqual(restoredExport.returnclaims.find(row=>row.id===claim.id),{...sourceClaim,restored:true});
 for(const kind of ['creditnotes','creditlines','creditapplications']) {
  assert.deepEqual(restoredExport[kind],sourceExport[kind]);
 }
 const restoredClaim=(await restored.api(`/api/barrow/orders/${order.id}/return-claims`)).claims[0];
 assert.equal(restoredClaim.receipts[0].credit.id,credit.id);
 assert.equal(restoredClaim.receipts[0].canIssue,false);
 assert.equal(restoredClaim.disputeOpen,true);
}

async function verifyReceiptCreditCap(t) {
 const f=await returnClaimsFixture(t),{h,buyer,order}=f;
 const authorize=async quantity=>{
  const claim=await f.request(quantity);
  return h.command('return.decide',{id:claim.id,revision:claim.revision,orderRevision:order.revision,quantity,instructions:'Bring the authorized units.',reason:'Authorize a physical inspection.'});
 };
 const received=await f.receive(5);
 const inspect=async (claim,quantity,acceptedQuantity)=>{
  claim=await h.command('return.reconcile',{id:claim.id,revision:claim.revision,receipts:[{returnId:received.id,quantity}]});
  return h.command('return.inspect',{id:claim.id,revision:claim.revision,returnId:received.id,acceptedQuantity,reason:'Inspection recorded the condition of the received units.'});
 };
 const issue=claim=>h.command('credit.issue',{orderId:order.id,claimId:claim.id,claimRevision:claim.revision,returnId:received.id,amountCents:13000,reason:'Credit the accepted portion.'});
 const first=await inspect(await authorize(3),3,2);
 const firstCredit=await issue(first);
 const second=await inspect(await authorize(2),2,2);
 const secondCredit=await issue(second);
 assert.notEqual(firstCredit.id,secondCredit.id);
 assert.deepEqual([firstCredit,secondCredit].map(note=>[note.returnId,note.lines[0].quantity]),[[received.id,2],[received.id,2]]);
 assert.deepEqual(await issue(first),firstCredit);
 assert.deepEqual(await issue(second),secondCredit);
 const buyerView=async()=> (await f.claims(buyer)).claims.find(row=>row.id===first.id);
 const open=await buyerView();
 assert.equal(open.disputedQuantity,0);
 assert.equal(open.inspectionRejectedQuantity,1);
 assert.equal(open.inspectionReviewOpen,true);
 assert.equal(open.receipts[0].credit.quantity,2);
 const task=(await f.claims()).claims.find(row=>row.id===first.id).tasks.find(row=>row.id===`return:${first.id}`);
 await h.command('followup.update',{id:task.id,revision:task.revision,close:true,resolution:'The supplier and buyer resolved the condition of the remaining unit.'});
 assert.equal((await buyerView()).inspectionReviewOpen,false);
 assert.equal((await buyerView()).inspectionRejectedQuantity,1);
}

async function verifyReplacementReturn(t) {
 let pier, orderId;
 const attempts=[];
 const edge={async networkEdge(request) {
  const url=new URL(request.url);
  if(!orderId||url.origin!==pier.origin||url.pathname!=='/api/pier/commands')return;
  const body=await request.clone().text(),command=JSON.parse(body);
  if(command.commandId!==`barrow-${orderId}`)return;
  attempts.push(command);
  const result=await pier.raw(url.pathname,{method:'POST',headers:Object.fromEntries(request.headers),body});
  assert.equal(result.status,200);
  // Execute against real Pier, then lose only the first acknowledgment.
  if(attempts.length===1)return new Response(null,{status:503});
  return result;
 }};
 const seller={legalName:'Test Pantry Trading Inc.',address:'20 Bay Street, Toronto, ON M5J 2N8'};
 let brand,shipTo;
 const f=await returnClaimsFixture(t,{edge,async beforeOrder({h,buyer}) {
  const buyerId=(await h.api('/api/barrow/state',undefined,buyer)).actor.id;
  brand=await h.command('brand.save',{id:'replacement-test-brand',value:{name:'Test Pantry',seller,currency:'CAD'}});
  const profile=await h.command('profile.save',{accountId:'cedar',id:'replacement-test-profile',value:{brandId:brand.id,name:'Test Pantry buying',minimumCents:0,termsDays:14,prices:[{sku:'OAT-1',unitCents:6500,minQty:1}]}});
  await h.command('profile.grant',{profileId:profile.id,userId:buyerId,approved:true,reason:'Provide the buyer with the Canadian buying profile.'});
  shipTo=await h.command('location.save',{accountId:'cedar',kind:'ship-to',value:{name:'Cedar receiving',line1:'25 Broadway',city:'New York',state:'NY',zip:'10004'}});
  return {profileId:profile.id,shipToId:shipTo.id,lines:[{sku:'OAT-1',quantity:6,buyerSku:'OAT-BUYER'}]};
 }});
 const {h,buyer,other,order}=f;
 pier=f.pier;
 const originalPath='/api/barrow/orders/'+order.id;
 const invoicePath='/api/barrow/invoices/'+order.id+'.csv';
 const balancePath='/api/barrow/credits?orderId='+order.id;
 const initial=await pier.api('/api/pier/state');
 const original=await h.api(originalPath);
 const invoice=await (await h.request(invoicePath)).text();
 const balance=await h.api(balancePath);
 const exposurePath='/api/barrow/account-credit?accountId=cedar';
 const exposure=await h.api(exposurePath);
 let claim=await f.request(3);
 await h.command('return.offer-replacement',{id:claim.id,revision:claim.revision,reason:'Replace damaged cartons.'},{status:409});
 claim=await h.command('return.decide',{id:claim.id,revision:claim.revision,orderRevision:order.revision,quantity:2,instructions:'Bring two units to the supplier returns desk.',reason:'Authorize two damaged units.'});
 const offerInput={id:claim.id,revision:claim.revision,reason:'Replace the two damaged cartons at our expense.'};
 await h.command('return.offer-replacement',offerInput,{...buyer,status:403});
 claim=await h.command('return.offer-replacement',offerInput);
 assert.equal(claim.replacement.quantity,2);
 assert.equal(claim.replacement.totalCents,0);
 assert.equal(claim.tasks.find(row=>row.id.startsWith('return-replacement:')).status,'open');
 const acceptance={id:claim.id,revision:claim.revision,offerRevision:claim.replacement.revision,acknowledged:true};
 await h.command('return.accept-replacement',acceptance,{status:403});
 await h.command('return.accept-replacement',acceptance,{...other,status:404});
 await h.command('return.accept-replacement',{...acceptance,offerRevision:'stale'},{...buyer,status:409});
 await h.command('return.accept-replacement',{...acceptance,acknowledged:false},{...buyer,status:409});
 const accepted=await Promise.all([1,2].map(()=>h.command('return.accept-replacement',acceptance,buyer)));
 claim=accepted[0];
 orderId=claim.replacement.resolution.orderId;
 assert.equal(accepted[1].replacement.resolution.orderId,orderId);
 assert.equal((await h.command('return.accept-replacement',acceptance,buyer)).replacement.resolution.orderId,orderId);
 assert.deepEqual(stockFacts(await pier.api('/api/pier/state')),stockFacts(initial));
 const replacementPath='/api/barrow/orders/'+orderId;
 await h.api(replacementPath,undefined,{...other,status:404});
 const replacement=await h.api(replacementPath,undefined,buyer);
 assert.equal(replacement.status,'submitted');
 assert.deepEqual(replacement.fromReturn,{claimId:claim.id,orderId:order.id,line:1,offerRevision:acceptance.offerRevision});
 assert.deepEqual(replacement.lines.map(line=>[line.sku,line.itemId,line.quantity,line.baseQuantity,line.unitCents]),[['OAT-1',order.lines[0].itemId,2,'2',0]]);
 assert.equal(replacement.totalCents,0);
 assert.equal(replacement.currency,'CAD');
 assert.equal(replacement.termsDays,order.termsDays);
 assert.deepEqual(replacement.buyingProfile,order.buyingProfile);
 assert.deepEqual(replacement.shipTo,order.shipTo);
 assert.equal(replacement.lines[0].buyerSku,order.lines[0].buyerSku);
 await h.command('order.revise',{orderId},{...buyer,status:409});
 await h.command('substitution.propose',{orderId},{status:409});
 await h.command('order.approve',{orderId},{...buyer,status:403});
 const account=await h.api('/api/barrow/accounts/by-id/cedar');
 await h.command('account.save',{id:account.id,revision:account.revision,value:{...account.value,minimumCents:50000,prices:[{sku:'OAT-1',unitCents:9900,minQty:4}]}});
 await h.command('brand.save',{id:brand.id,revision:brand.revision,value:{...brand.value,seller:{...seller,address:'32 Bay Street, Toronto, ON M5J 2N8'}}});
 await h.command('location.save',{accountId:'cedar',id:shipTo.id,revision:shipTo.revision,value:{...shipTo.value,line1:'32 Broadway'}});
 await h.command('order.approve',{orderId},{status:503});
 assert.equal((await h.api(replacementPath)).status,'reserving');
 const afterLoss=await pier.api('/api/pier/state');
 const [reserved]=afterLoss.orders.filter(row=>!initial.orders.some(before=>before.id===row.id));
 assert.equal(afterLoss.orders.length,initial.orders.length+1);
 assert.equal(reserved.lines[0].reserved,'2');
 const approved=await h.command('order.approve',{orderId});
 assert.equal(approved.pierOrderId,reserved.id);
 assert.equal(approved.status,'approved');
 assert.equal(approved.invoice,undefined);
 assert.equal((await h.command('order.approve',{orderId})).revision,approved.revision);
 assert.equal(attempts.length,2);
 assert.deepEqual(attempts[0],attempts[1]);
 assert.deepEqual(stockFacts(await pier.api('/api/pier/state')),stockFacts(afterLoss));
 assert.deepEqual(await h.api(originalPath),original);
 assert.equal(await (await h.request(invoicePath)).text(),invoice);
 assert.deepEqual(await h.api(balancePath),balance);
 assert.deepEqual(await h.api(exposurePath),exposure);
 const {confirmations}=await h.api(replacementPath+'/confirmations',undefined,buyer);
 assert.deepEqual(confirmations.map(row=>[row.stage,row.snapshot.seller,row.snapshot.shipTo,row.snapshot.totalCents]),[['submitted',seller,order.shipTo,0],['accepted',seller,order.shipTo,0]]);
 const exported=await h.api('/api/barrow/export.json');
 const exportedClaim=exported.returnclaims.find(row=>row.id===claim.id);
 assert.equal(exported.invoices.some(row=>row.orderId===orderId),false);
 assert.deepEqual(JSON.parse(exported.orders.find(row=>row.id===orderId).fromReturn),replacement.fromReturn);
 assert.equal(JSON.parse(exportedClaim.replacement).resolution.orderId,orderId);
 assert.match(await (await h.request('/api/barrow/export/returnclaims.csv')).text(),new RegExp(orderId));
 const foreignExport=await h.api('/api/barrow/export.json',undefined,other);
 assert.ok(!JSON.stringify(foreignExport).includes(claim.id));
 assert.ok(!foreignExport.orders.some(row=>row.id===orderId));
 const restored=await installation({bindings:{PIER_ORIGIN:pier.origin,PIER_SESSION:pier.cookie}});
 t.after(()=>restored.close());
 await restore(restored,await archive(h));
 const restoredExport=await restored.api('/api/barrow/export.json');
 assert.deepEqual(restoredExport.returnclaims.find(row=>row.id===claim.id),{...exportedClaim,restored:true});
 assert.deepEqual(restoredExport.orders.find(row=>row.id===orderId),exported.orders.find(row=>row.id===orderId));
 await restored.command('order.cancel',{orderId,reason:'Restored history cannot release live stock.'},{status:409});
 assert.deepEqual(stockFacts(await pier.api('/api/pier/state')),stockFacts(afterLoss));

 const receipt=await f.receive(2);
 const credit={orderId:order.id,returnId:receipt.id,lines:[{line:1,quantity:2}],reason:'Attempt to credit the replaced units.'};
 await h.command('credit.issue',credit,{status:409});
 claim=await h.command('return.reconcile',{id:claim.id,revision:claim.revision,receipts:[{returnId:receipt.id,quantity:2}]});
 await h.command('credit.issue',credit,{status:409});
 assert.deepEqual(await h.api(balancePath),balance);
 const recorded=(await f.claims(buyer)).claims[0];
 assert.equal(recorded.replacement.resolution.orderId,orderId);
 assert.equal(recorded.replacement.reason,offerInput.reason);
 assert.equal(recorded.disputedQuantity,1);
 const tasks=(await f.claims()).claims[0].tasks;
 assert.ok(tasks.some(row=>row.id.startsWith('return-dispute:')&&row.status==='open'));
 assert.ok(tasks.some(row=>row.id.startsWith('return-replacement:')&&row.status==='closed'));
 assert.ok((await h.api(replacementPath+'/timeline',undefined,buyer)).entries.some(row=>row.state==='Allocated: every unit reserved'));
 await pier.command('dispatch.create',{orderId:reserved.id,shipmentReference:'synthetic-barrow-944',lines:[{orderLineId:reserved.lines[0].id,quantity:'2'}]});
 const timeline=await h.api(replacementPath+'/timeline',undefined,buyer);
 assert.ok(timeline.entries.some(row=>row.state==='Shipped'&&row.detail.includes('2 OAT-1')));
 assert.ok(timeline.unrecorded.some(row=>row.state==='Delivered'));
 let second=await f.request(1);
 second=await h.command('return.decide',{id:second.id,revision:second.revision,orderRevision:order.revision,quantity:1,instructions:'Use a separate receipt.',reason:'Authorize the separately received unit.'});
 second=await h.command('return.offer-replacement',{id:second.id,revision:second.revision,reason:'Offer a replacement for the separate return.'});
 const secondReceipt=await f.receive(1);
 const distinct=await h.command('credit.issue',{...credit,returnId:secondReceipt.id,lines:[{line:1,quantity:1}],reason:'Credit the distinct physical return.'});
 assert.equal(distinct.amountCents,6500);
 await h.command('return.accept-replacement',{id:second.id,revision:second.revision,offerRevision:second.replacement.revision,acknowledged:true},{...buyer,status:409});
}

async function verifyPartialReturn(t) {
 const f=await returnClaimsFixture(t),{h,pier,buyer,other,order}=f;
 let claim=await f.request();
 assert.equal(claim.quantity,3);assert.equal(claim.creditProposal,null);assert.ok(claim.createdBy);assert.equal(claim.history[0].action,'return.request');
 const old=claim;
 claim=await h.command('return.revise',{id:claim.id,revision:claim.revision,quantity:3,reason:'Damaged cartons confirmed',condition:'Two crushed and one disputed.'},buyer);
 await h.command('return.decide',{id:claim.id,revision:old.revision,orderRevision:order.revision,quantity:2,instructions:'Use the supplier returns desk.',reason:'Approve two for review.'},{status:409});
 await h.command('return.decide',{id:claim.id,revision:claim.revision,orderRevision:order.revision,quantity:2,instructions:'Use the supplier returns desk.',reason:'Buyer cannot authorize.'},{...buyer,status:403});
 const apiPath=`/api/barrow/orders/${order.id}/return-claims`;
 await h.api(apiPath,undefined,{...other,status:404});
 await h.command('return.revise',{id:claim.id,revision:claim.revision,quantity:3,reason:'Foreign change',condition:'Foreign'},{...other,status:404});
 const {token}=await h.api('/api/barrow/agent-token',{});
 await h.api(apiPath,undefined,{headers:{authorization:'Bearer '+token},status:403});
 const original=await h.api('/api/barrow/orders/'+order.id),inventory=stockFacts(await pier.api('/api/pier/state')),financial=await h.api('/api/barrow/credits?orderId='+order.id),commissions=(await h.api('/api/barrow/reports/commissions')).rows;
 claim=await h.command('return.decide',{id:claim.id,revision:claim.revision,orderRevision:order.revision,quantity:2,instructions:'Bring two units to the supplier returns desk.',reason:'Two units authorized; one remains disputed.'});
 assert.equal(claim.decision.quantity,2);assert.equal(claim.disputedQuantity,1);assert.equal(claim.tasks.length,2);assert.equal(claim.creditProposal,null);
 assert.deepEqual(stockFacts(await pier.api('/api/pier/state')),inventory);assert.deepEqual(await h.api('/api/barrow/orders/'+order.id),original);assert.deepEqual(await h.api('/api/barrow/credits?orderId='+order.id),financial);assert.deepEqual((await h.api('/api/barrow/reports/commissions')).rows,commissions);
 const {who:operations}=await activateStaff(h,['synthetic-barrow-942','example.test'].join('@'),{role:'operations',accounts:['cedar'],warehouses:'all',reports:['fulfillment'],discountLimitCents:0,stockExceptionLimitCents:0});
 await h.api(apiPath,undefined,{...operations,status:403});await h.command('return.decide',{id:claim.id,revision:claim.revision,orderRevision:order.revision,quantity:2,instructions:'No functional authority.',reason:'Not enabled.'},{...operations,status:403});
 assert.ok(!(await h.api('/api/barrow/followups?view=all',undefined,operations)).tasks.some(row=>row.kind==='return'));
 const disputed=claim.tasks.find(row=>row.id.startsWith('return-dispute:')),owner=disputed.ownerId;
 await h.command('followup.update',{id:disputed.id,revision:disputed.revision,nextContactDate:'2035-01-17',contact:{outcome:'failed',note:'Supplier could not reach the buyer; remainder is still disputed.'}});
 // Two concurrent requests cannot both consume the same remaining original units.
 const responses=await Promise.all([1,2].map(()=>h.request('/api/barrow/commands',{method:'POST',as:buyer.as,body:{type:'return.request',payload:{orderId:order.id,line:1,quantity:3,reason:'Second damaged case',condition:'Held'}}})));
 assert.deepEqual(responses.map(row=>row.status).sort(),[200,409]);
 let second=(await f.claims()).claims.find(row=>row.id!==claim.id);assert.ok(second);
 second=await h.command('return.decide',{id:second.id,revision:second.revision,orderRevision:order.revision,quantity:2,instructions:'Keep this second case separate.',reason:'Authorize two separate units.'});
 const received=await f.receive(2);
 await h.command('return.reconcile',{id:claim.id,revision:claim.revision,receipts:[{returnId:received.id,quantity:2}]},{...buyer,status:403});
 claim=await h.command('return.reconcile',{id:claim.id,revision:claim.revision,receipts:[{returnId:received.id,quantity:2}]});
 assert.equal(claim.evidence.quantity,2);assert.equal(claim.creditProposal.amountCents,13000);assert.equal(claim.creditProposal.currency,'USD');assert.equal(claim.creditProposal.lines[0].returnId,received.id);
 const replay=await h.command('return.reconcile',{id:claim.id,revision:claim.revision,receipts:[{returnId:received.id,quantity:2}]});assert.equal(replay.revision,claim.revision);assert.equal(replay.receipts.length,1);
 await h.command('return.reconcile',{id:second.id,revision:second.revision,receipts:[{returnId:received.id,quantity:1}]},{status:409});
 const physicalAfter=stockFacts(await pier.api('/api/pier/state'));
 await h.command('followup.refresh',{});await h.command('followup.refresh',{});
 claim=(await f.claims()).claims.find(row=>row.id===claim.id);
 const persisted=claim.tasks.find(row=>row.id===disputed.id);assert.equal(persisted.ownerId,owner);assert.equal(persisted.nextContactDate,'2035-01-17');assert.equal(persisted.status,'open');assert.equal(persisted.contacts.length,1);
 assert.deepEqual(await h.api('/api/barrow/credits?orderId='+order.id),financial);assert.deepEqual(stockFacts(await pier.api('/api/pier/state')),physicalAfter);assert.deepEqual(await h.api('/api/barrow/orders/'+order.id),original);
 // Current prices cannot rewrite the original credit proposal.
 const account=await h.api('/api/barrow/accounts/by-id/cedar');await h.command('account.save',{id:account.id,revision:account.revision,value:{...account.value,prices:[{sku:'OAT-1',unitCents:9900,minQty:2}]}});
 assert.equal((await f.claims()).claims.find(row=>row.id===claim.id).creditProposal.amountCents,13000);
 await h.configure({PIER_SESSION:undefined});await h.command('followup.refresh',{});
 const unknown=(await f.claims()).claims.find(row=>row.id===claim.id);assert.equal(unknown.evidence.available,false);assert.equal(unknown.creditProposal,null);assert.equal(unknown.tasks.find(row=>row.id===disputed.id).status,'open');
 await h.command('return.reconcile',{id:second.id,revision:second.revision,receipts:[{returnId:received.id,quantity:1}]},{status:409});
 await h.configure({PIER_SESSION:pier.cookie});
 const exported=await h.api('/api/barrow/export.json');assert.equal(exported.manifest.counts.returnclaims,2);assert.equal(exported.returnclaims.find(row=>row.id===claim.id).revision,claim.revision);assert.equal(exported.returnclaims.find(row=>row.id===claim.id).pierOrderId,order.pierOrderId);
 const csv=await(await h.request('/api/barrow/export/returnclaims.csv')).text();assert.ok(csv.includes(received.id));assert.ok(csv.includes('13000')===false);assert.ok(csv.includes(claim.id));
 const mine=await h.api('/api/barrow/export.json',undefined,buyer);assert.equal(mine.returnclaims.length,2);assert.equal(mine.followups,undefined);assert.equal(mine.returnclaims[0].history,'');
 const foreign=await h.api('/api/barrow/export.json',undefined,other);assert.deepEqual(foreign.returnclaims,[]);
 const audit=await h.api('/api/barrow/audit?search='+claim.id);assert.ok(JSON.stringify(audit).includes('return.decide'));assert.ok(JSON.stringify(audit).includes(owner));
 const personalNotice=(await h.api('/api/barrow/order-notices',undefined,buyer)).notices.find(row=>row.kind==='accepted');
 await h.command('order-notice.read',{id:personalNotice.id},buyer);
 await h.command('order-notice.preferences',{accountId:'cedar',kind:'shipment',enabled:false},buyer);
 await expireServiceOrder(h,order.id);
 const saved=await archive(h),restored=await installation();t.after(()=>restored.close());await restore(restored,saved);
 const restoredExport=await restored.api('/api/barrow/export.json');assert.equal(restoredExport.returnclaims.find(row=>row.id===claim.id).restored,true);
 await restored.command('return.decide',{id:second.id,revision:second.revision,orderRevision:order.revision,quantity:2,instructions:'No restored action.',reason:'No restored action.'},{status:409});
 // Removing one company person erases their narrative while keeping the original commercial linkage.
 const successor=['synthetic-barrow-943','example.test'].join('@');
 await h.command('company.invite',{accountId:'cedar',email:successor,name:'Successor administrator',policy:{rights:['administrator'],locations:'all',perOrderLimitCents:null,approvalLimitCents:null},reason:'Retain an administrator before erasing the requesting person.'});
 const invitation=new URL(h.mail.requests.findLast(row=>row.message.subject==='Your company buyer invitation'&&row.message.to.includes(successor)).message.text.match(/https?:\/\/[^\s<>]+\/app\?[^\s<>]+/)[0]);
 await h.command('company.accept',{invitationId:invitation.searchParams.get('companyInvitation'),token:invitation.searchParams.get('companyToken')},{as:await h.signIn(successor,'existing')});
 const member=(await h.api('/api/barrow/company/members?accountId=cedar')).members.find(row=>row.userId===claim.createdBy);
 await h.command('company.erase',{memberId:member.id,revision:member.revision,confirm:'ERASE',reason:'Erase the return requester’s personal narrative.'});
 let personal=(await h.api('/api/barrow/export.json')).returnclaims.find(row=>row.id===claim.id);assert.equal(personal.reason,'[Erased return text]');assert.equal(personal.condition,'[Erased return text]');assert.ok(personal.receipts.includes(received.id));
 await noPersonalNoticeState(h,claim.createdBy);
 const personalReplay=await installation();t.after(()=>personalReplay.close());await restore(personalReplay,saved,{journalSource:h});
 await noPersonalNoticeState(personalReplay,claim.createdBy);
 personal=(await personalReplay.api('/api/barrow/export.json')).returnclaims.find(row=>row.id===claim.id);assert.equal(personal.reason,'[Erased return text]');assert.equal(personal.condition,'[Erased return text]');
 // The erasure review includes personal narratives; later journal replay keeps them redacted.
 await h.command('retention.request',{accountId:'cedar',requester:'Buyer',channel:'Verified request',verificationNote:'Supplier verified the current buyer request.',held:false,reason:'Review return narrative erasure.'});
 let preview=await h.command('retention.preview',{accountId:'cedar'});assert.ok(preview.items.some(row=>row.id==='return:'+claim.id));
 await h.command('retention.erase-account',{accountId:'cedar',accountRevision:preview.accountRevision,requestRevision:preview.requestRevision,policyRevision:preview.policyRevision,reviewHash:preview.reviewHash,confirm:'ERASE',reason:'Remove personal return narratives.'});
 const erased=(await h.api('/api/barrow/export.json')).returnclaims.find(row=>row.id===claim.id);assert.equal(erased.reason,'[Erased return text]');assert.equal(erased.condition,'[Erased return text]');assert.equal(erased.restored,true);assert.ok(erased.receipts.includes(received.id));
 await h.api(apiPath,undefined,{...buyer,status:401});
 const later=await h.api('/api/barrow/erasure-journal'),replayed=await installation();t.after(()=>replayed.close());
 await replayed.api('/api/barrow/erasure-journal',{bundle:later,confirm:'JOURNAL',reason:'Attach the complete later journal.'});await restore(replayed,saved,{journalSource:h});
 const fenced=(await replayed.api('/api/barrow/export.json')).returnclaims.find(row=>row.id===claim.id);assert.equal(fenced.reason,'[Erased return text]');assert.equal(fenced.condition,'[Erased return text]');
 await returnNarrativeErasure(t);
 await proveOrderNotices(t);
}


async function returnNarrativeErasure(t) {
 const f=await returnClaimsFixture(t),{h,buyer,order}=f;
 const invite=async(number,rights)=>{
  const email=['synthetic-barrow-'+number,'example.test'].join('@');
  await h.command('company.invite',{accountId:'cedar',email,name:'Return purchaser '+number,policy:{rights,locations:'all',perOrderLimitCents:null,approvalLimitCents:null},reason:'Add an entitled purchaser for the return review.'});
  const link=new URL(h.mail.requests.findLast(row=>row.message.subject==='Your company buyer invitation'&&row.message.to.includes(email)).message.text.match(/https?:\/\/[^\s<>]+\/app\?[^\s<>]+/)[0]);
  const who={as:await h.signIn(email,'existing')};
  const member=await h.command('company.accept',{invitationId:link.searchParams.get('companyInvitation'),token:link.searchParams.get('companyToken')},who);
  return {who,member};
 };
 const reviser=await invite(952,['purchaser','administrator']);await invite(953,['administrator']);
 const originalReason='synthetic-barrow-954 private original narrative',revisedReason='synthetic-barrow-955 private revised narrative',revisedCondition='synthetic-barrow-956 private revised condition';
 let claim=await h.command('return.request',{orderId:order.id,line:1,quantity:3,reason:originalReason,condition:'Original goods condition'},buyer);
 const creator=claim.createdBy;
 claim=await h.command('return.revise',{id:claim.id,revision:claim.revision,quantity:3,reason:revisedReason,condition:revisedCondition},reviser.who);
 claim=(await f.claims()).claims.find(row=>row.id===claim.id);
 const revisedBy=claim.history.at(-1).by;
 assert.notEqual(revisedBy,creator);assert.equal(claim.createdBy,creator);
 const decisionReason='synthetic-barrow-957 private decision narrative',instructions='synthetic-barrow-958 private instructions';
 claim=await h.command('return.decide',{id:claim.id,revision:claim.revision,orderRevision:order.revision,quantity:2,instructions,reason:decisionReason});
 const receipt=await f.receive(2);
 claim=await h.command('return.reconcile',{id:claim.id,revision:claim.revision,receipts:[{returnId:receipt.id,quantity:2}]});
 const inspectionReason='synthetic-barrow-972 private inspection finding';
 claim=await h.command('return.inspect',{id:claim.id,revision:claim.revision,returnId:receipt.id,acceptedQuantity:2,reason:inspectionReason});
 const commercial={id:claim.id,createdBy:claim.createdBy,orderId:claim.orderId,basis:claim.basis,quantity:claim.quantity,receipts:claim.receipts};
 const audit=()=>h.api('/api/barrow/audit?orderId='+order.id+'&limit=200');
 const originalAudit=(await audit()).events.filter(row=>row.subjectId===claim.id);
 assert.ok(originalAudit.some(row=>row.reason===originalReason));assert.ok(originalAudit.some(row=>row.reason===revisedReason));assert.ok(originalAudit.some(row=>row.reason===decisionReason));
 await expireServiceOrder(h,order.id);
 const saved=await archive(h);
 const members=()=>h.api('/api/barrow/company/members?accountId=cedar');
 const erase=async userId=>{
  const member=(await members()).members.find(row=>row.userId===userId);
  return h.command('company.erase',{memberId:member.id,revision:member.revision,confirm:'ERASE',reason:'Erase this return contributor’s personal narrative.'});
 };
 const current=async()=> (await f.claims()).claims.find(row=>row.id===claim.id);
 // The original creator no longer owns text replaced by another purchaser.
 await erase(creator);
 let shown=await current();assert.equal(shown.reason,revisedReason);assert.equal(shown.condition,revisedCondition);assert.equal(shown.decision.reason,decisionReason);
 assert.equal(shown.history.find(row=>row.action==='return.request').reason,'[Erased return text]');
 let events=(await audit()).events;
 assert.ok(!JSON.stringify(events).includes(originalReason));assert.ok(events.some(row=>row.reason===revisedReason));
 await erase(revisedBy);
 shown=await current();assert.equal(shown.reason,'[Erased return text]');assert.equal(shown.condition,'[Erased return text]');assert.equal(shown.decision.reason,decisionReason);
 assert.equal(shown.decision.instructions,instructions);assert.equal(shown.restored,true);
 assert.deepEqual(Object.fromEntries(Object.keys(commercial).map(key=>[key,shown[key]])),{...commercial,receipts:commercial.receipts.map(row=>({...row,proposedCents:null,canIssue:false}))});
 events=(await audit()).events;assert.ok(!JSON.stringify(events).includes(revisedReason));
 // Audit provenance and the controlled reconciliation observation survive redaction.
 for(const before of originalAudit){const after=events.find(row=>row.id===before.id);assert.ok(after);for(const key of ['subjectId','actorId','action','createdAt','accountId','orderId','revision'])assert.equal(after[key],before[key]);}
 assert.equal(events.find(row=>row.action==='return.reconcile'&&row.subjectId===claim.id).reason,originalAudit.find(row=>row.action==='return.reconcile').reason);
 const memberReplay=await installation();t.after(()=>memberReplay.close());await restore(memberReplay,saved,{journalSource:h});
 let restored=(await memberReplay.api('/api/barrow/export.json')).returnclaims.find(row=>row.id===claim.id);
 assert.equal(restored.reason,'[Erased return text]');assert.equal(restored.condition,'[Erased return text]');
 let replayAudit=await memberReplay.api('/api/barrow/audit?orderId='+order.id+'&limit=200');
 assert.ok(!JSON.stringify(replayAudit).includes(originalReason));assert.ok(!JSON.stringify(replayAudit).includes(revisedReason));assert.ok(JSON.stringify(replayAudit).includes(decisionReason));
 // Account erasure also removes an owner's decision narrative and its audit copy.
 await h.command('retention.request',{accountId:'cedar',requester:'Buyer',channel:'Verified request',verificationNote:'Supplier verified the current account request.',held:false,reason:'Review personal return narrative erasure.'});
 const preview=await h.command('retention.preview',{accountId:'cedar'});
 assert.ok(preview.items.some(row=>row.id==='return:'+claim.id));
 await h.command('retention.erase-account',{accountId:'cedar',accountRevision:preview.accountRevision,requestRevision:preview.requestRevision,policyRevision:preview.policyRevision,reviewHash:preview.reviewHash,confirm:'ERASE',reason:'Remove personal return text and its audit copies.'});
 shown=(await h.api('/api/barrow/export.json')).returnclaims.find(row=>row.id===claim.id);
 assert.equal(JSON.parse(shown.decision).reason,'[Erased return text]');assert.equal(JSON.parse(shown.decision).instructions,'[Erased return text]');assert.ok(shown.receipts.includes(receipt.id));
 assert.deepEqual(JSON.parse(shown.receipts)[0].inspection,{...commercial.receipts[0].inspection,reason:'[Erased return text]'});
 events=(await audit()).events;assert.ok(!JSON.stringify(events).includes(decisionReason));assert.ok(!JSON.stringify(events).includes(inspectionReason));
 const csv=await(await h.request('/api/barrow/audit.csv?orderId='+order.id)).text();assert.ok(!csv.includes(decisionReason));assert.ok(csv.includes(claim.id));
 const accountReplay=await installation();t.after(()=>accountReplay.close());await restore(accountReplay,saved,{journalSource:h});
 replayAudit=await accountReplay.api('/api/barrow/audit?orderId='+order.id+'&limit=200');
 for(const reason of [originalReason,revisedReason,decisionReason,inspectionReason])assert.ok(!JSON.stringify(replayAudit).includes(reason));
 restored=(await accountReplay.api('/api/barrow/export.json')).returnclaims.find(row=>row.id===claim.id);
 assert.equal(restored.reason,'[Erased return text]');assert.equal(restored.condition,'[Erased return text]');assert.equal(JSON.parse(restored.decision).instructions,'[Erased return text]');assert.ok(restored.receipts.includes(receipt.id));
 assert.deepEqual(JSON.parse(restored.receipts)[0].inspection,{...commercial.receipts[0].inspection,reason:'[Erased return text]'});
}

async function noPersonalNoticeState(h,userId) {
 const rows=(await archive(h)).filter(part=>part.kind==='part').flatMap(part=>part.items).filter(item=>['bw_order_notice_reads','bw_order_notice_preferences'].includes(item.table));
 assert.ok(!rows.some(item=>JSON.stringify(item.row).includes(userId)),'erased person notice read state and preferences must not remain in an archive');
}

test("Return claims keep receipts, disputes, and no-charge replacements tied to the reviewed quantities", async t => {
 await runScenarios(t, [
  ["SHIP-005: buyer acceptance creates one no-charge order and approval retries the same real Pier reservation", verifyReplacementReturn],
  ["return requests bind partial authorization to current revisions, reconcile real receipts once and retain separately owned disputed quantities without moving stock or money", verifyPartialReturn],
  ['authorized finance issues exactly two inspected units from a three-unit Pier return claim, once on retry', verifyInspectedCredit],
  ['an inspection can decline authorized units and two claims can credit their distinct portions of one Pier receipt', verifyReceiptCreditCap],
 ])
})
