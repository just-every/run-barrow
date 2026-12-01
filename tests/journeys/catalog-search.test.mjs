import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { accountValue } from '../api/harness.mjs';
import { browserCatalogFixture } from '../fixtures/catalog-search.mjs';
import { signedContext } from './browser-helpers.mjs';

test('a buyer searches 10,000 variants, drafts the selected size and keeps the private SKU from another account', async t => {
  const { h, items, target, buyer } = await browserCatalogFixture(t);
  const email = 'other@example.test';
  await h.command('account.save', { id: 'wren', value: { ...accountValue('wren', email), name: 'Wren Grocery' } });
  const other = await h.signIn(email);
  // Leave the second account unindexed to exercise the normal fresh-install fallback.

  const browser = await chromium.launch({
    headless: true, args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'],
    ...(process.env.BARROW_CHROMIUM_PATH ? { executablePath: process.env.BARROW_CHROMIUM_PATH } : {}),
  });
  t.after(() => browser.close());
  const openCatalog = async cookie => {
    const context = await signedContext(browser, h, cookie);
    t.after(() => context.close());
    const page = await context.newPage();
    await page.goto(h.origin + '/app');
    const search = page.getByRole('search', { name: 'Search private catalog' });
    await expect(search).toBeVisible();
    return { page, search, term: search.getByLabel('Product name or SKU') };
  };

  const { page, search, term } = await openCatalog(buyer.as);
  const results = search.getByRole('list', { name: 'Matching variants' });
  const status = search.getByRole('status');
  await term.fill(target.sku);
  await term.press('Enter');
  await expect(results.getByRole('listitem')).toContainText(target.sku);
  await h.command('catalog.refresh', { accountId: 'cedar' });
  await term.fill('wholesale cotton shirt');
  await term.press('Enter');
  await expect(status).toContainText('Page 1 · 25 matching variants');
  await expect(results.getByRole('listitem').first()).toContainText(items[0].sku);
  const next = search.getByRole('button', { name: 'Next results' });
  await next.focus();
  await next.press('Enter');
  await expect(status).toContainText('Page 2 · 25 matching variants');
  await expect(next).toBeFocused();
  await expect(results.getByRole('listitem').first()).toContainText(items[25].sku);
  await search.getByRole('button', { name: 'Previous results' }).click();
  await expect(results.getByRole('listitem').first()).toContainText(items[0].sku);

  await search.getByLabel('Size', { exact: true }).fill('M');
  await search.getByLabel('Color', { exact: true }).fill('Blue');
  await search.getByLabel('Availability').selectOption('in-stock');
  await search.getByRole('button', { name: 'Search catalog' }).click();
  await expect(status).toContainText('Page 1 · 1 matching variant');
  await expect(results.getByRole('listitem')).toContainText(`${target.sku} · Blue · M`);
  await expect(results.getByRole('listitem')).toContainText('USD 12.00');
  await results.getByRole('button', { name: 'Choose size M', exact: true }).click();
  const matrix = page.getByRole('region', { name: 'Size matrix' });
  const quantity = matrix.getByRole('spinbutton', { name: `Qty quantity for ${target.name}`, exact: true });
  await expect(quantity).toBeFocused();
  await quantity.fill('9');

  await search.getByRole('button', { name: 'Clear search' }).click();
  await term.fill(target.sku.toLowerCase());
  await term.press('Enter');
  await expect(results.getByRole('listitem')).toContainText(target.sku);
  await matrix.getByRole('button', { name: 'Review cart' }).click();
  await expect(quantity).toHaveValue('9');
  const reference = 'Catalog search draft';
  await page.getByLabel('Your purchase order / reference').fill(reference);
  await page.getByRole('button', { name: 'Prepare draft', exact: true }).click();
  const draft = page.locator('article.br-order').filter({ hasText: reference });
  await expect(draft).toContainText('USD 108.00');
  const order = (await h.api('/api/barrow/state', undefined, buyer)).orders.find(order => order.reference === reference);
  assert.equal(order.status, 'draft');
  assert.deepEqual(order.lines.map(({ sku, size, quantity, unitCents }) => ({ sku, size, quantity, unitCents })),
    [{ sku: target.sku, size: 'M', quantity: 9, unitCents: 1200 }]);

  const second = await openCatalog(other);
  await second.page.setViewportSize({ width: 390, height: 1000 });
  await second.term.fill('OAT-1');
  await second.term.press('Enter');
  await expect(second.search.getByRole('list', { name: 'Matching variants' })).toContainText('OAT-1');
  await second.term.fill(target.sku);
  await second.term.press('Enter');
  await expect(second.search.getByRole('status')).toContainText('No matching variants');
  await expect(second.search.getByRole('list', { name: 'Matching variants' })).toHaveCount(0);
  assert.equal(await second.page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await h.api('/api/barrow/catalogue/search?' + new URLSearchParams({ accountId: 'cedar', sku: target.sku, fallback: 'live' }),
    undefined, { as: other, status: 404 });
});
