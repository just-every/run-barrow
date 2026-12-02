import { readFile } from 'node:fs/promises'
import { basename, dirname, extname, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const routes = { people: '/api/barrow/imports/nuorder-companies', history: '/api/barrow/imports/nuorder' }
const tables = { people: ['companies', 'buyers'], history: ['products', 'orders'] }

export async function readNuorderManifest(kind, file) {
 const contents = await readFile(file,'utf8')
 let settings
 try { settings = JSON.parse(contents) }
 catch { throw new Error('The NuORDER manifest must be valid JSON.') }
 for (const field of tables[kind]) {
  const {path, sheet, columns} = settings[field]
  const content = await readFile(resolve(dirname(file),path))
  const name = basename(path)
  const source = extname(name).toLowerCase() === '.csv'
   ? {name, csv:new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(content)}
   : {name, base64:content.toString('base64'), sheet}
  settings[field] = {...source,...(columns ? {columns} : {})}
 }
 return settings
}

export async function submitNuorder(kind, input, {origin, session, fingerprint, reason}) {
 const stage = fingerprint ? 'apply' : 'preview'
 const response = await fetch(origin+routes[kind]+'/'+stage, {
  method:'POST', redirect:'error', signal:AbortSignal.timeout(90000),
  headers:{Origin:origin, Cookie:session, 'Content-Type':'application/json'},
  body:JSON.stringify(fingerprint ? {...input,fingerprint,reason,...(kind==='people' ? {approveActiveMemberships:true} : {})} : input),
 })
 const report = await response.json()
 if (!response.ok) {
  const message = report.error?.message ?? 'Review the source and native state in Move in.'
  throw new Error(`Barrow ${kind} ${stage} returned HTTP ${response.status} ${report.error?.code ?? ''}. ${message}`)
 }
 return report
}

async function main() {
 const {values} = parseArgs({options:{
  kind:{type:'string'}, base:{type:'string'}, manifest:{type:'string'},
  'session-file':{type:'string'}, apply:{type:'string'}, reason:{type:'string'},
 }})
 const {kind,base,manifest,apply,reason} = values
 const sessionFile = values['session-file']
 if (!Object.hasOwn(routes,kind) || !base || !manifest || !sessionFile || (apply && !reason?.trim())) {
  throw new Error('Use --kind people|history --base ORIGIN --manifest FILE --session-file FILE. For reviewed apply, add --apply FINGERPRINT --reason REASON.')
 }
 const url = new URL(base)
 if (url.username || url.password || url.href !== url.origin+'/' ||
     (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname)))) {
  throw new Error('Use the Barrow HTTPS origin or an HTTP loopback origin.')
 }
 const input = await readNuorderManifest(kind,manifest)
 if (kind === 'people' && input.layout !== 'brand-admin') throw new Error('The people manifest must use the brand-admin layout.')
 const session = (await readFile(sessionFile,'utf8')).trim()
 if (!session) throw new Error('The private owner session file is empty.')
 const started = performance.now()
 const report = await submitNuorder(kind,input,{origin:url.origin,session,fingerprint:apply,reason})
 const {id,fingerprint,replayed,matches,companyRows,source,planned,totals,omissions,errors,missing,rejectedFields,catalog} = report
 console.log(JSON.stringify({
  kind, stage:apply?'apply':'preview', elapsedMs:Math.round(performance.now()-started),
  id,fingerprint,replayed,matches,companyRows,source,planned,totals,omissions,errors,missing,rejectedFields,
  ...(catalog ? {catalog:{source:catalog.source,planned:catalog.planned,heldImages:catalog.heldImages,missingImages:catalog.missingImages,retainedLinks:catalog.retainedLinks,unavailableProducts:catalog.unavailableProducts}} : {}),
 }, null, 2))
 if (matches === false) process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
 await main().catch(error => {
  console.error(error instanceof Error ? error.message : 'NuORDER move-in failed.')
  process.exitCode = 1
 })
}
