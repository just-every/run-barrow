import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'
import { accountValue, activateStaff, installation } from '../api/harness.mjs'

test('REP-002: an assigned rep unlocks a downloaded private sheet after browser restarts and reconnecting after revocation removes it', { timeout: 120_000 }, async t => {
 const source = 'https://pier-offline.example.test'
 const variants = ['S', 'M', 'L'].map(size => ({ id: size, sku: `LINEN-${size}`, name: `Linen shirt ${size}`, unit: 'each' }))
 let archived = false
 // Barrow uses its real Worker, auth, D1 and catalogue adapter. Only the external stock read is a fixture.
 const h = await installation({ built: true, https: true, bindings: { PIER_ORIGIN: source, PIER_SESSION: 'fixture-pier-session' },
  networkEdge: request => {
   if (new URL(request.url).origin !== source) return
   assert.equal(request.url, source + '/api/pier/state')
   assert.equal(request.method, 'GET')
   return Response.json({
    items: variants.map(item => ({ ...item, archived: archived && item.id === 'L' })),
    parties: [{ id: 'cedar', kind: 'customer' }, { id: 'wren', kind: 'customer' }],
    locations: [{ id: 'bin', kind: 'bin', warehouse: 'Main' }],
    positions: variants.map(item => ({ itemId: item.id, locationId: 'bin', status: 'sellable', available: '24' })),
   })
  },
 })
 t.after(() => h.close())
 const prices = variants.map(item => ({ sku: item.sku, unitCents: 1325, msrpCents: 2800, minQty: 1 }))
 await h.command('account.save', { id: 'cedar', value: { ...accountValue('cedar'), minimumCents: 0, prices } })
 await h.command('account.save', { id: 'wren', value: { ...accountValue('wren', 'wren@example.test'), name: 'Wren Market', minimumCents: 0, prices } })
 const grant = { role: 'rep', accounts: [], warehouses: [], reports: [], discountLimitCents: 0, stockExceptionLimitCents: 0 }
 const rep = await activateStaff(h, 'offline-rep@example.test', grant)
 const otherRep = await activateStaff(h, 'other-offline-rep@example.test', { ...grant, accounts: ['cedar', 'wren'] })
 const assignment = await h.command('rep.assign', { userId: rep.id, kind: 'account', target: 'cedar', reason: 'Cedar is this rep’s assigned account.' })
 const year = new Date().getUTCFullYear() + 1
 const sheet = await h.command('sheet.publish', { accountId: 'cedar', name: 'Private spring line sheet', season: 'Spring', display: 'both',
  shipStart: `${year}-03-01`, shipEnd: `${year}-03-31`, skus: variants.map(item => item.sku),
  packs: [{ id: 'starter', name: 'Spring starter pack', kind: 'assortment', lines: [{ sku: 'LINEN-S', quantity: 2 }, { sku: 'LINEN-M', quantity: 3 }] }],
 })
 archived = true
 const buyer = { as: await h.signIn('buyer@example.test') }
 await h.api('/api/barrow/rep-offline?accountId=cedar', undefined, { status: 403 })
 await h.api('/api/barrow/rep-offline?accountId=cedar', undefined, { ...buyer, status: 403 })
 await h.api('/api/barrow/rep-offline?accountId=wren', undefined, { ...rep.who, status: 404 })
 await h.api('/api/barrow/rep-offline?accountId=wren', undefined, otherRep.who)
 await h.api(`/api/barrow/rep-offline?accountId=wren&sheetId=${sheet.id}`, undefined, { ...otherRep.who, status: 404 })

 await mkdir('.cache', { recursive: true })
 const profile = await mkdtemp(join(process.cwd(), '.cache/barrow-offline-browser-'))
 let context
 t.after(async () => { await context?.close(); await rm(profile, { recursive: true, force: true }) })
 async function start(offline = false) {
  context = await chromium.launchPersistentContext(profile, {
   offline, headless: true, ignoreHTTPSErrors: true, viewport: { width: 1180, height: 820 },
   args: ['--ignore-certificate-errors', '--use-mock-keychain', '--password-store=basic'],
   extraHTTPHeaders: { 'CF-Connecting-IP': '198.18.12.1' },
  })
  return context.pages()[0] ?? await context.newPage()
 }
 const passphrase = 'synthetic orchard notebook'
 const download = async (page, label) => {
  const disclosure = page.locator('details').filter({ has: page.locator('summary', { hasText: label }) })
  await disclosure.locator('summary').click()
  await disclosure.getByLabel('Device passphrase').fill(passphrase)
  await disclosure.getByRole('button', { name: 'Download to this device' }).click()
  await expect(disclosure.getByText(/Download ready/)).toBeVisible({ timeout: 20_000 })
 }
 const open = async (page, value = passphrase) => {
  await page.getByLabel('Device passphrase').fill(value)
  await page.getByRole('button', { name: 'Unlock device copy' }).click()
 }
 const setSession = async who => context.addCookies(who.as.split('; ').map(cookie => {
  const separator = cookie.indexOf('=')
  return { name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: h.origin, httpOnly: true, secure: true, sameSite: 'Strict', expires: Math.floor(Date.now() / 1000) + 3600 }
 }))
 let page = await start()
 await setSession(rep.who)
 await page.goto(h.origin + '/app')
 await download(page, 'Download catalog for offline use')
 await page.getByRole('link', { name: 'Offline workspace', exact: true }).click()
 await open(page)
 await expect(page.getByRole('heading', { name: 'Cedar Street Pantry' })).toBeVisible()
 await expect(page.getByRole('spinbutton', { name: 'M quantity for Linen shirt' })).toBeVisible()
 await page.getByRole('link', { name: 'Online workspace' }).click()
 await page.getByRole('button', { name: 'Line sheets', exact: true }).click()
 await page.getByRole('button', { name: /Private spring line sheet · Spring/ }).click()

 // Capture just the opaque receipt in memory to prove it cannot cross rep identities.
 const snapshot = await h.api(`/api/barrow/rep-offline?accountId=cedar&sheetId=${sheet.id}`, undefined, rep.who)
 const mismatch = await h.api('/api/barrow/rep-offline/check', { receipt: snapshot.receipt }, { ...otherRep.who, status: 403 })
 assert.equal(mismatch.error.code, 'OFFLINE_REP_MISMATCH')
 assert.equal(snapshot.snapshot.items[0].unitCents, 1325)
 await download(page, 'Download line sheet for offline use')
 await page.getByRole('link', { name: 'Offline workspace', exact: true }).click()
 await expect(page.getByRole('heading', { name: 'Unlock offline workspace' })).toBeVisible()
 const cdp = await context.newCDPSession(page)
 const manifest = await cdp.send('Page.getAppManifest')
 const appManifest = JSON.parse(manifest.data)
 assert.equal(new URL(appManifest.start_url, manifest.url).href, h.origin + '/rep-offline')
 assert.equal(appManifest.display, 'standalone')
 assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes('Private spring line sheet')), false)
 assert.equal(await page.evaluate(async () => {
  const cache = await caches.open('barrow-rep-shell-v1')
  return (await cache.keys()).some(key => new URL(key.url).pathname.startsWith('/api/'))
 }), false)
 await context.close()

 page = await start(true)
 await page.goto(h.origin + '/rep-offline')
 await expect(page.getByRole('heading', { name: 'Unlock offline workspace' })).toBeVisible()
 await expect(page.getByText('Private spring line sheet')).toHaveCount(0)
 await open(page, 'an incorrect passphrase')
 await expect(page.getByText(/Could not unlock the download/)).toBeVisible()
 await open(page)
 await expect(page.getByRole('heading', { name: 'Private spring line sheet' })).toBeVisible()
 await expect(page.getByText(/Offline · Device snapshot · USD/)).toBeVisible()
 await expect(page.getByText(/Stock observed .* ago.*Prices as of .* ago/)).toBeVisible()
 const matrix = page.getByRole('region', { name: 'Size matrix' })
 await expect(matrix.getByText(/Wholesale.*13\.25/).first()).toBeVisible()
 await page.getByText('Size runs and assortment packs', { exact: true }).click()
 await expect(page.getByText(/Spring starter pack .*LINEN-S × 2, LINEN-M × 3/)).toBeVisible()
 await page.getByText('Unavailable variants at download', { exact: true }).click()
 await expect(page.getByText(/LINEN-L · Linen shirt L/)).toBeVisible()
 await expect(matrix.getByRole('spinbutton', { name: 'L quantity for Linen shirt' })).toHaveCount(0)
 await matrix.getByRole('spinbutton', { name: 'S quantity for Linen shirt' }).fill('3')
 await matrix.getByRole('spinbutton', { name: 'M quantity for Linen shirt' }).fill('4')
 await page.getByRole('button', { name: 'Save offline draft' }).click()
 await expect(page.getByText('Draft saved on this device.')).toBeVisible()
 await page.setViewportSize({ width: 390, height: 844 })
 assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
 await context.close()

 page = await start(true)
 await page.goto(h.origin + '/rep-offline')
 await open(page)
 await expect(page.getByRole('spinbutton', { name: 'S quantity for Linen shirt' })).toHaveValue('3')
 await expect(page.getByRole('spinbutton', { name: 'M quantity for Linen shirt' })).toHaveValue('4')
 assert.deepEqual((await h.api('/api/barrow/orders/history')).orders, [])

 // A missing session or a different rep on a shared browser must keep the encrypted draft locked.
 await context.clearCookies()
 await context.setOffline(false)
 await expect(page.getByText(/Sign in as the rep who downloaded this device copy/)).toBeVisible()
 await expect(page.getByRole('heading', { name: 'Private spring line sheet' })).toHaveCount(0)
 await expect(page.getByLabel('Device passphrase')).toHaveCount(0)
 await setSession(otherRep.who)
 await page.reload()
 await expect(page.getByText(/Sign in as the rep who downloaded this device copy/)).toBeVisible()
 await expect(page.getByLabel('Device passphrase')).toHaveCount(0)
 await context.setOffline(true)
 await page.reload()
 await expect(page.getByText(/Sign in as the rep who downloaded this device copy/)).toBeVisible()
 await expect(page.getByLabel('Device passphrase')).toHaveCount(0)
 await context.setOffline(false)
 await setSession(rep.who)
 await page.reload()
 await open(page)
 await expect(page.getByRole('spinbutton', { name: 'S quantity for Linen shirt' })).toHaveValue('3')
 await context.setOffline(true)
 await expect(page.getByText(/Offline · Device snapshot · USD/)).toBeVisible()
 await h.command('rep.end', { id: assignment.id, revision: assignment.revision, reason: 'Cedar assignment ended.' })
 await expect(page.getByRole('heading', { name: 'Private spring line sheet' })).toBeVisible()
 const checked = page.waitForResponse(response => new URL(response.url()).pathname === '/api/barrow/rep-offline/check')
 await context.setOffline(false)
 assert.equal((await checked).status(), 404, 'the same signed-in rep lost the account assignment')
 await expect(page.getByText(/removed this download and its local draft because access ended/)).toBeVisible()
 await expect(page.getByRole('heading', { name: 'No offline download' })).toBeVisible()
 await expect(page.getByRole('heading', { name: 'Private spring line sheet' })).toHaveCount(0)
 await context.close()

 page = await start(true)
 await page.goto(h.origin + '/rep-offline')
 await expect(page.getByRole('heading', { name: 'No offline download' })).toBeVisible()
 await expect(page.getByLabel('Device passphrase')).toHaveCount(0)
})
