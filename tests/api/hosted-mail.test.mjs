import test from 'node:test';
import { runScenarios } from './scenarios.mjs';
import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {accountValue,activateStaff,archive,installation,restore} from './harness.mjs';
import {invoiceDeliveryFixture} from './invoice-delivery-fixture.mjs';
import {readPdf} from './invoice-documents.mjs';

async function verifyInvoiceDelivery(t) {
 const {h,account,buyer,shipTo,order,seedOrder,invite} = await invoiceDeliveryFixture(t);
 const email = 'invoice-finance@example.test';
 const recipient = await invite(email,['finance'],[shipTo.id]);
 const purchaser = await invite('invoice-purchaser@example.test',['purchaser']);
 const otherLocation = await h.command('location.save',{accountId:account.id,kind:'ship-to',value:{name:'Other warehouse',line1:'202 Other Street',city:'New York',state:'NY',zip:'10004'}});
 const wrongLocation = await invite('invoice-other-location@example.test',['finance'],[otherLocation.id]);
 const other = await h.command('account.save',{id:'other',value:{...accountValue('other-pier','invoice-other-company@example.test'),name:'Another company'}});
 const foreign = {as:await h.signIn(other.value.email)};
 const foreignId = (await h.api('/api/barrow/state',undefined,foreign)).actor.company.id;
 const grant = {role:'finance',accounts:[account.id],warehouses:[],reports:[],discountLimitCents:0,stockExceptionLimitCents:0};
 const finance = (await activateStaff(h,'invoice-staff@example.test',grant)).who;
 const outOfScope = (await activateStaff(h,'invoice-other-staff@example.test',{...grant,accounts:[other.id]})).who;
 const operations = (await activateStaff(h,'invoice-operations@example.test',{...grant,role:'operations'})).who;
 const path = `/api/barrow/invoices/${order.id}/delivery`;
 const state = (endpoint=path,who=finance) => h.api(endpoint,undefined,who);
 const initial = await state();
 assert.equal(initial.canSend,true);
 assert.equal(initial.mailMode,'provider');
 assert.deepEqual(initial.contacts.map(contact=>contact.email).sort(),[account.value.email,email].sort());
 assert.deepEqual(initial.receipts,[]);
 const contact = initial.contacts.find(row=>row.email===email);
 const payload = {orderId:order.id,recipientId:contact.id};
 const invoiceEmails = () => h.mail.requests.filter(row=>row.message.subject==='Your Barrow invoice is ready');
 const send = (data=payload,who=finance) => h.command('invoice.send',data,who);
 for (const [who,status] of [[buyer,403],[operations,403],[outOfScope,404]]) {
  await state(path,{...who,status});
  await send(payload,{...who,status});
 }
 for (const invalid of [foreignId,purchaser.result.id,wrongLocation.result.id]) {
  assert.ok(invalid);
  await send({...payload,recipientId:invalid},{...finance,status:404});
 }
 const draft = await seedOrder('draft-invoice','draft');
 await send({...payload,orderId:draft.id},{status:409});
 await h.configure({MAIL_PROVIDER:'none'});
 assert.equal((await state()).mailMode,'unavailable');
 assert.equal((await send(payload,{...finance,status:503})).error.code,'MAIL_UNAVAILABLE');
 assert.deepEqual((await state()).receipts,[]);
 await h.configure({MAIL_PROVIDER:'resend'});
 assert.equal(invoiceEmails().length,0);

 const [first,second] = await Promise.all([send(),send()]);
 for (const receipt of [first,second]) {
  assert.equal(receipt.id,contact.deliveryId);
  assert.ok(['accepted','unconfirmed'].includes(receipt.status));
 }
 const replay = await send();
 assert.equal(replay.status,'accepted');
 assert.deepEqual((await state()).receipts,[replay]);
 const [mail] = invoiceEmails();
 assert.equal(invoiceEmails().length,1);
 assert.deepEqual(mail.message.to,[email]);
 assert.equal(mail.key,contact.deliveryId);
 assert.equal(h.mail.deliveries.filter(row=>row.key===contact.deliveryId).length,1);
 for (const format of ['pdf','csv']) {
  const link = new URL(mail.message.text.match(new RegExp(`${format.toUpperCase()}: (\\S+)`))[1]);
  assert.equal(link.href,`${h.origin}/api/barrow/invoices/${order.id}.${format}`);
  assert.ok(mail.message.html.includes(link.href));
  const response = await h.request(link.pathname,recipient.who);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const document = format==='pdf' ? (await readPdf(Buffer.from(await response.arrayBuffer()))).text : await response.text();
  assert.ok(document.includes(order.invoice.number));
  for (const [who,status] of [[foreign,404],[purchaser.who,403],[wrongLocation.who,403],[{as:''},401]]) {
   assert.equal((await h.request(link.pathname,who)).status,status);
  }
 }
 assert.deepEqual((await h.api('/api/barrow/orders/'+order.id)).invoice,order.invoice);
 assert.equal((await h.api('/api/barrow/orders/'+order.id)).revision,order.revision);
 const audit = await h.api('/api/barrow/audit?orderId='+order.id,undefined,finance);
 assert.deepEqual(audit.events.map(event=>event.action),['invoice.delivery-result','invoice.delivery-started']);
 assert.ok(audit.events.every(event=>event.actorKind==='human' && event.revision===order.revision && event.source==='invoice.send'));
 assert.ok(!JSON.stringify(audit).includes(email));

 const failed = await seedOrder('rejected-invoice');
 h.mail.reject = true;
 const rejected = await send({...payload,orderId:failed.id});
 assert.equal(rejected.status,'rejected');
 assert.deepEqual(await send({...payload,orderId:failed.id}),rejected);
 assert.equal(invoiceEmails().length,2);
 h.mail.reject = false;

 const local = await seedOrder('local-invoice');
 const localPath = `/api/barrow/invoices/${local.id}/delivery`;
 const sendLocal = () => send({...payload,orderId:local.id});
 await h.configure({MAIL_PROVIDER:'development',AUTH_LOCAL:'true'});
 assert.equal((await state(localPath)).mailMode,'development');
 const development = await sendLocal();
 assert.equal(development.status,'development');
 assert.deepEqual(await sendLocal(),development);
 assert.deepEqual((await state(localPath)).receipts,[development]);
 assert.equal(invoiceEmails().length,2);
 await h.configure({MAIL_PROVIDER:'resend'});
 const enabled = await sendLocal();
 assert.equal(enabled.status,'accepted');
 assert.deepEqual(await sendLocal(),enabled);
 assert.equal(invoiceEmails().length,3);

 const uncertain = await seedOrder('uncertain-invoice');
 h.mail.afterSend = async () => { throw new Error('Simulated loss of the provider response after acceptance'); };
 const sendUncertain = () => send({...payload,orderId:uncertain.id});
 const lost = await sendUncertain();
 h.mail.afterSend = undefined;
 assert.equal(lost.status,'uncertain');
 assert.deepEqual(await sendUncertain(),lost);
 assert.equal(invoiceEmails().length,4);
 assert.equal(h.mail.deliveries.filter(row=>row.key===lost.id).length,1);

 await h.command('company.remove',{accountId:account.id,memberId:recipient.result.id,revision:recipient.result.revision,reason:'Finance contact left the company.'});
 await send(payload,{...finance,status:404});
 const afterRemoval = await state();
 assert.ok(!afterRemoval.contacts.some(row=>row.id===contact.id));
 assert.deepEqual(afterRemoval.receipts,[replay]);
 assert.equal(invoiceEmails().length,4);

 const target = await installation();
 t.after(() => target.close());
 await restore(target,await archive(h));
 for (const endpoint of [path,localPath,`/api/barrow/invoices/${uncertain.id}/delivery`]) {
  assert.deepEqual((await target.api(endpoint)).receipts,(await state(endpoint)).receipts);
 }
 const invoiceAudit = async installation => (await installation.api('/api/barrow/audit?orderId='+order.id)).events
  .map(({id,action,actorId,source,revision,createdAt,reason}) => ({id,action,actorId,source,revision,createdAt,reason}));
 assert.deepEqual(await invoiceAudit(target),await invoiceAudit(h));
 assert.equal(target.mail.requests.length,0);
}

test('hosted invitations confirm native purchasing identity through the relay and after switching to a direct provider',async t=>{
 const messages=[];
 const h=await installation({bindings:{MAIL_PROVIDER:'rer',MAIL_RELAY_URL:'https://relay.example.test/mail',MAIL_API_KEY:'synthetic-barrow-20'},networkEdge:async request=>{
  if(request.url!=='https://relay.example.test/mail')return;
  assert.equal(request.method,'POST');
  assert.equal(request.headers.get('authorization'),'Bearer synthetic-barrow-20');
  messages.push(await request.json());
  return Response.json({messageId:'<synthetic-barrow-20@relay.example.test>'},{status:202});
 }});t.after(()=>h.close());
 const invitation=await h.request('/auth/invite',{method:'POST',body:{email:'cedar@example.test',displayName:'Cedar buyer',role:'member',returnTo:'/app'}});
 assert.equal(invitation.status,202);
 assert.equal(messages.length,1);
 assert.equal(messages[0].to,'cedar@example.test');
 const link=new URL(messages[0].text.match(/https?:\/\/[^\s<>]+\/auth\/confirm\?token=[^\s<>]+/)[0]);
 const confirmed=await h.request('/auth/confirm',{method:'POST',as:'',body:{token:link.searchParams.get('token')}});
 assert.equal(confirmed.status,303);
 const as=confirmed.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
 const state=await h.api('/api/barrow/state',undefined,{as});
 assert.equal(state.actor.email,'cedar@example.test');
 assert.equal(state.actor.role,'member');

 // Keep the relay URL while switching this installation to its direct provider.
 await h.configure({MAIL_PROVIDER:'resend'});
 {
  const as=await h.signIn('direct@example.test');
  assert.equal(h.mail.requests.length,1);
  assert.equal((await h.api('/api/barrow/state',undefined,{as})).actor.email,'direct@example.test');
 }
});

async function verifyMailOff(t) {
 const h=await installation({https:true,bindings:{
  AUTH_LOCAL:'false',MAIL_PROVIDER:'none',MAIL_FROM:'',MAIL_API_KEY:'',
  RER_DEPLOY_FINGERPRINT:'synthetic-deployment',RER_VERSION:{id:randomUUID()},
  INSTALLATION_KEY:randomBytes(32).toString('hex'),
 }});
 t.after(()=>h.close());
 const dependency=await h.request('/.well-known/rer-dependencies',{as:''});
 assert.equal(dependency.status,200);
 const metadata=await dependency.json();
 assert.equal(metadata.origin,h.origin);
 assert.equal(metadata.claim,false);
 const jwks=await h.request(new URL(metadata.jwks_uri).pathname,{as:''});
 assert.equal(jwks.status,200);
 const {keys}=await jwks.json();
 assert.equal(keys.length,1);
 assert.equal(keys[0].kty,'EC');
 assert.equal(Object.hasOwn(keys[0],'d'),false);
 const proof=await h.request('/auth/rer-mail-proof',{method:'HEAD',as:''});
 assert.equal(proof.status,200);
 assert.equal(proof.headers.get('rer-mail-proof'),'rer-mail-proof/1');
 assert.equal(proof.headers.get('rer-mail-proof-availability'),'none');
 const unsigned=await h.request('/auth/rer-mail-proof',{method:'POST',as:'',body:{}});
 assert.equal(unsigned.status,403);
 assert.equal((await unsigned.json()).error,'invalid_mail_proof');
 const page=await h.request('/signin',{as:''});
 assert.equal(page.status,200);
 assert.doesNotMatch(await page.text(),/action="\/auth\/magic-link"/);
 const refused=await h.request('/auth/magic-link',{method:'POST',as:'',body:{email:'owner@example.test'}});
 assert.equal(refused.status,503);
 assert.equal((await refused.json()).error,'mail_unavailable');
 const invitation=await h.request('/auth/invite',{method:'POST',body:{email:'buyer@example.test',displayName:'Buyer',role:'member',returnTo:'/app'}});
 assert.equal(invitation.status,503);
 assert.equal((await invitation.json()).error,'mail_unavailable');
 assert.equal(h.mail.requests.length,0);

 // Stand in for the Cloudflare D1 write that rer signin makes using the deployer's token.
 const token=randomBytes(32).toString('base64url'), now=Date.now();
 const hash=createHash('sha256').update('owner-signin\0'+token).digest('hex');
 const grant=await h.db.prepare(`INSERT INTO oa_owner_signins(id,token_hash,operator_id,operator_version,created_at,expires_at)
   SELECT ?,?,id,version,?,? FROM oa_operators WHERE role='owner' AND status='active'`)
  .bind(randomUUID(),hash,now,now+60_000).run();
 assert.equal(grant.meta.changes,1);
 assert.equal((await h.request('/auth/owner-signin?token='+token,{as:''})).status,200);
 const confirm={method:'POST',as:'',body:{token}};
 const signedIn=await h.request('/auth/owner-signin',confirm);
 assert.equal(signedIn.status,303);
 const as=signedIn.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
 assert.equal((await h.api('/api/barrow/state',undefined,{as})).actor.role,'owner');
 assert.equal((await h.request('/auth/owner-signin',confirm)).status,400);
}

test('Hosted invoice mail respects delivery and disabled mail settings', async t => {
 await runScenarios(t, [
  ['supplier finance sends one issued invoice email across concurrent requests and replay', verifyInvoiceDelivery],
  ['mail-off hosted installation refuses email and accepts a one-use owner sign-in', verifyMailOff],
 ]);
});
