import type { Bindings } from '../auth.server'
import { operatorMail } from '../mail.server.mjs'
import { audit, commit, digest } from './access'
import { companyLocationAllowed, companyRightsGuard, parseCompanyMember } from './company-policy'
import { invoicePath, requireInvoice } from './invoice'
import { fail, requireSupplier, text, type Actor, type Order } from './model'
import { readOrder } from './orders'

const source = 'invoice.send'
const started = 'invoice.delivery-started'
const finished = 'invoice.delivery-result'
type Status = 'unconfirmed' | 'accepted' | 'rejected' | 'rate_limited' | 'uncertain' | 'development' | 'not-configured'
type MailMode = 'development' | 'provider' | 'unavailable'
type Receipt = { id: string; status: Status; at: string }
export type InvoiceDelivery = {
 canSend: boolean
 mailMode: MailMode
 contacts: { id: string; name: string; email: string; deliveryId: string }[]
 receipts: Receipt[]
}

function mailMode(env:Bindings):MailMode {
 if (env.MAIL_PROVIDER === 'none' || !env.MAIL_FROM?.trim()) return 'unavailable'
 if (env.RER_DEMO === '1' || (env.MAIL_PROVIDER === 'development' && env.AUTH_LOCAL === 'true')) return 'development'
 if (!env.MAIL_API_KEY?.trim()) return 'unavailable'
 switch (env.MAIL_PROVIDER) {
  case 'resend':
  case 'sendgrid': return 'provider'
  case 'cloudflare': return env.MAIL_ACCOUNT_ID ? 'provider' : 'unavailable'
  case 'rer': return env.MAIL_RELAY_URL ? 'provider' : 'unavailable'
  default: return 'unavailable'
 }
}

async function financeOrder(db:D1Database,actor:Actor,orderId:string) {
 requireSupplier(actor)
 if (actor.staff && actor.staff.role !== 'finance') fail('FORBIDDEN','Only supplier finance can send an invoice.',403)
 return readOrder(db,actor,orderId)
}

async function contacts(db:D1Database,order:Order,recipientId?:string) {
 const rows = await db.prepare(`SELECT m.*,p.email AS native_email FROM bw_company_members m
  JOIN oa_operators p ON p.id=m.user_id
  WHERE m.account_id=? AND m.state='active' AND m.erased_at IS NULL AND p.role='member' AND p.status='active'
   AND EXISTS (SELECT 1 FROM json_each(m.policy_json,'$.rights') WHERE value='finance')
   ${recipientId === undefined ? '' : 'AND m.id=?'} ORDER BY m.display_name,m.id`)
  .bind(order.accountId,...(recipientId === undefined ? [] : [recipientId])).all()
 return rows.results.flatMap(row => {
  const member = parseCompanyMember(row)
  return companyLocationAllowed(member,order.shipTo?.id) ? [{member,email:String(row.native_email)}] : []
 })
}

async function deliveryId(order:Order,invoiceNumber:string,userId:string) {
 return 'invoice-' + await digest(JSON.stringify([order.accountId,order.id,invoiceNumber,userId]))
}

function receipts(db:D1Database,order:Order,id?:string) {
 return db.prepare(`SELECT claim.id,COALESCE(json_extract(result.context_json,'$.status'),'unconfirmed') AS status,
   COALESCE(result.created_at,claim.created_at) AS at
  FROM bw_audit claim LEFT JOIN bw_audit result ON result.id=claim.id||':result'
  WHERE claim.action=? AND claim.subject_id=? AND json_extract(claim.context_json,'$.accountId')=?
   ${id === undefined ? '' : 'AND claim.id=?'}
  ORDER BY claim.created_at DESC,claim.id`)
  .bind(started,order.id,order.accountId,...(id === undefined ? [] : [id]))
}

export async function readInvoiceDelivery(env:Bindings,actor:Actor,orderId:string):Promise<InvoiceDelivery> {
 const db = env.DB
 const order = await financeOrder(db,actor,orderId)
 const canSend = order.status === 'approved' && !!order.invoice
 const invoice = order.invoice
 const members = invoice ? await contacts(db,order) : []
 return {
  canSend,
  mailMode: mailMode(env),
  contacts: invoice ? await Promise.all(members.map(async ({member,email}) =>
   ({id:member.id,name:member.name,email,deliveryId:await deliveryId(order,invoice.number,member.userId)}))) : [],
  receipts: (await receipts(db,order).all<Receipt>()).results,
 }
}

const htmlUrl = (url:URL) => url.href.replaceAll('&','&amp;').replaceAll('"','&quot;')

export async function sendInvoice(env:Bindings,actor:Actor,payload:{orderId?:unknown;recipientId?:unknown}):Promise<Receipt> {
 const db = env.DB
 const order = await financeOrder(db,actor,text(payload.orderId,'Order'))
 const invoice = requireInvoice(order)
 const [recipient] = await contacts(db,order,text(payload.recipientId,'Finance contact'))
 if (!recipient) fail('NOT_FOUND','Choose a current finance contact for this order’s company and ship-to.',404)
 const {member,email} = recipient
 const liveId = await deliveryId(order,invoice.number,member.userId)
 const prior = await receipts(db,order,liveId).first<Receipt>()
 if (prior) return prior
 const mode = mailMode(env)
 if (mode === 'unavailable') fail('MAIL_UNAVAILABLE','Invoice email is unavailable. Configure an outbound mail sender and try again.',503)
 // Suppression is recorded separately so it cannot consume the one provider attempt.
 const id = mode === 'development' ? liveId+':development' : liveId
 if (mode === 'development') {
  const suppressed = await receipts(db,order,id).first<Receipt>()
  if (suppressed) return suppressed
 }
 const pdf = new URL(invoicePath(order.id,'pdf'),env.AUTH_ORIGIN)
 const csv = new URL(invoicePath(order.id,'csv'),env.AUTH_ORIGIN)
 const signin = new URL('/signin',env.AUTH_ORIGIN)
 const context = {accountId:order.accountId,orderId:order.id,revision:order.revision,source}
 try {
  // The append-only claim precedes the provider call, so a lost response never triggers a second send.
  await commit(db,actor,[
   db.prepare('INSERT INTO bw_guard(value) SELECT EXISTS(SELECT 1 FROM bw_orders WHERE id=? AND revision=?)').bind(order.id,order.revision),
   companyRightsGuard(db,member),
   db.prepare('INSERT INTO bw_guard(value) SELECT EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND email=?)').bind(member.userId,email),
   audit(db,actor,order.id,started,{...context,reason:'Supplier finance requested the issued invoice links be sent to an authorized buyer finance contact.'},id),
  ])
 } catch (error) {
  if (error instanceof Error && error.message.includes('UNIQUE constraint failed: bw_audit.id')) {
   const concurrent = await receipts(db,order,id).first<Receipt>()
   if (concurrent) return concurrent
  }
  throw error
 }
 let status:Status
 try {
  const result = await operatorMail(env)?.send({deliveryId:id,from:env.MAIL_FROM??'',to:[email],subject:'Your Barrow invoice is ready',headers:{},
   text:`An issued invoice is ready for your company. Sign in to Barrow at ${signin} before downloading it.\nPDF: ${pdf}\nCSV: ${csv}`,
   html:`<p>An issued invoice is ready for your company. <a href="${htmlUrl(signin)}">Sign in to Barrow</a> before downloading it.</p><p><a href="${htmlUrl(pdf)}">Download PDF</a> · <a href="${htmlUrl(csv)}">Download CSV</a></p>`,
  })
  status = result?.status ?? 'not-configured'
 } catch {
  status = 'uncertain'
 }
 // Record the provider's outcome even if the initiating session changed during the send.
 const result = {...context,status,reason:`Invoice email send outcome: ${status}.`}
 await audit(db,actor,order.id,finished,result,id+':result').run()
 return (await receipts(db,order,id).first<Receipt>())!
}
