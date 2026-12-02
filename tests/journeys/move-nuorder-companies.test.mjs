import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium,expect} from '@playwright/test';
import {companyFixture,companyInput,companyRows} from '../api/nuorder-company-fixture.mjs';
import { installation } from '../api/harness.mjs';
import { brandAdminManifests, primary } from '../api/nuorder-brand-admin-fixture.mjs';
import {csv} from '../api/wizcommerce-fixture.mjs';
import {captureRegionWidths,signedContext} from './browser-helpers.mjs';

test('owner reviews company workbook mappings and currency totals, repairs duplicates and requests each pending buyer invitation once',async t=>{
 const {h,input,products,rep}=await companyFixture(t,{built:true,https:true});
 const browser=await chromium.launch({headless:true,...(process.env.BARROW_CHROMIUM_PATH?{executablePath:process.env.BARROW_CHROMIUM_PATH}:{}),args:['--no-sandbox','--use-mock-keychain','--password-store=basic']});t.after(()=>browser.close());const context=await signedContext(browser,h);t.after(()=>context.close());const page=await context.newPage();await page.goto(h.origin+'/app');
 if(new URL(page.url()).pathname==='/setup'){await page.getByLabel('Your name').fill('Supplier owner');await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Finish setup',exact:true}).click()}
 await page.getByRole('button',{name:'Move in',exact:true}).click();await page.getByLabel('Source system',{exact:true}).selectOption('nuorder-companies');const region=page.getByRole('region',{name:'NuORDER companies move-in',exact:true});
 const bad=structuredClone(input),rows=companyRows();rows.push([...rows[1]]);rows[1][5]='Unknown rep';bad.companies.csv=csv(rows);await region.getByLabel('NuORDER companies source',{exact:true}).fill(JSON.stringify(bad));await region.getByRole('button',{name:'Preview NuORDER companies import',exact:true}).click();await expect(region).toContainText('Duplicate customer code store-a');await expect(region).toContainText('Unknown rep');await expect(region.getByRole('button',{name:'Apply reviewed NuORDER companies import',exact:true})).toBeDisabled();
 const workbook=companyInput(products.customer.id,rep.id,'xls');await region.getByLabel('Choose NuORDER companies manifest').setInputFiles({name:'synthetic-barrow-91.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(workbook))});await region.getByRole('button',{name:'Preview NuORDER companies import',exact:true}).click();await expect(region).toContainText('Source and planned totals match.');await expect(region.getByRole('table',{name:'Company and buyer reconciliation'})).toContainText('companies');await expect(region).toContainText('Alder buyer');await expect(region).toContainText('Birch buyer');await expect(region).toContainText('zero per-order limit');
 await region.getByText('Review company mappings and terms',{exact:true}).click();await expect(region).toContainText('"termsDays": 45');await expect(region).toContainText('"currency": "CAD"');await region.getByText('Review billing and delivery locations',{exact:true}).click();await expect(region).toContainText('South store');await region.getByText('Review referenced book currency totals',{exact:true}).click();await expect(region).toContainText('7200');await expect(region).toContainText('6500');assert.equal((await h.api('/api/barrow/export.json')).accounts.some(account=>account.id==='alder'),false);await captureRegionWidths(page,region,'nuorder-company-review');
 await region.getByLabel('NuORDER companies approval reason').fill('Owner reviewed both companies, six addresses, currency books and each zero-limit purchaser invitation.');await region.getByRole('checkbox').check();await region.getByRole('button',{name:'Apply reviewed NuORDER companies import',exact:true}).click();await expect(region).toContainText('NuORDER companies import completed.');const pending=region.getByRole('region',{name:'Imported pending invitations'});await expect(pending).toContainText('Alder buyer · alder · invitation requested');await expect(pending).toContainText('Birch buyer · birch · invitation requested');
 const sent=h.mail.deliveries.length;await region.getByRole('button',{name:'Replay reviewed NuORDER companies import',exact:true}).click();await expect(region).toContainText('Replay confirmed');assert.equal(h.mail.deliveries.length,sent);assert.equal((await h.api('/api/barrow/company/members?accountId=alder')).members.length,0);await captureRegionWidths(page,region,'nuorder-company-pending-invitations');
 assert.deepEqual(await region.locator('button').evaluateAll(buttons=>buttons.filter(button=>!button.textContent?.trim()).map(button=>button.getAttribute('aria-label'))),[]);
});

test('owner applies downloaded Brand Admin files through Move in and the existing buyer sees an active membership without accepting an invitation',async t=>{
 const h=await installation({built:true,https:true});t.after(()=>h.close());
 await h.command('account.save',{id:'seed-book',value:{name:'Reviewed price sheet',email:'reviewed-book@example.com',pierCustomerId:'synthetic-customer',termsDays:30,minimumCents:0,prices:[]}});
 const buyerCookie=await h.signIn(primary(1)), mailBefore=h.mail.requests.length;
 const {people}=await brandAdminManifests('synthetic-customer');
 const browser=await chromium.launch({headless:true,...(process.env.BARROW_CHROMIUM_PATH?{executablePath:process.env.BARROW_CHROMIUM_PATH}:{}),args:['--no-sandbox','--use-mock-keychain','--password-store=basic']});t.after(()=>browser.close());
 const owner=await signedContext(browser,h);t.after(()=>owner.close());
 const page=await owner.newPage();await page.goto(h.origin+'/app');
 if(new URL(page.url()).pathname==='/setup'){await page.getByLabel('Your name').fill('Supplier owner');await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Finish setup',exact:true}).click()}
 await page.getByRole('button',{name:'Move in',exact:true}).click();
 await page.getByLabel('Source system',{exact:true}).selectOption('nuorder-companies');
 const region=page.getByRole('region',{name:'NuORDER companies move-in',exact:true});
 await region.getByLabel('Choose NuORDER companies manifest').setInputFiles({name:'firth-and-flax.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(people))});
 await region.getByRole('button',{name:'Preview NuORDER companies import'}).click();
 const table=region.getByRole('table',{name:'Company and buyer reconciliation'});
 await expect(table.getByRole('row',{name:'buyers 71 68 3'})).toBeVisible();
 await expect(table.getByRole('row',{name:'locations 110 108 2'})).toBeVisible();
 await region.getByText('Review excluded source rows and reasons').click();
 await expect(region).toContainText('Barrow only supports US delivery and billing addresses.');
 await region.getByLabel('NuORDER companies approval reason').fill('Owner reviewed native price sheets, addresses and existing buyer access.');
 await region.getByRole('checkbox').check();
 await region.getByRole('button',{name:'Apply reviewed NuORDER companies import'}).click();
 await expect(region).toContainText('Reviewed active memberships are available.');
 assert.equal(h.mail.requests.length,mailBefore);
 const buyer=await signedContext(browser,h,buyerCookie);t.after(()=>buyer.close());
 const buyerPage=await buyer.newPage();await buyerPage.goto(h.origin+'/app');
 await buyerPage.getByRole('button',{name:'Company',exact:true}).click();
 const members=buyerPage.getByRole('region',{name:'Company users',exact:true});
 await expect(members).toContainText('Café 雪 Buyer 01');
 await expect(members).toContainText('active');
 await expect(buyerPage.getByRole('heading',{name:'Company buyer invitation'})).toHaveCount(0);
});
