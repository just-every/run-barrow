// DATA-003: built Worker, native owner/buyer sessions, no browser profile copies.
import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium,expect} from '@playwright/test';
import {installation} from '../api/harness.mjs';
import {orderedAccountFixture} from '../api/retention-fixture.mjs';
import {expireServiceOrder} from '../api/return-claims-fixture.mjs';
import {captureRegionWidths,signedContext} from './browser-helpers.mjs';
test('owner verifies and holds an ordered account, previews its custody and floor, revokes access, releases the hold and erases personal data at desktop and phone',async t=>{
 const h=await installation({built:true,https:true});t.after(()=>h.close());const f=await orderedAccountFixture(h);
 const order=f.orders[1],claimId='historical-return',now=new Date().toISOString();
 await h.db.prepare("UPDATE bw_orders SET value_json=json_set(value_json,'$.invoice.issuedAt',?) WHERE id=?").bind(now,order.id).run();
 const claim={id:claimId,orderId:order.id,accountId:order.accountId,orderRevision:order.revision,line:1,currency:order.currency,
  basis:order.lines[0],pierOrigin:order.pierOrigin,pierOrderId:order.pierOrderId,quantity:1,reason:'Historical return',
  condition:'Broken seal',createdBy:f.person.id,createdAt:now,receipts:[],history:[]};
 await h.db.prepare('INSERT INTO bw_return_claims VALUES(?,?,?,?,?)').bind(claimId,order.accountId,order.id,JSON.stringify(claim),claimId).run();
 const browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']});t.after(()=>browser.close());
 const context=await signedContext(browser,h);t.after(()=>context.close());const page=await context.newPage();await page.goto(h.origin+'/app');
 if(new URL(page.url()).pathname==='/setup'){await page.getByLabel('Your name').fill('Supplier owner');await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Finish setup',exact:true}).click()}
 await page.getByRole('button',{name:'Data',exact:true}).click();const card=page.getByRole('region',{name:'Account retention and erasure',exact:true});await card.getByLabel('Trade account',{exact:true}).selectOption('cedar');
 await card.getByLabel('Erasure requester',{exact:true}).fill('Verified account representative');await card.getByLabel('Request channel',{exact:true}).fill('In-app owner review');await card.getByLabel('Identity verification note',{exact:true}).fill('Owner independently verified the representative and scope.');await card.getByLabel('Account erasure reason',{exact:true}).fill('Owner reviewed the request, retained commercial history and all personal data classes.');await card.getByRole('checkbox',{name:'Hold this account’s erasure request',exact:true}).check();
 await captureRegionWidths(page,card,'retention-owner-request');await card.getByRole('button',{name:'Record verified request or hold release',exact:true}).click();await card.getByRole('status').filter({hasText:'Current request: held'}).waitFor();
 await card.getByRole('button',{name:'Preview account erasure',exact:true}).click();await card.getByRole('heading',{name:'Dry-run preview',exact:true}).waitFor();await expect(card.getByText('Legal hold: only access revocation is permitted.',{exact:true})).toBeVisible();await captureRegionWidths(page,card,'retention-held-preview');
 await card.getByLabel('Type ERASE after reviewing this account',{exact:true}).fill('ERASE');await expect(card.getByRole('button',{name:'Erase reviewed personal data',exact:true})).toBeDisabled();await card.getByRole('button',{name:'Revoke access only',exact:true}).click();await card.getByRole('heading',{name:'Erasure receipt',exact:true}).waitFor();assert.equal((await h.request('/api/barrow/state',f.buyer)).status,401);assert.equal((await h.api('/api/barrow/quotes/'+f.quotes[0].id)).thread.find(row=>row.id===f.message.id).body,'Personal note '+f.email);await captureRegionWidths(page,card,'retention-held-access-revoked');
 await card.getByRole('checkbox',{name:'Hold this account’s erasure request',exact:true}).uncheck();await card.getByRole('button',{name:'Record verified request or hold release',exact:true}).click();await card.getByRole('status').filter({hasText:'Current request: released for owner review'}).waitFor();await card.getByRole('button',{name:'Preview account erasure',exact:true}).click();await card.getByRole('heading',{name:'Dry-run preview',exact:true}).waitFor();
 await expect(card.getByText(/Account erasure is blocked until .* because a service case/)).toBeVisible();
 await card.getByLabel('Type ERASE after reviewing this account',{exact:true}).fill('ERASE');
 await expect(card.getByRole('button',{name:'Erase reviewed personal data',exact:true})).toBeDisabled();
 await expireServiceOrder(h,order.id);
 await card.getByRole('button',{name:'Preview account erasure',exact:true}).click();
 await expect(card.getByText('Review every class and floor date. No data has changed.',{exact:true})).toBeVisible();
 await card.getByText('Review individual items and exclusions',{exact:true}).click();await card.getByText('order:cedar-recent',{exact:true}).waitFor();await expect(card.getByText('order:cedar-recent',{exact:true}).locator('..')).toContainText('keep unchanged');await captureRegionWidths(page,card,'retention-financial-floor-and-exclusions');await card.getByText('Review individual items and exclusions',{exact:true}).click();
 await card.getByLabel('Type ERASE after reviewing this account',{exact:true}).fill('ERASE');await captureRegionWidths(page,card,'retention-owner-confirmation');await card.getByRole('button',{name:'Erase reviewed personal data',exact:true}).click();await card.getByRole('heading',{name:'Erasure receipt',exact:true}).waitFor();await expect(card.getByText('Independent journal saved.',{exact:false})).toBeVisible();await captureRegionWidths(page,card,'retention-erased-receipt');
 assert.match((await h.api('/api/barrow/accounts/by-id/cedar')).value.email,/@erased\.invalid$/);assert.equal((await h.api('/api/barrow/orders/cedar-recent')).totalCents,13000);assert.equal((await h.api('/api/barrow/quotes/'+f.quotes[0].id)).thread.find(row=>row.id===f.message.id).body,'[Erased message]');assert.equal((await h.request(f.message.attachment.path)).status,404);assert.equal((await h.request(f.retained.attachment.path)).status,200);
});
