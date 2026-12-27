import type { LineChange } from './confirmations'
import { fail, integer, type Line, type Order } from './model'
import { applyPromotions, type Promotion } from './promotion-pricing'
import { prepareLines } from './unit-lines'

export function revisionQuantities(lines: Line[], changes: unknown) {
 if (!Array.isArray(changes) || !changes.length || changes.length > lines.length) fail('INPUT', 'Choose the line quantities to change.', 400)
 const quantities = new Map<number, unknown>()
 for (const change of changes) {
  const index = integer(change?.line, 'Line', 0, lines.length - 1)
  if (quantities.has(index)) fail('INPUT', 'Change each line once.', 400)
  if (lines[index].quote) fail('QUOTED_LINE', 'A quoted line keeps its accepted quote. Ask the supplier for a revised quote.')
  if (Object.keys(change).some(field => field !== 'line' && field !== 'quantity'))
   fail('INPUT', `Only the quantity can change on line ${index + 1}. Keep its SKU, selling unit and dates.`, 400)
  quantities.set(index, change.quantity)
 }
 return quantities
}

/** The browser previews the same cart calculation the command repeats with fresh offers. */
export function revisedLines(order: Pick<Order, 'lines' | 'accountId' | 'showProspect'>, quantities: Map<number, unknown>,
 items: Parameters<typeof prepareLines>[1], today: string, promotions: Promotion[], minimumCents: number) {
 const input = order.lines.map((line, index) => ({ sku: line.sku, unit: line.unit, quantity: quantities.has(index) ? quantities.get(index) : line.quantity }))
 // Promiseable stock is checked only when a revision asks for more; a reduction never needs new stock.
 const increases = order.lines.some((line, index) => quantities.has(index) && Number(quantities.get(index)) > line.quantity)
 const raw = prepareLines(input, items, today, increases)
 const priced = order.showProspect ? raw : applyPromotions(raw.map((line, i) =>
  order.lines[i].quote ? { ...line, quote: order.lines[i].quote } : line), promotions, order.accountId, today)
 const changes: LineChange[] = []
 const lines: Line[] = order.lines.map((line, index) => {
  const next = priced[index], lineCents = line.lineCents ?? line.quantity * line.unitCents
  if (!quantities.has(index)) {
   if (next.unitCents !== line.unitCents || raw[index].lineCents !== (line.pricing?.lineCents ?? line.promotion?.basisCents ?? lineCents)) fail('PRICE_CHANGED', 'The effective pricing rule changed. Prepare a new draft for review.')
   if (next.lineCents === lineCents && JSON.stringify(next.promotion) === JSON.stringify(line.promotion)) return line
  } else if (next.quantity === line.quantity) fail('INPUT', `Line ${index + 1} already has quantity ${line.quantity}.`, 400)
  changes.push({ line: index, sku: line.sku, ...(line.unit ? { unit: line.unit } : {}), before: { quantity: line.quantity, lineCents }, after: { quantity: next.quantity, lineCents: next.lineCents! } })
  const { promotion, ...original } = line
  const revised = { ...original, lineCents: next.lineCents, ...(next.promotion ? { promotion: next.promotion } : {}) }
  // A promotion can change the amount on a line whose quantity was left alone.
  if (!quantities.has(index)) return revised
  const { pricing, ...kept } = revised
  return { ...kept, quantity: next.quantity, unitCents: next.unitCents, baseQuantity: next.baseQuantity, ...(next.pricing ? { pricing: next.pricing } : {}) }
 })
 const totalCents = lines.reduce((sum, line) => sum + (line.lineCents ?? line.quantity * line.unitCents), 0)
 if (!Number.isSafeInteger(totalCents)) fail('MONEY', 'Order total is outside the supported exact-cent range.', 400)
 if (totalCents < minimumCents) fail('MINIMUM', 'The revised order is below this customer’s minimum order value.')
 return { lines, changes, totalCents }
}
