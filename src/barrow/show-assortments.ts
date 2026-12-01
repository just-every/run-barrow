import type { Bindings } from '../auth.server'
import { audit, commit } from './access'
import { fail, integer, requireSupplier, text, type Actor, type Price } from './model'
import { pierState } from './pier'

type ShowOffer = Pick<Price, 'sku' | 'unitCents' | 'minQty'> & { name: string }
export type ShowAssortment = { revision: string; name: string; offers: ShowOffer[] }
export type ShowProspect = { name: string; capturedBy: string; assortmentRevision: string; lines: (ShowOffer & { quantity: number })[] }

export function requireShowSeller(actor: Actor) {
 requireSupplier(actor)
 if (actor.staff && !['rep', 'sales-manager'].includes(actor.staff.role)) fail('FORBIDDEN', 'Only sales staff can capture show prospects.', 403)
}

export async function showAssortment(db: D1Database, actor: Actor, revision?: string): Promise<ShowAssortment | null> {
 requireShowSeller(actor)
 const row = await db.prepare('SELECT value_json FROM bw_settings WHERE key=?').bind(revision ? `show-assortment:${revision}` : 'show-assortment').first<{value_json:string}>()
 return row ? JSON.parse(row.value_json) : null
}

export async function publishShowAssortment(env: Bindings, actor: Actor, p: any) {
 requireShowSeller(actor)
 if (actor.staff) fail('FORBIDDEN', 'Only the supplier owner or admin can publish show prices.', 403)
 const name = text(p.name, 'Show name', 90)
 if (!Array.isArray(p.offers) || p.offers.length < 1 || p.offers.length > 100) fail('INPUT', 'Publish between one and 100 show items.', 400)
 const prices: Omit<ShowOffer, 'name'>[] = p.offers.map((offer: any) => ({
  sku: text(offer?.sku, 'SKU', 100),
  unitCents: integer(offer?.unitCents, 'Show unit price in USD cents'),
  minQty: integer(offer?.minQty, 'Minimum quantity', 1, 1000000),
 }))
 if (new Set(prices.map(offer => offer.sku)).size !== prices.length) fail('INPUT', 'Each show SKU can appear only once.', 400)
 const state = await pierState(env)
 if (!Array.isArray(state.items)) fail('PIER_RESPONSE', 'Pier stock response is incomplete.', 502)
 const names = new Map<string, string>(state.items.filter((item: any) => !item.archived).map((item: any) => [item.sku, item.name]))
 const revision = crypto.randomUUID()
 const show: ShowAssortment = { revision, name, offers: prices.map(offer => ({ ...offer, name: names.get(offer.sku) ?? fail('SKU', `${offer.sku} is not an active Pier item.`, 400) })) }
 const value = JSON.stringify(show)
 await commit(env.DB, actor, [
  env.DB.prepare('INSERT INTO bw_settings VALUES(?,?,?)').bind(`show-assortment:${revision}`, value, revision),
  env.DB.prepare("INSERT INTO bw_settings VALUES('show-assortment',?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,revision=excluded.revision").bind(value, revision),
  audit(env.DB, actor, 'settings:show-assortment', 'show.assortment-published', {revision, source:'show.publish', reason:'Published a dedicated USD price book for walk-up prospect capture.'}),
 ])
 return show
}

export async function showProspect(db: D1Database, actor: Actor, p: any): Promise<ShowProspect> {
 const show = await showAssortment(db, actor, text(p.showRevision, 'Show assortment revision', 40))
 if (!show) fail('SHOW_ASSORTMENT', 'Load a published show assortment before capturing a prospect.')
 if (!Array.isArray(p.lines) || p.lines.length < 1 || p.lines.length > 20) fail('INPUT', 'Choose between one and twenty show basket lines.', 400)
 const lines: ShowProspect['lines'] = p.lines.map((line: any) => {
  const offer = show.offers.find(offer => offer.sku === line?.sku)
  if (!offer) fail('SHOW_ASSORTMENT', 'Each basket item must come from this show assortment.', 400)
  return { ...offer, quantity: integer(line.quantity, `${offer.sku} quantity`, offer.minQty, 1000000) }
 })
 if (new Set(lines.map(line => line.sku)).size !== lines.length) fail('INPUT', 'Each basket SKU can appear only once.', 400)
 if (!Number.isSafeInteger(lines.reduce((total, line) => total + line.unitCents * line.quantity, 0))) fail('MONEY', 'The basket total is outside the supported exact-cent range.', 400)
 return { name: show.name, capturedBy: actor.id, assortmentRevision: show.revision, lines }
}
