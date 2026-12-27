import { OfflineDownload } from './offline-download'
import { type RecordedCurrency } from '../currency-codes'
import { priceLine } from '../pricing'
import { supplierDate } from '../model'
import { offlinePrices, type OfflineDraft } from '../offline-draft'
import { applyPromotions } from '../promotion-pricing'
import { prepareLines } from '../unit-lines'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type FormEvent, type KeyboardEvent, type SetStateAction } from 'react'
import { request, errorMessage } from './api'
import { AccountPicker, Empty, ErrorSummary, Notice, type FieldProblem } from './primitives'
import { OrderReleasePad } from './order-release-pad'
import { CatalogSearch } from './catalog-search'
import type { CatalogSearchPage } from '../catalog-search'
import { UnitDraft } from './unit-draft'
import { UnitOrder } from './unit-order'
import { CartImport, type CartLine } from './cart-import'
import { SavedLists, type SavedList } from './saved-lists'
import { StyleCard } from './style-card'
import { StyleMatrix, cellProblem, quantityId, type PriceChange } from './style-matrix'
import { nextOrderQuantity, quantityProblem } from '../quantity-rules'
import { groupStyles, quantityOf, type StyleRow } from './styles'
import type { Account, Catalogue, CatalogueItem, Order, RunCommand } from './types'
import { useLocations } from './locations'
import type { OfflineDraftQueue } from './offline-drafts'
import { clock, money as formatMoney, terms, town, when } from './types'
import { BarcodeCamera } from './barcode-camera'

interface Props {
  pickers: ReactNode
  account: Account; accounts: Account[]; supplier: boolean; offlineRep?: boolean; canPurchase?:boolean; draft?: Order; draftCount: number; commandError?: string; run: RunCommand; busy: boolean; offlineDrafts: OfflineDraftQueue
  onAccount: (id: string) => void; onDraft: (id: string) => void; onPrepared: () => void
}
const browsePageSize = 25

interface ScanFeedback { message: string; field?: 'search' | 'scanner' }

// UPC-A and its zero-prefixed EAN-13 representation identify the same tag.
const barcodeKey = (code: string) => /^0\d{12}$/.test(code) ? code.slice(1) : code
const barcodeNotFound = 'Code not found. Search by SKU or style instead.'

// The rep's order pad: one account, a large style card beside the size matrix, and the running total always in view.
export function OrderPad({ pickers, account, accounts, supplier, offlineRep=false, canPurchase=true, draft, draftCount, commandError='', run, busy, offlineDrafts, onAccount, onDraft, onPrepared }: Props) {
  const prefix = useId()
  const [validationAttempt, setValidationAttempt] = useState(0)
  const [catalogue, setCatalogue] = useState<Catalogue | null>(null)
  const currency=catalogue?.currency??account.value.currency??'USD'
  const money=(cents:number,code=currency as RecordedCurrency)=>formatMoney(cents,code)
  const unitDraft=Boolean(draft?.lines.some(line=>line.unit && line.unit!==line.baseUnit))
  const [splitCart, setSplitCart] = useState<CartLine[]>()
  const [unitOrder,setUnitOrder] = useState(false)
  const [importing,setImporting] = useState(false)
  const [listing,setListing] = useState(false)
  const [fromList,setFromList] = useState<SavedList | undefined>()
  const [unitLines,setUnitLines] = useState<CartLine[] | undefined>()
  // ORD-007 buyer SKU aliases carried in from an upload, kept as written on each line.
  const [aliases,setAliases] = useState<Record<string,string>>({})
  const [review, setReview] = useState<OfflineDraft>()
  const [queueError, setQueueError] = useState('')
  const [error, setError] = useState('')
  const [selectionError, setSelectionError] = useState('')
  const [loading, setLoading] = useState(true)
  const [refresh, setRefresh] = useState(0)
  const [{ quantities, scanFeedback }, setCart] = useState<{ quantities: Record<string, string>; scanFeedback?: ScanFeedback }>({ quantities: {} })
  function setQuantities(update: SetStateAction<Record<string, string>>) {
    setCart(current => ({ quantities: typeof update === 'function' ? update(current.quantities) : update }))
  }
  const [reference, setReference] = useState('')
  const [deliveryLocation, setDeliveryLocation] = useState('')
  // ACC-003: blank uses the account's default ship-to; the order keeps a copy of the address.
  const [shipToId, setShipToId] = useState('')
  const shipTos = useLocations(account.id, refresh).filter(location => location.kind === 'ship-to' && !location.archived)
  const [details, setDetails] = useState({ requestedDate: '', cancelAfter: '', instructions: '' })
  const [kept, setKept] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState('')
  const [collectionId, setCollectionId] = useState('')
  const [browsePage, setBrowsePage] = useState(1)
  const [showCart, setShowCart] = useState(false)
  const [sku, setSku] = useState('')
  const scannerInput = useRef<HTMLInputElement>(null)
  const [focusTarget, setFocusTarget] = useState<{ sku: string }>()
  const cells = useRef(new Map<string, HTMLInputElement>())
  const variantToLoad = useRef<string>(undefined)
  const live = useRef(true)
  const { online } = offlineDrafts
  const queued = offlineDrafts.entries.filter(({ payload }) => payload.accountId === account.id && payload.profileId === account.buyingProfile?.id)
  useEffect(() => {
    live.current = true
    let current = true
    const target = variantToLoad.current
    variantToLoad.current = undefined
    setLoading(true); setError(''); setSelectionError('')
    if (!target) setCatalogue(null)
    void request<Catalogue>(`/api/barrow/catalogue?${new URLSearchParams({accountId:account.id,...(canPurchase?{offline:'1'}:{}),...(account.buyingProfile?{profileId:account.buyingProfile.id}:{})})}`)
      .then(data => {
        if (!current) return
        setCatalogue(data)
        if (target) {
          const updated = groupStyles(data.items, data.currency).rows
          if (!chooseVariant(target, updated)) setSelectionError('This variant is no longer in your catalog. Search again for current products.')
        }
      })
      .catch(error => { if (current) { setCatalogue(null); setError(errorMessage(error)) } })
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false; live.current = false }
  }, [account.id, canPurchase, account.revision, account.buyingProfile?.id, account.buyingProfile?.revision, account.buyingProfile?.brandRevision, refresh])
  useLayoutEffect(() => {
    if (focusTarget) cells.current.get(focusTarget.sku)?.focus()
  }, [focusTarget])
  // Opening a draft fills the pad with its quantities; a new order starts empty.
  useEffect(() => {
    if (review) return
    setValidationAttempt(0)
    setSplitCart(undefined)
    setQuantities(Object.fromEntries((draft?.lines ?? []).map(line => [line.sku, String(line.quantity)])))
    setShipToId(draft?.shipTo?.id ?? '')
    setSku('')
    setUnitOrder(false);setUnitLines(undefined);setAliases(Object.fromEntries((draft?.lines ?? []).filter(line => line.buyerSku).map(line => [line.sku, line.buyerSku!])));setReference(draft?.reference ?? ''); setDeliveryLocation(draft?.deliveryLocation ?? ''); setDetails({ requestedDate: draft?.requestedDate ?? '', cancelAfter: draft?.cancelAfter ?? '', instructions: draft?.instructions ?? '' }); setKept(new Set()); setSelected('')
    setCollectionId(''); setBrowsePage(1); setShowCart(Boolean(draft?.lines.length))
  }, [draft?.id, account.id])

  const items = catalogue?.items ?? []
  const { rows, columns } = useMemo(() => groupStyles(catalogue?.items ?? [], currency), [catalogue, currency])
  const collection = catalogue?.storefront?.collections.find(value=>value.id===collectionId)
  const browseRows = collection ? groupStyles(items.filter(item=>collection.skus.includes(item.sku)),currency).rows : rows
  const paged = !supplier && rows.length > browsePageSize
  const pageCount = Math.max(1, Math.ceil(browseRows.length / browsePageSize))
  const page = Math.min(browsePage, pageCount)
  const cartRows = paged && showCart ? rows.filter(row => row.sizes.some(size => quantities[row.cells[size].sku])) : []
  const visibleRows = !paged ? browseRows : showCart ? cartRows : browseRows.slice((page - 1) * browsePageSize, page * browsePageSize)
  const priceDisplay = catalogue?.storefront?.priceDisplay ?? 'wholesale'
  const currentAccount = catalogue?.account ?? account
  const termsDays = catalogue?.offline?.termsDays ?? currentAccount.value.termsDays
  const draftCurrency = draft?.currency ?? 'AUD'
  const changes: Record<string, PriceChange> = {}
  for (const line of draft?.lines ?? []) {
    const item = items.find(value => value.sku === line.sku)
    if (item && (item.unitCents !== line.unitCents || draftCurrency !== currency)) changes[line.sku] = { from: line.unitCents, to: item.unitCents, currency: draftCurrency }
  }
  const missing = (draft?.lines ?? []).filter(line => catalogue && !items.some(item => item.sku === line.sku))
  const reviewedOffers = (review?.prices ?? []).filter(line => catalogue && quantityOf(quantities[line.sku]) > 0)
    .map(previous => ({ previous, current: items.find(item => item.sku === previous.sku) }))
  const missingOffline = reviewedOffers.filter(offer => !offer.current)
  const chosen = items.filter(item => quantityOf(quantities[item.sku]) > 0)
  const units = chosen.reduce((sum, item) => sum + quantityOf(quantities[item.sku]), 0)
  const today = catalogue ? supplierDate(new Date(catalogue.observedAt)) : ''
  const offlineCart = !online || Boolean(review)
  const padCart: CartLine[] = chosen.map(item => ({ sku: item.sku, quantity: quantityOf(quantities[item.sku]), ...(aliases[item.sku] ? { buyerSku: aliases[item.sku] } : {}) }))
  const invalid = items.some(item => cellProblem(item, quantities[item.sku]))
  let pricingProblem = '', pricingSku = chosen[0]?.sku
  const priced = chosen.flatMap(item => {
    try { return [{ sku:item.sku, ...priceLine(quantityOf(quantities[item.sku]), item.unitCents, item.pricing, today) }] }
    catch (cause) {
      if (!pricingProblem) { pricingProblem = errorMessage(cause); pricingSku = item.sku }
      return []
    }
  })
  const pricingReasons = Object.fromEntries(priced.filter(line => line.pricing).map(line => [line.sku, `${line.pricing!.reason} · ${money(line.lineCents)}`]))
  // The catalog carries account promotions for both the online and offline pad.
  let catalogPrices: OfflineDraft['prices'] = []
  if (catalogue?.offline && (offlineCart || catalogue.offline.promotions.length) && chosen.length && !invalid) {
    try {
      const lines = applyPromotions(prepareLines(padCart, items, today, false), catalogue.offline.promotions, account.id, today)
      catalogPrices = offlinePrices(lines)
      for (const line of lines) if (line.promotion) {
        pricingReasons[line.sku] = `${line.promotion.offers.map(offer => offer.name).join(', ')} · ${money(line.lineCents!)}`
      }
    } catch (cause) { pricingProblem ||= errorMessage(cause) }
  }
  const lineTotals = catalogPrices.length ? catalogPrices : priced
  const total = lineTotals.reduce((sum,line)=>sum+line.lineCents,0)
  if (!Number.isSafeInteger(total)) pricingProblem ||= 'Order total is outside the supported exact-cent range.'
  const hasTotal = !invalid && !pricingProblem
  const inactive = (currentAccount.value.lifecycle ?? 'active') !== 'active'
  const canScan = canPurchase && Boolean(catalogue) && !offlineCart && !inactive && !busy && !loading && !unitOrder && !importing && !fromList && !listing
  // PRI-003: suggested quantities are offered, never applied; the buyer picks one.
  const corrections = items.flatMap(item => { const quantity = quantityOf(quantities[item.sku]); const problem = quantity > 0 && Number.isSafeInteger(quantity) ? quantityProblem(String(quantity), item) : null; return problem ? [problem.below, problem.above].filter((value): value is string => Boolean(value)).map(value => ({ sku: item.sku, value })) : [] })
  const minimum = currentAccount.value.minimumCents, belowMinimum = hasTotal && chosen.length > 0 && total < minimum
  const unsettled = rows.filter(row => !kept.has(row.key) && row.sizes.some(size => changes[row.cells[size].sku] && quantityOf(quantities[row.cells[size].sku]) > 0))
  const blocked = inactive || !catalogue || !chosen.length || invalid || Boolean(pricingProblem) || belowMinimum || unsettled.length > 0
  const hint = !catalogue ? '' : !chosen.length ? 'Enter quantities to prepare a draft.' : pricingProblem ? pricingProblem : invalid ? 'Fix the highlighted quantities.' : belowMinimum ? `Add ${money(minimum - total)} to meet the minimum.` : unsettled.length ? 'Settle the price change first.' : ''
  const shown = visibleRows.find(row => row.key === selected) ?? visibleRows.find(row => row.sizes.some(size => quantityOf(quantities[row.cells[size].sku]) > 0)) ?? visibleRows[0]

  const requestedDateProblem = details.requestedDate && details.requestedDate < today ? 'Choose today or a future delivery date.' : ''
  const dateProblem = details.cancelAfter && details.cancelAfter < today ? 'Choose today or a future cancel date.' : details.requestedDate && details.cancelAfter && details.cancelAfter < details.requestedDate ? 'Choose a date on or after the requested delivery date.' : ''
  // A below-minimum base quantity can become valid alongside a case. Carry it
  // across, but never silently drop text or a negative value from the pad.
  const cannotCarry = Boolean(requestedDateProblem || dateProblem) || unsettled.length > 0 || missing.length > 0 ||
    Object.values(quantities).some(value => !Number.isFinite(Number(value)) || Number(value) < 0)
  const orderQuantityProblem = validationAttempt && !invalid && (belowMinimum || pricingProblem) && pricingSku
    ? { sku: pricingSku, message: pricingProblem || `Add ${money(minimum - total)} to meet the minimum.` } : undefined
  const problems: FieldProblem[] = items.flatMap(item => {
    const message = cellProblem(item, quantities[item.sku])
    return message ? [{ id: quantityId(prefix, item.sku), label: item.sku, message }] : []
  })
  if (requestedDateProblem) problems.push({ id: `${prefix}-requested`, label: 'Requested delivery date', message: requestedDateProblem })
  if (dateProblem) problems.push({ id: `${prefix}-cancel`, label: 'Cancel after date', message: dateProblem })
  if (validationAttempt) {
    if (!chosen.length && !invalid && items[0]) problems.push({ id: quantityId(prefix, items[0].sku), label: 'Order quantities', message: 'Enter at least one quantity.' })
    if (orderQuantityProblem) problems.push({ id: quantityId(prefix, orderQuantityProblem.sku), label: 'Order quantities', message: orderQuantityProblem.message })
    for (const row of unsettled) problems.push({ id: `${prefix}-price-${encodeURIComponent(row.key)}`, label: row.name, message: 'Review and settle the changed price.' })
  }

  function reviewPrice(row: StyleRow) {
    if (!visibleRows.some(visible => visible.key === row.key)) {
      setCollectionId('')
      if (paged) setShowCart(true)
    }
    requestAnimationFrame(() => {
      const decision = document.getElementById(`${prefix}-price-${encodeURIComponent(row.key)}`)
      decision?.focus()
      decision?.scrollIntoView({ block: 'center' })
    })
  }

  const orderDetails = {
    reference, deliveryLocation, ...(shipToId ? { shipToId } : {}),
    ...Object.fromEntries(Object.entries(details).filter(([, value]) => value.trim())),
  }
  async function prepare(event: FormEvent) {
    event.preventDefault()
    if (!canPurchase || busy || loading || unitOrder || unitDraft) return
    setQueueError('')
    if (blocked || requestedDateProblem || dateProblem) {
      setCollectionId('')
      if (paged) {
        setShowCart(chosen.length > 0 || invalid)
        setBrowsePage(1)
      }
      setValidationAttempt(value => value + 1)
      return
    }
    const payload = {
      accountId: account.id, ...(account.buyingProfile ? { profileId: account.buyingProfile.id } : {}), ...orderDetails,
      lines: padCart.map(({ sku, quantity, buyerSku }) => ({ sku, quantity, ...(buyerSku ? { buyerSku } : {}) })),
    }
    if (offlineCart) {
      if (draft || !catalogue?.offline || missingOffline.length || review && !online) return
      if (!catalogPrices.length || catalogPrices.length > 100) {
        setQueueError(pricingProblem || 'Choose between one and 100 lines.')
        return
      }
      if (!offlineDrafts.save({ ...payload, currency: catalogue.currency, creditRevision: catalogue.offline.creditRevision, termsDays: catalogue.offline.termsDays, prices: catalogPrices }, review?.key)) return
      setReview(undefined); setQueueError(''); setValidationAttempt(0)
      setQuantities({}); setAliases({}); setReference(''); setDeliveryLocation(''); setShipToId('')
      setDetails({ requestedDate: '', cancelAfter: '', instructions: '' })
      return
    }
    // A draft opened here is replaced by the order prepared from it, so it never waits in Drafts again.
    const prepared = await run('order.prepare', { ...payload, ...(draft ? { replaces: draft.id } : {}) })
    if (prepared) {
      if (live.current) { setQuantities({}); setAliases({}); setReference(''); setDeliveryLocation('') }
      onPrepared()
    }
  }
  function reviewOffline(payload: OfflineDraft) {
    onDraft('')
    setUnitOrder(false); setUnitLines(undefined); setReview(payload); setQueueError(''); setValidationAttempt(0)
    setQuantities(Object.fromEntries(payload.lines.map(line => [line.sku, String(line.quantity)])))
    setAliases(Object.fromEntries(payload.lines.flatMap(line => line.buyerSku ? [[line.sku, line.buyerSku]] : [])))
    setReference(payload.reference); setDeliveryLocation(payload.deliveryLocation); setShipToId(payload.shipToId ?? '')
    setDetails({ requestedDate: payload.requestedDate ?? '', cancelAfter: payload.cancelAfter ?? '', instructions: payload.instructions ?? '' })
    setKept(new Set()); setCollectionId(''); setSelected(''); setRefresh(value => value + 1)
  }
  // ORD-004: the cart becomes a quote request; the supplier proposes prices and terms, nothing is reserved.
  async function requestQuote() {
    if (await run('quote.request', { accountId: account.id, ...(account.buyingProfile?{profileId:account.buyingProfile.id}:{}), lines: chosen.map(item => ({ sku: item.sku, quantity: quantityOf(quantities[item.sku]) })) })) {
      if (live.current) { setQuantities({}); setAliases({}) }
      onPrepared()
    }
  }
  function setScanFeedback(scanFeedback?: ScanFeedback) {
    setCart(current => ({ ...current, scanFeedback }))
  }
  function scanBarcode(code: string, field?: ScanFeedback['field']) {
    if (!canScan || !code) return
    const matches = scanMatches(code)
    if (matches.length !== 1) {
      setScanFeedback({ message: barcodeNotFound, field })
      return
    }
    const [item] = matches
    chooseVariant(item.sku, rows, false)
    setCart(current => {
      const prior = current.quantities[item.sku]
      const priorProblem = cellProblem(item, prior)
      if (priorProblem) return { ...current, scanFeedback: { field, message: `${item.sku}: ${priorProblem}` } }
      const next = nextOrderQuantity(quantityOf(prior), item)
      const problem = next ? cellProblem(item, next) : 'No quantity meets this SKU’s ordering rules.'
      if (!next || problem) return { ...current, scanFeedback: { field, message: `${item.sku}: ${problem}` } }
      return { quantities: { ...current.quantities, [item.sku]: next }, scanFeedback: { message: `${item.sku} added. Cart quantity ${next}.` } }
    })
  }
  function scanMatches(code: string) {
    const key = barcodeKey(code)
    return items.filter(item => item.barcode && barcodeKey(item.barcode) === key)
  }
  function scanFromKeyboard(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    event.preventDefault()
    const input = event.currentTarget
    scanBarcode(input.value.trim(), 'scanner')
    input.value = ''
  }
  function find(event: FormEvent) {
    event.preventDefault()
    const code = sku.trim()
    if (!code) return
    const wanted = code.toUpperCase()
    const exactSku = items.find(value => value.sku === code) ?? items.find(value => value.sku.toUpperCase() === wanted)
    const matches = exactSku ? [] : scanMatches(code)
    const item = exactSku ?? (matches.length === 1 ? matches[0] : undefined)
    const row = matches.length > 1 ? undefined : item ? rows.find(value => Object.values(value.cells).includes(item)) : rows.find(value => value.key.toUpperCase() === wanted || value.key.toUpperCase().endsWith(`-${wanted}`))
    if (!row) {
      setScanFeedback({ message: barcodeNotFound, field: 'search' })
      return
    }
    chooseVariant((item ?? row.cells[row.sizes[0]]).sku)
  }
  function chooseVariant(target: string, sourceRows: StyleRow[] = rows, focus = true) {
    const index = sourceRows.findIndex(row => row.sizes.some(size => row.cells[size].sku === target))
    if (index === -1) return false
    setScanFeedback(); setSku(''); setSelected(sourceRows[index].key); setCollectionId(''); setShowCart(false)
    setBrowsePage(Math.floor(index / browsePageSize) + 1)
    if (focus) setFocusTarget({ sku: target })
    return true
  }
  function chooseSearchVariant(target: string, result: CatalogSearchPage) {
    setSelectionError('')
    const match = result.items.find(item => item.sku === target)
    const padOffer = items.find(item => item.sku === target)
    if (catalogue?.account.revision === result.accountRevision &&
        catalogue.account.buyingProfile?.revision === result.profileRevision &&
        catalogue.account.buyingProfile?.brandRevision === result.brandRevision &&
        catalogue.catalogSeason?.revision === result.catalogRevision && catalogue.bookEffectiveFrom === result.bookEffectiveFrom) {
      if ((result.observedAt <= catalogue.observedAt || match?.available === padOffer?.available) && chooseVariant(target)) return
    } else {
      setKept(new Set())
    }
    variantToLoad.current = target
    refreshStock()
  }
  const refreshStock = () => setRefresh(current => current + 1)
  // A cart from the preview replaces the pad's quantities; selling-unit lines continue in the selling-unit order.
  function apply(lines: CartLine[]) {
    if (lines.some(line => line.unit && line.unit !== items.find(item => item.sku === line.sku)?.unit)) { setUnitLines(lines); setUnitOrder(true); return }
    setQuantities(Object.fromEntries(lines.map(line => [line.sku, String(line.quantity)])))
    setAliases(Object.fromEntries(lines.filter(line => line.buyerSku).map(line => [line.sku, line.buyerSku!])))
    if (paged) { setCollectionId(''); setShowCart(lines.length > 0) }
  }
  function remove(row: StyleRow) {
    setQuantities(current => { const next = { ...current }; for (const size of row.sizes) delete next[row.cells[size].sku]; return next })
  }
  const draftTotal = hasTotal && draft && draftCurrency === currency && catalogue && Object.keys(changes).length ? total - draft.totalCents : 0

  if(unitDraft && draft) return <>{pickers}<UnitDraft key={draft.id} account={account} draft={draft} catalogue={catalogue} loading={loading} error={error || commandError} busy={busy} run={run} onNew={()=>onDraft('')} onPrepared={onPrepared} /></>

  if (splitCart && !offlineCart) return <>{pickers}<OrderReleasePad account={account} cart={splitCart} shipTos={shipTos} today={today} busy={busy} run={run}
    onBack={cart => { setSplitCart(undefined); if (cart !== splitCart) { setUnitOrder(false); apply(cart) } }}
    onConfirmed={() => { setSplitCart(undefined); setUnitOrder(false); setUnitLines(undefined); setQuantities({}); setAliases({}); onPrepared() }} /></>

  return <>
  {canPurchase && (queued.length > 0 || !online || offlineDrafts.error) && <section className="br-card br-stack" aria-label="Offline drafts">
    <h2>Offline drafts</h2>
    {!online && <p role="status">Offline. Save drafts on this device and Barrow will sync them when you reconnect.{draft && ' Select New order to write an offline draft.'}</p>}
    {offlineDrafts.error && <p role="alert">{offlineDrafts.error}</p>}
    {queued.length > 0 && <ul className="br-stack">{queued.map(entry => <li key={entry.payload.key}>
      <strong>{entry.payload.reference || `Draft from ${when(entry.writtenAt)}`}</strong>
      <p role="status">{entry.status === 'synced' ? `Synced as draft ${entry.orderId}` : entry.status === 'blocked' ? 'Needs review' : offlineDrafts.syncing === entry.payload.key ? 'Syncing…' : 'Queued'}</p>
      {entry.status === 'blocked' && <p>{entry.message}</p>}
      <div className="br-actions">
        {entry.status === 'blocked' && <button type="button" className="br-secondary" disabled={!online || busy} onClick={() => reviewOffline(entry.payload)}>Review draft</button>}
        {entry.status === 'synced' && <button type="button" className="br-secondary" disabled={!online || busy} onClick={() => { setReview(undefined); onDraft(entry.orderId) }}>Open synced draft</button>}
        {entry.status === 'synced' && <button type="button" className="br-quiet" onClick={() => offlineDrafts.dismiss(entry)}>Dismiss</button>}
      </div>
    </li>)}</ul>}
  </section>}
  <form noValidate className={`br-pad br-live-pad${problems.length ? ' br-pad-has-errors' : ''}`} onSubmit={event => void prepare(event)} aria-busy={loading || busy}>
    {account.buyingProfile&&<section aria-label="Buying seller and permissions"><h2>{account.buyingProfile.brandName}</h2><p>Seller: {account.buyingProfile.seller.legalName} · {account.buyingProfile.seller.address}</p><p>Profile: {account.buyingProfile.name} · {account.buyingProfile.currency} · {canPurchase?'Purchasing permitted':'Read only'} · Account owner: {account.value.name}</p></section>}
    {inactive && <Notice error>This account is {currentAccount.value.lifecycle === 'closed' ? 'closed' : 'on hold'}. Contact the supplier before placing a new order. Existing order history remains available in Orders.</Notice>}
    <div className="br-pad-head">
      <div className="br-pad-title">
        <h1>{currentAccount.value.name}{town(currentAccount.value) && <span className="br-pad-town"> · {town(currentAccount.value)}</span>}</h1>
        <div className="br-chips">
          <span className="br-chip">{money(minimum)} minimum · {terms(termsDays)}</span>
          {catalogue && <span className="br-chip">Pier stock {online ? '' : 'as of '}{clock(catalogue.observedAt)} <span className="br-check" aria-label="observed">✓</span> · {draftCount} {draftCount === 1 ? 'draft' : 'drafts'}</span>}
        </div>
      </div>
      {catalogue && items.length > 0 && <div className="br-pad-jumps">
        <a href={`#${prefix}-sizes`}>Edit quantities</a>
        {unsettled.length > 0 && <button type="button" className="br-quiet" disabled={busy} onClick={() => reviewPrice(unsettled[0])}>
          Review {unsettled.length === 1 ? 'price change' : `${unsettled.length} price changes`}
        </button>}
      </div>}
      <div className="br-pad-pickers">
        {supplier && <AccountPicker accounts={accounts} value={account.id} onChange={id => id && onAccount(id)} />}
        {pickers}
      </div>
      <div className="br-pad-find" role="search" aria-label="SKU or barcode lookup">
        <label className="br-sku">Scan or type SKU<input id={`${prefix}-sku`} aria-invalid={scanFeedback?.field === 'search' || undefined} aria-describedby={scanFeedback?.field === 'search' ? `${prefix}-sku-message` : undefined} value={sku} autoComplete="off" spellCheck={false} disabled={!catalogue}
          onChange={event => { setSku(event.target.value); setScanFeedback() }} onKeyDown={event => { if (event.key === 'Enter') find(event) }} /></label>
        {canScan && <label className="br-sku">Scan barcode to add<input key={draft?.id} ref={scannerInput} aria-invalid={scanFeedback?.field === 'scanner' || undefined} aria-describedby={scanFeedback?.field === 'scanner' ? `${prefix}-sku-message` : undefined}
          autoComplete="off" spellCheck={false} onChange={() => setScanFeedback()} onKeyDown={scanFromKeyboard} /></label>}
        {canScan && <BarcodeCamera key={draft?.id} onScan={scanBarcode} onClose={() => scannerInput.current?.focus()} />}
        {scanFeedback && <p id={`${prefix}-sku-message`} className="br-sku-message" role="status">{scanFeedback.message}</p>}
      </div>
      <div className="br-pad-delivery">
        <label className="br-pad-ref">Your purchase order / reference<input value={reference} maxLength={100} onChange={event => setReference(event.target.value)} disabled={busy} placeholder="Purchase order or reference" /></label>
        {(shipTos.length > 0 || shipToId) && <label>Ship to<select value={shipToId} onChange={event => setShipToId(event.target.value)} disabled={busy}><option value="">Default ship-to</option>{shipToId && !shipTos.some(location => location.id === shipToId) && <option value={shipToId}>Previously selected ship-to</option>}{shipTos.map(location => <option key={location.id} value={location.id}>{location.value.name} · {location.value.city}, {location.value.state}{location.isDefault ? ' (default)' : ''}</option>)}</select></label>}
        <label>Delivery location label<input value={deliveryLocation} maxLength={240} onChange={event => setDeliveryLocation(event.target.value)} disabled={busy} placeholder="Store or delivery location" /></label>
        <details className="br-details"><summary>Delivery dates & instructions</summary>
          <label>Requested delivery date (Eastern time)<input id={`${prefix}-requested`} aria-invalid={requestedDateProblem ? true : undefined} aria-describedby={requestedDateProblem ? `${prefix}-requested-error` : undefined} type="date" value={details.requestedDate} disabled={busy} onChange={event => setDetails(current => ({ ...current, requestedDate: event.target.value }))} /></label>{requestedDateProblem && <p id={`${prefix}-requested-error`} className="br-field-error">{requestedDateProblem}</p>}
          <label>Cancel if not shipped after (Eastern time)<input id={`${prefix}-cancel`} aria-invalid={dateProblem ? true : undefined} aria-describedby={dateProblem ? `${prefix}-cancel-error` : undefined} type="date" value={details.cancelAfter} min={details.requestedDate || undefined} disabled={busy} onChange={event => setDetails(current => ({ ...current, cancelAfter: event.target.value }))} /></label>{dateProblem && <p id={`${prefix}-cancel-error`} className="br-field-error">{dateProblem}</p>}
          <label>Instructions for the supplier<textarea value={details.instructions} maxLength={1000} disabled={busy} onChange={event => setDetails(current => ({ ...current, instructions: event.target.value }))} /></label>
        </details>
      </div>
      {catalogue?.catalogSeason && <p>Seasonal assortment · {catalogue.catalogSeason.name}</p>}
      {Boolean(catalogue?.storefront?.collections.length) && <section className="br-collection-filter" aria-label="Browse collections"><label>Collection<select aria-label="Collection" value={collection?.id ?? ''} onChange={event=>{setCollectionId(event.target.value);setBrowsePage(1);setShowCart(false)}}><option value="">All approved products</option>{catalogue!.storefront!.collections.map(value=><option key={value.id} value={value.id}>{value.name}</option>)}</select></label>{collection && chosen.some(item=>!collection.skus.includes(item.sku)) && <p role="status">Your cart includes products from another collection. All selected quantities are retained. <button type="button" className="br-secondary" onClick={()=>{setCollectionId('');setShowCart(paged)}}>Show the whole cart</button></p>}</section>}
      {!offlineCart && catalogue && !supplier && canPurchase && !inactive && <CatalogSearch key={`${account.id}:${account.buyingProfile?.id ?? ''}:${account.revision}`} accountId={account.id} profileId={account.buyingProfile?.id} priceDisplay={priceDisplay} busy={loading || busy} onChoose={chooseSearchVariant} />}
      {selectionError && <Notice error>{selectionError}</Notice>}
    </div>
    {offlineRep && catalogue && !inactive && <div className="br-pad-status"><OfflineDownload key={JSON.stringify([account.id, account.buyingProfile?.id])} accountId={account.id} profileId={account.buyingProfile?.id} /></div>}
    <div className="br-cart-bar">
      {catalogue && items.length > 0 && (
        <div className="br-pad-foot" role="status" aria-live="polite">
          <p className="br-pad-total">{hasTotal
            ? <><span className="br-sr-only">Order total: </span>{units} {units === 1 ? 'unit' : 'units'} · {money(total)}</>
            : 'Check quantities for a total'}</p>
          {hasTotal && chosen.length > 0 && (belowMinimum
            ? <span className="br-pill br-pill-warn">Add {money(minimum - total)} to meet {money(minimum)} minimum</span>
            : <span className="br-pill br-pill-good"><span className="br-pill-check" aria-hidden="true">✓</span>Min {money(minimum)} met</span>)}
          <span className="br-pad-terms"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="2.5" /><path d="M3.5 10h17M8 3v4M16 3v4" /></svg>{terms(termsDays)} from approval</span>
          {draftTotal !== 0 && <span className="br-hand">{`${draftTotal > 0 ? '+' : '−'}${money(Math.abs(draftTotal))} since draft`}</span>}
        </div>
      )}
      <div className="br-pad-send" id={`${prefix}-actions`} tabIndex={-1}>
        {!offlineCart && catalogue && catalogue.items.length > 0 && <button type="button" className="br-secondary" disabled={busy || loading || inactive} onClick={() => setImporting(true)}>Paste or upload CSV</button>}
        {!offlineCart && catalogue && catalogue.items.length > 0 && <button type="button" className="br-secondary" disabled={busy || loading || inactive} onClick={() => setListing(true)}>Saved lists</button>}
        {!offlineCart && catalogue && catalogue.items.length > 0 && <button type="button" className="br-secondary" disabled={!canPurchase || busy || loading || inactive || !chosen.length || invalid} onClick={() => void requestQuote()}>Request quote</button>}
        {!offlineCart && canPurchase && catalogue?.items.some(item=>item.units?.length) && <button type="button" className="br-secondary" disabled={busy || loading || inactive || cannotCarry} onClick={()=>{setUnitLines(padCart);setUnitOrder(true)}}>Order by selling unit</button>}
        {!offlineCart && !supplier && canPurchase && !draft && shipTos.length > 0 && <button type="button" className="br-secondary" disabled={busy || loading || inactive || invalid || Boolean(pricingProblem)} onClick={() => setSplitCart(padCart)}>{chosen.length ? 'Split cart into releases' : 'Multi-delivery order form'}</button>}
        <button disabled={!canPurchase || busy || loading || !catalogue || inactive || unitDraft || offlineCart && (!catalogue.offline || Boolean(draft) || missingOffline.length > 0 || Boolean(review) && !online)}>
          {review ? 'Sync reviewed draft' : !online ? 'Save offline draft' : busy ? 'Preparing…' : 'Prepare draft'}
        </button>
        {hint && <p className="br-quiet-text">{hint}</p>}
        {corrections.length > 0 && <div className="br-actions">{corrections.map(({ sku, value }) => <button key={`${sku}-${value}`} type="button" className="br-secondary" disabled={busy} onClick={() => {
          setQuantities(current => ({ ...current, [sku]: value }))
          if (paged && !cells.current.has(sku)) chooseVariant(sku)
          else cells.current.get(sku)?.focus()
        }}>Use {value} for {sku}</button>)}</div>}
      </div>
    </div>
    {queueError && <p className="br-pad-status" role="alert">{queueError}</p>}
    {review && <section className="br-pad-status br-card br-stack" aria-label="Review offline draft">
      <h2>Review offline draft{review.reference && ` · ${review.reference}`}</h2>
      {missingOffline.map(({ previous: { sku } }) => <p key={sku}>{sku} is no longer offered. <button type="button" className="br-secondary"
        onClick={() => setQuantities(current => ({ ...current, [sku]: '' }))}>Remove {sku}</button></p>)}
      {reviewedOffers.map(({ previous, current }) => current && (previous.itemId !== current.itemId || previous.unit !== current.unit) &&
        <p key={previous.sku}>{previous.sku} now refers to {current.name}, sold by {current.unit}. The saved selling unit was {previous.unit}. Verify the product and quantity before syncing.</p>)}
      {review.termsDays !== undefined && catalogue?.offline && review.termsDays !== catalogue.offline.termsDays &&
        <p>Saved terms {terms(review.termsDays)} · Current terms {terms(catalogue.offline.termsDays)}</p>}
      {catalogPrices.map(current => {
        const previous = review.prices.find(line => line.sku === current.sku)
        return previous && (previous.lineCents !== current.lineCents || review.currency !== currency)
          ? <p key={current.sku}>{current.sku} · Saved line total {formatMoney(previous.lineCents, review.currency as Catalogue['currency'])} · Reviewed line total {money(current.lineCents)}</p>
          : null
      })}
      <p>Check current quantities, prices and credit. Syncing the revision saves a draft for the buyer to review.</p>
      <button type="button" className="br-secondary" onClick={() => { setReview(undefined); setQueueError(''); setQuantities({}); setAliases({}); setReference(''); setDeliveryLocation(''); setShipToId(''); setDetails({ requestedDate: '', cancelAfter: '', instructions: '' }) }}>Close review</button>
    </section>}
    <ErrorSummary className="br-pad-errors" problems={problems} attempt={validationAttempt} />
    {loading && <p role="status" className="br-pad-status br-card">Fetching live stock and agreed prices from Pier…</p>}
    {error && <div className="br-pad-status"><Notice error><strong>Catalog unavailable</strong><p>{error}</p><p>Load the account catalog before writing a draft.</p><div><button type="button" className="br-secondary" onClick={refreshStock} disabled={busy || !online}>Refresh stock</button></div></Notice></div>}
    {catalogue && items.length === 0 && <div className="br-pad-status">{catalogue.catalogSeason
      ? <Empty title="No products in this assortment">There are no products in the current assortment with prices in this trade account’s price book.</Empty>
      : <Empty title="No agreed products yet">Your supplier needs to add agreed SKU prices to this trade account before you can order.</Empty>}</div>}
    {catalogue && items.length > 0 && <>

      <StyleCard row={shown} priceDisplay={priceDisplay} observedAt={catalogue.observedAt} />
      <section tabIndex={-1} id={`${prefix}-sizes`} className="br-matrix-card br-card" aria-label="Size matrix">
        {missing.length > 0 && <Notice>{missing.map(line => line.sku).join(', ')} {missing.length === 1 ? 'is' : 'are'} no longer offered {catalogue.catalogSeason ? 'in the current assortment' : 'on this account’s price list'} and {missing.length === 1 ? 'was' : 'were'} left out.</Notice>}
        {paged && <nav className="br-actions br-pad-pages" aria-label="Size matrix pages">
          {!showCart && <><button type="button" className="br-secondary" aria-disabled={page <= 1} onClick={() => { if (page > 1) setBrowsePage(page - 1) }}>Previous styles</button>
            <span role="status">Page {page} of {pageCount}</span>
            <button type="button" className="br-secondary" aria-disabled={page >= pageCount} onClick={() => { if (page < pageCount) setBrowsePage(page + 1) }}>Next styles</button></>}
          {(showCart || chosen.length > 0 || invalid) && <button type="button" className="br-secondary" onClick={() => setShowCart(!showCart)}>{showCart ? 'Browse styles' : 'Review cart'}</button>}
        </nav>}
        {paged && showCart && !cartRows.length && <p>Your cart is empty.</p>}
        <StyleMatrix priceDisplay={priceDisplay} orderQuantityProblem={orderQuantityProblem} prefix={prefix} rows={visibleRows} columns={columns} quantities={quantities} busy={busy} selected={shown?.key ?? ''} customer={currentAccount.value.name} pricingReasons={pricingReasons} lineCents={Object.fromEntries(lineTotals.map(line=>[line.sku,line.lineCents]))} changes={changes} kept={kept} writtenAt={draft?.preparedAt} cells={cells}
          onQuantity={(key, value) => setQuantities(current => ({ ...current, [key]: value }))} onSelect={setSelected} onKeep={key => setKept(current => new Set(current).add(key))} onRemove={remove} />
        <a className="br-back-to-cart" href={`#${prefix}-actions`}>Back to draft actions ↑</a>
        <p className="br-quiet-text br-matrix-foot">{canPurchase?'Preparing creates a draft for review. Submit it from Orders when you are ready.':'Your approver rights allow company review in Orders; preparing purchases requires purchaser rights.'}<button type="button" className="br-quiet" onClick={refreshStock} disabled={loading || busy || !online}>Refresh stock</button></p>
      </section>
    </>}
    {unitOrder && catalogue && catalogue.items.length>0 && <UnitOrder catalogue={catalogue} draft={draft} initial={unitLines} details={orderDetails} run={run} busy={busy} error={commandError} onClose={()=>setUnitOrder(false)} onPrepared={onPrepared} onSplit={!supplier && !draft && shipTos.length > 0 ? lines => { setUnitLines(lines); setSplitCart(lines) } : undefined} />}
    {(importing || fromList) && catalogue && <CartImport profileId={account.buyingProfile?.id} accountId={account.id} cart={padCart} list={fromList} onApply={apply} onClose={() => { setImporting(false); setFromList(undefined) }} />}
    {listing && catalogue && <SavedLists accountId={account.id} cart={padCart} onAdd={list => { setListing(false); setFromList(list) }} onClose={() => setListing(false)} />}
  </form>
  </>
}
