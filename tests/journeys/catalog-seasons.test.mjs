import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import { accountValue, installation } from '../api/harness.mjs';
import { editSeasonalWorkbook, seasonalPier } from '../fixtures/seasonal-catalog.mjs';
import { captureRegionWidths, signedContext } from './browser-helpers.mjs';

test('supplier stages, previews and schedules a company assortment, then opens its retirement review in Orders', async t => {
 const stock = seasonalPier([
  { id: 'oat', sku: 'OAT-1', name: 'Original toasted oat granola', unit: 'case' },
  { id: 'rye', sku: 'RYE-1', name: 'Rye crisps', unit: 'case' },
 ], ['cedar-pier']);
 const h = await installation({ ...stock, built: true, https: true }); t.after(() => h.close());
 const value = accountValue('cedar-pier');
 await h.command('account.save', { id: 'cedar', value: { ...value, prices: [...value.prices, { sku: 'RYE-1', unitCents: 6300, minQty: 1 }] } });
 const buyer = { as: await h.signIn(value.email) };
 const draft = await h.command('order.prepare', { accountId: 'cedar', reference: 'UI-OPEN-PO', lines: [{ sku: 'OAT-1', quantity: 2 }] }, buyer);
 await h.command('order.submit', { orderId: draft.id, revision: draft.revision }, buyer);

 const seasons = '/api/barrow/catalog-maintenance/seasons';
 const starter = await h.request('/api/barrow/catalog-maintenance/export.xlsx');
 assert.equal(starter.status, 200);
 const winterWorkbook = editSeasonalWorkbook(new Uint8Array(await starter.arrayBuffer()), { C2: 'Winter oats', D2: 'Natural', E2: 'Case', J3: 'removed' });
 const winter = await h.api(seasons + '/stage', {
  accountId: 'cedar', name: 'Winter Merchandising', revision: null, effectiveAt: new Date(Date.now() + 15000).toISOString(),
  workbook: { name: 'winter-assortment.xlsx', base64: winterWorkbook.toString('base64') },
 });
 const winterReview = { accountId: 'cedar', revision: winter.revision, buyerId: (await h.api('/api/barrow/state', undefined, buyer)).actor.id };
 const { fingerprint } = await h.api(seasons + '/preview', winterReview);
 await h.api(seasons + '/schedule', { ...winterReview, fingerprint });

 const browser = await chromium.launch({
  headless: true, ...(process.env.BARROW_CHROMIUM_PATH ? { executablePath: process.env.BARROW_CHROMIUM_PATH } : {}),
  args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'],
 }); t.after(() => browser.close());
 const context = await signedContext(browser, h); t.after(() => context.close());
 const page = await context.newPage();
 await page.goto(h.origin + '/app');
 if (new URL(page.url()).pathname === '/setup') {
  await page.getByLabel('Your name').fill('Supplier owner');
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Finish setup', exact: true }).click();
 }
 await expect.poll(async () => (await h.api(seasons + '?accountId=cedar')).active?.revision, { timeout: 20000 }).toBe(winter.revision);
 await page.getByRole('button', { name: 'Move in', exact: true }).click();
 const download = page.waitForEvent('download');
 await page.getByRole('link', { name: 'Download XLSX workbook', exact: true }).click();
 const workbook = await download;
 assert.equal(await workbook.failure(), null);
 const buffer = editSeasonalWorkbook(await readFile(await workbook.path()), { J2: 'removed', C3: 'Spring crisps', D3: 'Gold', E3: 'Case' });
 await page.getByLabel('Catalog workbook', { exact: true }).setInputFiles({
  name: 'spring-assortment.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer,
 });

 const seasonal = page.getByRole('region', { name: 'Scheduled seasonal assortments' });
 await seasonal.getByLabel('Trade account', { exact: true }).selectOption('cedar');
 await seasonal.getByLabel('Season name').fill('Spring Merchandising');
 await seasonal.getByLabel('Effective date and time (UTC)').fill(new Date(Date.now() + 86400000).toISOString().slice(0, 16));
 await seasonal.getByRole('button', { name: 'Stage seasonal assortment' }).click();
 await expect(seasonal.getByText('Staged Spring Merchandising. Choose a buyer to review the assortment.')).toBeVisible();
 await seasonal.getByLabel('Preview as buyer').selectOption({ label: 'Trade buyer · ' + value.email });
 await seasonal.getByRole('button', { name: 'Preview buyer assortment' }).click();
 await expect(seasonal.getByRole('table', { name: 'Buyer assortment' })).toContainText('RYE-1');
 await expect(seasonal.getByRole('table', { name: 'Buyer assortment' })).not.toContainText('OAT-1');
 await expect(seasonal.getByText('UI-OPEN-PO', { exact: false })).toBeVisible();
 await captureRegionWidths(page, seasonal, 'seasonal-buyer-preview');
 await page.setViewportSize({ width: 390, height: 1000 });
 await seasonal.getByRole('button', { name: 'Schedule reviewed assortment' }).click();
 await expect(seasonal.getByText(/Spring Merchandising is scheduled for/)).toBeVisible();

 await page.getByRole('button', { name: 'Orders', exact: true }).click();
 await page.getByText('Review seasonal retirements', { exact: true }).click();
 const review = page.getByRole('group', { name: 'Seasonal retirement review' });
 await review.getByLabel('Trade account', { exact: true }).selectOption('cedar');
 await review.getByRole('button', { name: /Review Spring Merchandising/ }).click();
 await expect(page.getByRole('heading', { name: 'Open orders and prebooks to review' })).toBeVisible();
 await expect(page.getByText('OAT-1 · Original toasted oat granola · 2 case open', { exact: true })).toBeVisible();

 const buyerContext = await signedContext(browser, h, buyer.as); t.after(() => buyerContext.close());
 const buyerPage = await buyerContext.newPage();
 await buyerPage.setViewportSize({ width: 390, height: 1000 });
 await buyerPage.goto(h.origin + '/app');
 await buyerPage.getByRole('button', { name: 'Catalog', exact: true }).click();
 await expect(buyerPage.getByText('Seasonal assortment · Winter Merchandising', { exact: true })).toBeVisible();
 await expect(buyerPage.getByText('Winter oats · Natural · Case', { exact: true })).toBeVisible();
 await expect(buyerPage.getByLabel('Product for stock notice').getByRole('option')).toHaveText(['OAT-1']);
});
