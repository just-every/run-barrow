import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { activateStaff, archive, installation, restore } from '../api/harness.mjs';
import { jpeg } from '../fixtures/confirmation-image.mjs';
import { captureWidths, signedContext } from './browser-helpers.mjs';

test('a rep captures walk-ups offline; verified duplicate review hands one private draft to the buyer and declines the other', async t => {
 const upstream = 'https://pier.example.test', stockWrites = [];
 const pierState = {
  items: [{id:'bowl', sku:'BOWL-1', name:'Stoneware bowl', unit:'each'}, {id:'private', sku:'PRIVATE-1', name:'Private collection', unit:'each'}],
  locations: [{id:'shelf', kind:'bin', warehouse:'Main'}],
  positions: [{itemId:'bowl', locationId:'shelf', status:'sellable', available:'100'}],
  parties: [{id:'existing-company', kind:'customer'}, {id:'show-company', kind:'customer'}],
  orders: [],
 };
 // Assert against the HTTP boundary where every reservation would have to go.
 const h = await installation({
  built:true, https:true, bindings:{PIER_ORIGIN:upstream, PIER_SESSION:'synthetic-show-session'},
  networkEdge(request) {
   const url = new URL(request.url);
   if (url.origin !== upstream) return;
   if (request.method === 'GET' && url.pathname === '/api/pier/state') return Response.json(pierState);
   stockWrites.push({method:request.method, path:url.pathname});
   return new Response(null, {status:500});
  },
 });
 t.after(() => h.close());
 await h.command('account.save', {id:'existing-cedar', value:{
  name:'Cedar Street Pantry', email:'existing-cedar@example.test', pierCustomerId:'existing-company', termsDays:0, minimumCents:0,
  prices:[{sku:'PRIVATE-1', unitCents:9876, minQty:1}],
 }});
 const rep = await activateStaff(h, 'show-rep@example.test', {role:'rep', accounts:[], warehouses:[], reports:[], discountLimitCents:0, stockExceptionLimitCents:0});
 const otherBuyer = await h.signIn('existing-cedar@example.test');
 await h.configure({MAIL_PROVIDER:'development'});
 const outbox = async (email, subject) => (await h.db.prepare(
  "SELECT message FROM rer_mail_development_outbox WHERE json_extract(message,'$.to[0]')=? AND json_extract(message,'$.subject')=? ORDER BY sequence"
 ).bind(email,subject).all()).results.map(row => JSON.parse(row.message));

 const browser = await chromium.launch({headless:true, args:['--use-mock-keychain','--password-store=basic']});
 t.after(() => browser.close());
 const owner = await signedContext(browser, h);
 const seller = await signedContext(browser, h, rep.who.as);
 const review = await owner.newPage(), page = await seller.newPage();
 await review.goto(h.origin+'/app');
 if (new URL(review.url()).pathname === '/setup') {
  await review.getByLabel('Your name').fill('Supplier owner');
  await review.getByRole('checkbox').check();
  await review.getByRole('button', {name:'Finish setup', exact:true}).click();
 }
 const show = 'Atlanta Winter Market';
 const ownerCapture = review.getByRole('region', {name:'Walk-up prospects'});
 await ownerCapture.getByText('Manage show assortment', {exact:true}).click();
 const settings = ownerCapture.getByRole('form', {name:'Publish show assortment'});
 await settings.getByLabel('Show name', {exact:true}).fill(show);
 await settings.getByLabel('Show item SKU', {exact:true}).fill('BOWL-1');
 await settings.getByLabel('Show price in USD cents', {exact:true}).fill('2350');
 await settings.getByLabel('Show minimum quantity', {exact:true}).fill('2');
 await settings.getByRole('button', {name:'Publish show assortment'}).click();
 await expect(ownerCapture.getByRole('status')).toHaveText(`Published ${show}.`);
 await page.goto(h.origin+'/app');
 const capture = page.getByRole('region', {name:'Walk-up prospects'});
 await expect(capture.getByText('Show assortment ready', {exact:false})).toBeVisible();
 await expect(capture.getByText('Manage show assortment')).toHaveCount(0);
 const form = capture.getByRole('form', {name:'Capture walk-up prospect'});
 assert.deepEqual(await form.getByLabel('Show basket item 1').locator('option').allTextContents(), ['Choose a show item', 'Stoneware bowl (BOWL-1) · $23.50']);
 const originalShow = (await h.api('/api/barrow/show-assortment')).show;
 const captures = new Map();
 let loseResponse = true;
 await seller.route('**/api/barrow/commands', async route => {
  const command = route.request().postDataJSON();
  if (command?.type === 'visit.prospect') captures.set(command.payload.email, command.payload);
  if (loseResponse && command?.type === 'visit.prospect') {
   loseResponse = false;
   await route.fetch();
   await route.abort('failed');
  } else await route.continue();
 });
 const accepted = {name:'Cedar Street Pantry', email:'cedar-walk-up@example.test'};
 const declined = {name:'Dune Market', email:'dune-walk-up@example.test'};
 const verification = 'Verify your trade application';
 await seller.setOffline(true);
 await expect(capture.getByText('Offline · show assortment loaded', {exact:false})).toBeVisible();
 for (const prospect of [accepted,declined]) {
  for (const [label,value] of Object.entries({
   'Company legal name':prospect.name, 'Contact name':'River Buyer', 'Contact email':prospect.email, 'Contact phone':'803 555 0101',
   'EIN (XX-XXXXXXX)':prospect === accepted ? '12-3456789' : '98-7654321', 'Expected annual volume in whole USD':'60000', 'Location name':'Downtown',
   'Address line 1':'101 Main Street', 'City':'Columbia', 'US state':'SC', 'ZIP code':'29201',
  })) await form.getByLabel(label, {exact:true}).fill(value);
  await form.getByLabel('Show basket item 1').selectOption('BOWL-1');
  await form.getByLabel('Show basket quantity 1').fill('3');
  await expect(form.getByText('$70.50', {exact:true})).toBeVisible();
  await form.getByRole('checkbox', {name:/consents/}).check();
  const file = form.getByLabel('Private resale certificate photo');
  if (prospect === accepted) {
   await file.setInputFiles({name:'invalid.jpg', mimeType:'image/jpeg', buffer:Buffer.from('Invalid image')});
   await form.getByRole('button', {name:'Save walk-up prospect'}).click();
   await expect(form.getByRole('alert')).toContainText('resale certificate photo');
   await expect(capture.getByRole('list', {name:'Queued prospects'})).toHaveCount(0);
   await expect(form.getByLabel('Company legal name')).toHaveValue(prospect.name);
  }
  await file.setInputFiles({name:'resale.jpg', mimeType:'image/jpeg', buffer:jpeg});
  await form.getByRole('button', {name:'Save walk-up prospect'}).click();
  await expect(capture.getByRole('list', {name:'Queued prospects'})).toContainText(prospect.name);
 }
 await captureWidths(page, 'show-prospects-offline');
 await page.getByRole('button', {name:'Orders', exact:true}).click();
 await page.getByRole('button', {name:'Order pad', exact:true}).click();
 await expect(capture.getByRole('list', {name:'Queued prospects'}).getByRole('listitem')).toHaveCount(2);
 assert.equal((await outbox(accepted.email, verification)).length, 0);
 assert.deepEqual((await h.api('/api/barrow/state')).orders, []);

 // A later show price book cannot silently reprice either offline basket.
 await h.command('show.publish', {name:show, offers:[{sku:'BOWL-1', unitCents:3100, minQty:2}]});
 await seller.setOffline(false);
 await expect(capture.getByText('Dune Market synced for email verification.')).toBeVisible();
 await capture.getByRole('button', {name:'Retry sync'}).click();
 await expect(capture.getByText('Cedar Street Pantry synced for email verification.')).toBeVisible();
 assert.deepEqual((await h.api('/api/barrow/applications')).applications, [], 'staff only see verified applications');
 assert.deepEqual((await h.api('/api/barrow/state')).orders, []);
 assert.deepEqual(stockWrites, []);

 const applicantPages = new Map();
 for (const prospect of [accepted,declined]) {
  const messages = await outbox(prospect.email, verification);
  assert.equal(messages.length, 1, 'a lost sync response does not create another application or code');
  const {text} = messages[0];
  const code = text.match(/code is (\d{6})/)[1];
  const url = new URL(text.match(/https:\/\/\S+\/apply\?application=[a-f0-9]+/)[0]);
  assert.equal(url.origin,h.origin);
  const context = await browser.newContext({ignoreHTTPSErrors:true});
  const applicant = await context.newPage();
  await applicant.goto(h.origin+url.pathname+url.search);
  await applicant.getByLabel('Verification code', {exact:true}).fill(code);
  await applicant.getByRole('button', {name:'Verify email and view application'}).click();
  await expect(applicant.getByText('Status: submitted', {exact:true})).toBeVisible();
  applicantPages.set(prospect.email, applicant);
 }

 const rows = (await h.api('/api/barrow/applications')).applications;
 const cedar = rows.find(row => row.value.email === accepted.email);
 const dune = rows.find(row => row.value.email === declined.email);
 assert.equal(cedar.show.name, show);
 assert.equal(cedar.show.capturedBy, rep.id);
 assert.equal(cedar.show.assortmentRevision, originalShow.revision);
 assert.deepEqual(cedar.duplicates.map(({id,kind}) => ({id,kind})), [{id:'existing-cedar',kind:'account'}]);
 assert.equal(cedar.documents[0].type,'image/jpeg');
 assert.equal(cedar.documents[0].size,jpeg.length);
 assert.equal(cedar.documents[0].available,false);
 assert.ok(!JSON.stringify(cedar).includes(jpeg.toString('base64')));
 await h.api(cedar.documents[0].path, undefined, {status:503});
 await h.api(cedar.documents[0].path, undefined, {as:rep.who.as, status:403});
 await h.command('application.approve', {
  id:cedar.id, revision:cedar.revision, duplicateReviews:[], reason:'Attempt without duplicate review',
  account:{pierCustomerId:'show-company', termsDays:0, minimumCents:0},
 }, {status:409});
 assert.deepEqual((await h.api('/api/barrow/state')).orders, []);
 assert.deepEqual(stockWrites, []);

 await review.getByRole('button', {name:'Accounts', exact:true}).click();
 const queue = review.getByRole('region', {name:'Trade applications'});
 await queue.getByRole('combobox').selectOption(dune.id);
 await queue.getByLabel('Decision reason (shown to applicant)').fill('The show distribution is closed for your territory.');
 await queue.getByRole('button', {name:'Decline application', exact:true}).click();
 await expect(queue.getByRole('heading', {name:'Dune Market · declined'})).toBeVisible();
 const denied = applicantPages.get(declined.email);
 await denied.reload();
 await expect(denied.getByText('Status: declined', {exact:true})).toBeVisible();
 const deniedView = await denied.request.get(h.origin+'/api/barrow/applications/mine');
 assert.equal(deniedView.status(),200);
 const deniedApplication = await deniedView.json();
 assert.equal(deniedApplication.accountId,null);
 assert.equal(deniedApplication.show,undefined);
 assert.equal(deniedApplication.value.show,undefined);
 assert.equal((await denied.request.get(h.origin+'/api/barrow/show-assortment')).status(),401);
 assert.equal((await outbox(declined.email, 'Your trade application status changed')).length,1);

 // Use the harness's hosted mail edge to exercise the native sign-in link.
 await h.configure({MAIL_PROVIDER:'resend'});
 await queue.getByRole('combobox').selectOption(cedar.id);
 await expect(queue.getByRole('heading', {name:`Show basket · ${show}`})).toBeVisible();
 await expect(queue.getByText('3 × Stoneware bowl (BOWL-1) · $23.50 each')).toBeVisible();
 await queue.getByRole('checkbox', {name:/existing-cedar/}).check();
 await queue.getByLabel('Decision reason (shown to applicant)').fill('Reviewed the name match. This is a separate company with its own buyer.');
 await queue.getByText('Approve and invite buyer', {exact:true}).click();
 await queue.getByLabel('Exact Pier customer ID', {exact:true}).fill('show-company');
 await queue.getByRole('button', {name:'Approve application and request invitation'}).click();
 await expect(queue.getByRole('heading', {name:'Cedar Street Pantry · approved'})).toBeVisible();
 const [draft] = (await h.api('/api/barrow/state')).orders;
 assert.equal(draft.status,'draft');
 assert.equal(draft.reference,`Show: ${show}`);
 assert.equal(draft.totalCents,7050);
 assert.equal(draft.shipTo.name,'Downtown');
 assert.equal(draft.pierOrderId,undefined);
 assert.equal(draft.reservation,undefined);
 assert.notEqual(draft.accountId,'existing-cedar');
 const exportJson = await h.api('/api/barrow/export.json');
 assert.deepEqual(exportJson.applications.find(row => row.id === cedar.id).show, cedar.show);
 const exportCsv = await (await h.request('/api/barrow/export/applications.csv')).text();
 assert.ok(exportCsv.startsWith('"id","accountId","revision","state",'));
 assert.ok(exportCsv.includes(JSON.stringify(cedar.show).replaceAll('"', '""')));
 assert.equal((await h.api('/api/barrow/export.json', undefined, {as:otherBuyer})).applications.length, 0);
 await h.command('promotion.save', {revision:null, offers:[{
  id:'catalog-promotion', name:'Catalog promotion', kind:'mix', accounts:[draft.accountId], skus:['BOWL-1'],
  minimumUnits:2, from:'2000-01-01', to:'2099-12-31', bps:1000, stackable:false,
 }]});
 await h.command('order.submit', {orderId:draft.id}, {status:403});
 await h.api('/api/barrow/show-assortment', undefined, {as:otherBuyer, status:403});
 await h.api(`/api/barrow/orders/${draft.id}`, undefined, {as:otherBuyer, status:404});
 assert.equal((await denied.request.get(h.origin+`/api/barrow/catalogue?accountId=${draft.accountId}`)).status(),401);
 assert.equal((await denied.request.get(h.origin+`/api/barrow/orders/${draft.id}`)).status(),401);
 assert.deepEqual(stockWrites, []);

 const invitation = h.mail.requests.findLast(row => row.message.to.includes(accepted.email) && /\/auth\/confirm\?/.test(row.message.text));
 assert.ok(invitation, 'approval invited the verified contact through native auth');
 const link = new URL(invitation.message.text.match(/https:\/\/[^\s<>]+\/auth\/confirm\?[^\s<>]+/)[0]);
 const buyerContext = await browser.newContext({ignoreHTTPSErrors:true}), buyer = await buyerContext.newPage();
 await buyer.goto(h.origin+link.pathname+link.search);
 await buyer.getByRole('button', {name:'Confirm', exact:true}).click();
 await buyer.getByRole('button', {name:'Orders', exact:true}).click();
 const order = buyer.locator('article.br-order').first();
 await expect(order).toContainText('Prepared for review. No stock has been reserved.');
 await expect(order).toContainText(/USD\s+70\.50/);
 await order.getByRole('button', {name:'Submit for supplier review', exact:true}).click();
 await expect(order.getByText('submitted', {exact:true})).toBeVisible();
 const buyerExport = await buyer.request.get(h.origin+'/api/barrow/export.json');
 assert.equal(buyerExport.status(),200);
 const bought = await buyerExport.json();
 assert.deepEqual(bought.applications.map(row=>row.id),[cedar.id]);
 assert.equal(bought.applications[0].show,undefined);
 const submitted = (await h.api('/api/barrow/state')).orders.find(row=>row.id===draft.id);
 const revised = await buyer.evaluate(async ({id, revision}) => {
  const response = await fetch('/api/barrow/commands', {method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({type:'order.revise',payload:{orderId:id,revision,changes:[{line:0,quantity:4}]}})});
  return response.json();
 }, submitted);
 assert.equal(revised.result?.totalCents,9400);
 assert.equal(revised.result?.lines[0].promotion,undefined);
 assert.deepEqual(stockWrites, [], 'only a subsequent supplier order approval can request a reservation');

 const archiveRows = await archive(h);
 const target = await installation();
 t.after(() => target.close());
 await restore(target, archiveRows);
 const restored = (await target.api('/api/barrow/applications')).applications.find(row=>row.id===cedar.id);
 assert.deepEqual(restored.show,cedar.show);
 assert.deepEqual(restored.documents,cedar.documents);
 assert.deepEqual((await target.api('/api/barrow/state')).orders.find(row=>row.id===draft.id).showProspect,draft.showProspect);
 assert.deepEqual((await target.api('/api/barrow/show-assortment')).show,(await h.api('/api/barrow/show-assortment')).show);
 assert.equal(target.mail.requests.length,0);

 const rejectedCapture = {...captures.get(declined.email),captureId:crypto.randomUUID(),email:'mail-retry@example.test'};
 h.mail.reject = true;
 const sent = await h.command('visit.prospect', rejectedCapture, rep.who);
 const replay = await h.command('visit.prospect', rejectedCapture, rep.who);
 assert.equal(sent.delivery.status,'rejected');
 assert.deepEqual(replay,sent);
 assert.equal(h.mail.requests.filter(row=>row.message.to.includes(rejectedCapture.email)).length,1);
 await h.db.prepare('UPDATE bw_application_intake SET created_at=? WHERE id=?').bind('2000-01-01T00:00:00.000Z',sent.id).run();
 const expired = await h.command('visit.prospect', rejectedCapture, {...rep.who,status:410});
 assert.equal(expired.error.code,'CAPTURE_CLOSED');
 assert.equal(await h.db.prepare('SELECT 1 FROM bw_application_intake WHERE id=?').bind(sent.id).first(),null);
});
