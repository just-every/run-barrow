import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { Location } from '../locations'
import type { ResaleCertificate, ResaleCoverage } from '../resale-certificates'
import { errorMessage, request } from './api'
import type { RunCommand } from './types'

export type CertificateRenewal = { accountId: string; certificateId: string }
const blank = { reference: '', state: '', effectiveOn: '', expiresOn: '', shipToIds: [] as string[] }

function CertificateReview({ accountId, certificate, busy, run }: { accountId: string; certificate: ResaleCertificate; busy: boolean; run: RunCommand }) {
 return <details>
  <summary>Review certificate</summary>
  <form className="br-stack" onSubmit={event => {
   event.preventDefault()
   const fields = new FormData(event.currentTarget)
   void run('resale-certificate.review', { accountId, id: certificate.id, revision: certificate.revision, decision: fields.get('decision'), reason: fields.get('reason') })
  }}>
   <label>Decision<select name="decision" required defaultValue="" disabled={busy}><option value="" disabled>Choose a decision</option><option value="approved">Approve</option><option value="declined">Decline</option></select></label>
   <label>Review reason (visible to the buyer)<textarea name="reason" required maxLength={500} disabled={busy} /></label>
   <div className="br-actions"><button disabled={busy}>Record review</button></div>
  </form>
 </details>
}

export function ResaleCertificateRegister({ accountId, locations, canReview, renewal, busy, run, version }: {
 accountId: string; locations: Location[]; canReview: boolean; renewal?: CertificateRenewal; busy: boolean; run: RunCommand; version: unknown
}) {
 const [register, setRegister] = useState<{ certificates: ResaleCertificate[]; asOf: string } | null>(null)
 const [error, setError] = useState('')
 const [form, setForm] = useState(blank)
 const [renewing, setRenewing] = useState(false)
 const openedRenewal = useRef<CertificateRenewal>(undefined)
 const effectiveInput = useRef<HTMLInputElement>(null)
 const shipTos = locations.filter(location => location.accountId === accountId && location.kind === 'ship-to' && !location.archived)
 const canRegister = !canReview && shipTos.length > 0
 useEffect(() => {
  let current = true
  setError('')
  void request<NonNullable<typeof register>>(`/api/barrow/resale-certificates?${new URLSearchParams({ accountId })}`)
   .then(value => { if (current) setRegister(value) })
   .catch(cause => { if (current) { setRegister(null); setError(errorMessage(cause)) } })
  return () => { current = false }
 }, [accountId, version])
 useEffect(() => {
  if (!canRegister || !register || !renewal || renewal.accountId !== accountId || renewal === openedRenewal.current) return
  openedRenewal.current = renewal
  const prior = register.certificates.find(value => value.id === renewal.certificateId)
  if (!prior) {
   setError('This certificate is no longer in the register. Enter its replacement details to register again.')
   return
  }
  setForm({ ...blank, reference: prior.reference, state: prior.state, shipToIds: prior.shipToIds })
  setRenewing(true)
  effectiveInput.current?.focus()
 }, [accountId, canRegister, register, renewal])
 const inState = shipTos.filter(location => location.value.state === form.state.trim().toUpperCase())
 const covered = inState.filter(location => form.shipToIds.includes(location.id))
 async function submit(event: FormEvent) {
  event.preventDefault()
  if (await run('resale-certificate.register', { accountId, ...form, shipToIds: covered.map(location => location.id) })) {
   setForm(blank)
   setRenewing(false)
  }
 }
 return <section className="br-stack" aria-labelledby="resale-register-heading">
  <h3 id="resale-register-heading">Resale certificate register</h3>
  <p className="br-quiet-text">Use the certificate reference and list the ship-tos it covers. The register tracks supplier approval and validity through the expiry date, Eastern time.</p>
  {error && <p role="alert">{error}</p>}
  {register && !register.certificates.length && <p>No certificates registered for this company.</p>}
  {register && register.certificates.map(certificate => <div className="br-card br-stack" key={certificate.id}>
   <p><strong>{certificate.reference}</strong> · {certificate.state} · {certificate.effectiveOn} through {certificate.expiresOn}</p>
   <p>{certificate.status === 'pending' ? 'Awaiting supplier review' : certificate.status === 'declined' ? 'Declined' :
     certificate.expiresOn < register.asOf ? 'Approved · expired' : certificate.effectiveOn > register.asOf ? 'Approved · upcoming' : 'Approved'}</p>
   <p>Listed ship-tos: {certificate.shipToIds.map(id => {
    const location = locations.find(value => value.id === id && value.accountId === accountId)
    return location ? location.value.name + (location.archived ? ' (archived)' : '') : 'Unavailable location'
   }).join(', ')}</p>
   {certificate.review && <p>Reviewed on {certificate.review.at.slice(0, 10)} · {certificate.review.reason}</p>}
   {canReview && certificate.status === 'pending' && <CertificateReview accountId={accountId} certificate={certificate} busy={busy} run={run} />}
  </div>)}
  {!canReview && (shipTos.length ? <form className="br-stack" aria-label={renewing ? 'Renew resale certificate' : 'Register resale certificate'} onSubmit={event => void submit(event)}>
   {renewing && <p>Enter the renewed certificate’s dates and confirm its covered ship-tos. The supplier will review this registration.</p>}
   <div className="br-form-grid">
    <label>Certificate reference<input value={form.reference} onChange={event => setForm({ ...form, reference: event.target.value })} required maxLength={80} disabled={busy} /></label>
    <label>Certificate state<input value={form.state} onChange={event => setForm({ ...form, state: event.target.value, shipToIds: [] })} required maxLength={2} disabled={busy} /></label>
    <label>Effective date<input ref={effectiveInput} type="date" value={form.effectiveOn} onChange={event => setForm({ ...form, effectiveOn: event.target.value })} required disabled={busy} /></label>
    <label>Expiry date<input type="date" value={form.expiresOn} min={form.effectiveOn || undefined} onChange={event => setForm({ ...form, expiresOn: event.target.value })} required disabled={busy} /></label>
   </div>
   <fieldset className="br-stack" disabled={busy}>
    <legend>Covered ship-tos</legend>
    {!inState.length && <p>Enter the state code for one of your current ship-tos.</p>}
    {inState.map(location => <label key={location.id}>
     <input type="checkbox" checked={form.shipToIds.includes(location.id)} onChange={event => {
      const shipToIds = event.target.checked ? [...form.shipToIds, location.id] : form.shipToIds.filter(id => id !== location.id)
      setForm({ ...form, shipToIds })
     }} /> {location.value.name}
    </label>)}
   </fieldset>
   <div className="br-actions"><button disabled={busy || !covered.length}>{renewing ? 'Submit renewal for review' : 'Register for review'}</button></div>
  </form> : <p>Add a ship-to before registering a certificate.</p>)}
 </section>
}

export function OrderResaleCertificate({ coverage, location, onRenew, busy }: {
 coverage: ResaleCoverage; location: string; onRenew?: () => void; busy: boolean
}) {
 const message = coverage.status === 'uncovered' ? 'No applicable approved resale certificate.' :
  coverage.status === 'covered' ? `Approved certificate ${coverage.reference} covers this ship-to through ${coverage.expiresOn}.` :
  coverage.status === 'expired' ? `Certificate ${coverage.reference} expired on ${coverage.expiresOn}. Renewal is required for coverage.` :
  coverage.status === 'pending' ? `Certificate ${coverage.reference} is awaiting supplier review.` :
  `Approved certificate ${coverage.reference} takes effect on ${coverage.effectiveOn}.`
 return <div className="br-stack">
  <p className="br-quiet-text"><strong>Current resale coverage for {location}</strong> · {message} Review tax in your accounting system.</p>
  {coverage.status === 'expired' && onRenew && <div className="br-actions"><button type="button" className="br-secondary" onClick={onRenew} disabled={busy}>Renew resale certificate</button></div>}
 </div>
}
