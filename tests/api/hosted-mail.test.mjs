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
 const h=await installation({https:true,bindings:{AUTH_LOCAL:'false',MAIL_PROVIDER:'none',MAIL_FROM:'',MAIL_API_KEY:''}});
 t.after(()=>h.close());
 const page=await h.request('/signin',{as:''});
 assert.equal(page.status,200);
 assert.doesNotMatch(await page.text(),/action="\/auth\/magic-link"/);
 for (const path of ['/auth/magic-link','/auth/owner-magic-link']) {
  const refused=await h.request(path,{method:'POST',as:'',body:{email:'owner@example.test'}});
  assert.equal(refused.status,503,path);
  assert.equal((await refused.json()).error,'mail_unavailable',path);
 }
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

async function verifyManualInvitation(t) {
 const h=await installation({https:true,bindings:{AUTH_LOCAL:'false',MAIL_PROVIDER:'none',MAIL_FROM:'',MAIL_API_KEY:''}});
 t.after(()=>h.close());
 const invite=(email,role='member',as=h.cookie)=>h.request('/auth/invite',{
  method:'POST',as,body:{email,displayName:'Hosted invitee',role,returnTo:'/app'},
 });
 async function acceptManualInvitation(email,role) {
  const invitation=await invite(email,role);
  assert.equal(invitation.status,202);
  assert.equal(invitation.headers.get('cache-control'),'no-store');
  const {status,delivery,inviteUrl,expiresAt}=await invitation.json();
  assert.equal(status,'accepted');
  assert.equal(delivery,'failed');
  assert.ok(Number.isSafeInteger(expiresAt) && expiresAt>Date.now(),'The invitation has a future expiration');
  assert.ok(URL.canParse(inviteUrl),'The owner receives a confirmation URL');
  const link=new URL(inviteUrl);
  assert.ok(link.origin===h.origin && link.pathname==='/auth/confirm','The invitation points to this installation');
  const token=link.searchParams.get('token');
  assert.ok(token,'The confirmation URL contains a credential');
  const preview=await h.request(link.pathname+link.search,{as:''});
  assert.equal(preview.status,200);
  assert.equal(preview.headers.has('set-cookie'),false);
  const confirm={method:'POST',as:'',body:{token}};
  const accepted=await h.request('/auth/confirm',confirm);
  assert.equal(accepted.status,303);
  assert.ok(accepted.headers.get('location')==='/app','Confirmation returns to the requested app path');
  const as=accepted.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
  assert.ok(as,'Confirmation creates a session');
  const {actor}=await h.api('/api/barrow/state',undefined,{as});
  assert.equal(actor.email,email);
  assert.equal(actor.role,role);
  const replay=await h.request('/auth/confirm',confirm);
  assert.equal(replay.status,400);
  assert.equal(replay.headers.has('set-cookie'),false);
  return as;
 }
 const admin=await acceptManualInvitation('manual-admin@example.test','admin');
 const member=await acceptManualInvitation('manual-buyer@example.test','member');
 const target='manual-refused@example.test';
 for (const [as,status,error] of [['',401,'unauthenticated'],[member,403,'forbidden'],[admin,503,'mail_unavailable']]) {
  const refused=await invite(target,'member',as);
  assert.equal(refused.status,status);
  assert.equal(refused.headers.has('set-cookie'),false);
  assert.equal(refused.headers.has('location'),false);
  const body=await refused.json();
  assert.ok(Object.keys(body).length===1 && body.error===error,'The refusal returns only the expected error');
 }
 const tokens=await h.db.prepare(`SELECT COUNT(*) AS issued, COUNT(t.revoked_at) AS revoked
  FROM oa_tokens t JOIN oa_operators o ON o.id=t.operator_id WHERE o.email=? AND t.kind='invite'`).bind(target).first();
 assert.deepEqual(tokens,{issued:1,revoked:1});
 assert.equal(h.mail.requests.length,0);
 assert.equal(h.mail.deliveries.length,0);
}

test('Hosted invoice mail respects delivery and disabled mail settings', async t => {
 await runScenarios(t, [
  ['supplier finance sends one issued invoice email across concurrent requests and replay', verifyInvoiceDelivery],
  ['mail-off hosted installation refuses magic links and accepts a one-use owner sign-in', verifyMailOff],
  ['mail-off hosted installation returns a one-use manual invitation only to its owner', verifyManualInvitation],
 ]);
});
