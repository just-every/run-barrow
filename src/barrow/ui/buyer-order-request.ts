import { useRef } from 'react'

/** Keep one unchanged buyer attempt through a lost reply or a failed refresh.
 * A deliberate repeat after success, even with the same PO, is a new request. */
export function useBuyerOrderRequest(supplier: boolean) {
 const pending = useRef<{ body: string; requestId: string } | null>(null)
 return (type: string, payload: Record<string, unknown>) => {
  if (supplier || !(type === 'order.revise' || type === 'order.prepare' && !payload.prebook)) return
  const body = JSON.stringify({ type, payload })
  if (pending.current?.body !== body) pending.current = { body, requestId: crypto.randomUUID() }
  const attempt = pending.current
  return {
   payload: { ...payload, requestId: attempt.requestId },
   confirmed() { if (pending.current === attempt) pending.current = null },
  }
 }
}
