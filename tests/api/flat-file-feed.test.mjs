import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,readdir,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {accountValue,archive,installation,restore} from './harness.mjs';
import pier from '../agent-door/pier-edge.mjs';
import {sftpFixture} from './sftp-fixture.mjs';

test('owner tests a pinned merchant SFTP destination through the Worker; wrong host trust, credentials and non-owner calls refuse',async t=>{
 const source=await sftpFixture(t),h=await installation({bindings:{BARROW_SFTP_SECRETS:source.secrets}});t.after(()=>h.close());
 const input={config:source.config,consent:true,reason:'Owner explicitly reviewed this merchant destination and its server host key.'};
 const probe=await h.api('/api/barrow/feeds/probe',input);
 assert.equal(probe.hostKeyVerified,true);assert.equal(source.logins,1);
 assert.equal(probe.directories.find(row=>row.kind==='imports').files.some(row=>row.name==='products.csv'&&!row.directory),true);
 assert.deepEqual(probe.directories.find(row=>row.kind==='exports').files,[]);
 assert.equal(JSON.stringify(probe).includes('synthetic-barrow-2'),false);
 await h.api('/api/barrow/feeds/probe',{...input,consent:false},{status:400});
 const wrong=await h.request('/api/barrow/feeds/probe',{method:'POST',body:{...input,config:{...source.config,hostKey:'SHA256:'+createHash('sha256').update('synthetic-barrow-3').digest('base64').replace(/=+$/,'')}}});assert.equal(wrong.status,502);assert.equal((await wrong.json()).error.code,'SFTP_HOST_KEY');
 await h.configure({BARROW_SFTP_SECRETS:JSON.stringify({'synthetic-barrow-1':{password:'synthetic-barrow-6'}})});
 const refused=await h.request('/api/barrow/feeds/probe',{method:'POST',body:input});assert.equal(refused.status,502);assert.equal((await refused.json()).error.code,'SFTP_FAILED');
 await h.configure({BARROW_SFTP_SECRETS:source.secrets});
 const admin={as:await h.signIn('synthetic-barrow-4@example.test','admin')};await h.api('/api/barrow/feeds/probe',input,{...admin,status:403});
 const {token}=await h.api('/api/barrow/agent-token',{});await h.api('/api/barrow/feeds/probe',input,{as:'',headers:{authorization:`Bearer ${token}`},status:403});
 const missing=await h.request('/api/barrow/feeds/probe',{method:'POST',body:{...input,config:{...source.config,secretId:'synthetic-barrow-5'}}});assert.ok(missing.status>=400);
 assert.equal((await h.api('/api/barrow/audit')).events.filter(row=>row.action==='feed.destination-tested').length,1);
 const demo=await installation({bindings:{RER_DEMO:'1',BARROW_SFTP_SECRETS:source.secrets}});t.after(()=>demo.close());const beforeDemo=source.logins;
 await demo.api('/api/barrow/feeds/probe',input,{status:409});assert.equal(source.logins,beforeDemo);
});

test('nightly SFTP sends scoped approved orders, retries the same file and closes only a matching ERP acknowledgment',async t=>{
 const source=await sftpFixture(t);
 const provider='https://nightly-pier.example.test',session='synthetic-barrow-1';
 const h=await installation({scheduled:true,
  bindings:{BARROW_TEST_CLOCK:'2026-12-02T00:00:00.000Z',BARROW_SFTP_SECRETS:source.secrets,PIER_ORIGIN:provider,PIER_SESSION:session},
  networkEdge:request=>new URL(request.url).origin===provider?pier.fetch(request,{fixture:{cookie:session}}):undefined,
 });
 t.after(()=>h.close());
 const path='/api/barrow/feeds/nightly',read=()=>h.api(path+'?accountId=cedar');
 const exports=join(source.directory,'exports'),acks=join(source.directory,'acknowledgments');
 const files=()=>readdir(exports);
 const stockValues={minimumCents:0,prices:[{sku:'LINEN',unitCents:2400,minQty:1}]};
 await h.command('account.save',{id:'cedar',value:{...accountValue('juniper'),...stockValues,priceDisplay:{confirmation:'retail',orderCsv:'retail'}}});
 await h.command('account.save',{id:'birch',value:{...accountValue('custody-review','birch@example.test'),name:'Birch Market',...stockValues}});
 const place=async(accountId,reference,approve=true)=>{
  const draft=await h.command('order.prepare',{accountId,reference,lines:[{sku:'LINEN',quantity:2}]});
  const submitted=await h.command('order.submit',{orderId:draft.id});
  if(!approve)return submitted;
  const order=await h.command('order.approve',{orderId:draft.id});
  assert.equal(order.status,'approved');return order;
 };
 const historical=await place('cedar','Before nightly setup');
 await h.configure({BARROW_TEST_CLOCK:'2026-12-02T01:00:00.000Z'});
 const layouts=await h.api('/api/barrow/confirmation-layouts');
 const updated=await h.command('confirmation-layout.save',{revision:layouts.revision,name:'ERP order lines',columns:['currency','po','sku','quantity','unit_cents','terms_days']});
 const layout=updated.layouts.at(-1);
 const config={accountId:'cedar',connection:source.config,layoutId:layout.id,hour:2,enabled:true,consent:true,reason:'Owner approves nightly delivery for Cedar.'};
 const bad={...config,consent:false};
 await h.api(path,bad,{status:400});
 const admin=await h.signIn('nightly-admin@example.test','admin');
 const buyer=await h.signIn('buyer@example.test');
 const {token}=await h.api('/api/barrow/agent-token',{});
 for(const as of [admin,buyer]) {
  await h.api(path+'?accountId=cedar',undefined,{as,status:403});
  await h.api(path,config,{as,status:403});
 }
 await h.api(path+'?accountId=cedar',undefined,{as:'',headers:{authorization:'Bearer '+token},status:403});
 const enabled=await h.api(path,config);
 assert.equal(enabled.schedule.nextAt,'2026-12-02T02:00:00.000Z');
 assert.deepEqual(enabled.schedule.layout.columns,layout.columns);
 assert.equal(Object.hasOwn(enabled.schedule.destination,'secretId'),false);
 assert.deepEqual(await files(),[]);
 await h.configure({BARROW_TEST_CLOCK:'2026-12-02T01:30:00.000Z'});
 const cedar=await place('cedar','Nightly Cedar 1'),second=await place('cedar','Nightly Cedar 2');
 const birch=await place('birch','Other account'),submitted=await place('cedar','Awaiting supplier',false);
 const cron=async time=>{
  const response=await h.raw('/cdn-cgi/local/scheduled?cron=0%20*%20*%20*&time='+Date.parse(time));
  assert.equal(response.status,200,await response.text());
 };
 const before=source.logins;
 await cron('2026-12-02T01:00:00.000Z');
 assert.equal(source.logins,before);
 assert.deepEqual(await files(),[]);

 source.denyWrites(true);
 await cron('2026-12-02T02:00:00.000Z');
 let state=await read();
 assert.equal(state.schedule.lastError,'SFTP_FAILED');
 assert.deepEqual(state.awaiting.map(delivery=>delivery.orderId).sort(),[cedar.id,second.id].sort());
 assert.ok(state.awaiting.every(delivery=>delivery.state==='pending'&&!Object.hasOwn(delivery,'bytesBase64')));
 const diagnostics=await h.api('/api/barrow/diagnostics.json');
 assert.deepEqual(diagnostics.nightlyFeeds.map(feed=>[feed.accountId,feed.correlationId,feed.outstanding,feed.error]),
  [['cedar',enabled.schedule.id,2,'SFTP_FAILED']]);
 assert.deepEqual((await h.api('/api/barrow/diagnostics',undefined,{as:admin})).nightlyFeeds,[]);

 assert.deepEqual(await files(),[]);
 source.denyWrites(false);
 await Promise.all([cron('2026-12-02T03:00:00.000Z'),cron('2026-12-02T03:00:00.000Z')]);
 state=await read();
 assert.equal(state.schedule.lastError,null);
 const first=state.awaiting.find(delivery=>delivery.orderId===cedar.id),other=state.awaiting.find(delivery=>delivery.orderId===second.id);
 assert.ok(first&&other);
 assert.deepEqual((await files()).sort(),[first.filename,other.filename].sort());
 assert.ok(state.awaiting.every(delivery=>delivery.state==='sent'));
 assert.deepEqual((await h.api(path+'?accountId=birch')).awaiting,[]);
 const csv=await readFile(join(exports,first.filename),'utf8');
 assert.equal(csv.split(/\r?\n/)[0],'"delivery_identity","native_order","native_order_revision","confirmation_revision","currency","po","sku","quantity","unit_cents","terms_days"');
 assert.match(csv,/"USD","Nightly Cedar 1","LINEN","2","2400","30"/);
 for(const order of [historical,birch,submitted])assert.ok(!csv.includes(order.id));
 assert.ok(csv.includes(cedar.revision));

 const retry={accountId:'cedar',orderId:cedar.id,reason:'ERP pickup left this order without a processed receipt.'};
 await h.api(path+'/retry',retry,{as:buyer,status:403});
 await h.api(path+'/retry',{...retry,accountId:'birch'},{status:404});
 await unlink(join(exports,first.filename));
 const resent=await h.api(path+'/retry',retry);
 assert.deepEqual((await files()).sort(),[first.filename,other.filename].sort());
 assert.equal(await readFile(join(exports,first.filename),'utf8'),csv);
 assert.equal(resent.awaiting.find(delivery=>delivery.orderId===cedar.id).id,first.id);
 assert.equal(resent.awaiting.find(delivery=>delivery.orderId===cedar.id).state,'sent');

 const acknowledgment=delivery=>({identity:delivery.id,orderId:delivery.orderId,orderRevision:delivery.orderRevision,status:'processed'});
 await writeFile(join(acks,first.filename+'.ack.json'),JSON.stringify({...acknowledgment(first),orderRevision:other.orderRevision}));
 await writeFile(join(acks,other.filename+'.ack.csv'),`identity,orderId,orderRevision,status\n${other.id},${other.orderId},${other.orderRevision},processed\n`);
 await unlink(join(exports,first.filename));
 await cron('2026-12-03T02:00:00.000Z');
 state=await read();
 assert.deepEqual(state.processed.map(delivery=>delivery.orderId),[second.id]);
 assert.deepEqual(state.awaiting.map(delivery=>[delivery.orderId,delivery.state,delivery.error]),[[cedar.id,'sent','FEED_ACK_INVALID']]);
 assert.deepEqual(await files(),[other.filename]);
 await unlink(join(acks,first.filename+'.ack.json'));
 await cron('2026-12-04T02:00:00.000Z');
 assert.deepEqual((await read()).awaiting.map(delivery=>[delivery.orderId,delivery.state]),[[cedar.id,'sent']]);
 assert.deepEqual(await files(),[other.filename]);
 await writeFile(join(acks,first.filename+'.ack.json'),JSON.stringify(acknowledgment(first)));
 await cron('2026-12-05T02:00:00.000Z');
 state=await read();
 assert.deepEqual(state.awaiting,[]);
 assert.deepEqual(state.processed.map(delivery=>delivery.orderId).sort(),[cedar.id,second.id].sort());
 await h.api(path+'/retry',retry,{status:404});
 assert.equal((await h.api('/api/barrow/orders/'+cedar.id)).revision,cedar.revision);

 const events=(await h.api('/api/barrow/audit?accountId=cedar')).events;
 assert.ok(events.some(event=>event.action==='feed.nightly-enabled'&&event.actorKind==='human'&&event.revision===enabled.schedule.revision));
 assert.ok(events.some(event=>event.action==='feed.nightly-retry'&&event.actorKind==='human'&&event.orderId===cedar.id));
 assert.ok(events.some(event=>event.action==='feed.nightly-reconciled'&&event.actorId==='system:nightly-feeds'&&event.orderId===cedar.id&&event.revision===cedar.revision));

 const restored=await installation({bindings:{BARROW_SFTP_SECRETS:source.secrets}});t.after(()=>restored.close());
 const exported=await archive(h);
 await restore(restored,exported);
 const restoredState=await restored.api(path+'?accountId=cedar');
 assert.equal(restoredState.schedule.enabled,false);
 assert.deepEqual(restoredState.processed.map(delivery=>delivery.id).sort(),state.processed.map(delivery=>delivery.id).sort());
 const deliveryRows=parts=>parts.flatMap(part=>part.items??[]).filter(item=>item.table==='bw_nightly_deliveries').map(item=>item.row);
 assert.equal(deliveryRows(exported).length,2);
 assert.deepEqual(deliveryRows(await archive(restored)),deliveryRows(exported));
 await h.api(path,{accountId:'cedar',revision:state.schedule.revision,hour:2,enabled:false,reason:'Owner pauses nightly order delivery.'});
 const logins=source.logins;
 await cron('2026-12-06T02:00:00.000Z');
 assert.equal(source.logins,logins);

 await h.configure({BARROW_TEST_CLOCK:'2026-12-07T01:00:00.000Z'});
 await h.api(path,{...config,accountId:'birch',reason:'Owner approves nightly delivery for Birch.'});
 await h.configure({BARROW_TEST_CLOCK:'2026-12-07T01:30:00.000Z'});
 const later=await place('birch','After legacy candidates');
 const statements=[];
 for(let i=1;i<=10;i++) {
  const id='ORD-000'+i;
  // Old records with an acceptance snapshot but no provable supplier approval are ineligible.
  statements.push(h.db.prepare("INSERT INTO bw_orders(id,account_id,revision,value_json) SELECT ?,account_id,revision,json_set(value_json,'$.id',?) FROM bw_orders WHERE id=?").bind(id,id,later.id));
  statements.push(h.db.prepare("INSERT INTO bw_confirmations(order_id,number,stage,created_at,value_json) SELECT ?,number,stage,created_at,json_set(value_json,'$.id',?) FROM bw_confirmations WHERE order_id=? AND stage='accepted'").bind(id,id,later.id));
 }
 await h.db.batch(statements);
 await cron('2026-12-07T02:00:00.000Z');
 const birchState=()=>h.api(path+'?accountId=birch');
 assert.equal((await birchState()).schedule.nextAt,'2026-12-07T03:00:00.000Z');
 assert.deepEqual((await birchState()).awaiting,[]);
 await cron('2026-12-07T03:00:00.000Z');
 assert.deepEqual((await birchState()).awaiting.map(item=>[item.orderId,item.state]),[[later.id,'sent']]);
 assert.equal((await birchState()).schedule.nextAt,'2026-12-08T02:00:00.000Z');
});
