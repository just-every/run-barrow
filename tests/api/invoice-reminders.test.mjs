import test from 'node:test';
import assert from 'node:assert/strict';
import { accountValue, activateStaff, archive, installation, restore } from './harness.mjs';
import { cardEdge } from './card-fixture.mjs';

test('PAY-009: invoice aging schedules one consented outbox reminder and stops for a promise, a payment or withdrawn consent', async t => {
 const edge = cardEdge(), clock = '2031-11-02T15:00:00Z';
 const h = await installation({ networkEdge: edge.networkEdge, bindings: {
  BARROW_TEST_CLOCK: clock, CARD_WEBHOOK_ORIGIN: 'https://synthetic-barrow.example.test',
 } });
 t.after(() => h.close());
 const email = 'billing@example.test';
 await h.command('account.save', { id:'cedar', value:{ ...accountValue('cedar-pier-fixture', email), state:'NY' } });
 await h.command('account.save', { id:'wren', value:{ ...accountValue('wren-pier-fixture', 'wren@example.test'), name:'Wren Market' } });
 const buyer = { as:await h.signIn(email) }, other = { as:await h.signIn('wren@example.test') };
 const policy = {role:'finance',accounts:['cedar'],warehouses:[],reports:['finance'],discountLimitCents:0,stockExceptionLimitCents:0};
 const {who:finance,id:financeId} = await activateStaff(h, 'collections@example.test', policy);
 const {who:foreign} = await activateStaff(h, 'other-finance@example.test', {...policy, accounts:['wren']});
 await h.command('card.connect', {secretKey:'synthetic-barrow-1',consent:true,reason:'Reviewed sandbox card processing.',surchargeBps:0,allowedStates:['NY']});

 // Historical invoices are fixtures. Payment, consent and collection changes use public commands.
 async function invoice(label, dueAt = '2031-10-15', accountId = 'cedar') {
  const id = 'ORD-' + label;
  const value = {
   id, accountId, customerName:accountId, reference:label, status:'approved', totalCents:13000,
   currency:'USD', lines:[{sku:'OAT-1',name:'Oats',itemId:'item-oat',quantity:2,unitCents:6500,minQty:2}],
   termsDays:30, pierOrderId:'pier-' + id, invoice:{number:'INV-' + label,issuedAt:'2031-09-15',dueAt},
  };
  await h.db.prepare('INSERT INTO bw_orders VALUES(?,?,?,?)').bind(id, accountId, JSON.stringify(value), 'revision-' + label).run();
  return id;
 }
 const [eligible, promised, paid, captured, notDue, otherInvoice, restoredInvoice, hostedInvoice] = await Promise.all([
  invoice('eligible'), invoice('promised'), invoice('paid'), invoice('captured'), invoice('due-today', '2031-11-02'),
  invoice('other', '2031-10-15', 'wren'), invoice('pending-at-restore'), invoice('hosted'),
 ]);
 const reportPath = '/api/barrow/reports/finance?accountId=cedar', readReport = () => h.api(reportPath, undefined, finance);
 const contacts = '/api/barrow/invoice-reminder-contacts?accountId=cedar';
 const preferences = '/api/barrow/invoice-reminder-preference?accountId=cedar';
 const row = orderId => aging.rows.find(item => item.orderId === orderId);
 const aging = await readReport();
 assert.equal(row(eligible).outstandingCents, 13000);
 assert.equal(row(notDue).bucket, 'current');
 assert.equal(row(otherInvoice), undefined);
 const promisesPath = '/api/barrow/payment-promises?accountId=cedar';
 const buyerId = (await h.api(promisesPath, undefined, finance)).invoices.find(item => item.orderId === eligible).buyers[0].id;
 const sendOn = '2031-11-03';
 const payload = orderId => ({accountId:'cedar',orderId,sourceRevision:row(orderId).sourceRevision,contactId:buyerId,sendOn});
 const schedule = (orderId, extra = {}, who = finance) => h.command('invoice-reminder.schedule', {...payload(orderId), ...extra}, who);
 const consent = (enabled, who = buyer) => h.command('invoice-reminder.consent', {accountId:'cedar', enabled}, who);

 assert.deepEqual(await h.api(contacts, undefined, finance), []);
 assert.deepEqual(await h.api(preferences, undefined, buyer), {enabled:false,email});
 await schedule(eligible, {}, {...finance,status:409});
 await schedule(eligible, {}, {...buyer,status:403});
 await schedule(eligible, {}, {...foreign,status:404});
 await h.api(contacts, undefined, {...foreign,status:404});
 await consent(true, {...other,status:404});
 await consent(true, {...finance,status:403});
 assert.equal((await consent(true)).enabled, true);
 assert.deepEqual((await h.api(contacts, undefined, finance)).map(contact => contact.id), [buyerId]);
 assert.deepEqual((await h.api(contacts + '&orderId=' + eligible, undefined, finance)).map(contact => contact.id), [buyerId]);
 assert.deepEqual(await h.api(contacts + '&orderId=' + otherInvoice, undefined, finance), []);
 await schedule(notDue, {}, {...finance,status:409});
 await schedule(eligible, {sourceRevision:'stale'}, {...finance,status:409});
 await h.command('invoice-reminder.schedule', {...payload(eligible), orderId:otherInvoice}, {...finance,status:404});
 const scheduled = await schedule(eligible);
 assert.deepEqual(await schedule(eligible), scheduled);
 await schedule(promised);
 await schedule(paid);
 await schedule(captured);
 await schedule(hostedInvoice, {sendOn:'2031-11-04'});
 await schedule(restoredInvoice, {sendOn:'2031-11-05'});
 const taskFor = async orderId => (await h.api('/api/barrow/followups?view=all', undefined, finance)).tasks.find(task => task.sourceId === orderId && task.kind === 'invoice-reminder');
 assert.equal((await taskFor(eligible)).ownerId, financeId);
 assert.equal((await taskFor(eligible)).nextContactDate, sendOn);

 await h.command('promise.record', {
  ...payload(promised), buyerId, revision:null, amountCents:13000, currency:'USD', dueDate:'2031-11-08',
  reason:'Billing contact committed the remaining balance.',
 }, finance);
 async function capture(orderId) {
  let payment = await h.command('card.prepare', {orderId}, buyer);
  edge.complete(payment);
  payment = await h.command('card.refresh', {paymentId:payment.id}, buyer);
  payment = await h.command('card.authorize', {paymentId:payment.id,consent:true,amountCents:payment.amountCents,surchargeCents:payment.surchargeCents}, buyer);
  return h.command('card.capture', {paymentId:payment.id,reason:'Finance confirms the full card capture.'});
 }
 const payment = await capture(paid);
 await h.command('card.allocate', {orderId:paid,paymentId:payment.id,amountCents:13000,reason:'Apply verified card principal to this invoice.'});
 await capture(captured);
 // A new opt-in authorizes future schedules. It cannot revive previously reviewed consent.
 const {who:secondContact} = await activateBillingContact(h, 'assistant-billing@example.test');
 await h.command('invoice-reminder.consent', {accountId:'cedar',enabled:true}, secondContact);
 const secondId = (await h.api(contacts, undefined, finance)).find(contact => contact.email === 'assistant-billing@example.test').id;
 const revoked = await invoice('revoked-contact');
 const revokedRow = (await readReport()).rows.find(item => item.orderId === revoked);
 await h.command('invoice-reminder.schedule', {accountId:'cedar',orderId:revoked,sourceRevision:revokedRow.sourceRevision,contactId:secondId,sendOn}, finance);
 await h.command('invoice-reminder.consent', {accountId:'cedar',enabled:false}, secondContact);
 await h.command('invoice-reminder.consent', {accountId:'cedar',enabled:true}, secondContact);

 const outbox = async app => (await app.db.prepare('SELECT message FROM rer_mail_development_outbox ORDER BY sequence').all()).results.map(item => JSON.parse(item.message));
 const runCron = async app => (await app.mf.getWorker()).scheduled();
 const requests = h.mail.requests.length;
 await h.configure({BARROW_TEST_CLOCK:'2031-11-03T04:59:59Z',MAIL_PROVIDER:'development'});
 await runCron(h);
 assert.deepEqual(await outbox(h), [], 'The send date starts at supplier midnight.');
 await h.configure({BARROW_TEST_CLOCK:'2031-11-03T05:00:00Z'});
 await h.db.exec("CREATE TRIGGER fail_reminder_outbox BEFORE INSERT ON rer_mail_development_outbox BEGIN SELECT RAISE(ABORT, 'test write failure'); END");
 await runCron(h);
 assert.deepEqual(await outbox(h), []);
 assert.equal((await readReport()).reminders.find(item => item.orderId === eligible).status, 'scheduled');
 assert.ok(!(await h.api('/api/barrow/audit?orderId=' + eligible)).events.some(event => event.action === 'invoice-reminder.local'));
 await h.db.exec('DROP TRIGGER fail_reminder_outbox');
 await Promise.all([runCron(h),runCron(h)]);
 await runCron(h);
 const messages = await outbox(h);
 assert.deepEqual(messages.map(message => [message.deliveryId,message.to]), [[`invoice-reminder:${eligible}`,[email]]]);
 assert.match(messages[0].text,/USD\s130\.00/);
 assert.equal(h.mail.requests.length, requests, 'Local outbox uses no external transport.');
 const reminders = new Map((await readReport()).reminders.map(item => [item.orderId,item]));
 assert.equal(reminders.get(eligible).status, 'local');
 assert.equal(reminders.get(promised).status, 'stopped');
 assert.match(reminders.get(promised).reason,/promise/i);
 assert.equal(reminders.get(paid).status, 'stopped');
 assert.match(reminders.get(paid).reason,/verified allocations/i);
 assert.equal(reminders.get(captured).status, 'stopped');
 assert.match(reminders.get(captured).reason,/changed after scheduling/i);
 assert.equal(reminders.get(revoked).status, 'stopped');
 assert.match(reminders.get(revoked).reason,/consent/i);
 assert.equal((await taskFor(eligible)).status, 'open');
 assert.equal((await taskFor(eligible)).ownerId, financeId);
 assert.equal((await taskFor(promised)).status, 'open');
 assert.equal((await taskFor(paid)).status, 'closed');
 assert.equal((await taskFor(captured)).status, 'open', 'Captured money still needs allocation before closing follow-up.');
 const audit = await h.api('/api/barrow/audit?orderId=' + eligible);
 assert.equal(audit.events.filter(event => event.action === 'invoice-reminder.local').length, 1);
 assert.ok(audit.events.some(event => event.action === 'invoice-reminder.scheduled' && event.actorId === financeId && event.source && event.revision && event.reason));
 assert.match(await (await h.request('/api/barrow/audit.csv?orderId=' + eligible)).text(), /invoice-reminder\.local/);
 const exported = await h.api('/api/barrow/export.json', undefined, finance);
 assert.ok(exported.invoicereminders.some(item => item.orderId === eligible && item.status === 'local'));
 assert.ok(!JSON.stringify(exported.invoicereminders).includes(email));
 assert.match(await (await h.request('/api/barrow/export/invoicereminders.csv', finance)).text(), /INV-eligible/);
 assert.equal((await h.api('/api/barrow/export.json', undefined, buyer)).invoicereminders, undefined);
 assert.deepEqual((await h.api('/api/barrow/export.json', undefined, foreign)).invoicereminders, []);

 // The hosted sender uses the same claim and offer even when concurrent cron deliveries overlap.
 await h.configure({AUTH_LOCAL:'false',BARROW_TEST_CLOCK:'2031-11-04T15:00:00Z',MAIL_PROVIDER:'resend'});
 await Promise.all([runCron(h),runCron(h)]);
 assert.deepEqual(h.mail.requests.slice(requests).map(({message,key}) => [message.to,key]), [[[email],`invoice-reminder:${hostedInvoice}`]]);
 await h.configure({AUTH_LOCAL:'true',MAIL_PROVIDER:'development'});
 assert.equal((await readReport()).reminders.find(item => item.orderId === hostedInvoice).status, 'accepted');
 assert.equal((await taskFor(hostedInvoice)).status, 'open');

 const erasedInvoice = await invoice('erased-contact');
 const erasedRow = (await readReport()).rows.find(item => item.orderId === erasedInvoice);
 await h.command('invoice-reminder.schedule', {
  accountId:'cedar',orderId:erasedInvoice,sourceRevision:erasedRow.sourceRevision,contactId:secondId,sendOn:'2031-11-04',
 }, finance);
 await runCron(h);
 assert.ok((await outbox(h)).some(message => message.deliveryId === 'invoice-reminder:' + erasedInvoice));
 const member = (await h.api('/api/barrow/company/members?accountId=cedar')).members.find(item => item.userId === secondId);
 await h.command('company.erase', {memberId:member.id,revision:member.revision,confirm:'ERASE',reason:'Verified personal-data erasure.'});
 assert.deepEqual((await outbox(h)).map(message => message.deliveryId), ['invoice-reminder:' + eligible]);
 assert.equal((await readReport()).reminders.find(item => item.orderId === erasedInvoice).status, 'local');
 assert.equal((await taskFor(erasedInvoice)).status, 'open');

 const copy = await installation({ bindings:{BARROW_TEST_CLOCK:'2031-11-06T15:00:00Z',MAIL_PROVIDER:'development'} });
 t.after(() => copy.close());
 await restore(copy, await archive(h));
 const restored = await copy.api(reportPath);
 assert.equal(restored.reminders.find(item => item.orderId === restoredInvoice).status, 'restored');
 assert.deepEqual(restored.reminders.find(item => item.orderId === eligible), reminders.get(eligible));
 await runCron(copy);
 assert.deepEqual(await outbox(copy), []);
});

async function activateBillingContact(h, email) {
 await h.command('company.invite', {
  accountId:'cedar',email,name:'Second billing contact',reason:'Assign scoped billing access.',
  policy:{rights:['finance'],locations:'all',perOrderLimitCents:null,approvalLimitCents:null},
 });
 const message = h.mail.requests.findLast(entry => entry.message.to.includes(email)).message;
 const link = new URL(message.text.match(/https?:\/\/\S+/)[0]);
 const as = await h.signIn(email, 'existing');
 await h.command('company.accept', {invitationId:link.searchParams.get('companyInvitation'),token:link.searchParams.get('companyToken')}, {as});
 return {who:{as}};
}
