import { useRef, useState, type FormEvent } from 'react'
import type { Location } from '../locations'
import type { ReleaseReview } from '../order-releases'
import type { DeliveryOption } from '../shipping-rules'
import { formatMicro, quantityMicro } from '../units'
import { request, errorMessage } from './api'
import type { CartLine } from './cart-import'
import { Notice } from './primitives'
import { OrderTerms, type TermsChoice } from './sales-terms'
import { day, money, type Account, type RunCommand } from './types'

const newRelease = () => ({ id: crypto.randomUUID(), shipToId: '', requestedDate: '', cancelAfter: '', reference: '', quantities: {} as Record<string, string> })
type Release = ReturnType<typeof newRelease>
const lineKey = ({ sku, unit }: { sku: string; unit?: string }) => JSON.stringify([sku, unit])
const lineLabel = ({ sku, unit }: { sku: string; unit?: string }) => unit ? `${sku} (${unit})` : sku
const allocated = (value?: string) => {
 if (!value || Number(value) === 0) return 0n
 try { return quantityMicro(value) } catch { return null }
}

export function OrderReleasePad({ account, cart, shipTos, today, busy, run, onBack, onConfirmed }: {
 account: Account; cart: CartLine[]; shipTos: Location[]; today: string; busy: boolean; run: RunCommand
 onBack: () => void; onConfirmed: () => void
}) {
 const [releases, setReleases] = useState(() => [newRelease(), newRelease()])
 const [review, setReview] = useState<ReleaseReview>()
 const [shipping, setShipping] = useState<Record<number, { option: DeliveryOption; ownCarrierAccount: string }>>({})
 const [terms, setTerms] = useState<TermsChoice>()
 const [error, setError] = useState('')
 const [loading, setLoading] = useState(false)
 const [saved, setSaved] = useState(false)
 const key = useRef<string>('')

 const requestBody = {
  accountId: account.id, profileId: account.buyingProfile?.id,
  cart, releases: releases.map(({ id, quantities, ...details }) => ({
   ...details, lines: cart.flatMap(({ sku, unit }) => {
    const quantity = quantities[lineKey({ sku, unit })]
    return allocated(quantity) ? [{ sku, unit, quantity }] : []
   }),
  })),
 }
 const update = (id: string, change: Partial<Release>) => setReleases(current => current.map(release => release.id === id ? { ...release, ...change } : release))
 const remaining = cart.map(line => {
  const amounts = releases.map(release => allocated(release.quantities[lineKey(line)]))
  return { ...line, balance: amounts.includes(null) ? null : quantityMicro(line.quantity) - amounts.reduce<bigint>((sum, amount) => sum + (amount ?? 0n), 0n) }
 })
 const deliveries = review?.releases.map((_, index) => shipping[index] ? { ...shipping[index].option, ownCarrierAccount: shipping[index].ownCarrierAccount } : null)
 const notReady = review?.releases.some((release, index) => {
  const selection = shipping[index]
  return release.merchandiseCents < release.minimumCents || (release.shipping.required &&
   (!selection || selection.option.approvalRequired || (selection.option.kind === 'own-carrier' && !selection.ownCarrierAccount.trim())))
 })

 async function preview(event: FormEvent) {
  event.preventDefault()
  setError(''); setLoading(true)
  try {
   const { result } = await request<{ result: ReleaseReview }>('/api/barrow/commands', { type: 'order.release-preview', payload: requestBody })
   key.current = crypto.randomUUID()
   setShipping({}); setReview(result)
  } catch (cause) { setError(errorMessage(cause)) }
  finally { setLoading(false) }
 }
 async function confirm() {
  if (!review || notReady || !terms || (terms.required && !terms.payload)) return
  if (await run('order.release-confirm', { ...requestBody, key: key.current, fingerprint: review.fingerprint, deliveries, termsAcceptance: terms.payload, acknowledged: true }, () => setSaved(true))) onConfirmed()
 }

 return <section className="br-card br-stack" aria-label="Split cart into releases" aria-busy={busy || loading}>
  <h1>{review ? 'Review release group' : 'Split cart into releases'}</h1>
  <p>{account.value.name}{account.buyingProfile && ` · ${account.buyingProfile.seller.legalName} · ${account.buyingProfile.currency}`}</p>
  {error && <Notice error>{error}</Notice>}
  {!review ? <form className="br-stack" onSubmit={event => void preview(event)}>
   <p>Assign every cart unit to a ship-to and delivery window.</p>
   {releases.map((release, index) => <fieldset key={release.id} className="br-card br-stack" disabled={loading || busy}>
    <legend>Release {index + 1}</legend>
    <div className="br-form-grid">
     <label>Ship to<select required value={release.shipToId} onChange={event => update(release.id, { shipToId: event.target.value })}><option value="">Choose a ship-to</option>{shipTos.map(location => <option key={location.id} value={location.id}>{location.value.name}</option>)}</select></label>
     <label>Purchase order / reference<input required maxLength={100} value={release.reference} onChange={event => update(release.id, { reference: event.target.value })} /></label>
     <label>Requested delivery date (Eastern time)<input type="date" required min={today} value={release.requestedDate} onChange={event => update(release.id, { requestedDate: event.target.value })} /></label>
     <label>Cancel after date (Eastern time)<input type="date" required min={release.requestedDate || today} value={release.cancelAfter} onChange={event => update(release.id, { cancelAfter: event.target.value })} /></label>
    </div>
    <div className="br-form-grid">{cart.map(line => <label key={lineKey(line)}>{lineLabel(line)} quantity (of {line.quantity})<input type="number" min={0} max={line.quantity} step={line.unit ? '0.000001' : 1} value={release.quantities[lineKey(line)] ?? ''} onChange={event => update(release.id, { quantities: { ...release.quantities, [lineKey(line)]: event.target.value } })} /></label>)}</div>
    {releases.length > 2 && <button className="br-secondary" type="button" onClick={() => setReleases(current => current.filter(item => item.id !== release.id))}>Remove release {index + 1}</button>}
   </fieldset>)}
   <div role="status">{remaining.filter(line => line.balance !== 0n).map(line => <p key={lineKey(line)}>{lineLabel(line)} · {line.balance === null ? 'Enter a quantity with at most six decimal places.' : line.balance > 0n ? `${formatMicro(line.balance)} left to allocate` : `${formatMicro(-line.balance)} overallocated`}</p>)}</div>
   <div className="br-actions">
    <button className="br-secondary" type="button" disabled={loading || busy} onClick={onBack}>Back to cart</button>
    <button className="br-secondary" type="button" disabled={loading || busy || releases.length >= 8} onClick={() => setReleases(current => [...current, newRelease()])}>Add release</button>
    <button disabled={loading || busy || remaining.some(line => line.balance !== 0n)}>Review releases</button>
   </div>
  </form> : <>
   {review.releases.map((release, index) => {
    const selection = shipping[index]
    const ship = release.shipTo
    return <fieldset key={releases[index].id} className="br-card br-stack" disabled={busy || saved}>
     <legend>Release {index + 1} · {ship.name}</legend>
     <p>{[ship.line1, ship.line2, ship.city, `${ship.state} ${ship.zip}`].filter(Boolean).join(', ')}</p>
     <p>PO {release.reference} · Requested {day(release.requestedDate)} · Cancel after {day(release.cancelAfter)}</p>
     <ul>{release.lines.map(line => <li key={lineKey(line)}>{lineLabel(line)} × {line.quantity} · {money(line.lineCents ?? 0, review.currency)}</li>)}</ul>
     <p>Merchandise {money(release.merchandiseCents, review.currency)} · {money(release.minimumCents, review.currency)} minimum {release.merchandiseCents >= release.minimumCents ? 'met' : 'unmet'}</p>
     {release.shipping.required ? <label>Freight<select value={selection?.option.fingerprint ?? ''} onChange={event => {
      const option = release.shipping.options.find(option => option.fingerprint === event.target.value)
      setShipping(current => { const next = { ...current }; if (option) next[index] = { option, ownCarrierAccount: '' }; else delete next[index]; return next })
     }}><option value="">{release.shipping.options.length ? 'Choose a freight option' : 'No eligible freight options'}</option>{release.shipping.options.map(option => <option key={option.fingerprint} value={option.fingerprint} disabled={option.approvalRequired}>{option.name}{option.warehouse && ` · ${option.warehouse}`} · {option.totalCents === null ? 'Supplier quote needed' : money(option.totalCents, review.currency)} · {day(option.windowStart)}–{day(option.windowEnd)}</option>)}</select></label> : <p>Freight rates are not configured. No freight charge is recorded.</p>}
     {selection?.option.kind === 'own-carrier' && <label>Your carrier account reference<input value={selection.ownCarrierAccount} maxLength={100} onChange={event => setShipping({ ...shipping, [index]: { ...selection, ownCarrierAccount: event.target.value } })} /></label>}
     <p>Tax has not been calculated{ship.jurisdiction && ` (${ship.jurisdiction})`}.</p>
     <p>Total {money(release.merchandiseCents + (selection?.option.totalCents ?? 0), review.currency)}</p>
    </fieldset>
   })}
   {!saved && <OrderTerms accountId={account.id} profileId={account.buyingProfile?.id} supplier={false} onChange={setTerms} />}
   <div className="br-actions">
    {saved ? <button className="br-secondary" type="button" disabled={busy} onClick={onConfirmed}>Review saved releases in Orders</button> : <button className="br-secondary" type="button" disabled={busy} onClick={() => { setReview(undefined); setTerms(undefined) }}>Edit allocation</button>}
    <button type="button" disabled={busy || notReady || !terms || Boolean(terms.required && !terms.payload)} onClick={() => void confirm()}>{saved ? 'Retry remaining release submissions' : 'Confirm releases for review'}</button>
   </div>
  </>}
 </section>
}
