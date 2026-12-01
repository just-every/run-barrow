import type { Bindings } from '../auth.server'
import { account } from './accounts'
import { resolveBuyingProfile } from './buying-profiles'
import { requireCompanyRight } from './company-policy'
import { readSheet, storedSheet } from './line-sheets'
import { catalogue } from './pier'
import { fail, Problem, requirePerson, type Actor } from './model'
import { readStaffGrant } from './staff-policy'
import { storefrontBranding } from './storefront-branding'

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
  return fail('OFFLINE_DOWNLOAD_INVALID', 'This download is no longer available.', 404)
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
 requirePerson(actor)
 const scope = await openScope(env, receipt)
 if (scope.rep !== actor.id) fail('OFFLINE_REP_MISMATCH', 'Sign in as the rep who downloaded this snapshot.', 403)
 try {
  await authorize(env, actor, scope)
 } catch (cause) {
  if (cause instanceof Problem && [403, 404].includes(cause.status)) {
   fail('OFFLINE_ACCESS_ENDED', 'Access to this download ended.', cause.status)
  }
  throw cause
 }
 return { authorized: true }
}

export async function downloadOfflineRep(env: Bindings, actor: Actor, query: URLSearchParams) {
 const selection = { accountId: query.get('accountId') ?? '', profileId: query.get('profileId'), sheetId: query.get('sheetId'), revision: null }
 const { base, sheet } = await authorize(env, actor, selection)
 const source = sheet ? await readSheet(env, actor, sheet.id) : await catalogue(env, base)
 const scope = { ...selection, rep: actor.id, revision: sheet?.revision ?? null }
 const display = sheet?.display ?? (await storefrontBranding(env.DB)).priceDisplay
 // The stock provider can take time. Recheck scope before issuing the private download.
 const current = await authorize(env, { ...actor, staff: await readStaffGrant(env.DB, actor) }, scope)
 if (current.base.revision !== base.revision ||
     current.base.buyingProfile?.revision !== base.buyingProfile?.revision ||
     current.base.buyingProfile?.brandRevision !== base.buyingProfile?.brandRevision) {
  fail('CHANGED', 'The account or buying profile changed. Download it again.')
 }
 return {
  receipt: await sealScope(env, scope),
  snapshot: {
   account: base.value.name,
   observedAt: source.observedAt,
   pricesAt: sheet?.publishedAt ?? source.observedAt,
   currency: source.currency,
   display,
   profile: sheet?.buyingProfile ?? base.buyingProfile,
   sheet: sheet ? {
    name: sheet.name, season: sheet.season, shipStart: sheet.shipStart, shipEnd: sheet.shipEnd,
    presentation: sheet.presentation, packs: sheet.packs,
   } : null,
   items: source.items.map(item => ({
    sku: item.sku, itemId: item.itemId, name: item.name, unit: item.unit, available: item.available,
    eligible: !('eligible' in item) || item.eligible,
    minQty: item.minQty, casePack: item.casePack, increment: item.increment,
    unitCents: display === 'retail' ? 0 : item.unitCents ?? 0,
    msrpCents: display === 'wholesale' ? undefined : item.msrpCents ?? undefined,
   })),
  },
 }
}

export type OfflineDownload = Awaited<ReturnType<typeof downloadOfflineRep>>
