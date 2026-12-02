import assert from 'node:assert/strict';
import {chromium,expect} from '@playwright/test';
import {shipmentTrackingFixture,trackedReplacement} from '../api/shipment-tracking-fixture.mjs';
import {captureRegionWidths,signedContext} from './browser-helpers.mjs';

export async function proveShipmentTrackingScreens(t) {
 const f=await shipmentTrackingFixture(t,{built:true}),{h,buyer,order,event,set}=f;
 const browser=await chromium.launch({headless:true,...(process.env.BARROW_CHROMIUM?{executablePath:process.env.BARROW_CHROMIUM}:{}),args:['--no-sandbox','--use-mock-keychain','--password-store=basic']});t.after(()=>browser.close());
 const supplier=await signedContext(browser,h),buyerContext=await signedContext(browser,h,buyer.as);t.after(()=>supplier.close());t.after(()=>buyerContext.close());
 const page=await supplier.newPage();await page.goto(h.origin+'/app');
 if(new URL(page.url()).pathname==='/setup'){await page.getByLabel('Your name').fill('Supplier owner');await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Finish setup',exact:true}).click()}
 async function open(p){await p.getByRole('button',{name:'Orders',exact:true}).click();const card=p.locator('article.br-order').filter({hasText:'Reference: '+order.reference});await card.getByText('Package tracking',{exact:true}).click();const region=card.getByRole('region',{name:'Package tracking '+order.id,exact:true});await expect(region.getByRole('heading',{name:'Packages and delivery',exact:true})).toBeVisible();return region}
 let region=await open(page);await expect(region).toContainText('No packages tracked. Delivery unknown.');
 await region.getByText('Link a dispatched package',{exact:true}).click();await region.getByLabel('Pier shipment',{exact:true}).selectOption(f.shipment.id);
 for(const [n,quantity] of [[1,'4'],[2,'6']]){await region.getByLabel('EasyPost tracker identity',{exact:true}).fill('trk_syntheticbarrow'+n);await region.getByLabel('Carrier',{exact:true}).fill('UPS');await region.getByLabel('Tracking code',{exact:true}).fill('synthetic-barrow-'+n);await region.getByLabel('OAT-1 package base quantity',{exact:true}).fill(quantity);await region.getByRole('button',{name:'Link package',exact:true}).click();await expect(region.getByRole('article',{name:'Package synthetic-barrow-'+n,exact:true})).toBeVisible()}
 const first=region.getByRole('article',{name:'Package synthetic-barrow-1',exact:true}),second=region.getByRole('article',{name:'Package synthetic-barrow-2',exact:true});
 set(1,[event('delivered','2031-01-15T10:00:00Z','Carrier confirmed delivery'),event('in_transit','2031-01-15T07:00:00Z','Older delayed scan','delayed')]);await first.getByRole('button',{name:'Refresh carrier status',exact:true}).click();await expect(first).toContainText('Status: delivered');await expect(second).toContainText('delivered unknown');await expect(second).toContainText('estimated 2031-01-16T18:00:00.000Z');await expect(second.getByRole('link',{name:'Open carrier tracking',exact:true})).toHaveAttribute('href','https://track.easypost.com/synthetic-barrow-2');
 set(2,[event('in_transit','2031-01-15T11:00:00Z','Carrier delay','delayed')]);await second.getByRole('button',{name:'Refresh carrier status',exact:true}).click();await expect(second).toContainText('Carrier delay');
 await captureRegionWidths(page,region,'shipment-tracking-supplier');
 const delay=event('in_transit','2031-01-15T11:00:00Z','Carrier delay','delayed');
 set(2,[delay,event('out_for_delivery','2031-01-15T10:00:00Z','Older out for delivery scan'),delay]);
 await second.getByRole('button',{name:'Refresh carrier status',exact:true}).click();await expect(second).toContainText('Older out for delivery scan');
 const orderCard=page.locator('article.br-order').filter({hasText:'Reference: '+order.reference});
 await orderCard.getByText('Order follow-through',{exact:true}).click();
 const trace=orderCard.getByRole('region',{name:'Order follow-through '+order.id,exact:true});
 await expect(trace).toContainText('UPS synthetic-barrow-1 · Delivered');await expect(trace).toContainText('UPS synthetic-barrow-2 · Delayed');
 await expect(trace.getByText(/^open · owner /)).toHaveCount(1);
 const exception=trace.getByRole('article',{name:'Carrier exception UPS synthetic-barrow-2',exact:true});
 const source=await f.trace(),openTask=source.tasks.find(task=>task.status==='open');
 await expect(exception).toContainText('owner '+source.people[openTask.ownerId]);
 await exception.getByText('Review next action',{exact:true}).click();
 await expect(exception.getByLabel('Next-action draft',{exact:true})).toHaveValue(openTask.suggestedDraft);
 const save=exception.getByRole('button',{name:'Save reviewed next action',exact:true}),mail=h.mail.requests.length;
 await expect(save).toBeDisabled();await exception.getByRole('checkbox').check();await save.click();
 await expect(exception).toContainText('Reviewed next action: '+openTask.suggestedDraft);
 assert.equal(h.mail.requests.length,mail);await captureRegionWidths(page,trace,'order-followthrough-parcel-delay');
 await exception.getByText('Review next action',{exact:true}).click();
 await expect(save).toBeDisabled();await exception.getByRole('checkbox').check();
 set(2,[event('in_transit','2031-01-15T11:30:00Z','Carrier confirmed the delay is ongoing','delayed')]);
 await second.getByRole('button',{name:'Refresh carrier status',exact:true}).click();
 await expect(second).toContainText('Carrier confirmed the delay is ongoing');
 await trace.getByRole('button',{name:'Refresh order exceptions',exact:true}).click();
 await expect(trace).toContainText('Carrier confirmed the delay is ongoing');
 await exception.getByText('Review next action',{exact:true}).click();
 await expect(exception.getByLabel('Next-action draft',{exact:true})).toHaveValue(/delayed as of 2031-01-15T11:30:00/);
 await expect(exception.getByRole('checkbox')).not.toBeChecked();
 await expect(save).toBeDisabled();
 const bp=await buyerContext.newPage();await bp.goto(h.origin+'/app');let buyerRegion=await open(bp);await expect(buyerRegion.getByRole('button',{name:'Link package',exact:true})).toHaveCount(0);await expect(buyerRegion.getByRole('link',{name:'Open carrier tracking',exact:true})).toHaveCount(2);
 const missing=buyerRegion.getByRole('article',{name:'Package synthetic-barrow-2',exact:true});await missing.getByLabel('Missing-package report',{exact:true}).fill('The second package has not arrived. Please keep this dispute assigned.');await missing.getByRole('button',{name:'Report missing package',exact:true}).click();await expect(buyerRegion).toContainText('Buyer delivery dispute UPS synthetic-barrow-2');await expect(buyerRegion).toContainText('open · supplier follow-up assigned');await expect(buyerRegion.getByRole('article',{name:'Package synthetic-barrow-1',exact:true})).toContainText('Status: delivered');await expect(missing).toContainText('delivered unknown');
 await captureRegionWidths(bp,buyerRegion,'shipment-tracking-buyer-dispute');
 f.down(true);await second.getByRole('button',{name:'Refresh carrier status',exact:true}).click();await expect(region.getByRole('alert')).toContainText('authenticated carrier source did not answer');assert.equal((await f.view()).tasks.find(t=>t.id.startsWith('dispute:')).status,'open');f.down(false);
 await page.reload();region=await open(page);await expect(region).toContainText('Buyer delivery dispute UPS synthetic-barrow-2');
 const card=page.locator('article.br-order').filter({hasText:'Reference: '+order.reference});await card.getByText('Order timeline',{exact:true}).click();await expect(card).toContainText('Carrier delivered');await expect(card).toContainText('EasyPost');await captureRegionWidths(page,card,'shipment-tracking-timeline');
 await page.getByRole('button',{name:'Data',exact:true}).click();const report=page.locator('div.br-card').filter({has:page.getByRole('heading',{name:'Fulfillment & backorders',exact:true})}).last();await expect(report).toContainText('verified delivered 4');await expect(report).toContainText('delivered by promise 4');await captureRegionWidths(page,report,'shipment-tracking-fulfillment');
 const related=await trackedReplacement(f);await page.reload();await page.getByRole('button',{name:'Orders',exact:true}).click();const original=page.locator('article.br-order').filter({has:page.locator('summary').filter({hasText:'Substitution 1:'})});await original.locator('summary').filter({hasText:'Substitution 1:'}).click();await expect(original).toContainText('Carrier delivery at offer: Unknown');await expect(original).toContainText('Unknown: no source-confirmed replacement carrier delivery.');await original.getByText('Order timeline',{exact:true}).click();await expect(original).toContainText('Replacement carrier delivery confirmed');await expect(original).toContainText(related.replacement.id);await captureRegionWidths(page,original,'shipment-tracking-replacement-disclosure');
}
