import type { Bindings } from '../auth.server'
import { audit, changed, commit } from './access'
import { account } from './accounts'
import { activeAccountGuard, requireActiveAccount } from './account-profile'
import { orderBuyingProfile } from './buying-profiles'
import { now } from './clock'
import { admitCredit, creditPolicy, creditSignature } from './credit-policy'
import { deltaMutationGuard } from './imports/delta-entry'
import { fail, integer, requireSupplier, supplierDate, text, type Account, type Actor, type Line, type Order } from './model'
import { catalogue, decimal, format, pierOrigin, reservationLines } from './pier'
import { prebookCapacity, prebookEpoch, prebookWarehouseAdmission, releaseDate } from './prebooks'
import { quantityMessage, quantityProblem } from './quantity-rules'
import { deliveryTotal } from './shipping'
import { prepareLines } from './unit-lines'
import { convertQuantity, sellingUnits } from './units'
import type { CommissionSnapshot } from './commission-rules'

type WindowId = 'now' | 'later'
type Cancellation = { revision: string; line: number; quantity: number; by: string; at: string; reason: string }
type SplitLine = Line & { sourceLine: number; quantityRule?: { minQty: number; casePack?: number; increment?: number } }
type Window = { id: WindowId; shipDate: string; lines: SplitLine[]; cancelled: Cancellation[]; releaseId?: string }
export type SplitPlan = { windows: Window[]; supply: Awaited<ReturnType<typeof prebookCapacity>>['supply']; acceptedBy?: string; acceptedAt?: string; restored?: boolean }
export type SplitRelease = { orderId: string; windowId: WindowId; restored?: boolean }
type Catalogue = Awaited<ReturnType<typeof catalogue>>
type StockLine = { itemId: string; quantity: string; dispatched: string; reserved: string; backorder: string; cancelled: string }

function resize(line: SplitLine, quantity: number): SplitLine {
 return { ...line, quantity, baseQuantity: convertQuantity(quantity, line.conversion ?? '1'), lineCents: quantity * line.unitCents }
}

export async function prepareSplit(env: Bindings, selected: Account, order: Order, input: any, available: Catalogue, today: string) {
 const laterDate = releaseDate(input?.laterDate)
 if (laterDate <= today || order.cancelAfter && laterDate > order.cancelAfter) fail('SPLIT_DATE', 'Choose a later ship date within the order’s cancel window.')
 if (order.requestedDate || order.lines.some(line => line.requestedDate || line.cancelAfter)) fail('SPLIT_DATE', 'Use release dates when splitting delivery. Clear the separate requested delivery and line dates.')
 if (!Array.isArray(input.nowQuantities) || input.nowQuantities.length !== order.lines.length) fail('SPLIT_QUANTITY', 'Choose the early quantity for every line.', 400)
 const early: SplitLine[] = [], later: SplitLine[] = []
 for (const [sourceLine, line] of order.lines.entries()) {
  const offer = available.items.find(item => item.sku === line.sku)!
  const unit = sellingUnits(offer).find(unit => unit.code === line.unit)
  if (!Number.isSafeInteger(line.quantity) || unit?.quantityKind === 'measured' || line.pricing || line.promotion || line.quote || line.lineCents !== line.quantity * line.unitCents) fail('SPLIT_PRICE', 'Split delivery currently requires whole selling units at fixed prices.')
  const { minQty, casePack, increment } = offer
  const agreed = { ...line, sourceLine, quantityRule:{ minQty, casePack, increment } }
  const first = integer(input.nowQuantities[sourceLine], 'Early release quantity', 0, line.quantity)
  if (first) early.push(resize(agreed, first))
  if (first < line.quantity) later.push(resize(agreed, line.quantity - first))
 }
 if (!early.length || !later.length) fail('SPLIT_QUANTITY', 'Choose quantities for both the early and later release.')
 const windows: Window[] = [{ id:'now', shipDate:today, lines:early, cancelled:[] }, { id:'later', shipDate:laterDate, lines:later, cancelled:[] }]
 const supply = await splitCapacity(env, selected, windows, order.id, available, today)
 return { windows, supply } satisfies SplitPlan
}

async function splitCapacity(env: Bindings, selected: Account, windows: Window[], id: string, available: Catalogue, today: string) {
 const [early, later] = windows
 if (later.shipDate <= today) fail('SPLIT_DATE', 'The later ship date has arrived. Prepare a new plan at live stock.')
 prepareLines(early.lines, available.items, today)
 prepareLines(later.lines, available.items, today, false)
 return (await prebookCapacity(env, selected, later.lines.map(line => ({...line, requestedDate:later.shipDate})), id, { catalogue:available })).supply
}

export async function splitAdmission(env: Bindings, selected: Account, order: Order) {
 if (!order.split) return []
 if (order.split.restored) fail('RESTORED', 'Restored delivery plans cannot initiate releases.')
 const epoch = await prebookEpoch(env.DB)
 const available = await catalogue(env, selected)
 await splitCapacity(env, selected, order.split.windows, order.id, available, supplierDate(await now()))
 return epoch
}

async function checkRemainingQuantity(env: Bindings, actor: Actor, order: Order, lines: SplitLine[], sku: string, today: string) {
 const remaining = lines.filter(line => line.sku === sku)
 if (!remaining.length) return
 const { quantityRule, baseUnit } = remaining[0]
 if (!quantityRule) {
  // Plans saved before the quantity rules were included retain their original validation path.
  const selected = (await orderBuyingProfile(env.DB, actor, await account(env.DB, actor, order.accountId), order)).selected
  prepareLines(remaining, (await catalogue(env, selected)).items, today, false)
  return
 }
 const total = remaining.reduce((sum, line) => sum + decimal(line.baseQuantity!), 0n)
 const quantity = format(total)
 const problem = quantityProblem(quantity, quantityRule, baseUnit)
 if (problem) fail(total < BigInt(quantityRule.minQty) * 1000000n ? 'MINIMUM' : 'QUANTITY', quantityMessage(sku, quantity, problem, baseUnit))
}

export async function splitCommand(env: Bindings, actor: Actor, type: string, p: any, order: Order) {
 requireSupplier(actor)
 const plan = order.split
 if (!plan || order.status !== 'approved' || plan.restored) fail('SPLIT_STATE', 'An accepted, active delivery plan is required.')
 const window = plan.windows.find(row => row.id === p.windowId)
 if (!window) fail('NOT_FOUND', 'Delivery release not found.', 404)
 if (type === 'split.release' && window.releaseId) return { order, releaseId:window.releaseId }

 const cancelling = type === 'split.cancel'
 const sourceLine = cancelling ? integer(p.line, 'Order line', 1, order.lines.length) - 1 : -1
 const quantity = cancelling ? integer(p.quantity, 'Cancellation quantity', 1, 1000000) : 0
 const reason = text(p.reason, 'Release reason', 160)
 if (cancelling && window.cancelled.some(event => event.revision === p.revision && event.by === actor.id && event.line === sourceLine && event.quantity === quantity && event.reason === reason)) return { order }
 if (order.revision !== p.revision) fail('CHANGED', 'Refresh the order before changing this release.')
 if (window.releaseId) fail('SPLIT_RELEASED', 'This release already has a fulfillment order. Manage its stock through that order.')

 const at = await now(), today = supplierDate(at)
 const guards = [...await prebookEpoch(env.DB), await deltaMutationGuard(env.DB, order.accountId)]
 const releaseStatements: D1PreparedStatement[] = []
 if (cancelling) {
  if (window.id !== 'later') fail('SPLIT_CANCEL', 'Only an unreleased later quantity can be cancelled here.')
  const line = window.lines.find(row => row.sourceLine === sourceLine)
  if (!line || line.quantity < quantity) fail('SPLIT_QUANTITY', 'Cancel up to the remaining quantity of a later line.')
  const remaining = window.lines.flatMap(row => row !== line ? [row] : row.quantity === quantity ? [] : [resize(row, row.quantity - quantity)])
  await checkRemainingQuantity(env, actor, order, remaining, line.sku, today)
  window.lines = remaining
  window.cancelled.push({ revision:order.revision, line:sourceLine, quantity, by:actor.id, at:at.toISOString(), reason })
 } else {
  if (!window.lines.length) fail('SPLIT_CANCELLED', 'This release has no remaining quantities.')
  if (today < window.shipDate || order.cancelAfter && today > order.cancelAfter) fail('SPLIT_DATE', 'Release on or after its ship date and within the agreed cancel window.')
  const selected = (await orderBuyingProfile(env.DB, actor, await account(env.DB, actor, order.accountId), order)).selected
  requireActiveAccount(selected)
  if (order.pierOrigin !== await pierOrigin(env)) fail('PIER_CHANGED', 'Reconnect the original inventory authority.')
  await prebookWarehouseAdmission(env, selected)
  const id = `${order.id}-S${window.id === 'now' ? 1 : 2}`
  const { split, document, poRelease, freightQuotes, approvalRoute, replaces, reorderedFrom, reorderReview, ...snapshot } = order
  const lines = window.lines.map(({ sourceLine, quantityRule, ...line }) => ({ ...line, requestedDate:window.shipDate }))
  const delivery = window.id === 'now' ? order.delivery : undefined
  const release: Order = {
   ...snapshot, id, splitRelease:{ orderId:order.id, windowId:window.id }, lines, delivery, totalCents:deliveryTotal(lines, delivery),
   requestedDate:window.shipDate, status:'submitted', revision:crypto.randomUUID(),
   creditPolicySnapshot:creditSignature(await creditPolicy(env.DB,order.accountId)), preparedAt:at.toISOString(), approvedAt:undefined, approvedBy:undefined,
  }
  guards.push(activeAccountGuard(env.DB, selected), ...await admitCredit(env, release, order))
  releaseStatements.push(env.DB.prepare('INSERT INTO bw_orders VALUES(?,?,?,?)').bind(id, order.accountId, JSON.stringify(release), release.revision),
   audit(env.DB, actor, id, 'split.release-created', { accountId:order.accountId, orderId:id, revision:release.revision, source:type, reason }))
  window.releaseId = id
 }
 const previous = order.revision
 order.revision = crypto.randomUUID()
 await commit(env.DB, actor, [...guards, env.DB.prepare('UPDATE bw_orders SET value_json=?,revision=? WHERE id=? AND revision=?').bind(JSON.stringify(order), order.revision, order.id, previous), changed(env.DB), ...releaseStatements,
  audit(env.DB, actor, order.id, type, { accountId:order.accountId, orderId:order.id, revision:order.revision, source:type, reason })])
 return { order, ...(window.releaseId ? { releaseId:window.releaseId } : {}) }
}

export async function splitCommission(db: D1Database, order: Order) {
 const link = order.splitRelease!
 const parent = await db.prepare('SELECT c.value_json AS commission,o.value_json AS original FROM bw_order_commissions c JOIN bw_orders o ON o.id=c.order_id WHERE o.id=? AND o.account_id=?').bind(link.orderId, order.accountId).first<{commission:string;original:string}>()
 const window = parent && (JSON.parse(parent.original) as Order).split?.windows.find(row => row.id === link.windowId && row.releaseId === order.id)
 if (!parent || !window) fail('SPLIT_ATTRIBUTION', 'Original delivery plan attribution is unavailable.')
 const snapshot = JSON.parse(parent.commission) as CommissionSnapshot
 return { snapshot:{ ...snapshot, lines:window.lines.map((line, index) => ({...snapshot.lines[line.sourceLine], line:index+1})) },
  guard:db.prepare('INSERT INTO bw_guard(value) SELECT CASE WHEN value_json=? THEN 1 ELSE 0 END FROM bw_order_commissions WHERE order_id=?').bind(parent.commission,link.orderId) }
}

export function splitStock(result: any, lines: Line[]) {
 const expected = reservationLines(lines), actual: StockLine[] = result?.lines
 if (!Array.isArray(actual) || actual.length !== expected.length) fail('PIER_RESPONSE', 'Pier release lines do not match the agreed quantities.', 502)
 for (const line of expected) {
  const matches = actual.filter(row => row.itemId === line.itemId)
  const stock = matches[0]
  if (matches.length !== 1 || decimal(stock.quantity) !== decimal(line.quantity) || decimal(line.quantity) !== decimal(stock.dispatched) + decimal(stock.reserved) + decimal(stock.backorder) + decimal(stock.cancelled)) fail('PIER_RESPONSE', 'Pier release quantities do not reconcile.', 502)
 }
 return {
  lines:actual.map(({itemId, quantity, dispatched, reserved, backorder, cancelled}) => ({itemId, quantity, dispatched, reserved, backorder, cancelled})),
  ready:actual.every(line => decimal(line.backorder) === 0n && decimal(line.cancelled) === 0n),
  dispatched:actual.every(line => decimal(line.dispatched) === decimal(line.quantity)),
 }
}

export function splitRows(order: Order, releases: ReadonlyMap<string, Order>) {
 return order.split?.windows.map(window => {
  const release = releases.get(window.releaseId ?? '')
  const cancelled = window.cancelled.reduce((sum, event) => sum + decimal(convertQuantity(event.quantity, order.lines[event.line].conversion ?? '1')), 0n)
  const planned = window.lines.reduce((sum, line) => sum + decimal(line.baseQuantity!), 0n)
  const stock = release?.release?.confirmedAt ? release.release.lines?.map(line=>({...line,backorder:'0'})) : release?.reservation as StockLine[] | undefined
  const sum = (key: 'dispatched'|'reserved'|'backorder'|'cancelled') => (stock ?? []).reduce((total, line) => total + decimal(line[key]), 0n)
  const freightCents = window.id === 'now' ? order.delivery?.totalCents ?? 0 : 0
  return { id:`${order.id}:${window.id}`, orderId:order.id, accountId:order.accountId, revision:order.revision, currency:order.currency ?? 'AUD',
   windowId:window.id, shipDate:window.shipDate, releaseId:window.releaseId ?? null, sourceOrderId:release?.pierOrderId ?? null, sourceRevision:release?.revision ?? null,
   releaseStatus:release?.status ?? null, invoice:release?.invoice ?? null, freightCents, totalCents:deliveryTotal(window.lines) + freightCents,
   ordered:format(planned + cancelled), shipped:format(sum('dispatched')), cancelled:format(cancelled + sum('cancelled')),
   allocated:format(sum('reserved')), backordered:format(stock ? sum('backorder') : window.id === 'later' ? planned : 0n),
   outstanding:format(planned - sum('dispatched') - sum('cancelled')), pending:format(!stock && window.id === 'now' ? planned : 0n), lines:window.lines, history:window.cancelled,
   ownerId:order.approvedBy ?? null, restored:Boolean(order.split?.restored) }
 }) ?? []
}

export async function splitView(db: D1Database, order: Order) {
 const ids = order.split?.windows.flatMap(window => window.releaseId ? [window.releaseId] : []) ?? []
 if (!ids.length) return splitRows(order, new Map())
 const records = (await db.prepare('SELECT value_json FROM bw_orders WHERE account_id=? AND id IN (SELECT value FROM json_each(?))').bind(order.accountId, JSON.stringify(ids)).all<{value_json:string}>()).results.map(row=>JSON.parse(row.value_json) as Order).filter(row=>row.splitRelease?.orderId===order.id)
 return splitRows(order, new Map(records.map(row => [row.id,row])))
}
