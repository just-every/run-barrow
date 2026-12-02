import { releaseGroupLink } from './order-releases'
import { orderNoticeRecords, noticePreferences } from './order-notices'
import { returnRecords, visibleReplacement } from './return-claims'
import { creditRecords } from './credit-ledger'
import { invoiceReminderRows } from './invoice-reminders'
import { buyingProfileColumns, buyingProfileExport, orderProfileColumns, orderProfileExport } from './buying-profile-export'
import { readLists } from './lists'
import { applicationAccess } from './application-access'
import { staffTaskAllowed } from './staff-access'
import { requireCompanyRight } from './company-policy'
import { companyOrderScope } from './company-access'
import { applicationExport } from './application-custody'
import { resaleCertificatesForAccounts } from './resale-certificates'
// DATA-001: an open export of every commercial record the signed-in person may see, as one JSON document or one
// RFC 4180 CSV per kind. Owner/admin export every trade account; a buyer exports only accounts under their email;
// agents are refused. Audit references are internal decisions (DATA-002) and appear only in supplier exports.
import type { Bindings } from '../auth.server'
import { accounts } from './accounts'
import { fail, requirePerson, supplier, type Actor, type Order } from './model'
import { csvText } from './cart-csv'
import { now } from './clock'
import type { Quote } from './quotes'
import { exportEntries } from './quote-thread'
import { termsExport } from './sales-terms'

export const exportKinds = ['invoicereminders','ordernoticepreferences','ordernotices','xeroobservations','qboobservations','prebooks','returnclaims','tracking','companyusers','companyinvitations','repassignments','faireorders','creditnotes','creditlines','creditapplications','cardallocations','refunds','refundevents','stockwindows','stockwatches','stocknotices','cardpayments','cardevents','sourcehistory','sourceimports','lists','deltafeeds','deltas','deltasources','cutovers', 'reptargets', 'applications', 'applicationdocuments', 'brands', 'buyingprofiles', 'profileapprovals', 'accounts', 'prices', 'orders', 'orderreleases', 'lines', 'invoices', 'documents', 'quotes', 'quotelines', 'quotemessages', 'locations', 'resalecertificates', 'followups', 'confirmations', 'quotedeliveries', 'salesterms', 'termsacceptances', 'audit'] as const
type Kind = (typeof exportKinds)[number]
// Each CSV keeps its header row even when empty, so a spreadsheet or importer always sees the same columns.
const columns: Record<Kind, string[]> = {
 invoicereminders:['orderId','accountId','invoiceNumber','sourceRevision','revision','currency','outstandingCents','sendOn','timeZone','status','reason','updatedAt','followupId'],
 qboobservations:['id','revision','accountId','orderId','realm','sourceId','sourceToken','runId','currency','issuedAt','dueAt','amountCents','balanceCents','observedAt','latestFinancialAt','refs'],
 ordernoticepreferences:['accountId','kind','enabled'],
 ordernotices:['id','accountId','orderId','kind','title','sourceId','sourceRevision','sourceOrigin','details','createdAt','readAt','sourcePath','restored','enabled'],
 xeroobservations:['id','revision','accountId','orderId','tenant','sourceId','sourceToken','runId','currency','issuedAt','dueAt','amountCents','balanceCents','observedAt','latestFinancialAt','refs'],
 prebooks:['id','accountId','revision','state','season','currency','totalCents','depositRequiredCents','snapshot'],
 orderreleases: ['id', 'revision', 'accountId', 'groupId', 'groupReference', 'position', 'groupCount', 'orderId', 'status', 'currency', 'reference', 'shipToId', 'requestedDate', 'cancelAfter', 'minimumCents', 'merchandiseCents', 'shippingCents', 'totalCents', 'pierOrigin', 'pierOrderId', 'pierReference'],
 tracking:['id','revision','orderId','accountId','shipmentId','trackerId','carrier','code','link','estimatedDate','lines','warehouses','events','checkedAt','restored'],
 ...buyingProfileColumns,
 returnclaims:['id','revision','accountId','orderId','orderRevision','line','currency','basis','original','pierOrigin','pierOrderId','quantity','reason','condition','createdBy','createdAt','decision','receipts','history','restored','replacement'],
 companyusers:['id','account_id','user_id','email','display_name','policy_json','state','revision','created_at','updated_at','erased_at'],
 companyinvitations:['id','account_id','member_id','email','display_name','policy_json','status','expires_at','created_by','created_at','reason','revision','delivery_status'],
 repassignments:['id','user_id','kind','target','coverage','starts_on','ends_on','state','revision','reason','created_by','created_at','updated_at'],
 faireorders:['brand','source_id','revision','source_json','account_id','matched_json','state'],
 creditnotes:['kind','sourceId','returnClaimId','returnInspectionRevision','freightCents','freightBasis','taxCents','taxBasis','id','revision','accountId','orderId','orderRevision','currency','amountCents','returnId','createdAt','actorId','reason','path'],
 creditlines:['id','creditId','revision','accountId','orderId','orderRevision','returnId','line','sku','quantity','currency','amountCents','basis','original'],
 creditapplications:['id','revision','creditId','accountId','orderId','currency','amountCents','createdAt','actorId','reason'],
 cardallocations:['sourceOrderId','sourceRevision','orderRevision','windowId','providerPaymentId','providerAccountId','installationId','id','revision','paymentId','accountId','orderId','currency','amountCents','createdAt','actorId','reason'],
 refunds:['id','revision','creditId','accountId','orderId','paymentId','providerPaymentId','providerRefundId','providerAccountId','installationId','livemode','currency','amountCents','status','createdAt','updatedAt','completedAt','latestFinancialAt','actorId','reason','path'],
 refundevents:['id','refundId','refundRevision','creditId','accountId','orderId','paymentId','providerPaymentId','providerRefundId','currency','amountCents','status','type','createdAt','verifiedAt','source'],
 stockwindows:['sku','opensAt','closesAt','revision'],
 stockwatches:['id','account_id','user_id','sku','kind','active','created_at'],
 stocknotices:['id','watch_id','account_id','user_id','sku','kind','event_id','created_at'],
 cardpayments:['id','revision','accountId','orderId','currency','amountCents','surchargeCents','state','providerAccountId','providerPaymentId','createdAt','updatedAt','latestFinancialAt','capturedAt'],
 cardevents:['id','paymentId','createdAt','type','providerPaymentId','state','amountCents','currency','verifiedAt'],
 sourcehistory:['id','system','tenant','source_id','document_type','account_id','value_json','content_hash','import_id'],
 sourceimports:['id','fingerprint','system','tenant','scope_json','source_json','report_json','actor_id','created_at'],
 lists:['id','accountId','name','shared','createdBy','createdAt','updatedBy','updatedAt','lines','revision'],
 deltafeeds:['session_id','revision','snapshot_json','created_at'],
 deltas:['id','state','revision','fingerprint','source_system','scope_json','source_json','report_json','feed_json','authorities_json','cutoff_at','excluded_order_ids_json','native_watermark_json','created_by','created_at','updated_at','signedoff_by','signedoff_at','reason'],
 deltasources:['session_id','revision','source_json','report_json','created_at'],
 cutovers:['id','fingerprint','scope_json','state','native_fingerprint','source_json','report_json','approved_by','approved_at','reason','undone_by','undone_at'],
 reptargets:['id','userId','from','to','timeZone','completedVisits','newAccounts','revision','reason','createdBy','createdAt','updatedBy','updatedAt'],
 applications:['id','accountId','revision','state','name','dba','ein','noEin','contactName','email','phone','annualVolumeUsd','requestedTermsDays','locations','consent','createdAt','updatedAt','show'],
 applicationdocuments:['id','applicationId','name','type','bytes','sha256','time','path','available','screening','reason'],
 resalecertificates:['id','accountId','revision','reference','state','effectiveOn','expiresOn','shipToIds','registeredBy','registeredAt','status','reviewedBy','reviewedAt','reviewReason'],
 accounts: ['id', 'revision', 'name', 'email', 'pierCustomerId', 'termsDays', 'minimumCents', 'currency', 'city', 'state', 'lifecycle', 'channel', 'territory', 'assignedRep', 'catalogs', 'providerReferences', 'priceRevisions', 'usdConversion', 'tags'],
 prices: ['accountId', 'accountRevision', 'sku', 'currency', 'unitCents', 'msrpCents', 'minQty', 'casePack', 'increment', 'units', 'pricing'],
 orders: ['id', 'revision', 'sellThrough', 'accountId', 'accountRevision', 'customerName', 'status', 'currency', 'totalCents','prebook','prebookRelease', 'termsDays', 'reference', 'poRelease', 'releaseGroup', 'requestedDate', 'cancelAfter', 'deliveryLocation', 'instructions', 'preparedBy', 'preparedAt', 'submittedBy','companyPreparedBy','companyApprovedBy','companyApprovedAt', 'approvedBy', 'approvedAt', 'replaces', 'supersededBy', 'reorderedFrom', 'pierOrigin', 'pierOrderId', 'pierReference', 'invoiceNumber', 'document', 'quote', 'billTo', 'shipTo', 'delivery', 'merchandiseCents', 'shippingCents', 'substitutions', 'fromSubstitution','fromReturn','buyingProfile',...orderProfileColumns, 'usdConversion', 'checkout'],
 lines: ['orderId', 'line', 'sku', 'name', 'pierItemId', 'buyerSku', 'quantity', 'unit', 'baseQuantity', 'baseUnit', 'conversion', 'currency', 'unitCents', 'lineCents', 'pricing', 'promotion', 'substitutedFrom',...orderProfileColumns],
 invoices: ['number', 'orderId', 'accountId', 'issuedAt', 'dueAt', 'currency', 'totalCents', 'csv',...orderProfileColumns],
 documents: ['orderId', 'name', 'type', 'bytes', 'sha256', 'uploadedBy', 'uploadedAt', 'path'],
 // ORD-004: one quotes row per quote (its latest revision) and one quotelines row per line of every revision.
 quotes: ['id', 'revision', 'accountId', 'customerName', 'status', 'currency', 'latestRevision', 'validUntil', 'termsDays', 'shipping', 'basisCents', 'totalCents', 'requestedBy', 'requestedAt', 'acceptedRevision', 'acceptedBy', 'acceptedAt', 'orderId', 'delivery', 'shippingCents', 'deliveredTotalCents'],
 quotelines: ['quoteId', 'quoteRevision', 'line', 'sku', 'name', 'quantity', 'unit', 'currency', 'basisUnitCents', 'basisLineCents', 'discountBps', 'negotiatedUnitCents', 'unitCents', 'lineCents', 'pricing', 'proposedBy', 'proposedAt', 'discountApprovedBy', 'discountApprovedAt'],
 // ORD-005: one row per quote conversation entry; internal notes appear in supplier exports only.
 quotemessages: ['id', 'quoteId', 'accountId', 'quoteRevision', 'visibility', 'side', 'authorId', 'authorEmail', 'body', 'createdAt', 'attachmentName', 'attachmentType', 'attachmentBytes', 'attachmentSha256', 'attachmentPath'],
 // ACC-003: one row per bill-to, ship-to or contact record, archived ones included.
 locations: ['id', 'revision', 'accountId', 'kind', 'default', 'archived', 'name', 'line1', 'line2', 'city', 'state', 'zip', 'jurisdiction', 'deliveryInstructions', 'exemptionReference', 'exemptionState', 'email', 'phone', 'role'],
 followups: ['id', 'revision', 'accountId', 'kind', 'sourceId', 'sourcePath', 'title', 'reason', 'priority', 'createdAt', 'ownerId', 'nextContactDate', 'status', 'resolution', 'resolvedBy', 'resolvedAt', 'nextActionDraft', 'contacts', 'plan', 'creditReviewDraft'],
 confirmations: ['orderId', 'number', 'stage', 'recordedAt', 'snapshot', 'pdf', 'csv'],
 // ORD-015: published sales-terms versions and the acceptance recorded on each order; the signature image is at signaturePath.
 salesterms: ['series', 'version', 'title', 'contentSha256', 'createdBy', 'createdAt', 'body', 'pdfName', 'pdfBytes', 'pdfSha256', 'pdfPath'],
 termsacceptances: ['orderId', 'accountId', 'series', 'version', 'contentSha256', 'how', 'acceptedBy', 'acceptedAt', 'printedName', 'signatureSha256', 'signaturePath'],
 quotedeliveries: ['id','quote_id','account_id','recipient_id','recipient','status','reason','provider_message_id','attempts','created_at','updated_at','task_id'],
 audit: ['id', 'subjectId', 'actorId', 'action', 'createdAt', 'accountId', 'orderId', 'revision'],
}
const json = (value: unknown) => value === undefined ? '' : JSON.stringify(value)
const lineCents = (line: Order['lines'][number]) => line.lineCents ?? line.quantity * line.unitCents
// Records written before USD carry AUD, exactly as their invoices do.
const currency = (order: Order) => order.currency ?? 'AUD'
// Only declared public fields cross either export door; commission snapshots remain supplier-private.
const financialFields = (kind: Kind, value: object) => Object.fromEntries(columns[kind].map(key => [key, (value as Record<string, unknown>)[key] ?? '']))

export async function commercialExport(env: Bindings, actor: Actor) {
 requirePerson(actor)
 const selected = await accounts(env.DB, actor), ids = selected.map(account => account.id)
 if(!supplier(actor))for(const id of ids)await requireCompanyRight(env.DB,actor,id,'finance')
 // Company members export the orders their order readers show, within their rights and ship-to locations.
 const member = supplier(actor) ? null : actor.company ?? null, scope = member ? companyOrderScope(actor) : { sql: '', values: [] as string[] }
 const rows = ids.length ? (await env.DB.prepare('SELECT value_json,revision FROM bw_orders WHERE account_id IN (SELECT value FROM json_each(?))' + scope.sql + ' ORDER BY rowid').bind(JSON.stringify(ids), ...scope.values).all<{ value_json: string; revision: string }>()).results : []
 // A company finance viewer without purchasing rights exports what their readers show: invoiced orders, no quotes or prices.
 const financeOnly=actor.staff?.role==='finance'||!supplier(actor)&&!actor.company?.rights.some(right=>right==='purchaser'||right==='approver')
 const orders = rows.filter(row=>!financeOnly||Boolean(JSON.parse(row.value_json).invoice)).map(row => ({ ...JSON.parse(row.value_json), revision: row.revision }) as Order & { pierOrigin?: string }), orderIds = new Set(orders.map(order => order.id))
 const quotes = !financeOnly&&ids.length ? (await env.DB.prepare('SELECT value_json,revision FROM bw_quotes WHERE account_id IN (SELECT value FROM json_each(?)) ORDER BY rowid').bind(JSON.stringify(ids)).all<{ value_json: string; revision: string }>()).results.map(row => ({ ...JSON.parse(row.value_json), revision: row.revision }) as Quote) : []
 // A requested quote has no proposal yet; its total is the cart at the prices of the request.
 const quoted = (quote: Quote) => quote.revisions.at(-1)?.totalCents ?? quote.request.reduce((sum, line) => sum + lineCents(line), 0)
 const entries = financeOnly?[]:await exportEntries(env.DB,actor,ids)
 const locations = (ids.length ? (await env.DB.prepare('SELECT * FROM bw_locations WHERE account_id IN (SELECT value FROM json_each(?)) ORDER BY rowid').bind(JSON.stringify(ids)).all<any>()).results : []).filter(row => !member || member.locations === 'all' || member.rights.includes('administrator') || row.kind === 'ship-to' && member.locations.includes(row.id))
 const resalecertificates = !actor.staff && (supplier(actor) || member?.rights.includes('administrator'))
  ? (await resaleCertificatesForAccounts(env.DB, ids)).map(({ review, ...row }) => ({ ...row, reviewedBy: review?.by ?? '', reviewedAt: review?.at ?? '', reviewReason: review?.reason ?? '' }))
  : undefined
 const audit = supplier(actor)&&!actor.staff ? (await env.DB.prepare("SELECT id,subject_id,actor_id,action,created_at,json_extract(context_json,'$.accountId') AS account_id,json_extract(context_json,'$.orderId') AS order_id,json_extract(context_json,'$.revision') AS revision FROM bw_audit ORDER BY rowid").all<Record<string, string | null>>()).results : undefined
 const followups = supplier(actor) ? (await env.DB.prepare('SELECT id,revision,value_json FROM bw_followups ORDER BY id').all<{id:string;revision:string;value_json:string}>()).results.map(row => {
  const {creditReviewDraft,...task}=JSON.parse(row.value_json)
  const canReadDraft=actor.staff?actor.staff.role==='finance':['owner','admin'].includes(actor.role)
  return {...task,...(canReadDraft&&creditReviewDraft?{creditReviewDraft:json(creditReviewDraft)}:{}),id:row.id,revision:row.revision}
 }).filter(row=>staffTaskAllowed(actor,row)) : undefined
 const confirmations = ids.length ? (await env.DB.prepare('SELECT c.* FROM bw_confirmations c JOIN bw_orders o ON o.id=c.order_id WHERE o.account_id IN (SELECT value FROM json_each(?)) ORDER BY c.order_id,c.number').bind(JSON.stringify(ids)).all<any>()).results : []
 // Historical order metadata survives DATA-003 erasure; only extant bytes belong in the download manifest.
 const documentIds = new Set((await env.DB.prepare('SELECT d.order_id FROM bw_order_documents d JOIN bw_orders o ON o.id=d.order_id WHERE o.account_id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids)).all<{order_id:string}>()).results.map(row=>row.order_id))
 const quotedeliveries=supplier(actor)&&!actor.staff?(await env.DB.prepare('SELECT id,quote_id,account_id,recipient_id,recipient,status,reason,provider_message_id,attempts,created_at,updated_at,task_id FROM bw_quote_mail ORDER BY rowid').all<Record<string,unknown>>()).results:undefined
 const terms = await termsExport(env.DB, actor, ids, orders)
 const applicationRecords=await applicationExport(env.DB,actor,ids)
 const reptargets=supplier(actor)&&!actor.staff?(await env.DB.prepare('SELECT * FROM bw_rep_targets ORDER BY from_on,to_on,user_id,id').all<any>()).results.map(row=>({id:row.id,userId:row.user_id,from:row.from_on,to:row.to_on,timeZone:row.time_zone,completedVisits:row.completed_visits,newAccounts:row.new_accounts,revision:row.revision,reason:row.reason,createdBy:row.created_by,createdAt:row.created_at,updatedBy:row.updated_by,updatedAt:row.updated_at})):undefined
 const cutovers=actor.role==='owner'&&!actor.staff?(await env.DB.prepare('SELECT * FROM bw_cutover_imports ORDER BY approved_at,id').all<any>()).results:undefined
 const deltas=actor.role==='owner'&&!actor.staff?(await env.DB.prepare('SELECT * FROM bw_delta_cutovers ORDER BY created_at,id').all<any>()).results.map(({io_token,io_until,...row})=>row):undefined
 const deltasources=actor.role==='owner'&&!actor.staff?(await env.DB.prepare('SELECT * FROM bw_delta_sources ORDER BY created_at,session_id,revision').all<any>()).results:undefined
 const deltafeeds=actor.role==='owner'&&!actor.staff?(await env.DB.prepare('SELECT * FROM bw_delta_feed_runs ORDER BY created_at,session_id,revision').all<any>()).results:undefined
 const faireorders=actor.role==='owner'&&!actor.staff?(await env.DB.prepare('SELECT * FROM bw_faire_orders ORDER BY brand,source_id').all<any>()).results:undefined
 const sourcehistory=actor.role==='owner'&&!actor.staff?(await env.DB.prepare('SELECT * FROM bw_import_history ORDER BY id').all<any>()).results:undefined
 const sourceimports=actor.role==='owner'&&!actor.staff?(await env.DB.prepare('SELECT * FROM bw_platform_imports ORDER BY id').all<any>()).results:undefined
 const companyRecords=actor.role==='owner'&&!actor.staff?{
  companyusers:(await env.DB.prepare('SELECT id,account_id,user_id,email,display_name,policy_json,state,revision,created_at,updated_at,erased_at FROM bw_company_members ORDER BY id').all<any>()).results,
  companyinvitations:(await env.DB.prepare('SELECT id,account_id,member_id,email,display_name,policy_json,status,expires_at,created_by,created_at,reason,revision,delivery_status FROM bw_company_invites ORDER BY id').all<any>()).results,
  repassignments:(await env.DB.prepare('SELECT id,user_id,kind,target,coverage,starts_on,ends_on,state,revision,reason,created_by,created_at,updated_at FROM bw_rep_assignments ORDER BY id').all<any>()).results,
 }:{}
 const lists=financeOnly?[]:(await Promise.all(ids.map(async id=>{if(!supplier(actor)){try{await requireCompanyRight(env.DB,actor,id,'purchasing')}catch{return []}}return readLists(env.DB,actor,id)}))).flat().map(({mine,creatorName,...row})=>({...row,lines:json(row.lines)}))
 const profileRecords = await buyingProfileExport(env.DB, actor, ids, financeOnly)
 const sourceOrderIds=new Set(orders.flatMap(order=>order.prebookRelease?[order.prebookRelease.orderId]:[]))
 const cardRows=(await env.DB.prepare('SELECT value_json,revision FROM bw_card_payments').all<{value_json:string;revision:string}>()).results.map(row=>({...JSON.parse(row.value_json),revision:row.revision})).filter(row=>ids.includes(row.accountId)&&(orderIds.has(row.orderId)||sourceOrderIds.has(row.orderId)))
 const cardIds=new Set(cardRows.map(row=>row.id)),cardEvents=(await env.DB.prepare('SELECT * FROM bw_card_events').all<{id:string;payment_id:string;created_at:string;value_json:string}>()).results.filter(row=>cardIds.has(row.payment_id))
 const stockRecords=actor.role==='owner'||actor.role==='admin'?{stockwindows:JSON.parse((await env.DB.prepare("SELECT value_json FROM bw_settings WHERE key='stock-windows'").first<{value_json:string}>())?.value_json??'[]'),stockwatches:(await env.DB.prepare('SELECT * FROM bw_stock_watches ORDER BY id').all<any>()).results,stocknotices:(await env.DB.prepare('SELECT * FROM bw_stock_notices ORDER BY id').all<any>()).results}:{}
 const financial = await creditRecords(env.DB)
 const inScope = (row: { accountId: string; orderId: string }) => ids.includes(row.accountId) && orderIds.has(row.orderId)
 const credits = financial.credits.filter(inScope), applications = financial.applications.filter(inScope), allocations = financial.allocations.filter(inScope), refunds = financial.refunds.filter(inScope)
 const refundById = new Map(refunds.map(refund => [refund.id, refund]))
 const refundEvents = (await env.DB.prepare('SELECT id,refund_id,created_at,value_json FROM bw_refund_events ORDER BY created_at,id').all<{id:string;refund_id:string;created_at:string;value_json:string}>()).results.filter(row => refundById.has(row.refund_id))
 const tracking=(await env.DB.prepare('SELECT value_json,revision FROM bw_tracking_packages').all<{value_json:string;revision:string}>()).results.map(row=>({...JSON.parse(row.value_json),revision:row.revision})).filter(p=>orderIds.has(p.orderId)&&(!actor.staff||actor.staff.warehouses==='all'||p.warehouses.every((w:string)=>actor.staff!.warehouses.includes(w)))).map(p=>financialFields('tracking',{...p,lines:json(p.lines),warehouses:json(p.warehouses),events:json(p.events)}))
 const campaignRecords=actor.role==='owner'&&!actor.staff?{campaigns:(await env.DB.prepare('SELECT * FROM bw_campaigns ORDER BY id').all<any>()).results,campaignsegments:(await env.DB.prepare('SELECT * FROM bw_campaign_segments ORDER BY id').all<any>()).results,campaignrecipients:(await env.DB.prepare('SELECT * FROM bw_campaign_deliveries ORDER BY id').all<any>()).results}:{}
 const qboobservations=(await env.DB.prepare('SELECT * FROM bw_qbo_invoices WHERE account_id IN (SELECT value FROM json_each(?)) ORDER BY id').bind(JSON.stringify(ids)).all<{id:string;order_id:string;value_json:string;revision:string}>()).results.map(row=>financialFields('qboobservations',{...JSON.parse(row.value_json),orderId:row.order_id,revision:row.revision}))
 const xeroobservations=(await env.DB.prepare('SELECT * FROM bw_xero_invoices WHERE account_id IN (SELECT value FROM json_each(?)) ORDER BY id').bind(JSON.stringify(ids)).all<{id:string;order_id:string;value_json:string;revision:string}>()).results.map(row=>financialFields('xeroobservations',{...JSON.parse(row.value_json),orderId:row.order_id,revision:row.revision}))
 const prebooks=!actor.staff&&!financeOnly&&(!actor.company||actor.company.locations==='all')?(await env.DB.prepare('SELECT value_json,revision FROM bw_prebooks WHERE account_id IN (SELECT value FROM json_each(?)) ORDER BY id').bind(JSON.stringify(ids)).all<{value_json:string;revision:string}>()).results.map(row=>{const value=JSON.parse(row.value_json);return {id:value.id,accountId:value.accountId,revision:row.revision,state:value.state,season:value.season.name,currency:value.currency,totalCents:value.totalCents,depositRequiredCents:value.deposit.requiredCents,snapshot:row.value_json}}):[]
 const records = { ...stockRecords,prebooks,tracking,...campaignRecords,
  ordernoticepreferences:(await noticePreferences(env,actor)).accounts.flatMap(account=>account.kinds.map(kind=>({accountId:account.id,kind:kind.kind,enabled:kind.enabled}))),
  ordernotices:(await orderNoticeRecords(env,actor)).map(row=>({...row,details:json(row.details)})),
  returnclaims:(await returnRecords(env.DB)).filter(row=>inScope(row)&&!actor.staff).map(row=>financialFields('returnclaims',{...row,basis:json(row.basis),original:json(row.original),replacement:json(visibleReplacement(row.replacement,actor)),decision:json(row.decision?{...row.decision,by:supplier(actor)?row.decision.by:'supplier'}:undefined),receipts:json(supplier(actor)?row.receipts:row.receipts.map(receipt=>({...receipt,by:'supplier',inspection:receipt.inspection?{...receipt.inspection,by:'supplier'}:undefined}))),history:supplier(actor)?json(row.history):'',createdBy:supplier(actor)?row.createdBy:'company buyer'})),
  creditnotes: credits.map(credit => financialFields('creditnotes', { ...credit,freightBasis:json(credit.freightBasis), path: `/api/barrow/credits/${credit.id}` })),
  creditlines: credits.flatMap(credit => credit.lines.map((line, index) => ({ id: `${credit.id}:${index + 1}`, creditId: credit.id, revision: credit.revision, accountId: credit.accountId, orderId: credit.orderId, orderRevision: credit.orderRevision, returnId: credit.returnId, line: line.line, sku: line.sku, quantity: line.quantity, currency: credit.currency, amountCents: line.amountCents, basis: json(line.basis), original: json(line.original) }))),
  creditapplications: applications.map(application => financialFields('creditapplications', application)),
  cardallocations: allocations.map(allocation => financialFields('cardallocations', allocation)),
  refunds: refunds.map(refund => financialFields('refunds', { ...refund, path: `/api/barrow/refunds/${refund.id}` })),
  qboobservations,
  xeroobservations,
  refundevents: refundEvents.map(row => {
   const refund = refundById.get(row.refund_id)!, event = JSON.parse(row.value_json)
   return financialFields('refundevents', { ...event, id: row.id, refundId: row.refund_id, refundRevision: refund.revision, creditId: refund.creditId, accountId: refund.accountId, orderId: refund.orderId, paymentId: refund.paymentId, providerPaymentId: refund.providerPaymentId, providerRefundId: event.providerRefundId ?? refund.providerRefundId, currency: refund.currency, amountCents: refund.amountCents, createdAt: row.created_at })
  }),
  cardpayments:cardRows.map(row=>Object.fromEntries(columns.cardpayments.map(key=>[key,row[key]??'']))),
  cardevents:cardEvents.map(row=>({id:row.id,paymentId:row.payment_id,createdAt:row.created_at,...JSON.parse(row.value_json)})),
  ...profileRecords,...companyRecords,
  lists,...(faireorders?{faireorders}:{}),...(sourcehistory?{sourcehistory,sourceimports}:{}),
  ...(deltas?{deltas,deltasources,deltafeeds}:{}),
  ...(cutovers?{cutovers}:{}),
  ...(reptargets?{reptargets}:{}),
  ...applicationRecords,
  ...(resalecertificates ? { resalecertificates } : {}),
  ...terms,
  ...(quotedeliveries?{quotedeliveries}:{}),
  confirmations: confirmations.filter(row=>orderIds.has(row.order_id)).map(row => ({orderId:row.order_id,number:row.number,stage:row.stage,recordedAt:row.created_at,snapshot:row.value_json,pdf:`/api/barrow/orders/${row.order_id}/confirmations/${row.number}.pdf`,csv:`/api/barrow/orders/${row.order_id}/confirmations/${row.number}.csv`})),
  accounts: selected.map(({ id, revision, value }) => ({ priceRevisions:json(financeOnly?undefined:value.priceRevisions), usdConversion:json(value.usdConversion), id, revision, name: value.name, email: value.email, pierCustomerId: value.pierCustomerId, termsDays: value.termsDays, minimumCents: value.minimumCents, currency: value.currency??'USD', city: value.city ?? '', state: value.state ?? '', lifecycle: value.lifecycle ?? 'active', channel: value.channel ?? '', territory: value.territory ?? '', assignedRep: value.assignedRep ?? '', catalogs: json(value.catalogs), providerReferences: json(value.providerReferences), tags: json(value.tags) })),
  prices: (financeOnly?[]:selected).flatMap(({ id, revision, value }) => value.prices.map(price => ({ accountId: id, accountRevision: revision, sku: price.sku, currency: value.currency??'USD', unitCents: price.unitCents, msrpCents: price.msrpCents??'', minQty: price.minQty, casePack: price.casePack ?? '', increment: price.increment ?? '', units: json(price.units), pricing: json(price.pricing) }))),
  orderreleases: orders.flatMap(order => {
   const group = order.releaseGroup
   if (!group || order.status === 'superseded') return []
   return [financialFields('orderreleases', {
    id: `${group.id}:${group.position}`, revision: order.revision, accountId: order.accountId,
    groupId: group.id, groupReference: group.reference, position: group.position, groupCount: group.count,
    orderId: order.id, status: order.status, currency: currency(order), reference: order.reference,
    shipToId: order.shipTo?.id, requestedDate: order.requestedDate, cancelAfter: order.cancelAfter,
    minimumCents: group.minimumCents, merchandiseCents: order.lines.reduce((sum, line) => sum + lineCents(line), 0),
    shippingCents: order.delivery?.totalCents ?? 0, totalCents: order.totalCents,
    pierOrigin: order.pierOrigin, pierOrderId: order.pierOrderId, pierReference: order.pierReference,
   })]
  }),
  orders: orders.map(order => ({checkout:order.checkout??null,prebook:order.prebook??null,prebookRelease:order.prebookRelease??null, usdConversion:json(order.usdConversion), sellThrough: order.sellThrough ?? null, buyingProfile: order.buyingProfile ?? null, ...orderProfileExport(order), id: order.id, revision: order.revision, accountId: order.accountId, accountRevision: order.accountRevision, customerName: order.customerName, status: order.status, currency: currency(order), totalCents: order.totalCents, termsDays: order.termsDays, reference: order.reference, releaseGroup: json(releaseGroupLink(order)), poRelease: order.poRelease ? `${order.poRelease.number} of ${order.poRelease.of}` : '', requestedDate: order.requestedDate ?? '', cancelAfter: order.cancelAfter ?? '', deliveryLocation: order.deliveryLocation ?? '', instructions: order.instructions ?? '', preparedBy: order.preparedBy, preparedAt: order.preparedAt, submittedBy: order.submittedBy ?? '', companyPreparedBy:order.companyPreparedBy??'',companyApprovedBy:order.companyApprovedBy??'',companyApprovedAt:order.companyApprovedAt??'',approvedBy: order.approvedBy ?? '', approvedAt: order.approvedAt ?? '', replaces: order.replaces ?? '', supersededBy: order.supersededBy ?? '', reorderedFrom: order.reorderedFrom ?? '', pierOrigin: order.pierOrigin ?? '', pierOrderId: order.pierOrderId ?? '', pierReference: order.pierReference ?? '', invoiceNumber: order.invoice?.number ?? '', document: order.document ? `/api/barrow/orders/${order.id}/document` : '', quote: order.quote ? `${order.quote.id} r${order.quote.revision}` : '', billTo: json(order.billTo), shipTo: json(order.shipTo), delivery:json(order.delivery), merchandiseCents:order.lines.reduce((sum,line)=>sum+lineCents(line),0), shippingCents:order.delivery?.totalCents??0, substitutions:json(order.substitutions), fromSubstitution:json(order.fromSubstitution), fromReturn:json(order.fromReturn) })),
  lines: orders.flatMap(order => order.lines.map((line, index) => ({ ...orderProfileExport(order), orderId: order.id, line: index + 1, sku: line.sku, name: line.name, pierItemId: line.itemId, buyerSku: line.buyerSku ?? '', quantity: line.quantity, unit: line.unit ?? '', baseQuantity: line.baseQuantity ?? String(line.quantity), baseUnit: line.baseUnit ?? '', conversion: line.conversion ?? '', currency: currency(order), unitCents: line.unitCents, lineCents: lineCents(line), pricing: json(line.pricing), promotion:json(line.promotion), substitutedFrom:json(line.substitutedFrom) }))),
  invoices: orders.filter(order => order.invoice).map(order => ({ ...orderProfileExport(order), number: order.invoice!.number, orderId: order.id, accountId: order.accountId, issuedAt: order.invoice!.issuedAt, dueAt: order.invoice!.dueAt, currency: currency(order), totalCents: order.totalCents, csv: `/api/barrow/invoices/${order.id}.csv` })),
  documents: orders.filter(order => order.document && documentIds.has(order.id)).map(order => ({ orderId: order.id, name: order.document!.name, type: order.document!.type, bytes: order.document!.size, sha256: order.document!.sha256, uploadedBy: order.document!.uploadedBy, uploadedAt: order.document!.uploadedAt, path: `/api/barrow/orders/${order.id}/document` })),
  quotes: quotes.map(quote => { const latest = quote.revisions.at(-1); return { id: quote.id, revision: quote.revision, accountId: quote.accountId, customerName: quote.customerName, status: quote.status, currency: quote.currency, latestRevision: latest?.number ?? 0, validUntil: latest?.validUntil ?? '', termsDays: latest?.termsDays ?? '', shipping: latest?.shipping ?? '', basisCents: latest?.basisCents ?? quoted(quote), totalCents: quoted(quote), requestedBy: quote.requestedBy, requestedAt: quote.requestedAt, acceptedRevision: quote.accepted?.revision ?? '', acceptedBy: quote.accepted?.by ?? '', acceptedAt: quote.accepted?.at ?? '', orderId: quote.accepted?.orderId ?? '', delivery:json(latest?.delivery), shippingCents:latest?.delivery?.totalCents??0, deliveredTotalCents:quoted(quote)+(latest?.delivery?.totalCents??0) } }),
  // The supplier's discount approval is an internal decision: buyer exports leave it blank.
  quotelines: quotes.flatMap(quote => quote.revisions.flatMap(revision => revision.lines.map((line, index) => ({ quoteId: quote.id, quoteRevision: revision.number, line: index + 1, sku: line.sku, name: line.name, quantity: line.quantity, unit: line.unit ?? '', currency: quote.currency, basisUnitCents: line.basisUnitCents, basisLineCents: line.basisLineCents, discountBps: line.discountBps ?? '', negotiatedUnitCents: line.negotiatedUnitCents ?? '', unitCents: line.unitCents, lineCents: lineCents(line), pricing: json(line.pricing), proposedBy: revision.proposedBy, proposedAt: revision.proposedAt, discountApprovedBy: supplier(actor)&&!actor.staff ? revision.approval?.by ?? '' : '', discountApprovedAt: supplier(actor)&&!actor.staff ? revision.approval?.at ?? '' : '' })))),
  quotemessages: entries.map(row => ({ id: row.id, quoteId: row.quoteId, accountId: row.accountId, quoteRevision: row.quoteRevision, visibility: row.kind === 'internal' ? 'internal' : 'buyer-visible', side: row.side, authorId: row.authorId, authorEmail: row.authorEmail, body: row.body, createdAt: row.at, attachmentName: row.attachment?.name ?? '', attachmentType: row.attachment?.type ?? row.erasedAttachment?.type ?? '', attachmentBytes: row.attachment?.size ?? row.erasedAttachment?.size ?? '', attachmentSha256: row.attachment?.sha256 ?? row.erasedAttachment?.sha256 ?? '', attachmentPath: row.attachment?.path ?? '' })),
  locations: locations.map(row => { const value = JSON.parse(row.value_json); return { id: row.id, revision: row.revision, accountId: row.account_id, kind: row.kind, default: row.is_default ? 'yes' : 'no', archived: row.archived ? 'yes' : 'no', name: value.name, line1: value.line1 ?? '', line2: value.line2 ?? '', city: value.city ?? '', state: value.state ?? '', zip: value.zip ?? '', jurisdiction: row.kind === 'ship-to' ? `US-${value.state}` : '', deliveryInstructions: value.deliveryInstructions ?? '', exemptionReference: value.exemption?.reference ?? '', exemptionState: value.exemption?.state ?? '', email: value.email ?? '', phone: value.phone ?? '', role: value.role ?? '' } }),
  ...(followups ? { followups: followups.map(row => ({...row, nextActionDraft: json(row.nextActionDraft), contacts: json(row.contacts), plan: json(row.plan)})) } : {}),
  ...(supplier(actor) && (!actor.staff || actor.staff.role === 'finance') ? { invoicereminders: await invoiceReminderRows(env.DB, [...orderIds]) } : {}),
  ...(audit ? { audit: audit.map(row => ({ id: row.id, subjectId: row.subject_id, actorId: row.actor_id, action: row.action, createdAt: row.created_at, accountId: row.account_id ?? '', orderId: row.order_id ?? '', revision: row.revision ?? '' })) } : {}),
 }
 const totals = [...new Set([...orders.map(currency), ...quotes.map(quote => quote.currency), ...credits.map(row => row.currency), ...applications.map(row => row.currency), ...allocations.map(row => row.currency), ...refunds.map(row => row.currency)])].sort().map(code => {
  const mine = orders.filter(order => currency(order) === code), invoiced = mine.filter(order => order.invoice), offered = quotes.filter(quote => quote.currency === code)
  const creditRows = credits.filter(row => row.currency === code), applicationRows = applications.filter(row => row.currency === code), allocationRows = allocations.filter(row => row.currency === code), refundRows = refunds.filter(row => row.currency === code)
  const refundCents = (statuses: string[]) => refundRows.filter(row => statuses.includes(row.status)).reduce((sum, row) => sum + row.amountCents, 0)
  return { currency: code, orders: mine.length, orderCents: mine.filter(order=>!order.prebookRelease).reduce((sum, order) => sum + order.totalCents, 0),documentCents:mine.reduce((sum,order)=>sum+order.totalCents,0),commitments:mine.filter(order=>order.prebook).length,commitmentCents:mine.filter(order=>order.prebook).reduce((sum,order)=>sum+order.totalCents,0),releases:mine.filter(order=>order.prebookRelease).length,releaseCents:mine.filter(order=>order.prebookRelease).reduce((sum,order)=>sum+order.totalCents,0), invoices: invoiced.length, invoiceCents: invoiced.reduce((sum, order) => sum + order.totalCents, 0), quotes: offered.length, quoteCents: offered.reduce((sum, quote) => sum + quoted(quote), 0), credits: creditRows.length, creditCents: creditRows.reduce((sum, row) => sum + row.amountCents, 0), creditApplications: applicationRows.length, appliedCreditCents: applicationRows.reduce((sum, row) => sum + row.amountCents, 0), cardAllocations: allocationRows.length, allocatedCardCents: allocationRows.reduce((sum, row) => sum + row.amountCents, 0), refunds: refundRows.length, refundedCents: refundCents(['succeeded']), pendingRefundCents: refundCents(['requested','pending']), failedRefundCents: refundCents(['failed']), cancelledRefundCents: refundCents(['cancelled']) }
 })
 const counts = Object.fromEntries(Object.entries(records).map(([kind, list]) => [kind, list.length]))
 return { manifest: { format: 'barrow-commercial-export', version: 1, exportedAt: (await now()).toISOString(), scope: actor.staff?'staff':supplier(actor) ? 'installation' : 'buyer', accountIds: ids, counts, totals }, ...records }
}

export async function exportResponse(env: Bindings, actor: Actor, kind: Kind | 'json') {
 if (kind==='applications' || kind==='applicationdocuments') {
  const access=applicationAccess(actor)
  if(actor.staff && (access!=='review' && !(access==='documents' && kind==='applicationdocuments')) || !supplier(actor) && !(await accounts(env.DB,actor)).length) fail('FORBIDDEN','Your current sign-in is not entitled to this application export.',403)
 }
 const data = await commercialExport(env, actor)
 const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
 if (kind === 'json') return new Response(JSON.stringify(data, null, 2), { headers: { ...headers, 'content-type': 'application/json; charset=utf-8', 'content-disposition': 'attachment; filename="barrow-export.json"' } })
 const list = (data as unknown as Record<Kind, Record<string, unknown>[] | undefined>)[kind]
 if (!list) fail('FORBIDDEN', kind === 'resalecertificates' ? 'Your sign-in does not have access to the resale certificate register.' : 'Staff records are available to the supplier only.', 403)
 return new Response(csvText([columns[kind], ...list.map(row => columns[kind].map(column => ['buyingProfile','sellThrough','prebook','prebookRelease','checkout','show','locations','shipToIds'].includes(column) ? json(row[column]) : row[column]))]), { headers: { ...headers, 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="barrow-${kind}.csv"` } })
}
