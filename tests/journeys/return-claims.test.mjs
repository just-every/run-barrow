import {proveOrderNoticeScreens} from './order-notices-proof.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium,expect} from '@playwright/test';
import {returnClaimsFixture} from '../api/return-claims-fixture.mjs';
import {activateStaff} from '../api/harness.mjs';
import {signedContext,captureRegionWidths} from './browser-helpers.mjs';

import { runScenarios } from '../api/scenarios.mjs';

async function verifyReplacementJourney(t) {
 const f=await returnClaimsFixture(t,{built:true}),{h,buyer,order}=f;
 const browser=await chromium.launch({headless:true,...(process.env.BARROW_CHROMIUM?{executablePath:process.env.BARROW_CHROMIUM}:{}),args:['--no-sandbox','--use-mock-keychain','--password-store=basic']});t.after(()=>browser.close());
 const ownerContext=await signedContext(browser,h),buyerContext=await signedContext(browser,h,buyer.as);t.after(()=>ownerContext.close());t.after(()=>buyerContext.close());
 const ownerPage=await ownerContext.newPage(),buyerPage=await buyerContext.newPage();
 async function open(page){
  await page.goto(h.origin+'/app');
  if(new URL(page.url()).pathname==='/setup'){await page.getByLabel('Your name').fill('Supplier owner');await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Finish setup',exact:true}).click()}
  await page.getByRole('button',{name:'Orders',exact:true}).click();
  const card=page.locator('article.br-order').filter({hasText:'Reference: '+order.reference});
  await card.getByText('Returns and claims',{exact:true}).click();
  const panel=card.getByRole('region',{name:'Returns for '+order.id,exact:true});await expect(panel.getByRole('heading',{name:'Return requests',exact:true})).toBeVisible();return panel;
 }
 let panel=await open(buyerPage);
 await panel.getByText('Request a return',{exact:true}).click();await panel.getByLabel('Requested units',{exact:true}).fill('3');await panel.getByLabel('Return reason',{exact:true}).fill('Damaged cartons');await panel.getByLabel('Goods condition',{exact:true}).fill('Two crushed units and one disputed unit.');
 await panel.getByRole('button',{name:'Submit return request',exact:true}).click();await expect(panel).toContainText('requested 3');await expect(panel).toContainText('Awaiting supplier authorization');await expect(panel.getByText('Review return quantities',{exact:true})).toHaveCount(0);
 await captureRegionWidths(buyerPage,panel,'return-buyer-request');
 panel=await open(ownerPage);await panel.getByText('Review return quantities',{exact:true}).click();await panel.getByLabel('Approved units',{exact:true}).fill('2');await panel.getByLabel('Return instructions',{exact:true}).fill('Bring two units to the supplier returns desk.');await panel.getByLabel('Decision reason',{exact:true}).fill('Authorize two; retain the disputed remainder for review.');
 await panel.getByRole('button',{name:'Record return authorization',exact:true}).click();await expect(panel).toContainText('Approved 2 of 3 · disputed 1');await expect(panel).toContainText('Disputed return remainder: open');await expect(panel).toContainText('Supplier owner');
 await captureRegionWidths(ownerPage,panel,'return-partial-authorization');
 const received=await f.receive(2);await panel.getByText('Match physical return receipt',{exact:true}).click();await panel.getByLabel('Pier return receipt ID',{exact:true}).fill(received.id);await panel.getByLabel('Received selling units',{exact:true}).fill('2');await panel.getByRole('button',{name:'Match recorded receipt',exact:true}).click();
 await expect(panel).toContainText('Original-priced credit proposal: USD 130.00');await expect(panel).toContainText(received.id);await expect(panel).toContainText('Disputed return remainder: open');
 await captureRegionWidths(ownerPage,panel,'return-reconciled-proposal');
 assert.equal((await h.api('/api/barrow/credits?orderId='+order.id)).credits.length,0);
 await buyerPage.reload();panel=await open(buyerPage);await expect(panel).toContainText('Approved 2 of 3 · disputed 1');await expect(panel).toContainText('Bring two units');await expect(panel).toContainText('USD 130.00');
 const ownerReturns=ownerPage.getByRole('region',{name:'Returns for '+order.id,exact:true});
 await ownerReturns.getByText('Offer no-charge replacement',{exact:true}).click();
 await ownerReturns.getByLabel('Replacement reason',{exact:true}).fill('Replace the two damaged units.');
 await ownerReturns.getByRole('button',{name:'Send replacement offer',exact:true}).click();
 await expect(ownerReturns).toContainText('Awaiting buyer acceptance');
 await panel.getByRole('button',{name:'Reload return evidence',exact:true}).click();
 const replacement=panel.getByRole('region',{name:'Replacement',exact:true});
 await expect(replacement).toContainText('USD 0.00');
 await replacement.getByRole('button',{name:'Accept no-charge replacement',exact:true}).click();
 await expect(replacement).toContainText('Resolution recorded. The buyer accepted replacement order');
 const claim=(await f.claims(buyer)).claims[0],replacementId=claim.replacement.resolution.orderId;
 await ownerPage.reload();
 await ownerPage.getByRole('button',{name:'Orders',exact:true}).click();
 const replacementCard=ownerPage.locator('article.br-order').filter({hasText:'No-charge replacement for '+order.id});
 await replacementCard.getByRole('button',{name:'Approve & reserve stock',exact:true}).click();
 await expect(replacementCard).toContainText('Stock is reserved in full.');
 await expect(replacementCard.getByRole('link',{name:'Download invoice CSV'})).toHaveCount(0);
 await replacement.getByText('Order timeline',{exact:true}).click();
 await expect(replacement).toContainText('Allocated: every unit reserved');
 await replacement.getByText('Package tracking',{exact:true}).click();
 await expect(replacement.getByRole('region',{name:'Package tracking '+replacementId})).toContainText('Delivery unknown');
 await proveOrderNoticeScreens({h,order,ownerPage,buyerPage});
 assert.equal(await panel.locator('button,a,[role=button]').evaluateAll(elements=>elements.filter(element=>element.getBoundingClientRect().width>0&&!/[A-Za-z0-9]/.test(element.textContent??'')&&!element.getAttribute('aria-describedby')).length),0);
 assert.equal(await panel.locator('p,label,button,a').evaluateAll(elements=>elements.filter(element=>element.getBoundingClientRect().width>0&&parseFloat(getComputedStyle(element).fontSize)<13).length),0);
}

async function verifyInspectedCreditJourney(t) {
 const f=await returnClaimsFixture(t,{built:true}),{h,buyer,order}=f;
 const {who:finance}=await activateStaff(h,['synthetic-barrow-971','example.test'].join('@'),{role:'finance',accounts:['cedar'],warehouses:[],reports:['finance'],discountLimitCents:0,stockExceptionLimitCents:0,creditLimitCents:13000});
 const browser=await chromium.launch({headless:true,...(process.env.BARROW_CHROMIUM?{executablePath:process.env.BARROW_CHROMIUM}:{}),args:['--no-sandbox','--use-mock-keychain','--password-store=basic']});t.after(()=>browser.close());
 const ownerContext=await signedContext(browser,h),buyerContext=await signedContext(browser,h,buyer.as);t.after(()=>ownerContext.close());t.after(()=>buyerContext.close());
 const ownerPage=await ownerContext.newPage(),buyerPage=await buyerContext.newPage();
 async function open(page){
  await page.goto(h.origin+'/app');
  if(new URL(page.url()).pathname==='/setup'){await page.getByLabel('Your name').fill('Supplier owner');await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Finish setup',exact:true}).click()}
  await page.getByRole('button',{name:'Orders',exact:true}).click();
  const card=page.locator('article.br-order').filter({hasText:'Reference: '+order.reference});
  await card.getByText('Returns and claims',{exact:true}).click();
  const panel=card.getByRole('region',{name:'Returns for '+order.id,exact:true});await expect(panel.getByRole('heading',{name:'Return requests',exact:true})).toBeVisible();return panel;
 }
 let panel=await open(buyerPage);
 await panel.getByText('Request a return',{exact:true}).click();await panel.getByLabel('Requested units',{exact:true}).fill('3');await panel.getByLabel('Return reason',{exact:true}).fill('Damaged cartons');await panel.getByLabel('Goods condition',{exact:true}).fill('Two crushed units and one disputed unit.');
 await panel.getByRole('button',{name:'Submit return request',exact:true}).click();await expect(panel).toContainText('requested 3');await expect(panel).toContainText('Awaiting supplier authorization');await expect(panel.getByText('Review return quantities',{exact:true})).toHaveCount(0);
 await captureRegionWidths(buyerPage,panel,'return-buyer-request');
 panel=await open(ownerPage);await panel.getByText('Review return quantities',{exact:true}).click();await panel.getByLabel('Approved units',{exact:true}).fill('2');await panel.getByLabel('Return instructions',{exact:true}).fill('Bring two units to the supplier returns desk.');await panel.getByLabel('Decision reason',{exact:true}).fill('Authorize two; retain the disputed remainder for review.');
 await panel.getByRole('button',{name:'Record return authorization',exact:true}).click();await expect(panel).toContainText('Approved 2 of 3 · disputed 1');await expect(panel).toContainText('Disputed return remainder: open');await expect(panel).toContainText('Supplier owner');
 await captureRegionWidths(ownerPage,panel,'return-partial-authorization');
 const received=await f.receive(2);await panel.getByText('Match physical return receipt',{exact:true}).click();await panel.getByLabel('Pier return receipt ID',{exact:true}).fill(received.id);await panel.getByLabel('Received selling units',{exact:true}).fill('2');await panel.getByRole('button',{name:'Match recorded receipt',exact:true}).click();
 await expect(panel).toContainText('Original-priced credit proposal: USD 130.00');await expect(panel).toContainText(received.id);await expect(panel).toContainText('Disputed return remainder: open');
 await captureRegionWidths(ownerPage,panel,'return-reconciled-proposal');
 await panel.getByText('Inspect matched receipt',{exact:true}).click();
 await panel.getByLabel('Units accepted for credit',{exact:true}).fill('2');
 await panel.getByLabel('Inspection finding',{exact:true}).fill('Both received units have the reported damage.');
 await panel.getByRole('button',{name:'Record inspection',exact:true}).click();
 await expect(panel).toContainText('Inspected 2 · accepted for credit 2');
 assert.equal((await h.api('/api/barrow/credits?orderId='+order.id)).credits.length,0);
 const financeContext=await signedContext(browser,h,finance.as);t.after(()=>financeContext.close());
 const financePage=await financeContext.newPage();
 panel=await open(financePage);
 await expect(panel).toContainText('Inspected credit ready for finance · USD 130.00');
 await panel.getByText('Issue invoice credit',{exact:true}).click();
 await panel.getByLabel('Credit reason',{exact:true}).fill('Credit the two inspected units at the original price.');
 const request=financePage.waitForRequest(req=>req.url().endsWith('/api/barrow/commands')&&req.postDataJSON()?.type==='credit.issue');
 await panel.getByRole('button',{name:'Confirm invoice credit',exact:true}).click();
 const {payload}= (await request).postDataJSON();
 await expect(panel).toContainText('Invoice credit issued · USD 130.00 for 2 selling units');
 const retry=await h.command('credit.issue',payload,finance);
 assert.equal(retry.lines[0].quantity,2);
 assert.deepEqual((await h.api('/api/barrow/credits?orderId='+order.id)).credits.map(credit=>credit.id),[retry.id]);
 await buyerPage.reload();panel=await open(buyerPage);
 await expect(panel).toContainText('Approved 2 of 3 · disputed 1');
 await expect(panel).toContainText('Disputed remainder stays open for supplier review.');
 await expect(panel).toContainText('Invoice credit issued · USD 130.00 for 2 selling units');
 await expect(panel.getByText('Issue invoice credit',{exact:true})).toHaveCount(0);
 await captureRegionWidths(buyerPage,panel,'return-buyer-credit');
 await proveOrderNoticeScreens({h,order,ownerPage,buyerPage});
 assert.equal(await panel.locator('button,a,[role=button]').evaluateAll(elements=>elements.filter(element=>element.getBoundingClientRect().width>0&&!/[A-Za-z0-9]/.test(element.textContent??'')&&!element.getAttribute('aria-describedby')).length),0);
 assert.equal(await panel.locator('p,label,button,a').evaluateAll(elements=>elements.filter(element=>element.getBoundingClientRect().width>0&&parseFloat(getComputedStyle(element).fontSize)<13).length),0);
}

test('Returns in Orders reconcile replacement and invoice credit journeys', async t => {
 await runScenarios(t, [
  ['buyer requests three damaged units and the supplier authorizes two, matches their Pier receipt and retains the disputed remainder without issuing credit', verifyReplacementJourney],
  ['buyer requests three damaged units, staff inspect two matched Pier units, and scoped finance credits two once while the buyer sees one disputed unit open', verifyInspectedCreditJourney],
 ]);
});
