import { checkVault, offlinePath, readVault, removeOfflineDownload, supportsOfflineRep } from './offline-vault'
import type { CSSProperties } from 'react'
import { StorefrontSettings } from './storefront-branding'
import { defaultStorefrontBranding, storefrontAccents, storefrontCanvases } from '../storefront-branding-options'
import {XeroSettings} from './xero-settings'
import { QboSettings } from './qbo-settings'
import { OrderNotices, OrderNoticePreferences } from './order-notices'
import { PaymentPromises } from './payment-promises'
import { InvoiceReminderPreference } from './invoice-reminders'
import { PrebookSettings } from './prebooks'
import { PromotionSettings } from './promotions'
import { CreditSettings, CreditBalance } from './account-credit'
import { CatalogMedia } from './catalog-media'
import { CatalogMaintenance } from './catalog-maintenance'
import { SeasonalRetirementReview } from './catalog-seasons'
import { StockSync } from './stock-sync'
import { StockAlerts } from './stock-alerts'
import { CardSettings } from './card-settings'
import { ProfileWorkspace, ProfileConfiguration } from './profile-workspace'
import { useOfflineDrafts } from './offline-drafts'
import { DeltaCutoverReview } from './delta-cutover'
import { ConfirmationSettings } from './confirmation-settings'
import { LineSheets } from './line-sheets'
import { AccountErasure } from './account-erasure'
import {RepPerformance} from './rep-performance'
import {CommissionSettings} from './commission-settings'
import {StaffMembers} from './staff-members'
import {RepAssignments} from './rep-assignments'
import {StaffWorkspace} from './staff-workspace'
import {Followups} from './followups'
import { CompanyUsers, CompanyInvitation } from './company-members'
import { CompanyRoutes } from './company-routes'
import { ApplicationRetention } from './application-retention'
import { applicationAccess } from '../application-access'
import { Applications } from './applications'
import { ApplicationRules } from './application-rules'
import { ApprovalNotices } from './approval-notices'
import { ShopifyB2BMoveIn } from './shopify-b2b'
import { Visits } from './visits'
import { UsageAcceptance, UsagePublisher } from './usage-terms'
import { useCallback, useEffect, useRef, useState } from 'react'
import { HydrationUnit } from '../../base/hydration/unit'
import { request, errorMessage } from './api'
import { Accounts } from './accounts'
import { SalesTerms } from './sales-terms'
import { Orders } from './orders'
import { useBuyerOrderRequest } from './buyer-order-request'
import { MoveIn } from './move-in'
import { WizCommerceMoveIn } from './wizcommerce'
import { BrandboomMoveIn } from './brandboom-move-in'
import { CutoverReview } from './cutover'
import { CommercialAudit } from './commercial-audit'
import { DataTools } from './data'
import { ExportLinks } from './export-links'
import { StatementCard } from './statement'
import { Quotes } from './quotes'
import { Locations } from './locations'
import type { CertificateRenewal } from './resale-certificates'
import { Empty, Notice } from './primitives'
import { CurrentRep } from './current-rep'
import type { Account, BarrowState, Order } from './types'

export function BarrowApp() {
  const [state, setState] = useState<BarrowState | null>(null)
  const [error, setError] = useState('')
  const [usageRequired,setUsageRequired]=useState(false)
  const [invitation,setInvitation]=useState<{id:string;token:string}|null>(null)
  const [invitationMessages,setInvitationMessages]=useState<string[]>([])
  const [notice, setNotice] = useState('')
  const [focusOrderId, setFocusOrderId] = useState('')
  const returnFocus = useRef<HTMLElement | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const lock = useRef(false)
  const loaded = useRef(false)
  const [tab, setTab] = useState(() => typeof window!=='undefined'&&['qbo','xero'].some(key=>new URLSearchParams(window.location.search).has(key))?'Settings':'')
  const [accountId, setAccountId] = useState('')
  const [draftId, setDraftId] = useState('')
  const [certificateRenewal, setCertificateRenewal] = useState<CertificateRenewal>()
  const legacySupplier=state?.actor.role==='owner'||state?.actor.role==='admin',staff=state?.actor.staff,staffSelling=staff?.role==='sales-manager'||staff?.role==='rep'
  const supplier = legacySupplier||Boolean(staff)
  const beginBuyerOrder = useBuyerOrderRequest(supplier)
  const rights=state?.actor.company?.rights??[]
  const purchasing=supplier||rights.some(r=>r==='purchaser'||r==='approver'),finance=legacySupplier||staff?.role==='finance'||rights.includes('finance'),companyAdmin=legacySupplier||!staff&&rights.includes('administrator')
  const pad = supplier ? 'Order pad' : 'Catalog'
  const applicationRight = state ? applicationAccess(state.actor) : null
  const tabs = staff?[...(staffSelling?[pad,'Line sheets']:[]),...(staff.role==='sales-manager'?['Accounts']:applicationRight?['Applications']:[]),...(staff.role!=='analyst'?['Orders','Follow-ups']:[]),'Reports','Audit',...(staff.role!=='analyst'?['Settings']:[])]:legacySupplier ? [pad, 'Line sheets', 'Accounts', 'Orders', 'Move in', 'Data', 'Audit',...(state?.actor.role==='owner'?['Team']:[]),'Settings'] : [...(purchasing?[pad,'Line sheets']:[]),'Orders',...(companyAdmin?['Company']:[])]
  const [noticePreferencesOpen,setNoticePreferencesOpen] = useState(false)
  const activeTab = tabs.includes(tab) ? tab : tabs[0]
  const [selectedAccount,setSelected] = useState<Account | null>(null),[accountLoading,setAccountLoading]=useState(false)
  const selected=selectedAccount?.id===accountId?selectedAccount:null
  useEffect(()=>{
    let current=true;setAccountLoading(Boolean(accountId))
    if(accountId&&(!staff||staffSelling))void request<Account>(`/api/barrow/accounts/by-id/${encodeURIComponent(accountId)}`).then(value=>{if(current)setSelected(value)}).catch(cause=>{if(current){setSelected(null);setError(errorMessage(cause))}}).finally(()=>{if(current)setAccountLoading(false)})
    return ()=>{current=false}
  },[accountId,state,staff,staffSelling])
  const reload = useCallback(async () => {
    const first = !loaded.current
    loaded.current = true
    const invitations=await request<any>('/api/barrow/company/invitations');setInvitationMessages(invitations.invitations.filter((v:any)=>v.status!=='invitation requested').map((v:any)=>v.status))
    const usage=await request<any>('/api/barrow/usage-terms')
    setUsageRequired(usage.required)
    if(usage.required)return
    const next = await request<BarrowState>('/api/barrow/state', undefined, first)
    setState(next)
    const open = first ? next.waitingDraft : undefined
    setAccountId(current => current || open?.accountId || next.accounts[0]?.id || '')
    setDraftId(current => open?.id ?? current)
  }, [])
  const offlineDrafts = useOfflineDrafts(state?.actor.id, reload)
  const load = useCallback(async () => {
    setLoading(true); setError('')
    try { await reload() } catch (error) { setError(errorMessage(error)) }
    finally { setLoading(false) }
  }, [reload])
  useEffect(() => {
    const invitationQuery=new URLSearchParams(window.location.search);if(invitationQuery.has('companyInvitation')&&invitationQuery.has('companyToken'))setInvitation({id:invitationQuery.get('companyInvitation')!,token:invitationQuery.get('companyToken')!})
    if ((new URLSearchParams(window.location.search).get('task') ?? '').startsWith('quote-mail:')) setTab('Data')
    if (new URLSearchParams(window.location.search).has('reportRun')) setTab('Data')
    if (new URLSearchParams(window.location.search).has('application') && (!staff || applicationRight==='review')) setTab('Accounts')
    if (new URLSearchParams(window.location.search).has('campaignDelivery')||new URLSearchParams(window.location.search).has('campaignPreview')) setTab('Line sheets')
    if (new URLSearchParams(window.location.search).has('cardPayment')) setTab('Orders')
    if (/^Q-\d{1,9}$/.test(new URLSearchParams(window.location.search).get('quote') ?? '')) setTab('Orders')
    void load()
  }, [load])

  async function run(type: string, payload: Record<string, unknown>, onPartial?: () => void) {
    if (lock.current) return false
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setFocusOrderId('')
    const orderAction = ['order.prepare', 'order.submit', 'order.revise', 'order.checkout', 'order.company-approve', 'order.approve', 'order.refresh'].includes(type)
    let attempt: ReturnType<typeof beginBuyerOrder>
    lock.current = true; setBusy(true); setError(''); setNotice('')
    try {
      attempt = beginBuyerOrder(type, payload)
      if (attempt) payload = attempt.payload
      const response=await request<{result?:{id?:string;status?:string;order?:{id?:string;status?:string};problems?:{orderId:string;message:string}[]}}>('/api/barrow/commands', { type, payload })
      if (response.result?.problems?.length) onPartial?.()
      if(type==='account.erase'&&payload.accountId===accountId)setAccountId('')
      try { await reload() } catch (error) {
        setError(`The action completed, but the latest records could not be loaded. Refresh before taking another action. ${errorMessage(error)}`)
        return !onPartial && !['order.prepare', 'order.reorder', 'order.revise'].includes(type)
      }
      attempt?.confirmed()
      if (response.result?.problems?.length) {
        setError(response.result.problems.map(problem => `${problem.orderId}. ${problem.message}`).join(' '))
        return !onPartial
      }
      if (orderAction) setFocusOrderId(response.result?.order?.id ?? response.result?.id ?? String(payload.orderId ?? ''))
      const messages: Record<string, string> = {
        'account.save': 'Trade account saved.', 'account.invite': 'Invitation requested. Check the account email for the sign-in message.',
        'resale-certificate.register': 'Resale certificate sent for supplier review.', 'resale-certificate.review': 'Resale certificate review recorded.',
        'account.erase': 'Account erasure completed.', 'order.prepare': 'Draft prepared. Review it in Orders before submitting.',
        'order.revise': 'Quantities revised. Check the latest order confirmation. Supplier review is still pending.',
        'order.release-confirm': 'Release group recorded. Check each release in Orders for its current status.',
        'order.release-approve': 'Release group updated. Check each release for its current stock status.',
        'order.submit': 'Order submitted for supplier review.', 'order.checkout': response.result?.status==='approved' ? 'Order placed on net terms. Pier reserved the stock.' : 'See the order for its current stock status.', 'credit-policy.request': 'Finance review requested.', 'terms.publish': 'Sales terms version published.', 'terms.assign': 'Sales terms assignment saved.', 'order.approve': 'Reservation requested. See the order for its current stock status.',
        'order.refresh': 'Order stock status refreshed.', 'order.cancel': 'Order cancelled. Pier confirmed the stock release.', 'order.attach': 'PO document attached to the draft.', 'order.reorder': 'Reorder draft prepared. Review it in Orders before submitting.',
        'order.cancel-request': 'Cancellation requested. You can see the supplier’s decision in the order timeline.',
        'order.cancel-decide': payload.decision === 'approved' ? 'Cancellation approved. Pier confirmed the stock release.' : 'Cancellation request declined. The decision is in the order timeline.',
        'quote.request': 'Quote requested. Your supplier will propose prices and terms in Orders.', 'quote.propose': 'Quote revision saved.', 'quote.approve': 'Discount approved. The buyer can now accept this revision.', 'quote.accept': 'Quote accepted. The order is submitted for supplier review.',
      }
      setNotice(response.result?.status==='awaiting-company-approval'||response.result?.order?.status==='awaiting-company-approval'?'Order awaits company approval. A different authorized approver must release it before supplier review.':type==='order.company-approve'?'Company purchase approved and submitted for supplier review.':messages[type] ?? 'Action completed.')
      return true
    } catch (error) {
      const recovery = attempt ? 'Check Orders for the original order and latest confirmation before retrying this form.' : 'Review refreshed orders before retrying.'
      setError(orderAction ? `${errorMessage(error)} The request is not confirmed here. ${recovery}` : errorMessage(error))
      // A failed provider step may still have recorded a pending state (reserving, releasing): show it.
      try { await reload() } catch {}
      return false
    }
    finally { lock.current = false; setBusy(false) }
  }

  useEffect(() => {
    if (busy || focusOrderId || !returnFocus.current) return
    const target = returnFocus.current
    const finish = () => {
      observer.disconnect()
      document.removeEventListener('focusin', moved)
      if (returnFocus.current === target) returnFocus.current = null
    }
    const moved = (event: FocusEvent) => {
      if (event.target !== target && event.target !== document.body) finish()
    }
    const restore = () => {
      if (document.activeElement !== document.body && document.activeElement !== target) { finish(); return }
      if (document.getElementById('main-content')?.querySelector('[aria-busy="true"]')) return
      if (!target.isConnected) {
        document.getElementById('command-error')?.focus()
        finish()
        return
      }
      if (target.matches(':disabled')) return
      target.focus()
      // A failed request can trigger several later workspace refreshes. Keep
      // following its action until the user moves on or recovery takes focus.
      if (!error) finish()
    }
    const observer = new MutationObserver(restore)
    observer.observe(document.getElementById('main-content')!, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'aria-busy'] })
    document.addEventListener('focusin', moved)
    const frame = requestAnimationFrame(restore)
    return () => { cancelAnimationFrame(frame); observer.disconnect(); document.removeEventListener('focusin', moved) }
  }, [busy, focusOrderId, state, error])

  useEffect(() => {
    if (!supportsOfflineRep()) return
    const reconcile = () => {
      try {
        const vault = readVault()
        if (vault) void checkVault(vault).catch(() => {})
      } catch { /* Storage may be disabled for this browser. */ }
    }
    const focused = () => { if (document.visibilityState === 'visible') reconcile() }
    reconcile()
    window.addEventListener('online', reconcile)
    document.addEventListener('visibilitychange', focused)
    return () => {
      window.removeEventListener('online', reconcile)
      document.removeEventListener('visibilitychange', focused)
    }
  }, [])

  async function signOut() {
    setSigningOut(true); setError('')
    try {
      const response = await fetch('/auth/signout', { method: 'POST', credentials: 'same-origin' })
      if (!response.ok) throw new Error('Sign out could not be completed. Please try again.')
      try { if (supportsOfflineRep()) await removeOfflineDownload() } catch { /* A browser with blocked storage has no download. */ }
      window.location.assign('/')
    } catch (error) { setError(errorMessage(error)); setSigningOut(false) }
  }
  const go = (next: string) => { setTab(next); setNotice(''); setCertificateRenewal(undefined) }
  const openPad = (id: string, draft = '') => { setAccountId(id); setDraftId(draft); go(pad) }

  const branding = state?.settings.storefrontBranding ?? defaultStorefrontBranding
  useEffect(() => { document.title = branding.displayName }, [branding.displayName])
  const brandStyle = { '--br-storefront-accent': storefrontAccents[branding.accent].color, '--br-storefront-canvas': storefrontCanvases[branding.canvas].color } as CSSProperties
  const buyerPages = {catalog:pad,sheets:'Line sheets',orders:'Orders'}
  const navigation = supplier ? tabs.map(page=>({page,label:page})) : [...branding.navigation.filter(item=>tabs.includes(buyerPages[item.page])).map(item=>({page:buyerPages[item.page],label:item.label})),...tabs.filter(page=>!Object.values(buyerPages).includes(page)).map(page=>({page,label:page}))]

  const management = supplier ? navigation.filter(item => ['Move in', 'Data', 'Audit', 'Team', 'Settings'].includes(item.page)) : []
  const pageButton = (item: typeof navigation[number]) => (
    <button key={item.page} aria-current={activeTab === item.page ? 'page' : undefined} onClick={() => go(item.page)}>{item.label}</button>
  )

  return <div className="barrow br-storefront" style={brandStyle}>
    <HydrationUnit><header className="br-top">
      <a href="/app" className="br-brand"><img className={`br-mark${branding.logoSrc?' br-merchant-logo':''}`} src={branding.logoSrc ?? '/brand/mark.svg'} alt="" width="26" height="26" /><span data-rer-name>{branding.displayName}</span></a>
      <nav className="br-nav" aria-label="Storefront pages">
        {state && navigation.filter(item => !management.includes(item)).map(pageButton)}
        {state && management.length > 0 && <div className="br-management" role="group" aria-label="Administration">
          {management.map(pageButton)}
        </div>}
      </nav>
      <div className="br-session">{staff?.role==='rep' && <a href={offlinePath}>Offline workspace</a>}{state && <><span className="br-email">{state.actor.email}</span><span className="br-badge">{supplier ? 'Supplier' : 'Trade customer'}</span></>}
        <form method="post" action="/auth/signout" onSubmit={event => { event.preventDefault(); void signOut() }}><button className="br-quiet" disabled={signingOut || busy}>{signingOut ? 'Signing out…' : 'Sign out'}</button></form>
      </div>
    </header></HydrationUnit>
    <main id="main-content" className={`br-main${activeTab === pad && selected ? ' br-main-pad' : ''}`} aria-busy={loading || busy}>
      <HydrationUnit><section>
        {error && <div id="command-error" tabIndex={-1}><Notice error>{error}<div><button className="br-quiet" onClick={() => void load()} disabled={busy || loading}>Refresh records</button></div></Notice></div>}
        {notice && <Notice>{notice}</Notice>}{invitationMessages.map(message=><Notice key={message}>{message}</Notice>)}
        {!state && loading && <p role="status" className="br-loading">Loading your wholesale workspace…</p>}
        {invitation&&<CompanyInvitation {...invitation} onAccepted={()=>{setInvitation(null);void load()}}/>}
        {usageRequired&&!invitation&&<UsageAcceptance onAccepted={()=>void load()}/>}
        {state&&!usageRequired&&!invitation && <>
          {!state.connection.configured && <Notice>Live stock and reservations need a Pier connection. {supplier ? 'Configure Pier in the installation settings before taking orders.' : 'Contact your supplier to enable ordering.'}</Notice>}
          {activeTab !== pad && <div className="br-page-title"><div><p className="br-eyebrow">{supplier ? 'Supplier workspace' : selected?.value.name ?? 'Your trade account'}</p><h1>{activeTab}</h1>{!supplier&&<CurrentRep reps={state.currentReps?.[accountId]}/>}</div>
            <span className={`br-chip br-connection${state.connection.configured ? ' br-connected' : ''}`}>{state.connection.configured ? 'Pier connected' : 'Pier connection required'}</span>
          </div>}
          {activeTab === pad && !!state.settings.setupOffers?.length && <section className="br-card br-stack">
            <h2>Offer notes from setup</h2>
            <ul>{state.settings.setupOffers.map(name => <li key={name}>{name}</li>)}</ul>
          </section>}
          {activeTab === pad && selected && <CreditBalance accountId={selected.id} version={state}/>}
          {activeTab === pad && !supplier && <CurrentRep reps={state.currentReps?.[accountId]}/>}
          {activeTab === pad && (selected
            ? <ProfileWorkspace offlineRep={staff?.role==='rep'} canPurchase={legacySupplier||staffSelling||rights.includes('purchaser')} key={`draft:${selected.id}`} account={selected} accounts={state.accounts} supplier={supplier} draftId={draftId} version={state} draftCount={state.orderPage.counts.draft ?? 0} run={run} busy={busy} commandError={error} offlineDrafts={offlineDrafts}
                onAccount={id => openPad(id)} onDraft={setDraftId} onPrepared={() => { setDraftId(''); setTab('Orders') }} />
            : accountId ? <p role="status">{accountLoading?'Loading selected trade account…':'The selected trade account could not be loaded. Refresh records to try again.'}</p> : <div className="br-page-empty">{staff?<Empty title="No assigned trade accounts">The owner must explicitly assign accounts before you can sell.</Empty>:legacySupplier
              ? <Empty title="Your first trade relationship starts here" actions={<><button onClick={() => go('Accounts')}>Add trade account</button><button className="br-secondary" onClick={() => go('Move in')}>Move in accounts</button></>}>Add a trade account with its agreed prices, then write its orders here, styles down and sizes across.</Empty>
              : <Empty title="Your account is not linked yet">Ask your supplier to connect this email to your trade account.</Empty>}</div>)}
          {activeTab === 'Line sheets' && <LineSheets offlineRep={staff?.role==='rep'} accounts={state.accounts} merchant={Boolean(legacySupplier||staff?.role==='sales-manager')} canCampaign={Boolean(legacySupplier||staffSelling)} version={state} onPrepared={()=>{void reload();setTab('Orders')}}/>}
          {activeTab === 'Line sheets' && legacySupplier && <ConfirmationSettings />}
          {activeTab === 'Accounts' && <Accounts canCreate={!staff||staff.accounts==='all'} canInvite={legacySupplier} version={state} run={run} busy={busy} onOrder={id => openPad(id)} />}
          {activeTab === 'Accounts' && (legacySupplier||staff?.role==='sales-manager'&&staff.accounts==='all') && <RepAssignments version={state} run={run} busy={busy}/>}
          {activeTab === 'Accounts' && legacySupplier && state.accounts.length > 0 && <Locations accounts={state.accounts} busy={busy} run={run} version={state.accounts} reviewCertificates />}
          {(activeTab === 'Accounts' && applicationRight==='review' || activeTab === 'Applications' && applicationRight==='documents') && <Applications version={state} busy={busy} run={run}/>}
          {activeTab === 'Accounts' && legacySupplier && <ApplicationRules version={state} busy={busy} run={run}/>}
          {activeTab === 'Accounts' && legacySupplier && <UsagePublisher busy={busy} run={run}/>}
          {activeTab === 'Accounts' && legacySupplier && <SalesTerms accounts={state.accounts} busy={busy} run={run} />}
          {activeTab === 'Team'&&state.actor.role==='owner'&&<StaffMembers accounts={state.accounts} version={state} run={run} busy={busy}/>}
          {activeTab === 'Reports'&&staff?.role==='sales-manager'&&staff.accounts==='all'&&<CommissionSettings onSaved={()=>void reload()}/>}
          {activeTab === 'Reports'&&staff?.role==='rep'&&<RepAssignments version={state} run={run} busy={busy}/>}
          {activeTab === 'Reports'&&staff&&<StaffWorkspace actor={state.actor} accounts={state.accounts} orders={state.orders} people={state.people} run={run} busy={busy} version={state} onOpen={order=>openPad(order.accountId,order.id)}/>}
          {activeTab === 'Reports' && staff?.reports.includes('commissions') && (staff.role==='rep'||staff.role==='sales-manager'&&staff.accounts==='all') && <RepPerformance version={state} busy={busy} run={run}/>}
          {activeTab === 'Follow-ups'&&staff&&<Followups/>}
          {activeTab === 'Company' && companyAdmin && <CompanyUsers accounts={state.accounts} version={state} busy={busy} run={run} supplier={false}/>}
          {activeTab === 'Company' && companyAdmin && <CompanyRoutes accounts={state.accounts} version={state} busy={busy} run={run}/>}
          {activeTab === 'Accounts' && legacySupplier && <CompanyUsers accounts={state.accounts} version={state} busy={busy} run={run} supplier/>}
          {activeTab === 'Accounts' && legacySupplier && <CompanyRoutes accounts={state.accounts} version={state} busy={busy} run={run}/>}
          {(legacySupplier || staffSelling) && <div hidden={activeTab !== pad}><Visits seller={{id: state.actor.id, canPublish: legacySupplier}} accountId={activeTab === pad ? selected?.id : undefined} version={state} canSell canHandOff={legacySupplier || staff?.role === 'sales-manager' && staff.warehouses === 'all'} busy={busy} run={run} /></div>}
          {activeTab === 'Orders' && staff?.role === 'operations' && staff.warehouses === 'all' && <Visits version={state} canSell={false} canHandOff busy={busy} run={run} />}
          {activeTab === 'Orders' && !supplier && rights.includes('approver') && <ApprovalNotices version={state} />}
          {activeTab === 'Settings' && supplier && <OrderNoticePreferences/>}
          {activeTab === 'Orders' && <Orders focusOrderId={focusOrderId} onResultFocused={() => { setFocusOrderId(''); returnFocus.current = null }} orders={state.orders} accounts={state.accounts} people={state.people} viewer={state.actor.id} supplier={supplier} canOperate={legacySupplier||Boolean(staff&&['sales-manager','operations'].includes(staff.role)&&staff.warehouses==='all')} canPreviewStyleImpact={legacySupplier||staff?.role==='sales-manager'&&staff.warehouses==='all'} stockExceptionLimitCents={staff?.stockExceptionLimitCents} canExcept={legacySupplier||staff?.role==='sales-manager'&&staff.stockExceptionLimitCents>0} canQuote={legacySupplier||staff?.role==='sales-manager'} companyApprover={legacySupplier||rights.includes('approver')} companyManager={!staff&&rights.includes('administrator')} canPurchase={legacySupplier||staffSelling||rights.includes('purchaser')} finance={finance} busy={busy} run={run} onOpen={order => openPad(order.accountId, order.id)} onRenewCertificate={!supplier && companyAdmin ? setCertificateRenewal : undefined}>
            {legacySupplier && <SeasonalRetirementReview accounts={state.accounts} />}
            <OrderNotices version={state} onOpen={id=>setFocusOrderId(id)}/>
            {!supplier && <details className="br-details" onToggle={event=>setNoticePreferencesOpen(event.currentTarget.open)}><summary>Order notice preferences</summary>{noticePreferencesOpen&&<OrderNoticePreferences onSaved={()=>void reload()}/>}</details>}
          </Orders>}
          {activeTab === 'Orders' && (legacySupplier||staffSelling||!staff&&purchasing) && <Quotes canApproveDiscount={legacySupplier||staff?.role==='sales-manager'} discountLimitCents={staff?.discountLimitCents} canQuoteDelivery={legacySupplier||staff?.role==='sales-manager'} canPurchase={legacySupplier||staffSelling||Boolean(state.actor.company?.rights.includes('purchaser'))} supplier={supplier} busy={busy} run={run} version={state.orders} />}
          {activeTab === 'Orders' && finance && <StatementCard accounts={state.accounts} />}
          {activeTab === 'Orders' && !supplier && rights.includes('finance') && state.actor.company && <InvoiceReminderPreference key={state.actor.company.accountId} accountId={state.actor.company.accountId} />}
          {activeTab === 'Orders' && !supplier && companyAdmin && state.accounts.length > 0 && <Locations accounts={state.accounts} busy={busy} run={run} version={state.orders} renewal={certificateRenewal} />}
          {activeTab === 'Orders' && !supplier && finance && <ExportLinks supplier={false} resaleCertificates={companyAdmin} />}
          {activeTab === 'Move in' && supplier && <>{state.actor.role==='owner'&&<><WizCommerceMoveIn reload={reload} /><CutoverReview /><DeltaCutoverReview /></>}<MoveIn reload={reload} />{legacySupplier&&<CatalogMaintenance accounts={state.accounts} />}</>}
          {activeTab === 'Move in' && supplier && state.actor.role === 'owner' && <ShopifyB2BMoveIn reload={reload} />}
          {activeTab === 'Move in' && supplier && state.actor.role === 'owner' && <BrandboomMoveIn reload={reload} />}
          {activeTab === 'Settings' && state.actor.role==='owner' && <StorefrontSettings value={branding} onSaved={reload}/>}
          {activeTab === 'Settings' && state.actor.role==='owner' && <><QboSettings accounts={state.accounts}/><XeroSettings accounts={state.accounts}/></>}
          {activeTab === 'Settings' && (state.actor.role==='owner'||staff?.entitlements?.includes('catalog-media')) && <CatalogMedia />}
          {activeTab === 'Audit' && supplier && <CommercialAudit />}
          {activeTab === 'Data' && state.actor.role==='owner' && <AccountErasure accounts={state.accounts} run={run} version={state} busy={busy}/>}
          {activeTab === 'Data' && state.actor.role==='owner' && <ApplicationRetention run={run} version={state} busy={busy}/>}
          {activeTab === 'Data' && legacySupplier && <StockSync />}
          {activeTab === 'Data' && legacySupplier && <PromotionSettings />}
          {activeTab === 'Data'&&legacySupplier&&<PrebookSettings version={state} run={run} busy={busy}/>}
          {activeTab === pad && !supplier && selected && <StockAlerts key={selected.id} accountId={selected.id} />}
          {activeTab === 'Data' && legacySupplier && <ProfileConfiguration accounts={state.accounts} version={state}/>}
          {(activeTab === 'Data' && legacySupplier || activeTab === 'Reports' && staff?.role==='finance') && <PaymentPromises accounts={state.accounts}/>}
          {(activeTab === 'Data' && legacySupplier || activeTab === 'Reports' && staff?.role==='finance') && <CreditSettings accounts={state.accounts} ownerId={state.actor.id} ownerLabel={state.actor.email}/>}
          {activeTab === 'Data' && state.actor.role==='owner' && <details className="br-details"><summary>Payment settings</summary><CardSettings /></details>}
          {activeTab === 'Data' && supplier && <DataTools owner={state.actor.role==='owner'} accounts={state.accounts} freshness={state.settings.stockFreshnessMinutes} busy={busy} run={run} />}
        </>}
      </section></HydrationUnit>
    </main>
    <HydrationUnit><footer className="br-footer"><span>{branding.displayName} · Price books and orders retain their ISO currency</span>{state && branding.supportUrl && <a className="br-support" href={branding.supportUrl}>Contact support · {new URL(branding.supportUrl).hostname}</a>}<a href="/setup">Installation settings</a></footer></HydrationUnit>
  </div>
}
