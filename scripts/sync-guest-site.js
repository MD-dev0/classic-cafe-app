/*
 * Copy the built guest menu site into public/guest-site/.
 *
 *   node scripts/sync-guest-site.js
 *
 * Source:  ../classic-cafe/site/dist/classic-cafe (relative to this repository)
 * Target:  public/guest-site/
 *
 * The source folder is only read, never edited. The copy gets two additions:
 *   1. index.html carries <meta name="menu-source" content="api"> so the site
 *      fetches the staff app's /api/public/menu instead of only its snapshot.
 *   2. sw.js has its fetch handler restricted to the menu's own files, so the
 *      staff pages, /print, /api/, /healthz, /menu-photo/ and staff assets are
 *      never intercepted or cached by the guest service worker.
 */
import { cpSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '..');
export const DEFAULT_SOURCE_DIR = resolve(ROOT, '..', 'classic-cafe', 'site', 'dist', 'classic-cafe');
export const DEFAULT_TARGET_DIR = join(ROOT, 'public', 'guest-site');

const MENU_SOURCE_META = '<meta name="menu-source" content="api">';
const FETCH_MARKER = "self.addEventListener('fetch', (event) => {";
const REQUIRED_FILES = ['index.html', 'sw.js', 'app.js', 'menu-data.js', 'styles.css'];

/*
 * The fetch handler below replaces the template's generic one. It handles only
 * the guest menu's own document and static assets. Any other same-origin path
 * falls straight through to the network without respondWith() and without a
 * cache read or write.
 */
const RESTRICTED_FETCH_HANDLER = `${FETCH_MARKER}
  const url = new URL(event.request.url);

  // Only same-origin GET requests can be handled.
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;

  const path = url.pathname;

  // The menu's own document and files only. /staff, /print, /api/, /healthz,
  // /menu-photo/, /assets/ and /classic-guest all return before any cache work.
  const isDocument = path === '/' || path === '/index.html';
  const isMenuData = path === '/menu-data.js';
  const isMenuAsset = /^\\/(?:styles\\.css|app\\.js|logo\\.png|logo-192\\.png|logo-512\\.png)$/.test(path) ||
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
`;

/**
 * Copy the built site and apply the two served-copy changes.
 *
 * Throws before touching the target when the source folder (or a required
 * build file in it) is missing. The source is only read.
 */
export function syncGuestSite({
  sourceDir = process.env.GUEST_SITE_SOURCE?.trim() || DEFAULT_SOURCE_DIR,
  targetDir = DEFAULT_TARGET_DIR
} = {}) {
  const source = resolve(sourceDir);
  const target = resolve(targetDir);
  if (!sourceDir || !existsSync(source) || !statSync(source).isDirectory()) {
    throw new Error(`Guest site source folder is missing: ${source}`);
  }
  for (const file of REQUIRED_FILES) {
    if (!existsSync(join(source, file))) {
      throw new Error(`Guest site source is incomplete: ${file} is missing from ${source}`);
    }
  }

  cpSync(source, target, { recursive: true, force: true });

  const indexPath = join(target, 'index.html');
  let html = readFileSync(indexPath, 'utf8');
  const existingMeta = /<meta[^>]+name=["']menu-source["'][^>]*>/i;
  if (existingMeta.test(html)) {
    html = html.replace(existingMeta, MENU_SOURCE_META);
  } else {
    if (!/<\/head>/i.test(html)) {
      throw new Error('Guest site index.html has no </head> to carry the menu-source meta tag');
    }
    html = html.replace(/<\/head>/i, `  ${MENU_SOURCE_META}\n</head>`);
  }
  writeFileSync(indexPath, html);

  const swPath = join(target, 'sw.js');
  const sw = readFileSync(swPath, 'utf8');
  const handlerAt = sw.indexOf(FETCH_MARKER);
  if (handlerAt === -1) {
    throw new Error('Guest site sw.js has no fetch handler to restrict');
  }
  writeFileSync(swPath, `${sw.slice(0, handlerAt)}${RESTRICTED_FETCH_HANDLER}`);

  return { source, target };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { source, target } = syncGuestSite();
    console.log(`Guest site synced: ${source} -> ${target}`);
    console.log('  index.html: menu-source=api meta tag present');
    console.log('  sw.js: fetch handler restricted to the guest menu files');
  } catch (err) {
    console.error(`Guest site sync refused: ${err.message}`);
    process.exit(1);
  }
}
