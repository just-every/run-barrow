import { companyOrderScope } from '../company-access'
import { fail, requirePerson, type Actor } from '../model'
import type { HistoryDocument } from './sparklayer'

export async function readNuorderOrders(db: D1Database, actor: Actor, query: URLSearchParams) {
 requirePerson(actor)
 if (actor.staff) fail('FORBIDDEN','Imported orders are available to suppliers and authorized buyers.',403)
 const rawPage = query.get('page') ?? '1'
 if (!/^[1-9]\d{0,5}$/.test(rawPage)) fail('PAGE','Choose a positive page up to 999999.',400)
 const page = Number(rawPage), pageSize = 25, scope = companyOrderScope(actor)
 const accountId = query.get('accountId')
 const rows = (await db.prepare(`SELECT id,value_json FROM bw_import_history
  WHERE system='nuorder' AND document_type='order'${scope.sql}${accountId ? ' AND account_id=?' : ''}
  ORDER BY julianday(json_extract(value_json,'$.date')) DESC,source_id DESC,id DESC LIMIT ? OFFSET ?`)
  .bind(...scope.values,...(accountId ? [accountId] : []),pageSize+1,(page-1)*pageSize).all<{id:string;value_json:string}>()).results
 const orders = rows.slice(0,pageSize).map(row => {
  const {id,accountId,currency,totalCents,shippingCents,status,date,sourceFacts,lines} = JSON.parse(row.value_json) as HistoryDocument
  return {
   key:row.id,id,accountId,currency,totalCents,shippingCents,status,date,po:sourceFacts?.po ?? '',
   shipStart:sourceFacts?.shipStart ?? '',shipEnd:sourceFacts?.shipEnd ?? '',
   lines:lines.map(({sku,quantity,unitCents,openQuantity})=>({sku,quantity,unitCents,openQuantity})),
  }
 })
 return {orders,page,hasNext:rows.length>pageSize}
}
export type NuorderOrderPage = Awaited<ReturnType<typeof readNuorderOrders>>
