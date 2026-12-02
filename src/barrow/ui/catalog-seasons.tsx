import { useEffect, useState } from 'react'
import type { CatalogWorkbook } from '../catalog-maintenance-model'
import type { previewSeasonalCatalog, readSeasonalCatalog, reviewSeasonalRetirements } from '../catalog-maintenance'
import type { CatalogSeason } from '../catalog-seasons'
import { errorMessage, request } from './api'
import { AccountPicker, Notice } from './primitives'
import { money, type Account } from './types'

const path = '/api/barrow/catalog-maintenance/seasons'
type Workspace = Awaited<ReturnType<typeof readSeasonalCatalog>>
type Preview = Awaited<ReturnType<typeof previewSeasonalCatalog>>
type RetirementReview = Awaited<ReturnType<typeof reviewSeasonalRetirements>>
const companyQuery = (accountId: string) => new URLSearchParams({ accountId })
const utc = (iso: string) => iso.replace('T', ' ').replace(/:00\.000Z$/, ' UTC').replace(/\.000Z$/, ' UTC')

function RetirementList({ retirements }: { retirements: RetirementReview['retirements'] }) {
 return <div className="br-stack">
  <h4>Open orders and prebooks to review</h4>
  {retirements.length === 0 ? <p>No affected open orders or prebooks.</p> : <ul className="br-stack">{retirements.map(record =>
   <li key={record.id}>
    <strong>{record.id}</strong>
    {record.reference && <> · {record.reference}</>}{record.kind === 'prebook' && <> · Prebook</>}
    <ul>{record.lines.map(line => <li key={line.sku}>{line.sku} · {line.description}{line.style && <> · {line.style}</>} · {line.remaining === null ? 'Confirm remaining quantity in Pier' : `${line.remaining} ${line.unit} open`}</li>)}</ul>
   </li>)}</ul>}
 </div>
}

function useSeasonWorkspace(accountId: string) {
 const [result, setResult] = useState<{ accountId: string; value: Workspace } | null>(null)
 const [error, setError] = useState('')
 useEffect(() => {
  if (!accountId) return
  let current = true
  setError('')
  void request<Workspace>(`${path}?${companyQuery(accountId)}`)
   .then(value => { if (current) setResult({ accountId, value }) })
   .catch(cause => { if (current) setError(errorMessage(cause)) })
  return () => { current = false }
 }, [accountId])
 const refresh = async () => { setResult({ accountId, value: await request<Workspace>(`${path}?${companyQuery(accountId)}`) }) }
 return { workspace: result?.accountId === accountId ? result?.value : undefined, refresh, error }
}

export function SeasonalCatalog({ accounts, workbook, disabled }: { accounts: Account[]; workbook: CatalogWorkbook | null; disabled: boolean }) {
 const [accountId, setAccountId] = useState(''), [name, setName] = useState(''), [date, setDate] = useState('')
 const [buyerId, setBuyerId] = useState(''), [preview, setPreview] = useState<Preview | null>(null)
 const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('')
 const { workspace, refresh, error: loadError } = useSeasonWorkspace(accountId)
 const draft = workspace?.draft
 async function run(action: () => Promise<void>) {
  setBusy(true); setError(''); setNotice('')
  try { await action() } catch (cause) { setError(errorMessage(cause)) } finally { setBusy(false) }
 }
 async function stage() {
  setPreview(null)
  const staged = await request<CatalogSeason>(path + '/stage', { accountId, name, effectiveAt: date + 'Z', workbook, revision: draft?.revision ?? null })
  await refresh()
  setNotice(`Staged ${staged.name}. Choose a buyer to review the assortment.`)
 }
 async function compare() {
  setPreview(null)
  setPreview(await request<Preview>(path + '/preview', { accountId, revision: draft?.revision, buyerId }))
 }
 async function schedule() {
  if (!preview) return
  const season = await request<CatalogSeason>(path + '/schedule', { accountId, revision: draft?.revision, buyerId, fingerprint: preview.fingerprint })
  setPreview(null)
  await refresh()
  setNotice(`${season.name} is scheduled for ${utc(season.effectiveAt)}.`)
 }
 return <section className="br-card br-stack" aria-labelledby="seasonal-catalog-title">
  <h3 id="seasonal-catalog-title">Scheduled seasonal assortments</h3>
  <p>Choose a company and upload its complete seasonal assortment in the catalog workbook above. When the season starts, its listed rows are available to buyers whose price books include them. Other SKUs leave this company’s catalog.</p>
  <fieldset className="br-stack" disabled={busy || disabled}>
   <legend>Stage and preview</legend>
   <AccountPicker accounts={accounts} value={accountId} onChange={id => { setAccountId(id); setBuyerId(''); setPreview(null); setError(''); setNotice('') }} />
   {workspace?.active && <p>Live: {workspace.active.name} · {utc(workspace.active.effectiveAt)}</p>}
   {workspace?.pending && <p>Upcoming: {workspace.pending.name} · {utc(workspace.pending.effectiveAt)}</p>}
   <div className="br-form-grid">
    <label>Season name<input value={name} maxLength={80} onChange={event => setName(event.target.value)} /></label>
    <label>Effective date and time (UTC)<input type="datetime-local" value={date} onChange={event => setDate(event.target.value)} /></label>
   </div>
   <div className="br-actions"><button disabled={!workspace || !workbook || !name.trim() || !date} onClick={() => void run(stage)}>{draft ? 'Replace staged assortment' : 'Stage seasonal assortment'}</button></div>
   {draft && <>
    <p>Staged: {draft.name} · {utc(draft.effectiveAt)}</p>
    <label>Preview as buyer<select value={buyerId} onChange={event => { setBuyerId(event.target.value); setPreview(null) }}>
     <option value="">Choose a named buyer</option>
     {workspace.buyers.map(buyer => <option key={buyer.id} value={buyer.id}>{buyer.name} · {buyer.email}</option>)}
    </select></label>
    {!workspace.buyers.length && <p>This company needs an active buyer with purchasing rights.</p>}
    <div className="br-actions"><button disabled={!buyerId} onClick={() => void run(compare)}>Preview buyer assortment</button></div>
   </>}
   {preview && <>
    <h4>{preview.season.name} for {preview.buyer.name}</h4>
    <p>Standard price book at {utc(preview.season.effectiveAt)}</p>
    {preview.items.length === 0 ? <p>This buyer has no priced products in the staged assortment.</p> :
     <div className="br-table-wrap"><table>
      <caption>Buyer assortment</caption>
      <thead><tr><th scope="col">SKU</th><th scope="col">Product</th><th scope="col">Variant</th><th scope="col">Wholesale</th></tr></thead>
      <tbody>{preview.items.map(item => <tr key={item.sku}><th scope="row">{item.sku}</th><td>{item.name}</td><td>{[item.style, item.color, item.size].filter(Boolean).join(' · ')}</td><td>{money(item.unitCents, preview.currency)} / {item.unit}</td></tr>)}</tbody>
     </table></div>}
    <RetirementList retirements={preview.retirements} />
    <div className="br-actions"><button disabled={Boolean(workspace?.pending)} onClick={() => void run(schedule)}>Schedule reviewed assortment</button></div>
   </>}
  </fieldset>
  {(error || loadError) && <Notice error>{error || loadError}</Notice>}
  {notice && <Notice>{notice}</Notice>}
 </section>
}

export function SeasonalRetirementReview({ accounts }: { accounts: Account[] }) {
 const [accountId, setAccountId] = useState('')
 const [review, setReview] = useState<RetirementReview | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('')
 const { workspace, error: loadError } = useSeasonWorkspace(accountId)
 async function inspect(season: CatalogSeason) {
  setBusy(true); setError(''); setReview(null)
  try { setReview(await request<RetirementReview>(`${path}/retirements?${new URLSearchParams({ accountId, revision: season.revision })}`)) }
  catch (cause) { setError(errorMessage(cause)) } finally { setBusy(false) }
 }
 return <details className="br-details">
  <summary>Review seasonal retirements</summary>
  <div className="br-stack">
   <fieldset className="br-stack" disabled={busy}>
    <legend>Seasonal retirement review</legend>
    <AccountPicker accounts={accounts} value={accountId} onChange={id => { setAccountId(id); setReview(null); setError('') }} />
    {workspace && !workspace.active && !workspace.pending && <p>This company has no active or upcoming assortment.</p>}
    <div className="br-actions">{[workspace?.active, workspace?.pending].map(season => season && <button key={season.revision} className="br-secondary" onClick={() => void inspect(season)}>Review {season.name} · {utc(season.effectiveAt)}</button>)}</div>
   </fieldset>
   {(error || loadError) && <Notice error>{error || loadError}</Notice>}
   {review && <RetirementList retirements={review.retirements} />}
  </div>
 </details>
}
