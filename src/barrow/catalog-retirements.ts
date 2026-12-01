import { decimal, format } from './pier'
import type { Line, Order } from './model'
import { listedSeasonalVariants, type SeasonalAssortment } from './catalog-seasons'

type SourceLine = { itemId: string; quantity: string; dispatched: string; cancelled: string }
type SourceOrder = { id: string; customerId: string; lines: SourceLine[] }
type ReviewRecord = { id: string; reference?: string; lines: Line[]; pierOrderId?: string; pierOrigin: string; pierCustomerId?: string }

export async function catalogRetirements(db: D1Database, accountId: string, assortment: SeasonalAssortment, sourceOrders: SourceOrder[], sourceOrigin?: string) {
 const eligible = new Map(listedSeasonalVariants(assortment).map(row => [row.sku, row.itemId]))
 const upstream = new Map(sourceOrders.map(order => [order.id, order]))
 const result = await db.batch<{ value_json: string }>([
  db.prepare("SELECT value_json FROM bw_orders WHERE account_id=? AND (json_extract(value_json,'$.status') NOT IN ('draft','cancelled','superseded') OR json_extract(value_json,'$.prebookRelease') IS NOT NULL) ORDER BY id").bind(accountId),
  db.prepare("SELECT value_json FROM bw_prebooks WHERE account_id=? AND json_extract(value_json,'$.state')='committed' ORDER BY id").bind(accountId),
 ])
 const orders = result[0].results.map(row => JSON.parse(row.value_json) as Order)
 const released = new Set(orders.filter(order => order.prebookRelease).map(order => order.id))
 const prebooks = result[1].results.map(row => JSON.parse(row.value_json) as ReviewRecord)
 const affected = (record: ReviewRecord, kind: 'order' | 'prebook') => {
  const sourceOrder = record.pierOrderId && record.pierOrigin === sourceOrigin ? upstream.get(record.pierOrderId) : undefined
  const sourceLines = sourceOrder?.customerId === record.pierCustomerId && Array.isArray(sourceOrder?.lines) ? sourceOrder.lines : []
  const groups = new Map<string, { sku: string; description: string; style?: string; ordered: bigint; unit: string }>()
  for (const line of record.lines) {
   if (eligible.get(line.sku) === line.itemId) continue
   const group = groups.get(line.itemId) ?? { sku: line.sku, description: line.name, ...(line.style ? { style: line.style } : {}), ordered: 0n, unit: line.baseUnit ?? line.unit ?? 'base unit' }
   group.ordered += decimal(line.baseQuantity ?? String(line.quantity))
   groups.set(line.itemId, group)
  }
  const lines = [...groups].flatMap(([itemId, { ordered, ...details }]) => {
   const source = sourceLines.find(line => line.itemId === itemId)
   const remaining = !record.pierOrderId ? ordered : source && decimal(source.quantity) === ordered
    ? ordered - decimal(source.dispatched) - decimal(source.cancelled) : null
   return remaining === 0n ? [] : [{ ...details, remaining: remaining !== null && remaining > 0n ? format(remaining) : null }]
  })
  return lines.length ? [{ id: record.id, reference: record.reference, kind, lines }] : []
 }
 return [
  ...orders.flatMap(order => {
   if (['draft', 'cancelled', 'superseded'].includes(order.status)) return []
   const lines = order.lines.filter((_, index) => !order.prebook?.windows.some(window => window.lineIndexes.includes(index) && window.releaseId && released.has(window.releaseId)))
   return affected({ ...order, lines }, order.prebook || order.prebookRelease ? 'prebook' : 'order')
  }),
  ...prebooks.flatMap(prebook => affected(prebook, 'prebook')),
 ]
}
