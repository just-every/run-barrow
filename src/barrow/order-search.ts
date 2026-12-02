import { companyOrderScope } from './company-access'
import type { Bindings } from '../auth.server'
import { fail, requirePerson, type Actor } from './model'
import type { TrackingPackage } from './shipment-tracking'

export type MatchingParcel = Pick<TrackingPackage, 'id' | 'shipmentId' | 'carrier' | 'code'>

const pageSize = 25
const sorts: Record<string, string> = {
 newest: "json_extract(o.value_json,'$.preparedAt') DESC, o.id DESC",
 oldest: "json_extract(o.value_json,'$.preparedAt') ASC, o.id ASC",
 'ship-asc': "(json_extract(o.value_json,'$.requestedDate') IS NULL OR json_extract(o.value_json,'$.requestedDate')=''), json_extract(o.value_json,'$.requestedDate') ASC, o.id ASC",
 'ship-desc': "(json_extract(o.value_json,'$.requestedDate') IS NULL OR json_extract(o.value_json,'$.requestedDate')=''), json_extract(o.value_json,'$.requestedDate') DESC, o.id ASC",
}

/** RPT-006: filter and page in D1; never transfer the full order collection to search. */
export async function searchOrders(env: Bindings, actor: Actor, query: URLSearchParams) {
 requirePerson(actor)
 const sort = query.get('sort') ?? 'newest', rawPage = query.get('page') ?? '1'
 if (!Object.hasOwn(sorts, sort) || !/^[1-9]\d{0,5}$/.test(rawPage)) fail('SEARCH', 'Choose a listed sort and a positive page number up to 999999.', 400)
 const page = Number(rawPage), clauses = ["json_extract(o.value_json,'$.status') <> 'superseded'"], values: (string|number)[] = []
 const trackingNumber = (query.get('trackingNumber') ?? '').trim()
 if (trackingNumber.length > 160) fail('SEARCH', 'Search fields accept at most 160 characters.', 400)
 const trackingValues: string[] = []
 let trackingQuery = ''
 if (trackingNumber) {
  trackingValues.push(trackingNumber)
  const warehouses = actor.staff?.warehouses ?? 'all'
  // Like the package door, require known sources and authority over every warehouse on a parcel.
  const warehouseScope = warehouses === 'all' ? '' : `
   AND json_type(p.value_json,'$.warehouses') = 'array'
   AND json_array_length(p.value_json,'$.warehouses') > 0
   AND NOT EXISTS (
    SELECT 1 FROM json_each(p.value_json,'$.warehouses') source
    WHERE NOT EXISTS (SELECT 1 FROM json_each(?) allowed WHERE allowed.value = source.value)
   )`
  if (warehouses !== 'all') trackingValues.push(JSON.stringify(warehouses))
  trackingQuery = `WITH matches AS (
   SELECT p.order_id, p.account_id, json_group_array(json_object(
    'id', p.id, 'shipmentId', json_extract(p.value_json,'$.shipmentId'),
    'carrier', json_extract(p.value_json,'$.carrier'), 'code', json_extract(p.value_json,'$.code')
   ) ORDER BY p.id) AS parcels
   FROM bw_tracking_packages p
   WHERE lower(json_extract(p.value_json,'$.code')) = lower(?) ${warehouseScope}
   GROUP BY p.order_id, p.account_id
  )`
 }
 const visible=companyOrderScope(actor,'a.id','o.value_json');if(visible.sql)clauses.push(visible.sql.replace(/^ AND /,''));values.push(...visible.values)
 const expressions: Record<string, string[]> = {
  company: ["json_extract(o.value_json,'$.customerName')", "json_extract(a.value_json,'$.name')"],
  po: ["json_extract(o.value_json,'$.reference')"],
  externalId: ["json_extract(o.value_json,'$.pierOrderId')", "json_extract(o.value_json,'$.pierReference')", "json_extract(o.value_json,'$.invoice.number')"],
 }
 for (const key of ['company', 'po', 'externalId', 'sku']) {
  const term = (query.get(key) ?? '').trim()
  if (term.length > 160) fail('SEARCH', 'Search fields accept at most 160 characters.', 400)
  if (!term) continue
  // instr treats %, _ and quotes literally. SQLite lower provides ASCII case folding.
  if (key === 'sku') {
   clauses.push("EXISTS (SELECT 1 FROM json_each(o.value_json,'$.lines') line WHERE instr(lower(json_extract(line.value,'$.sku')),lower(?)) > 0)")
   values.push(term)
  } else {
   clauses.push('(' + expressions[key].map(expression => `instr(lower(COALESCE(${expression},'')),lower(?)) > 0`).join(' OR ') + ')')
   values.push(...expressions[key].map(() => term))
  }
 }
 const rows = await env.DB.prepare(`${trackingQuery}
  SELECT o.id,o.account_id,o.revision, ${trackingNumber ? 'matches.parcels' : 'NULL'} parcels,
  json_extract(o.value_json,'$.customerName') company,json_extract(o.value_json,'$.reference') po,
  json_extract(o.value_json,'$.pierOrderId') external_id,json_extract(o.value_json,'$.pierReference') external_reference,
  json_extract(o.value_json,'$.requestedDate') ship_window,json_extract(o.value_json,'$.preparedAt') prepared_at,
  json_extract(o.value_json,'$.status') status,json_extract(o.value_json,'$.currency') currency,
  json_extract(o.value_json,'$.totalCents') total_cents
  FROM bw_orders o JOIN bw_accounts a ON a.id=o.account_id
  ${trackingNumber ? 'JOIN matches ON matches.order_id=o.id AND matches.account_id=o.account_id' : ''}
  WHERE ${clauses.join(' AND ')}
  ORDER BY ${sorts[sort]} LIMIT ? OFFSET ?`).bind(...trackingValues, ...values, pageSize + 1, (page - 1) * pageSize).all<any>()
 return {
  rows: rows.results.slice(0, pageSize).map(row => ({
   id: row.id as string, revision: row.revision as string, accountId: row.account_id as string,
   company: row.company as string, po: row.po as string, externalId: (row.external_id ?? row.external_reference ?? null) as string|null,
   shipWindow: (row.ship_window || null) as string|null, preparedAt: row.prepared_at as string, status: row.status as string,
   currency: (row.currency ?? 'AUD') as 'USD'|'AUD', totalCents: row.total_cents as number,
   matchingParcels: (row.parcels ? JSON.parse(row.parcels) : []) as MatchingParcel[],
   orderPath: `/api/barrow/orders/${encodeURIComponent(row.id)}`,
  })),
  page, pageSize, hasNext: rows.results.length > pageSize,
 }
}
