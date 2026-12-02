import { releaseImage } from './product-images'
import { reconcileHeldImages } from './bulk-images'
import type { Bindings } from '../auth.server'
import { audit, changed, commit, digest } from './access'
import { account } from './accounts'
import { activeAccountGuard, requireActiveAccount } from './account-profile'
import { companyPurchasingRecipientSql, companyRightsGuard, requireCompanyRight } from './company-policy'
import { catalogue, pierOrigin, pierReadOnlyState } from './pier'
import { catalogRetirements } from './catalog-retirements'
import { effectiveCatalogSeason, listedSeasonalVariants, pendingCatalogSeason, seasonDraftKey, seasonKey, seasonSummary, stagedCatalogSeason, type SeasonalAssortment } from './catalog-seasons'
import { fail, Problem, text, type Actor } from './model'
import { now } from './clock'
import { csvText } from './cart-csv'
import { catalogContext, catalogSetting, catalogSourceRoute, requireCatalogOwner, type CatalogInput, type CatalogListing } from './catalog-maintenance-model'
import { catalogSource, prepareCatalogMaintenance } from './catalog-maintenance-preview'
import { catalogColumns, catalogXlsx } from './catalog-maintenance-workbook'
export { previewCatalogMaintenance } from './catalog-maintenance-preview'
export type { CatalogInput, CatalogListing } from './catalog-maintenance-model'

export async function applyCatalogMaintenance(env: Bindings, actor: Actor, input: CatalogInput & { fingerprint: string; reason: string; approveRemoved: boolean }) {
 requireCatalogOwner(actor)
 const fingerprint = text(input?.fingerprint, 'Reviewed fingerprint', 64), reason = text(input.reason, 'Catalog approval reason', 1000)
 const prepared = await prepareCatalogMaintenance(env, actor, input), { report, context } = prepared
 if (fingerprint !== report.fingerprint) fail('CATALOG_CHANGED', 'The workbook, catalog, media or source changed. Preview again and approve the new fingerprint.')
 if (!report.canApply) fail('CATALOG_INVALID', 'Correct every workbook issue before applying; source-owned fields must be changed in Pier.', 400)
 if (report.reconciliation.removedListings.length && input.approveRemoved !== true) fail('CATALOG_REMOVAL_REVIEW', 'Explicitly approve the listed removals before applying.', 400)
 const revision = crypto.randomUUID(), at = (await now()).toISOString(), changedSkus = new Set(report.rows.map(row => row.sku))
 const listings = prepared.merged.map(row => changedSkus.has(row.sku) ? { ...row, revision } : row)
 const variants = Object.assign(Object.create(null) as typeof context.attributes.variants, context.attributes.variants)
 for (const row of report.rows) if (row.listing === 'listed') {
  const image = context.media.find(image => image.sha256 === row.mediaSha256)
  const imageSlots = { ...context.attributes.variants[row.sku]?.imageSlots }
  if (image) imageSlots['1'] = image
  else delete imageSlots['1']
  variants[row.sku] = { style: row.style, color: row.color, size: row.size, imageSlots, ...(image ? { image } : {}) }
 }
 if (Object.keys(variants).length > 20000) fail('CATALOG_LIMIT', 'Variant attributes are limited to 20,000 SKUs.', 400)
 const released=[...new Set(report.rows.flatMap(row=>[context.attributes.variants[row.sku]?.image?.sha256,context.store.listings.find(before=>before.sku===row.sku)?.mediaSha256]).filter((value):value is string=>Boolean(value)))]
 const approval = { fingerprint, reconciliation: report.reconciliation, artifact: report.artifact, reason, approvedBy: actor.id, approvedAt: at }
 const heldStatements = await reconcileHeldImages(env.DB, variants, revision)
 await commit(env.DB, actor, [
  env.DB.prepare('INSERT INTO bw_guard(value) SELECT CASE WHEN COALESCE((SELECT revision FROM bw_settings WHERE key=?),\'\')=? THEN 1 ELSE 0 END').bind(catalogSetting, context.store.revision ?? ''),
  env.DB.prepare("INSERT INTO bw_guard(value) SELECT CASE WHEN COALESCE((SELECT revision FROM bw_settings WHERE key='variant-attributes'),'')=? THEN 1 ELSE 0 END").bind(context.attributes.revision ?? ''),
  // Fail the whole atomic batch if an approved image was concurrently removed.
  env.DB.prepare('INSERT INTO bw_guard(value) SELECT CASE WHEN (SELECT count(*) FROM bw_product_images WHERE sha256 IN (SELECT value FROM json_each(?)))=? THEN 1 ELSE 0 END').bind(JSON.stringify([...new Set(report.rows.map(row => row.mediaSha256).filter(Boolean))]), new Set(report.rows.map(row => row.mediaSha256).filter(Boolean)).size),
  env.DB.prepare('INSERT INTO bw_settings(key,value_json,revision) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,revision=excluded.revision').bind(catalogSetting, JSON.stringify(listings), revision),
  env.DB.prepare("INSERT INTO bw_settings(key,value_json,revision) VALUES('variant-attributes',?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,revision=excluded.revision").bind(JSON.stringify(variants), revision),
  ...heldStatements,
  ...released.map(sha256=>releaseImage(env.DB,sha256)),
  audit(env.DB, actor, catalogSetting, 'import.approved', { revision, source: 'catalog-maintenance.apply', reason: JSON.stringify(approval) }),
 ])
 return { revision, fingerprint, listings, approval }
}

export async function readCatalogMaintenance(env: Bindings, actor: Actor) {
 requireCatalogOwner(actor)
 const [context, source] = await Promise.all([catalogContext(env.DB), catalogSource(env)])
 const items = new Map((source ?? []).map(item => [item.sku, item]))
 const mapped = new Map(context.store.listings.map(row => [row.sku, row]))
 // The first workbook includes every active Pier item, with recorded attributes where available.
 // Missing attributes stay blank and are an explicit preview issue until completed by the operator.
 const skus = new Set([...mapped.keys(), ...(source ?? []).filter(item => !item.archived).map(item => item.sku)])
 const listings: CatalogListing[] = [...skus].sort().map(sku => {
  const listing = mapped.get(sku), attributes = Object.hasOwn(context.attributes.variants, sku) ? context.attributes.variants[sku] : undefined
  return listing ?? { sku, variantKey: sku, style: attributes?.style ?? '', color: attributes?.color ?? '', size: attributes?.size ?? '', attributes: {}, categories: [], assortments: [], mediaSha256: attributes?.image?.sha256 ?? '', listing: 'listed', sourceItemId: items.get(sku)?.id ?? '', source: 'Pier', revision: context.store.revision ?? '' }
 })
 return { revision: context.store.revision, listings, sourceAvailable: source !== null, sourceRoute: catalogSourceRoute(env), media: context.media, sourceItems: source ?? [], currencySums: {}, assignmentNote: 'Assortment labels are maintained metadata; existing account price lists and buying-profile grants continue to control buyer access.' }
}
export async function catalogMaintenanceExport(env: Bindings, actor: Actor, format: 'json' | 'csv' | 'xlsx'): Promise<Response> {
 const data = await readCatalogMaintenance(env, actor)
 const items = new Map(data.sourceItems.map(item => [item.sku, item]))
 const headers = [...catalogColumns, 'name', 'barcode', 'itemId']
 const rows = data.listings.map(row => [row.sku, row.variantKey, row.style, row.color, row.size, JSON.stringify(row.attributes), row.categories.join('|'), row.assortments.join('|'), row.mediaSha256, row.listing, items.get(row.sku)?.name ?? '', items.get(row.sku)?.barcode ?? '', row.sourceItemId])
 const download = (body: BodyInit, type: string) => new Response(body, { headers: { 'content-type': type, 'content-disposition': `attachment; filename="barrow-catalog.${format}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })
 if (format === 'json') return download(JSON.stringify({ ...data, manifest: { listings: data.listings.length, mediaReferences: data.listings.filter(row => row.mediaSha256).length, currencySums: {} } }), 'application/json; charset=utf-8')
 if (!data.sourceAvailable) fail('CATALOG_SOURCE_UNAVAILABLE', 'Reconnect Pier before exporting a workbook with its current source-owned identifiers.', 503)
 if (rows.length > 5000) fail('CATALOG_LIMIT', 'Workbook export is limited to 5,000 rows; use the complete JSON export for this catalog.', 400)
 return format === 'csv' ? download(csvText([headers, ...rows]), 'text/csv; charset=utf-8') : download(catalogXlsx([headers, ...rows]), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
}

const seasonalAccount = async (env: Bindings, actor: Actor, id: unknown) => {
 requireCatalogOwner(actor)
 return account(env.DB, actor, text(id, 'Company', 100))
}

async function seasonalBuyers(db: D1Database, accountId: string) {
 return (await db.prepare(`SELECT p.id,p.email,p.role,p.version,m.display_name AS name
  FROM bw_company_members m JOIN oa_operators p ON m.user_id=p.id
  WHERE m.account_id=? AND m.state='active' AND m.erased_at IS NULL AND ${companyPurchasingRecipientSql()}
  ORDER BY m.display_name,p.id`).bind(accountId).all<{ id: string; email: string; role: string; version: number; name: string }>()).results
}

export async function readSeasonalCatalog(env: Bindings, actor: Actor, accountId: unknown) {
 const selected = await seasonalAccount(env, actor, accountId), at = await now()
 const [draft, active, pending, buyers] = await Promise.all([
  stagedCatalogSeason(env.DB, selected.id),
  effectiveCatalogSeason(env.DB, selected.id, at),
  pendingCatalogSeason(env.DB, selected.id, at),
  seasonalBuyers(env.DB, selected.id),
 ])
 return { draft: draft && seasonSummary(draft), active: active && seasonSummary(active), pending: pending && seasonSummary(pending), buyers: buyers.map(({ id, name, email }) => ({ id, name, email })) }
}

function seasonInstant(value: unknown) {
 if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}(?::\d{2}(?:\.\d{3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
     !Number.isFinite(Date.parse(value)) || new Date(value.slice(0, 10) + 'T00:00Z').toISOString().slice(0, 10) !== value.slice(0, 10))
  fail('INPUT', 'Choose a valid effective date and time with a timezone.', 400)
 const instant = new Date(value).toISOString()
 if (instant.length !== 24) fail('INPUT', 'Choose an effective time within the supported calendar years.', 400)
 return instant
}

type SeasonalDraftInput = CatalogInput & { accountId: string; name: string; effectiveAt: string; revision: string | null }
type SeasonalReviewInput = { accountId: string; revision: string; buyerId: string }

export async function stageSeasonalCatalog(env: Bindings, actor: Actor, input: SeasonalDraftInput) {
 const selected = await seasonalAccount(env, actor, input?.accountId)
 requireActiveAccount(selected)
 const name = text(input.name, 'Season name', 80), effectiveAt = seasonInstant(input.effectiveAt)
 const [prepared, previous] = await Promise.all([
  prepareCatalogMaintenance(env, actor, input, 'replace'),
  stagedCatalogSeason(env.DB, selected.id),
 ])
 if (effectiveAt <= (await now()).toISOString()) fail('SEASON_DATE', 'Choose an effective time in the future.', 400)
 if ((previous?.revision ?? null) !== input.revision) fail('CATALOG_CHANGED', 'Refresh the company’s draft before replacing it.')
 if (!prepared.report.canApply) {
  const issue = prepared.report.issues[0]
  fail('CATALOG_INVALID', issue ? `${issue.row ? `Row ${issue.row} · ` : ''}${issue.field}. ${issue.message}` : 'The source and planned catalog counts differ.', 400)
 }
 const media = new Map(prepared.context.media.map(image => [image.sha256, image]))
 const source = new Map(prepared.source?.map(item => [item.sku, item]))
 const assortment: SeasonalAssortment = {
  revision: crypto.randomUUID(), name, effectiveAt,
  variants: prepared.report.rows.map(({ sourceItemId, source: _source, revision: _revision, ...row }) => {
   const image = media.get(row.mediaSha256)
   const item = source.get(row.sku)
   return { ...row, itemId: sourceItemId, sourceName: item?.name, barcode: item?.barcode, ...(image ? { image } : {}) }
  }),
 }
 const key = seasonDraftKey(selected.id), value = JSON.stringify(assortment)
 if (new TextEncoder().encode(value).length > 1000000) fail('CATALOG_LIMIT', 'Use a seasonal assortment with at most 1 MB of listing metadata.', 400)
 const imageKeys = [...new Set(assortment.variants.flatMap(row => [
  ...(row.image ? [row.image.sha256] : []), ...(row.mediaSlots ?? []).map(slot => slot.sha256),
 ]))]
 await commit(env.DB, actor, [
  activeAccountGuard(env.DB, selected),
  env.DB.prepare("INSERT INTO bw_guard(value) SELECT CASE WHEN COALESCE((SELECT revision FROM bw_settings WHERE key=?),'')=? THEN 1 ELSE 0 END").bind(key, previous?.revision ?? ''),
  env.DB.prepare('INSERT INTO bw_guard(value) SELECT CASE WHEN (SELECT count(*) FROM bw_product_images WHERE sha256 IN (SELECT value FROM json_each(?)))=? THEN 1 ELSE 0 END').bind(JSON.stringify(imageKeys), imageKeys.length),
  env.DB.prepare('INSERT INTO bw_settings(key,value_json,revision) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,revision=excluded.revision').bind(key, value, assortment.revision),
  audit(env.DB, actor, selected.id, 'catalog.season-staged', { accountId: selected.id, revision: assortment.revision, source: 'catalog-maintenance.season-stage', reason: JSON.stringify({ artifact: prepared.report.artifact, reconciliation: prepared.report.reconciliation }) }),
 ])
 return seasonSummary(assortment)
}

async function seasonalReview(env: Bindings, actor: Actor, input: SeasonalReviewInput) {
 const selected = await seasonalAccount(env, actor, input?.accountId)
 requireActiveAccount(selected)
 const assortment = await stagedCatalogSeason(env.DB, selected.id)
 if (!assortment || assortment.revision !== input.revision) fail('CATALOG_CHANGED', 'Refresh the company’s current draft before previewing it.')
 if (assortment.effectiveAt <= (await now()).toISOString()) fail('SEASON_DATE', 'Stage the assortment again with a future effective time.', 400)
 const buyer = (await seasonalBuyers(env.DB, selected.id)).find(person => person.id === input.buyerId)
 if (!buyer) fail('NOT_FOUND', 'Choose a current buyer with purchasing rights in this company.', 404)
 const member = await requireCompanyRight(env.DB, { ...buyer, agent: false }, selected.id, 'purchasing')
 const state = await pierReadOnlyState(env)
 const catalog = await catalogue(env, selected, { assortment, state })
 const source = new Map(state.items.filter((item: any) => !item.archived).map((item: any) => [item.sku, item.id]))
 if (listedSeasonalVariants(assortment).some(row => source.get(row.sku) !== row.itemId)) fail('CATALOG_CHANGED', 'A staged listing changed in Pier. Preview and stage the workbook again.')
 const items = catalog.items.map(({ sku, name, style, color, size, unitCents, unit, pricing, units }) => ({ sku, name, style, color, size, unitCents, unit, pricing, units }))
 const retirements = await catalogRetirements(env.DB, selected.id, assortment, Array.isArray(state.orders) ? state.orders : [], await pierOrigin(env))
 const fingerprint = await digest(JSON.stringify({ revision: assortment.revision, company: selected.revision, buyer: buyer.id, membership: member?.revision, currency: catalog.currency, items, retirements }))
 return { selected, member, assortment, report: { season: seasonSummary(assortment), buyer: { id: buyer.id, name: buyer.name }, currency: catalog.currency, items, retirements, fingerprint } }
}

export async function previewSeasonalCatalog(env: Bindings, actor: Actor, input: SeasonalReviewInput) {
 return (await seasonalReview(env, actor, input)).report
}

export async function scheduleSeasonalCatalog(env: Bindings, actor: Actor, input: SeasonalReviewInput & { fingerprint: string }) {
 const { selected, member, assortment, report } = await seasonalReview(env, actor, input)
 if (report.fingerprint !== input.fingerprint) fail('CATALOG_CHANGED', 'The company’s buyer preview changed. Review it again before scheduling.')
 const at = await now()
 if (assortment.effectiveAt <= at.toISOString()) fail('SEASON_DATE', 'Stage the assortment again with a future effective time.', 400)
 if (await pendingCatalogSeason(env.DB, selected.id, at)) fail('SEASON_PENDING', 'This company already has an upcoming assortment.')
 await commit(env.DB, actor, [
  activeAccountGuard(env.DB, selected),
  companyRightsGuard(env.DB, member),
  env.DB.prepare('DELETE FROM bw_settings WHERE key=? AND revision=?').bind(seasonDraftKey(selected.id), assortment.revision),
  changed(env.DB),
  env.DB.prepare('INSERT INTO bw_settings(key,value_json,revision) VALUES(?,?,?)').bind(seasonKey(selected.id, assortment.effectiveAt), JSON.stringify(assortment), assortment.revision),
  audit(env.DB, actor, selected.id, 'catalog.season-scheduled', { accountId: selected.id, revision: assortment.revision, source: 'catalog-maintenance.season-schedule', reason: `Scheduled for ${assortment.effectiveAt} after reviewing buyer ${report.buyer.id} and retirement impact. Fingerprint ${report.fingerprint}.` }),
 ])
 return seasonSummary(assortment)
}

export async function reviewSeasonalRetirements(env: Bindings, actor: Actor, accountId: unknown, revision: unknown) {
 const selected = await seasonalAccount(env, actor, accountId), at = await now()
 const [active, pending] = await Promise.all([effectiveCatalogSeason(env.DB, selected.id, at), pendingCatalogSeason(env.DB, selected.id, at)])
 const assortment = [active, pending].find(value => value?.revision === revision)
 if (!assortment) fail('NOT_FOUND', 'No active or upcoming assortment matches this revision.', 404)
 let sourceOrders = [], sourceOrigin: string | undefined
 try {
  const state = await pierReadOnlyState(env)
  if (Array.isArray(state.orders)) sourceOrders = state.orders
  sourceOrigin = await pierOrigin(env)
 } catch (cause) {
  if (!(cause instanceof Problem) || cause.code !== 'PIER_UNAVAILABLE') throw cause
 }
 return { season: seasonSummary(assortment), retirements: await catalogRetirements(env.DB, selected.id, assortment, sourceOrders, sourceOrigin) }
}
