import { publicTradeWelcome } from './first-run'
import { companyCommand, unlimitedCompanyPolicy } from './company-members'
import { applicationAccess, requireApplicationAccess } from './application-access'
import { readStaffGrant } from './staff-policy'
import { staffRequestGate } from './staff-access'
import { boundedJson } from '@runeditrun/rer/modules/portability/http'
import type { Bindings } from '../auth.server'
import { current, audit, changed, commit, digest } from './access'
import { accountCommand, prepareAccountSave } from './accounts'
import { normalizedCompanyName } from './account-profile'
import { applicationLocations } from './application-locations'
import { applicationDocumentReason } from './application-document-policy'
import { readDocument } from './documents'
import { fail, Problem, text, type Actor } from './model'
import { applicationRow, applicationValue, applicationView, applicationEvent, applicationDuplicates, purgeUnverified, type ApplicationRow } from './application-records'
import { applicationTaskStatements } from './application-followup'
import { sendApplicationStatus } from './application-mail'
import { formToken, spamCheck, applicationsOpen, sendApplicationCode, applicant, verifyApplication } from './application-auth'
import { requireShowSeller, showProspect, type ShowProspect } from './show-assortments'
import { prepareProspectDraft } from './orders'
const json=(value:unknown,headers:Record<string,string>={})=>Response.json(value,{headers:{'cache-control':'no-store','x-content-type-options':'nosniff',...headers}})
const docStatement=(env:Bindings,id:string,doc:Awaited<ReturnType<typeof readDocument>>,at:string)=>env.DB.prepare('INSERT INTO bw_application_documents VALUES(?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),id,doc.name,doc.type,doc.size,doc.sha256,doc.contentBase64,at)
const rowGuard=(env:Bindings,row:ApplicationRow)=>env.DB.prepare('UPDATE bw_applications SET revision=revision WHERE id=? AND revision=? AND state=?').bind(row.id,row.revision,row.state)
async function applicationActor(request: Request, env: Bindings, ownDocument?: string) {
 const actor = await current(request, env).catch(error => {
  if (error instanceof Problem && error.status === 401 && !request.headers.has('authorization')) return null
  throw error
 })
 if (actor) {
  actor.staff = await readStaffGrant(env.DB, actor)
  await staffRequestGate(env, actor, new URL(request.url).pathname, request.method)
  // A buyer may keep using the application's own 24-hour proof after native sign-in.
  // Functional staff (including revoked grants) and agents never fall through to that proof.
  if (ownDocument && !applicationAccess(actor) && !actor.agent && actor.role==='member'
   && !await env.DB.prepare('SELECT 1 FROM bw_staff_members WHERE user_id=?').bind(actor.id).first()) return null
  requireApplicationAccess(actor)
 }
 return actor
}
export async function applicationResponse(request:Request,env:Bindings):Promise<Response|null> {
 const path=new URL(request.url).pathname
 if(!path.startsWith('/api/barrow/applications'))return null
 await purgeUnverified(env)
 if(!['GET','HEAD'].includes(request.method)&&request.headers.get('origin')!==env.AUTH_ORIGIN)fail('ORIGIN','Use this installation’s application page.',403)
 if(path==='/api/barrow/applications/form'&&request.method==='GET')return json({open:applicationsOpen(env),formToken:await formToken(env),supplier:'the supplier',welcome:await publicTradeWelcome(env.DB),documents:{intake:'quarantined',available:false,reason:applicationDocumentReason},captchaSiteKey:env.TURNSTILE_SECRET?env.TURNSTILE_SITE_KEY??null:null,mail:env.MAIL_PROVIDER==='development'?'development, not delivered':'Verification email required'})
 if(path==='/api/barrow/applications'&&request.method==='POST') {
  if(!applicationsOpen(env))fail('APPLICATIONS_CLOSED','Applications are closed: verification mail is not configured.',503)
  const p=await boundedJson(request,7500000) as any,store=await spamCheck(request,env,p),value=applicationValue(p)
  if(p.documents!==undefined&&(!Array.isArray(p.documents)||p.documents.length>5))fail('DOCUMENT','Attach at most five application documents.',400)
  const documents=await Promise.all((p.documents??[]).map((doc:any)=>readDocument(doc,'An application document','application document')))
  const id=crypto.randomUUID(),revision=crypto.randomUUID(),at=new Date().toISOString()
  await store(env.DB.prepare("INSERT INTO bw_application_intake VALUES(?,?,?,'unverified',NULL,?,?)").bind(id,JSON.stringify({...value,documents}),revision,at,at))
  return json({id,state:'unverified',delivery:await sendApplicationCode(env,id,value.email)})
 }
 if(path==='/api/barrow/applications/code'&&request.method==='POST') {
  if(!applicationsOpen(env))fail('APPLICATIONS_CLOSED','Applications are closed: verification mail is not configured.',503)
  const p=await boundedJson(request,10000) as any
  // No address lookup is exposed. A caller supplies the opaque application ID and exact original email.
  const row=await applicationRow(env.DB,text(p.id,'Application ID')),value=JSON.parse(row.value_json)
  if(String(p.email??'').normalize('NFKC').trim().toLowerCase()!==value.email)fail('APPLICATION_AUTH','Use the original contact email.',401)
  const recent=await env.DB.prepare('SELECT expires_at FROM bw_application_codes WHERE application_id=?').bind(row.id).first<{expires_at:number}>()
  if(recent&&recent.expires_at>Date.now()+540000)fail('SPAM_CHECK','Wait one minute before requesting a new code.',429)
  return json({id:row.id,delivery:await sendApplicationCode(env,row.id,value.email)})
 }
 if(path==='/api/barrow/applications/verify'&&request.method==='POST') {
  const p=await boundedJson(request,10000) as any,cookie=await verifyApplication(env,text(p.id,'Application ID'),p.code)
  return json({verified:true},{'set-cookie':cookie})
 }
 if(path==='/api/barrow/applications/mine'&&request.method==='GET')return json(await applicationView(env.DB,await applicant(request,env)))
 const document=/^\/api\/barrow\/applications\/([^/]+)\/documents\/([^/]+)$/.exec(path)
 if(document&&request.method==='GET') {
  // An applicant's own proof cannot override a functional-staff permission refusal.
  const actor = await applicationActor(request, env, document[1])
  if (!actor) await applicant(request,env,document[1])
  const doc=await env.DB.prepare('SELECT id FROM bw_application_documents WHERE application_id=? AND id=?').bind(document[1],document[2]).first<{id:string}>()
  if(!doc)fail('NOT_FOUND','Application document not found.',404)
  const row=await applicationRow(env.DB,document[1]);if(row.state==='unverified')fail('NOT_FOUND','Application document not found.',404)
  if (actor) await commit(env.DB, actor, [audit(env.DB, actor, row.id, 'application.document-download-refused', {revision: row.revision, source: 'application.document', reason: `Document ${doc.id} remains quarantined because malware screening is not configured.`})])
  fail('APPLICATION_DOCUMENTS_UNAVAILABLE',applicationDocumentReason,503)
 }
 if(path==='/api/barrow/applications/respond'&&request.method==='POST') {
  const p=await boundedJson(request,1500000) as any,row=await applicant(request,env),revision=crypto.randomUUID(),at=new Date().toISOString()
  if(row.revision!==p.revision)fail('CHANGED','Refresh this application before responding.')
  if(!['submitted','information requested'].includes(row.state))fail('APPLICATION_STATE','This application already has a decision.')
  const withdraw=p.action==='withdraw',doc=withdraw?null:row.state==='information requested'?await readDocument(p.document,'An application document','application document'):fail('APPLICATION_STATE','There is no open document request.')
  const state=withdraw?'withdrawn':'submitted',reason=withdraw?'Applicant withdrew the application.':'Applicant supplied the requested document; held in quarantine, not malware-screened.'
  const task=await applicationTaskStatements(env.DB,row,withdraw?'withdrawn':'answered',at,'applicant')
  await env.DB.batch([rowGuard(env,row),changed(env.DB),env.DB.prepare('UPDATE bw_applications SET state=?,revision=?,updated_at=? WHERE id=?').bind(state,revision,at,row.id),...(doc?[docStatement(env,row.id,doc,at)]:[]),...task,applicationEvent(env.DB,row.id,state,reason,'applicant',at),env.DB.prepare('INSERT INTO bw_audit VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),row.id,'applicant',doc?'application.document-added':'application.withdrawn',at,JSON.stringify({revision,source:'application.respond',reason})),env.DB.prepare('DELETE FROM bw_guard')])
  return json(await applicationView(env.DB,await applicationRow(env.DB,row.id)))
 }
 const actor=await applicationActor(request,env)
 if (!actor) fail('AUTH', 'Sign in to review applications.', 401)
 if(path==='/api/barrow/applications'&&request.method==='GET') {
  const rows=(await env.DB.prepare("SELECT * FROM bw_applications WHERE state<>'unverified' ORDER BY created_at,id").all<ApplicationRow>()).results
  const access = requireApplicationAccess(actor)
  const applications = await Promise.all(rows.map(row=>applicationView(env.DB,row,access==='review')))
  return json({access, applications: access==='review' ? applications : applications.map(row=>({id:row.id, value:{name:row.value.name}, documents:row.documents, documentLabels:row.documentLabels}))})
 }
 return null
}
/** Signed-in walk-ups enter the same private intake as the public trade form. */
export async function captureShowProspect(env: Bindings, actor: Actor, p: any) {
 requireShowSeller(actor)
 if (p?.capturedBy !== actor.id) fail('FORBIDDEN', 'Sign in as the rep who captured this prospect.', 403)
 if (p.consent !== true) fail('CONSENT', 'Consent to application review is required.', 400)
 const captureId = text(p.captureId, 'Capture ID', 40)
 if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(captureId)) fail('INPUT', 'Use a unique capture ID.', 400)
 const id = await digest(`show-prospect:${actor.id}:${captureId}`)
 const replay = async () => {
  const saved = await env.DB.prepare('SELECT state FROM bw_application_intake WHERE id=? UNION ALL SELECT state FROM bw_applications WHERE id=?').bind(id,id).first<{state:string}>()
  if (!saved) return
  if (saved.state !== 'unverified') return { id, synced: true, delivery: {status:'verified'} }
  const status = await env.DB.prepare("SELECT json_extract(context_json,'$.deliveryStatus') AS status FROM bw_audit WHERE subject_id=? AND action='application.code-send-result' ORDER BY created_at DESC,rowid DESC LIMIT 1").bind(id).first<{status:string|null}>()
  return { id, synced: true, delivery: {status:status?.status ?? 'uncertain'} }
 }
 await purgeUnverified(env)
 const previous = await replay()
 if (previous) return previous
 if (!applicationsOpen(env)) fail('APPLICATIONS_CLOSED', 'Configure verification mail before syncing show prospects.', 503)
 const value = applicationValue(p)
 const show = await showProspect(env.DB, actor, p)
 const document = await readDocument(p.document, 'A resale certificate photo', 'resale certificate photo')
 if (document.type === 'application/pdf') fail('DOCUMENT', 'Attach a PNG or JPEG resale certificate photo.', 400)
 const at = new Date().toISOString(), revision = crypto.randomUUID()
 try {
  await commit(env.DB, actor, [
   env.DB.prepare("INSERT INTO bw_application_intake SELECT ?,?,?,'unverified',NULL,?,? WHERE NOT EXISTS(SELECT 1 FROM bw_audit WHERE subject_id=? AND action='application.show-captured')")
    .bind(id, JSON.stringify({...value, show, documents: [document]}), revision, at, at, id),
   changed(env.DB),
   audit(env.DB, actor, id, 'application.show-captured', {revision, source:'visit.prospect', reason:'Rep synced a walk-up application and private certificate for email verification.'}),
  ])
 } catch (error) {
  const previous = await replay()
  if (previous) return previous
  if (await env.DB.prepare("SELECT 1 FROM bw_audit WHERE subject_id=? AND action='application.show-captured'").bind(id).first())
   fail('CAPTURE_CLOSED', 'This earlier capture expired or was removed. Capture it again only with the prospect’s consent.', 410)
  throw error
 }
 return { id, synced: true, delivery: await sendApplicationCode(env, id, value.email) }
}

export async function applicationCommand(request:Request,env:Bindings,actor:Actor,type:string,p:any) {
 requireApplicationAccess(actor, true)
 const row=await applicationRow(env.DB,text(p.id,'Application ID')),value=JSON.parse(row.value_json)
 if(row.revision!==p.revision)fail('CHANGED','Refresh this application before reviewing it.')
 if(!['submitted','information requested'].includes(row.state))fail('APPLICATION_STATE','Only verified open applications may be reviewed.')
 const reason=text(p.reason,'Decision reason',1000)
 const revision=crypto.randomUUID(),at=new Date().toISOString(),state=type==='application.request-information'?'information requested':type==='application.approve'?'approved':type==='application.decline'?'declined':fail('COMMAND','Unknown application decision.',404)
 // Fence the directory from before duplicate detection, including concurrently arriving applications.
 const snapshot=(await env.DB.prepare("SELECT id,revision FROM bw_applications WHERE state IN ('submitted','information requested') ORDER BY id").all<any>()).results
 const accounts=(await env.DB.prepare('SELECT id,revision FROM bw_accounts ORDER BY id').all<any>()).results
 const matches=await applicationDuplicates(env.DB,row)
 if(JSON.stringify(p.duplicateReviews??[])!==JSON.stringify(matches.map(({id,kind,revision})=>({id,kind,revision}))))fail('DUPLICATE_REVIEW','Review all current account and application matches as separate companies or decline; refresh stale matches.')
 const guard=(table:string,rows:any[])=>env.DB.prepare(`INSERT INTO bw_guard SELECT CASE WHEN (SELECT json_group_array(json_object('id',id,'revision',revision)) FROM (SELECT id,revision FROM ${table} ${table==='bw_applications'?"WHERE state IN ('submitted','information requested')":''} ORDER BY id))=? THEN 1 ELSE 0 END`).bind(JSON.stringify(rows))
 let accountId:string|null=null,creation:D1PreparedStatement[]=[]
 if(state==='approved') {
  const show: ShowProspect | undefined = value.show
  const commercial = show ? {
   pierCustomerId: p.account?.pierCustomerId, termsDays: p.account?.termsDays, minimumCents: p.account?.minimumCents, currency: 'USD',
   prices: show.lines.map(({sku, unitCents, minQty}) => ({sku, unitCents, minQty})),
  } : p.account
  // A reviewed EIN match can have a different name. Native account creation separately checks name and Pier mapping.
  const accountReviews = show
   ? matches.filter(match=>match.kind==='account'&&normalizedCompanyName(match.name)===normalizedCompanyName(value.name)).map(({id,revision})=>({id,revision}))
   : p.accountDuplicateReviews??[]
  const saved=await prepareAccountSave(env,actor,{id:show?undefined:p.accountId,value:{...commercial,name:value.name,email:value.email},duplicateReviews:accountReviews,reason})
  accountId=saved.record.id
  const locations=applicationLocations(env,actor,accountId,value.locations,at)
  creation=[...saved.statements,...locations.statements]
  if (show) {
   const draft=await prepareProspectDraft(env,actor,{account:saved.record,shipTo:locations.shipTo,applicationId:row.id},{reference:`Show: ${show.name}`,lines:show.lines})
   creation.push(...draft.statements)
  }
 }
 const task=await applicationTaskStatements(env.DB,row,state==='approved'?'approved':state==='declined'?'declined':'information-requested',at,actor.id)
 await commit(env.DB,actor,[rowGuard(env,row),changed(env.DB),guard('bw_accounts',accounts),guard('bw_applications',snapshot),...creation,...task,audit(env.DB,actor,row.id,`application.duplicates-reviewed:${JSON.stringify(matches.map(({id,kind,revision})=>({id,kind,revision})))}`,{revision,source:type,reason:'Supplier reviewed these exact matches without merging or reassigning any identity.'}),env.DB.prepare('UPDATE bw_applications SET state=?,account_id=?,revision=?,updated_at=? WHERE id=?').bind(state,accountId,revision,at,row.id),applicationEvent(env.DB,row.id,state,reason,actor.id,at),audit(env.DB,actor,row.id,`application.${state.replaceAll(' ','-')}`,{...(accountId?{accountId}:{}),revision,source:type,reason})])
 // AUTO-001: one generic status email per staff decision (state and link only) after the decision is recorded; it never ends review work.
 const statusEmail=await sendApplicationStatus(env,{id:row.id,email:value.email},state)
 if(accountId) {
  if(actor.staff) await companyCommand(request,env,actor,'company.invite',{accountId,email:value.email,name:value.name,policy:unlimitedCompanyPolicy,reason:'Application reviewer approved the first buyer; exact-email company invitation requires native sign-in and explicit acceptance.'})
  else await accountCommand(request,env,actor,'account.invite',{accountId})
 }
 return {...await applicationView(env.DB,await applicationRow(env.DB,row.id),true),statusEmail,...(state==='approved'?{invitationRequestedTo:value.email,invitationRequestedAt:at}: {})}
}
