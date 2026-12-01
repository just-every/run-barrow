import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { installation } from '../api/harness.mjs';
import { signedContext } from './browser-helpers.mjs';

test('owner uses the Shopify B2B move-in door to upload, review and apply the customer CSV', async t => {
  const h = await installation({ built: true, https: true });
  t.after(() => h.close());
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.BARROW_CHROMIUM_PATH ? { executablePath: process.env.BARROW_CHROMIUM_PATH } : {}),
    args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'],
  });
  t.after(() => browser.close());
  const context = await signedContext(browser, h);
  const page = await context.newPage();
  await page.goto(h.origin + '/app');
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByLabel('Your name').fill('Supplier owner');
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click();
  }

  await page.getByRole('button', { name: 'Move in', exact: true }).click();
  const importer = page.getByRole('region', { name: 'Shopify B2B customers move-in' });
  await importer.getByLabel('Shopify store domain').fill('northwind-goods.myshopify.com');
  await importer.getByLabel('Shopify Customers CSV').setInputFiles(fileURLToPath(new URL('../../fixtures/shopify-b2b-customers.csv', import.meta.url)));
  await importer.getByRole('button', { name: 'Read customer CSV' }).click();
  await expect(importer).toContainText('Duplicate of row 3');
  await importer.getByRole('checkbox', { name: 'Select row 2', exact: true }).check();
  const mapping = importer.getByRole('group', { name: 'Mapping for row 2' });
  await mapping.getByLabel('Shopify company ID').fill('3778915041302');
  await mapping.getByLabel('Pier customer ID').fill('pier-cedre');
  await mapping.getByRole('checkbox', { name: 'Use this US default address as a ship-to' }).check();
  await importer.getByRole('button', { name: 'Preview Shopify B2B import' }).click();

  const review = importer.getByRole('region', { name: 'Shopify B2B preview' });
  await expect(review).toContainText('1 selected, 14 skipped');
  await expect(review).toContainText('Maison « Cèdre », Inc.');
  await expect(review).toContainText('02108');
  await review.getByText('Fields not imported', { exact: false }).click();
  await expect(review.getByText(/Total Spent.*Note.*Tax Exempt/)).toBeVisible();
  await expect(review).not.toContainText('Dock B');
  const apply = review.getByRole('button', { name: 'Apply reviewed Shopify B2B import' });
  await expect(apply).toBeDisabled();
  await review.getByLabel('Shopify B2B approval reason').fill('Company and ship-to confirmed against source records.');
  await review.getByRole('checkbox', { name: 'I reviewed the mappings, possible duplicates, ship-to choices and omitted data.' }).check();
  await apply.click();

  await expect(importer).toContainText('Shopify B2B import completed.');
  await importer.getByRole('button', { name: 'Replay reviewed Shopify B2B import' }).click();
  await expect(importer).toContainText('Existing Shopify B2B import confirmed.');
  const exported = await h.api('/api/barrow/export.json');
  assert.equal(exported.accounts.length, 1);
  assert.equal(exported.locations.length, 1);
  assert.equal(exported.sourceimports.length, 1);
  await page.setViewportSize({ width: 390, height: 900 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
});
