import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { accountValue, installation } from '../api/harness.mjs'
import { pepperiInput } from '../api/pepperi-fixture.mjs'
import { captureRegionWidths, signedContext } from './browser-helpers.mjs'

test('owner uploads and maps Pepperi exports, reviews reconciliation and applies the batch from Move in', async t => {
  const h = await installation({ built: true, https: true })
  t.after(() => h.close())
  const account = accountValue('cedar-in-pier')
  await h.command('account.save', { id: 'cedar', value: {
    ...account, prices: [{...account.prices[0], minQty: 3}, {sku: 'TEA-1', unitCents: 1175, minQty: 2}],
  } })
  const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] })
  t.after(() => browser.close())
  const context = await signedContext(browser, h)
  t.after(() => context.close())
  const page = await context.newPage()
  await page.goto(h.origin + '/app')
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByLabel('Your name').fill('Supplier owner')
    await page.getByRole('checkbox').check()
    await page.getByRole('button', {name: 'Finish setup', exact: true}).click()
  }
  await page.getByRole('button', {name: 'Move in', exact: true}).click()
  await page.getByLabel('Source system').selectOption('pepperi')
  const region = page.getByRole('region', {name: 'Pepperi move-in'})
  const input = pepperiInput()
  await region.getByLabel('Pepperi source tenant').fill(input.tenant)
  await region.getByLabel('Pepperi item workbook').setInputFiles({
    name: input.items.name, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(input.items.base64, 'base64'),
  })
  await expect(region.getByLabel('Pepperi outbound order files')).toBeEnabled()
  await region.getByLabel('Pepperi outbound order files').setInputFiles(input.orders.map(file => ({
    name: file.name, mimeType: file.name.endsWith('.txt') ? 'text/plain' : 'application/xml', buffer: Buffer.from(file.xml),
  })))
  await expect(region.getByLabel('Currency for symbols')).toBeEnabled()
  await region.getByLabel('Currency for symbols').fill('USD')
  await region.getByText('Workbook sheet and columns', {exact: true}).click()
  await region.getByLabel('Item key column').fill('Pepperi ID')
  await region.getByLabel('Increment column').fill('Order Multiple')
  await region.getByText('Workbook sheet and columns', {exact: true}).click()

  const preview = region.getByRole('button', {name: 'Preview Pepperi import', exact: true})
  const report = region.getByRole('region', {name: 'Pepperi preview', exact: true})
  const apply = region.getByRole('button', {name: 'Apply reviewed Pepperi import', exact: true})
  await preview.click()
  await expect(report).toContainText('Map Pepperi customer PP-CEDAR')
  await expect(apply).toBeDisabled()
  await expect(region.getByRole('row', {name: /201 PP-OATS/})).toContainText('Style row')
  await page.setViewportSize({width: 390, height: 1000})
  await region.getByLabel('Barrow account for PP-CEDAR').selectOption('cedar')
  await region.getByRole('heading', {name: 'Map Pepperi variants', exact: true}).scrollIntoViewIfNeeded()
  await expect(region.getByLabel('Barrow SKU for 202')).toBeInViewport({ratio: 1})
  await region.getByLabel('Barrow SKU for 202').fill('OAT-1')
  await region.getByLabel('Barrow SKU for 203').fill('TEA-1')
  await expect(report).toHaveCount(0)
  await preview.click()
  await expect(report).toContainText('Source and planned totals match.')
  await expect(report.getByRole('row', {name: /pp-order-12\.txt/})).toContainText('8235')
  await expect(report.getByRole('row', {name: /pp-order-12\.txt/})).toContainText('Submitted')
  await expect(report.getByRole('listitem').filter({ hasText: /AccountName.+is retained in the XML only/ })).toBeVisible()
  await expect(region.getByRole('row', {name: /202 PP-OATS-B/})).toContainText('6')
  await expect(region.getByLabel('Pepperi reviewed fingerprint')).toHaveValue(/^[a-f0-9]{64}$/)
  await captureRegionWidths(page, region, 'pepperi-reviewed')
  await region.getByLabel('Pepperi approval reason').fill('Compared the order currency, source quantities, exact prices and case rules.')
  await region.getByRole('checkbox', {name: /I reviewed the Pepperi mappings/}).check()
  await apply.click()
  await expect(region).toContainText('Pepperi import completed.')
  await region.getByRole('button', {name: 'Replay reviewed Pepperi import', exact: true}).click()
  await expect(region).toContainText('Replay confirmed.')
  await captureRegionWidths(page, region, 'pepperi-applied')
  assert.equal((await h.api('/api/barrow/imports/pepperi')).history.length, 2)
  assert.equal((await h.api('/api/barrow/state')).orders.length, 0)
})
