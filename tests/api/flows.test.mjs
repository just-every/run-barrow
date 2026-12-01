import { runScenarios } from './scenarios.mjs'
import branding from '../../src/branding.json' with { type: 'json' };
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile,writeFile,mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve,join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec=promisify(execFile);
import { installation,stock,accountValue,archive,restore } from './harness.mjs';

test('Barrow wholesale public HTTP journey with real Pier and D1',async t=>{
 const pier=await installation({pier:true});t.after(()=>pier.close());
 const products=await stock(pier);
 const h=await installation({bindings:{PIER_ORIGIN:pier.origin,PIER_SESSION:pier.cookie}});t.after(()=>h.close());
 let buyer,other,order,grant,account;
 // Journey phase: native invitation, customer isolation and direct-handler authorization.
 await (async()=>{
  assert.equal((await h.request('/api/barrow/state',{as:''})).status,401);
  account=await h.command('account.save',{id:'cedar',value:accountValue(products.customer.id)});
  await h.command('account.save',{id:'other',duplicateReviews:[{id:account.id,revision:account.revision}],value:{...accountValue(products.customer.id,'other@example.test'),name:'Harbour Provisions',prices:[{sku:'OAT-1',unitCents:7200,minQty:1}]}});
  buyer=await h.signIn('buyer@example.test');other=await h.signIn('other@example.test');
  const state=await h.api('/api/barrow/state',undefined,{as:buyer});assert.equal(state.accounts.length,1);assert.equal(state.accounts[0].id,'cedar');
  await h.api('/api/barrow/catalogue?accountId=other',undefined,{as:buyer,status:404});
  await h.command('account.save',{id:'stolen',value:accountValue(products.customer.id)},{as:buyer,status:403});
  await h.command('account.save',{id:'changed',value:accountValue(products.customer.id)},{headers:{origin:'https://other.invalid'},status:403});
 })();
 // Journey phase: agreed prices, minimums and stock validated server-side.
 await (async()=>{
  const c=await h.api('/api/barrow/catalogue?accountId=cedar',undefined,{as:buyer});assert.equal(c.items[0].available,'24');assert.equal(c.items[0].unitCents,6500);assert.equal(JSON.stringify(c).includes('7200'),false);
  for(const lines of [[{sku:'OAT-1',quantity:1}],[{sku:'OAT-1',quantity:25}],[{sku:'OTHER',quantity:2}],[{sku:'OAT-1',quantity:2.5}]]) await h.command('order.prepare',{accountId:'cedar',lines},{as:buyer,status:lines[0].quantity===2.5?400:409});
  order=await h.command('order.prepare',{accountId:'cedar',reference:'PO-October',lines:[{sku:'OAT-1',quantity:18}],unitCents:1},{as:buyer});assert.equal(order.totalCents,117000);
  const state=await pier.api('/api/pier/state');assert.equal(state.orders.length,0);
 })();
 // Journey phase: agents prepare only and persons approve with recorded identity.
 await (async()=>{
  grant=await h.api('/api/barrow/agent-token',{});
  const agent={headers:{authorization:`Bearer ${grant.token}`},as:''};
  const directory=await mkdtemp(join(tmpdir(),'barrow-commands-'));let draft;
  try {
   const tokenFile=join(directory,'agent.txt'),cookieFile=join(directory,'pier.txt'),input=join(directory,'order.json');
   await writeFile(tokenFile,grant.token,{mode:0o600});await writeFile(cookieFile,pier.cookie,{mode:0o600});
   await writeFile(input,JSON.stringify({accountId:'cedar',lines:[{sku:'OAT-1',quantity:18}],idempotency_key:'native-cli-draft'}));
   await exec(process.execPath,[resolve('scripts/connect-pier.mjs'),'--origin',pier.origin,'--session-file',cookieFile],{cwd:directory,env:{...process.env,NODE_EXTRA_CA_CERTS:pier.certificatePath}});
   assert.ok((await readFile(join(directory,'.dev.vars'),'utf8')).includes('PIER_ORIGIN='));
   const command=resolve('scripts/barrow.mjs'),flags=['--origin',h.origin,'--token-file',tokenFile];
   const catalogue=JSON.parse((await exec(process.execPath,[command,'catalogue',...flags,'--account','cedar'])).stdout);assert.equal(catalogue.items[0].unitCents,6500);
   draft=JSON.parse((await exec(process.execPath,[command,'prepare-order',...flags,'--input',input])).stdout).result;
  }finally{await rm(directory,{recursive:true,force:true})}
  assert.equal(draft.preparedBy,'Barrow scoped agent for Supplier');
  await h.command('order.submit',{orderId:draft.id},{...agent,status:403});
  await h.command('order.approve',{orderId:draft.id},{...agent,status:403});
  await h.api('/api/barrow/imports/preview',{csv:'bad'},{...agent,status:403});
  await h.command('order.submit',{orderId:order.id},{as:other,status:404});
  order=await h.command('order.submit',{orderId:order.id},{as:buyer});
  // PRI-007 now rechecks stock at submission: contention happens after both valid submissions.
  await h.command('order.submit',{orderId:draft.id},{as:buyer});
  await h.command('order.approve',{orderId:order.id},{as:buyer,status:403});
  order=await h.command('order.approve',{orderId:order.id});assert.equal(order.status,'approved');assert.ok(order.approvedBy);assert.ok(order.approvedAt);assert.ok(order.submittedBy);
  await h.command('order.approve',{orderId:order.id});assert.equal((await pier.api('/api/pier/state')).orders.length,1);
  const short=await h.command('order.approve',{orderId:draft.id});assert.equal(short.status,'shortfall');
  assert.equal((await h.request(`/api/barrow/invoices/${short.id}.csv`)).status,409);
  const state=await pier.api('/api/pier/state');assert.equal(state.positions[0].available,'0');
  await h.api('/api/barrow/agent-token/revoke',{});await h.api('/api/barrow/state',undefined,{...agent,status:401});
 })();
 // Journey phase: invoice export is stable exact-cent snapshot on agreed terms.
 await (async()=>{
  const first=await (await h.request(`/api/barrow/invoices/${order.id}.csv`,{as:buyer})).text();assert.ok(first.includes('117000'));assert.ok(first.includes('6500'));assert.ok(first.includes('PO-October'));assert.ok(first.includes('"USD"'));
  const days=(Date.parse(order.invoice.dueAt)-Date.parse(order.invoice.issuedAt))/86400000;assert.equal(days,30);
  await h.command('account.save',{id:account.id,revision:account.revision,value:{...account.value,termsDays:7,prices:[{sku:'OAT-1',unitCents:9900,minQty:1}]}});
  const second=await (await h.request(`/api/barrow/invoices/${order.id}.csv`,{as:buyer})).text();assert.equal(first,second);
  assert.equal((await h.request(`/api/barrow/invoices/${order.id}.csv`,{as:other})).status,404);
  await h.command('account.erase',{accountId:'cedar',confirm:'ERASE'},{status:409});
 })();
 // Journey phase: move-in dry run, explicit review, journal, replay and guarded undo.
 await (async()=>{
  // MOVE-007: every imported price SKU must be an active item in the connected Pier.
  for(const sku of ['APPLE-BOX','PEAR-BOX']) await pier.command('item.save',{sku,name:sku,unit:'case',packSize:'1'});
  const fixture=await readFile('fixtures/trade-accounts.csv','utf8');
  const csv=[fixture.trim(),...Array.from({length:12},(_,i)=>`partner-${i},Trade partner ${i},partner-${i}@example.test,pier-partner-${i},30,0,OAT-1,6500,1`)].join('\n')+'\n';
  const preview=await h.api('/api/barrow/imports/preview',{csv});assert.equal((await h.api('/api/barrow/state')).accounts.length,2);
  await h.api('/api/barrow/imports/apply',{csv,fingerprint:'0'.repeat(64)},{status:409});
  let job=await h.api('/api/barrow/imports/apply',{csv,fingerprint:preview.fingerprint});assert.notEqual(job.state,'completed','a bounded job has remaining work');
  const partial=await h.api(`/api/barrow/imports/${job.id}`);assert.ok(partial.originals.length);const jobId=job.id;
  for(let batch=0;job.state!=='completed'&&batch<5;batch++) job=await h.api('/api/barrow/imports/apply',{csv,fingerprint:preview.fingerprint});
  assert.equal(job.id,jobId);assert.equal(job.state,'completed');
  const repeated=await h.api('/api/barrow/imports/apply',{csv,fingerprint:preview.fingerprint});assert.equal(repeated.id,job.id);
  const journal=await h.api(`/api/barrow/imports/${job.id}`);assert.ok(journal.originals.length);
  let undone=await h.api(`/api/barrow/imports/${job.id}/undo`,{});for(let batch=0;undone.state!=='undone'&&batch<5;batch++)undone=await h.api(`/api/barrow/imports/${job.id}/undo`,{});assert.equal(undone.state,'undone');assert.equal((await h.api('/api/barrow/state')).accounts.length,2);
 })();
 // Journey phase: imports cannot reassign existing account identity or undo a native edit.
 await (async()=>{
  const csv='accountId,name,email,pierCustomerId,termsDays,minimumCents,sku,unitCents,minQty\ncedar,Cedar Street Pantry,intruder@example.test,'+products.customer.id+',30,0,OAT-1,100,1\n';
  const preview=await h.api('/api/barrow/imports/preview',{csv});
  await h.api('/api/barrow/imports/apply',{csv,fingerprint:preview.fingerprint},{status:409});
  assert.equal((await h.api('/api/barrow/state',undefined,{as:buyer})).accounts[0].value.email,'buyer@example.test');
  const fresh=csv.replace('cedar,Cedar Street Pantry,intruder@example.test','native-change,Cedar Street Pantry,native@example.test');
  const plan=await h.api('/api/barrow/imports/preview',{csv:fresh});const job=await h.api('/api/barrow/imports/apply',{csv:fresh,fingerprint:plan.fingerprint});
  const native=(await h.api('/api/barrow/state')).accounts.find(a=>a.id==='native-change');
  await h.command('account.save',{id:native.id,revision:native.revision,duplicateReviews:(await h.api('/api/barrow/state')).accounts.filter(row=>['cedar','other'].includes(row.id)).map(({id,revision})=>({id,revision})),value:{...native.value,name:'Owner corrected name'}});
  const refused=await h.api(`/api/barrow/imports/${job.id}/undo`,{},{status:409});assert.equal(refused.error.code,'NATIVE_EDIT_CONFLICT');
  assert.equal((await h.api('/api/barrow/state')).accounts.find(a=>a.id==='native-change').value.name,'Owner corrected name');
  await h.command('account.erase',{accountId:'native-change',confirm:'ERASE'});
 })();
 // Journey phase: installation archive restores records and excludes sessions and agent secrets.
 await (async()=>{
  const data=await archive(h);const names=data[0].tables.map(x=>x.name);assert.ok(names.includes('bw_orders'));assert.ok(!names.includes('oa_sessions'));assert.ok(!names.includes('bw_agent_tokens'));
  const target=await installation();try{await restore(target,data);const state=await target.api('/api/barrow/state');assert.equal(state.orders.length,2);assert.equal(state.accounts.length,2);assert.equal(state.orders.find(o=>o.id===order.id).totalCents,117000);
   const again=await archive(target);assert.deepEqual(again.filter(x=>x.kind==='part').flatMap(x=>x.items),data.filter(x=>x.kind==='part').flatMap(x=>x.items));
  }finally{await target.close()}
 })();
});

test('a draft whose prices moved is replaced by the order prepared from it, then approved and invoiced once',async t=>{
 const pier=await installation({pier:true});t.after(()=>pier.close());
 const products=await stock(pier);
 const h=await installation({bindings:{PIER_ORIGIN:pier.origin,PIER_SESSION:pier.cookie}});t.after(()=>h.close());
 const account=await h.command('account.save',{value:{...accountValue(products.customer.id),city:'Columbia',state:'SC'}});
 assert.doesNotMatch(account.id,/^[0-9a-f]{8}-/);
 const draft=await h.command('order.prepare',{accountId:account.id,reference:'Market week · booth',lines:[{sku:'OAT-1',quantity:4}]});
 await h.command('account.save',{id:account.id,revision:account.revision,value:{...account.value,prices:[{sku:'OAT-1',unitCents:6600,minQty:2}]}});
 assert.equal((await h.command('order.submit',{orderId:draft.id},{status:409})).error.code,'PRICE_CHANGED');
 const order=await h.command('order.prepare',{accountId:account.id,reference:draft.reference,replaces:draft.id,lines:[{sku:'OAT-1',quantity:4}]});
 const [prefix,number]=draft.id.split('-');assert.equal(order.id,`${prefix}-${Number(number)+1}`);
 assert.equal(order.replaces,draft.id);assert.equal(order.totalCents,26400);
 let state=await h.api('/api/barrow/state');
 assert.deepEqual(state.orders.filter(o=>o.status==='draft').map(o=>o.id),[order.id]);
 assert.equal(state.orders.find(o=>o.id===draft.id).supersededBy,order.id);
 await h.command('order.prepare',{accountId:account.id,replaces:draft.id,lines:[{sku:'OAT-1',quantity:4}]},{status:409});
 await h.command('order.submit',{orderId:order.id});
 assert.equal((await h.command('order.approve',{orderId:order.id})).status,'approved');
 const invoice=await (await h.request(`/api/barrow/invoices/${order.id}.csv`)).text();assert.ok(invoice.includes(`"BAR-${order.id}"`));assert.ok(invoice.includes('"26400"'));
 state=await h.api('/api/barrow/state');
 assert.deepEqual(state.orders.filter(o=>o.status!=='superseded').map(o=>o.id),[order.id]);
 assert.equal(state.accounts[0].value.city,'Columbia');
});

test('erasing imported unused account retires custody and fences old restores',async t=>{
 const pier=await installation({pier:true});t.after(()=>pier.close());await stock(pier);
 const h=await installation({bindings:{PIER_ORIGIN:pier.origin,PIER_SESSION:pier.cookie}});t.after(()=>h.close());
 const csv='accountId,name,email,pierCustomerId,termsDays,minimumCents,sku,unitCents,minQty\nerase-me,Cedar Street Pantry,erase@example.test,pier-cedar,30,0,OAT-1,6500,1\n';
 const preview=await h.api('/api/barrow/imports/preview',{csv});await h.api('/api/barrow/imports/apply',{csv,fingerprint:preview.fingerprint});
 const before=await archive(h);
 await h.command('account.erase',{accountId:'erase-me',confirm:'ERASE'});assert.equal((await h.api('/api/barrow/state')).accounts.length,0);
 const after=await archive(h);assert.equal(JSON.stringify(after).includes('erase@example.test'),false);
 const target=await installation();try{await restore(target,before,{status:400,laterJournal:{sourceIdentity:after[0].sourceIdentity,epoch:after[0].epoch,journal:after[0].journal}});assert.equal((await target.api('/api/barrow/state')).accounts.length,0)}finally{await target.close()}
});

async function verifyAccountLifecycle(t) {
 const pier = await installation({ pier: true }); t.after(() => pier.close());
 const products = await stock(pier);
 const h = await installation({ bindings: { PIER_ORIGIN: pier.origin, PIER_SESSION: pier.cookie } }); t.after(() => h.close());
 const profile = { channel: 'Independent stockist', territory: 'Northeast', assignedRep: 'rep-avery', catalogs: ['fall-2026'], providerReferences: { accounting: 'CUST-782' } };
 let account = await h.command('account.save', { id: 'cedar', value: { ...accountValue(products.customer.id), ...profile } });
 const buyer = await h.signIn(account.value.email);
 let drafted = 0;
 // Each order carries its own PO: a repeated PO is ORD-007's numbered-release journey.
 const draft = () => h.command('order.prepare', { accountId: account.id, reference: `PO-Cedar-fall-${++drafted}`, lines: [{ sku: 'OAT-1', quantity: 2 }] }, { as: buyer });
 const accepted = await draft(); await h.command('order.submit', { orderId: accepted.id }, { as: buyer });
 const original = await h.command('order.approve', { orderId: accepted.id });
 const invoice = await (await h.request(`/api/barrow/invoices/${accepted.id}.csv`, { as: buyer })).text();
 const unsubmitted = await draft(), awaitingApproval = await draft();
 await h.command('order.submit', { orderId: awaitingApproval.id }, { as: buyer });
 const grant = await h.api('/api/barrow/agent-token', {});
 for (const lifecycle of ['on-hold', 'closed']) {
  account = await h.command('account.save', { id: account.id, revision: account.revision, value: { ...account.value, lifecycle } });
  const state = await h.api('/api/barrow/state', undefined, { as: buyer });
  assert.equal(state.accounts[0].value.lifecycle, lifecycle);
  for (const [key, value] of Object.entries(profile).filter(([key]) => key !== 'lifecycle')) assert.deepEqual(state.accounts[0].value[key], value);
  assert.deepEqual(state.orders.find(order => order.id === original.id), original);
  assert.equal(await (await h.request(`/api/barrow/invoices/${original.id}.csv`, { as: buyer })).text(), invoice);
  await h.command('order.prepare', { accountId: account.id, lines: [{ sku: 'OAT-1', quantity: 2 }] }, { as: buyer, status: 409 });
  await h.command('order.prepare', { accountId: account.id, lines: [{ sku: 'OAT-1', quantity: 2 }] }, { as: '', headers: { authorization: `Bearer ${grant.token}` }, status: 409 });
  await h.command('order.submit', { orderId: unsubmitted.id }, { as: buyer, status: 409 });
  await h.command('order.approve', { orderId: awaitingApproval.id }, { status: 409 });
  assert.equal((await h.command('order.approve', { orderId: original.id })).id, original.id);
  assert.equal((await pier.api('/api/pier/state')).orders.length, 1);
 }
 await h.command('account.save', { id: 'email-takeover', value: { ...account.value, name: 'Another company', pierCustomerId: 'another-source' } }, { status: 409 });
 await h.command('account.save', { id: account.id, revision: account.revision, value: { ...account.value, email: 'intruder@example.test' } }, { status: 409 });
 await h.command('account.save', { id: account.id, revision: account.revision, value: { ...account.value, lifecycle: 'active' } }, { as: buyer, status: 403 });
 const target = await installation(); t.after(() => target.close()); await restore(target, await archive(h));
 assert.deepEqual((await target.api('/api/barrow/state')).accounts[0], account);
}

async function verifyDuplicateReview(t) {
 const pier = await installation({ pier: true }); t.after(() => pier.close()); await stock(pier);
 const h = await installation({ bindings: { PIER_ORIGIN: pier.origin, PIER_SESSION: pier.cookie } }); t.after(() => h.close());
 const original = await h.command('account.save', { id: 'cedar', value: accountValue('pier-cedar') });
 const value = { ...accountValue('pier-other', 'second@example.test'), name: '  CEDAR   STREET PANTRY  '.trim() };
 const unreviewed = await h.command('account.save', { id: 'second', value }, { status: 409 });
 assert.equal(unreviewed.error.code, 'DUPLICATE_REVIEW');
 await h.command('account.save', { id: 'second', value, duplicateReviews: [{ id: original.id, revision: 'stale' }] }, { status: 409 });
 const second = await h.command('account.save', { id: 'second', value, duplicateReviews: [{ id: original.id, revision: original.revision }] });
 const state = await h.api('/api/barrow/state'); assert.equal(state.accounts.length, 2); assert.deepEqual(state.accounts.find(row => row.id === original.id), original);
 const exported = await archive(h);
 assert.ok(exported.filter(row => row.kind === 'part').flatMap(row => row.items).some(item => JSON.stringify(item).includes('account.duplicates-reviewed:')));
 const changed = await h.command('account.save', { id: original.id, revision: original.revision, value: { ...original.value, lifecycle: 'closed', territory: 'East', assignedRep: 'rep-jordan', catalogs: ['winter'], providerReferences: { accounting: 'C-901' } } });
 const csv = 'accountId,name,email,pierCustomerId,termsDays,minimumCents,sku,unitCents,minQty\ncedar,Cedar Street Pantry,buyer@example.test,pier-cedar,15,0,OAT-1,7000,1\nthird,Cedar Street Pantry,third@example.test,pier-third,30,0,OAT-1,6500,1\n';
 const preview = await h.api('/api/barrow/imports/preview', { csv });
 assert.ok(preview.diagnostics.some(row => row.code === 'ACCOUNT_DUPLICATE_REVIEW'));
 const imported = await h.api('/api/barrow/imports/apply', { csv, fingerprint: preview.fingerprint });
 const journal = await h.api(`/api/barrow/imports/${imported.id}`); assert.equal(journal.job.state, 'completed');
 const auditRows = (await archive(h)).filter(row => row.kind === 'part').flatMap(row => row.items).filter(item => item.table === 'bw_audit').map(item => item.row);
 const review = auditRows.find(row => row.subject_id === 'third' && row.action.startsWith('account.duplicates-reviewed:'));
 assert.ok(review); assert.equal(review.actor_id, state.actor.id); assert.ok(Number.isFinite(Date.parse(review.created_at)));
 assert.ok(JSON.parse(review.action.slice('account.duplicates-reviewed:'.length)).some(row => row.id === original.id && row.revision === changed.revision));
 const after = await h.api('/api/barrow/state');
 const retained = after.accounts.find(row => row.id === original.id);
 assert.equal(retained.value.lifecycle, 'closed'); assert.equal(retained.value.territory, changed.value.territory);
 assert.equal(retained.value.assignedRep, changed.value.assignedRep); assert.deepEqual(retained.value.catalogs, changed.value.catalogs); assert.deepEqual(retained.value.providerReferences, changed.value.providerReferences);
 assert.deepEqual(after.accounts.find(row => row.id === second.id), second);
 const third = after.accounts.find(row => row.id === 'third'); assert.equal(third.value.email, 'third@example.test');
 const user = await h.signIn(third.value.email); assert.deepEqual((await h.api('/api/barrow/state', undefined, { as: user })).accounts.map(row => row.id), ['third']);
 const sameEmail = csv.replace('third@example.test', second.value.email);
 await h.api('/api/barrow/imports/preview', { csv: sameEmail }, { status: 409 });
}

test('trade applicant verification, duplicate-reviewed decisions, quarantined certificates, usage reacceptance and owner custody through HTTP',async t=>{
 const pier=await installation({pier:true});t.after(()=>pier.close());const products=await stock(pier);
 const h=await installation({https:true,bindings:{PIER_ORIGIN:pier.origin,PIER_SESSION:pier.cookie}});t.after(()=>h.close());
 const pdf={name:'resale certificate.pdf',contentBase64:Buffer.from('%PDF-1.4 synthetic-barrow-1').toString('base64')};
 const location={name:'Cedar downtown',line1:'101 Main Street',city:'Columbia',state:'SC',zip:'29201'};
 const input={name:'Cedar Street Pantry',ein:'12-3456789',contactName:'River Buyer',email:'applicant@example.test',phone:'803 555 0101',annualVolumeUsd:90000,locations:[location,{...location,name:'Cedar north',line1:'202 Main Street'}],documents:[pdf,{...pdf,name:'business certificate.pdf'}],consent:true,website:''};
 const form=await h.api('/api/barrow/applications/form',undefined,{as:''});assert.equal(form.open,true);
 await h.api('/api/barrow/applications',{...input,formToken:form.formToken},{as:'',status:400});
 assert.equal((await h.db.prepare('SELECT COUNT(*) AS count FROM bw_application_intake').first()).count,0);
 await new Promise(resolve=>setTimeout(resolve,3050));
 await h.api('/api/barrow/applications',{...input,formToken:form.formToken,consent:false},{as:'',status:400});
 const apply=async(value)=>h.api('/api/barrow/applications',{...input,...value,formToken:form.formToken},{as:''});
 const codeFor=email=>h.mail.requests.findLast(r=>r.message.to.includes(email)&&r.message.subject==='Verify your trade application').message.text.match(/code is (\d{6})/)[1];
 const verify=async(id,email)=>{
  const response=await h.request('/api/barrow/applications/verify',{method:'POST',body:{id,code:codeFor(email)},as:''});assert.equal(response.status,200,await response.text());
  const cookie=response.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');assert.match(response.headers.get('set-cookie'),/HttpOnly; Secure; SameSite=Strict/);return {as:cookie};
 };
 const pending=await apply({});assert.equal(pending.state,'unverified');assert.equal(pending.delivery.status,'accepted');
 assert.deepEqual((await h.api('/api/barrow/applications')).applications,[]);
 const failures=await apply({email:'wrong-code@example.test'});
 const actual=codeFor('wrong-code@example.test'),wrong=actual==='000000'?'000001':'000000';
 for(let i=0;i<5;i++)await h.api('/api/barrow/applications/verify',{id:failures.id,code:wrong},{as:'',status:401});
 await h.api('/api/barrow/applications/verify',{id:failures.id,code:actual},{as:'',status:401});
 // Historical expiry fixtures do not alter product time or introduce a test-only application path.
 await h.db.prepare('UPDATE bw_application_codes SET expires_at=? WHERE application_id=?').bind(Date.now()-1,failures.id).run();
 await h.api('/api/barrow/applications/code',{id:failures.id,email:'wrong-code@example.test'},{as:''});
 await h.api('/api/barrow/applications/verify',{id:failures.id,code:actual},{as:'',status:401});
 await h.db.prepare('UPDATE bw_application_intake SET created_at=? WHERE id=?').bind(new Date(Date.now()-86400001).toISOString(),failures.id).run();
 await h.api('/api/barrow/applications/form',undefined,{as:''});
 assert.equal(await h.db.prepare('SELECT id FROM bw_application_intake WHERE id=?').bind(failures.id).first(),null);
 const applicant=await verify(pending.id,input.email);
 const {existingApplicationDocument}=await import('./application-fixture.mjs');
 await existingApplicationDocument(h,pending.id,'historical certificate.pdf');
 let mine=await h.api('/api/barrow/applications/mine',undefined,applicant);assert.equal(mine.state,'submitted');assert.equal(mine.documents.length,3);
 assert.equal((await h.api('/api/barrow/state')).accounts.length,0);
 assert.equal((await h.request('/api/barrow/state',applicant)).status,401);
 let row=(await h.api('/api/barrow/applications')).applications.find(r=>r.id===pending.id);
 row=await h.command('application.request-information',{id:row.id,revision:row.revision,reason:'Please attach the missing state certificate.',duplicateReviews:[]});
 mine=await h.api('/api/barrow/applications/mine',undefined,applicant);assert.equal(mine.state,'information requested');assert.ok(mine.history.some(v=>v.reason.includes('missing state certificate')));
 await h.api('/api/barrow/applications/respond',{revision:mine.revision,document:{name:'unsafe.txt',contentBase64:Buffer.from('text').toString('base64')}},{...applicant,status:400});
 mine=await h.api('/api/barrow/applications/respond',{revision:mine.revision,document:{...pdf,name:'missing state certificate.pdf'}},applicant);assert.equal(mine.documents.length,4);assert.equal(mine.state,'submitted');
 assert.ok(mine.documents.every(d=>d.available===false&&d.screening==='not malware-screened'));
 await h.api('/api/barrow/applications/respond',{revision:mine.revision,document:pdf},{...applicant,status:409});
 const doc=await h.request(mine.documents[0].path,applicant);assert.equal(doc.status,503);assert.equal((await doc.json()).error.code,'APPLICATION_DOCUMENTS_UNAVAILABLE');assert.match(mine.documentLabels,/Not malware-screened/);
 assert.equal((await h.request(mine.documents[0].path,{as:''})).status,401);
 const grant=await h.api('/api/barrow/agent-token',{}),agent={as:'',headers:{authorization:`Bearer ${grant.token}`}};
 assert.equal((await h.request(mine.documents[0].path,agent)).status,403);
 const duplicate=await apply({email:'declined@example.test'}),declined=await verify(duplicate.id,'declined@example.test');
 let other=(await h.api('/api/barrow/applications')).applications.find(r=>r.id===duplicate.id);assert.ok(other.duplicates.some(d=>d.id===pending.id));
 await h.command('application.decline',{id:other.id,revision:other.revision,reason:'Duplicate business; please use the original application.'},{status:409});
 other=await h.command('application.decline',{id:other.id,revision:other.revision,reason:'Duplicate business; please use the original application.',duplicateReviews:other.duplicates.map(({id,kind,revision})=>({id,kind,revision}))});
 assert.equal((await h.api('/api/barrow/applications/mine',undefined,declined)).state,'declined');
 assert.equal((await h.request(mine.documents[0].path,declined)).status,401);
 row=(await h.api('/api/barrow/applications')).applications.find(r=>r.id===pending.id);
 row=await h.command('application.approve',{id:row.id,revision:row.revision,reason:'Trade requirements met; approve while supplied certificates remain quarantined.',duplicateReviews:[],account:{pierCustomerId:products.customer.id,termsDays:30,minimumCents:0,prices:[{sku:'OAT-1',unitCents:6500,minQty:2}]}});
 assert.equal(row.invitationRequestedTo,input.email);assert.equal(row.state,'approved');
 assert.equal((await h.api('/api/barrow/applications/mine',undefined,applicant)).state,'approved');
 const invitation=h.mail.requests.findLast(r=>r.message.to.includes(input.email)&&r.message.subject!=='Verify your trade application').message;
 const link=new URL(invitation.text.match(/https?:\/\/[^\s<>]+\/auth\/confirm\?token=[^\s<>]+/)[0]);
 const confirmation=await h.request('/auth/confirm',{method:'POST',body:{token:link.searchParams.get('token')},as:''});assert.equal(confirmation.status,303);
 const buyer={as:confirmation.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ')};
 const approvedState=await h.api('/api/barrow/state',undefined,buyer),approvedAccount=approvedState.accounts[0];assert.equal(approvedAccount.id,row.accountId);assert.deepEqual(approvedState.actor.company.rights,['administrator','purchaser','approver','finance']);assert.equal(approvedState.actor.company.accountId,row.accountId);
 assert.equal((await h.api(`/api/barrow/locations?accountId=${row.accountId}`,undefined,buyer)).locations.length,2);
 assert.equal((await h.api(`/api/barrow/catalogue?accountId=${row.accountId}`,undefined,buyer)).items[0].unitCents,6500);
 // Every current commercial API family rejects an application session; it is never a Base sign-in.
 for(const path of ['/api/barrow/state',`/api/barrow/catalogue?accountId=${row.accountId}`,`/api/barrow/statements/${row.accountId}`,'/api/barrow/sales-terms','/api/barrow/export.json'])for(const who of [applicant,declined])assert.equal((await h.request(path,who)).status,401,path);
 const first=await h.command('usage.publish',{title:'Portal use',body:'Use this portal only for your own trade account.'});
 const doors=['/api/barrow/state',`/api/barrow/catalogue?accountId=${row.accountId}`,`/api/barrow/accounts/by-id/${row.accountId}`,`/api/barrow/locations?accountId=${row.accountId}`,`/api/barrow/lists?accountId=${row.accountId}`,`/api/barrow/quotes?accountId=${row.accountId}`,`/api/barrow/statements/${row.accountId}`,'/api/barrow/orders/history','/api/barrow/export.json'];
 assert.equal((await h.api(`/api/barrow/catalogue?accountId=${row.accountId}`,undefined,{...agent,status:409})).error.code,'USAGE_TERMS_REQUIRED');
 for(const path of doors)assert.equal((await h.api(path,undefined,{...buyer,status:409})).error.code,'USAGE_TERMS_REQUIRED',path);
 await h.command('cart.preview',{accountId:row.accountId,lines:[]},{...buyer,status:409});
 await h.command('usage.accept',{version:first.version,sha256:first.sha256,accepted:true},{...agent,status:403});
 const accepted=await h.command('usage.accept',{version:first.version,sha256:first.sha256,accepted:true},buyer);assert.equal(accepted.userId,(await h.api('/api/barrow/state',undefined,buyer)).actor.id);
 assert.equal((await h.api(`/api/barrow/catalogue?accountId=${row.accountId}`,undefined,buyer)).items.length,1);
 const second=await h.command('usage.publish',{title:'Portal use v2',body:'Updated portal use.'});
 assert.equal((await h.api('/api/barrow/state',undefined,{...buyer,status:409})).error.code,'USAGE_TERMS_REQUIRED');
 await h.command('usage.accept',{version:first.version,sha256:first.sha256,accepted:true},{...buyer,status:409});
 await h.command('usage.accept',{version:second.version,sha256:second.sha256,accepted:true},buyer);
 const usage=await h.api('/api/barrow/usage-terms',undefined,buyer);assert.equal(usage.accepted.version,second.version);assert.ok(usage.accepted.accepted_at);assert.equal(usage.accepted.sha256,second.sha256);
 const exported=await h.api('/api/barrow/export.json');assert.equal(exported.applications.length,2);assert.equal(exported.applicationdocuments.filter(d=>d.applicationId===row.id).length,4);assert.ok(exported.applicationdocuments.every(d=>d.available===false&&d.screening==='not malware-screened'));
 const own=await h.api('/api/barrow/export.json',undefined,buyer);assert.deepEqual(own.applications.map(v=>v.id),[row.id]);assert.ok(!JSON.stringify(own).includes('declined@example.test'));
 const commercialDraft=await h.command('order.prepare',{accountId:row.accountId,lines:[{sku:'OAT-1',quantity:2}]},buyer);await h.command('order.submit',{orderId:commercialDraft.id},buyer);await h.command('account.erase',{accountId:row.accountId,confirm:'ERASE'},{status:409});assert.equal((await h.request(mine.documents[0].path,applicant)).status,503);
 const policy=await h.command('retention.settings',{revision:null,days:{poDocuments:null,media:null,messages:null,commercialHistory:null,applicationRecords:1},reason:'Review declined applications after one day.'});
 await h.db.prepare('UPDATE bw_applications SET updated_at=? WHERE id=?').bind(new Date(Date.now()-2*86400000).toISOString(),duplicate.id).run();
 const retention=await h.api('/api/barrow/retention'),candidate=retention.applications.find(v=>v.id===duplicate.id);assert.equal(candidate.eligible,true);assert.equal(retention.applications.find(v=>v.id===row.id).eligible,false);
 const withdrawing=await apply({name:'Willow Grocer',email:'withdraw@example.test',noEin:true});const withdrawSession=await verify(withdrawing.id,'withdraw@example.test');const withdrawingView=await h.api('/api/barrow/applications/mine',undefined,withdrawSession);
 const withdrawn=await h.api('/api/barrow/applications/respond',{action:'withdraw',revision:withdrawingView.revision},withdrawSession);assert.equal(withdrawn.state,'withdrawn');await h.command('application.approve',{id:withdrawn.id,revision:withdrawn.revision,reason:'Cannot approve withdrawn application',duplicateReviews:[]},{status:409});
 const before=await archive(h);
 const receipt=await h.command('retention.erase-application',{id:candidate.id,revision:candidate.revision,policyRevision:policy.revision,confirm:'ERASE',reason:'Owner reviewed expired declined application.'});assert.equal(receipt.applicationId,duplicate.id);
 assert.equal((await h.request('/api/barrow/applications/mine',declined)).status,401);
 const after=await archive(h);assert.ok(!JSON.stringify(after).includes('declined@example.test'));
 const target=await installation();t.after(()=>target.close());await restore(target,before,{status:400,laterJournal:{sourceIdentity:after[0].sourceIdentity,epoch:after[0].epoch,journal:after[0].journal}});
 // A refused stale import remains active; use a separate installation for a successful current restore.
 await target.close();
 const restoredTarget=await installation();t.after(()=>restoredTarget.close());await restore(restoredTarget,after);
 const restored=(await restoredTarget.api('/api/barrow/applications')).applications.find(v=>v.id===row.id);assert.deepEqual(restored.documents,mine.documents);assert.match(restored.documentLabels,/Not malware-screened/);
 for(const document of restored.documents){const held=await restoredTarget.api(document.path,undefined,{status:503});assert.equal(held.error.code,'APPLICATION_DOCUMENTS_UNAVAILABLE');}
 for(const content of [pdf.contentBase64,Buffer.from(pdf.contentBase64,'base64').toString()])assert.equal(JSON.stringify(h.mail.requests).includes(content),false);
 assert.ok(JSON.stringify(await h.api('/api/barrow/audit?search=application')).includes('application.approved'));
 await h.configure({MAIL_API_KEY:''});await h.api('/api/barrow/applications',{...input,formToken:form.formToken},{as:'',status:503});
});

test('company buyers: native invitations, scoped purchasing approval, finance, shared lists, exact recipients and one-user erasure',async t=>{
 const pier=await installation({pier:true});t.after(()=>pier.close());const products=await stock(pier,'100');
 const h=await installation({https:true,bindings:{PIER_ORIGIN:pier.origin,PIER_SESSION:pier.cookie,MAIL_EVENT_TENANT:'synthetic-barrow-1',MAIL_WEBHOOK_SECRET:'whsec_'+Buffer.from('synthetic-barrow-2').toString('base64')}});t.after(()=>h.close());
 let cedar=await h.command('account.save',{id:'cedar',value:{...accountValue(products.customer.id),minimumCents:0,prices:[{sku:'OAT-1',unitCents:40000,minQty:1}]}});
 await h.command('account.save',{id:'other',value:{...accountValue('synthetic-barrow-3','other@example.test'),name:'Harbour Provisions'}});
 const admin={as:await h.signIn('buyer@example.test')},foreign={as:await h.signIn('other@example.test')};
 const identity=await h.api('/api/barrow/state',undefined,admin);assert.equal(identity.actor.company.accountId,'cedar');assert.ok(identity.actor.company.rights.includes('administrator'));assert.equal(identity.actor.company.perOrderLimitCents,null);
 const place=await h.command('location.save',{accountId:'cedar',kind:'ship-to',value:{name:'Downtown',line1:'101 Main Street',city:'Columbia',state:'SC',zip:'29201'}},admin);
 const north=await h.command('location.save',{accountId:'cedar',kind:'ship-to',value:{name:'North store',line1:'202 Main Street',city:'Columbia',state:'SC',zip:'29201'}},admin);
 const {token:agentToken}=await h.api('/api/barrow/agent-token',{}),agent={as:'',headers:{authorization:`Bearer ${agentToken}`}};
 const policy=(rights,extra={})=>({rights,locations:'all',perOrderLimitCents:null,approvalLimitCents:null,...extra});
 const request=async(email,name,rights,extra={})=>h.command('company.invite',{accountId:'cedar',email,name,policy:policy(rights,extra),reason:'Administrator assigned explicit company purchasing rights.'},admin);
 const companyToken=email=>{
  const message=h.mail.requests.findLast(row=>row.message.subject==='Your company buyer invitation'&&row.message.to.includes(email)).message;
  const link=new URL(message.text.match(/https?:\/\/[^\s<>]+\/app\?[^\s<>]+/)[0]);
  return {invitationId:link.searchParams.get('companyInvitation'),token:link.searchParams.get('companyToken')};
 };
 const purchaserRequest=await request('purchaser@example.test','Limited Purchaser',['purchaser'],{locations:[place.id],perOrderLimitCents:60000,approvalLimitCents:0,locationLimits:{[place.id]:{perOrderLimitCents:50000}}});
 const pending=companyToken('purchaser@example.test'),purchaser={as:await h.signIn('purchaser@example.test','existing')};
 assert.equal((await h.api('/api/barrow/state',undefined,purchaser)).accounts.length,0);
 await h.command('company.accept',pending,{...foreign,status:404});
 await h.db.prepare('UPDATE bw_company_invites SET expires_at=? WHERE id=?').bind(Date.now()-1,pending.invitationId).run();
 await h.command('company.accept',pending,{...purchaser,status:409});
 await request('purchaser@example.test','Limited Purchaser',['purchaser'],{locations:[place.id],perOrderLimitCents:60000,approvalLimitCents:0,locationLimits:{[place.id]:{perOrderLimitCents:50000}}});
 await h.command('company.accept',pending,{...purchaser,status:409});
 await h.command('company.accept',companyToken('purchaser@example.test'),purchaser);
 await h.command('company.accept',companyToken('purchaser@example.test'),{...purchaser,status:409});
 await request('approver@example.test','Purchase Approver',['approver'],{approvalLimitCents:100000,perOrderLimitCents:0});const approver={as:await h.signIn('approver@example.test','existing')};await h.command('company.accept',companyToken('approver@example.test'),approver);
 await request('finance@example.test','Company Finance',['finance']);const finance={as:await h.signIn('finance@example.test','existing')};await h.command('company.accept',companyToken('finance@example.test'),finance);
 const collision=await request('other@example.test','Another company',['purchaser']);assert.deepEqual(collision,purchaserRequest);
 const supplierCollision=await request('owner@example.test','Supplier identity',['purchaser']);assert.deepEqual(supplierCollision,purchaserRequest);
 const collisions=(await h.api('/api/barrow/company/collisions')).collisions;assert.ok(collisions.some(row=>row.email==='other@example.test'));assert.ok(collisions.some(row=>row.email==='owner@example.test'));
 assert.ok((await h.api('/api/barrow/company/invitations',undefined,foreign)).invitations.some(row=>row.status.includes('another trade account')));
 await h.api('/api/barrow/company/collisions',undefined,{...admin,status:403});
 await h.api('/api/barrow/company/members?accountId=other',undefined,{...admin,status:404});
 await h.command('account.save',{id:'cedar',value:cedar.value,revision:cedar.revision},{...admin,status:403});await h.api('/api/barrow/agent-token',{}, {...admin,status:403});
 const members=()=>h.api('/api/barrow/company/members?accountId=cedar',undefined,admin);
 let roster=await members(),administrator=roster.members.find(m=>m.userId===identity.actor.id);
 await h.command('company.remove',{accountId:'cedar',memberId:administrator.id,revision:administrator.revision,reason:'Must preserve the last administrator.'},{...admin,status:409});
 await h.command('company.update',{accountId:'cedar',memberId:administrator.id,revision:administrator.revision,policy:policy(['finance']),reason:'Must preserve the last administrator.'},{...admin,status:409});
 await h.command('company.invite',{accountId:'cedar',email:'invalid-right@example.test',name:'Invalid supplier grant',policy:policy(['owner']),reason:'Supplier powers must be refused.'},{...admin,status:400});
 const erasureTerms=await h.command('terms.publish',{series:'company',title:'Company terms',body:'Preserve exact accepted commercial terms.'});await h.command('terms.assign',{accountId:'cedar',series:'company',requireAcceptance:false});
 const small=await h.command('order.prepare',{accountId:'cedar',shipToId:place.id,lines:[{sku:'OAT-1',quantity:1}]},purchaser);assert.equal((await h.command('order.submit',{orderId:small.id,termsAcceptance:{version:erasureTerms.version,accepted:true,printedName:'Limited Purchaser'}},purchaser)).status,'submitted');
 await h.command('order.prepare',{accountId:'cedar',shipToId:north.id,lines:[{sku:'OAT-1',quantity:2}]},{...purchaser,status:403});
 await h.command('location.save',{accountId:'cedar',kind:'contact',value:{name:'Unauthorized'}},{...purchaser,status:403});
 let draft=await h.command('order.prepare',{accountId:'cedar',shipToId:place.id,reference:'Company purchase',lines:[{sku:'OAT-1',quantity:2}]},purchaser);assert.equal(draft.totalCents,80000);
 let waiting=await h.command('order.submit',{orderId:draft.id},purchaser);assert.equal(waiting.status,'awaiting-company-approval');assert.equal((await pier.api('/api/pier/state')).orders.length,0);
 await h.command('order.company-approve',{orderId:waiting.id,revision:waiting.revision,reason:'Cannot self-approve.'},{...purchaser,status:403});
 await h.command('order.prepare',{accountId:'cedar',lines:[{sku:'OAT-1',quantity:2}]},{...finance,status:403});
 await h.command('order.company-approve',{orderId:waiting.id,revision:waiting.revision,reason:'Finance cannot approve.'},{...finance,status:403});
 const approvingPerson=(await h.api('/api/barrow/state',undefined,approver)).actor.id;let approverMember=(await members()).members.find(v=>v.userId===approvingPerson);
 const restrictedApprover=await h.command('company.update',{accountId:'cedar',memberId:approverMember.id,revision:approverMember.revision,policy:policy(['approver'],{perOrderLimitCents:0,approvalLimitCents:100000,locationLimits:{[place.id]:{approvalLimitCents:70000}}}),reason:'Apply a lower allowance at Downtown.'},admin);
 await h.command('order.company-approve',{orderId:waiting.id,revision:waiting.revision,reason:'Current location approval limit must apply.'},{...approver,status:403});
 await h.command('company.update',{accountId:'cedar',memberId:approverMember.id,revision:restrictedApprover.revision,policy:policy(['approver'],{perOrderLimitCents:0,approvalLimitCents:100000}),reason:'Administrator explicitly raised the location approval allowance.'},admin);
 await h.command('order.approve',{orderId:waiting.id},{status:409});await h.command('order.company-approve',{orderId:waiting.id,revision:waiting.revision,reason:'An agent cannot approve.'},{...agent,status:403});
 cedar=await h.command('account.save',{id:'cedar',revision:cedar.revision,value:{...cedar.value,prices:[{sku:'OAT-1',unitCents:45000,minQty:1}]}});
 await h.command('order.company-approve',{orderId:waiting.id,revision:waiting.revision,reason:'Must recheck changed prices.'},{...approver,status:409});
 draft=await h.command('order.prepare',{accountId:'cedar',replaces:waiting.id,shipToId:place.id,reference:'Company purchase',lines:[{sku:'OAT-1',quantity:2}]},purchaser);
 waiting=await h.command('order.submit',{orderId:draft.id},purchaser);
 const competing=await h.command('order.prepare',{accountId:'cedar',lines:[{sku:'OAT-1',quantity:100}]});await h.command('order.submit',{orderId:competing.id});await h.command('order.approve',{orderId:competing.id});
 await h.command('order.company-approve',{orderId:waiting.id,revision:waiting.revision,reason:'Must recheck stock.'},{...approver,status:409});
 await h.command('order.cancel',{orderId:competing.id,reason:'Release competing reservation after stock recheck.'});
 const released=await h.command('order.company-approve',{orderId:waiting.id,revision:waiting.revision,reason:'Company approver reviewed exact current price and stock.'},approver);
 const purchaserId=(await h.api('/api/barrow/state',undefined,purchaser)).actor.id,approverId=(await h.api('/api/barrow/state',undefined,approver)).actor.id;
 assert.equal(released.status,'submitted');assert.equal(released.preparedBy,purchaserId);assert.equal(released.companyApprovedBy,approverId);assert.ok(released.companyApprovedAt);
 const approved=await h.command('order.approve',{orderId:released.id});assert.equal(approved.status,'approved');
 assert.equal((await h.request(`/api/barrow/invoices/${approved.id}.csv`,finance)).status,200);
 const statement=await h.api('/api/barrow/statements/cedar',undefined,finance);assert.ok(JSON.stringify(statement).includes(approved.invoice.number));
 assert.equal((await h.request(`/api/barrow/invoices/${approved.id}.csv`,foreign)).status,404);assert.equal((await h.request('/api/barrow/statements/other',finance)).status,404);
 const shared=await h.command('list.save',{accountId:'cedar',name:'Downtown replenishment',shared:true,lines:[{sku:'OAT-1',quantity:'2'}]},purchaser);
 const privateList=await h.command('list.save',{accountId:'cedar',name:'Private planning',lines:[{sku:'OAT-1',quantity:'1'}]},purchaser);
 const visible=(await h.api('/api/barrow/lists?accountId=cedar',undefined,approver)).lists;assert.ok(visible.some(v=>v.id===shared.id));assert.ok(!visible.some(v=>v.id===privateList.id));
 const cart=await h.command('cart.preview',{listId:shared.id,mode:'replace'},approver);assert.equal(cart.totalCents,90000);
 await h.command('list.save',{listId:shared.id,revision:shared.revision,name:'Downtown replenishment reviewed',lines:shared.lines},approver);
 await h.command('cart.preview',{listId:privateList.id,mode:'replace'},{...approver,status:404});await h.api('/api/barrow/lists?accountId=cedar',undefined,{...foreign,status:404});
 const exportData=await h.api('/api/barrow/export.json',undefined,finance);assert.deepEqual(exportData.manifest.accountIds,['cedar']);
 const quote=await h.command('quote.request',{accountId:'cedar',lines:[{sku:'OAT-1',quantity:2}]},purchaser);
 let revision=await h.command('quote.propose',{quoteId:quote.id,revision:quote.revision,validUntil:new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York'}).format(new Date()),lines:[{sku:'OAT-1',quantity:2}]});
 await h.command('quote.message',{quoteId:quote.id,body:'Private margin discussion',internal:true});
 await h.command('quote.message',{quoteId:quote.id,body:'Buyer-visible revision is ready.'});
 for(const who of [admin,purchaser,approver]){const view=await h.api(`/api/barrow/quotes/${quote.id}`,undefined,who);assert.ok(view.thread.some(v=>v.body==='Buyer-visible revision is ready.'));assert.ok(!JSON.stringify(view).includes('Private margin discussion'))}
 await h.api(`/api/barrow/quotes/${quote.id}`,undefined,{...finance,status:404});
 const mailed=h.mail.requests.filter(v=>v.message.subject===`${branding.name} quote ${quote.id}`).flatMap(v=>v.message.to);for(const address of ['buyer@example.test','purchaser@example.test','approver@example.test'])assert.ok(mailed.includes(address),`Missing purchasing recipient ${address}`);assert.ok(!mailed.includes('finance@example.test'));
 const expiry=()=>h.mail.requests.filter(v=>v.message.subject===`${branding.name} quote ${quote.id}`&&v.message.text.includes('expires after today'));assert.deepEqual(expiry().flatMap(v=>v.message.to).sort(),['approver@example.test','buyer@example.test','owner@example.test','purchaser@example.test']);const expiryCount=expiry().length;await h.command('quote-mail.dispatch',{});assert.equal(expiry().length,expiryCount);
 const quotedOrder=await h.command('quote.accept',{quoteId:quote.id,number:1},purchaser);assert.equal(quotedOrder.order.status,'awaiting-company-approval');
 await h.configure({MAIL_API_KEY:''});await h.command('quote.message',{quoteId:quote.id,body:'Queued recipient revocation proof.'});
 const queued=(await h.db.prepare("SELECT id,status FROM bw_quote_mail WHERE quote_id=? AND recipient_id=? AND status='not configured'").bind(quote.id,purchaserId).all()).results;assert.ok(queued.length);
 roster=await members();let purchaserMember=roster.members.find(v=>v.userId===purchaserId);
 await h.command('company.remove',{accountId:'cedar',memberId:purchaserMember.id,revision:purchaserMember.revision,reason:'Purchaser no longer represents this company.'},admin);
 await h.api('/api/barrow/catalogue?accountId=cedar',undefined,{...purchaser,status:404});await h.command('order.company-approve',{orderId:quotedOrder.order.id,revision:quotedOrder.order.revision,reason:'Removed preparer cannot retain authority.'},{...approver,status:404});
 for(const row of queued)assert.equal((await h.db.prepare('SELECT status FROM bw_quote_mail WHERE id=?').bind(row.id).first()).status,'withdrawn');
 await h.configure({MAIL_API_KEY:'synthetic-barrow-1'});
 // A delegate transfer is supplier-owned: the new company's administrator cannot join historical identities.
 roster=await members();const financeMember=roster.members.find(v=>v.email==='finance@example.test');
 await h.command('company.remove',{accountId:'cedar',memberId:financeMember.id,revision:financeMember.revision,reason:'Supplier-reviewed move to the Harbour company.'});
 await h.command('company.invite',{accountId:'other',email:'finance@example.test',name:'Company Finance',policy:policy(['finance']),reason:'Company administrator cannot perform a transfer.'},foreign);
 assert.ok((await h.api('/api/barrow/company/collisions')).collisions.some(v=>v.email==='finance@example.test'&&v.collision_reason.includes('supplier review')));
 await h.command('company.invite',{accountId:'other',email:'finance@example.test',name:'Company Finance',policy:policy(['finance']),reason:'Supplier reviewed the removed prior membership and approved the transfer.'});
 await h.command('company.accept',companyToken('finance@example.test'),finance);assert.deepEqual((await h.api('/api/barrow/state',undefined,finance)).accounts.map(v=>v.id),['other']);
 const before=await archive(h),hold=await h.command('retention.request',{accountId:'cedar',held:true,reason:'Hold user history for review.'});
 purchaserMember=(await members()).members.find(v=>v.userId===purchaserId);
 await h.command('company.erase',{memberId:purchaserMember.id,revision:purchaserMember.revision,confirm:'ERASE',reason:'Owner review blocked by hold.'},{status:409});
 await h.command('retention.request',{accountId:'cedar',held:false,revision:hold.revision,reason:'Owner released history hold.'});
 const erased=await h.command('company.erase',{memberId:purchaserMember.id,revision:purchaserMember.revision,confirm:'ERASE',reason:'Owner reviewed single-user identity erasure.'});assert.equal(erased.userId,purchaserId);
 assert.equal((await h.request('/api/barrow/state',purchaser)).status,401);assert.equal(await h.db.prepare('SELECT id FROM bw_lists WHERE id=?').bind(privateList.id).first(),null);
 const retained=(await h.api('/api/barrow/lists?accountId=cedar',undefined,admin)).lists.find(v=>v.id===shared.id);assert.equal(retained.createdBy,purchaserId);assert.equal(retained.creatorName,'Former company user');assert.equal((await h.api(`/api/barrow/orders/${approved.id}`)).totalCents,90000);
 const after=await archive(h);assert.ok(!JSON.stringify(after).includes('purchaser@example.test'));assert.ok(!JSON.stringify(after).includes('Limited Purchaser'));assert.equal((await h.api(`/api/barrow/orders/${small.id}/confirmations`,undefined,approver)).confirmations[0].snapshot.termsAcceptance.printedName,'Former company user');
 const target=await installation();t.after(()=>target.close());await restore(target,before,{status:400,laterJournal:{sourceIdentity:after[0].sourceIdentity,epoch:after[0].epoch,journal:after[0].journal}});
 const events=(await h.api('/api/barrow/audit?accountId=cedar&limit=200')).events;for(const action of ['company.invitation-requested','company.invitation-accepted','company.rights-changed','company.user-removed','company.user-erased','order.company-approved']){const event=events.find(v=>v.action===action);assert.ok(event,action);assert.ok(event.actorId&&event.createdAt&&event.revision&&event.source&&event.reason);assert.equal(event.actorKind,'human')}await h.api('/api/barrow/audit',undefined,{...finance,status:403});
});

test("Company lifecycle and duplicate review preserve existing identities and order history", async t => {
 await runScenarios(t, [
  ["ACC-004: profile, hold and closure preserve buyer history and refuse new commitments or identity takeover", verifyAccountLifecycle],
  ["ACC-004: duplicate companies require an exact recorded review; imports show duplicates without reassigning history", verifyDuplicateReview],
 ])
})
