import { useState } from 'react'
import type { OfflineDownload as Download } from '../rep-offline'
import { errorMessage, request } from './api'
import { Notice } from './primitives'
import { offlinePath, prepareOfflineShell, saveOfflineDownload, supportsOfflineRep } from './offline-vault'

export function OfflineDownload({ accountId, profileId, sheetId }: { accountId: string; profileId?: string; sheetId?: string }) {
 const [passphrase, setPassphrase] = useState('')
 const [busy, setBusy] = useState(false)
 const [error, setError] = useState('')
 const [saved, setSaved] = useState(false)

 async function download() {
  setError('')
  setSaved(false)
  if (!supportsOfflineRep()) {
   setError('Use a supported browser on HTTPS to download this workspace.')
   return
  }
  if (passphrase.length < 12) {
   setError('Use a device passphrase of at least 12 characters.')
   return
  }
  setBusy(true)
  try {
   await prepareOfflineShell()
   const query = new URLSearchParams({ accountId, ...(profileId ? { profileId } : {}), ...(sheetId ? { sheetId } : {}) })
   const result = await request<Download>(`/api/barrow/rep-offline?${query}`)
   await saveOfflineDownload(result, passphrase)
   setPassphrase('')
   setSaved(true)
  } catch (cause) {
   setError(errorMessage(cause))
  } finally {
   setBusy(false)
  }
 }

 return <details className="br-card">
  <summary>{sheetId ? 'Download line sheet for offline use' : 'Download catalog for offline use'}</summary>
  <div className="br-stack">
   <p>This replaces the previous download and its local draft in this browser. Use a separate passphrase for this device.</p>
   <label>Device passphrase<input type="password" autoComplete="new-password" value={passphrase} maxLength={256} disabled={busy}
    onChange={event => setPassphrase(event.target.value)} onKeyDown={event => {
     if (event.key === 'Enter') { event.preventDefault(); if (!busy) void download() }
    }} /></label>
   <div className="br-actions">
    <button type="button" className="br-secondary" disabled={busy} onClick={() => void download()}>{busy ? 'Downloading…' : 'Download to this device'}</button>
    <a href={offlinePath}>Open offline workspace</a>
   </div>
   {error && <Notice error>{error}</Notice>}
   {saved && <Notice>Download ready. Open the offline workspace and use your browser’s install or Add to Home Screen option.</Notice>}
  </div>
 </details>
}
