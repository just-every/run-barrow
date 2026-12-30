import { Flat } from './flat'
import type { StyleRow } from './styles'
import { when } from './types'
import { priceLabels, type PriceDisplay } from '../price-display'
import { StorefrontPrice } from './storefront-price'

// Group adjacent sizes only when the entire customer-facing price is identical.
export function StylePrices({ row, display }: { row: StyleRow; display: PriceDisplay }) {
  const currency = row.currency ?? 'USD'
  const groups: { label: string; sizes: string[] }[] = []
  for (const size of row.sizes) {
    const label = priceLabels(row.cells[size], currency, display)
    const last = groups.at(-1)
    if (last?.label === label) last.sizes.push(size)
    else groups.push({ label, sizes: [size] })
  }
  return <div className="br-style-prices">{groups.map(({ sizes }) => (
    <div key={sizes[0]}>
      {groups.length > 1 && <strong>{sizes.join(', ')}</strong>}
      <StorefrontPrice item={row.cells[sizes[0]]} currency={currency} display={display} />
    </div>
  ))}</div>
}

// The large card beside the matrix: the style the rep last touched, its prices and what Pier can promise per size.
export function StyleCard({ row, observedAt, priceDisplay, offline = false }: { row?: StyleRow; observedAt: string; priceDisplay: PriceDisplay; offline?: boolean }) {
  if (!row) return <aside className="br-style-card br-card" aria-label="Selected style"><p className="br-quiet-text">Choose a style to see its sizes and stock.</p></aside>
  const first = row.cells[row.sizes[0]], cells = row.sizes.map(size => row.cells[size])
  const seasonal = cells.filter(item => item.catalogRevision)
  // The style's stock summed over its sizes, per Pier warehouse. Expected receipts stay with their size.
  const sum = (entries: [string, number][]) => [...entries.reduce((map, [key, value]) => map.set(key, (map.get(key) ?? 0) + value), new Map<string, number>())]
  const promised = new Set(cells.flatMap(cell => (cell.warehouses ?? []).filter(value => value.promised).map(value => value.warehouse)))
  const warehouses = sum(cells.flatMap(cell => (cell.warehouses ?? []).map(value => [value.warehouse, Number(value.available)] as [string, number]))).map(([name, quantity]) => [name, quantity, promised.has(name)] as const)
  const expected = row.sizes.filter(size => row.cells[size].incoming?.length)
  return <aside className="br-style-card br-card" aria-label={`Selected style: ${row.name}`}>
    <figure className="br-style-figure"><Flat name={row.name} code={row.key} large /></figure>
    <div className="br-style-head">
      <Flat name={row.name} code={row.key} />
      <div>
        <h2>{row.name}</h2>
        <StylePrices row={row} display={priceDisplay} />
        <p className="br-style-sku">{row.key} · {first.unit}</p>
      </div>
    </div>
    {seasonal.length > 0 && <dl aria-label="Seasonal variants">
      {seasonal.map(item => <div key={item.sku}><dt>{item.sku}</dt><dd>{[item.style, item.color, item.size].filter(Boolean).join(' · ')}</dd></div>)}
    </dl>}
    <div className="br-style-stock">
      <p className="br-label">{offline ? 'Recorded availability' : 'Available to promise'}</p>
      <dl className="br-size-stock">{row.sizes.map(size => <div key={size}><dt>{size}</dt><dd>{row.cells[size].available}</dd></div>)}</dl>
      {warehouses.length > 0 && <p className="br-quiet-text">By warehouse: {warehouses.map(([name, quantity, promised]) => `${name} ${quantity}${promised ? '' : ' (not promised to this account)'}`).join(' · ')}</p>}
      {expected.length > 0 && <>
        <p className="br-label">Incoming, not yet received</p>
        <dl className="br-size-incoming">{expected.map(size => <div key={size}><dt>{size}</dt>
          {row.cells[size].incoming!.map(({ date, quantity }) => <dd key={date ?? ''}>{quantity} {date ? <>by <time dateTime={date}>{date}</time></> : '(date unknown)'}</dd>)}
        </div>)}</dl>
        <p className="br-quiet-text">Dates are Pier PO promise dates. Incoming stock is not promised until Pier receives it.</p>
      </>}
      <p className="br-quiet-text">Pier stock observed {when(observedAt)}. Stock is reserved only after supplier approval.</p>
    </div>
  </aside>
}
