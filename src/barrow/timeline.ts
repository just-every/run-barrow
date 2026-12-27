import type { Confirmation } from './confirmations'
import { readOrder } from './orders'
import { trackingPackages } from './shipment-tracking'
// ORD-012: an order's timeline lists only recorded facts, each with its source, time and owner. Nothing is inferred:
// a state no connected source records reads "not recorded".
import type { Bindings } from '../auth.server'
import { pierState, pierOrigin } from './pier'
import type { Actor, Order } from './model'
const states: Record<string, string> = {
 'credit-policy.hold':'Credit hold imposed; contact finance', 'credit-policy.release':'Finance recorded a conditional credit release',
 'order.confirmation':'Order confirmation recorded',
 'substitution.offered':'Substitution offered for buyer review', 'substitution.declined':'Substitution declined by buyer', 'substitution.accepted':'Exact substitution accepted by buyer', 'substitution.replacement':'Replacement linked to accepted substitution',
 'order.prepared': 'Draft prepared', 'order.document-attached': 'PO document attached', 'order.superseded': 'Replaced by a newer draft',
 'return.offer-replacement': 'No-charge replacement offered', 'return.accept-replacement': 'Buyer accepted the no-charge replacement',
 'order.submitted-replacement': 'Buyer accepted the no-charge replacement: supplier approval pending',
 'order.submitted': 'Submitted: approval pending', 'order.revised': 'Revised by the buyer before acceptance: approval pending', 'order.submitted-release': 'Submitted as a numbered PO release: approval pending',
 'order.checkout-requested': 'Net-terms checkout: reservation pending',
 'order.approved': 'Accepted by the supplier', 'order.reserved': 'Allocated: every unit reserved', 'order.shortfall': 'Backordered: stock shortfall',
 'order.cancellation-requested': 'Buyer requested cancellation',
 'order.cancellation-approved': 'Supplier approved cancellation: stock release requested',
 'order.cancellation-declined': 'Supplier declined cancellation',
 'order.release-requested': 'Cancellation requested: stock release pending', 'order.released': 'Cancelled: stock released',
}
const cancellationActions = new Set(['order.cancellation-requested','order.cancellation-approved','order.cancellation-declined'])
type ConfirmationDetail = Pick<Confirmation['snapshot'], 'orderRevision' | 'revises' | 'changes' | 'totalCents' | 'currency'> & {stage:Confirmation['stage']}
export type TimelineEntry = { state: string; at: string; source: 'Barrow' | 'Pier' | 'EasyPost'; owner: string; detail?: string; confirmation?: number; confirmationDetail?: ConfirmationDetail }
export async function orderTimeline(env: Bindings, order: Order, actor: Actor) {
 const events = (await env.DB.prepare(`
  SELECT e.action,e.created_at,e.actor_id,o.display_name,c.number AS confirmation,
   json_extract(e.context_json,'$.reason') AS reason, c.stage,
   json_extract(c.value_json,'$.orderRevision') AS orderRevision,
   json_extract(c.value_json,'$.revises') AS revises, json_extract(c.value_json,'$.changes') AS changes,
   json_extract(c.value_json,'$.totalCents') AS totalCents, json_extract(c.value_json,'$.currency') AS currency
  FROM bw_audit e LEFT JOIN oa_operators o ON o.id=e.actor_id
  LEFT JOIN bw_confirmations c ON e.action='order.confirmation' AND c.order_id=e.subject_id
   AND json_extract(c.value_json,'$.orderRevision')=json_extract(e.context_json,'$.revision')
  WHERE e.subject_id=? OR json_extract(e.context_json,'$.orderId')=? OR (e.subject_id=? AND e.action IN ('credit-policy.hold','credit-policy.release'))
  ORDER BY e.created_at,e.rowid`).bind(order.id, order.id, order.accountId).all<{
   action: string; created_at: string; actor_id: string; display_name: string | null; confirmation: number | null; reason: string | null
   stage: Confirmation['stage']; orderRevision: string; revises: number | null; changes: string | null; totalCents: number; currency: Order['currency']
  }>()).results
 const entries: TimelineEntry[] = events.filter(event => states[event.action]).map(event => ({
  state: states[event.action], at: event.created_at, source: 'Barrow',
  owner: event.actor_id.startsWith('agent:') ? 'An agent' : event.display_name ?? 'A former user',
  ...(event.confirmation ? {
   confirmation: event.confirmation, detail: `${order.id}-C${event.confirmation}`,
   confirmationDetail: {
    stage: event.stage, orderRevision: event.orderRevision, totalCents: event.totalCents, currency: event.currency,
    ...(event.revises ? { revises: event.revises } : {}), ...(event.changes ? { changes: JSON.parse(event.changes) } : {}),
   },
  } : {}),
  ...(event.reason && cancellationActions.has(event.action) ? {detail:event.reason} : {}),
 }))
 let pier: 'read' | 'none' | 'unavailable' = 'none'
 if (order.pierOrderId && order.pierOrigin === await pierOrigin(env)) {
  try {
   const state = await pierState(env), itemName = (id: string) => order.lines.find(line => line.itemId === id)?.sku ?? id
   for (const shipment of Array.isArray(state.shipments) ? state.shipments.filter((s: any) => s.orderId === order.pierOrderId) : [])
    entries.push({ state: 'Shipped', at: shipment.createdAt, source: 'Pier', owner: 'Pier', detail: `${shipment.reference}: ${shipment.lines.map((line: any) => `${line.quantity} ${itemName(line.itemId)}`).join(', ')}` })
   const shipped = new Set((Array.isArray(state.shipments) ? state.shipments : []).filter((s: any) => s.orderId === order.pierOrderId).map((s: any) => s.id))
   for (const item of Array.isArray(state.returns) ? state.returns.filter((r: any) => shipped.has(r.shipmentId)) : [])
    entries.push({ state: item.status === 'restocked' ? 'Returned and restocked' : 'Return received: in quarantine', at: item.createdAt, source: 'Pier', owner: 'Pier', detail: `${item.quantity} ${itemName(item.itemId)}: ${item.reason}` })
   pier = 'read'
  } catch { pier = 'unavailable' }
 }
 const packageOrders=[order.id,...(order.substitutions??[]).map(s=>s.replacementId).filter((id):id is string=>Boolean(id)),...(order.fromSubstitution?[order.fromSubstitution.orderId]:[])]
 const packages=[]
 for(const id of new Set(packageOrders)){try{await readOrder(env.DB,actor,id);packages.push(...await trackingPackages(env.DB,id))}catch{ /* A related order never widens current access. */ }}
 for(const p of packages.filter(p=>!actor.staff||actor.staff.warehouses==='all'||p.warehouses.every(w=>actor.staff!.warehouses.includes(w))))for(const e of p.events)entries.push({state:`Carrier ${e.status}`,at:e.at,source:'EasyPost',owner:'EasyPost',detail:`Order ${p.orderId}: ${p.carrier} ${p.code}: ${e.message}. ${p.lines.map(l=>`${l.quantity} ${l.sku}`).join(', ')}. Observed ${p.checkedAt}; ${pier==='read'&&!p.restored?'source dispatch linked':'inventory source unavailable; historical observation'}.`})
 entries.sort((a, b) => a.at.localeCompare(b.at))
 // States with no connected source today; SHIP-003, PAY-005 and PAY-007/SHIP-004 bring their records.
 const unrecorded = (entries.some(e=>e.state==='Carrier delivered')?['Closed']:['Delivered','Closed']).map(state => ({ state, detail: 'Not recorded: no connected source reports it.' }))
 return { orderId: order.id, revision: order.revision, status: order.status, entries, unrecorded, pier }
}
