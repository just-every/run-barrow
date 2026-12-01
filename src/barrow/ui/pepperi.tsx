import { useRef, useState, type ReactNode } from 'react'
import type { PepperiInput, PepperiSource } from '../imports/pepperi'
import { errorMessage, request } from './api'
import { JsonDetail, Notice } from './primitives'
import type { Preview } from './wizcommerce'

export type PepperiPreview = Omit<PepperiSource, 'errors'> & {
  accounts: Array<{ id: string; name: string }>
  skus: string[]
}

const optionalColumns = [
  ['id', 'Item key column', 'Item Code'],
  ['itemCode', 'External item code column', 'Item Code'],
  ['internalId', 'Internal item ID column', 'Pepperi ID'],
  ['parentCode', 'Parent style column', 'Parent Code'],
  ['casePack', 'Case-pack column', 'Case Quantity'],
  ['increment', 'Increment column', 'Increment'],
] as const
const base = '/api/barrow/imports/pepperi'

async function workbook(file: File) {
  if (file.size > 512 * 1024) throw new Error('Choose an item workbook of at most 512 KiB.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 8192)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  return { name: file.name, base64: btoa(binary) }
}

export function PepperiMoveIn({ selector, renderReview, reload }: {
  selector: (busy: boolean) => ReactNode
  renderReview: (report: Preview) => ReactNode
  reload: () => Promise<void>
}) {
  const [tenant, setTenant] = useState('')
  const [items, setItems] = useState<Pick<PepperiInput['items'], 'name' | 'base64'>>()
  const [orders, setOrders] = useState<PepperiInput['orders']>([])
  const [currency, setCurrency] = useState('')
  const [sheet, setSheet] = useState('')
  const [columns, setColumns] = useState<NonNullable<PepperiInput['items']['columns']>>({})
  const [mappings, setMappings] = useState({ customers: {} as Record<string, string>, variants: {} as Record<string, string> })
  const [shape, setShape] = useState<PepperiPreview>()
  const [review, setReview] = useState<{ input: PepperiInput; report: Preview }>()
  const [reason, setReason] = useState('')
  const [approved, setApproved] = useState(false)
  const [applied, setApplied] = useState<{ fingerprint: string; id?: string; replayed?: boolean }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)

  function changed() {
    setReview(undefined)
    setReason('')
    setApproved(false)
    setApplied(undefined)
    setError('')
  }
  function changeMapping(kind: keyof typeof mappings, id: string, target: string) {
    changed()
    setMappings(current => ({ ...current, [kind]: { ...current[kind], [id]: target } }))
  }
  async function act(work: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    try { await work() } catch (cause) { setError(errorMessage(cause)) }
    finally { lock.current = false; setBusy(false) }
  }
  async function preview() {
    if (!items) return
    changed()
    const input: PepperiInput = {
      tenant: tenant.trim(), orders, ...(currency.trim() ? { currencyForSymbol: currency.trim().toUpperCase() } : {}),
      items: { ...items, ...(sheet.trim() ? { sheet: sheet.trim() } : {}),
        columns: Object.fromEntries(Object.entries(columns).filter(([, value]) => value.trim()).map(([key, value]) => [key, value.trim()])) },
      customers: Object.fromEntries(Object.entries(mappings.customers).filter(([, value]) => value.trim())),
      variants: Object.fromEntries(Object.entries(mappings.variants).filter(([, value]) => value.trim())),
    }
    const report = await request<Preview>(base + '/preview', input)
    setShape(report.pepperi)
    setReview({ input, report })
  }
  const canApply = review && review.report.matches && approved && reason.trim()
  async function apply() {
    if (!review || !canApply) return
    setApplied(await request<NonNullable<typeof applied>>(base + '/apply', {
      ...review.input, fingerprint: review.report.fingerprint, reason: reason.trim(),
    }))
    await reload()
  }

  return <section className="br-card br-stack" aria-label="Pepperi move-in" aria-busy={busy}>
    <h2>Pepperi move-in</h2>
    {selector(busy)}
    <p>Upload a Pepperi item export and outbound sales order files. Preview to find the customer and variant keys, map them to Barrow and preview again before applying. Set up the trade accounts and price books you want to map in Accounts first.</p>
    <label>Pepperi source tenant<input value={tenant} maxLength={100} disabled={busy} onChange={event => { changed(); setTenant(event.target.value) }} /><small>Use the same identifier for this Pepperi installation on each import.</small></label>
    <label>Pepperi item workbook<input type="file" accept=".xlsx,.xls" disabled={busy} onChange={event => {
      const file = event.target.files?.[0]
      changed(); setItems(undefined); setShape(undefined); setMappings(current => ({ ...current, variants: {} }))
      if (file) void act(async () => setItems(await workbook(file)))
    }} /></label>
    <label>Pepperi outbound order files<input type="file" accept=".xml,.txt" multiple disabled={busy} onChange={event => {
      const files = Array.from(event.target.files ?? [])
      changed(); setOrders([]); setShape(undefined); setMappings(current => ({ ...current, customers: {} }))
      if (files.length) void act(async () => {
        if (files.length > 30 || files.reduce((sum, file) => sum + file.size, 0) > 256 * 1024)
          throw new Error('Choose at most 30 outbound order files totalling up to 256 KiB.')
        const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
        setOrders(await Promise.all(files.map(async file => ({ name: file.name, xml: decoder.decode(await file.arrayBuffer()) }))))
      })
    }} /><small>XML can have a .txt extension. Each file contains one order.</small></label>
    <label>Currency for symbols<input value={currency} maxLength={3} placeholder="USD" disabled={busy} onChange={event => { changed(); setCurrency(event.target.value) }} /><small>Enter the ISO code when XML uses a symbol like $ or leaves the currency blank.</small></label>
    <details>
      <summary>Workbook sheet and columns</summary>
      <div className="br-stack">
        <label>Worksheet name<input value={sheet} maxLength={100} disabled={busy} onChange={event => { changed(); setSheet(event.target.value); setShape(undefined); setMappings(current => ({ ...current, variants: {} })) }} /><small>Leave blank for a workbook with one sheet.</small></label>
        {optionalColumns.map(([key, label, fallback]) => <label key={key}>{label}<input value={columns[key] ?? ''} placeholder={fallback} maxLength={100} disabled={busy} onChange={event => {
          changed(); setColumns(current => ({ ...current, [key]: event.target.value })); setShape(undefined)
          if (key === 'id' || key === 'parentCode' || key === 'itemCode') setMappings(current => ({ ...current, variants: {} }))
        }} /></label>)}
      </div>
    </details>
    {shape && <>
      <h3>Map Pepperi customers</h3>
      {shape.customers.map(customer => <label key={customer.id}>Barrow account for {customer.id}<select value={Object.hasOwn(mappings.customers, customer.id) ? mappings.customers[customer.id] : ''} disabled={busy} onChange={event => changeMapping('customers', customer.id, event.target.value)}>
        <option value="">Select a trade account</option>
        {shape.accounts.map(account => <option key={account.id} value={account.id}>{account.name} ({account.id})</option>)}
      </select></label>)}
      <h3>Map Pepperi variants</h3>
      <datalist id="br-pepperi-skus">{shape.skus.map(sku => <option key={sku} value={sku} />)}</datalist>
      <div className="br-table-wrap"><table>
        <caption className="br-sr-only">{shape.sheet} item rows</caption>
        <thead><tr><th scope="col">Pepperi item</th><th scope="col">Barrow SKU</th><th scope="col">Case pack</th><th scope="col">Increment</th><th scope="col">Parent style</th></tr></thead>
        <tbody>{shape.items.map(item => <tr key={item.id}>
          <th scope="row">{item.id}{item.itemCode && item.itemCode !== item.id && <><br /><small>{item.itemCode}</small></>}</th>
          <td>{item.parent ? 'Style row' : <input aria-label={`Barrow SKU for ${item.id}`} value={Object.hasOwn(mappings.variants, item.id) ? mappings.variants[item.id] : ''} list="br-pepperi-skus" size={12} maxLength={100} disabled={busy} onChange={event => changeMapping('variants', item.id, event.target.value)} />}</td>
          <td>{item.casePack ?? '—'}</td><td>{item.increment ?? '—'}</td><td>{item.parentCode}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
    <div className="br-actions"><button type="button" disabled={busy || !tenant.trim() || !items || !orders.length} onClick={() => void act(preview)}>Preview Pepperi import</button></div>
    {error && <Notice error>{error}</Notice>}
    {applied && <Notice>Pepperi import completed. {applied.replayed ? 'Replay confirmed. This approval was already applied.' : `Import reference: ${applied.id}.`}</Notice>}
    {review && <div className="br-stack" role="region" aria-label="Pepperi preview">
      <h3>Review Pepperi import</h3>
      <p>{review.report.label}</p>
      {renderReview(review.report)}
      <JsonDetail value={review.report.quantityRules} label="Review changes to account case packs and increments" />
      <label>Pepperi reviewed fingerprint<input value={review.report.fingerprint} readOnly className="br-mono" /></label>
      <label>Pepperi approval reason<textarea value={reason} rows={3} maxLength={1000} disabled={busy || !!applied} onChange={event => { setReason(event.target.value); setApproved(false) }} /></label>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}><input type="checkbox" style={{ width: 20, minHeight: 20, flex: '0 0 20px' }} checked={approved} disabled={busy || !review.report.matches} onChange={event => setApproved(event.target.checked)} />I reviewed the Pepperi mappings, totals, quantity rules and fingerprint.</label>
      <div className="br-actions"><button type="button" disabled={busy || !canApply} onClick={() => void act(apply)}>{applied ? 'Replay reviewed Pepperi import' : 'Apply reviewed Pepperi import'}</button></div>
    </div>}
  </section>
}
