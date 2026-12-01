// The only cached document is the anonymous rep shell. Private API data is
// encrypted by the workspace and never passes through Cache Storage.
const shell = '/rep-offline'
const cacheName = 'barrow-rep-shell-v1'

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  const navigation = request.mode === 'navigate' && url.pathname === shell
  const asset = ['script', 'style', 'font', 'image'].includes(request.destination)
    && /^\/(?:assets|barrow|brand|fonts|src|node_modules\/\.vite|@vite|@id|@react-refresh)(?:\/|$)|^\/rer-theme\.css$/.test(url.pathname)
  if (!navigation && !asset) return
  event.respondWith((async () => {
    const cache = await caches.open(cacheName)
    const key = navigation ? shell : request.url
    try {
      const response = await fetch(navigation ? shell : request.url, { credentials: 'omit', redirect: 'error' })
      if (response.ok && (!navigation || response.headers.get('content-type')?.startsWith('text/html'))) {
        await cache.put(key, response.clone())
      }
      return response
    } catch (error) {
      const saved = await cache.match(key)
      if (saved) return saved
      throw error
    }
  })())
})
