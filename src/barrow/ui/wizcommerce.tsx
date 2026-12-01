import { useRef, useState } from 'react'
import { errorMessage, request } from './api'
import { JsonDetail, Notice } from './primitives'
import type { PepperiReport } from '../imports/pepperi-account-import'
import { brandboomFile, BrandboomFileFields, BrandboomJournal, BrandboomReviewDetails, type BrandboomFiles, type BrandboomReport } from './brandboom'
import { PepperiMoveIn, type PepperiPreview } from './pepperi'

type Counts = { documents: number; lines: number; lists: number; listLines: number }
type Entities = { customers: number; contacts: number; addresses: number }
type CurrencyTotal = { currency: string; orders: number; quotes: number; totalCents: number; shippingCents: number; quantity: number; openQuantity?:number }
export type Preview = {
  pepperi?: PepperiPreview
  quantityRules?: unknown
  fingerprint: string
  brandboom?: BrandboomReport
  buyers?: Array<{name:string;email:string;accountId:string;status:string}>
  companies?: unknown[]
  locations?: unknown[]
  source: Counts & Record<string,number>
  planned: Counts & Record<string,number> & { newDocuments: number; newLists: number }
  receivables?: {hasDifferences:boolean}
  catalog?: unknown
  priceBooks?: Array<{accountId:string;currency:string;sourceRows:number;plannedRows:number;sourceUnitCents:number;plannedUnitCents:number}>
  nativeEntities?: { source: Entities; planned: Entities & { newCustomers: number; newContacts: number; newAddresses: number } }
  totals: CurrencyTotal[]
  plannedTotals: CurrencyTotal[]
  rejectedFields: string[]
  missing: string[]
  errors: string[]
  matches: boolean
  incomplete: boolean
  label: string
  invitationCandidates: Array<{ accountId: string; email: string; name: string }>
}
type Review = { input: Record<string, unknown>; report: Preview | PepperiReport }
type Applied = { invitations?: Array<{id:string;accountId:string;name:string;status:string}>; id?: string; fingerprint: string; replayed?: boolean }

function SourceReview({ report, name }: { report: Preview; name:string }) {
  const native = report.nativeEntities
  if(report.buyers)return <div className="br-stack">
    <p>{report.matches?'Source and planned totals match.':'Resolve the source differences before applying.'}</p>
    <div className="br-table-wrap"><table><caption>Company and buyer reconciliation</caption><thead><tr><th scope="col">Entity</th><th scope="col">Source</th><th scope="col">Planned</th></tr></thead><tbody>{Object.entries(report.source).map(([kind,count])=><tr key={kind}><th scope="row">{kind}</th><td>{count}</td><td>{report.planned[kind]}</td></tr>)}</tbody></table></div>
    <JsonDetail value={{source:report.totals,planned:report.plannedTotals}} label="Review referenced book currency totals" />
    <JsonDetail value={report.companies} label="Review company mappings and terms" />
    <JsonDetail value={report.locations} label="Review billing and delivery locations" />
    <h4>Reviewed pending invitations</h4><p>Each listed buyer receives one ACC-002 invitation with purchaser rights, all company locations and a zero per-order limit. Sign-in and explicit invitation acceptance are still required; no active membership migrates.</p>
    <ul>{report.buyers.map(buyer=><li key={buyer.email}>{buyer.name} · {buyer.email} · {buyer.accountId} · {buyer.status}</li>)}</ul>
    {report.errors.length>0&&<Notice error><ul>{report.errors.map((message,index)=><li key={index}>{message}</li>)}</ul></Notice>}
    <h4>Retained fields and missing entities</h4><ul>{[...report.rejectedFields,...report.missing].map((message,index)=><li key={index}>{message}</li>)}</ul>
  </div>
  return <div className="br-stack">
    <div className="br-table-wrap"><table>
      <caption>{name} source and planned records</caption>
      <thead><tr><th scope="col">Records</th><th scope="col">Source</th><th scope="col">Planned</th></tr></thead>
      <tbody>{[['documents', 'Documents'], ['lines', 'Document lines'], ['lists', 'Lists'], ['listLines', 'List lines'], ...(report.pepperi ? [['variants', 'Item variants'], ['parentStyles', 'Parent styles']] : [])].map(([key, label]) => <tr key={key}><th scope="row">{label}</th><td>{report.source[key]}</td><td>{report.planned[key]}</td></tr>)}</tbody>
    </table></div>
    {Boolean(report.priceBooks?.length) && <div className="br-table-wrap"><table><caption>Supplied current price books, in exact currency cents</caption><thead><tr><th scope="col">Account</th><th scope="col">Currency</th><th scope="col">Source rows</th><th scope="col">Planned rows</th><th scope="col">Source unit cents</th><th scope="col">Planned unit cents</th></tr></thead><tbody>{report.priceBooks!.map(book=><tr key={book.accountId}><th scope="row">{book.accountId}</th><td>{book.currency}</td><td>{book.sourceRows}</td><td>{book.plannedRows}</td><td>{book.sourceUnitCents}</td><td>{book.plannedUnitCents}</td></tr>)}</tbody></table></div>}
    {report.pepperi && <div className="br-table-wrap"><table>
      <caption>Outbound order files</caption>
      <thead><tr><th scope="col">File</th><th scope="col">Order</th><th scope="col">Pepperi customer</th><th scope="col">Barrow account</th><th scope="col">Status</th><th scope="col">Currency</th><th scope="col">Quantity</th><th scope="col">Source total cents</th><th scope="col">Reconciled total cents</th></tr></thead>
      <tbody>{report.pepperi.orders.map(order => <tr key={order.id}><th scope="row">{order.name}</th><td>{order.id}</td><td>{order.customerId}</td><td>{order.accountId || 'Unmapped'}</td><td>{order.status || 'Missing'}</td><td>{order.currency}</td><td>{order.quantity}</td><td>{order.totalCents}</td><td>{order.plannedTotalCents}</td></tr>)}</tbody>
    </table></div>}
    <p>New retained documents: {report.planned.newDocuments}. New lists: {report.planned.newLists}.</p>
    {native && <div className="br-table-wrap"><table>
      <caption>Native customer, contact and address reconciliation</caption>
      <thead><tr><th scope="col">Records</th><th scope="col">Source</th><th scope="col">Planned</th><th scope="col">New native records</th></tr></thead>
      <tbody>{([['customers', 'newCustomers', 'Customers'], ['contacts', 'newContacts', 'Contacts'], ['addresses', 'newAddresses', 'Addresses']] as const).map(([key, newKey, label]) => <tr key={key}><th scope="row">{label}</th><td>{native.source[key]}</td><td>{native.planned[key]}</td><td>{native.planned[newKey]}</td></tr>)}</tbody>
    </table></div>}
    <div className="br-table-wrap"><table>
      <caption>Currency totals and quantities, in exact currency cents</caption>
      <thead><tr><th scope="col">Currency</th><th scope="col">Stage</th><th scope="col">Orders</th><th scope="col">Quotes</th><th scope="col">Quantity</th>{report.catalog ? <th scope="col">Open quantity</th> : null}<th scope="col">Total cents</th><th scope="col">Shipping cents</th></tr></thead>
      <tbody>{([['Source', report.totals], ['Planned', report.plannedTotals]] as const).flatMap(([stage, totals]) => totals.map(total => <tr key={`${stage}:${total.currency}`}><th scope="row">{total.currency}</th><td>{stage}</td><td>{total.orders}</td><td>{total.quotes}</td><td>{total.quantity}</td>{report.catalog ? <td>{total.openQuantity}</td> : null}<td>{total.totalCents}</td><td>{total.shippingCents}</td></tr>))}</tbody>
    </table></div>
    <p>{report.matches ? report.receivables?.hasDifferences?'Source differences have explicit owner dispositions; native balances are unchanged.':'Source and planned totals match.' : 'Source and planned totals do not match. Resolve the differences before applying.'} {report.incomplete ? 'This export is incomplete; review the missing source scope.' : 'The declared source scope is complete.'}</p>
    {report.brandboom && <BrandboomReviewDetails data={report.brandboom} />}
    {!report.brandboom && <div><h4>Rejected fields</h4>{report.rejectedFields.length ? <ul style={{ overflowWrap: 'anywhere' }}>{report.rejectedFields.map((field, index) => <li key={index}>{field}</li>)}</ul> : <p>No rejected fields reported.</p>}</div>}
    <div><h4>Missing source entities and limitations</h4>{report.missing.length ? <ul>{report.missing.map((message, index) => <li key={index}>{message}</li>)}</ul> : <p>No missing source entities reported.</p>}</div>
    <div><h4>Errors to resolve</h4>{report.errors.length ? <Notice error><ul>{report.errors.map((message, index) => <li key={index}>{message}</li>)}</ul></Notice> : <p>No unresolved errors reported.</p>}</div>
    {!report.brandboom && !report.pepperi && <div><h4>Invitation candidates</h4><p>Website users require a separate explicit native invitation review. Applying this import does not send invitations.</p>
      {(report.invitationCandidates??[]).length ? <div className="br-table-wrap"><table><caption>Website users retained for invitation review</caption><thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Account</th></tr></thead><tbody>{report.invitationCandidates.map(candidate => <tr key={candidate.email}><th scope="row">{candidate.name}</th><td>{candidate.email}</td><td>{candidate.accountId}</td></tr>)}</tbody></table></div> : <p>No invitation candidates supplied.</p>}
    </div>}
    <JsonDetail value={report.receivables} label="Review source and native receivable comparison" />
    {Boolean(report.catalog) && <JsonDetail value={report.catalog} label="Review product coverage and image slots" />}
    <JsonDetail value={report} label={`Review complete ${name} preview`} />
  </div>
}

export function WizCommerceMoveIn({ reload }: { reload: () => Promise<void> }) {
  const [system,setSystem] = useState('wizcommerce')
  const companySource=system==='nuorder-companies'
  const pepperi=system==='pepperi-accounts'
  const brandboom=system==='brandboom'
  const [files,setFiles]=useState<BrandboomFiles>({})
  const [showroom,setShowroom]=useState('')
  const name=pepperi?'Pepperi':brandboom?'Brandboom':companySource?'NuORDER companies':system==='nuorder'?'NuORDER':'WizCommerce'
  const sourceLabel = brandboom?'Brandboom ID and template mappings (JSON)':pepperi ? 'Pepperi account mapping (JSON)' : `${name} source`
  const [source, setSource] = useState('')
  const [workbook, setWorkbook] = useState<{ name: string; base64: string } | null>(null)
  const [review, setReview] = useState<Review | null>(null)
  const [reviewed, setReviewed] = useState(false)
  const [reason, setReason] = useState('')
  const [applied, setApplied] = useState<Applied | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)

  function invalidateReview() {
    setReview(null); setReviewed(false); setReason(''); setApplied(null); setError('')
  }
  function changeSource(value: string) {
    setSource(value); invalidateReview()
  }
  async function uploadPepperi(file: File) {
    setWorkbook(null); invalidateReview()
    if (!/\.xlsx?$/i.test(file.name) || !file.size || file.size > 1024 * 1024)
      throw new Error('Choose a nonempty Pepperi XLS or XLSX workbook of at most 1 MiB.')
    const bytes = new Uint8Array(await file.arrayBuffer())
    let binary = ''
    for (let offset = 0; offset < bytes.length; offset += 0x8000)
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
    setWorkbook({ name: file.name, base64: btoa(binary) })
  }
  async function act(action: () => Promise<void>) {
    if (lock.current) return
    lock.current = true; setBusy(true); setError('')
    try { await action() } catch (cause) { setError(errorMessage(cause)) }
    finally { lock.current = false; setBusy(false) }
  }
  async function preview() {
    setReview(null); setReviewed(false); setApplied(null)
    let input: unknown
    try { input = JSON.parse(brandboom?(source.trim()||'{}'):source) } catch { throw new Error(`Supply valid JSON in ${name} source.`) }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error(`The ${name} source must be a JSON manifest object.`)
    const settings=input as Record<string,unknown>
    const mappedFiles=Object.fromEntries(Object.entries(files).map(([key,file])=>{
      const format=settings[key] as {sheet?:string;columns?:Record<string,string>}|undefined
      return [key,{...file,sheet:format?.sheet,columns:format?.columns}]
    }))
    const manifest=brandboom?{...settings,...mappedFiles,tenant:showroom.trim()}:pepperi?{...settings,workbook}:settings
    const report = await request<Preview | PepperiReport>(`/api/barrow/imports/${system}/preview`, manifest)
    setReview({ input: manifest, report })
  }
  const ready = review && review.report.errors.length === 0 && ('sourceRows' in review.report || review.report.matches)
  const canApply = ready && reviewed && reason.trim()
  async function apply() {
    if (!review || !canApply) return
    const result = await request<Applied>(`/api/barrow/imports/${system}/apply`, { ...review.input, fingerprint: review.report.fingerprint, reason: reason.trim(),...(companySource?{approveInvitations:true}:{}) })
    setApplied(result)
    try { await reload() } catch (cause) { throw new Error(`${name} import completed, but the latest records could not be loaded. Refresh records before continuing. ${errorMessage(cause)}`) }
  }
  const selector = (disabled: boolean) => <label>Source system<select aria-label="Source system" value={system} disabled={disabled} onChange={event=>{setSystem(event.target.value);setWorkbook(null);setFiles({});setShowroom('');changeSource('')}}><option value="wizcommerce">WizCommerce</option><option value="nuorder">NuORDER</option><option value="nuorder-companies">NuORDER companies and buyers</option><option value="pepperi">Pepperi</option><option value="pepperi-accounts">Pepperi accounts</option><option value="brandboom">Brandboom</option></select></label>
  if (system === 'pepperi') return <PepperiMoveIn selector={selector} reload={reload} renderReview={report => <SourceReview report={report} name="Pepperi" />} />
  return <section className="br-card br-stack" aria-label={`${name} move-in`} aria-busy={busy}>
    <h2>{name} move-in</h2>
    {selector(busy)}
    {brandboom ? <>
      <BrandboomFileFields busy={busy} onFile={(kind,file)=>{
        changeSource(source);setFiles(current=>({...current,[kind]:undefined}))
        void act(async()=>{const value=await brandboomFile(file);setFiles(current=>({...current,[kind]:value}))})
      }} />
      <label>Brandboom showroom ID<input value={showroom} maxLength={100} disabled={busy} onChange={event=>{setShowroom(event.target.value);changeSource(source)}} /></label>
    </> : pepperi ? <>
      <p>In Pepperi Web Admin, open Accounts, click Import, then click the export arrow to download your Accounts workbook.</p>
      <label>Pepperi Accounts workbook<input type="file" accept=".xls,.xlsx" disabled={busy} onChange={event => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file) void act(() => uploadPepperi(file))
      }} /></label>
      {workbook && <p>{workbook.name}</p>}
      <p>Enter your Pepperi organization ID and the exact Pier customer ID for every account. Add an email in the mapping for any blank workbook email.</p>
    </> : <p>Upload or paste a JSON manifest containing your real CSV exports or a workbook encoded as base64 (NuORDER also accepts binary XLS), source scope and explicit customer and product mappings. Preview and review the exact source before applying.</p>}
    <label>Choose {name} manifest<input type="file" accept=".json,application/json" disabled={busy} onChange={event => {
      const file = event.target.files?.[0]
      event.target.value = ''
      if (file) { changeSource(''); void act(async () => changeSource(await file.text())) }
    }} /></label>
    <label>{sourceLabel}<textarea aria-label={sourceLabel} value={source} rows={9} spellCheck={false} disabled={busy} placeholder={brandboom?'{"accounts":{"brandboom-customer-id":"barrow-account-id"}}':pepperi ? '{"tenant":"12345","accounts":{"ST-001":{"pierCustomerId":"pier-stockist"}}}' : undefined} onChange={event => changeSource(event.target.value)} /></label>
    <div className="br-actions"><button type="button" disabled={busy || !source.trim() || (pepperi && !workbook) || (brandboom && (!showroom.trim() || !files.products || !files.customers || !files.orders))} onClick={() => void act(preview)}>Preview {name} import</button></div>
    {error && <Notice error>{error}</Notice>}
    {applied && <Notice>{name} import completed.{applied.replayed ? ' Replay confirmed; this approval was already applied.' : ''}{applied.id ? ` Import reference: ${applied.id}.` : ''} {brandboom?'Open the Brandboom import journal to download the original exports and review diagnostics.':pepperi?'Review the imported trade accounts in Accounts.':system==='nuorder'?'Review retained history, image slots, held files and retrieval failures; rebuild recipient line sheets and presentations in Line sheets.':'Review native customers, contacts and addresses in Accounts.'} {companySource?'The listed pending invitations were requested. Interrupted applies resume with this same approval.':''} Keep this exact source and reviewed fingerprint: replaying the same approval does not create duplicate records.</Notice>}
    {applied?.invitations&&<div role="region" aria-label="Imported pending invitations"><h3>Pending buyer invitations</h3><ul>{applied.invitations.map(invitation=><li key={invitation.id}>{invitation.name} · {invitation.accountId} · {invitation.status==='requested'?'invitation requested':invitation.status}</li>)}</ul></div>}
    {review && <div className="br-stack" role="region" aria-label={`${name} preview`}>
      <h3>Review {name} import</h3>
      {'sourceRows' in review.report ? <PepperiReview report={review.report} /> : <>
        <p>{review.report.label}</p><SourceReview report={review.report} name={name} />
      </>}
      <label>{name} reviewed fingerprint<input value={review.report.fingerprint} readOnly className="br-mono" /></label>
      <label>{name} approval reason<textarea value={reason} rows={3} maxLength={1000} disabled={busy || !!applied} onChange={event => { setReason(event.target.value); setReviewed(false) }} /></label>
      <label><input type="checkbox" style={{ width: 'auto', marginRight: 8 }} checked={reviewed} disabled={busy || !ready} onChange={event => setReviewed(event.target.checked)} />{pepperi ? 'I reviewed the accounts, Pier mappings, retained fields and fingerprint.' : `I reviewed this ${name} source, native entities, mappings, totals, missing fields and exact fingerprint.`}{companySource?' I explicitly approve each listed zero-limit purchaser invitation.':''}</label>
      <p>{pepperi ? 'Applying creates the listed accounts on hold. Set prices and terms in Accounts before activating them. Send invitations separately.' : `Applying creates only the native entities named in this preview and retains source history. ${companySource?'Applying explicitly requests the listed pending invitations.':'Review invitations separately.'}`} Any source edit requires a fresh preview and approval.</p>
      <div className="br-actions"><button type="button" disabled={busy || !canApply} onClick={() => void act(apply)}>{applied ? `Replay reviewed ${name} import` : `Apply reviewed ${name} import`}</button></div>
    </div>}
    {brandboom&&<BrandboomJournal busy={busy} />}
  </section>
}

function PepperiReview({ report }: { report: PepperiReport }) {
  const { source, planned, repeatedRows } = report.reconciliation
  return <div className="br-stack">
    <p>{source.rows} source rows, {source.accounts} distinct source accounts and {planned.accounts} accounts to create. {repeatedRows} repeated rows skipped.</p>
    <p>This accounts-only import has no currency totals. Set up locations, prices and terms separately.</p>
    {report.duplicates.length > 0 && <ul>{report.duplicates.map(message => <li key={message}>{message}</li>)}</ul>}
    {report.skippedFields.length > 0 && <details>
      <summary>Workbook fields retained only in the original</summary>
      <ul>{report.skippedFields.map(({ column, heading, populatedRows }) =>
        <li key={column}>{heading || `Unnamed column ${column}`} ({populatedRows} populated rows)</li>)}</ul>
    </details>}
    <div className="br-table-wrap"><table>
      <caption>Pepperi accounts and Pier mappings</caption>
      <thead><tr><th scope="col">Row</th><th scope="col">Account ID</th><th scope="col">Name</th><th scope="col">Email</th><th scope="col">City / state</th><th scope="col">Pier customer ID</th></tr></thead>
      <tbody>{report.companies.map(({ id, code, row, value }) => <tr key={id}>
        <td>{row}</td><th scope="row">{code}</th><td>{value.name}</td><td>{value.email}</td><td>{[value.city, value.state].filter(Boolean).join(', ')}</td><td>{value.pierCustomerId}</td>
      </tr>)}</tbody>
    </table></div>
    {report.errors.length > 0 && <Notice error><ul>{report.errors.map(message => <li key={message}>{message}</li>)}</ul></Notice>}
  </div>
}
