import { useRef, useState } from 'react'
import type { ShopifyB2BInput, ShopifyB2BPreview } from '../imports/shopify-b2b'
import { errorMessage, request } from './api'
import { Notice } from './primitives'

const endpoint = '/api/barrow/imports/shopify-b2b'
const pageSize = 25
type Selection = ShopifyB2BInput['selections'][number]
type ApplyResult = { id: string; replayed: boolean }

export function ShopifyB2BMoveIn({ reload }: { reload: () => Promise<void> }) {
  const [shop, setShop] = useState('')
  const [file, setFile] = useState<ShopifyB2BInput['file'] | null>(null)
  const [rows, setRows] = useState<ShopifyB2BPreview['rows']>([])
  const [selections, setSelections] = useState<Selection[]>([])
  const [page, setPage] = useState(0)
  const [review, setReview] = useState<ShopifyB2BPreview | null>(null)
  const [reason, setReason] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [applied, setApplied] = useState<ApplyResult | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)

  function resetReview() {
    setReview(null)
    setConfirmed(false)
    setApplied(null)
    setError('')
  }

  function resetSource() {
    resetReview()
    setRows([])
    setSelections([])
    setReason('')
    setPage(0)
  }

  function select(row: number, selection?: Selection) {
    resetReview()
    setSelections(current => selection
      ? [...current.filter(item => item.row !== row), selection]
      : current.filter(item => item.row !== row))
  }

  async function run(action: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    try { await action() }
    catch (cause) { setError(errorMessage(cause)) }
    finally { lock.current = false; setBusy(false) }
  }

  async function inspect() {
    if (!file) return
    resetSource()
    const result = await request<ShopifyB2BPreview>(endpoint + '/preview', { shop, file, selections: [] })
    setRows(result.rows)
  }

  async function preview() {
    if (!file) return
    resetReview()
    setReview(await request<ShopifyB2BPreview>(endpoint + '/preview', { shop, file, selections }))
  }

  async function apply() {
    if (!file || !review?.matches || !confirmed || !reason.trim()) return
    const result = await request<ApplyResult>(endpoint + '/apply', { shop, file, selections, reason, fingerprint: review.fingerprint })
    setApplied(result)
    await reload()
  }

  return <section className="br-card br-stack" aria-label="Shopify B2B customers move-in" aria-busy={busy}>
    <h2>Shopify B2B customers move-in</h2>
    <p>In Shopify, export the Customers segment filtered to <code>companies IS NOT NULL</code>. Upload that CSV and choose one primary profile per company.</p>
    <label>Shopify store domain<input placeholder="your-store.myshopify.com" value={shop} maxLength={120} disabled={busy}
      onChange={event => { setShop(event.target.value); resetSource() }} /></label>
    <label>Shopify Customers CSV<input type="file" accept=".csv,text/csv" disabled={busy} onChange={event => {
      const chosen = event.target.files?.[0]
      event.target.value = ''
      resetSource()
      setFile(null)
      if (chosen) void run(async () => {
        if (chosen.size > 256 * 1024) throw new Error('Choose a Shopify CSV no larger than 256 KiB.')
        const bytes = await chosen.arrayBuffer()
        let csv: string
        try { csv = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
        catch { throw new Error('Download the Customers CSV from Shopify again in UTF-8.') }
        setFile({ name: chosen.name, csv })
      })
    }} /></label>
    {file && <p>{file.name}</p>}
    <div className="br-actions">
      <button type="button" disabled={busy || !shop.trim() || !file} onClick={() => void run(inspect)}>Read customer CSV</button>
    </div>
    {rows.length > 0 && <>
      <h3>Choose company profiles</h3>
      <p>Copy the company ID from Shopify and the customer ID from Pier. Choose up to 25 profiles per review.</p>
      <div className="br-table-wrap"><table>
        <caption>{selections.length} of {rows.length} rows selected</caption>
        <thead><tr><th scope="col">Row</th><th scope="col">Company and contact</th><th scope="col">Mapping</th></tr></thead>
        <tbody>{rows.slice(page * pageSize, (page + 1) * pageSize).map(row => {
          const selection = selections.find(item => item.row === row.row)
          const choose = (fields: Partial<Selection>) => {
            if (selection) select(row.row, { ...selection, ...fields })
          }
          const address = [row.address.line1, row.address.line2, row.address.city, row.address.state, row.address.zip, row.address.country].filter(Boolean).join(', ')
          return <tr key={row.row}>
            <th scope="row">{row.row}</th>
            <td><strong>{row.company || 'Company name needed'}</strong><br />{[row.contact, row.email].filter(Boolean).join(' · ')}</td>
            <td>{row.issue || <>
              <label><input type="checkbox" style={{ width: 'auto', marginRight: 8 }} checked={Boolean(selection)}
                disabled={busy || (!selection && selections.length >= 25)}
                onChange={event => select(row.row, event.target.checked
                  ? { row: row.row, companyId: '', pierCustomerId: '', companyName: row.company, shipTo: false } : undefined)} />
                Select row {row.row}</label>
              {selection && <div className="br-stack" role="group" aria-label={`Mapping for row ${row.row}`}>
                <label>Company name<input value={selection.companyName} maxLength={160} disabled={busy}
                  onChange={event => choose({ companyName: event.target.value })} /></label>
                <label>Shopify company ID<input value={selection.companyId} inputMode="numeric" maxLength={25} disabled={busy}
                  onChange={event => choose({ companyId: event.target.value })} /></label>
                <label>Pier customer ID<input value={selection.pierCustomerId} maxLength={100} disabled={busy}
                  onChange={event => choose({ pierCustomerId: event.target.value })} /></label>
                {address && <p>{address}</p>}
                {row.address.country === 'US' && <label><input type="checkbox" style={{ width: 'auto', marginRight: 8 }}
                  checked={selection.shipTo} disabled={busy} onChange={event => choose({ shipTo: event.target.checked })} />
                  Use this US default address as a ship-to</label>}
              </div>}
            </>}</td>
          </tr>
        })}</tbody>
      </table></div>
      {rows.length > pageSize && <div className="br-actions">
        <button type="button" className="br-secondary" disabled={busy || page === 0} onClick={() => setPage(page - 1)}>Previous rows</button>
        <span aria-live="polite">Page {page + 1} of {Math.ceil(rows.length / pageSize)}</span>
        <button type="button" className="br-secondary" disabled={busy || (page + 1) * pageSize >= rows.length} onClick={() => setPage(page + 1)}>Next rows</button>
      </div>}
      <div className="br-actions"><button type="button" disabled={busy || selections.length === 0}
        onClick={() => void run(preview)}>Preview Shopify B2B import</button></div>
    </>}
    {error && <Notice error>{error}</Notice>}
    {review && <div className="br-stack" role="region" aria-label="Shopify B2B preview" style={{ overflowWrap: 'anywhere' }}>
      <h3>Review Shopify B2B import</h3>
      <p>{review.source.selected} selected, {review.source.skipped} skipped. {review.planned.accounts} accounts to create on hold,
        {' '}{review.planned.preserved} to preserve, {review.planned.shipTos} ship-to locations to create.</p>
      {review.errors.length > 0 && <Notice error><ul>{review.errors.map(message => <li key={message}>{message}</li>)}</ul></Notice>}
      {review.accounts.length > 0 && <ul>{review.accounts.map(account => <li key={account.id}>
        <strong>{account.name}</strong> · {account.email} · {account.reference} · Pier {account.pierCustomerId}
        {' '}· {account.action === 'create' ? 'Create on hold' : 'Preserve existing account'}
        {account.shipTo && <> · Ship to {[account.shipTo.line1, account.shipTo.line2, account.shipTo.city, account.shipTo.state, account.shipTo.zip].filter(Boolean).join(', ')}</>}
      </li>)}</ul>}
      {review.duplicateCompanies.length > 0 && <div className="br-stack">
        <h4>Possible duplicate companies</h4>
        <p>Confirm these matches represent separate accounts.</p>
        <ul>{review.duplicateCompanies.map(({ row, native, sourceRows }) => <li key={row}>
          Row {row}{native.length > 0 && <> · Barrow accounts {native.map(account => account.id).join(', ')}</>}
          {sourceRows.length > 0 && <> · Shopify rows {sourceRows.join(', ')}</>}
        </li>)}</ul>
      </div>}
      {review.unimportedFields.length > 0 && <details className="br-details">
        <summary>Fields not imported ({review.unimportedFields.length} selected rows)</summary>
        <p>Skipped and unresolved rows are omitted entirely. Existing accounts keep their current values.</p>
        <ul>{review.unimportedFields.map(({ row, fields }) => <li key={row}>Row {row} · {fields.join(', ')}</li>)}</ul>
      </details>}
      <label>Reviewed fingerprint<input value={review.fingerprint} readOnly className="br-mono" /></label>
      <label>Shopify B2B approval reason<textarea value={reason} rows={2} maxLength={1000} disabled={busy || !review.matches || !!applied}
        onChange={event => { setReason(event.target.value); setConfirmed(false) }} /></label>
      <label><input type="checkbox" style={{ width: 'auto', marginRight: 8 }} checked={confirmed} disabled={busy || !review.matches || !!applied}
        onChange={event => setConfirmed(event.target.checked)} />I reviewed the mappings, possible duplicates, ship-to choices and omitted data.</label>
      <p>Review terms, prices and buyer invitations in Accounts after applying.</p>
      <div className="br-actions"><button type="button" disabled={busy || !review.matches || !confirmed || !reason.trim()}
        onClick={() => void run(apply)}>{applied ? 'Replay reviewed Shopify B2B import' : 'Apply reviewed Shopify B2B import'}</button></div>
    </div>}
    {applied && <Notice>{applied.replayed ? 'Existing Shopify B2B import confirmed.' : 'Shopify B2B import completed.'}
      {' '}Import reference {applied.id}.</Notice>}
  </section>
}
