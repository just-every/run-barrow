import { ShipmentTracking } from './shipment-tracking'
import { ReturnClaims } from './return-claims'
import { PrebookCommitment } from './prebooks'
import { CardPaymentPanel } from './card-payment'
import { CreditPanel } from './credit-panel'
import { AgentProposals } from './agent-proposals'
import { OrderConfirmations } from './order-confirmations'
import { OrderRevision } from './order-revision'
import { BulkConfirmations } from './bulk-confirmations'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Account, Order, RunCommand } from './types'
import { byAgent, day, money, orderNumber, terms, when } from './types'
import { Empty } from './primitives'
import { hasMixedUnits, orderQuantities, orderStyles } from './styles'
import { OrderShipping } from './order-shipping'
import { Reorder } from './reorder'
import { SellThroughPlanner, SellThroughContact } from './sell-through'
import { CancelOrder, CancellationRequest } from './cancel-order'
import { OrderFollowthrough } from './order-followthrough'
import { OrderTimeline } from './order-timeline'
import { OrderSearch } from './order-search'
import { StyleImpact } from './style-impact'
import { request, errorMessage } from './api'
import { OrderReleaseGroup } from './order-release-group'
import { OrderTerms, type TermsChoice } from './sales-terms'
import { OrderResaleCertificate, type CertificateRenewal } from './resale-certificates'
import type { ResaleCoverage } from '../resale-certificates'
import { invoicePath } from '../invoice'
import { InvoiceDeliveryPanel } from './invoice-delivery'
import type { checkoutReview } from '../orders'

const explanations: Record<Order['status'], string> = {
  'awaiting-company-approval':'Awaiting a different authorized company approver. No supplier submission or stock reservation yet.',
  draft: 'Prepared for review. No stock has been reserved.',
  submitted: 'Submitted for supplier review. Stock is not reserved yet.',
  reserving: 'Pier is processing the stock reservation. Refresh to check the result.',
  shortfall: 'Stock could not be reserved in full. The supplier must resolve the shortfall in Pier, then refresh this order.',
  approved: 'Stock is reserved in full. The invoice is ready to download.',
  superseded: 'Replaced by a draft prepared at today’s prices.',
  releasing: 'Cancelled. Pier has not confirmed the stock release yet, so these units stay unavailable to other buyers. Retry the release.',
  cancelled: 'Cancelled. Pier confirmed the stock release; this order holds no stock and has no invoice to download.',
}
const filters = [['All','all'], ['Drafts','draft'], ['Company approval','awaiting-company-approval'], ['In review','review'], ['Approved','approved'], ['Cancelled','cancelled']] as const
type HistoryPage = {latestConfirmations?:Record<string,Pick<import('../confirmations').Confirmation, 'number' | 'stage'>>;accountRevisions:Record<string,string>;orders:Order[];people:Record<string,string>;page:number;hasNext:boolean;counts:Record<string,number>;duplicatePOs:string[];completedReplacements:string[];resaleCoverage:Record<string,ResaleCoverage>;netTermsAccounts:string[]}

function Checkout({order, busy, run, onOpen, deliveryAcknowledged, termsChoice}: {order:Order;busy:boolean;run:RunCommand;onOpen:(order:Order)=>void;deliveryAcknowledged:boolean;termsChoice?:TermsChoice}) {
  const [review,setReview]=useState<Awaited<ReturnType<typeof checkoutReview>>|null>(null)
  const [loading,setLoading]=useState(false)
  const [error,setError]=useState('')
  const [accepted,setAccepted]=useState(false)
  const [requested,setRequested]=useState(false)
  const blocked=busy||loading||Boolean(termsChoice?.required&&!termsChoice.payload)
  const currency=order.currency??'USD'
  async function loadReview() {
    setLoading(true);setError('');setAccepted(false)
    try {setReview(await request(`/api/barrow/orders/${encodeURIComponent(order.id)}/checkout`))}
    catch(error){setReview(null);setError(errorMessage(error))}
    finally{setLoading(false)}
  }
  async function proceed(place:boolean) {
    const done=await run(place?'order.checkout':'order.submit',{orderId:order.id,revision:order.revision,termsAcceptance:termsChoice?.payload,deliveryAcknowledged:order.delivery?deliveryAcknowledged:undefined,netTermsAcknowledged:accepted,expectCompanyApproval:review?.mode==='company-approval'})
    if(!done)await loadReview()
  }
  return <section className="br-stack" aria-label="Net-terms checkout">
    {error&&<p role="alert">{error}</p>}
    <button type="button" className="br-secondary" disabled={busy||loading} onClick={()=>void loadReview()}>{loading?'Checking checkout…':review?'Refresh checkout review':'Review net-terms checkout'}</button>
    {review?.mode==='finance-review'&&<><p role="status">{review.message}</p><button type="button" disabled={busy||requested} onClick={async()=>{if(await run('credit-policy.request',{accountId:order.accountId}))setRequested(true)}}>{requested?'Finance review requested':'Request finance review'}</button></>}
    {review?.mode==='delivery'&&<p role="status">Select a priced delivery option and confirm the ship-to address or pickup. If freight is awaiting a quote, ask your supplier to complete it.</p>}
    {review?.mode==='draft-changed'&&<><p role="status">{review.message}</p><button type="button" disabled={busy} onClick={()=>onOpen(order)}>Open in order pad</button></>}
    {review?.mode==='supplier-review'&&<button type="button" disabled={blocked} onClick={()=>void proceed(false)}>Submit for supplier review</button>}
    {(review?.mode==='place'||review?.mode==='company-approval')&&<>
      {order.shipTo&&<p>Ship to {order.shipTo.name}, {[order.shipTo.line1,order.shipTo.line2,order.shipTo.city,order.shipTo.state,order.shipTo.zip].filter(Boolean).join(', ')}</p>}
      {order.billTo&&<p>Bill to {order.billTo.name}, {[order.billTo.line1,order.billTo.line2,order.billTo.city,order.billTo.state,order.billTo.zip].filter(Boolean).join(', ')}</p>}
      <p>{money(order.totalCents,currency)} before tax, including {money(order.delivery?.totalCents??0,currency)} for delivery and handling. The supplier handles applicable tax separately.</p>
      {review.mode==='company-approval'?<>
        <p role="status">This purchase needs company approval. A different authorized approver must review it before it can proceed to the supplier.</p>
        <button type="button" disabled={blocked||!deliveryAcknowledged||review.revision!==order.revision} onClick={()=>void proceed(false)}>Request company approval</button>
      </>:<>
        <label><input type="checkbox" checked={accepted} onChange={event=>setAccepted(event.target.checked)} /> I accept {terms(order.termsDays)} payment terms and the total before tax.</label>
        <button type="button" disabled={blocked||!deliveryAcknowledged||!accepted||review.revision!==order.revision} onClick={()=>void proceed(true)}>Place order on net terms</button>
      </>}
    </>}
  </section>
}

// A superseded draft lives on only as the "Replaces" note of the order prepared from it.
export function Orders({ children, focusOrderId='', onResultFocused, orders: all, accounts, people, viewer, supplier, stockExceptionLimitCents,canOperate=supplier,canPreviewStyleImpact=false,canExcept=supplier,canQuote=supplier, companyApprover=false, companyManager=false, canPurchase=true, finance=true, busy, run, onOpen, onRenewCertificate }: { children?: React.ReactNode; focusOrderId?: string; onResultFocused?: () => void; orders: Order[]; accounts: Account[]; people: Record<string, string>; viewer: string; supplier: boolean;stockExceptionLimitCents?:number;canOperate?:boolean;canPreviewStyleImpact?:boolean;canExcept?:boolean;canQuote?:boolean;companyApprover?:boolean;companyManager?:boolean;canPurchase?:boolean;finance?:boolean; busy: boolean; run: RunCommand; onOpen: (order: Order) => void; onRenewCertificate?: (renewal: CertificateRenewal) => void }) {
  const [openPlans,setOpenPlans]=useState<Record<string,boolean>>({})
  const [deliveryAccepted,setDeliveryAccepted]=useState<Record<string,boolean>>({})
  const [termsFor,setTermsFor]=useState<Record<string,TermsChoice>>({})
  const [filter, setFilter] = useState('all')
  const [page,setPage] = useState(1)
  const [history,setHistory] = useState<HistoryPage|null>(null)
  const [changed, setChanged] = useState<Record<string, string>>({})
  const markChanged = useCallback((id: string, revision: string) => {
    setChanged(current => ({ ...current, [id]: revision }))
  }, [])
  const [loading,setLoading] = useState(false)
  const [reorder,setReorder] = useState<Order|null>(null)
  const [cancel,setCancel] = useState<Order|null>(null)
  const [query,setQuery] = useState({po:'',from:'',to:'',sku:'',location:''})
  const [searchError,setSearchError] = useState('')
  const historyKey = useRef('')
  const loadedOrders = useRef<Order[] | null>(null)
  useEffect(() => {
    let current=true
    const nextKey = JSON.stringify([query,filter,page])
    if (historyKey.current !== nextKey) setHistory(null)
    historyKey.current = nextKey
    setLoading(true);setSearchError('')
    void request<HistoryPage>(`/api/barrow/orders/history?${new URLSearchParams({...query,status:filter,page:String(page)})}`).then(value => {if(current){loadedOrders.current = all;setHistory(value)}}).catch(error => {if(current)setSearchError(errorMessage(error))}).finally(()=>{if(current)setLoading(false)})
    return () => {current=false}
  },[query,filter,page,all])
  useEffect(() => {
    if (!focusOrderId || loading || busy || !history || loadedOrders.current !== all) return
    const result = document.getElementById(`order-result-${focusOrderId}`)
    if (result) { result.focus(); onResultFocused?.() }
    else if (filter !== 'all') {
      // A successful decision may move the order out of the current status view.
      setFilter('all'); setPage(1)
    }
  }, [focusOrderId, loading, busy, history, all, filter, onResultFocused])
  const orders = history?.orders ?? []
  const duplicate = (order: Order) => history?.duplicatePOs.includes(order.id) ?? false
  const counts=history?.counts ?? {}
  const count=(status:string)=>status==='all'?Object.values(counts).reduce((a,b)=>a+b,0):status==='review'?['submitted','reserving','shortfall','releasing'].reduce((n,s)=>n+(counts[s]??0),0):counts[status]??0
  async function attach(order: Order, file: File) {
    const bytes = new Uint8Array(await file.arrayBuffer())
    let binary = ''
    for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
    await run('order.attach', { orderId: order.id, name: file.name, contentBase64: btoa(binary) })
  }
  const person = (id: string) => id.startsWith('agent:') ? 'Your agent' : id === viewer ? 'You' : history?.people[id] ?? people[id] ?? 'A former user'
  const shown = orders
  const releaseGroups = new Map(shown.flatMap(order => order.releaseGroup ? [[order.releaseGroup.id, order.releaseGroup] as const] : []))
  return <div className="br-stack br-orders" aria-busy={loading || busy}>
    <div className="br-heading-row"><h2>{supplier ? 'All orders' : 'Your orders'}</h2>
      <div className="br-segments" role="group" aria-label="Show orders">{filters.map(([name, status]) => <button key={name} type="button" aria-pressed={filter === status} disabled={loading} onClick={() => {setPage(1);setFilter(status)}}>{name} <span>{count(status)}</span></button>)}</div>
    </div>
    <a className="br-tools-link" href="#order-tools">Tracking lookup, notices &amp; order tools ↓</a>
    <div className="br-order-workspace">
      <div className="br-stack br-history">
        <div className="br-history-search" role="search" aria-label="Order history search">
          <label>Purchase order / reference<input type="search" placeholder="Find a previous order" value={query.po}
            onChange={event => {setPage(1);setQuery(current => ({...current,po:event.target.value}))}} /></label>
          <details className="br-details">
            <summary>Date, SKU & delivery{(query.from || query.to || query.sku || query.location) && ' · Filtered'}</summary>
            <div className="br-form-grid">
              {([['from','From date (Eastern time)','date'],['to','Through date (Eastern time)','date'],['sku','Ordered SKU','text'],['location','Delivery location','text']] as const).map(([key,label,type]) => <label key={key}>{label}<input type={type} value={query[key]} onChange={event => {setPage(1);setQuery(current => ({...current,[key]:event.target.value}))}} /></label>)}
            </div>
          </details>
          <button type="button" className="br-secondary" onClick={() => {setPage(1);setQuery({po:'',from:'',to:'',sku:'',location:''})}}>Clear search</button>
          {searchError && <p role="alert">{searchError}</p>}
        </div>
    {loading && <p role="status">Loading order history…</p>}
    {history && <p role="status">History page {history.page} · {shown.length} orders shown</p>}
    {history && count('all')===0 && <Empty title="No orders yet">Choose products from a trade account’s catalog to prepare your first order.</Empty>}
    {history && count('all') > 0 && !shown.length && <p className="br-quiet-text">No orders in this view.</p>}
    {[...releaseGroups.values()].map(link => <OrderReleaseGroup key={link.id} link={link} version={all} canOperate={canOperate} busy={busy} run={run} />)}
    {shown.map(order => {
      const moved = order.status==='draft' && history?.accountRevisions[order.accountId] !== order.accountRevision
      const latest = history?.latestConfirmations?.[order.id]
      const outdated = changed[order.id] === order.revision
      const mixed = hasMixedUnits(order.lines)
      const units = order.lines.reduce((sum, line) => sum + Number(line.baseQuantity??line.quantity), 0)
      const coverage = history?.resaleCoverage?.[order.id], shipTo = order.shipTo, state = shipTo?.state
      const renew = coverage?.status === 'expired' && shipTo && state && onRenewCertificate
        ? () => onRenewCertificate({ accountId: order.accountId, certificateId: coverage.certificateId })
        : undefined
      const selfService=!supplier&&!moved&&!duplicate(order)&&history?.netTermsAccounts.includes(order.accountId)&&!order.prebook&&!order.prebookRelease
      const checkoutPending=order.status==='reserving'&&order.checkout&&!order.pierOrderId
      const checkoutRestored=checkoutPending&&order.checkout?.restored
      return <article key={order.id} className={`br-card br-order${moved ? ' br-order-moved' : ''}`}>
        <div className="br-order-main">
          <div className="br-order-meta"><span className="br-order-id">{orderNumber(order.id)}</span><span className={`br-status br-status-${order.status}`}>{order.status}</span>{byAgent(order) && <span className="br-agent-tag"><span className="br-rivet" aria-hidden="true" />Prepared by your agent</span>}{order.replaces && <span className="br-replaces">Replaces {orderNumber(order.replaces)}</span>}</div>
          {order.releaseGroup && <p className="br-quiet-text">Release {order.releaseGroup.position} of {order.releaseGroup.count} · Group {order.releaseGroup.reference}{order.shipTo && ` · Ship to ${order.shipTo.name}`}</p>}
          <h3>{order.customerName}</h3>{order.buyingProfile&&<p>Seller: {order.buyingProfile.seller.legalName} · {order.buyingProfile.brandName} · Profile {order.buyingProfile.name} · {order.currency} · Account owner: {order.accountId}</p>}
          <p className="br-quiet-text">{when(order.preparedAt)} · {order.reference ? `Reference: ${order.reference}` : 'No customer reference'}{order.season && ` · ${order.season}`}{order.poRelease && ` · release ${order.poRelease.number} of ${orderNumber(order.poRelease.of)}`}{order.deliveryLocation && ` · ${order.deliveryLocation}`}</p>{(order.requestedDate || order.cancelAfter) && <p className="br-quiet-text">{order.requestedDate && `Requested delivery ${day(order.requestedDate)}`}{order.requestedDate && order.cancelAfter && ' · '}{order.cancelAfter && `Cancel after ${day(order.cancelAfter)}`} (Eastern time)</p>}{order.instructions && <p>Instructions: {order.instructions}</p>}{order.document && <p><a href={`/api/barrow/orders/${encodeURIComponent(order.id)}/document`} download>PO document: {order.document.name}</a> ({Math.ceil(order.document.size / 1024)} KB)</p>}
          {coverage && shipTo && <OrderResaleCertificate coverage={coverage} location={shipTo.name} onRenew={renew} busy={busy} />}
          {order.status === 'draft' && canPurchase && <label className="br-quiet-text">{order.document ? 'Replace the PO document' : 'Attach the PO document'} (PDF, PNG or JPEG, up to 1 MB)<input type="file" accept="application/pdf,image/png,image/jpeg" disabled={busy} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void attach(order, file) }} /></label>}{order.reorderedFrom && <p>Reordered from {orderNumber(order.reorderedFrom)}</p>}{order.quote && <p>From quote {order.quote.id} revision {order.quote.revision} at the quoted prices{order.quote.shipping && ` · Shipping: ${order.quote.shipping}`}</p>}
          {order.sellThrough && <details open={Boolean(openPlans[order.id])} onToggle={event=>{const open=event.currentTarget.open;setOpenPlans(current=>current[order.id]===open?current:{...current,[order.id]:open})}}><summary>Accepted sell-through plan</summary><section className="br-stack" aria-label="Accepted sell-through plan">
            <p>Buyer accepted this calculation for {day(order.sellThrough.requestedDate)}. It prepared one draft; submission and supplier approval remain separate.</p>
            <p>Observed {day(order.sellThrough.review.observedOn)} · {order.sellThrough.review.horizonDays} demand days · buyer seasonality {order.sellThrough.review.seasonalityBps} basis points · merchandise budget {money(order.sellThrough.review.budgetCents,order.currency??'USD')}.</p>
            {order.sellThrough.review.lines.map(line=><div className="br-card" key={line.sku}><p><strong>{line.sku}</strong> · chosen {line.quantity} {line.unit} · suggested {line.suggested??'Unknown'}</p><p>Sold {line.sold??'Unknown'} in {line.observedDays} days · on hand {line.onHand} {line.unit} · open commitments {line.openBaseQuantity} base units.</p><p>{line.explanation}</p></div>)}
            <SellThroughContact key={order.revision} order={order} canReview={supplier && canPurchase} busy={busy} run={run} />
            <p>Carrier delivery is not recorded. Dispatch is not delivery. No automatic contact or purchase is authorized by this plan.</p>
          </section></details>}
          <div className={mixed ? 'br-unit-breakdown' : undefined}>
            <table className="br-order-lines"><caption className="br-sr-only">Order {orderNumber(order.id)} lines</caption>
              <thead><tr>
                <th scope="col">{mixed ? 'Item' : 'Style'}</th><th scope="col">{mixed ? 'Order qty' : 'Sizes'}</th>
                <th scope="col">{mixed ? 'Base qty' : 'Units'}</th><th scope="col">Unit price</th><th scope="col">Total</th>
              </tr></thead>
              <tbody>{orderStyles(order.lines, order.currency ?? 'AUD').map(style => <tr key={style.key}>
                <th scope="row">{style.name}<small>{style.label}</small></th><td>{style.ordered}</td><td>{style.units}</td>
                <td>{style.prices}</td><td>{money(style.cents, order.currency ?? 'AUD')}</td>
              </tr>)}</tbody>
            </table>
          </div>
          {order.lines.filter(line=>line.buyerSku).map(line=><p key={`alias-${line.sku}-${line.unit ?? ''}`}>{line.sku}: buyer SKU {line.buyerSku}</p>)}
          {order.lines.filter(line=>line.promotion).map(line=><p key={'promotion:'+line.sku+':'+line.unit}>{line.sku}: {line.promotion!.offers.map(o=>o.name).join(', ')} · original promotion discount {money(line.promotion!.discountCents,order.currency??'AUD')} · net {money(line.lineCents!,order.currency??'AUD')}</p>)}
          {order.lines.filter(line=>line.pricing).map(line=><p key={JSON.stringify([line.sku,line.unit])}>{line.sku} · {line.unit}: {line.pricing!.reason} · {money(line.pricing!.lineCents,order.currency??'AUD')}</p>)}
          {moved && <p className="br-change-note"><span className="br-warn" aria-hidden="true">!</span>Prices or terms changed since this draft was written. Open it in the order pad to prepare a new draft at today’s prices.</p>}
          {order.fromReturn && <p>No-charge replacement for {orderNumber(order.fromReturn.orderId)}, original line {order.fromReturn.line}.</p>}
          {order.fromSubstitution && <p>Replacement for {order.fromSubstitution.orderId}, buyer-accepted substitution {order.fromSubstitution.number}. Original and replacement lines remain linked in the commercial export.</p>}
          {order.substitutions?.map(offer=><details className="br-details" key={offer.number}><summary>Substitution {offer.number}: {offer.status}{offer.replacementId?` · replacement ${offer.replacementId}`:''}</summary><p>{offer.reason}</p><ul>{offer.lines.map((line,index)=><li key={index}>{line.fromSku}{line.fromUnit?` (${line.fromUnit})`:''} → {line.sku}: {line.quantity} {line.unit}, {money(line.unitCents)} per unit; {money(line.lineCents??line.quantity*line.unitCents)} total</li>)}</ul><p>Replacement total: {money(offer.totalCents)}. Original total: {money(order.totalCents,order.currency??'AUD')}.</p><p>{offer.delivery?`${offer.delivery.name}: ${money(offer.delivery.totalCents??0)}, ${day(offer.delivery.windowStart)}–${day(offer.delivery.windowEnd)}`:'No delivery method or delivery charge recorded.'}</p><p>{offer.taxNote}</p>{offer.declineReason&&<p>Declined: {offer.declineReason}</p>}{offer.number===order.substitutions!.at(-1)!.number && offer.status==='offered' && !supplier && canPurchase && <div className="br-actions"><button disabled={busy} onClick={()=>{if(window.confirm('Accept this exact substitution, including its quantities, units, USD prices, delivery and unverified tax difference?'))void run('substitution.accept',{orderId:order.id,number:offer.number,acknowledged:true})}}>Accept exact substitution</button><button className="br-secondary" disabled={busy} onClick={()=>{const reason=window.prompt('Why decline this substitution?');if(reason?.trim())void run('substitution.decline',{orderId:order.id,number:offer.number,reason:reason.trim()})}}>Decline substitution</button></div>}{offer.carrierDelivery&&<p>Carrier delivery at offer: {offer.carrierDelivery.original.map(p=>`${p.carrier} ${p.code}: ${p.status}; verified ${p.deliveredAt??'unknown'}; estimate ${p.estimatedDate??'unknown'}`).join('; ')||'Unknown'}. {offer.carrierDelivery.replacement}</p>}{canOperate && offer.status==='accepted' && !history?.completedReplacements.includes(offer.replacementId??'') && <button disabled={busy} onClick={()=>void run('substitution.execute',{orderId:order.id,number:offer.number})}>{order.status==='releasing'?'Retry accepted substitution':'Execute accepted substitution'}</button>}</details>)}
          {order.prebook&&<PrebookCommitment order={order} canOperate={canOperate} run={run} busy={busy}/>}
          {order.prebookRelease&&<p>Release of seasonal commitment {order.prebookRelease.orderId} · window {order.prebookRelease.windowId}</p>}
          {order.status==='approved'&&!order.fromReturn&&(!order.prebook||order.prebook.depositCents>0)&&finance&&<CardPaymentPanel orderId={order.id} deposit={Boolean(order.prebook)} merchant={supplier} canAct={canOperate}/>}
          {!!order.invoice&&!supplier&&(canPurchase||companyApprover)&&<ReturnClaims order={order}/>}
          <CancellationRequest order={order} canRequest={!supplier&&canPurchase} canDecide={canOperate} busy={busy} run={run} />
          {!!order.invoice&&supplier&&(finance||canQuote)&&<ReturnClaims order={order}/>}
          {['approved','cancelled'].includes(order.status)&&!!order.invoice&&finance&&<CreditPanel order={order}/>}
          {!order.fromReturn&&!order.prebook?.paymentSchedule&&<OrderShipping order={order} supplier={canQuote} canSelect={canPurchase} busy={busy} run={run} />}
          <p id={`order-result-${order.id}`} tabIndex={-1} role="status" className="br-order-explain">{checkoutRestored?'Restored checkout. Ask the supplier to check the original reservation in Pier.':checkoutPending?'Checkout is recorded. Pier has yet to confirm stock for this order.':order.checkout&&order.status==='approved'?'Order placed on net terms. Pier reserved the stock.':order.prebook?'Seasonal commitment recorded; stock allocation is confirmed on each linked release.':order.status === 'reserving' && !order.pierOrderId ? 'Approval is recorded, but the reservation result is not confirmed. Retry the reservation for this same order.' :order.status==='approved'&&(order.fromReturn||!finance)?'Stock is reserved in full.':explanations[order.status]}</p>
        </div>
        <div className="br-order-side">
          <p className="br-order-amount">{money(order.totalCents, order.currency ?? 'AUD')}</p>
          <p className="br-quiet-text">{orderQuantities(order.lines)} · {order.prebook?.paymentSchedule ? 'Seasonal payment schedule' : order.prebookRelease?.balanceDueOn ? `Balance due ${day(order.prebookRelease.balanceDueOn)}` : order.termsDays === 0 ? 'Due on receipt' : `${terms(order.termsDays)} payment terms`}</p>
          {outdated ? <div role="alert">
            <p>This order has changed. Refresh to review the latest lines and total.</p>
            <button type="button" disabled={busy || loading} onClick={() => setQuery(current => ({ ...current }))}>Refresh order</button>
          </div> : latest && <p><strong>Latest confirmation C{latest.number}</strong> · {latest.stage}</p>}
          {order.revisedBy && <p>Last revised by {person(order.revisedBy)}{order.revisedAt && ` · ${when(order.revisedAt)}`}</p>}
          <div className="br-actions br-order-actions">
            {!order.prebook && !order.prebookRelease && !order.fromReturn && canPurchase && !supplier && order.status === 'submitted' &&
              (order.delivery ? <p>This delivery charge covers the original quantities. A change needs a new draft.</p>
                : order.lines.every(line => line.quote) ? <p>These quantities are fixed by the accepted quote. Ask the supplier for a revised quote.</p>
                : <OrderRevision key={order.revision} order={order} busy={busy || outdated} run={run} />)}
            {canPurchase&&['submitted','reserving','shortfall','approved'].includes(order.status) && <button className="br-secondary" disabled={busy} onClick={() => setReorder(order)}>Reorder selected lines</button>}
            {order.status === 'draft' && canPurchase && moved && <button disabled={busy} onClick={() => onOpen(order)}>Open in order pad</button>}
            {order.status === 'draft' && order.delivery && canPurchase && <label><input type="checkbox" checked={Boolean(deliveryAccepted[order.id+':'+order.delivery.fingerprint])} onChange={event=>setDeliveryAccepted(current=>({...current,[order.id+':'+order.delivery!.fingerprint]:event.target.checked}))} />I accept {order.delivery.name}, {money(order.delivery.totalCents??0)} delivery and handling, {day(order.delivery.windowStart)}–{day(order.delivery.windowEnd)}.</label>}
            {(order.status === 'draft'&&canPurchase||(order.status==='awaiting-company-approval'&&companyApprover)) && <OrderTerms key={`${order.accountId}:${order.buyingProfile?.id??''}`} profileId={order.buyingProfile?.id} accountId={order.accountId} supplier={supplier} onChange={choice => setTermsFor(current => ({...current,[order.id]:choice}))} />}
            {order.status === 'draft' && order.showProspect && <p className="br-quiet-text">Show basket awaiting buyer confirmation.</p>}
            {order.status === 'draft' && !order.showProspect && ['rep', 'sales-manager'].includes(order.preparedAs ?? '') && <p className="br-quiet-text">Prepared on the buyer’s behalf: the buyer reviews and submits it under the company’s own approval policy. An account with no signed-in buyer accepts the rep’s submission.</p>}
            {order.status === 'draft' && canPurchase && (!order.showProspect || !supplier) && (selfService?<Checkout key={order.revision} order={order} busy={busy} run={run} onOpen={onOpen} deliveryAcknowledged={Boolean(order.delivery&&deliveryAccepted[order.id+':'+order.delivery.fingerprint])} termsChoice={termsFor[order.id]}/>:<button className={moved ? 'br-secondary' : undefined} disabled={busy || Boolean(termsFor[order.id]?.required && !termsFor[order.id]?.payload)} onClick={() => void run('order.submit', { orderId: order.id, revision: order.revision, termsAcceptance:termsFor[order.id]?.payload, deliveryAcknowledged:order.delivery?Boolean(deliveryAccepted[order.id+':'+order.delivery.fingerprint]):undefined })}>Submit for supplier review</button>)}
            {checkoutPending&&!supplier&&canPurchase&&order.submittedBy===viewer&&!order.checkout?.restored&&<button disabled={busy} onClick={()=>void run('order.checkout',{orderId:order.id,revision:order.checkout!.reviewRevision})}>Retry checkout</button>}
            {order.status === 'draft' && canExcept && !order.stockException && (stockExceptionLimitCents===undefined||stockExceptionLimitCents>0&&order.currency==='USD'&&order.totalCents<=stockExceptionLimitCents) && <button className="br-secondary" disabled={busy} onClick={() => { const reason = window.prompt('Why accept this draft’s stock observation past the freshness limit?'); if (reason?.trim()) void run('order.stock-exception', { orderId: order.id, reason: reason.trim() }) }}>Accept stale stock observation</button>}
            {order.status === 'draft' && order.stockException && <p className="br-quiet-text">Stale stock accepted by the supplier: {order.stockException.reason}</p>}
            {order.status === 'draft' && canPurchase && (!order.showProspect || !supplier) && duplicate(order) && <button className="br-secondary" disabled={busy || Boolean(termsFor[order.id]?.required && !termsFor[order.id]?.payload)} onClick={() => void run('order.submit', { orderId: order.id, release: true, termsAcceptance:termsFor[order.id]?.payload, deliveryAcknowledged:order.delivery?Boolean(deliveryAccepted[order.id+':'+order.delivery.fingerprint]):undefined })}>Submit as a new release of PO {order.reference}</button>}
            {order.status === 'draft' && canPurchase && !moved && <button className="br-secondary" disabled={busy} onClick={() => onOpen(order)}>Open in order pad</button>}
            {order.status==='awaiting-company-approval'&&order.approvalStatus&&<p className="br-quiet-text" data-approval-status>Approval step {order.approvalStatus.step} of {order.approvalStatus.of}: {order.approvalStatus.label} · waiting since {when(order.approvalStatus.waitingSince)} · {order.approvalStatus.approvers.map(id=>people[id]??'An approver').join(' or ')}.{order.approvalStatus.escalated?` Escalated: ${order.approvalStatus.escalateTo.map(id=>people[id]??'An approver').join(', ')} may also decide it now.`:order.approvalStatus.escalatesAt?` Escalates ${when(order.approvalStatus.escalatesAt)}.`:''}{order.approvalStatus.decided.length?` Approved so far: ${order.approvalStatus.decided.map(entry=>`${entry.label} by ${people[entry.by]??'an approver'}${entry.via==='delegate'?' (delegate)':entry.via==='escalation'?' (escalation)':''}`).join('; ')}.`:''}</p>}
            {order.status==='draft'&&order.approvalVoided&&<p className="br-quiet-text">Earlier approvals were voided: {order.approvalVoided.reason}</p>}
            {order.status==='awaiting-company-approval'&&(viewer===order.companyPreparedBy||companyManager)&&<button className="br-secondary" disabled={busy} onClick={()=>{const reason=window.prompt('Why withdraw this request? Every approval so far is void and a resubmission needs fresh approval.');if(reason?.trim())void run('order.withdraw',{orderId:order.id,revision:order.revision,reason:reason.trim()})}}>Withdraw request</button>}
            {order.status==='awaiting-company-approval'&&(order.approvalStatus?order.approvalStatus.canDecide:companyApprover&&viewer!==order.preparedBy&&viewer!==order.companyPreparedBy)&&<button disabled={busy||Boolean(termsFor[order.id]?.required&&!termsFor[order.id]?.payload)} onClick={()=>void run('order.company-approve',{orderId:order.id,revision:order.revision,reason:'Authorized company approver released this exact reviewed purchase.',termsAcceptance:termsFor[order.id]?.payload})}>Approve company purchase</button>}
            {order.companyApprovedBy&&<p>Company approval: {people[order.companyApprovedBy]??order.companyApprovedBy} · {order.companyApprovedAt}</p>}
            {canOperate && order.status === 'submitted' && <button disabled={busy || outdated} onClick={() => void run('order.approve', { orderId: order.id, revision: order.revision })}>{order.prebook?'Accept seasonal commitment':'Approve & reserve stock'}</button>}
            {canOperate && order.status === 'reserving' && !order.pierOrderId && !checkoutRestored && <button disabled={busy} onClick={() => void run('order.approve', { orderId: order.id })}>Retry stock reservation</button>}
            {canOperate && (order.status === 'shortfall' || (order.status === 'reserving' && order.pierOrderId)) && <button disabled={busy} onClick={() => void run('order.refresh', { orderId: order.id })}>Refresh stock status</button>}
            {!order.prebook&&canOperate && (!order.cancellationRequest || order.cancellationRequest.decision) && (order.status === 'approved' || order.status === 'shortfall') && <button className="br-secondary" disabled={busy} onClick={() => setCancel(order)}>Cancel order & release stock</button>}
            {canOperate && order.status === 'releasing' && <button disabled={busy} onClick={() => void run('order.cancel', { orderId: order.id })}>Retry stock release</button>}
            {canOperate && order.status === 'releasing' && <button className="br-secondary" disabled={busy} onClick={() => void run('order.refresh', { orderId: order.id })}>Refresh release status</button>}
            {finance&&!!order.invoice&&order.status === 'approved' && <a className="br-button" href={invoicePath(order.id,'csv')} download>Download invoice CSV</a>}
            {finance&&!!order.invoice&&order.status === 'approved' && <a className="br-button" href={invoicePath(order.id,'pdf')} download>Download invoice PDF</a>}
          </div>
          {supplier && finance && order.invoice && <InvoiceDeliveryPanel key={order.revision} orderId={order.id} busy={busy} />}
          <details className="br-details"><summary>Order history & Pier details</summary><dl className="br-facts br-facts-wrap"><div><dt>Prepared by</dt><dd>{person(order.preparedBy)}{order.preparedAs&&` · ${order.preparedAs==='rep'?'rep':order.preparedAs==='sales-manager'?'sales manager':'supplier'} acting for the buyer`}</dd></div>{order.submittedBy && <div><dt>Submitted by</dt><dd>{person(order.submittedBy)}</dd></div>}{order.approvedBy && <div><dt>Approved by</dt><dd>{person(order.approvedBy)}</dd></div>}{order.termsAcceptance && <div><dt>Sales terms</dt><dd>{order.termsAcceptance.title} version {order.termsAcceptance.version} · {order.termsAcceptance.how === 'buyer' ? 'accepted in the portal' : <>signature captured · <a href={`/api/barrow/orders/${encodeURIComponent(order.id)}/terms-signature`} download>signature image</a></>}{order.termsAcceptance.printedName && ` · ${order.termsAcceptance.printedName}`} · {when(order.termsAcceptance.acceptedAt)}</dd></div>}{order.approvedAt && <div><dt>Approved at</dt><dd>{when(order.approvedAt)}</dd></div>}{order.pierReference && <div><dt>Pier order</dt><dd>{order.pierReference}</dd></div>}{order.reservation && <div><dt>Reserved</dt><dd>{order.reservation.reduce((sum, line) => sum + Number(line.reserved), 0)} of {units} units</dd></div>}{order.release && <><div><dt>Cancelled by</dt><dd>{person(order.release.requestedBy)}</dd></div><div><dt>Cancelled at</dt><dd>{when(order.release.requestedAt)}</dd></div><div><dt>Reason</dt><dd>{order.release.reason}</dd></div><div><dt>Stock release</dt><dd>{order.release.confirmedAt ? `Confirmed by Pier ${when(order.release.confirmedAt)}` : 'Awaiting Pier confirmation'}</dd></div></>}{order.invoice && finance && <><div><dt>{order.release ? 'Withdrawn invoice' : 'Invoice'}</dt><dd>{order.invoice.number}</dd></div><div><dt>Issued</dt><dd>{day(order.invoice.issuedAt)}</dd></div><div><dt>Due</dt><dd>{day(order.invoice.dueAt)}</dd></div></>}</dl></details>
          {!['draft','superseded'].includes(order.status) && <OrderConfirmations key={order.revision} order={order} numberShown={latest?.number} onChanged={markChanged} supplier={supplier&&canPurchase} />}
          {order.status !== 'draft' && <><ShipmentTracking order={order}/><OrderTimeline order={order} onChanged={markChanged} /></>}
          {supplier && !['draft','superseded'].includes(order.status) && <OrderFollowthrough key={`trace:${order.id}:${order.revision}`} order={order} run={run} />}
          {supplier&&canQuote&&<AgentProposals orderId={order.id} version={order.revision} busy={busy} run={run}/>}
        </div>
      </article>
    })}
    <div className="br-actions" aria-label="Order history pages"><button type="button" className="br-secondary" disabled={loading || page<=1} onClick={()=>setPage(current=>current-1)}>Previous history page</button><button type="button" className="br-secondary" disabled={loading || !history?.hasNext} onClick={()=>setPage(current=>current+1)}>Next history page</button></div>
      </div>
      <aside id="order-tools" tabIndex={-1} className="br-order-tools br-stack" aria-label="Order tools">
        <OrderSearch />
        {children}
        {!supplier && canPurchase && <SellThroughPlanner accounts={accounts} busy={busy} run={run} />}
        {canPreviewStyleImpact && <StyleImpact />}
        {supplier&&canPurchase && <BulkConfirmations key={shown.map(order=>order.id).join(',')} orderIds={shown.map(order=>order.id)}/>}
      </aside>
    </div>
    {reorder && <Reorder order={reorder} run={run} busy={busy} onClose={() => setReorder(null)} />}
    {cancel && <CancelOrder order={cancel} run={run} busy={busy} onClose={() => setCancel(null)} />}
  </div>
}
