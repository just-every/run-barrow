import { useState } from 'react'
import { Dialog } from './dialog'
import { orderNumber, type Order, type RunCommand } from './types'

// STK-004: the supplier names a reason; Pier releases the stock and only its confirmation clears the order.
export function CancelOrder({ order, run, busy, onClose }: { order: Order; run: RunCommand; busy: boolean; onClose: () => void }) {
  const [reason, setReason] = useState('')
  async function confirm() {
    await run('order.cancel', { orderId: order.id, reason: reason.trim() })
    onClose()
  }
  return <Dialog title={`Cancel ${orderNumber(order.id)}`} busy={busy} onClose={onClose}>
    <p>Pier will release every unit reserved for this order. Until Pier confirms, those units stay unavailable to other buyers. Shipped units cannot be cancelled.</p>
    <label>Reason for cancelling<input value={reason} maxLength={160} required disabled={busy} onChange={event => setReason(event.target.value)} /></label>
    <div className="br-actions"><button type="button" disabled={busy || !reason.trim()} onClick={() => void confirm()}>Cancel order & release stock</button><button type="button" className="br-secondary" disabled={busy} onClick={onClose}>Keep order</button></div>
  </Dialog>
}

export function CancellationRequest({ order, canRequest, canDecide, busy, run }: { order: Order; canRequest: boolean; canDecide: boolean; busy: boolean; run: RunCommand }) {
  const [reason, setReason] = useState('')
  const pending = order.cancellationRequest && !order.cancellationRequest.decision ? order.cancellationRequest : null
  const returnsId = `order-returns-${order.id}`
  if (pending && !canDecide) return <p className="br-order-explain">Cancellation requested. Stock stays reserved during supplier review. See the order timeline for the decision.</p>
  if (pending) return <details className="br-details">
    <summary>Review cancellation request</summary>
    <div className="br-stack">
      <p>Buyer’s reason: {pending.reason}</p>
      <label>Decision reason<input value={reason} maxLength={160} required disabled={busy} onChange={event => setReason(event.target.value)} /></label>
      <div className="br-actions">
        <button type="button" disabled={busy || !reason.trim()} onClick={() => void decide('approved')}>Approve cancellation & release stock</button>
        <button type="button" className="br-secondary" disabled={busy || !reason.trim()} onClick={() => void decide('declined')}>Decline cancellation</button>
      </div>
    </div>
  </details>
  if (!canRequest || order.status !== 'approved' || !order.pierOrderId || order.prebook) return null
  return <details className="br-details">
    <summary>Request cancellation</summary>
    <form className="br-stack" onSubmit={async event => {
      event.preventDefault()
      if (await run('order.cancel-request', { orderId: order.id, revision: order.revision, reason: reason.trim() })) setReason('')
    }}>
      <p>Your supplier reviews the request. Stock stays reserved until they approve. For shipped units, <a href={`#${returnsId}`} onClick={() => {
        const returns = document.getElementById(returnsId)
        if (returns instanceof HTMLDetailsElement) {
          returns.open = true
          returns.querySelector('summary')?.focus()
        }
      }}>open Returns and claims</a>.</p>
      <label>Cancellation reason<input value={reason} maxLength={160} required disabled={busy} onChange={event => setReason(event.target.value)} /></label>
      <button disabled={busy || !reason.trim()}>Send cancellation request</button>
    </form>
  </details>

  async function decide(decision: 'approved' | 'declined') {
    if (await run('order.cancel-decide', { orderId: order.id, requestId: pending?.id, decision, reason: reason.trim() })) setReason('')
  }
}
