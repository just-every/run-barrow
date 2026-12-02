import { useEffect, useRef, useState } from 'react'
import type { OfflineDraft } from '../offline-draft'
import { errorMessage, request } from './api'

type Entry = { payload: OfflineDraft; writtenAt: string } & (
 { status: 'queued' } | { status: 'blocked'; message: string } | { status: 'synced'; orderId: string }
)
const prefix = (actorId: string) => `barrow:offline-draft:v1:${actorId}:`
const storageKey = (draft: OfflineDraft) => prefix(draft.actorId) + draft.key

function readEntry(key: string): Entry | undefined {
 try { return JSON.parse(localStorage.getItem(key) ?? 'null') ?? undefined }
 catch { return undefined }
}

function readQueue(actorId: string) {
 const entries: Entry[] = []
 for (let index = 0; index < localStorage.length; index++) {
  const key = localStorage.key(index)
  if (!key?.startsWith(prefix(actorId))) continue
  const entry = readEntry(key)
  if (entry?.payload?.actorId === actorId && typeof entry.writtenAt === 'string' && storageKey(entry.payload) === key) entries.push(entry)
 }
 return entries.sort((a,b) => a.writtenAt.localeCompare(b.writtenAt))
}

export function useOfflineDrafts(actorId: string | undefined, onSaved: () => Promise<void>) {
 const [entries, setEntries] = useState<Entry[]>([])
 const [online, setOnline] = useState(true)
 const [syncing, setSyncing] = useState('')
 const [error, setError] = useState('')
 const wake = useRef<() => void>(() => {})

 useEffect(() => {
  if (!actorId) return
  let active = true, running = false
  let retry: ReturnType<typeof setTimeout> | undefined
  const update = () => {
   try {
    const queue = readQueue(actorId)
    setEntries(queue)
    return queue
   } catch {
    setError('Offline drafts are unavailable in this browser. Check your browser storage settings.')
    return []
   }
  }
  async function sync() {
   if (!active || running || !navigator.onLine) return
   clearTimeout(retry)
   running = true
   let saved = false
   try {
    for (const entry of update()) {
     if (!active || !navigator.onLine) break
     const key = storageKey(entry.payload)
     if (entry.status !== 'queued' || readEntry(key)?.status !== 'queued') continue
     setSyncing(entry.payload.key)
     let result: Entry
     try {
      const { result: draft } = await request<{ result: { id: string } }>('/api/barrow/commands',
       { type: 'order.sync-draft', payload: entry.payload }, false, AbortSignal.timeout(15_000))
      if (!draft?.id) continue
      result = { ...entry, status: 'synced', orderId: draft.id }
     } catch (cause) {
      const { status, code } = cause as { status?: number; code?: string }
      // Keep the same key after an uncertain response. Replay can recover the committed draft.
      if (!status || status >= 500 || [401,429].includes(status) || ['CONFLICT','CUTOVER_IO_BUSY'].includes(code ?? '')) continue
      result = { ...entry, status: 'blocked', message: errorMessage(cause) }
     }
     if (!active) break
     const current = readEntry(key)
     if (current?.status !== 'queued' || JSON.stringify(current.payload) !== JSON.stringify(entry.payload)) continue
     try {
      localStorage.setItem(key, JSON.stringify(result))
      saved ||= result.status === 'synced'
      update()
     } catch {
      setError('The sync result could not be kept on this device. Barrow will retry the same draft.')
     }
    }
   } finally {
    running = false
    if (active) {
     setSyncing('')
     if (saved) void onSaved().catch(() => {})
     if (navigator.onLine && update().some(entry => entry.status === 'queued')) retry = setTimeout(() => void sync(), 10_000)
    }
   }
  }
  function networkChanged() {
   setOnline(navigator.onLine)
   void sync()
  }
  function storageChanged(event: StorageEvent) {
   if (!event.key || event.key.startsWith(prefix(actorId!))) {
    update()
    void sync()
   }
  }
  wake.current = () => { update(); void sync() }
  setError('')
  setSyncing('')
  update()
  networkChanged()
  window.addEventListener('online', networkChanged)
  window.addEventListener('offline', networkChanged)
  window.addEventListener('storage', storageChanged)
  return () => {
   active = false
   clearTimeout(retry)
   wake.current = () => {}
   window.removeEventListener('online', networkChanged)
   window.removeEventListener('offline', networkChanged)
   window.removeEventListener('storage', storageChanged)
  }
 }, [actorId, onSaved])

 function save(draft: Omit<OfflineDraft, 'key' | 'actorId'>, previousKey?: string) {
  if (!actorId) return false
  const payload = { ...draft, actorId, key: previousKey ?? crypto.randomUUID() }
  const key = storageKey(payload)
  try {
   if (previousKey && readEntry(key)?.status !== 'blocked') {
    setError('The offline draft changed in this browser. Open its current result before continuing.')
    return false
   }
   const entry: Entry = { payload, writtenAt: new Date().toISOString(), status: 'queued' }
   localStorage.setItem(key, JSON.stringify(entry))
   setError('')
   wake.current()
   return true
  } catch {
   setError('The draft could not be saved on this device. Keep this order pad open and check your browser storage settings.')
   return false
  }
 }

 function dismiss(entry: Entry) {
  if (entry.payload.actorId !== actorId || entry.status === 'queued') return
  try {
   const key = storageKey(entry.payload)
   if (readEntry(key)?.status === entry.status) localStorage.removeItem(key)
   wake.current()
  } catch {
   setError('The offline draft could not be removed from this device.')
  }
 }

 return { entries: entries.filter(entry => entry.payload.actorId === actorId), online, syncing, error, save, dismiss }
}

export type OfflineDraftQueue = ReturnType<typeof useOfflineDrafts>
