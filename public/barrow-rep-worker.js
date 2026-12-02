// Cache the anonymous browser shell and its assets. Private API data is
// encrypted by the workspace and never passes through Cache Storage.
const shell = '/rep-offline'
const stagedShell = shell + '?prepare=1'
const cacheName = 'barrow-rep-shell-v1'

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

self.addEventListener('message', event => {
  const reply = event.ports[0]
  if (!reply || event.data !== 'barrow-rep-commit-shell' || event.source?.url !== self.location.origin + stagedShell) return
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName)
    const candidate = await cache.match(stagedShell)
    if (!candidate) return reply.postMessage(false)
    await cache.put(shell, candidate)
    await cache.delete(stagedShell)
    reply.postMessage(true)
  })().catch(() => reply.postMessage(false)))
})

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  const navigation = request.mode === 'navigate' && url.pathname === shell
  const preparing = navigation && url.pathname + url.search === stagedShell
  const asset = ['script', 'style', 'font', 'image'].includes(request.destination)
    && /^\/(?:assets|barrow|brand|fonts|src|node_modules\/\.vite|@vite|@id|@react-refresh)(?:\/|$)|^\/rer-theme\.css$/.test(url.pathname)
  if (!navigation && !asset) return
  event.respondWith((async () => {
    const cache = await caches.open(cacheName)
    try {
      const response = await fetch(navigation ? shell : request.url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(8000) })
      if (response.ok && asset) await cache.put(request.url, response.clone())
      if (response.ok && preparing && response.headers.get('content-type')?.startsWith('text/html')) {
        await cache.put(stagedShell, response.clone())
      }
      return response
    } catch (error) {
      // A failed refresh must leave the last fully loaded download reopenable.
      const saved = preparing ? undefined : await cache.match(navigation ? shell : request.url)
      if (saved) return saved
      throw error
    }
  })())
})
