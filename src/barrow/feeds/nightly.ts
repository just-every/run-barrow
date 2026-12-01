import type { Bindings } from '../../auth.server'
import { audit, changed, commit } from '../access'
import { commercialAuditEvent } from '../audit-event'
import { now } from '../clock'
import { fail, Problem, text, type Actor, type Order } from '../model'
import { stableId } from '../imports/validation'
import { feedDestination, freezeExport, reconcileFiles } from './export'
import type { FeedConfiguration, FeedDelivery } from './layout'
import { activeCutover, activeNightlyAccount, nextNight, nightlyFeed, nightlyOwner, readNightlyFeed, type NightlyFeed } from './nightly-settings'

const HOUR_MS=60*60*1000
const LEASE_MS=10*60*1000
const BATCH=10
const canRun = `enabled=1 AND ${activeNightlyAccount('bw_nightly_feeds.account_id')}
 AND NOT ${activeCutover('bw_nightly_feeds.account_id')}
 AND EXISTS(SELECT 1 FROM oa_operators o WHERE o.id=owner_id AND o.version=owner_version AND o.role='owner' AND o.status='active')`
type Retry = {actor:Actor;orderId:string;reason:string}

export async function dispatchNightlyFeeds(env:Bindings,at:Date) {
 if(env.RER_DEMO==='1')return
 const due=await env.DB.prepare(`SELECT * FROM bw_nightly_feeds WHERE ${canRun} AND next_at<=? AND lease_until<=? ORDER BY next_at,account_id LIMIT 10`)
  .bind(at.toISOString(),Date.now()).all<NightlyFeed>()
 for(const feed of due.results)await runFeed(env,feed,at)
}

export async function retryNightlyDelivery(env:Bindings,actor:Actor,input:{accountId:string;orderId:string;reason:string}) {
 nightlyOwner(actor)
 const accountId=stableId(input?.accountId),orderId=stableId(input?.orderId,'Order ID'),reason=text(input?.reason,'Retry reason',500)
 const feed=await nightlyFeed(env.DB,accountId)
 if(!feed)fail('NOT_FOUND','Nightly export schedule not found.',404)
 if(env.RER_DEMO==='1')fail('SFTP_DEMO','Merchant SFTP connections are disabled in demo installations.',409)
 if(!await runFeed(env,feed,await now(),{actor,orderId,reason}))fail('FEED_BUSY','Enable the schedule and refresh the outstanding delivery before retrying.')
 return readNightlyFeed(env,actor,accountId)
}

async function runFeed(env:Bindings,feed:NightlyFeed,at:Date,retry?:Retry) {
 const db=env.DB,accountId=feed.account_id,stamp=at.toISOString(),token=crypto.randomUUID()
 const config=JSON.parse(feed.config_json) as FeedConfiguration
 const source=retry?'feed.nightly-retry':'feed.nightly-schedule'
 const event=(subject:string,action:string,revision:string,reason:string,orderId?:string)=>{
  const context={accountId,orderId,revision,source,reason}
  if(retry)return audit(db,retry.actor,subject,action,context)
  const entry=commercialAuditEvent('system:nightly-feeds',subject,action,context)
  return db.prepare(entry.sql).bind(...entry.params)
 }
 const write=(statements:D1PreparedStatement[])=>retry?commit(db,retry.actor,statements):db.batch([...statements,db.prepare('DELETE FROM bw_guard')])
 const acquire=db.prepare(`UPDATE bw_nightly_feeds SET lease_token=?,lease_until=? WHERE account_id=? AND revision=? AND lease_until<=?
  AND ${canRun} AND (?=1 OR next_at<=?)`).bind(token,Date.now()+LEASE_MS,accountId,feed.revision,Date.now(),retry?1:0,stamp)
 const readOutstanding=db.prepare("SELECT value_json FROM bw_nightly_deliveries WHERE account_id=? AND order_id=? AND state<>'processed'")
 const retained=retry?await readOutstanding.bind(accountId,retry.orderId).first<{value_json:string}>():null
 if(retry&&!retained)fail('NOT_FOUND','Outstanding order delivery not found for this account.',404)
 if(retry) {
  try {
   await write([acquire,changed(db),db.prepare(`INSERT INTO bw_guard(value) SELECT CASE WHEN EXISTS(
    SELECT 1 FROM bw_nightly_deliveries WHERE account_id=? AND order_id=? AND value_json=? AND state<>'processed') THEN 1 ELSE 0 END`)
    .bind(accountId,retry.orderId,retained!.value_json),event(retry.orderId,'feed.nightly-retry',feed.revision,retry.reason,retry.orderId)])
  }catch(error) {
   if(error instanceof Error&&error.message.includes('CHECK constraint'))return false
   throw error
  }
 } else if(!(await acquire.run()).meta.changes)return false

 const held=`account_id=? AND revision=? AND lease_token=? AND lease_until>? AND ${canRun}`
 const leaseValues=()=>[accountId,feed.revision,token,Date.now()] as const
 const guard=()=>db.prepare(`INSERT INTO bw_guard(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM bw_nightly_feeds WHERE ${held}) THEN 1 ELSE 0 END`).bind(...leaseValues())
 const assertActive=async()=>{
  await write([db.prepare(`UPDATE bw_nightly_feeds SET lease_until=? WHERE ${held}`).bind(Date.now()+LEASE_MS,...leaseValues()),changed(db)])
 }
 const cycle=feed.cycle_at??stamp,resumeAt=new Date(at.getTime()+HOUR_MS).toISOString()
 let more=false,scanAfter=feed.scan_after
 try {
  const deliveries:FeedDelivery[]=retained?[JSON.parse(retained.value_json)]:[]
  if(!retry) {
   const existing=await db.prepare(`SELECT value_json FROM bw_nightly_deliveries WHERE account_id=? AND state<>'processed' AND checked_at<?
    ORDER BY checked_at,order_id LIMIT ${BATCH+1}`).bind(accountId,cycle).all<{value_json:string}>()
   deliveries.push(...existing.results.slice(0,BATCH).map(row=>JSON.parse(row.value_json)))
   const target=await feedDestination(config)
   const candidates=await db.prepare(`SELECT o.value_json,o.revision FROM bw_orders o
    WHERE o.account_id=? AND o.id>? AND json_extract(o.value_json,'$.status')='approved'
    AND json_extract(o.value_json,'$.approvedAt')>? AND json_extract(o.value_json,'$.approvedAt')<=?
    AND json_extract(o.value_json,'$.pierOrderId') IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM bw_nightly_deliveries d WHERE d.account_id=o.account_id AND d.order_id=o.id)
    AND EXISTS(SELECT 1 FROM bw_confirmations c WHERE c.order_id=o.id AND c.stage='accepted')
    ORDER BY o.id LIMIT ${BATCH+1}`)
    .bind(accountId,scanAfter??'',feed.starts_at,cycle).all<{value_json:string;revision:string}>()
   more=candidates.results.length>BATCH||existing.results.length>BATCH
   for(const row of candidates.results.slice(0,BATCH)) {
    const order:Order={...JSON.parse(row.value_json),revision:row.revision}
    scanAfter=order.id
    const delivery=await freezeExport(db,order,config.layout!,feed.id,target,true)
    if(!delivery)continue
    // The identity and exact bytes are committed before any remote effect.
    await write([guard(),db.prepare(`INSERT INTO bw_nightly_deliveries(account_id,order_id,identity,value_json,state)
     SELECT ?,?,?,?,'pending' WHERE EXISTS(SELECT 1 FROM bw_orders WHERE account_id=? AND id=? AND revision=?)`)
     .bind(accountId,delivery.orderId,delivery.id,JSON.stringify(delivery),accountId,delivery.orderId,delivery.orderRevision),changed(db),
     event(delivery.orderId,'feed.nightly-prepared',delivery.orderRevision,'Retained the approved order CSV for this destination.',delivery.orderId)])
    deliveries.push(delivery)
   }
  }
  const originals=new Map(deliveries.map(delivery=>[delivery.id,JSON.stringify(delivery)]))
  await reconcileFiles(config,deliveries,{
   assertActive,
   claim:async delivery=>Boolean(await db.prepare(`SELECT 1 FROM bw_nightly_deliveries WHERE account_id=? AND identity=? AND value_json=?`)
    .bind(accountId,delivery.id,originals.get(delivery.id)!).first()),
   canPublish:async delivery=>{
    if(delivery.state==='sent'&&!retry) {
     if(delivery.error==='FEED_ACK_INVALID')delete delivery.error
     return false
    }
    if(await db.prepare(`SELECT 1 FROM bw_orders WHERE account_id=? AND id=? AND revision=? AND json_extract(value_json,'$.status')='approved'`)
     .bind(accountId,delivery.orderId,delivery.orderRevision).first())return true
    delivery.error='FEED_ORDER_CHANGED'
    return false
   },
   settle:async delivery=>{
    const value=JSON.stringify(delivery)
    await write([guard(),db.prepare(`UPDATE bw_nightly_deliveries SET value_json=?,state=?,checked_at=?
     WHERE account_id=? AND identity=? AND value_json=?`)
     .bind(value,delivery.state,stamp,accountId,delivery.id,originals.get(delivery.id)!),changed(db),
     ...(value===originals.get(delivery.id)?[]:[event(delivery.orderId,'feed.nightly-reconciled',delivery.orderRevision,
      delivery.error??(delivery.state==='processed'?'Matched ERP processed acknowledgment.':'Published the exact retained CSV.'),delivery.orderId)])])
   },
  },env.BARROW_SFTP_SECRETS,stamp)
  const next=more?resumeAt:nextNight(feed.hour,at)
  await write([guard(),db.prepare(`UPDATE bw_nightly_feeds SET last_at=?,last_error=NULL,
   next_at=?,cycle_at=?,scan_after=? WHERE account_id=? AND lease_token=?`)
   .bind(stamp,retry?feed.next_at:next,retry?feed.cycle_at:more?cycle:null,retry||more?scanAfter:null,accountId,token)])
  return true
 }catch(error) {
  const code=error instanceof Problem?error.code:'FEED_RUN_FAILED'
  await db.prepare(`UPDATE bw_nightly_feeds SET last_at=?,last_error=?,next_at=?,cycle_at=?
    WHERE account_id=? AND lease_token=?`).bind(stamp,code,retry?feed.next_at:resumeAt,retry?feed.cycle_at:cycle,accountId,token).run()
  if(retry)throw error
  return false
 }finally {
  await db.prepare('UPDATE bw_nightly_feeds SET lease_token=NULL,lease_until=0 WHERE account_id=? AND lease_token=?').bind(accountId,token).run()
 }
}
