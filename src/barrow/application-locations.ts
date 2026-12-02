import type { Bindings } from '../auth.server'
import { audit } from './access'
import type { applicationValue } from './application-records'
import type { LocationSnapshot } from './locations'
import type { Actor } from './model'
import { addressCheck } from './us-address'

export function applicationLocations(env: Bindings, actor: Actor, accountId: string, locations: ReturnType<typeof applicationValue>['locations'], at: string) {
 const rows = locations.map(value => ({id: crypto.randomUUID(), revision: crypto.randomUUID(), value}))
 const statements = rows.flatMap(({id, revision, value}, index) => [
  env.DB.prepare("INSERT INTO bw_locations(id,account_id,kind,value_json,revision,is_default) VALUES(?,?,'ship-to',?,?,?)").bind(id,accountId,JSON.stringify(value),revision,index===0?1:0),
  audit(env.DB,actor,id,'location.added',{accountId,revision,source:'application.approve',reason:`Approved requested ship-to ${value.name}; ${at}.`}),
 ])
 const first = rows[0]
 const shipTo: LocationSnapshot = {id: first.id, revision: first.revision, ...first.value, jurisdiction: `US-${first.value.state}`, check: addressCheck}
 return { statements, shipTo }
}
