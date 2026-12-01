// OPS-001: what an owner needs to recover today's handoffs. Pier health is one live read, never a stored guess;
// outstanding handoffs come from the orders themselves, each keyed by its durable Pier command ID.
import type { Bindings } from '../auth.server'
import { pierConfigured, pierOrigin, pierState } from './pier'
import { Problem, requireSupplier, type Actor, type Order } from './model'
const pending: Record<string, { state: string; action: string }> = {
 reserving: { state: 'Reservation sent, not confirmed', action: 'Retry stock reservation' },
 shortfall: { state: 'Reserved short in Pier', action: 'Refresh stock status' },
 releasing: { state: 'Release sent, not confirmed', action: 'Retry stock release' },
}
export async function diagnostics(env: Bindings, actor: Actor) {
 requireSupplier(actor)
 const checkedAt = new Date().toISOString(), origin = await pierOrigin(env)
 let pier: { state: 'ok' | 'failed' | 'not configured'; origin: string | null; checkedAt: string; message?: string } = { state: 'not configured', origin: origin ?? null, checkedAt }
 if (await pierConfigured(env)) {
  try { await pierState(env); pier = { ...pier, state: 'ok' } }
  catch (error) { pier = { ...pier, state: 'failed', message: error instanceof Problem ? error.message : 'Pier did not answer.' } }
 }
 const rows = (await env.DB.prepare(`SELECT value_json FROM bw_orders WHERE json_extract(value_json,'$.status') IN ('reserving','shortfall','releasing') ORDER BY rowid`).all<{ value_json: string }>()).results
 const orders = rows.map(row => JSON.parse(row.value_json) as Order)
 const ids = [...new Set(orders.map(order => order.release?.requestedBy ?? order.approvedBy).filter((id): id is string => Boolean(id)))]
 const names = ids.length ? Object.fromEntries((await env.DB.prepare('SELECT id,display_name FROM oa_operators WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids)).all<{ id: string; display_name: string }>()).results.map(row => [row.id, row.display_name])) : {}
 const handoffs = orders.map(order => {
  const release = order.status === 'releasing', owner = release ? order.release?.requestedBy : order.approvedBy
  const moved = order.pierOrigin !== origin
  return {
   orderId: order.id, accountId: order.accountId, customer: order.customerName,
   correlationId: release ? `barrow-release-${order.id}` : `barrow-${order.id}`, pierOrderId: order.pierOrderId ?? null,
   state: moved ? 'Recorded for a different Pier origin' : order.status === 'reserving' && order.pierOrderId ? 'Reservation acknowledged, result pending refresh' : pending[order.status].state,
   since: (release ? order.release?.requestedAt : order.approvedAt) ?? order.preparedAt,
   owner: owner ? names[owner] ?? 'A former user' : 'Not recorded',
   action: moved ? 'Reconnect the original Pier installation' : order.status === 'reserving' && order.pierOrderId ? 'Refresh stock status' : pending[order.status].action,
  }
 })
 // Barrow records an invitation request, not its delivery; INT-015 brings delivery states.
 const mailOwner=await env.DB.prepare("SELECT id,display_name FROM oa_operators WHERE role='owner' AND status='active' ORDER BY email=? DESC,created_at,id LIMIT 1").bind(env.OWNER_EMAIL).first<{id:string;display_name:string}>()
 const mailPeople=Object.fromEntries((await env.DB.prepare("SELECT id,display_name FROM oa_operators WHERE status='active' AND role IN ('owner','admin')").all<{id:string;display_name:string}>()).results.map(row=>[row.id,row.display_name]))
 const deliveries=(await env.DB.prepare("SELECT m.id,m.quote_id,m.recipient,m.status,m.provider_message_id,m.reason,m.attempts,m.created_at,m.updated_at,m.task_id,json_extract(f.value_json,'$.ownerId') AS ownerId FROM bw_quote_mail m LEFT JOIN bw_followups f ON f.id=m.task_id WHERE m.status<>'delivered' AND COALESCE(json_extract(f.value_json,'$.status'),'open')<>'closed' ORDER BY m.created_at,m.id").all<any>()).results.map(row=>({...row,ageSeconds:Math.max(0,Math.floor((Date.now()-Date.parse(row.created_at))/1000)),ownerId:row.ownerId??mailOwner?.id??null,ownerName:mailPeople[row.ownerId]??mailOwner?.display_name??'Unassigned',label:row.status==='accepted'&&!row.provider_message_id?'accepted (uncorrelated)':row.status==='not configured'?'email not configured':row.status,taskPath:row.task_id?'/app?task='+encodeURIComponent(row.task_id):null}))
 const notifications = { recorded: true, deliveries, note: 'Quote mail acceptance is not delivery. Delivered means delivered to the recipient mail server. Open non-success deliveries retain their identity, age and owned contact task; reconnect the configured Resend provider and webhook secret before retrying. Invitation and other notification delivery remain not recorded.' }
 const webhooks={unresolved:(await env.DB.prepare("SELECT count(*) AS count FROM bw_webhook_deliveries WHERE state<>'acknowledged'").first<{count:number}>())?.count??0,deadLetters:(await env.DB.prepare("SELECT count(*) AS count FROM bw_webhook_deliveries WHERE state='dead-letter'").first<{count:number}>())?.count??0,note:'Only HTTP 2xx acknowledges outbound acceptance. The owner can inspect retained event attempts and replay in Data → Outbound webhooks; revocation does not resolve a failed handoff.'}
 const campaignFailures=(await env.DB.prepare("SELECT d.id,d.campaign_id,d.account_id,d.status,d.reason,c.created_by AS ownerId FROM bw_campaign_deliveries d JOIN bw_campaigns c ON c.id=d.campaign_id WHERE d.status IN ('bounced','complained','rejected','failed','uncertain','not configured') ORDER BY d.updated_at").all<any>()).results
 const accounting=(await env.DB.prepare("SELECT id AS correlationId,realm,state,error,owner_id AS ownerId,updated_at AS since,position,revision FROM bw_qbo_runs WHERE state<>'complete' ORDER BY updated_at").all()).results.map(row=>({...row,action:'Review QuickBooks in Settings; resume this correlation with qbo.resume, or reconnect and start a new read when authority changed.'}))
 const xeroAccounting=(await env.DB.prepare("SELECT id AS correlationId,tenant,state,error,owner_id AS ownerId,updated_at AS since,position,revision FROM bw_xero_runs WHERE state<>'complete' ORDER BY updated_at").all()).results.map(row=>({...row,action:'Review Xero in Settings; resume this correlation with xero.resume, or reconnect and start a new read when authority changed.'}))
 accounting.push(...xeroAccounting)
 const nightlyFeeds=actor.role==='owner'&&!actor.staff?(await env.DB.prepare(`SELECT f.id AS correlationId,f.account_id AS accountId,f.owner_id AS ownerId,
  f.enabled,f.next_at AS nextAt,f.last_at AS lastAt,f.last_error AS error,
  (SELECT count(*) FROM bw_nightly_deliveries d WHERE d.account_id=f.account_id AND d.state<>'processed') AS outstanding
  FROM bw_nightly_feeds f ORDER BY f.account_id`).all<{correlationId:string;accountId:string;ownerId:string;enabled:number;nextAt:string;lastAt:string|null;error:string|null;outstanding:number}>()).results:[]
 return { accounting, checkedAt, pier, handoffs, notifications, webhooks, campaignFailures, nightlyFeeds }
}
