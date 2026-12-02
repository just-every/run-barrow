import {ledgerComparisons as readLedgerComparisons} from './accounting/ledger-comparisons'
import { unappliedPrincipal } from './deposits'
import type { CardPayment } from './card-model'
import { paymentPromiseRows } from './payment-promises'
import { invoiceReminderRows } from './invoice-reminders'
import { usdReporting } from './currency'
import { readAccountCredit } from './credit-policy'
import { requireStaffReport } from './staff-policy'
import { creditRecords } from './credit-ledger'
// RPT-004: frozen invoice dates, verified principal allocations and applied credits.
import type { Bindings } from '../auth.server'
import { accounts } from './accounts'
import { csvText } from './cart-csv'
import { now } from './clock'
import { fail, requirePerson, requireSupplier, type Actor, type Order } from './model'
import { calendarDate, invoiceOverdueDays, reportZone } from './report-zone'
import { statementNote } from './statements'

export const financeBuckets = ['current', '1-30', '31-60', '61-90', '91+'] as const
export type FinanceBucket = typeof financeBuckets[number]
export type FinanceRow = ReturnType<typeof usdReporting> & {
 orderId: string; accountId: string; account: string; assignedRep: string; reference: string; sourceRevision: string
 invoiceNumber: string; issuedAt: string; dueAt: string; currency: string; amountCents: number
 paidCents: number; appliedCreditCents: number; outstandingCents: number; paymentSources: string; creditSources: string
 overdueDays: number; bucket: FinanceBucket; invoicePath: string; orderPath: string; statementPath: string
}
export const financeColumns = ['orderId', 'accountId', 'account', 'assignedRep', 'reference', 'invoiceNumber', 'issuedAt', 'dueAt', 'currency', 'amountCents', 'paidCents', 'appliedCreditCents', 'outstandingCents', 'paymentSources', 'creditSources', 'overdueDays', 'bucket', 'invoicePath', 'orderPath', 'statementPath', 'usdCents', 'usdConversionDate', 'usdConversionSource', 'usdRateNumerator', 'usdRateDenominator'] as const
const date = (value: string) => {
 const parsed = Date.parse(value + 'T00:00:00Z')
 if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value) fail('INPUT', 'As of must be a valid YYYY-MM-DD date.', 400)
 return value
}
const bucketFor = (days: number): FinanceBucket => days === 0 ? 'current' : days <= 30 ? '1-30' : days <= 60 ? '31-60' : days <= 90 ? '61-90' : '91+'

export async function financeReport(env: Bindings, actor: Actor, params: URLSearchParams) {
 requirePerson(actor); requireStaffReport(actor, 'finance', params); requireSupplier(actor)
 const at = await now(), timeZone = await reportZone(env.DB)
 const asOf = date(params.get('asOf') ?? calendarDate(at, timeZone))
 const filter = { accountId: params.get('accountId') ?? '', territory: params.get('territory') ?? '', assignedRep: params.get('assignedRep') ?? '' }
 const [accountRows, financial] = await Promise.all([accounts(env.DB, actor), creditRecords(env.DB)])
 const profiles = new Map(accountRows.map(account => [account.id, account.value]))
 const recorded = (instant: string) => calendarDate(new Date(instant), timeZone) <= asOf
 const records = await env.DB.prepare("SELECT value_json,revision FROM bw_orders WHERE (json_extract(value_json,'$.status')='approved' OR json_extract(value_json,'$.status')='cancelled' AND EXISTS(SELECT 1 FROM bw_credit_notes credit WHERE credit.order_id=bw_orders.id)) AND json_extract(value_json,'$.invoice') IS NOT NULL AND (?='' OR json_extract(value_json,'$.accountId')=?)").bind(filter.accountId,filter.accountId).all<{ value_json: string; revision: string }>()
 const rows: FinanceRow[] = []
 for (const record of records.results) {
  const order = JSON.parse(record.value_json) as Order, invoice = order.invoice!, profile = profiles.get(order.accountId)
  if (!profile || invoice.issuedAt > asOf || filter.accountId && order.accountId !== filter.accountId || filter.territory && (profile.territory ?? '') !== filter.territory || filter.assignedRep && profile.assignedRep !== filter.assignedRep) continue
  // Invoice dates are frozen calendar-day snapshots; changing the reporting zone never rewrites them.
  const overdueDays = invoiceOverdueDays(asOf, invoice.dueAt)
  const currency = order.currency ?? 'AUD'
  const allocations = financial.allocations.filter(row => row.accountId === order.accountId && row.orderId === order.id && row.currency === currency && recorded(row.createdAt))
  const applications = financial.applications.filter(row => row.accountId === order.accountId && row.orderId === order.id && row.currency === currency && recorded(row.createdAt))
  const paidCents = allocations.reduce((sum, row) => sum + row.amountCents, 0), appliedCreditCents = applications.reduce((sum, row) => sum + row.amountCents, 0)
  rows.push({ ...usdReporting(order,order.totalCents), orderId: order.id, accountId: order.accountId, account: order.customerName, assignedRep: profile.assignedRep ?? '', reference: order.reference, sourceRevision: record.revision,
   invoiceNumber: invoice.number, issuedAt: invoice.issuedAt, dueAt: invoice.dueAt, currency, amountCents: order.totalCents, paidCents, appliedCreditCents, outstandingCents: Math.max(0, order.totalCents - paidCents - appliedCreditCents),
   paymentSources: JSON.stringify(allocations.map(row => ({ allocationId: row.id, paymentId: row.paymentId, providerPaymentId:row.providerPaymentId??null, sourceOrderId:row.sourceOrderId??null, amountCents: row.amountCents, path: `/api/barrow/payments/${row.paymentId}` }))),
   creditSources: JSON.stringify(applications.map(row => ({ applicationId: row.id, creditId: row.creditId, amountCents: row.amountCents, path: `/api/barrow/credits/${row.creditId}` }))), overdueDays, bucket: bucketFor(overdueDays),
   invoicePath: `/api/barrow/invoices/${order.id}.csv`, orderPath: `/api/barrow/orders/${order.id}`, statementPath: `/api/barrow/statements/${order.accountId}?to=${asOf}` })
 }
 rows.sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.invoiceNumber.localeCompare(b.invoiceNumber) || a.orderId.localeCompare(b.orderId))
 const totals = [...new Set(rows.map(row => row.currency))].sort().map(currency => {
  const mine = rows.filter(row => row.currency === currency)
  const buckets = Object.fromEntries(financeBuckets.map(bucket => [bucket, mine.filter(row => row.bucket === bucket).reduce((sum, row) => sum + row.outstandingCents, 0)])) as Record<FinanceBucket, number>
  return { currency, invoices: mine.length, buckets, invoicedCents: mine.reduce((sum, row) => sum + row.amountCents, 0), paidCents: mine.reduce((sum, row) => sum + row.paidCents, 0), appliedCreditCents: mine.reduce((sum, row) => sum + row.appliedCreditCents, 0), totalCents: mine.reduce((sum, row) => sum + row.outstandingCents, 0) }
 })
 const entitledOrders = new Map(rows.map(row => [row.orderId, row]))
 const refundStatus = financial.refunds.filter(refund => {
  const order = entitledOrders.get(refund.orderId)
  return order && order.accountId === refund.accountId && order.currency === refund.currency && recorded(refund.createdAt) && recorded(refund.updatedAt)
 }).map(refund => ({ id: refund.id, creditId: refund.creditId, accountId: refund.accountId, orderId: refund.orderId, paymentId: refund.paymentId, providerPaymentId: refund.providerPaymentId, providerRefundId: refund.providerRefundId ?? '', currency: refund.currency, amountCents: refund.amountCents, status: refund.status, createdAt: refund.createdAt, updatedAt: refund.updatedAt, completedAt: refund.completedAt ?? '', latestFinancialAt: refund.latestFinancialAt, path: `/api/barrow/refunds/${refund.id}`, creditPath: `/api/barrow/credits/${refund.creditId}` }))
 const creditAccounts=await Promise.all(accountRows.filter(row=>(!filter.accountId||row.id===filter.accountId)&&(!filter.territory||row.value.territory===filter.territory)&&(!filter.assignedRep||row.value.assignedRep===filter.assignedRep)).map(row=>readAccountCredit(env,actor,row.id)))
 const depositAccounts=new Set(creditAccounts.map(row=>row.accountId))
 const depositRows=(await env.DB.prepare("SELECT p.value_json FROM bw_card_payments p JOIN bw_orders o ON o.id=p.order_id WHERE json_extract(p.value_json,'$.state')='captured' AND json_extract(o.value_json,'$.prebook') IS NOT NULL").all<{value_json:string}>()).results.map(row=>JSON.parse(row.value_json) as CardPayment).filter(row=>depositAccounts.has(row.accountId)&&row.capturedAt&&recorded(row.capturedAt))
 const deposits=depositRows.map(payment=>({id:payment.id,accountId:payment.accountId,sourceOrderId:payment.orderId,currency:payment.currency,amountCents:payment.amountCents,providerPaymentId:payment.providerPaymentId??'',capturedAt:payment.capturedAt!,unappliedCents:unappliedPrincipal(payment,{...financial,allocations:financial.allocations.filter(row=>recorded(row.createdAt)),refunds:financial.refunds.filter(row=>recorded(row.createdAt)&&recorded(row.updatedAt))}),path:`/api/barrow/payments/${payment.id}`}))
 const promises = (!actor.staff || actor.staff.role === 'finance') ? (await paymentPromiseRows(env.DB)).filter(p => entitledOrders.has(p.orderId)) : []
 const reminders = (!actor.staff || actor.staff.role === 'finance') ? await invoiceReminderRows(env.DB, [...entitledOrders.keys()]) : []
 const ledgerReconciliation=(await Promise.all(creditAccounts.map(a=>readLedgerComparisons(env.DB,a.accountId,asOf,new Map([...new Set(rows.filter(row=>row.accountId===a.accountId).map(row=>row.currency))].map(currency=>[currency,rows.filter(row=>row.accountId===a.accountId&&row.currency===currency).reduce((sum,row)=>sum+row.outstandingCents,0)])))))).flat()
 return { promises, reminders, creditAccounts, asOf, today:calendarDate(at,timeZone), timeZone, checkedAt: at.toISOString(), filter, rows, totals,
  deposits, failedPayments: null, disputedBalances: null, refundStatus, ledgerReconciliation,
  notes: {
   conversion: 'USD conversion uses the frozen, supplier-recorded dated ratio of USD cents to original currency cents, rounded half up once per displayed amount. It is not a live exchange quote; missing historical basis is not recorded. Original amounts remain unchanged.',
   amounts: `${statementNote} Aging buckets contain invoice principal less explicit card allocations and applied credits, never summed across currencies; original invoice cents remain separate. Amounts include recorded delivery and handling; tax is not calculated. Pending, failed and succeeded refunds do not restore invoice debt.`,
   dates: `Invoices issued on or before ${asOf}, inclusive. Frozen issue and due dates retain their original calendar-day semantics. Default as-of day uses ${timeZone}. Due today is current; overdue days are whole calendar days.`,
   unrecorded: 'Credit availability and source-linked exposure are current at checkedAt, separate from historical invoice aging. Other payment types, failed payments and disputed balances (PAY-011), and provider payment synchronization are not recorded. Complete QuickBooks and Xero observations compare invoice outstanding on their observed date only; differences never apply payments or rewrite native invoices. PAY-010 refunds show their latest verified status only when that snapshot is on or before the as-of day; later status snapshots are omitted.',
   access: 'Owner, admins and entitled finance staff. A rep with the finance report right reads only an account they hold today, or a territory they hold completely, through the page and CSV; another rep’s account is refused, never trimmed. Assigned rep is account metadata, not an access restriction or historical attribution.',
  },
 }
}

export async function financeCsv(env: Bindings, actor: Actor, params: URLSearchParams) {
 const report = await financeReport(env, actor, params)
 const refundColumns = ['id', 'creditId', 'accountId', 'orderId', 'paymentId', 'providerPaymentId', 'providerRefundId', 'currency', 'amountCents', 'status', 'createdAt', 'updatedAt', 'completedAt', 'latestFinancialAt', 'path', 'creditPath'] as const
 return new Response(csvText([[...financeColumns], ...report.rows.map(row => financeColumns.map(column => row[column])), [], ['current credit exposure'], ['accountId','currency','limitCents','exposureCents','availableCents','openOrdersCents','unpaidInvoicesCents','depositsCents','checkedAt','sources'], ...report.creditAccounts.map(row=>[row.accountId,row.currency,row.limitCents,row.exposureCents,row.availableCents,row.openOrdersCents,row.unpaidInvoicesCents,row.depositsCents,report.checkedAt,JSON.stringify(row.sources)]), [],['seasonal deposits'],['id','accountId','sourceOrderId','currency','amountCents','providerPaymentId','capturedAt','unappliedCents'],...report.deposits.map(row=>[row.id,row.accountId,row.sourceOrderId,row.currency,row.amountCents,row.providerPaymentId,row.capturedAt,row.unappliedCents]), [], ['buyer promises'], ['id','accountId','orderId','invoiceNumber','currency','amountCents','dueDate','timeZone','state','sourceRevision','pause'], ...report.promises.map(p=>[p.id,p.accountId,p.orderId,p.invoiceNumber,p.currency,p.amountCents,p.dueDate,p.timeZone,p.state,p.sourceRevision,JSON.stringify(p.pause??null)]), [], ['refunds'], [...refundColumns], ...report.refundStatus.map(row => refundColumns.map(column => row[column])), [], ['Accounting dated comparisons'], ['provider','accountId','tenant','runId','asOf','observedAt','currency','nativeCents','ledgerCents','differenceCents','status','sourceIds'], ...report.ledgerReconciliation.map(row=>[row.provider,row.accountId,row.tenant,row.runId,row.asOf,row.observedAt,row.currency,row.nativeCents,row.ledgerCents,row.differenceCents,row.status,JSON.stringify(row.sources)]), [], ['asOf', report.asOf, 'timeZone', report.timeZone], ...Object.entries(report.notes).map(([name, note]) => [name, note])]), {
  headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="barrow-finance-${report.asOf}.csv"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
 })
}
