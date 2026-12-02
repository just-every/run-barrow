import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import { installation } from '../api/harness.mjs';
import { signedContext } from './browser-helpers.mjs';

const example = JSON.parse(await readFile(new URL('../../examples/brightpath-physio/settings.json', import.meta.url), 'utf8'));
const email = clinic => `${clinic.id}@example.test`;

test('Brightpath configures its clinic supplies storefront, searchable site tags and GBP minimums', async t => {
 const h = await installation({ built: true, https: true });
 t.after(() => h.close());
 // The download service needs to accept this test Worker's self-signed certificate.
 const browser = await chromium.launch({ headless: true, args: ['--ignore-certificate-errors'] });
 t.after(() => browser.close());
 const owner = await signedContext(browser, h);
 const page = await owner.newPage();
 const nav = page.getByRole('navigation', { name: 'Storefront pages' });
 await page.goto(`${h.origin}/app`);
 if (new URL(page.url()).pathname === '/setup') {
  await page.getByLabel('Your name').fill('Brightpath stockroom owner');
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Finish setup', exact: true }).click();
 }
 await nav.getByRole('button', { name: 'Settings', exact: true }).click();
 const settings = page.getByRole('region', { name: 'Storefront identity' });
 const brand = example.storefront;
 await expect(page).toHaveTitle('Barrow');
 await settings.getByLabel('Merchant display name', { exact: true }).fill(brand.displayName);
 await settings.getByLabel('Support contact URL', { exact: true }).fill(brand.supportUrl);
 await settings.getByLabel('Accent color', { exact: true }).selectOption(brand.accent);
 await settings.getByLabel('Page color', { exact: true }).selectOption(brand.canvas);
 for (const item of brand.navigation) await settings.getByLabel(`${item.page} navigation label`).fill(item.label);
 await settings.getByLabel('Publication reason', { exact: true }).fill(brand.reason);
 await settings.getByRole('checkbox').check();
 await settings.getByRole('button', { name: 'Publish storefront identity' }).click();
 await expect(page).toHaveTitle(brand.displayName);

 await nav.getByRole('button', { name: 'Accounts', exact: true }).click();
 const directory = page.getByRole('region', { name: 'Trade account directory' });
 const defaults = example.accountDefaults;
 for (const clinic of example.clinics) {
  await directory.getByRole('button', { name: 'Add trade account' }).click();
  const form = directory.locator('form');
  await form.getByLabel('Business name').fill(clinic.name);
  await form.getByLabel('Customer email').fill(email(clinic));
  await form.getByLabel('Account ID').fill(clinic.id);
  await form.getByLabel('City', { exact: true }).fill(defaults.city);
  await form.getByLabel('Pier customer ID', { exact: true }).fill(`local-${clinic.id}`);
  await form.getByLabel('Account tags').fill(clinic.tag);
  await form.getByLabel('Price book currency').selectOption(defaults.currency);
  await expect(form.getByLabel('Minimum order (cents)')).toHaveValue('0');
  await form.getByLabel('Minimum order (cents)').fill(String(defaults.minimumCents));
  await form.getByLabel('Payment terms (days)').fill(String(defaults.termsDays));
  await form.getByRole('button', { name: 'Save account' }).click();
  await expect(form).toHaveCount(0);
 }
 const cards = directory.getByRole('article');
 await expect(cards).toHaveCount(example.clinics.length);
 const [headingley, otherClinic] = example.clinics;
 await directory.getByLabel('Find trade accounts').fill(headingley.tag.toUpperCase());
 await expect(cards).toHaveCount(1);
 await expect(cards.getByRole('heading')).toHaveText(headingley.name);
 await expect(cards).toContainText(headingley.tag);
 await expect(cards).toContainText(/GBP\s+45\.00/);

 await nav.getByRole('button', { name: 'Data', exact: true }).click();
 const downloadReady = page.waitForEvent('download');
 await page.getByRole('link', { name: 'Accounts (CSV)', exact: true }).click();
 const csv = await readFile(await (await downloadReady).path(), 'utf8');
 assert.match(csv, /^"id",[^\r\n]*,"tags"\r\n/);
 const data = await h.api('/api/barrow/export.json');
 assert.equal(data.accounts.length, example.clinics.length);
 for (const clinic of example.clinics) {
  const row = data.accounts.find(account => account.id === clinic.id);
  assert.deepEqual([row.currency, row.minimumCents, JSON.parse(row.tags)], ['GBP', 4500, [clinic.tag]]);
  const line = csv.split(/\r?\n/).find(line => line.startsWith(`"${clinic.id}",`));
  assert.ok(line.endsWith(`,"[""${clinic.tag}""]"`));
 }

 const buyerCookie = await h.signIn(email(headingley));
 const buyer = await signedContext(browser, h, buyerCookie);
 const shop = await buyer.newPage();
 await shop.goto(`${h.origin}/app`);
 await expect(shop).toHaveTitle(brand.displayName);
 await expect(shop.locator('.br-brand')).toHaveText(brand.displayName);
 await expect(shop.locator('.br-storefront')).toHaveCSS('--br-storefront-accent', '#166534');
 await expect(shop.getByRole('link', { name: 'Contact support' })).toHaveAttribute('href', brand.supportUrl);
 for (const item of brand.navigation) await expect(shop.getByRole('button', { name: item.label, exact: true })).toBeVisible();
 const scoped = await h.api(`/api/barrow/accounts?q=${encodeURIComponent(otherClinic.tag)}`, undefined, { as: buyerCookie });
 assert.deepEqual(scoped.accounts, []);
});
