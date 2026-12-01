import type { Bindings } from '../../auth.server'
import { audit, changed, commit } from '../access'
import { now } from '../clock'
import { fail, text, type Actor } from '../model'
import { stableId } from '../imports/validation'
import { captureFeedLayout, nativeFeedMapping, validateFeedConfig, type FeedConfiguration, type FeedDelivery } from './layout'
import { checkFeedPermissions } from './permissions'
import type { SftpConfig } from './types'

export type NightlyFeed = {
 account_id:string; id:string; revision:string; owner_id:string; owner_version:number
 config_json:string; starts_at:string; hour:number; enabled:0|1
 next_at:string; cycle_at:string|null; scan_after:string|null; last_at:string|null; last_error:string|null; lease_until:number
}

export const activeNightlyAccount = (selector:string) => `EXISTS(SELECT 1 FROM bw_accounts a WHERE a.id=${selector}
 AND COALESCE(json_extract(a.value_json,'$.lifecycle'),'active')='active'
 AND json_extract(a.value_json,'$.email') NOT LIKE '%@erased.invalid')`
export const activeCutover = (selector:string) => `EXISTS(SELECT 1 FROM bw_delta_cutovers d,json_each(d.scope_json) s
 WHERE s.value=${selector} AND d.state IN ('rehearsal','signedoff','inactive'))`

export function nightlyOwner(actor:Actor) {
 if(actor.role!=='owner'||actor.agent||actor.staff)fail('FORBIDDEN','Only the signed-in owner can manage nightly order exports.',403)
}

export function nextNight(hour:number,at:Date) {
 const next=new Date(at)
 next.setUTCHours(hour,0,0,0)
 if(next<=at)next.setUTCDate(next.getUTCDate()+1)
 return next.toISOString()
}

export const nightlyFeed = (db:D1Database,accountId:string) =>
 db.prepare('SELECT * FROM bw_nightly_feeds WHERE account_id=?').bind(accountId).first<NightlyFeed>()

export async function readNightlyFeed(env:Bindings,actor:Actor,accountId:string,after='') {
 nightlyOwner(actor)
 stableId(accountId)
 if(after)stableId(after,'Order ID')
 const feed=await nightlyFeed(env.DB,accountId)
 if(!feed)return {schedule:null,awaiting:[],processed:[],next:null}
 const deliveryView="SELECT json_remove(value_json,'$.bytesBase64') AS value_json FROM bw_nightly_deliveries WHERE account_id=?"
 const pending=env.DB.prepare(deliveryView+" AND state<>'processed' AND order_id>? ORDER BY order_id LIMIT 51").bind(accountId,after)
 const processed=env.DB.prepare(deliveryView+" AND state='processed' ORDER BY checked_at DESC,order_id LIMIT 20").bind(accountId)
 const authority=env.DB.prepare("SELECT 'true' AS value_json FROM oa_operators WHERE id=? AND version=? AND role='owner' AND status='active'").bind(feed.owner_id,feed.owner_version)
 const [rows,recent,operator]=await env.DB.batch<{value_json:string}>([pending,processed,authority])
 const view=({value_json}:{value_json:string})=>JSON.parse(value_json) as Omit<FeedDelivery,'bytesBase64'>
 const awaiting=rows.results.slice(0,50).map(view),config=JSON.parse(feed.config_json) as FeedConfiguration
 return {schedule:{id:feed.id,revision:feed.revision,enabled:feed.enabled===1,hour:feed.hour,startsAt:feed.starts_at,nextAt:feed.next_at,
  lastAt:feed.last_at,lastError:feed.last_error,needsConsent:feed.enabled===1&&!operator.results.length,busy:feed.lease_until>Date.now(),layout:config.layout,
  destination:{host:config.connection.host,port:config.connection.port,exportDirectory:config.connection.exportDirectory,ackDirectory:config.connection.ackDirectory}},
  awaiting,processed:recent.results.map(view),next:rows.results.length>50?awaiting.at(-1)!.orderId:null}
}

type SettingsInput = {accountId:string;revision?:string;connection?:SftpConfig;layoutId?:string;hour:number;enabled:boolean;consent?:boolean;reason:string}
export async function saveNightlyFeed(env:Bindings,actor:Actor,input:SettingsInput) {
 nightlyOwner(actor)
 const accountId=stableId(input?.accountId),reason=text(input?.reason,'Schedule change reason',500)
 if(!Number.isInteger(input.hour)||input.hour<0||input.hour>23||typeof input.enabled!=='boolean')
  fail('FEED_SCHEDULE','Choose a nightly hour in UTC and whether the feed is enabled.',400)
 const db=env.DB, prior=await nightlyFeed(db,accountId)
 if(prior?.revision!==input.revision||prior&&prior.lease_until>Date.now())fail('FEED_BUSY','The schedule changed or is running. Refresh it before saving.')
 if((!prior||input.enabled)&&input.consent!==true)fail('FEED_CONSENT','Authorize automated delivery and acknowledgment reads for this destination.',400)
 if(prior&&(input.connection!==undefined||input.layoutId!==undefined))fail('FEED_DESTINATION','The destination and layout are fixed for this schedule and its retained deliveries.')
 const accountCheck=db.prepare(`SELECT 1 WHERE ${activeNightlyAccount('?')}`).bind(accountId)
 const cutoverCheck=db.prepare(`SELECT 1 WHERE ${activeCutover('?')}`).bind(accountId)
 if(!await accountCheck.first())fail('NOT_FOUND','Active trade account not found.',404)
 if(input.enabled&&await cutoverCheck.first())fail('FEED_CUTOVER','This account already belongs to an active cutover feed.')
 const id=prior?.id??crypto.randomUUID(),revision=crypto.randomUUID()
 let configJson=prior?.config_json
 if(!configJson) {
  const config=validateFeedConfig({connection:input.connection!,accountIds:[accountId],mapping:nativeFeedMapping,layoutId:input.layoutId!})
  config.layout=await captureFeedLayout(db,config.layoutId)
  if(config.layout.shape!=='per-line')fail('FEED_LAYOUT','Choose a saved per-line confirmation CSV layout.',400)
  await checkFeedPermissions(config,env.BARROW_SFTP_SECRETS,(await now()).toISOString())
  configJson=JSON.stringify(config)
 }
 const at=await now(),next=nextNight(input.hour,at)
 const scopeGuard=db.prepare(`INSERT INTO bw_guard(value) SELECT CASE WHEN ${activeNightlyAccount('?')} AND (?=0 OR NOT ${activeCutover('?')}) THEN 1 ELSE 0 END`).bind(accountId,Number(input.enabled),accountId)
 try {
  await commit(db,actor,[scopeGuard,prior
   ? db.prepare(`UPDATE bw_nightly_feeds SET revision=?,owner_id=?,owner_version=?,hour=?,enabled=?,next_at=?,cycle_at=NULL,scan_after=NULL,last_error=NULL
      WHERE account_id=? AND revision=? AND lease_until<=?`).bind(revision,actor.id,actor.version,input.hour,Number(input.enabled),next,accountId,prior.revision,Date.now())
   : db.prepare(`INSERT OR IGNORE INTO bw_nightly_feeds(account_id,id,revision,owner_id,owner_version,config_json,starts_at,hour,enabled,next_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(accountId,id,revision,actor.id,actor.version,configJson,at.toISOString(),input.hour,Number(input.enabled),next),
   changed(db),audit(db,actor,id,input.enabled?'feed.nightly-enabled':'feed.nightly-paused',{accountId,revision,source:'feed.nightly-settings',reason})])
 }catch(error) {
  if(error instanceof Error&&error.message.includes('CHECK constraint'))fail('FEED_CHANGED','The account, cutover or schedule changed. Refresh it before saving.')
  throw error
 }
 return readNightlyFeed(env,actor,accountId)
}
