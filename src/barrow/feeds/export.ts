import { Buffer } from 'node:buffer'
import { digest } from '../digest'
import { confirmationCsv, confirmationCsvRows, displayedConfirmationColumns, readConfirmations } from '../confirmations'
import { csvText } from '../cart-csv'
import { fail, type Order } from '../model'
import { fullyReserved } from '../pier'
import { openSftp } from './transport'
import type { SftpConnection, SftpEntry } from './types'
import { feedCsv, feedPath, validateFeedConfig, type FeedConfiguration, type FeedDelivery, type FeedLayout, type FeedSnapshot } from './layout'

export type ExportCutoff = {sessionId:string;cutoffAt:string;signedoffAt:string;excludedOrders:string[];accountIds:string[]}
/** Root must acquire a durable session lease, persist prepareExports(), then fence EVERY effect. */
export type ExportFence = {claim(delivery:FeedDelivery):Promise<boolean>;canPublish?(delivery:FeedDelivery):Promise<boolean>;settle?(delivery:FeedDelivery):Promise<void>;assertActive():Promise<void>}
const BATCH=20
export async function feedDestination(config:FeedConfiguration) {
 const c=config.connection
 return digest(JSON.stringify([c.host,c.port,c.username,c.hostKey,c.exportDirectory.replace(/\/$/,''),c.ackDirectory.replace(/\/$/,'')]))
}
function eligible(order:Order,cutoff:ExportCutoff) {
 try {
  return cutoff.accountIds.includes(order.accountId)&&!cutoff.excludedOrders.includes(order.id)
   &&Date.parse(order.preparedAt)>=Date.parse(cutoff.cutoffAt)&&Date.parse(order.preparedAt)>=Date.parse(cutoff.signedoffAt)
   &&Boolean(order.approvedBy&&!order.approvedBy.startsWith('agent:')&&order.approvedAt&&Date.parse(order.approvedAt)>=Date.parse(cutoff.cutoffAt))
   &&order.status==='approved'&&Boolean(order.pierOrderId)&&fullyReserved({lines:order.reservation},order.lines)
 }catch{return false}
}
/** Creates no external effect. The returned immutable bytes/identity must be persisted under CAS before IO. */
export async function prepareExports(db:D1Database,snapshot:FeedSnapshot,cutoff:ExportCutoff):Promise<FeedSnapshot> {
 const config=validateFeedConfig(snapshot.config),layout=config.layout
 if(!snapshot.consent||!layout||layout.id!==config.layoutId)fail('FEED_CONSENT','Sign off the destination and an exact saved confirmation layout before exporting.',409)
 if(!Number.isFinite(Date.parse(cutoff.cutoffAt))||!Number.isFinite(Date.parse(cutoff.signedoffAt)))fail('FEED_CUTOFF','A signed-off cutoff and native-order watermark are required.',409)
 if(config.accountIds.length!==cutoff.accountIds.length||config.accountIds.some(id=>!cutoff.accountIds.includes(id)))fail('FEED_SCOPE','The feed account scope differs from the signed-off session.',409)
 const result=structuredClone(snapshot),target=await feedDestination(config)
 result.deliveries??=[]
 for(const delivery of result.deliveries) {
  if(delivery.destination!==target)fail('FEED_DESTINATION','Retained deliveries belong to a different signed-off destination.',409)
  if(delivery.state==='processed')continue
  const row=await db.prepare('SELECT value_json,revision FROM bw_orders WHERE id=?').bind(delivery.orderId).first<{value_json:string;revision:string}>()
  if(!row||row.revision!==delivery.orderRevision||!eligible({...JSON.parse(row.value_json),revision:row.revision},cutoff))delivery.error='FEED_ORDER_CHANGED'
 }
 const excluded=[...cutoff.excludedOrders,...result.deliveries.map(delivery=>delivery.orderId)]
 const rows=await db.prepare(`SELECT value_json,revision FROM bw_orders WHERE account_id IN (SELECT value FROM json_each(?))
  AND id NOT IN (SELECT value FROM json_each(?)) AND json_extract(value_json,'$.status')='approved'
  AND json_extract(value_json,'$.preparedAt')>=? AND json_extract(value_json,'$.preparedAt')>=?
  ORDER BY json_extract(value_json,'$.preparedAt'),id LIMIT 21`).bind(JSON.stringify(cutoff.accountIds),JSON.stringify(excluded),cutoff.cutoffAt,cutoff.signedoffAt).all<{value_json:string;revision:string}>()
 result.moreOrders=rows.results.length>BATCH
 for(const row of rows.results.slice(0,BATCH)) {
  const order:Order={...JSON.parse(row.value_json),revision:row.revision}
  if(!eligible(order,cutoff))continue
  const delivery=await freezeExport(db,order,layout,cutoff.sessionId,target)
  if(delivery)result.deliveries.push(delivery)
 }
 if(new TextEncoder().encode(JSON.stringify(result)).byteLength>1_800_000)fail('FEED_CUSTODY_LIMIT','Retained feed and export custody exceeds the session storage limit.',409)
 return result
}

/** Only a fully reserved, human-approved native order with its exact acceptance snapshot can leave Barrow. */
export async function freezeExport(db:D1Database,order:Order,layout:FeedLayout,feedId:string,target:string,exactColumns=false):Promise<FeedDelivery|undefined> {
 if(order.status!=='approved'||!order.approvedBy||order.approvedBy.startsWith('agent:')||!order.pierOrderId||!fullyReserved({lines:order.reservation},order.lines))return
 const record=(await readConfirmations(db,order.id)).findLast(confirmation=>confirmation.stage==='accepted')
 if(!record||record.snapshot.accountId!==order.accountId||record.snapshot.totalCents!==order.totalCents||JSON.stringify(record.snapshot.lines)!==JSON.stringify(order.lines))return
 const approval=await db.prepare(`SELECT 1 AS found FROM bw_audit WHERE subject_id=? AND action='order.approved' AND actor_id=? AND json_extract(context_json,'$.revision')=?`).bind(order.id,order.approvedBy,record.snapshot.orderRevision).first()
 if(!approval)return
 const id=await digest(JSON.stringify([feedId,target,order.id]))
 const columns=exactColumns?layout.columns:displayedConfirmationColumns(record,layout.columns)
 const rows=layout.shape==='per-line'
  ? [[...columns],...confirmationCsvRows(record,columns)]
  : feedCsv(new TextEncoder().encode(confirmationCsv(record,layout)))
 const csv=csvText([['delivery_identity','native_order','native_order_revision','confirmation_revision',...rows[0]],...rows.slice(1).map(cells=>[id,order.id,order.revision,record.snapshot.orderRevision,...cells])])
 return {id,destination:target,orderId:order.id,orderRevision:order.revision,confirmationRevision:record.snapshot.orderRevision,confirmation:record.number,layout:structuredClone(layout),filename:`barrow-${id}.csv`,bytesBase64:Buffer.from(csv,'utf8').toString('base64'),sha256:await digest(csv),preparedAt:order.preparedAt,state:'pending'}
}

function acknowledgment(bytes:Uint8Array,json:boolean,delivery:FeedDelivery):boolean {
 try {
  let value:Record<string,unknown>
  if(json)value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
  else {
   const rows=feedCsv(bytes),headers=['identity','orderId','orderRevision','status']
   if(rows.length!==2||rows[0].join(',')!==headers.join(',')||rows[1].length!==4)return false
   value=Object.fromEntries(headers.map((header,index)=>[header,rows[1][index]]))
  }
  return Boolean(value&&value.identity===delivery.id&&value.orderId===delivery.orderId&&value.orderRevision===delivery.orderRevision&&value.status==='processed')
 }catch{return false}
}
/** Reads processed acknowledgments and resends the same retained filename and bytes. */
export async function deliverExports(snapshot:FeedSnapshot,secrets:string|undefined,fence:ExportFence,at:string):Promise<FeedSnapshot> {
 if(!snapshot.consent)fail('FEED_CLAIM','A signed-off feed and durable export claim are required.',409)
 const result=structuredClone(snapshot)
 await reconcileFiles(result.config,result.deliveries,fence,secrets,at)
 return result
}

export async function reconcileFiles(config:FeedConfiguration,deliveries:FeedDelivery[],fence:ExportFence,secrets:string|undefined,at:string) {
 config=validateFeedConfig(config)
 const target=await feedDestination(config)
 if(!Number.isFinite(Date.parse(at)))fail('FEED_TIME','Record a valid delivery attempt timestamp.',400)
 await fence.assertActive()
 const pending=deliveries.filter(delivery=>delivery.state!=='processed'&&(fence.canPublish||delivery.error!=='FEED_ORDER_CHANGED')).slice(0,BATCH)
 if(!pending.length)return
 const connection=await openSftp(config.connection,secrets)
 try {
  await fence.assertActive()
  const acks=await connection.list(config.connection.ackDirectory)
  await fence.assertActive()
  const exports=await connection.list(config.connection.exportDirectory)
  for(const delivery of pending) {
   if(delivery.destination!==target)fail('FEED_DESTINATION','This export belongs to a different approved destination.',409)
   await reconcileFile(connection,config,delivery,acks,exports,fence,at)
   await fence.settle?.(delivery)
  }
 }finally{await connection.close()}
}

async function reconcileFile(connection:SftpConnection,config:FeedConfiguration,delivery:FeedDelivery,acks:SftpEntry[],exports:SftpEntry[],fence:ExportFence,at:string) {
 const bytes=Buffer.from(delivery.bytesBase64,'base64')
 const checksum=[...new Uint8Array(await crypto.subtle.digest('SHA-256',Uint8Array.from(bytes)))].map(value=>value.toString(16).padStart(2,'0')).join('')
 if(checksum!==delivery.sha256||delivery.filename!==`barrow-${delivery.id}.csv`)fail('FEED_CUSTODY','Retained export custody does not match its immutable identity.',409)
 await fence.assertActive()
 if(!await fence.claim(delivery))fail('FEED_CLAIM','The exact retained export was not claimed for this active session.',409)
 const matchingNames=acks.filter(file=>!file.directory&&(file.name===`${delivery.filename}.ack.json`||file.name===`${delivery.filename}.ack.csv`))
 for(const ack of matchingNames) {
  if(ack.size>16*1024)continue
  await fence.assertActive()
  const contents=await connection.read(feedPath(config.connection.ackDirectory,ack.name),16*1024)
  if(acknowledgment(contents,ack.name.endsWith('.json'),delivery)) {
   delivery.state='processed';delivery.processedAt=at;delete delivery.error;return
  }
 }
 if(matchingNames.length){delivery.error='FEED_ACK_INVALID';return}
 if(fence.canPublish&&!await fence.canPublish(delivery))return
 const final=feedPath(config.connection.exportDirectory,delivery.filename)
 await fence.assertActive()
 const entry=exports.find(file=>file.name===delivery.filename)
 if(entry) {
  if(entry.directory||entry.size!==bytes.byteLength){delivery.error='FEED_DESTINATION_CONFLICT';return}
  const existing=await connection.read(final,bytes.byteLength)
  if(Buffer.compare(Buffer.from(existing),bytes)!==0){delivery.error='FEED_DESTINATION_CONFLICT';return}
 } else {
  const temporary=feedPath(config.connection.exportDirectory,`${delivery.filename}.part`)
  await connection.write(temporary,bytes)
  await fence.assertActive()
  if(fence.canPublish&&!await fence.canPublish(delivery))return
  await connection.rename(temporary,final)
 }
 delivery.state='sent';delivery.sentAt??=at;delete delivery.error
}
