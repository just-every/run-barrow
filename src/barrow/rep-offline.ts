import type { Bindings } from '../auth.server'
import { account } from './accounts'
import { resolveBuyingProfile } from './buying-profiles'
import { requireCompanyRight } from './company-policy'
import { readSheet, storedSheet } from './line-sheets'
import { catalogue } from './pier'
import { fail, requirePerson, type Actor } from './model'
import { storefrontCatalogue } from './storefront-branding'

type Selection = { accountId: string; profileId: string | null; sheetId: string | null; revision: string | null }
type Scope = Selection & { rep: string }

async function scopeKey(env: Bindings) {
 const material = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`barrow.rep-offline.v1:${env.SESSION_SECRET}`))
 return crypto.subtle.importKey('raw', material, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

async function sealScope(env: Bindings, scope: Scope) {
 const iv = crypto.getRandomValues(new Uint8Array(12))
 const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await scopeKey(env), new TextEncoder().encode(JSON.stringify(scope))))
 return btoa(String.fromCharCode(...iv, ...cipher))
}

async function openScope(env: Bindings, receipt: string): Promise<Scope> {
 try {
  const bytes = Uint8Array.from(atob(receipt), character => character.charCodeAt(0))
  const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, await scopeKey(env), bytes.slice(12))
  return JSON.parse(new TextDecoder().decode(clear))
 } catch {
  return fail('NOT_FOUND', 'This download is no longer available.', 404)
 }
}

async function authorize(env: Bindings, actor: Actor, selection: Selection) {
 requirePerson(actor)
 if (actor.staff?.role !== 'rep') fail('FORBIDDEN', 'Offline downloads require an active rep sign-in.', 403)
 const base = await account(env.DB, actor, selection.accountId)
 await requireCompanyRight(env.DB, actor, base.id, 'purchasing')
 if ((base.value.lifecycle ?? 'active') !== 'active') fail('NOT_FOUND', 'This account is no longer available for offline work.', 404)
 if (selection.sheetId) {
  const sheet = await storedSheet(env, actor, selection.sheetId)
  if (sheet.accountId !== base.id || (selection.revision && sheet.revision !== selection.revision)) fail('NOT_FOUND', 'This line sheet is no longer available.', 404)
  return { base, sheet }
 }
 return { base: (await resolveBuyingProfile(env.DB, actor, base, selection.profileId)).selected, sheet: null }
}

export async function checkOfflineRep(env: Bindings, actor: Actor, receipt: string) {
 const scope = await openScope(env, receipt)
 if (scope.rep !== actor.id) fail('FORBIDDEN', 'Sign in as the rep who downloaded this snapshot.', 403)
 await authorize(env, actor, scope)
 return { authorized: true }
}

export async function downloadOfflineRep(env: Bindings, actor: Actor, query: URLSearchParams) {
 const selection = { accountId: query.get('accountId') ?? '', profileId: query.get('profileId'), sheetId: query.get('sheetId'), revision: null }
 const { base, sheet } = await authorize(env, actor, selection)
 const source = sheet ? await readSheet(env, actor, sheet.id) : await catalogue(env, base)
 const scope = { ...selection, rep: actor.id, revision: sheet?.revision ?? null }
 const display = sheet?.display ?? (await storefrontCatalogue(env.DB, source.items.map(item => item.sku))).priceDisplay
 return {
  receipt: await sealScope(env, scope),
  snapshot: {
   account: base.value.name,
   observedAt: source.observedAt,
   pricesAt: sheet?.publishedAt ?? source.observedAt,
   currency: source.currency,
   display,
   profile: sheet?.buyingProfile ?? base.buyingProfile,
   sheet: sheet ? { name: sheet.name, season: sheet.season, shipStart: sheet.shipStart, shipEnd: sheet.shipEnd, presentation: sheet.presentation } : null,
   items: source.items.filter(item => !('eligible' in item) || item.eligible).map(item => ({
    sku: item.sku, itemId: item.itemId, name: item.name, unit: item.unit, available: item.available,
    minQty: item.minQty, casePack: item.casePack, increment: item.increment,
    unitCents: display === 'retail' ? 0 : item.unitCents ?? 0,
    msrpCents: display === 'wholesale' ? undefined : item.msrpCents ?? undefined,
   })),
  },
 }
}

export type OfflineDownload = Awaited<ReturnType<typeof downloadOfflineRep>>
