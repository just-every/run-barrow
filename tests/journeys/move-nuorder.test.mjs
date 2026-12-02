import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium,expect} from '@playwright/test';
import {sparkFixture} from '../api/sparklayer-fixture.mjs';
import {nuorderInput,nuorderNetworkEdge} from '../api/nuorder-fixture.mjs';
import {captureRegionWidths,signedContext} from './browser-helpers.mjs';

test('owner uploads mapped NuORDER sources, reviews exact reconciliation and applies retained history once',async t=>{
 const {h}=await sparkFixture(t,{built:true,https:true,clock:'2026-10-28T12:00:00Z',socketEdge:true,networkEdge:nuorderNetworkEdge(request=>new URL(request.url).hostname==='media.example.test'?new Response('Missing',{status:404}):undefined)}),input=nuorderInput('xlsx');
 input.images.push({...input.images[0],name:'OAT_Natural_2.jpg'},{...input.images[0],name:'GRAIN_Natural_3.jpg'});
 input.images.push({name:'OAT_Natural_4.jpg',url:'https://media.example.test/missing.jpg',style:'OAT'});input.retrieveImages=true;input.imageHosts=['media.example.test'];input.priceBooks=[{customerId:'store-1',file:{name:'current-prices.csv',csv:'Product ID,Currency,Wholesale Price,Minimum Quantity\nproduct-1,USD,72.00,2\n'}}];
 input.receivables={file:{name:'reviewed-ledger.csv',csv:'Invoice ID,Order Number,Company Code,Currency,Balance\ninvoice-1,NU-1,store-1,USD,100.00\ninvoice-2,NU-2,store-1,CAD,70.00\n'},mappings:{'invoice-1':'retain-history','invoice-2':'retain-history'},dispositions:{'invoice-1':'Retain the source ledger; no native invoice or collection.','invoice-2':'Retain the source ledger; no native invoice or collection.'}};
 const browser=await chromium.launch({headless:true,...(process.env.BARROW_CHROMIUM_PATH?{executablePath:process.env.BARROW_CHROMIUM_PATH}:{}),args:['--no-sandbox','--use-mock-keychain','--password-store=basic']});t.after(()=>browser.close());
 const context=await signedContext(browser,h);t.after(()=>context.close());const page=await context.newPage();await page.goto(h.origin+'/app');
 if(new URL(page.url()).pathname==='/setup'){await page.getByLabel('Your name').fill('Supplier owner');await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Finish setup',exact:true}).click()}
 await page.getByRole('button',{name:'Move in',exact:true}).click();await page.getByLabel('Source system',{exact:true}).selectOption('nuorder');const region=page.getByRole('region',{name:'NuORDER move-in',exact:true});
 await region.getByLabel('Choose NuORDER manifest').setInputFiles({name:'synthetic-barrow-61.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(input))});
 await region.getByRole('button',{name:'Preview NuORDER import',exact:true}).click();const preview=region.getByRole('region',{name:'NuORDER preview',exact:true});await expect(preview).toContainText('Source and planned totals match.');await expect(preview).toContainText('26000');await expect(preview).toContainText('7000');await expect(preview).toContainText('NuORDER retailer-network orders stop arriving at cutover');
 assert.equal((await h.api('/api/barrow/imports/nuorder')).history.length,0);await expect(region.getByRole('button',{name:'Apply reviewed NuORDER import',exact:true})).toBeDisabled();
 await expect(preview.getByRole('table',{name:'Supplied current price books, in exact currency cents'})).toContainText('7200');await region.getByText('Review product coverage and image slots',{exact:true}).click();await expect(preview).toContainText('OAT-1');await expect(preview).toContainText('"slot": 1');await expect(preview).toContainText('"slot": 2');await expect(preview).toContainText('GRAIN_Natural_3.jpg');await expect(preview).toContainText('held privately');await expect(preview).toContainText('Image retrieval returned HTTP 404');await captureRegionWidths(page,region,'nuorder-reviewed-image-slots');
 await region.getByLabel('NuORDER approval reason').fill('Owner reviewed mapped products, exact USD and CAD history and primary image.');await region.getByRole('checkbox').check();await region.getByRole('button',{name:'Apply reviewed NuORDER import',exact:true}).click();await expect(region).toContainText('NuORDER import completed.');
 await region.getByRole('button',{name:'Replay reviewed NuORDER import',exact:true}).click();await expect(region).toContainText('Replay confirmed');assert.equal((await h.api('/api/barrow/imports/nuorder')).history.length,2);await captureRegionWidths(page,region,'nuorder-completed-replay');
 assert.deepEqual(await region.locator('button').evaluateAll(buttons=>buttons.filter(button=>!button.textContent?.trim()).map(button=>button.getAttribute('aria-label'))),[]);
 await page.getByRole('button',{name:'Orders',exact:true}).click();
 await page.getByText('Imported NuORDER orders',{exact:true}).click();
 const ownerHistory=page.getByRole('region',{name:'Imported NuORDER orders',exact:true});
 await expect(ownerHistory).toContainText('PO PO-100');
 await expect(ownerHistory).toContainText('OAT-1 · 4 units at USD');
 const buyer=await signedContext(browser,h,await h.signIn('buyer@example.test'));t.after(()=>buyer.close());
 const buyerPage=await buyer.newPage();await buyerPage.goto(h.origin+'/app');
 await buyerPage.getByRole('button',{name:'Orders',exact:true}).click();
 await buyerPage.getByText('Imported NuORDER orders',{exact:true}).click();
 const buyerHistory=buyerPage.getByRole('region',{name:'Imported NuORDER orders',exact:true});
 await expect(buyerHistory).toContainText('PO PO-100');
 await expect(buyerHistory).toContainText('OAT-1 · 4 units at USD');
 await expect(buyerHistory).not.toContainText('Retain this source field');
 await page.getByRole('button',{name:'Move in',exact:true}).click();
 await page.getByLabel('Source system',{exact:true}).selectOption('nuorder');
 const bad=structuredClone(input);bad.authority.customers['store-1']='missing';await region.getByLabel('NuORDER source',{exact:true}).fill(JSON.stringify(bad));await region.getByRole('button',{name:'Preview NuORDER import',exact:true}).click();await expect(region).toContainText('Missing mapped account missing');await expect(region.getByRole('button',{name:'Apply reviewed NuORDER import',exact:true})).toBeDisabled();await captureRegionWidths(page,region,'nuorder-unresolved-account');
 await page.getByRole('button',{name:'Line sheets',exact:true}).click();const sheets=page.getByRole('region',{name:'Seasonal line sheets'});await sheets.getByText('Publish seasonal line sheet',{exact:true}).click();await sheets.getByLabel('Sheet name',{exact:true}).fill('NuORDER source presentation');await sheets.getByLabel('Season',{exact:true}).fill('Spring 2027');await sheets.getByLabel('Sheet prices',{exact:true}).selectOption('wholesale');await sheets.getByLabel('Ship start',{exact:true}).fill('2027-01-01');await sheets.getByLabel('Ship end',{exact:true}).fill('2027-01-31');await sheets.getByLabel('Variant SKUs',{exact:true}).fill('OAT-1');await sheets.getByLabel('Presentation collections',{exact:true}).fill(JSON.stringify({title:'Rebuilt spring presentation',introduction:'Owner-reviewed NuORDER assortment.',sections:[{title:'Pantry collection',text:'Products rebuilt from the approved source mapping.',skus:['OAT-1']}]}));await sheets.getByRole('button',{name:'Publish for this account',exact:true}).click();await sheets.getByRole('button',{name:'NuORDER source presentation · Spring 2027 · USD',exact:true}).click();const published=sheets.getByRole('article',{name:'Published line sheet'});await expect(published).toContainText('Rebuilt spring presentation');await expect(published).toContainText('Pantry collection');await published.getByRole('link',{name:'OAT-1 · View product',exact:true}).click();await expect(published.locator('[data-sku="OAT-1"]')).toBeVisible();const pdfResponse=await h.request(await published.getByRole('link',{name:'Account PDF',exact:true}).getAttribute('href'));assert.equal(pdfResponse.status,200);const document=Buffer.from(await pdfResponse.arrayBuffer()).toString('latin1');assert.match(document,/Rebuilt spring presentation/);assert.match(document,/\/Subtype \/Image/);await captureRegionWidths(page,published,'nuorder-rebuilt-presentation');

});
