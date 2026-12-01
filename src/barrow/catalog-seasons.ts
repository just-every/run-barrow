import type { ImageRef } from './product-images'
import type { CatalogListing } from './catalog-maintenance-model'

export type SeasonalVariant = Partial<Pick<CatalogListing, 'variantKey' | 'attributes' | 'categories' | 'assortments' | 'mediaSha256' | 'mediaSlots' | 'listing'>> & {
 sku: string
 itemId: string
 style: string
 color: string
 size: string
 sourceName?: string
 barcode?: string
 image?: ImageRef
}
export type CatalogSeason = {
 revision: string
 name: string
 effectiveAt: string
}
export type SeasonalAssortment = CatalogSeason & { variants: SeasonalVariant[] }
export const listedSeasonalVariants = (season: SeasonalAssortment) => season.variants.filter(row => row.listing !== 'removed')

const seasonPrefix = (accountId: string) => 'catalog-season:' + encodeURIComponent(accountId) + ':'
export const seasonDraftKey = (accountId: string) => 'catalog-season-draft:' + encodeURIComponent(accountId)
export const seasonKey = (accountId: string, effectiveAt: string) => seasonPrefix(accountId) + effectiveAt
export const seasonSummary = ({ revision, name, effectiveAt }: SeasonalAssortment): CatalogSeason => ({ revision, name, effectiveAt })

export function catalogSeasonGuard(db: D1Database, accountId: string, at: Date, revision?: string) {
 return db.prepare(`INSERT INTO bw_guard(value) SELECT CASE WHEN COALESCE((
  SELECT revision FROM bw_settings WHERE key>=? AND key<=? ORDER BY key DESC LIMIT 1
 ),'')=? THEN 1 ELSE 0 END`).bind(seasonPrefix(accountId), seasonKey(accountId, at.toISOString()), revision ?? '')
}

export async function effectiveCatalogSeason(db: D1Database, accountId: string, at: Date) {
 const row = await db.prepare('SELECT value_json FROM bw_settings WHERE key>=? AND key<=? ORDER BY key DESC LIMIT 1')
  .bind(seasonPrefix(accountId), seasonKey(accountId, at.toISOString())).first<{ value_json: string }>()
 return row ? JSON.parse(row.value_json) as SeasonalAssortment : null
}
export async function pendingCatalogSeason(db: D1Database, accountId: string, at: Date) {
 const row = await db.prepare('SELECT value_json FROM bw_settings WHERE key>? AND key<? ORDER BY key LIMIT 1')
  .bind(seasonKey(accountId, at.toISOString()), seasonPrefix(accountId) + '~').first<{ value_json: string }>()
 return row ? JSON.parse(row.value_json) as SeasonalAssortment : null
}
export async function stagedCatalogSeason(db: D1Database, accountId: string) {
 const row = await db.prepare('SELECT value_json FROM bw_settings WHERE key=?').bind(seasonDraftKey(accountId)).first<{ value_json: string }>()
 return row ? JSON.parse(row.value_json) as SeasonalAssortment : null
}

export function catalogSeasonErasure(accountId: string) {
 return {
  sql: 'DELETE FROM bw_settings WHERE key=? OR (key>=? AND key<?)',
  params: [seasonDraftKey(accountId), seasonPrefix(accountId), seasonPrefix(accountId) + '~'],
 }
}
