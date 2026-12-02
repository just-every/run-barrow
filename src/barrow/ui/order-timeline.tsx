import { useEffect, useState } from 'react'
import { request, errorMessage } from './api'
import { when, type Order } from './types'
import type { orderTimeline } from '../timeline'

type Timeline = Awaited<ReturnType<typeof orderTimeline>>

// ORD-012: recorded facts only, read when opened; states no connected source reports say so.
export function OrderTimeline({ order }: { order: Pick<Order, 'id'> & Partial<Pick<Order, 'revision'>> }) {
  const [timeline, setTimeline] = useState<Timeline | null>(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    let current = true
    setError('')
    void request<Timeline>(`/api/barrow/orders/${encodeURIComponent(order.id)}/timeline`).then(value => {
      if (current) setTimeline(value)
    }).catch(cause => { if (current) setError(errorMessage(cause)) })
    return () => { current = false }
  }, [open, order.id, order.revision])
  return <details className="br-details" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Order timeline</summary>
    {error && <p role="alert">{error}</p>}
    {!timeline && !error && <p className="br-quiet-text">Loading the recorded events…</p>}
    {timeline && <>
      <ol className="br-stack">{timeline.entries.map((entry, index) => <li key={index}><strong>{entry.state}</strong> · {when(entry.at)} · {entry.source}{entry.owner !== entry.source ? ` · ${entry.owner}` : ''}{entry.detail ? <><br />{entry.detail}</> : null}{entry.confirmation && <><br /><a href={`/api/barrow/orders/${encodeURIComponent(order.id)}/confirmations/${entry.confirmation}.pdf`} download>Confirmation PDF</a>{' · '}<a href={`/api/barrow/orders/${encodeURIComponent(order.id)}/confirmations/${entry.confirmation}.csv`} download>Confirmation CSV</a></>}</li>)}</ol>
      {timeline.pier === 'unavailable' && <p className="br-quiet-text">Pier did not answer, so shipments and returns are unknown right now.</p>}
      <p className="br-quiet-text">{timeline.unrecorded.map(item => item.state).join(', ')}: not recorded. No connected source reports these states yet.</p>
    </>}
  </details>
}
