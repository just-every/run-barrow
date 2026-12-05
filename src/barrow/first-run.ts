import type { FirstRunContent } from '@runeditrun/rer/modules/first-run'
import type { Bindings } from '../auth.server'
import { admitted, baseOwnerClaim } from '../base/setup-state'
import { operatorAuth } from '../auth.server'
import { storefrontBranding } from './storefront-branding'

type TradeWelcome = { about: string; website: string; offers: string[] }
const key = 'trade-welcome'

function publicWebsite(value: unknown) {
 if (typeof value !== 'string') return ''
 const url = URL.parse(value)
 return url?.protocol === 'https:' && !url.username && !url.password ? url.href : ''
}

export async function applyFirstRun({ DB: db }: Bindings, content: FirstRunContent) {
 const offers = Array.isArray(content.offers) ? content.offers.flatMap(offer =>
  typeof offer?.name === 'string' && offer.name.trim() ? [offer.name.trim()] : []) : []
 const welcome: TradeWelcome = {
  about: typeof content.about === 'string' ? content.about : '',
  website: publicWebsite(content.website),
  offers: [...new Set(offers)],
 }
 const revision = crypto.randomUUID()
 await db.batch([
  db.prepare('INSERT INTO bw_settings(key, value_json, revision) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING')
   .bind(key, JSON.stringify(welcome), revision),
  db.prepare(`INSERT INTO bw_audit(id, subject_id, actor_id, action, created_at, context_json)
   SELECT ?, ?, 'system:installer', 'trade-welcome.initialized', ?, ? WHERE changes() = 1`)
   .bind(crypto.randomUUID(), key, new Date().toISOString(), JSON.stringify({
    revision, source: 'setup.first-run', reason: 'Initialized the trade welcome and supplier offer notes from setup answers.',
   })),
 ])
}

async function tradeWelcome(db: D1Database): Promise<TradeWelcome | null> {
 const row = await db.prepare('SELECT value_json FROM bw_settings WHERE key=?').bind(key).first<{ value_json: string }>()
 return row ? JSON.parse(row.value_json) : null
}

export async function publicTradeWelcome(db: D1Database) {
 const welcome = await tradeWelcome(db)
 if (!welcome || !await baseOwnerClaim(db)) return undefined
 const { displayName } = await storefrontBranding(db)
 return { name: displayName, about: welcome.about, website: welcome.website }
}

export async function firstOfferNames(db: D1Database, includeStarter: boolean) {
 const row = await db.prepare(
  "SELECT value_json FROM bw_settings WHERE key = ? OR (? AND key = 'starter-offer-notes') ORDER BY key = ? DESC LIMIT 1",
 ).bind(key, Number(includeStarter), key).first<{ value_json: string }>()
 return row ? (JSON.parse(row.value_json) as Pick<TradeWelcome, 'offers'>).offers : undefined
}

export async function tradeHome(request: Request, env: Bindings) {
 if (new URL(request.url).pathname !== '/' || !['GET', 'HEAD'].includes(request.method) || !admitted(request, env.AUTH_ORIGIN)) return null
 if (!await tradeWelcome(env.DB) || !await baseOwnerClaim(env.DB)) return null
 const session = request.headers.has('cookie') && await operatorAuth(env).getSession(request)
 return new Response(null, { status: 303, headers: { location: session ? '/app' : '/apply', 'cache-control': 'no-store' } })
}
