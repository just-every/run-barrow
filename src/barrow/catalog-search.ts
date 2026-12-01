import { commercialBookBasis, effectiveBook } from './currency'
import { effectiveCatalogSeason } from './catalog-seasons'
import { now } from './clock'
import type { Bindings } from '../auth.server'
import { account } from './accounts'
import { audit, commit } from './access'
import { resolveBuyingProfile } from './buying-profiles'
import { fail, requirePerson, text, type Actor } from './model'
import { catalogue, pierOrigin } from './pier'
import { variantAttributes, type VariantAttributes } from './variant-attributes'

const normalized = (value: string) => value.normalize('NFKC').toLowerCase()
const pageSize = 25
const searchFields = ['q', 'sku', 'barcode', 'style', 'color', 'size'] as const
type SearchField = typeof searchFields[number]
const searchColumns: Record<SearchField, string> = {
 q: 'search_text', sku: 'sku_key', barcode: 'barcode_key', style: 'style', color: 'color', size: 'size',
}
type Offer = Awaited<ReturnType<typeof catalogue>>['items'][number]
function searchRow(item: Offer, attributes?: VariantAttributes) {
 const { style = '', color = '', size = '' } = (item.catalogRevision ? item : attributes) ?? {}
 return {
  sku: item.sku, skuKey: normalized(item.sku), barcodeKey: normalized(item.barcode ?? ''),
  searchText: normalized([item.sku, item.barcode ?? '', item.name, style, color, size].join(' ')),
  style, color, size, inStock: Number(item.available) > 0 ? 1 : 0, value: { ...item, style, color, size },
 }
}
export type CatalogSearchPage = {
 accountRevision: string; profileRevision?: string; brandRevision?: string; bookEffectiveFrom: string | null
 currency: string; catalogRevision?: string; observedAt: string; items: ReturnType<typeof searchRow>['value'][]; page: number; pageSize: number; hasNext: boolean
}

/** Explicitly rebuild one account's observations. No inventory or ordering authority is created here. */
export async function refreshCatalogIndex(env: Bindings, actor: Actor, input: any) {
 requirePerson(actor)
 if (!['owner','admin'].includes(actor.role) || actor.staff) fail('FORBIDDEN','Only the supplier owner or admin can refresh catalog search.',403)
 const selected = await account(env.DB,actor,text(input.accountId,'Account ID',100))
 const attributes = await variantAttributes(env.DB), live = await catalogue(env,selected)
 if (live.items.length > 20000) fail('CATALOG_SIZE','Search supports at most 20,000 eligible variants per account.',400)
 const revision = crypto.randomUUID(), source = await pierOrigin(env)
 const rows = live.items.map(item => searchRow(item, attributes.variants[item.sku]))
 const statements = [
  env.DB.prepare(`INSERT INTO bw_guard(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM bw_accounts WHERE id=? AND revision=?) AND COALESCE((SELECT revision FROM bw_settings WHERE key='variant-attributes'),'')=? THEN 1 ELSE 0 END`).bind(selected.id,selected.revision,attributes.revision??''),
  env.DB.prepare('DELETE FROM bw_catalog_search WHERE account_id=?').bind(selected.id),
 ]
 for (let offset=0;offset<rows.length;offset+=100) statements.push(env.DB.prepare(`INSERT INTO bw_catalog_search
  SELECT ?,json_extract(value,'$.sku'),json_extract(value,'$.skuKey'),json_extract(value,'$.barcodeKey'),json_extract(value,'$.searchText'),
   json_extract(value,'$.style'),json_extract(value,'$.color'),json_extract(value,'$.size'),json_extract(value,'$.inStock'),json_extract(value,'$.value') FROM json_each(?)`).bind(selected.id,JSON.stringify(rows.slice(offset,offset+100))))
 statements.push(env.DB.prepare(`INSERT INTO bw_catalog_indexes VALUES(?,?,?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET
  revision=excluded.revision,account_revision=excluded.account_revision,attributes_revision=excluded.attributes_revision,pier_origin=excluded.pier_origin,observed_at=excluded.observed_at`).bind(selected.id,revision,selected.revision,attributes.revision??'',source??'demo',live.observedAt),
  audit(env.DB,actor,selected.id,'catalog.refreshed',{accountId:selected.id,revision,source:'catalog.refresh',reason:`Rebuilt discovery observations for ${rows.length} currently eligible variants; stock is not reserved.`}))
 await commit(env.DB,actor,statements)
 return {accountId:selected.id,revision,count:rows.length,observedAt:live.observedAt}
}
/** Search only a currently entitled price book. Indexed observations expire when their source changes. */
export async function searchCatalog(env: Bindings, actor: Actor, query: URLSearchParams): Promise<CatalogSearchPage & {
 accountId: string; revision: string | null; availability: string
}> {
 requirePerson(actor)
 const base = await account(env.DB, actor, text(query.get('accountId'), 'Account ID', 100))
 const { selected } = await resolveBuyingProfile(env.DB, actor, base, query.get('profileId'))
 const rawPage=query.get('page')??'1'
 if (!/^[1-9]\d{0,5}$/.test(rawPage)) fail('SEARCH','Choose a positive page number up to 999999.',400)
 const page = Number(rawPage), offset = (page - 1) * pageSize
 const supported = new Set(['accountId', 'profileId', 'fallback', 'availability', 'page', ...searchFields])
 for (const key of query.keys()) if (!supported.has(key)) fail('SEARCH','Choose a supported search field.',400)
 const fallback = query.get('fallback')
 if (fallback !== null && fallback !== 'live') fail('SEARCH', 'Choose a supported search fallback.', 400)
 const terms: [SearchField, string][] = []
 for (const key of searchFields) {
  const term = (query.get(key) ?? '').trim()
  if (term.length > 160) fail('SEARCH', 'Search fields accept at most 160 characters.', 400)
  if (term) terms.push([key, key === 'q' || key === 'sku' || key === 'barcode' ? normalized(term) : term])
 }
 const availability = query.get('availability') ?? 'all'
 if (!['all', 'in-stock', 'out-of-stock'].includes(availability)) fail('SEARCH','Choose all, in-stock or out-of-stock availability.',400)
 const inStock = availability === 'all' ? undefined : Number(availability === 'in-stock')
 const attributes = await variantAttributes(env.DB)
 const source = await pierOrigin(env)
 const index = selected.buyingProfile ? null : await env.DB.prepare('SELECT * FROM bw_catalog_indexes WHERE account_id=?')
  .bind(selected.id).first<{revision:string;account_revision:string;attributes_revision:string;pier_origin:string;observed_at:string}>()
 const at = await now()
 const [activeSeason, indexedSeason] = await Promise.all([
  effectiveCatalogSeason(env.DB, selected.id, at),
  index ? effectiveCatalogSeason(env.DB, selected.id, new Date(index.observed_at)) : undefined,
 ])
 const book = commercialBookBasis(selected, at)
 const common = {
  accountId: selected.id, accountRevision: selected.revision, currency: book.currency, bookEffectiveFrom: book.effectiveFrom,
  catalogRevision: activeSeason?.revision,
  profileRevision: selected.buyingProfile?.revision, brandRevision: selected.buyingProfile?.brandRevision,
  availability: 'Observed stock only; preparation and submission recheck live Pier.', page, pageSize,
 }
 if (index && index.account_revision === selected.revision && index.attributes_revision === (attributes.revision ?? '') &&
     indexedSeason?.revision === activeSeason?.revision &&
     index.pier_origin === (source ?? 'demo') &&
     effectiveBook(selected, new Date(index.observed_at)).value.prices === book.prices) {
  const clauses = ['account_id=?'], values: (string | number)[] = [selected.id]
  for (const [key, term] of terms) {
   clauses.push(key === 'q' ? 'instr(search_text,?)>0' : `${searchColumns[key]}=?`)
   values.push(term)
  }
  if (inStock !== undefined) { clauses.push('in_stock=?'); values.push(inStock) }
  const result = await env.DB.prepare(`SELECT json_remove(value_json,'$.imageSlots') AS value_json FROM bw_catalog_search WHERE ${clauses.join(' AND ')} ORDER BY sku LIMIT ? OFFSET ?`)
   .bind(...values, pageSize + 1, offset).all<{value_json:string}>()
  return { ...common, revision: index.revision, observedAt: index.observed_at,
   items: result.results.slice(0, pageSize).map(row => JSON.parse(row.value_json)), hasNext: result.results.length > pageSize }
 }
 if (fallback !== 'live') fail('CATALOG_REFRESH','The supplier must refresh this account’s search observations before searching.',409)
 const live = await catalogue(env, selected)
 const matches = live.items.map(item => searchRow(item, attributes.variants[item.sku])).filter(row => {
  const keys = { sku: row.skuKey, barcode: row.barcodeKey, style: row.style, color: row.color, size: row.size }
  return (inStock === undefined || inStock === row.inStock) &&
   terms.every(([key, term]) => key === 'q' ? row.searchText.includes(term) : keys[key] === term)
 }).sort((a, b) => Buffer.compare(Buffer.from(a.sku), Buffer.from(b.sku)))
 return { ...common, bookEffectiveFrom: live.bookEffectiveFrom, catalogRevision: live.catalogSeason?.revision,
  revision: null, observedAt: live.observedAt, items: matches.slice(offset, offset + pageSize).map(row => row.value),
  hasNext: matches.length > offset + pageSize }
}
