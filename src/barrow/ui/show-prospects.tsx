import { useEffect, useState, type FormEvent } from 'react'
import { documentLimit, readDocument } from '../documents'
import type { ShowAssortment } from '../show-assortments'
import { usAddress } from '../us-address'
import { applicationFile } from './application-files'
import { errorMessage, request } from './api'
import { Notice } from './primitives'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const newOffer = () => ({ sku: '', unitCents: '', minQty: '1' })

function ShowAssortmentEditor({ show, onPublish }: { show: ShowAssortment | null; onPublish: (show: ShowAssortment) => void }) {
  const [name, setName] = useState(show?.name ?? '')
  const [offers, setOffers] = useState(() => show?.offers.map(offer => ({sku: offer.sku, unitCents: String(offer.unitCents), minQty: String(offer.minQty)})) ?? [newOffer()])
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const payload = { name, offers: offers.map(offer => ({sku: offer.sku, unitCents: Number(offer.unitCents), minQty: Number(offer.minQty)})) }
      const { result } = await request<{result: ShowAssortment}>('/api/barrow/commands', { type: 'show.publish', payload })
      onPublish(result)
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }
  return <details className="br-details"><summary>Manage show assortment</summary>
    <form className="br-stack" aria-label="Publish show assortment" onSubmit={event => void publish(event)}>
      {error && <Notice error>{error}</Notice>}
      <label>Show name<input required maxLength={90} value={name} onChange={event => setName(event.target.value)} /></label>
      {offers.map((offer, index) => <div className="br-form-grid" key={index}>
        {(['sku', 'unitCents', 'minQty'] as const).map(key => <label key={key}>{key === 'sku' ? 'Show item SKU' : key === 'unitCents' ? 'Show price in USD cents' : 'Show minimum quantity'}
          <input required type={key === 'sku' ? 'text' : 'number'} maxLength={key === 'sku' ? 100 : undefined} min={key === 'minQty' ? 1 : 0} max={key === 'minQty' ? 1000000 : 1000000000} value={offer[key]} onChange={event => setOffers(rows => rows.map((row, i) => i === index ? {...row, [key]: event.target.value} : row))} />
        </label>)}
        {offers.length > 1 && <button type="button" className="br-secondary" onClick={() => setOffers(rows => rows.filter((_, i) => i !== index))}>Remove show item {index + 1}</button>}
      </div>)}
      <div className="br-actions">
        <button type="button" className="br-secondary" disabled={offers.length >= 100} onClick={() => setOffers(rows => [...rows, newOffer()])}>Add show item</button>
        <button disabled={busy}>Publish show assortment</button>
      </div>
    </form>
  </details>
}

type Capture = {
  captureId: string; capturedBy: string; showRevision: string; name: string; contactName: string; email: string; phone: string
  annualVolumeUsd: number; ein: string; noEin: boolean; consent: boolean
  locations: {name: string; line1: string; line2: string; city: string; state: string; zip: string}[]
  document: Awaited<ReturnType<typeof applicationFile>>; lines: {sku: string; quantity: number}[]
}
type Queued = { payload: Capture; error?: string }
type BasketLine = {sku: string; quantity: string}
const newLine = () => ({sku: '', quantity: '1'})

export function WalkUpProspects({ actorId, canPublish }: { actorId: string; canPublish: boolean }) {
  const [show, setShow] = useState<ShowAssortment | null>(null)
  const [loaded, setLoaded] = useState(false), [loadError, setLoadError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [online, setOnline] = useState(true)
  // Keep files and contact details in this signed-in tab's memory until synced.
  const [queue, setQueue] = useState<Queued[]>([])
  const [message, setMessage] = useState('')
  const [mailIssues, setMailIssues] = useState<{id: string; name: string; status: string}[]>([])
  const hasQueued = queue.length > 0

  useEffect(() => {
    if (!hasQueued) return
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [hasQueued])

  useEffect(() => {
    function connected() {
      setOnline(true)
      setQueue(rows => rows.map(row => ({payload: row.payload})))
    }
    function disconnected() { setOnline(false) }
    setOnline(navigator.onLine)
    window.addEventListener('online', connected)
    window.addEventListener('offline', disconnected)
    return () => {
      window.removeEventListener('online', connected)
      window.removeEventListener('offline', disconnected)
    }
  }, [])
  useEffect(() => {
    let live = true
    void request<{show: ShowAssortment | null}>('/api/barrow/show-assortment').then(({show}) => {
      if (!live) return
      setShow(show)
      setLoaded(true)
      setLoadError('')
    }).catch(cause => { if (live) setLoadError(errorMessage(cause)) })
    return () => { live = false }
  }, [refresh])

  const next = queue.find(row => !row.error)?.payload
  useEffect(() => {
    if (!online || !next) return
    let live = true
    void request<{result: {id: string; delivery: {status: string}}}>('/api/barrow/commands', { type: 'visit.prospect', payload: next }).then(({result}) => {
      if (!live) return
      setQueue(rows => rows.filter(row => row.payload.captureId !== next.captureId))
      const status = result.delivery.status
      if (['failed', 'rejected', 'uncertain', 'not configured', 'rate_limited'].includes(status)) {
        setMailIssues(issues => [...issues, {id:result.id, name:next.name, status}])
        setMessage(`${next.name} synced. Verification mail needs attention.`)
      } else {
        setMessage(status === 'verified' ? `${next.name} already verified their email.` : `${next.name} synced for email verification.`)
      }
    }).catch(cause => {
      if (live) setQueue(rows => rows.map(row => row.payload.captureId === next.captureId ? {...row, error: errorMessage(cause)} : row))
    })
    return () => { live = false }
  }, [online, next])

  return <section className="br-card br-stack" aria-label="Walk-up prospects">
    <h2>Walk-up prospects</h2>
    {loadError && <Notice error>{loadError}</Notice>}
    {(!canPublish || loadError) && online && <div className="br-actions"><button type="button" className="br-secondary" onClick={() => setRefresh(value => value + 1)}>Load latest show assortment</button></div>}
    {canPublish && loaded && <ShowAssortmentEditor key={show?.revision} show={show} onPublish={result => { setShow(result); setMessage(`Published ${result.name}.`) }} />}
    {show ? <>
      <p><strong>{show.name}</strong> · {online ? 'Show assortment ready' : 'Offline · show assortment loaded'}</p>
      <p>Keep this signed-in tab open until queued prospects sync. Each prospect verifies their email before staff review.</p>
      <ProspectForm key={show.revision} show={show} actorId={actorId} onQueue={payload => {
        setQueue(rows => [...rows, {payload}])
        setMessage(`${payload.name} queued for verification on reconnect.`)
      }} />
    </> : <p>{loaded ? 'Publish a show assortment to start capturing prospects.' : 'Open this tab online to load the show assortment.'}</p>}
    {message && <p role="status">{message}</p>}
    {!!mailIssues.length && <ul aria-label="Verification mail issues">{mailIssues.map(({id, name, status}) => <li key={id}>
      {name} · Verification mail {status}. Share the <a href={`/apply?application=${encodeURIComponent(id)}`}>verification page</a> so the prospect can request a fresh code with their original email.
    </li>)}</ul>}
    {hasQueued && <ul aria-label="Queued prospects">{queue.map(({payload, error}) => <li key={payload.captureId}>
      {payload.name} · {error ?? (online && next === payload ? 'Syncing' : 'Waiting to sync')}
      {error && <div className="br-actions">
        <button type="button" disabled={!online} onClick={() => setQueue(rows => rows.map(row => row.payload === payload ? {payload} : row))}>Retry sync</button>
        <button type="button" className="br-secondary" onClick={() => setQueue(rows => rows.filter(row => row.payload !== payload))}>Remove from this tab</button>
      </div>}
    </li>)}</ul>}
  </section>
}

function ProspectForm({ show, actorId, onQueue }: { show: ShowAssortment; actorId: string; onQueue: (payload: Capture) => void }) {
  const [lines, setLines] = useState<BasketLine[]>([newLine()])
  const [addresses, setAddresses] = useState([0])
  const [nextAddress, setNextAddress] = useState(1)
  const [noEin, setNoEin] = useState(false), [saving, setSaving] = useState(false), [error, setError] = useState('')
  const basket = lines.map(line => ({...line, offer: show.offers.find(offer => offer.sku === line.sku)}))
  const total = basket.reduce((sum, line) => sum + (line.offer && Number.isSafeInteger(Number(line.quantity)) ? line.offer.unitCents * Number(line.quantity) : 0), 0)
  function edit(index: number, change: Partial<BasketLine>) {
    setLines(current => current.map((line, i) => i === index ? {...line, ...change} : line))
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget, data = new FormData(form)
    const read = (name: string) => String(data.get(name) ?? '').trim()
    const photo = data.get('photo')
    setError('')
    if (!(photo instanceof File) || !photo.size || photo.size > documentLimit) {
      setError('Attach a PNG or JPEG resale certificate photo up to 1 MB.')
      return
    }
    if (!Number.isSafeInteger(total)) {
      setError('The basket total is outside the supported exact-cent range.')
      return
    }
    if (new Set(lines.map(line => line.sku)).size !== lines.length) {
      setError('Choose each show item once and enter its total quantity.')
      return
    }
    setSaving(true)
    try {
      const locations = addresses.map(id => ({
        name: read(`location-${id}`), line1: read(`line1-${id}`), line2: read(`line2-${id}`), city: read(`city-${id}`),
        ...usAddress(read(`state-${id}`), read(`zip-${id}`)),
      }))
      const document = await applicationFile(photo)
      if ((await readDocument(document, 'A resale certificate photo', 'resale certificate photo')).type === 'application/pdf')
        throw new Error('Attach a PNG or JPEG resale certificate photo.')
      onQueue({
        captureId: crypto.randomUUID(), capturedBy: actorId, showRevision: show.revision,
        name: read('name'), contactName: read('contactName'), email: read('email'), phone: read('phone'),
        annualVolumeUsd: Number(read('annualVolumeUsd')), ein: read('ein'), noEin, consent: data.has('consent'),
        locations, document,
        lines: lines.map(({sku, quantity}) => ({sku, quantity: Number(quantity)})),
      })
      form.reset()
      setLines([newLine()])
      setAddresses([0])
      setNextAddress(1)
      setNoEin(false)
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setSaving(false) }
  }
  return <form className="br-stack" aria-label="Capture walk-up prospect" onSubmit={event => void save(event)}>
    {error && <Notice error>{error}</Notice>}
    <div className="br-form-grid">
      <label>Company legal name<input name="name" maxLength={160} required /></label>
      <label>Contact name<input name="contactName" maxLength={120} required /></label>
      <label>Contact email<input name="email" type="email" maxLength={200} required /></label>
      <label>Contact phone<input name="phone" type="tel" maxLength={40} required /></label>
      <label>EIN (XX-XXXXXXX)<input name="ein" pattern="[0-9]{2}-[0-9]{7}" disabled={noEin} required={!noEin} /></label>
      <label><input type="checkbox" checked={noEin} onChange={event => setNoEin(event.target.checked)} /> No EIN (sole proprietor)</label>
      <label>Expected annual volume in whole USD<input name="annualVolumeUsd" type="number" min={0} max={1000000000} required /></label>
    </div>
    <fieldset className="br-stack"><legend>Requested ship-to addresses</legend>
      {addresses.map((id, index) => <div className="br-form-grid" key={id}>
        <label>Location name<input name={`location-${id}`} maxLength={120} required /></label>
        <label>Address line 1<input name={`line1-${id}`} maxLength={120} required /></label>
        <label>Address line 2 (optional)<input name={`line2-${id}`} maxLength={120} /></label>
        <label>City<input name={`city-${id}`} maxLength={80} required /></label>
        <label>US state<input name={`state-${id}`} maxLength={2} required /></label>
        <label>ZIP code<input name={`zip-${id}`} maxLength={10} required /></label>
        {addresses.length > 1 && <button type="button" className="br-secondary" onClick={() => setAddresses(current => current.filter(value => value !== id))}>Remove address {index + 1}</button>}
      </div>)}
      <div className="br-actions"><button type="button" className="br-secondary" disabled={addresses.length >= 20} onClick={() => {
        setAddresses(current => [...current, nextAddress])
        setNextAddress(value => value + 1)
      }}>Add requested address</button></div>
    </fieldset>
    <label>Private resale certificate photo<input name="photo" type="file" accept="image/png,image/jpeg" capture="environment" required /></label>
    <fieldset className="br-stack"><legend>Prospect basket</legend>
      {basket.map(({sku, quantity, offer}, index) => <div className="br-form-grid" key={index}>
        <label>Show item<select aria-label={`Show basket item ${index + 1}`} value={sku} required onChange={event => edit(index, {sku: event.target.value, quantity: String(show.offers.find(offer => offer.sku === event.target.value)?.minQty ?? 1)})}>
          <option value="">Choose a show item</option>{show.offers.map(offer => <option key={offer.sku} value={offer.sku}>{offer.name} ({offer.sku}) · {usd.format(offer.unitCents / 100)}</option>)}
        </select></label>
        <label>Quantity<input aria-label={`Show basket quantity ${index + 1}`} type="number" min={offer?.minQty ?? 1} max={1000000} value={quantity} required onChange={event => edit(index, {quantity: event.target.value})} /></label>
        {lines.length > 1 && <button type="button" className="br-secondary" onClick={() => setLines(current => current.filter((_, i) => i !== index))}>Remove basket line {index + 1}</button>}
      </div>)}
      <div className="br-actions"><button type="button" className="br-secondary" disabled={lines.length >= Math.min(20, show.offers.length)} onClick={() => setLines(current => [...current, newLine()])}>Add show basket line</button></div>
      <p>Basket subtotal <strong>{usd.format(total / 100)}</strong></p>
    </fieldset>
    <label><input name="consent" type="checkbox" required /> The prospect consents to the supplier reviewing their details and certificate.</label>
    <div className="br-actions"><button disabled={saving}>Save walk-up prospect</button></div>
  </form>
}
