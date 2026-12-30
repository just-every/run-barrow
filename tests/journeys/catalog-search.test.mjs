import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { accountValue } from '../api/harness.mjs';
import { browserCatalogFixture } from '../fixtures/catalog-search.mjs';
import { signedContext } from './browser-helpers.mjs';

test('a buyer searches 10,000 variants, drafts the selected size and keeps the private SKU from another account', async t => {
  const { h, items, target, added, sizes, setTargetStock, value, buyer } = await browserCatalogFixture(t);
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
  setTargetStock('30');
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
  await expect(quantity).toHaveAttribute('title', `${target.sku} · 30 available`);
  const previousStyles = matrix.getByRole('button', { name: 'Previous styles' });
  const nextStyles = matrix.getByRole('button', { name: 'Next styles' });
  await nextStyles.press('Enter');
  await expect(nextStyles).toBeDisabled();
  await expect(nextStyles).toBeFocused();
  await previousStyles.press('Enter');
  await quantity.fill('-1');
  await page.getByRole('button', { name: 'Prepare draft', exact: true }).click();
  const summary = page.getByRole('region', { name: 'Review these problems', exact: true });
  await expect(summary).toBeFocused();
  await expect(summary.getByRole('link')).toHaveCount(1);
  await summary.getByRole('link', { name: new RegExp(target.sku) }).press('Enter');
  await expect(quantity).toBeFocused();
  await quantity.fill('9');

  await search.getByRole('button', { name: 'Clear search' }).click();
  await term.fill(target.sku.toLowerCase());
  await term.press('Enter');
  await expect(results.getByRole('listitem')).toContainText(target.sku);

  // This scale fixture exceeds the account editor's public batch cap. Change its
  // revision while the buyer's page and the supplier-refreshed index are open.
  const prices = value.prices.map(price => price.sku === target.sku ? { ...price, unitCents: 1250 } : price);
  prices.push(...[added, ...sizes].map(item => ({ sku: item.sku, unitCents: 1900, minQty: 1 })));
  await h.db.prepare('UPDATE bw_accounts SET value_json=?,revision=? WHERE id=?')
    .bind(JSON.stringify({ ...value, prices }), 'synthetic-barrow-updated-book', 'cedar').run();
  await term.press('Enter');
  await expect(results.getByRole('listitem')).toContainText('USD 12.50');
  await term.fill(added.sku);
  await term.press('Enter');
  await expect(results.getByRole('listitem')).toContainText(added.sku);
  await expect(results.getByRole('listitem')).toContainText('USD 19.00');
  await results.getByRole('button', { name: 'Choose variant', exact: true }).click();
  const addedQuantity = matrix.getByRole('spinbutton', { name: 'L quantity for Blue woven shirt', exact: true });
  await expect(addedQuantity).toBeFocused();
  await addedQuantity.fill('1');

  // Each size keeps its own expected receipts and dates, apart from the stock available now.
  await term.fill('TEE-M');
  await term.press('Enter');
  await expect(results.getByRole('listitem')).toContainText('TEE-M');
  await results.getByRole('button', { name: 'Choose variant', exact: true }).click();
  await expect(matrix.getByRole('spinbutton', { name: 'M quantity for Cotton tee', exact: true })).toBeFocused();
  const card = page.getByRole('complementary', { name: 'Selected style: Cotton tee', exact: true });
  const viewport = page.viewportSize();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(card).toBeVisible();
    assert.deepEqual(await card.locator('.br-size-stock > div').evaluateAll(rows => rows.map(row => [row.querySelector('dt').textContent, row.querySelector('dd').textContent])),
      [['S', '20'], ['M', '8']]);
    assert.deepEqual(await card.locator('.br-size-incoming > div').evaluateAll(rows => rows.flatMap(row => [...row.querySelectorAll('dd')].map(receipt =>
      [row.querySelector('dt').textContent, receipt.textContent.trim().split(' ')[0], receipt.querySelector('time')?.dateTime ?? null]))),
    [['S', '6', '2027-04-10'], ['S', '2', '2027-04-24'], ['S', '7', null], ['M', '5', '2027-04-10']], await card.innerText());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  }
  await page.setViewportSize(viewport);

  await matrix.getByRole('button', { name: 'Review cart' }).click();
  await expect(quantity).toHaveValue('9');
  await expect(addedQuantity).toHaveValue('1');
  await matrix.getByRole('button', { name: 'Browse styles' }).click();
  await page.getByRole('button', { name: 'Paste or upload CSV' }).click();
  const upload = page.getByRole('dialog', { name: 'Add lines by paste or CSV' });
  await upload.getByLabel('Upload CSV').setInputFiles({
    name: 'buyer-cart.csv', mimeType: 'text/csv', buffer: Buffer.from('sku,quantity,buyerSku\nOAT-1,2,CEDAR-OATS\n'),
  });
  await upload.getByRole('button', { name: 'Merge into cart' }).click();
  await expect(upload).toHaveCount(0);
  await expect(matrix.getByRole('button', { name: 'Browse styles' })).toBeVisible();
  await expect(matrix.getByRole('spinbutton', { name: 'Qty quantity for Toasted oat granola' })).toHaveValue('2');
  await expect(quantity).toHaveValue('9');
  await expect(addedQuantity).toHaveValue('1');
  const reference = 'Catalog search draft';
  await page.getByLabel('Your purchase order / reference').fill(reference);
  await page.getByRole('button', { name: 'Prepare draft', exact: true }).click();
  const draft = page.locator('article.br-order').filter({ hasText: reference });
  await expect(draft).toContainText('USD 261.50');
  const order = (await h.api('/api/barrow/state', undefined, buyer)).orders.find(order => order.reference === reference);
  assert.equal(order.status, 'draft');
  assert.deepEqual(order.lines.map(({ sku, size, quantity, unitCents, buyerSku }) => ({ sku, size, quantity, unitCents, buyerSku })),
    [{ sku: 'OAT-1', size: undefined, quantity: 2, unitCents: 6500, buyerSku: 'CEDAR-OATS' },
      { sku: target.sku, size: 'M', quantity: 9, unitCents: 1250, buyerSku: undefined },
      { sku: added.sku, size: undefined, quantity: 1, unitCents: 1900, buyerSku: undefined }]);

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
