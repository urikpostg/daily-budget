// Caching service worker for Daily Budget.
//
// This has nothing to do with push notifications — it only makes the app open fast. Without
// it every launch re-downloads ~170 KB of Firebase SDK before a single line of app code runs,
// which on mobile data is most of the wait before anything appears on screen.
const CACHE = 'daily-budget-v1';

// Same-origin shell only. The Firebase SDK is cached at runtime instead: its URLs are
// versioned and immutable, and one failed cross-origin fetch here would fail the whole
// install and leave the app with no cache at all.
const SHELL = [
  'v2.html',
  'manifest.json?v=2',
  'apple-touch-icon.png?v=2',
  'icon-192.png?v=2',
  'favicon-32.png?v=2'
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      // allSettled, not addAll: a single missing icon must not abort the install.
      .then(c => Promise.allSettled(SHELL.map(u => c.add(u))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      // Only our own old versions. CacheStorage is shared across the whole origin, so a
      // blanket sweep here would delete the lunchbox app's cache from under it.
      .then(ks => Promise.all(ks.filter(k => k.startsWith('daily-budget-') && k !== CACHE)
                                .map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Anything that carries live data or identity is never cached: Firestore, the auth token
// endpoints, the sign-in widget and the FX rate. gstatic is a different host, so the SDK
// below is unaffected by this test.
const LIVE = /googleapis\.com|accounts\.google\.com|open\.er-api\.com/;
const SDK  = /^https:\/\/www\.gstatic\.com\/firebasejs\//;

self.addEventListener('fetch', e => {
  const req = e.request;
  if(req.method !== 'GET') return;
  const url = req.url;
  if(LIVE.test(url)) return;                     // straight to the network, untouched

  // Versioned and immutable — once seen, always from disk.
  if(SDK.test(url)){
    e.respondWith(
      caches.match(req).then(hit => hit || fetch(req).then(res => {
        if(res && res.ok){
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(req, copy));
        }
        return res;
      }))
    );
    return;
  }

  if(new URL(url).origin !== self.location.origin) return;

  // The lunchbox app under /lunchbox/ ships its own worker and cache. Our scope covers its
  // pages, so leave them alone rather than racing it to serve and cache them.
  if(new URL(url).pathname.includes('/lunchbox/')) return;

  // Shell: serve from cache first so a launch never waits on the network, then refresh in
  // the background. The page carries ?id=<budget>, so document lookups must ignore the
  // query or they'd miss the cached copy every time.
  const isDoc = req.mode === 'navigate' || req.destination === 'document';
  e.respondWith(
    caches.match(req, isDoc ? { ignoreSearch: true } : undefined).then(hit => {
      const net = fetch(req).then(res => {
        if(res && res.ok){
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(req, copy));
          if(hit && isDoc) notifyIfChanged(hit, res);
        }
        return res;
      }).catch(() => hit || Response.error());   // offline with nothing cached: a normal network error
      return hit || net;
    })
  );
});

// A deploy would otherwise sit unseen until the next launch. Compare ETags (GitHub Pages
// sends one) and tell the open page, which offers a reload.
async function notifyIfChanged(oldRes, newRes){
  try{
    const a = oldRes.headers.get('etag');
    const b = newRes.headers.get('etag');
    if(!a || !b || a === b) return;
    const cs = await self.clients.matchAll({ includeUncontrolled: true });
    cs.forEach(c => c.postMessage({ type: 'update-ready' }));
  }catch(e){}
}
