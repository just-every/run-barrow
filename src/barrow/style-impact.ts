import type { Bindings } from '../auth.server'
import { fulfillmentQuantities } from './fulfillment-lines'
import { fail, requireSupplier, text, type Actor, type Line, type Order } from './model'
import { decimal, pierOrigin, pierReadOnlyState } from './pier'
import type { IntakePrebook } from './prebook-intake'
import { prebookBaseQuantity, prebookLineRows } from './prebook-view'
import { deliveryDay } from './shipping-rules'
import { staffScope } from './staff-access'
import { formatMicro } from './units'
import { variantAttributes } from './variant-attributes'

type Currency = NonNullable<Order['currency']>
type ImpactLine = { sku: string; shipDate: string; quantity: string; unit: string; wholesaleCents: number }
type Demand = { id: string; accountId: string; account: string; reference: string; currency: Currency; kind: 'order' | 'prebook' | 'prebook-release'; prebookId?: string }
type Issue = Demand & { sku: string; reason: string }
type Stored = { value_json: string; account: string }
type Candidate = { line: Line; date?: string }

function totals(lines: ImpactLine[]) {
 const units = new Map<string, bigint>()
 let wholesaleCents = 0
 for (const line of lines) {
  units.set(line.unit, (units.get(line.unit) ?? 0n) + decimal(line.quantity))
  wholesaleCents += line.wholesaleCents
 }
 if (!Number.isSafeInteger(wholesaleCents)) fail('MONEY', 'The selected window exceeds the supported exact-cent range. Choose a narrower window.', 400)
 return { quantities: [...units].map(([unit, quantity]) => ({ unit, quantity: formatMicro(quantity) })), wholesaleCents }
}

function impactLine(line: Line, shipDate: string, remaining: bigint): ImpactLine {
 const booked = decimal(prebookBaseQuantity(line))
 const cents = BigInt(line.lineCents ?? Math.round(line.quantity * line.unitCents))
 // Prorate the frozen net merchandise amount, including discounts, and round once per line.
 return { sku: line.sku, shipDate, quantity: formatMicro(remaining), unit: line.baseUnit ?? line.unit ?? 'units',
  wholesaleCents: Number((cents * remaining + booked / 2n) / booked) }
}

/** ORD-016 preview. Whole-order invoices cover every line; a recorded invoice removes the entire order from consideration. */
export async function styleImpact(env: Bindings, actor: Actor, params: URLSearchParams) {
 requireSupplier(actor)
 if (actor.staff && (actor.staff.role !== 'sales-manager' || actor.staff.warehouses !== 'all')) {
  fail('FORBIDDEN', 'The style impact preview requires sales manager authority across warehouses.', 403)
 }
 const match = params.get('match') ?? 'style'
 if (match !== 'style' && match !== 'sku') fail('INPUT', 'Choose Style or SKU as the match field.', 400)
 const product = text(params.get('product'), match === 'style' ? 'Style' : 'SKU', 100)
 const option = (key: string, label: string, max: number) => {
  const value = params.get(key)?.trim()
  return value ? text(value, label, max) : ''
 }
 const color = option('color', 'Color', 60), size = option('size', 'Size', 30)
 const from = deliveryDay(params.get('from'), 'First ship date'), to = deliveryDay(params.get('to'), 'Last ship date')
 if (from > to) fail('DATES', 'The first ship date must be on or before the last ship date.', 400)

 const scope = staffScope(actor, 'o.account_id')
 const [orders, intake, { variants }] = await Promise.all([
  env.DB.prepare(`SELECT o.value_json, json_extract(a.value_json,'$.name') AS account
   FROM bw_orders o JOIN bw_accounts a ON a.id=o.account_id
   WHERE json_extract(o.value_json,'$.status') IN ('submitted','reserving','shortfall','approved','releasing')
   AND json_extract(o.value_json,'$.invoice') IS NULL${scope.sql} ORDER BY o.id`).bind(...scope.values).all<Stored>(),
  env.DB.prepare(`SELECT o.value_json, json_extract(a.value_json,'$.name') AS account
   FROM bw_prebooks o JOIN bw_accounts a ON a.id=o.account_id
   WHERE json_extract(o.value_json,'$.state')='committed'${scope.sql} ORDER BY o.id`).bind(...scope.values).all<Stored>(),
  variantAttributes(env.DB),
 ])
 const key = (value: string | undefined) => value?.normalize('NFC').toLocaleLowerCase('en-US')
 const productKey = key(product), colorKey = key(color), sizeKey = key(size)
 const matches = (line: Line) => {
  const variant = Object.hasOwn(variants, line.sku) ? variants[line.sku] : undefined
  const identity = match === 'sku' ? line.sku : line.style ?? variant?.style
  return key(identity) === productKey
   && (!color || key(line.color ?? variant?.color) === colorKey)
   && (!size || key(line.size ?? variant?.size) === sizeKey)
 }
 const inWindow = (date?: string): date is string => Boolean(date && date >= from && date <= to)
 const affected: (Demand & ReturnType<typeof totals> & { lines: ImpactLine[] })[] = []
 const issues: Issue[] = []
 const add = (order: Demand, lines: ImpactLine[]) => {
  if (lines.length) affected.push({ ...order, ...totals(lines), lines })
 }
 // Load the original Pier state once, only when a matching order has a recorded handoff.
 let source: Promise<{ origin: string | undefined; orders: Map<string, unknown> } | null> | undefined
 const readSource = () => source ??= Promise.all([pierOrigin(env), pierReadOnlyState(env)])
  .then(([origin, state]) => ({ origin, orders: new Map<string, unknown>(state.orders.map((order: {id: string}) => [order.id, order])) }))
  .catch(() => null)

 for (const row of orders.results) {
  const order = JSON.parse(row.value_json) as Order
  const demand: Demand = { id: order.id, accountId: order.accountId, account: row.account, reference: order.reference,
   currency: order.currency ?? 'AUD', kind: order.prebook ? 'prebook' : order.prebookRelease ? 'prebook-release' : 'order',
   ...(order.prebookRelease ? { prebookId: order.prebookRelease.orderId } : {}) }
  if (order.prebook) {
   add(demand, prebookLineRows(order).flatMap(({ line, view }) =>
    view.releaseId === null && inWindow(view.estimatedDate) && matches(line)
     ? [impactLine(line, view.estimatedDate, decimal(view.outstanding))] : []))
   continue
  }

  const selected: Candidate[] = order.lines.flatMap(line => {
   const date = line.requestedDate || order.requestedDate || undefined
   return (!date || inWindow(date)) && matches(line) ? [{ line, date }] : []
  })
  if (!selected.length) continue
  const unknown = (reason: string, entries: Candidate[] = selected) => {
   for (const sku of new Set(entries.map(({ line }) => line.sku))) issues.push({ ...demand, sku, reason })
  }
  const lines: ImpactLine[] = []
  const include = (entries: Candidate[], remaining?: bigint) => {
   const undated: Candidate[] = []
   for (const entry of entries) {
    if (entry.date) lines.push(impactLine(entry.line, entry.date, remaining ?? decimal(prebookBaseQuantity(entry.line))))
    else undated.push(entry)
   }
   unknown('No ship date is recorded, so the line cannot be placed in this window.', undated)
  }
  if (order.status === 'submitted' && !order.pierOrderId) {
   include(selected)
   add(demand, lines)
   continue
  }
  const live = order.pierOrderId ? await readSource() : null
  const upstream = live && order.pierOrigin === live.origin ? live.orders.get(order.pierOrderId!) : undefined
  if (!upstream) {
   unknown('Current Pier fulfillment could not be confirmed.')
   continue
  }
  let stock: ReturnType<typeof fulfillmentQuantities>
  try { stock = fulfillmentQuantities(order, upstream) }
  catch {
   unknown('Pier quantities do not reconcile with the order.')
   continue
  }
  for (const item of stock) {
   const matching = selected.filter(({ line }) => line.itemId === item.itemId)
   if (!matching.length || item.outstanding === 0n) continue
   if (item.originals.length > 1 && item.outstanding < item.ordered) {
    unknown('Pier combines the selling units for this SKU. The remaining quantity cannot be assigned to the individual lines.', matching)
    continue
   }
   include(matching, item.originals.length === 1 ? item.outstanding : undefined)
  }
  add(demand, lines)
 }
 for (const row of intake.results) {
  const book = JSON.parse(row.value_json) as IntakePrebook
  add({ id: book.id, accountId: book.accountId, account: row.account, reference: book.season.name, currency: book.currency, kind: 'prebook' },
   book.lines.flatMap(line => inWindow(line.requestedDate) && matches(line)
    ? [impactLine(line, line.requestedDate, decimal(prebookBaseQuantity(line)))] : []))
 }

 const accounts = new Map<string, { accountId: string; account: string; currency: Currency; lines: ImpactLine[] }>()
 const currencies = new Map<Currency, ImpactLine[]>()
 for (const order of affected) {
  const key = JSON.stringify([order.accountId, order.currency])
  const account = accounts.get(key) ?? { accountId: order.accountId, account: order.account, currency: order.currency, lines: [] }
  for (const line of order.lines) account.lines.push(line)
  accounts.set(key, account)
  const currencyLines = currencies.get(order.currency) ?? []
  for (const line of order.lines) currencyLines.push(line)
  currencies.set(order.currency, currencyLines)
 }
 return { orders: affected, issues,
  accounts: [...accounts.values()].map(({ lines, ...account }) => ({ ...account, ...totals(lines) }))
   .sort((a, b) => a.account.localeCompare(b.account) || a.currency.localeCompare(b.currency)),
  currencies: [...currencies].map(([currency, lines]) => ({ currency, ...totals(lines) }))
   .sort((a, b) => a.currency.localeCompare(b.currency)) }
}
