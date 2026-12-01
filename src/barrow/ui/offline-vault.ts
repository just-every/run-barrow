import type { OfflineDownload } from '../rep-offline'

export const offlinePath = '/rep-offline'
export const offlineManifest = { rel: 'manifest', href: '/barrow-rep.webmanifest' } as const
export const vaultName = 'barrow-rep-offline-v1'
export const shellReadyMessage = 'barrow-rep-shell-ready'
export const shellFailedMessage = 'barrow-rep-shell-failed'
export const shellPreparePath = offlinePath + '?prepare=1'
export type OfflineSnapshot = OfflineDownload['snapshot']
export type OfflineDraft = { quantities: Record<string, string> }
export type Vault = { receipt: string; salt: string; iv: string; encrypted: string; needsSignIn?: boolean }
type Payload = { snapshot: OfflineSnapshot; draft: OfflineDraft }

const encoder = new TextEncoder()
const decode = (value: string) => Uint8Array.from(atob(value), character => character.charCodeAt(0))
function encode(value: Uint8Array) {
 const parts: string[] = []
 for (let i = 0; i < value.length; i += 8192) parts.push(String.fromCharCode(...value.subarray(i, i + 8192)))
 return btoa(parts.join(''))
}

export function readVault(): Vault | null {
 const value = localStorage.getItem(vaultName)
 return value ? JSON.parse(value) : null
}

function clearVault() {
 localStorage.removeItem(vaultName)
}

export function removeOfflineDownload() {
 return navigator.locks.request(vaultName, clearVault)
}

export function supportsOfflineRep() {
 return window.isSecureContext && Boolean(navigator.serviceWorker && navigator.locks && crypto.subtle)
}

async function deviceKey(passphrase: string, salt: Uint8Array<ArrayBuffer>) {
 const material = await crypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveKey'])
 return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 600_000, hash: 'SHA-256' }, material,
  { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

async function encrypt(vault: Pick<Vault, 'receipt' | 'salt'>, key: CryptoKey, payload: Payload): Promise<Vault> {
 const iv = crypto.getRandomValues(new Uint8Array(12))
 const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(vault.receipt) }, key, encoder.encode(JSON.stringify(payload)))
 return { ...vault, iv: encode(iv), encrypted: encode(new Uint8Array(encrypted)) }
}

export async function unlockVault(vault: Vault, passphrase: string) {
 const key = await deviceKey(passphrase, decode(vault.salt))
 const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(vault.iv), additionalData: encoder.encode(vault.receipt) }, key, decode(vault.encrypted))
 return { key, ...JSON.parse(new TextDecoder().decode(clear)) as Payload }
}

export async function saveOfflineDownload(download: OfflineDownload, passphrase: string) {
 const salt = crypto.getRandomValues(new Uint8Array(16))
 const key = await deviceKey(passphrase, salt)
 const vault = await encrypt({ salt: encode(salt), receipt: download.receipt }, key, { snapshot: download.snapshot, draft: { quantities: {} } })
 await navigator.locks.request(vaultName, async () => {
  if (await verifyReceipt(vault.receipt) !== 'authorized') throw new Error('Barrow could not confirm access. Sign in and download again.')
  localStorage.setItem(vaultName, JSON.stringify(vault))
 })
}

export async function saveOfflineDraft(vault: Vault, key: CryptoKey, snapshot: OfflineSnapshot, draft: OfflineDraft) {
 const updated = await encrypt({ receipt: vault.receipt, salt: vault.salt }, key, { snapshot, draft })
 return navigator.locks.request(vaultName, () => {
  if (readVault()?.iv !== vault.iv) throw new Error('This device copy changed. Reopen it before saving.')
  localStorage.setItem(vaultName, JSON.stringify(updated))
  return updated
 })
}

async function verifyReceipt(receipt: string) {
 let response: Response
 try {
  response = await fetch('/api/barrow/rep-offline/check', {
   method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(12_000),
   headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ receipt }),
  })
 } catch {
  return navigator.onLine ? 'unverified' : 'offline'
 }
 const result = await response.json<{ authorized?: boolean; error?: { code?: string } }>().catch(() => null)
 if (response.ok && result?.authorized === true) return 'authorized'
 if (response.status === 401 || result?.error?.code === 'OFFLINE_REP_MISMATCH') return 'sign-in'
 if ([403, 404].includes(response.status) && ['OFFLINE_ACCESS_ENDED', 'OFFLINE_DOWNLOAD_INVALID'].some(code => code === result?.error?.code)) return 'removed'
 return 'unverified'
}

export async function checkVault(vault: Vault) {
 const status = await verifyReceipt(vault.receipt)
 return navigator.locks.request(vaultName, () => {
  const current = readVault()
  if (current?.receipt !== vault.receipt) return 'unverified'
  if (status === 'removed') clearVault()
  if (status === 'sign-in' && !current.needsSignIn) {
   localStorage.setItem(vaultName, JSON.stringify({ ...current, needsSignIn: true }))
  }
  if (status === 'authorized' && current.needsSignIn) {
   const { needsSignIn, ...confirmed } = current
   localStorage.setItem(vaultName, JSON.stringify(confirmed))
  }
  return status === 'offline' && current.needsSignIn ? 'sign-in' : status
 })
}

export function prepareOfflineShell() {
 return navigator.locks.request(vaultName + '-shell', warmOfflineShell)
}

async function warmOfflineShell() {
 const registration = await navigator.serviceWorker.register('/barrow-rep-worker.js', { scope: offlinePath })
 const worker = registration.active ?? registration.installing ?? registration.waiting
 if (!worker) throw new Error('The offline workspace could not start.')
 await new Promise<void>((resolve, reject) => {
  const timer = window.setTimeout(() => finish(new Error('The offline workspace could not start.')), 20_000)
  const ready = () => {
   if (worker.state === 'activated') finish()
   if (worker.state === 'redundant') finish(new Error('The offline workspace could not start.'))
  }
  const finish = (error?: Error) => {
   clearTimeout(timer)
   worker.removeEventListener('statechange', ready)
   if (error) reject(error)
   else resolve()
  }
  worker.addEventListener('statechange', ready)
  ready()
 })
 await new Promise<void>((resolve, reject) => {
  const frame = document.createElement('iframe')
  frame.hidden = true
  frame.title = 'Preparing offline workspace'
  frame.src = shellPreparePath
  const timer = window.setTimeout(() => finish(new Error('The offline workspace could not be downloaded. Try again while connected.')), 45_000)
  function message(event: MessageEvent) {
   if (event.source !== frame.contentWindow || event.origin !== location.origin) return
   if (event.data === shellReadyMessage) finish()
   if (event.data === shellFailedMessage) finish(new Error('The offline workspace could not be saved on this device.'))
  }
  function finish(error?: Error) {
   clearTimeout(timer)
   window.removeEventListener('message', message)
   frame.remove()
   if (error) reject(error)
   else resolve()
  }
  window.addEventListener('message', message)
  document.body.appendChild(frame)
 })
}
