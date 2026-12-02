import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { accountValue, installation } from '../api/harness.mjs';
import { signedContext } from './browser-helpers.mjs';

test('TAX-003: buyer registers a certificate, staff approves it, and Orders opens the renewal form for the expired ship-to', async t => {
 const h = await installation({ built: true, https: true, clock: '2026-11-05T15:00:00Z' });
 t.after(() => h.close());
 const account = await h.command('account.save', { id: 'cedar', value: accountValue('cedar-pier') });
 const buyer = { as: await h.signIn('buyer@example.test') };
 const location = await h.command('location.save', { accountId: account.id, kind: 'ship-to', value: { name: 'Brooklyn', state: 'NY', zip: '11201', city: 'Brooklyn', line1: '1 Main Street' } }, buyer);
 const albany = await h.command('location.save', { accountId: account.id, kind: 'ship-to', value: { name: 'Albany', state: 'NY', zip: '12207', city: 'Albany', line1: '2 Main Street' } }, buyer);
 const buffalo = await h.command('location.save', { accountId: account.id, kind: 'ship-to', value: { name: 'Buffalo', state: 'NY', zip: '14201', city: 'Buffalo', line1: '3 Main Street' } }, buyer);
 const { actor } = await h.api('/api/barrow/state', undefined, buyer);
 const order = {
  id: 'brooklyn-order', revision: 'original-order', accountId: account.id, accountRevision: account.revision,
  customerName: account.value.name, reference: 'Brooklyn order', status: 'submitted', preparedAt: '2026-11-01T15:00:00Z',
  preparedBy: actor.id, submittedBy: actor.id, currency: 'USD', totalCents: 13000, termsDays: 30,
  lines: [{ sku: 'OAT-1', name: 'Oats', quantity: 2, unitCents: 6500, minQty: 2 }],
  shipTo: { id: location.id, revision: location.revision, ...location.value },
 };
 await h.db.prepare('INSERT INTO bw_orders VALUES(?,?,?,?)').bind(order.id, order.accountId, JSON.stringify(order), order.revision).run();
 const browser = await chromium.launch({ headless: true, executablePath: process.env.BARROW_CHROMIUM_PATH, args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'] });
 t.after(() => browser.close());
 const buyerContext = await signedContext(browser, h, buyer.as), ownerContext = await signedContext(browser, h);
 const buyerPage = await buyerContext.newPage(), ownerPage = await ownerContext.newPage();
 await buyerPage.setViewportSize({ width: 390, height: 850 });
 await buyerPage.goto(h.origin + '/app');
 await buyerPage.getByRole('button', { name: 'Orders', exact: true }).click();
 const register = buyerPage.getByRole('region', { name: 'Resale certificate register' });
 const form = register.getByRole('form', { name: 'Register resale certificate' });
 await form.getByLabel('Certificate reference').fill('NY-4471');
 await form.getByLabel('Certificate state').fill('NY');
 await form.getByLabel('Effective date').fill('2026-11-01');
 await form.getByLabel('Expiry date').fill('2026-11-04');
 await form.getByRole('checkbox', { name: 'Brooklyn' }).check();
 await form.getByRole('checkbox', { name: 'Albany' }).check();
 await form.getByRole('checkbox', { name: 'Buffalo' }).check();
 await form.getByRole('button', { name: 'Register for review' }).click();
 await expect(register.getByText('Awaiting supplier review', { exact: true })).toBeVisible();

 await ownerPage.goto(h.origin + '/app');
 if (new URL(ownerPage.url()).pathname === '/setup') {
  await ownerPage.getByLabel('Your name').fill('Supplier owner');
  await ownerPage.getByRole('checkbox').check();
  await ownerPage.getByRole('button', { name: 'Finish setup', exact: true }).click();
 }
 await ownerPage.getByRole('button', { name: 'Accounts', exact: true }).click();
 const review = ownerPage.getByRole('region', { name: 'Resale certificate register' });
 await review.getByText('Review certificate', { exact: true }).click();
 await review.getByLabel('Decision').selectOption('approved');
 await review.getByLabel('Review reason').fill('Supplier reviewed the Brooklyn certificate.');
 await review.getByRole('button', { name: 'Record review', exact: true }).click();
 await expect(review.getByText('Approved · expired', { exact: true })).toBeVisible();
 await h.command('location.archive', { accountId: account.id, id: buffalo.id, revision: buffalo.revision }, buyer);

 await buyerPage.reload();
 await buyerPage.getByRole('button', { name: 'Orders', exact: true }).click();
 const orderCard = buyerPage.getByRole('article').filter({ hasText: 'Reference: Brooklyn order' });
 await expect(orderCard).toContainText('Certificate NY-4471 expired on 2026-11-04');
 await orderCard.getByRole('button', { name: 'Renew resale certificate', exact: true }).click();
 const renewal = register.getByRole('form', { name: 'Renew resale certificate', exact: true });
 await expect(renewal.getByLabel('Certificate reference')).toHaveValue('NY-4471');
 await expect(renewal.getByLabel('Certificate state')).toHaveValue('NY');
 await expect(renewal.getByRole('checkbox', { name: 'Brooklyn' })).toBeChecked();
 await expect(renewal.getByRole('checkbox', { name: 'Albany' })).toBeChecked();
 await expect(renewal.getByRole('checkbox', { name: 'Buffalo' })).toHaveCount(0);
 await expect(renewal.getByLabel('Effective date')).toHaveValue('');
 await expect(renewal.getByLabel('Effective date')).toBeFocused();
 await expect(renewal.getByLabel('Expiry date')).toHaveValue('');
 await renewal.getByLabel('Effective date').fill('2026-11-05');
 await renewal.getByLabel('Expiry date').fill('2027-11-04');
 await renewal.getByRole('button', { name: 'Submit renewal for review' }).click();
 await expect(orderCard).toContainText('Certificate NY-4471 is awaiting supplier review');
 await expect(orderCard.getByRole('button', { name: 'Renew resale certificate', exact: true })).toHaveCount(0);
 const { certificates } = await h.api('/api/barrow/resale-certificates?accountId=cedar', undefined, buyer);
 assert.deepEqual(new Set(certificates.find(certificate => certificate.status === 'pending').shipToIds), new Set([location.id, albany.id]));
});
