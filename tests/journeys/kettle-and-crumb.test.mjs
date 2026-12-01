import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { archive, installation, restore } from '../api/harness.mjs';
import { signedContext } from './browser-helpers.mjs';

const example = new URL('../../examples/kettle-and-crumb/', import.meta.url);
const settings = JSON.parse(await readFile(new URL('settings.json', example), 'utf8'));
const priceBook = await readFile(new URL('price-book.csv', example), 'utf8');

test('Kettle & Crumb uses bakery branding, searchable delivery territories and whole trays in NZD through export and restore', async t => {
 const pier = await installation({ pier: true });
 t.after(() => pier.close());
 const customers = [];
 for (const cafe of settings.accounts) {
  customers.push(await pier.command('party.save', { name: cafe.name, kind: 'customer' }));
 }
 const products = [];
 for (const [sku, name] of [['KC-CROISSANT', 'Butter croissant'], ['KC-SOURDOUGH', 'Country sourdough']]) {
  products.push(await pier.command('item.save', { sku, name, unit: 'each', packSize: '1' }));
 }
 const bin = await pier.command('location.save', { name: 'Dispatch rack', warehouse: 'Auckland', kind: 'bin' });
 const supplier = await pier.command('party.save', { name: 'Kettle & Crumb Bakehouse', kind: 'supplier' });
 const po = await pier.command('po.draft', {
  supplierId: supplier.id, promiseDate: new Date(Date.now() + 86400000).toISOString().slice(0, 10), reason: 'Opening bakery stock',
  lines: products.map(item => ({ itemId: item.id, quantity: '60', price: '1.00' })),
 });
 await pier.command('po.approve', { poId: po.id, version: po.version });
 await pier.command('po.commit', { poId: po.id, version: po.version });
 await pier.command('receipt.create', {
  poId: po.id, supplierReference: 'Opening bake',
  lines: po.lines.map(line => ({ poLineId: line.id, locationId: bin.id, quantity: '60', cost: '1.00' })),
 });

 const h = await installation({ built: true, https: true, bindings: { PIER_ORIGIN: pier.origin, PIER_SESSION: pier.cookie } });
 t.after(() => h.close());
 const { branding } = await h.api('/api/barrow/storefront/settings');
 const published = await h.command('storefront.save', {
  ...settings.storefront, revision: branding.revision, reviewed: true, reason: 'Reviewed bakery ordering navigation and support link.',
 });

 const browser = await chromium.launch({
  headless: true, executablePath: process.env.BARROW_CHROMIUM_PATH, args: ['--no-sandbox'],
 });
 t.after(() => browser.close());
 const ownerContext = await signedContext(browser, h);
 const owner = await ownerContext.newPage();
 owner.setDefaultTimeout(10000);
 await owner.goto(h.origin + '/app');
 if (new URL(owner.url()).pathname === '/setup') {
  await owner.getByLabel('Your name').fill('Bakery owner');
  await owner.getByRole('checkbox').check();
  await owner.getByRole('button', { name: 'Finish setup', exact: true }).click();
 }

 const [cafe, otherCafe] = settings.accounts;
 const directory = owner.getByRole('region', { name: 'Trade account directory' });
 await owner.getByRole('button', { name: 'Accounts', exact: true }).click();
 await owner.getByRole('button', { name: 'Add trade account' }).click();
 await directory.getByLabel('Business name', { exact: true }).fill(cafe.name);
 await directory.getByLabel(/^Account ID/).fill(cafe.id);
 await directory.getByLabel('Customer email', { exact: true }).fill(cafe.email);
 await directory.getByLabel('City', { exact: true }).fill(cafe.city);
 await directory.getByLabel('Pier customer ID', { exact: true }).fill(customers[0].id);
 await directory.getByRole('textbox', { name: 'Territory', exact: true }).fill(cafe.territory);
 await directory.getByLabel('Payment terms (days)', { exact: true }).fill(String(cafe.termsDays));
 await directory.getByLabel('Price book currency', { exact: true }).selectOption(cafe.currency);
 await owner.getByRole('button', { name: 'Save account', exact: true }).click();
 await expect(directory.getByRole('heading', { name: cafe.name, exact: true })).toBeVisible();

 const { id: otherId, ...otherValue } = otherCafe;
 const other = await h.command('account.save', {
  id: otherId, value: { ...otherValue, pierCustomerId: customers[1].id, prices: [] },
 });
 await owner.reload();
 await owner.getByRole('button', { name: 'Accounts', exact: true }).click();
 await expect(directory.getByRole('heading', { name: otherCafe.name, exact: true })).toBeVisible();
 await directory.getByLabel('Find trade accounts').fill('central DAWN');
 const card = directory.locator('article').filter({ has: owner.getByRole('heading', { name: cafe.name, exact: true }) });
 await expect(card).toContainText(cafe.territory);
 await expect(directory.getByRole('heading', { name: otherCafe.name, exact: true })).toHaveCount(0);

 await owner.getByRole('button', { name: 'Line sheets', exact: true }).click();
 await owner.getByLabel('Line-sheet account').selectOption(cafe.id);
 await owner.getByText('Import recipient price book', { exact: true }).click();
 await owner.getByLabel('Price book CSV', { exact: true }).fill(priceBook);
 const [response] = await Promise.all([
  owner.waitForResponse(response => response.url().endsWith('/api/barrow/commands') && response.request().postDataJSON()?.type === 'price-book.import'),
  owner.getByRole('button', { name: 'Import price book', exact: true }).click(),
 ]);
 assert.equal(response.status(), 200);

 const bookUrl = '/api/barrow/price-book.csv?accountId=' + cafe.id;
 const legacy = await (await h.request(bookUrl)).text();
 const packing = await (await h.request(bookUrl + '&packing=1')).text();
 assert.match(legacy.split('\r\n')[0], /^"sku","currency","unitCents","msrpCents","minQty"$/);
 assert.match(packing, /"KC-CROISSANT","NZD","260","","6","6","6"/);
 const copied = await h.command('price-book.import', { accountId: other.id, revision: other.revision, csv: packing });
 const updated = await h.command('price-book.import', { accountId: other.id, revision: copied.revision, csv: legacy });
 assert.deepEqual(updated.value.prices, copied.value.prices);
 const cleared = await h.command('price-book.import', {
  accountId: other.id, revision: updated.revision, csv: packing.replace('"6","6","6"', '"6","",""'),
 });
 assert.equal(cleared.value.prices.find(price => price.sku === 'KC-CROISSANT').casePack, undefined);
 assert.equal(cleared.value.prices.find(price => price.sku === 'KC-CROISSANT').increment, undefined);

 const buyer = { as: await h.signIn(cafe.email) };
 const buyerContext = await signedContext(browser, h, buyer.as);
 const buyerPage = await buyerContext.newPage();
 await buyerPage.goto(h.origin + '/app');
 await expect(buyerPage).toHaveTitle(settings.storefront.displayName);
 for (const { label } of settings.storefront.navigation) {
  await expect(buyerPage.getByRole('button', { name: label, exact: true })).toBeVisible();
 }
 await expect(buyerPage.getByText('NZD 2.60', { exact: false }).first()).toBeVisible();
 assert.equal(await buyerPage.locator('.barrow').evaluate(element => getComputedStyle(element).getPropertyValue('--br-storefront-accent').trim()), settings.setup.PRIMARY_COLOR);
 assert.deepEqual((await h.api('/api/barrow/accounts?q=north%20shore', undefined, buyer)).accounts, []);

 const reference = 'Opening café order';
 const refused = await h.command('order.prepare', {
  accountId: cafe.id, reference, lines: [{ sku: 'KC-CROISSANT', quantity: 7 }],
 }, { ...buyer, status: 409 });
 assert.equal(refused.error.code, 'QUANTITY');
 assert.match(refused.error.message, /Choose 6 each or 12 each/);
 const quantity = buyerPage.getByRole('spinbutton', { name: /quantity for Butter croissant/i });
 await quantity.fill('7');
 await buyerPage.getByRole('button', { name: 'Prepare draft', exact: true }).click();
 await expect(buyerPage.getByRole('region', { name: 'Review these problems' })).toContainText('choose 6 or 12');
 await expect(quantity).toHaveValue('7');
 await buyerPage.getByRole('button', { name: 'Use 12 for KC-CROISSANT', exact: true }).click();
 await expect(quantity).toHaveValue('12');
 await buyerPage.getByLabel('Your purchase order / reference').fill(reference);
 await buyerPage.getByRole('button', { name: 'Prepare draft', exact: true }).click();
 await buyerPage.getByRole('button', { name: 'Wholesale orders', exact: true }).click();
 const orderCard = page => page.locator('article.br-order').filter({ hasText: reference });
 await orderCard(buyerPage).getByRole('button', { name: 'Submit for supplier review', exact: true }).click();
 await expect(orderCard(buyerPage).locator('.br-status').first()).toHaveText('submitted');

 await owner.reload();
 await owner.getByRole('button', { name: 'Orders', exact: true }).click();
 await orderCard(owner).getByRole('button', { name: 'Approve & reserve stock', exact: true }).click();
 await expect(orderCard(owner).locator('.br-status').first()).toHaveText('approved');
 const approved = (await h.api('/api/barrow/state')).orders.find(order => order.reference === reference);
 assert.deepEqual([approved.currency, approved.totalCents, approved.termsDays], ['NZD', 3120, 7]);
 const reservation = (await pier.api('/api/pier/state')).orders.find(order => order.id === approved.pierOrderId);
 assert.equal(reservation.lines[0].quantity, '12');
 await buyerPage.reload();
 await buyerPage.getByRole('button', { name: 'Wholesale orders', exact: true }).click();
 const invoiceUrl = '/api/barrow/invoices/' + approved.id + '.csv';
 await expect(orderCard(buyerPage).getByRole('link', { name: 'Download invoice CSV', exact: true })).toHaveAttribute('href', invoiceUrl);
 const invoice = await (await h.request(invoiceUrl, buyer)).text();
 assert.match(invoice, /"NZD"/);
 assert.match(invoice, /"3120"/);

 const accountsCsvUrl = '/api/barrow/export/accounts.csv';
 const accountsCsv = await (await h.request(accountsCsvUrl)).text();
 assert.match(accountsCsv, /"territory"/);
 assert.match(accountsCsv, /"NZD".*"Central dawn"/);
 const pricesCsv = await (await h.request('/api/barrow/export/prices.csv')).text();
 assert.match(pricesCsv, /"KC-CROISSANT","NZD","260","","6","6","6"/);

 const destination = await installation();
 t.after(() => destination.close());
 await restore(destination, await archive(h));
 assert.deepEqual((await destination.api('/api/barrow/storefront/settings')).branding, published);
 assert.deepEqual((await destination.api('/api/barrow/accounts?q=central%20dawn')).accounts.map(a => a.id), [cafe.id]);
 assert.equal(await (await destination.request(accountsCsvUrl)).text(), accountsCsv);
 assert.equal(await (await destination.request(bookUrl + '&packing=1')).text(), packing);
 const restoredInvoice = await destination.request(invoiceUrl);
 assert.equal(restoredInvoice.status, 200);
 assert.equal(await restoredInvoice.text(), invoice);
});
