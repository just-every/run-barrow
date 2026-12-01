import { useEffect, useState } from 'react'
import type { ReleaseGroup } from '../order-releases'
import { request, errorMessage } from './api'
import { day, money, type Order, type RunCommand } from './types'

const statuses: Record<Order['status'], string> = {
 draft: 'Awaiting buyer submission',
 'awaiting-company-approval': 'Awaiting company approval',
 submitted: 'Awaiting supplier approval',
 reserving: 'Awaiting Pier confirmation',
 shortfall: 'Stock shortfall',
 approved: 'Accepted',
 superseded: 'Replaced',
 releasing: 'Stock release pending',
 cancelled: 'Cancelled',
}

export function OrderReleaseGroup({ link, version, canOperate, busy, run }: {
 link: NonNullable<Order['releaseGroup']>; version: unknown; canOperate: boolean; busy: boolean; run: RunCommand
}) {
 const [open, setOpen] = useState(false)
 const [group, setGroup] = useState<ReleaseGroup>()
 const [error, setError] = useState('')
 useEffect(() => {
  if (!open) return
  let current = true
  void request<ReleaseGroup>(`/api/barrow/order-release-groups/${link.id}`).then(data => {
   if (current) { setGroup(data); setError('') }
  }).catch(cause => { if (current) setError(errorMessage(cause)) })
  return () => { current = false }
 }, [link.id, open, version])
 const pending = group?.orders.some(order => order.status === 'reserving')
 const submitted = group?.orders.some(order => order.status === 'submitted')

 return <details className="br-card br-details" onToggle={event => setOpen(event.currentTarget.open)}>
  <summary>Release group {link.reference}</summary>
  {error && <p role="alert">{error}</p>}
  {!group && !error && <p role="status">Loading releases…</p>}
  {group && <div className="br-stack">
   <ul>{group.orders.map(order => <li key={order.id}>
    <strong>Release {order.position} · {order.shipTo?.name ?? 'Ship-to unavailable'} · {statuses[order.status]}</strong>
    <p>{order.id} · PO {order.reference}{order.requestedDate && ` · Requested ${day(order.requestedDate)}`}{order.cancelAfter && ` · Cancel after ${day(order.cancelAfter)}`} · {money(order.totalCents, order.currency ?? 'USD')}</p>
   </li>)}</ul>
   {canOperate && (pending || submitted) && <div className="br-actions">
    {pending && <button type="button" disabled={busy} onClick={() => void run('order.release-approve', { groupId: link.id, retryOnly: true })}>Retry pending Pier handoffs</button>}
    {submitted && <button type="button" disabled={busy} onClick={() => void run('order.release-approve', { groupId: link.id })}>Approve submitted releases</button>}
   </div>}
  </div>}
 </details>
}
