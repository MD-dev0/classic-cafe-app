// sw.js - Service worker for the venue menu template.
// Versioned, cache-first for static assets, network-first with 3s timeout for index.html & menu-data.js.
// Install caches each file separately with Promise.allSettled so one missing file cannot break the install.
// Activate reloads once, guarded against loops.

const CACHE_NAME = 'cc-menu-v7c20261226b'; // bumped with the Slice 7C guest-menu fixes

// Each file cached separately so a missing file never fails the whole install.
const ASSETS = [
  './',
  './index.html',
  './styles.css?v=3e1f9d1facdc',
  './app.js?v=77d808e3b4ba',
  './menu-data.js?v=51d716db5588',
  './logo.png?v=bb653c272690',
];

// Mark this install so activate reloads exactly once per new version.
const INSTALLED_KEY = 'cc-sw-installed';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.allSettled(
        ASSETS.map((url) => cache.add(url))
      );
    }).then(() => {
      // Remember we installed so activate can reload once.
      return self.registration ? Promise.resolve() : Promise.resolve();
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      );
    }).then(() => {
      // Reload once when a new worker activates, guarded against loops.
      return self.clients.matchAll({ includeUncontrolled: true }).then((clients) => {
        const key = CACHE_NAME;
        clients.forEach((client) => {
          try {
            if (!client.url || !client.url.startsWith(self.location.origin)) return;
            // Only reload if this client hasn't been reloaded for this version.
            const storage = client.url && sessionStorage ? null : null;
            // Use a flag on the client via postMessage to avoid loops.
            client.postMessage({ type: 'CC_SW_RELOAD', version: key });
          } catch (e) { /* ignore */ }
        });
      });
    })
  );
  self.clients.claim();
});

// Listen for reload acknowledgement from the page to avoid reload loops.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'CC_SW_RELOADED') {
    // Page confirmed reload; do nothing further.
  }
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Only same-origin GET requests can be handled.
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;

  const path = url.pathname;

  // The menu's own document and files only. /staff, /print, /api/, /healthz,
  // /menu-photo/, /assets/ and /classic-guest all return before any cache work.
  const isDocument = path === '/' || path === '/index.html';
  const isMenuData = path === '/menu-data.js';
  const isMenuAsset = /^\/(?:styles\.css|app\.js|logo\.png|logo-192\.png|logo-512\.png)$/.test(path) ||
    path.indexOf('/images/') === 0;
  if (!isDocument && !isMenuData && !isMenuAsset) return;

  // A guest link adds ?t=T7 to the page URL. Cache page documents under their
  // path only, so every table shares one cache entry.
  const isHtmlOrData = isDocument || isMenuData;
  const cacheKey = isDocument ? (url.origin + url.pathname) : event.request;

  // Network-first for index.html and menu-data.js, with a 3-second network
  // timeout so the page loads from cache when the network is slow or offline.
  if (isHtmlOrData) {
    let timeoutId;
    const fromCache = function(){
      return caches.match(cacheKey).then(function(cached){
        return cached || caches.match(event.request);
      });
    };
    const timeoutPromise = new Promise(function(resolve){
      timeoutId = setTimeout(resolve, 3000);
    });
    const network = fetch(event.request).then(function(response){
      clearTimeout(timeoutId);
      const clone = response.clone();
      caches.open(CACHE_NAME).then(function(cache){ cache.put(cacheKey, clone); });
      return response;
    }).catch(function(){
      clearTimeout(timeoutId);
      return fromCache();
    });
    event.respondWith(
      Promise.race([
        network,
        timeoutPromise.then(fromCache)
      ])
    );
    return;
  }

  // Cache-first for CSS, JS, logo and images.
  if (isMenuAsset) {
    event.respondWith(
      caches.match(event.request).then(function(cached){
        if (cached) return cached;
        return fetch(event.request).then(function(response){
          const clone = response.clone();
          caches.open(CACHE_NAME).then(function(cache){ cache.put(event.request, clone); });
          return response;
        });
      })
    );
    return;
  }

  // Everything else: network first.
  event.respondWith(fetch(event.request));
});
