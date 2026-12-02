import test from 'node:test';
import { runScenarios } from '../api/scenarios.mjs';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import { cardFixture } from '../api/card-fixture.mjs';
import { activateStaff } from '../api/harness.mjs';
import { signedContext } from './browser-helpers.mjs';
async function captureRegionWidths(page,region,name) {
 const directory=process.env.BARROW_JOURNEY_EVIDENCE??'/tmp/barrow-credit-policy';await mkdir(directory,{recursive:true});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,`${name}: horizontal overflow`);
 for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await region.scrollIntoViewIfNeeded();await region.screenshot({path:`${directory}/${name}-${width}.png`,animations:'disabled'})}
 await page.setViewportSize({width:1440,height:1000});
}
async function open(page,h){await page.goto(h.origin+'/app');if(new URL(page.url()).pathname==='/setup'){await page.getByLabel('Your name').fill('Supplier owner');await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Finish setup',exact:true}).click()}}
async function verifyConditionalRelease(t) {
 const f=await cardFixture(t,{built:true,https:true}),{h,buyer}=f;
 const {order:source,payment:prepared}=await f.prepared();let payment=await h.command('card.authorize',{paymentId:prepared.id,consent:true,amountCents:prepared.amountCents,surchargeCents:prepared.surchargeCents},buyer);payment=await h.command('card.capture',{paymentId:payment.id,reason:'Collect the verified source invoice.'});
 const finance=await activateStaff(h,'policy-finance@example.test',{role:'finance',accounts:['cedar'],warehouses:[],reports:['finance'],discountLimitCents:0,stockExceptionLimitCents:0,creditLimitCents:100000,refundLimitCents:0});
 const browser=await chromium.launch({headless:true,...(process.env.BARROW_CHROMIUM_PATH?{executablePath:process.env.BARROW_CHROMIUM_PATH}:{}),args:['--no-sandbox','--use-mock-keychain','--password-store=basic']});t.after(()=>browser.close());
 const ownerContext=await signedContext(browser,h),financeContext=await signedContext(browser,h,finance.who.as),buyerContext=await signedContext(browser,h,buyer.as);t.after(()=>ownerContext.close());t.after(()=>financeContext.close());t.after(()=>buyerContext.close());
 const owner=await ownerContext.newPage(),operator=await financeContext.newPage(),customer=await buyerContext.newPage();
 try {
 await open(owner,h);await owner.getByRole('button',{name:'Data',exact:true}).click();let settings=owner.getByRole('region',{name:'Credit settings',exact:true});await settings.getByText('Terms and credit limit',{exact:true}).click();await settings.getByLabel('Credit limit cents',{exact:true}).fill('100000');await settings.getByLabel('Net terms days',{exact:true}).fill('30');await settings.getByLabel('Decision reason',{exact:true}).fill('Finance approved net thirty and one thousand dollars.');await settings.getByRole('button',{name:'Save credit settings',exact:true}).click();await expect(settings).toContainText('USD 870.00');await captureRegionWidths(owner,settings,'credit-policy-configured');
 const draft=await h.command('order.prepare',{accountId:'cedar',reference:'Conditional finance release',lines:[{sku:'OAT-1',quantity:2}]},buyer);assert.equal(draft.termsDays,30);
 await settings.getByText('Hold and controlled release',{exact:true}).click();await settings.getByLabel('Hold expiry',{exact:true}).fill('2099-12-31T12:00');await settings.getByLabel('Decision reason',{exact:true}).fill('Overdue account needs a reviewed partial payment.');await settings.getByRole('button',{name:'Impose credit hold',exact:true}).click();await expect(settings).toContainText('Credit hold: contact finance');await captureRegionWidths(owner,settings,'credit-policy-held');
 assert.equal((await h.command('order.submit',{orderId:draft.id},{...buyer,status:409})).error.code,'CREDIT_HOLD');
 await open(customer,h);await customer.getByRole('button',{name:'Catalog',exact:true}).click();const balance=customer.getByRole('region',{name:'Available account credit',exact:true});await expect(balance).toContainText('Credit hold');await expect(balance).toContainText('USD 870.00');await balance.getByRole('button',{name:'Request finance review',exact:true}).click();await expect(balance.getByRole('button',{name:'Finance review requested',exact:true})).toBeVisible();await captureRegionWidths(customer,balance,'credit-policy-buyer-checkout');
 await h.command('card.allocate',{paymentId:payment.id,orderId:source.id,amountCents:5000,reason:'Finance allocates a fifty dollar partial payment.'},finance.who);
 await open(operator,h);await operator.getByRole('button',{name:'Reports',exact:true}).click();settings=operator.getByRole('region',{name:'Credit settings',exact:true});await expect(settings).toContainText('USD 920.00');await settings.getByText('Hold and controlled release',{exact:true}).click();await settings.getByLabel('Maximum resulting exposure cents',{exact:true}).fill('21000');await settings.getByLabel('Decision reason',{exact:true}).fill('Release this exact order after the verified partial payment.');await captureRegionWidths(operator,settings,'credit-policy-finance-release-review');await settings.getByRole('button',{name:'Approve conditional release',exact:true}).click();await expect(settings).toContainText('Account release recorded');await expect(settings).toContainText('Finance recorded a conditional release.');await captureRegionWidths(operator,settings,'credit-policy-finance-released');await expect(settings.getByRole('alert')).toHaveCount(0);await h.command('order.submit',{orderId:draft.id},buyer);await h.command('order.approve',{orderId:draft.id});
 await owner.reload();await owner.getByRole('button',{name:'Data',exact:true}).click();const report=owner.locator('.br-card').filter({has:owner.getByRole('heading',{name:'Invoice aging and finance',exact:true})}).first();await expect(report).toContainText('Current credit exposure');await expect(report).toContainText('USD 210.00');await expect(report).toContainText('USD 790.00');await expect(report.getByRole('link',{name:draft.id,exact:true})).toBeVisible();await captureRegionWidths(owner,report,'credit-policy-finance-sources');
 }catch(error){const dir=process.env.BARROW_JOURNEY_EVIDENCE??'/tmp/barrow-credit-policy';await mkdir(dir,{recursive:true});await owner.screenshot({path:dir+'/failure-owner.png',fullPage:true});console.error('Owner page path',new URL(owner.url()).pathname);throw error}
}

async function verifySeasonalRelease(t) {
 const {readyDepositFixture}=await import('../api/prebook-fixture.mjs');
 const f=await readyDepositFixture(t,{built:true}),{h,pier,buyer,payment,edge}=f;let {commitment}=f;
 const finance=await activateStaff(h,['synthetic-barrow-804','example.test'].join('@'),{role:'finance',accounts:['cedar'],warehouses:[],reports:['finance'],discountLimitCents:0,stockExceptionLimitCents:0,creditLimitCents:100000,refundLimitCents:0});
 let policy=await h.command('credit-policy.save',{accountId:'cedar',revision:null,currency:'USD',limitCents:100000,termsDays:30,reason:'Finance reviews the combined seasonal exposure.'});
 const first=await h.command('prebook.release',{orderId:commitment.id,windowId:'first',revision:commitment.revision,reason:'Release the first received seasonal window.'});commitment=first.order;
 const invoice=await h.command('order.approve',{orderId:first.releaseId});
 const second=await h.command('prebook.release',{orderId:commitment.id,windowId:'second',revision:commitment.revision,reason:'Prepare the second received seasonal window.'});commitment=second.order;
 const draft=await h.command('order.prepare',{accountId:'cedar',reference:'Seasonal exposure needs fresh release',lines:[{sku:'OAT-1',quantity:2}]},buyer);
 policy=await h.command('credit-policy.hold',{accountId:'cedar',revision:policy.revision,kind:'overdue',expiresAt:'2027-12-31T00:00:00Z',ownerId:finance.id,reason:'Review current seasonal invoices and unapplied principal.'},finance.who);
 const browser=await chromium.launch({headless:true,...(process.env.BARROW_CHROMIUM_PATH?{executablePath:process.env.BARROW_CHROMIUM_PATH}:{}),args:['--no-sandbox','--use-mock-keychain','--password-store=basic']});t.after(()=>browser.close());
 const context=await signedContext(browser,h,finance.who.as),buyerContext=await signedContext(browser,h,buyer.as);t.after(()=>context.close());t.after(()=>buyerContext.close());
 const operator=await context.newPage(),customer=await buyerContext.newPage();await open(operator,h);await operator.getByRole('button',{name:'Reports',exact:true}).click();
 const settings=operator.getByRole('region',{name:'Credit settings',exact:true});await expect(settings).toContainText('Open commitments: USD 180.00');await expect(settings).toContainText('Unpaid invoices: USD 520.00');await expect(settings).toContainText('Unapplied seasonal principal: USD 210.00');
 const sources=settings.getByRole('list',{name:'Credit exposure sources',exact:true});await expect(sources.getByRole('link',{name:invoice.id,exact:true})).toBeVisible();await expect(sources.getByRole('link',{name:second.releaseId,exact:true})).toBeVisible();
 await settings.getByText('Hold and controlled release',{exact:true}).click();await settings.getByLabel('Maximum resulting exposure cents',{exact:true}).fill('83000');await settings.getByLabel('Decision reason',{exact:true}).fill('Finance reviewed each current seasonal source before this release.');
 await settings.getByRole('button',{name:'Approve conditional release',exact:true}).click();await expect(settings).toContainText('Account release recorded');await captureRegionWidths(operator,settings,'seasonal-credit-unapplied-review');
 const allocation={paymentId:payment.id,orderId:invoice.id,orderRevision:invoice.revision,sourceRevision:commitment.revision,amountCents:15000,reason:'Another reviewed decision applies principal to the first eligible invoice.'};
 await h.command('card.allocate',allocation,finance.who);
 await open(customer,h);await customer.getByRole('button',{name:'Orders',exact:true}).click();
 const target=customer.locator('article.br-order').filter({hasText:draft.reference});await target.getByRole('button',{name:'Submit for supplier review',exact:true}).click();await expect(customer.getByRole('alert')).toContainText('Credit hold: contact finance');assert.equal((await h.api('/api/barrow/orders/'+draft.id,undefined,buyer)).status,'draft');await captureRegionWidths(customer,target,'seasonal-credit-stale-buyer');
 await settings.getByRole('button',{name:'Approve conditional release',exact:true}).click();await expect(settings.getByRole('alert')).toContainText('Credit exposure sources changed');await captureRegionWidths(operator,settings,'seasonal-credit-stale-review');
 await settings.getByRole('button',{name:'Reload credit settings',exact:true}).click();await expect(settings).toContainText('Unpaid invoices: USD 370.00');await expect(settings).toContainText('Unapplied seasonal principal: USD 60.00');await expect(settings.getByRole('list',{name:'Credit exposure sources'})).toContainText('USD 370.00');
 await settings.getByLabel('Maximum resulting exposure cents',{exact:true}).fill('68000');await settings.getByLabel('Decision reason',{exact:true}).fill('Fresh finance review of the first allocation and pending second release.');await captureRegionWidths(operator,settings,'seasonal-credit-fresh-review');await settings.getByRole('button',{name:'Approve conditional release',exact:true}).click();await expect(settings.getByRole('alert')).toHaveCount(0);await expect(settings).toContainText('Finance recorded a conditional release.');
 await target.getByRole('button',{name:'Submit for supplier review',exact:true}).click();await expect(target).toContainText('submitted');const accepted=await h.command('order.approve',{orderId:draft.id});assert.ok(accepted.invoice&&accepted.pierOrderId);await customer.reload();await customer.getByRole('button',{name:'Orders',exact:true}).click();await expect(target).toContainText('approved');await captureRegionWidths(customer,target,'seasonal-credit-accepted');
 const current=await h.api('/api/barrow/account-credit?accountId=cedar',undefined,finance.who);assert.deepEqual([current.exposureCents,current.depositsCents],[68000,6000]);assert.equal(edge.captures,1);assert.equal((await pier.api('/api/pier/state')).orders.length,2);
 for(const page of [operator,customer])assert.equal(await page.locator('button,a,[role=button]').evaluateAll(elements=>elements.filter(element=>element.getBoundingClientRect().width>0&&!/[A-Za-z0-9]/.test(element.textContent??'')&&!element.getAttribute('aria-describedby')).length),0);
}

test('Finance reviews conditional and seasonal credit releases', async t => {
 await runScenarios(t, [
  ['finance configures net terms, holds checkout and releases one reviewed order after partial payment with current source-linked credit at desktop and phone', verifyConditionalRelease],
  ['finance reviews seasonal sources, rejects a stale deposit release and freshly approves the held buyer order without another capture', verifySeasonalRelease],
 ]);
});
