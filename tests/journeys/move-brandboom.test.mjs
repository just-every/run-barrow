import { readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { brandboomFixture, brandboomOrders } from '../api/brandboom-fixture.mjs';
import { captureRegionWidths, signedContext } from './browser-helpers.mjs';

test('owner uploads Brandboom files, reviews duplicate names and addresses, then downloads the journal original',async t=>{
 const {h,input}=await brandboomFixture(t,{built:true,https:true});
 const browser=await chromium.launch({headless:true,...(process.env.BARROW_CHROMIUM_PATH?{executablePath:process.env.BARROW_CHROMIUM_PATH}:{}),args:['--no-sandbox','--use-mock-keychain','--password-store=basic']});
 t.after(()=>browser.close());
 const context=await signedContext(browser,h);t.after(()=>context.close());
 const page=await context.newPage();await page.goto(h.origin+'/app');
 if(new URL(page.url()).pathname==='/setup') {
  await page.getByLabel('Your name').fill('Supplier owner');
  await page.getByRole('checkbox').check();
  await page.getByRole('button',{name:'Finish setup',exact:true}).click();
 }
 await page.getByRole('button',{name:'Move in',exact:true}).click();
 await page.getByLabel('Source system',{exact:true}).selectOption('brandboom');
 const region=page.getByRole('region',{name:'Brandboom move-in',exact:true});
 await expect(region).toContainText('Edit Products permission');
 const orders=brandboomOrders('xlsx');
 for(const [label,file,mimeType] of [
  ['Product XLS',input.products,'application/vnd.ms-excel'],
  ['Customer XLS',input.customers,'application/vnd.ms-excel'],
  ['Order CSV or Excel',orders,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
 ]) await region.getByLabel(label,{exact:true}).setInputFiles({name:file.name,mimeType,buffer:Buffer.from(file.base64,'base64')});
 await region.getByLabel('Brandboom showroom ID').fill(input.tenant);
 await region.getByLabel('Brandboom ID and template mappings (JSON)').fill(JSON.stringify({
  accounts:input.accounts,skus:input.skus,statuses:input.statuses,nativeAccounts:input.nativeAccounts,
  orders:{sheet:orders.sheet,columns:orders.columns},
 }));
 await region.getByRole('button',{name:'Preview Brandboom import',exact:true}).click();
 const preview=region.getByRole('region',{name:'Brandboom preview',exact:true});
 const companies=preview.getByRole('table',{name:'Brandboom customer ID mappings'});
 await expect(companies.getByRole('row',{name:'00301 Cedar Street Pantry cedar'})).toBeVisible();
 await expect(companies.getByRole('row',{name:'00302 Cedar Street Pantry west'})).toBeVisible();
 await expect(preview.getByRole('table',{name:'Billing and shipping address review'})).toContainText('200 Court Street');
 await expect(preview.getByRole('table',{name:'Open order merchandise values, in exact currency cents'})).toContainText('13000');
 await expect(preview).toContainText('Missing image');
 await expect(preview).toContainText('Missing lookbook');
 const apply=region.getByRole('button',{name:'Apply reviewed Brandboom import',exact:true});
 await expect(apply).toBeDisabled();
 await captureRegionWidths(page,region,'brandboom-address-review');
 await region.getByLabel('Brandboom approval reason').fill('Reviewed customer IDs, addresses and open merchandise.');
 await region.getByRole('checkbox').check();
 await apply.click();
 await expect(region).toContainText('Brandboom import completed.');
 await region.getByRole('button',{name:'Load Brandboom journal'}).click();
 await region.getByText(input.tenant,{exact:false}).click();
 await expect(region.getByText('Source field diagnostics',{exact:true})).toHaveCount(2);
 const downloadEvent=page.waitForEvent('download');
 await region.getByRole('button',{name:'Download orders.xlsx',exact:true}).click();
 const download=await downloadEvent;
 assert.equal(download.suggestedFilename(),orders.name);
 assert.deepEqual(await readFile(await download.path()),Buffer.from(orders.base64,'base64'));
});
