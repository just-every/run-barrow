import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { chromium, expect } from '@playwright/test'
import { installation } from '../api/harness.mjs'
import { signedContext } from './browser-helpers.mjs'

test('owner uploads a Pepperi workbook, reviews retained fields and applies once on mobile', async t => {
  const h = await installation({ built: true, https: true })
  t.after(() => h.close())
  const browser = await chromium.launch({
    ...(process.env.BARROW_CHROMIUM_PATH && { executablePath: process.env.BARROW_CHROMIUM_PATH }),
    args: ['--no-sandbox'],
  })
  t.after(() => browser.close())
  const context = await signedContext(browser, h)
  t.after(() => context.close())
  const page = await context.newPage()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(h.origin + '/app')
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByLabel('Your name').fill('Supplier owner')
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
  }
  await page.getByRole('button', { name: 'Move in', exact: true }).click()
  await page.getByLabel('Source system').selectOption('pepperi-accounts')
  const move = page.getByRole('region', { name: 'Pepperi move-in' })
  const fixture = fileURLToPath(new URL('../fixtures/pepperi/Accounts.xlsx', import.meta.url))
  await move.getByLabel('Pepperi Accounts workbook').setInputFiles(fixture)
  const codes = ['0007', ...Array.from({ length: 12 }, (_, i) => `ST-${String(i + 2).padStart(3, '0')}`)]
  const accounts = Object.fromEntries(codes.map((code, i) => [code, { pierCustomerId: `pier-stockist-${i + 1}` }]))
  accounts['ST-003'].email = 'orders@despensaines.example'
  await move.getByLabel('Pepperi account mapping (JSON)').fill(JSON.stringify({ tenant: '12345', accounts }))
  await move.getByRole('button', { name: 'Preview Pepperi import' }).click()
  const review = move.getByRole('region', { name: 'Pepperi preview' })
  await expect(review).toContainText('14 source rows, 13 distinct source accounts and 13 accounts to create.')
  await review.getByText('Workbook fields retained only in the original').click()
  await expect(review.getByText('Creation Date (13 populated rows)')).toBeVisible()
  await expect(review.getByRole('table', { name: 'Pepperi accounts and Pier mappings' })).toContainText('pier-stockist-1')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  assert.equal((await h.api('/api/barrow/export.json')).accounts.length, 0)
  const apply = review.getByRole('button', { name: 'Apply reviewed Pepperi import' })
  await expect(apply).toBeDisabled()
  await review.getByLabel('Pepperi approval reason').fill('Reviewed the accounts and Pier mappings.')
  await review.getByRole('checkbox').check()
  await apply.click()
  await expect(move).toContainText('Pepperi import completed.')
  await review.getByRole('button', { name: 'Replay reviewed Pepperi import' }).click()
  await expect(move).toContainText('Replay confirmed')
  assert.equal((await h.api('/api/barrow/export.json')).accounts.length, 13)
})
