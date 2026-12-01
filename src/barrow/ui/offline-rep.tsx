import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Notice } from './primitives'
import { StyleCard } from './style-card'
import { StyleMatrix } from './style-matrix'
import { StorefrontPrice } from './storefront-price'
import { groupStyles } from './styles'
import { when } from './types'
import {
 checkVault, readVault, removeOfflineDownload, saveOfflineDraft, shellFailedMessage, shellPreparePath, shellReadyMessage, supportsOfflineRep, unlockVault, vaultName,
 type OfflineSnapshot, type Vault,
} from './offline-vault'
import { errorMessage } from './api'

const formatAge = new Intl.RelativeTimeFormat('en', { numeric: 'always' })
function age(value: string, time: number) {
 const minutes = Math.max(0, Math.floor((time - Date.parse(value)) / 60_000))
 return minutes < 60 ? formatAge.format(-minutes, 'minute') : minutes < 1440 ? formatAge.format(-Math.floor(minutes / 60), 'hour') : formatAge.format(-Math.floor(minutes / 1440), 'day')
}

export function OfflineRepWorkspace() {
 const [vault, setVault] = useState<Vault | null>(null)
 const [access, setAccess] = useState<'checking' | Exclude<Awaited<ReturnType<typeof checkVault>>, 'removed'>>('checking')
 const [opened, setOpened] = useState<Awaited<ReturnType<typeof unlockVault>> | null>(null)
 const [quantities, setQuantities] = useState<Record<string, string>>({})
 const [passphrase, setPassphrase] = useState('')
 const [problem, setProblem] = useState('')
 const [busy, setBusy] = useState(false)
 const ready = useRef(false)

 useEffect(() => {
  // A controlled frame loads the same public shell and its actual build assets
  // before the signed-in workspace reports that a download is ready.
  if (window.parent !== window) {
   const loaded = async () => {
    await document.fonts.ready
    const controller = navigator.serviceWorker.controller
    if (location.pathname + location.search !== shellPreparePath || !controller) return
    const channel = new MessageChannel()
    channel.port1.onmessage = event => {
     window.parent.postMessage(event.data === true ? shellReadyMessage : shellFailedMessage, location.origin)
     channel.port1.close()
    }
    controller.postMessage('barrow-rep-commit-shell', [channel.port2])
   }
   if (document.readyState === 'complete') void loaded()
   else window.addEventListener('load', loaded, { once: true })
   return () => window.removeEventListener('load', loaded)
  }
  if (!supportsOfflineRep()) {
   setProblem('Use a supported browser on HTTPS to open this workspace.')
   setAccess('unverified')
   return
  }

  let generation = 0
  async function validate(hide: boolean) {
   const current = ++generation
   if (hide) { ready.current = false; setAccess('checking') }
   try {
    const stored = readVault()
    if (!stored) {
     setVault(null); setOpened(null); setQuantities({}); setAccess('authorized')
     return
    }
    setVault(stored)
    const status = await checkVault(stored)
    if (current !== generation) return
    if (status === 'removed') {
     setVault(readVault()); setOpened(null); setQuantities({}); setPassphrase('')
     setProblem('Barrow removed this download and its local draft because access ended.')
     setAccess('unverified')
     return
    }
    ready.current = status === 'authorized' || status === 'offline'
    if (!ready.current) { setOpened(null); setQuantities({}); setPassphrase('') }
    setAccess(status)
   } catch (cause) {
    if (current !== generation) return
    ready.current = false
    setAccess('unverified')
    setProblem(errorMessage(cause))
   }
  }
  const connection = () => void validate(true)
  const focused = () => { if (document.visibilityState === 'visible') connection() }
  const changed = (event: StorageEvent) => {
   if (event.key !== vaultName && event.key !== null) return
   setOpened(null); setQuantities({}); setPassphrase('')
   connection()
  }
  connection()
  window.addEventListener('online', connection)
  window.addEventListener('offline', connection)
  window.addEventListener('storage', changed)
  document.addEventListener('visibilitychange', focused)
  const timer = window.setInterval(() => {
   if (document.visibilityState === 'visible' && navigator.onLine) void validate(false)
  }, 30_000)
  return () => {
   generation++
   ready.current = false
   window.removeEventListener('online', connection)
   window.removeEventListener('offline', connection)
   window.removeEventListener('storage', changed)
   document.removeEventListener('visibilitychange', focused)
   clearInterval(timer)
  }
 }, [])

 async function unlock(event: FormEvent) {
  event.preventDefault()
  if (!vault || busy || !ready.current) return
  setBusy(true); setProblem('')
  try {
   const value = await unlockVault(vault, passphrase)
   if (ready.current && readVault()?.iv === vault.iv) { setOpened(value); setQuantities(value.draft.quantities) }
  } catch {
   setProblem('Could not unlock the download. Check the device passphrase.')
  } finally {
   setPassphrase(''); setBusy(false)
  }
 }

 async function remove() {
  await removeOfflineDownload()
  setVault(null); setOpened(null); setQuantities({}); setPassphrase(''); setProblem('')
 }

 const view = access === 'offline' || access === 'authorized'
 return <div className="barrow br-storefront">
  <header className="br-top">
   <a href="/rep-offline" className="br-brand"><img className="br-mark" src="/brand/mark.svg" alt="" width="26" height="26" />Barrow Offline</a>
   <div className="br-session">
    {opened && <button type="button" className="br-quiet" onClick={() => { setOpened(null); setQuantities({}) }}>Lock device copy</button>}
    <a href="/app">Online workspace</a>
   </div>
  </header>
  <main id="main-content" className="br-main br-main-pad br-stack">
   {problem && <Notice error>{problem}</Notice>}
   {access === 'checking' && <p role="status">Checking offline download…</p>}
   {vault && access === 'sign-in' && <Notice error>Sign in as the rep who downloaded this device copy to check access.</Notice>}
   {vault && access === 'unverified' && <Notice error>Barrow could not verify access. Reconnect or open the online workspace to sign in.</Notice>}
   {vault && view && opened && <OfflineMatrix snapshot={opened.snapshot} quantities={quantities} onQuantity={setQuantities} online={access === 'authorized'}
    onSave={async quantities => {
     if (!ready.current) throw new Error('Wait for Barrow to check access before saving.')
     const updated = await saveOfflineDraft(vault, opened.key, opened.snapshot, { quantities })
     setVault(updated)
     setOpened(value => value && ({ ...value, draft: { quantities } }))
    }} />}
   {vault && view && !opened && <form className="br-card br-stack" onSubmit={event => void unlock(event)}>
    <h1>Unlock offline workspace</h1>
    <label>Device passphrase<input type="password" required maxLength={256} autoComplete="current-password" value={passphrase} onChange={event => setPassphrase(event.target.value)} /></label>
    <div className="br-actions"><button disabled={busy}>{busy ? 'Unlocking…' : 'Unlock device copy'}</button></div>
   </form>}
   {!vault && access !== 'checking' && <section className="br-card"><h1>No offline download</h1><p>Sign in to the online workspace as a rep and download an assigned account.</p></section>}
   {vault && !opened && access !== 'checking' && <details className="br-card">
    <summary>Remove offline download</summary><p>This removes the snapshot and its local draft from this browser.</p>
    <button type="button" className="br-secondary" onClick={() => void remove().catch(cause => setProblem(errorMessage(cause)))}>Remove from this device</button>
   </details>}
  </main>
 </div>
}

function OfflineMatrix({ snapshot, quantities, onQuantity, online, onSave }: {
 snapshot: OfflineSnapshot; quantities: Record<string, string>; online: boolean
 onQuantity: (quantities: Record<string, string>) => void
 onSave: (quantities: Record<string, string>) => Promise<void>
}) {
 const prefix = useId()
 const cells = useRef(new Map<string, HTMLInputElement>())
 const [selected, setSelected] = useState('')
 const [time, setTime] = useState(Date.now)
 const [saving, setSaving] = useState(false)
 const [saved, setSaved] = useState('')
 const [problem, setProblem] = useState('')
 const { rows, columns } = groupStyles(snapshot.items.filter(item => item.eligible !== false), snapshot.currency)
 const unavailable = snapshot.items.filter(item => item.eligible === false)
 const shown = rows.find(row => row.key === selected) ?? rows[0]

 useEffect(() => {
  const timer = setInterval(() => setTime(Date.now()), 60_000)
  return () => clearInterval(timer)
 }, [])

 async function save() {
  setSaving(true); setProblem('')
  try { await onSave(quantities); setSaved('Draft saved on this device.') }
  catch (cause) { setProblem(errorMessage(cause)) }
  finally { setSaving(false) }
 }

 return <>
  <section className="br-card br-stack" aria-label="Downloaded account">
   <h1>{snapshot.account}</h1>
   {snapshot.sheet && <><h2>{snapshot.sheet.name}</h2><p>{snapshot.sheet.season} · Ship {snapshot.sheet.shipStart} to {snapshot.sheet.shipEnd}</p></>}
   {snapshot.profile && <p>{snapshot.profile.brandName} · Seller {snapshot.profile.seller.legalName} · {snapshot.profile.name}</p>}
   <p>{online ? 'Connected · Device snapshot' : 'Offline · Device snapshot'} · {snapshot.currency}</p>
   <p>Stock observed <time dateTime={snapshot.observedAt}>{when(snapshot.observedAt)}</time> ({age(snapshot.observedAt, time)}). Prices as of <time dateTime={snapshot.pricesAt}>{when(snapshot.pricesAt)}</time> ({age(snapshot.pricesAt, time)}).</p>
   <p>{snapshot.display !== 'retail' && 'Amounts use downloaded unit prices. '}Save quantities as a local draft. Prepare and review the order in the online workspace with current prices, stock and terms. No stock is reserved.</p>
   {snapshot.sheet?.presentation && <details><summary>{snapshot.sheet.presentation.title}</summary><p>{snapshot.sheet.presentation.introduction}</p>
    {snapshot.sheet.presentation.sections.map((section, index) => <section key={index}><h3>{section.title}</h3><p>{section.text}</p><p>{section.skus.join(', ')}</p></section>)}
   </details>}
   {!!snapshot.sheet?.packs?.length && <details><summary>Size runs and assortment packs</summary>
    <ul>{snapshot.sheet.packs.map(pack => <li key={pack.id}>{pack.name} ({pack.kind === 'run' ? 'size run' : 'assortment pack'}) · {pack.lines.map(line => `${line.sku} × ${line.quantity}`).join(', ')}</li>)}</ul>
   </details>}
   {unavailable.length > 0 && <details><summary>Unavailable variants at download</summary>
    <ul>{unavailable.map(item => <li key={item.sku}>{item.sku} · {item.name} <StorefrontPrice item={item} currency={snapshot.currency} display={snapshot.display} /></li>)}</ul>
   </details>}
  </section>
  {rows.length > 0 ? <div className="br-pad">
   <div className="br-pad-head"><h2>Size matrix</h2></div>
   <StyleCard row={shown} priceDisplay={snapshot.display} observedAt={snapshot.observedAt} offline />
   <section className="br-matrix-card br-card" aria-label="Size matrix">
    <StyleMatrix offline priceDisplay={snapshot.display} prefix={prefix} rows={rows} columns={columns} quantities={quantities}
     busy={saving} selected={shown?.key ?? ''} customer={snapshot.account} changes={{}} kept={new Set()} cells={cells}
     onSelect={setSelected} onQuantity={(sku, value) => {
      setSaved(''); onQuantity({ ...quantities, [sku]: value })
     }} />
   </section>
   <div className="br-pad-send">
    <button type="button" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save offline draft'}</button>
    {saved && <p role="status">{saved}</p>}
    {problem && <Notice error>{problem}</Notice>}
   </div>
  </div> : <Notice>No eligible products were available when this snapshot was downloaded.</Notice>}
 </>
}
