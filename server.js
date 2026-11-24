import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { networkInterfaces } from 'node:os';
import { config, qrBaseUrl, qrBaseUrlSource, PUBLIC_DIR, ROOT, DATA_DIR } from './src/config.js';
import { seed, checkpointWAL } from './src/db.js';
import { handleApi } from './src/api.js';
import { parseCookies, sweepSessions, importLegacyStaff, listStaff } from './src/auth.js';

const PORT = Number(process.env.PORT ?? 3000);
/* How many consecutive ports to try before giving up. A demo handed to someone
   should not simply die because they already have a server on 3000. */
const PORT_ATTEMPTS = Number(process.env.PORT_ATTEMPTS ?? 20);

const FONTS_DIR = join(ROOT, 'fonts');

/*
 * The only font files this server will hand out. Everything else in fonts/ is
 * 404: the SIL OFL licence and the README live there but are not published, and
 * an unlisted binary should not be servable just by guessing its name.
 *
 * Latin subset, variable weights, normal and italic. Keep this list and
 * scripts/lint-data.js in step.
 */
const ALLOWED_FONT_FILES = new Set([
  'archivo-latin-variable.woff2',
  'karla-latin-variable.woff2',
  'karla-latin-variable-italic.woff2'
]);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

/* ------------------------------------------------------------- routing */

/**
 * The QR link. `/t/T7` is a table, `/room/201` is a room, and the id is the last
 * segment. That id is what the guest's phone reads to know where it is sitting,
 * which is why nobody is ever asked to type a table number.
 */
const QR_PATH = /^\/(t|room)\/([A-Za-z0-9_-]{1,12})\/?$/;

/*
 * A filename is versioned when a version token like "-v2" sits immediately
 * before the extension, e.g. "whole-chicken-roasted-v2.webp". Only versioned
 * files may be served immutable, because a guest's browser can then keep them
 * forever knowing the URL itself changes when the content changes. Everything
 * else - JS, CSS, unversioned fonts, HTML - is served with no-cache plus an
 * ETag so it is revalidated on every visit and never goes stale after an update.
 */
function isVersionedFile(name) {
  /*
   * A filename is versioned when a version token like "-v2" sits immediately
   * before the extension, e.g. "whole-chicken-roasted-v2.webp". Only versioned
   * files may be served immutable, because the URL itself changes when the
   * content changes, so a guest's browser can keep them forever.
   */
  return /v\d+\.\w+$/i.test(name);
}

function etagFor(info) {
  return `"${String(info.size)}-${Number(info.mtimeMs)}"`;
}

async function serveStatic(res, req, path, { immutable = false } = {}) {
  const full = join(PUBLIC_DIR, path);
  try {
    const info = await stat(full);
    if (!info.isFile()) throw new Error('not a file');
    const body = await readFile(full);
    const etag = etagFor(info);
    const headers = {
      'content-type': TYPES[extname(full).toLowerCase()] ?? 'application/octet-stream',
      'content-length': body.length,
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      etag
    };
    /*
     * no-cache means the browser must revalidate before using a stored copy. If
     * the client's ETag still matches, the file is unchanged and a 304 tells the
     * browser to keep its copy - no stale bytes are ever served.
     */
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    res.writeHead(200, headers);
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
  const cookies = parseCookies(req.headers.cookie);

  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'same-origin');

  if (url.pathname.startsWith('/api/') || url.pathname === '/qr.svg') {
    const handled = await handleApi(req, res, url, cookies);
    if (!handled && !res.headersSent) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'no such endpoint' }));
    }
    return;
  }

  // A scanned code points at /t/T7 or /room/201. Both are rewritten to the app
  // with the location as a query parameter, so there is one page to cache.
  const scanned = QR_PATH.exec(url.pathname);
  if (scanned) {
    const [, kind, id] = scanned;
    const params = new URLSearchParams(url.searchParams);
    params.set(kind === 'room' ? 'room' : 't', id);
    res.writeHead(302, { location: `/?${params}` });
    res.end();
    return;
  }

  if (url.pathname === '/staff' || url.pathname === '/staff/') {
    await serveStatic(res, req, 'staff.html');
    return;
  }
  /*
   * The staff history page. Served statically, exactly like /staff and /print, and
   * gated the same way they are: the page itself holds no data, it fetches
   * /api/history, and that route is staffOnly. So this line grants nothing - an
   * anonymous caller gets a shell with no orders in it, and the 401 arrives from
   * the API where it belongs.
   */
  if (url.pathname === '/staff/history' || url.pathname === '/staff/history/') {
    await serveStatic(res, req, 'history.html');
    return;
  }
  /*
   * The printable receipt. Same rule as /staff and /staff/history: this returns
   * a shell and nothing else. The order number in the query is not read here,
   * and the page itself holds no order data - receipt.js asks the API, which
   * checks the signed-in role and refuses a guest order or an unknown id.
   */
  if (url.pathname === '/staff/receipt' || url.pathname === '/staff/receipt/') {
    await serveStatic(res, req, 'receipt.html');
    return;
  }
  if (url.pathname === '/print' || url.pathname === '/print/') {
    await serveStatic(res, req, 'print.html');
    return;
  }
  if (url.pathname === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  /*
   * The two brand faces are self-hosted. fonts/ lives beside public/ rather than
   * inside it, so the licence and the README are never served - only the font
   * binaries, and only those named in ALLOWED_FONT_FILES. Anything else in
   * fonts/, including OFL.txt, returns 404: the licence has to travel with the
   * files, not be published at a guessable URL.
   */
  if (url.pathname.startsWith('/fonts/')) {
    const name = url.pathname.slice('/fonts/'.length);
    if (!/^[a-z0-9._-]+\.(woff2|woff)$/i.test(name) || !ALLOWED_FONT_FILES.has(name)) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found');
      return;
    }
    try {
      const info = await stat(join(FONTS_DIR, name));
      const etag = etagFor(info);
      /*
       * Fonts are not versioned filenames, so they are no-cache plus ETag rather
       * than immutable. Only versioned files (photos like ...-v2.webp) may be
       * immutable.
       *
       * The conditional request is checked before any response headers are
       * sent: a matching ETag becomes a 304, and only a non-match commits to a
       * 200. Writing the 200 headers first and then trying to overwrite them
       * with a 304 throws ERR_HTTP_HEADERS_SENT, and the catch block's second
       * writeHead would throw it again.
       */
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { etag });
        res.end();
        return;
      }
      const body = await readFile(join(FONTS_DIR, name));
      res.writeHead(200, {
        'content-type': TYPES[extname(name).toLowerCase()],
        'content-length': body.length,
        'cache-control': 'no-cache',
        etag
      });
      res.end(body);
    } catch {
      // The files are optional. A 404 here makes the @font-face fail and the
      // browser falls through to the next family in the stack, so the page
      // renders correctly in the device font rather than breaking.
      if (res.headersSent) return;
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Font not installed');
    }
    return;
  }

  // Static assets, behind a path-traversal guard.
  const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
  const segments = rel.split(/[/\\]/);
  if (segments.includes('..')) {
    res.writeHead(400, { 'content-type': 'text/plain' });
    res.end('Bad path');
    return;
  }
  /*
   * The immutable decision must not depend on the path separator: on Windows
   * normalize() turns '/' into '\', so 'assets/js/guest.js' becomes
   * 'assets\js\guest.js' and 'assets/' no longer matches. Check the first
   * segment separator-independently instead, and only versioned filenames may
   * be immutable.
   */
  const firstSegment = segments[0] ?? '';
  const immutable = firstSegment === 'assets' && isVersionedFile(rel);
  await serveStatic(res, req, rel === '' ? 'index.html' : rel, { immutable });
});

/* --------------------------------------------------------------- boot */

function localAddresses() {
  const out = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list ?? []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address);
    }
  }
  return out;
}

const c = config();
/* tagline is a plain string, not a language map, so it needs no .en */
const tagline = typeof c.brand?.tagline === 'string' ? c.brand.tagline : (c.brand?.tagline?.en ?? '');
console.log(`\n  ${c.brand?.name?.en ?? 'QR Ordering'} — ${c.brand?.descriptor?.en ?? ''}`);
console.log(`  ${tagline}\n`);
console.log('  Loading the menu…');
seed();

/*
 * One-time move of the old config.json account list into STAFF. Count only: the
 * import never prints a username, password or hash, and never writes the venue
 * file. Once STAFF has a row it does nothing, so a password changed later is
 * never overwritten by the old file on the next restart.
 */
const importedStaff = importLegacyStaff();
if (importedStaff > 0) {
  console.log(`  Imported ${importedStaff} staff account(s) from config.json into the database.`);
}

/*
 * Name the folder this process actually opened, and count the accounts in it.
 * A second data folder, or a trial folder with no accounts, is the commonest
 * reason a password that "should work" is refused. The count is a number only:
 * no username, hash or password is printed here or anywhere else at boot.
 */
console.log(`  Data folder ${DATA_DIR}`);
console.log(`  Staff accounts loaded: ${listStaff().length}`);

/*
 * Fold any write-ahead log left behind by the previous run into orders.db before
 * the server starts serving. WAL is why a crash cannot lose a committed order,
 * and also why a snapshot taken between runs would otherwise be missing whatever
 * that log still holds. Checkpointing at boot means the file on disk is settled
 * before the first request arrives, rather than after the first hundred.
 */
{
  const cp = checkpointWAL();
  if (cp.busy) {
    console.log(`  WAL not checkpointed at boot (${cp.mode} was busy) - another process holds a read lock`);
  }
}

sweepSessions();
setInterval(sweepSessions, 10 * 60 * 1000).unref();

let attempt = 0;
let announced = false;

function onListen() {
  if (announced) return;
  announced = true;
  const port = server.address().port;
  const bindHost = process.env.HOST || '127.0.0.1';
  const localOnly = ['127.0.0.1', '::1', 'localhost'].includes(bindHost);
  if (process.env.HOST) {
    console.log(`  Listening on ${bindHost}${localOnly ? ' (this computer only)' : ''}`);
  } else {
    console.log('  Listening on 127.0.0.1 only (set HOST=0.0.0.0 to allow phones)');
  }
  console.log(`  Guest    http://localhost:${port}/?t=T7`);
  if (!localOnly) {
    for (const ip of localAddresses()) {
      console.log(`           http://${ip}:${port}/?t=T7   <- open this on a phone`);
    }
  }
  console.log(`  Staff    http://localhost:${port}/staff`);
  console.log(`  QR sheet http://localhost:${port}/print   (staff sign-in)`);
  /*
   * The address that goes inside the printed codes, which is not this machine.
   * It is the one line that has to be right before anything is cut, so it is
   * printed even when it is the file's own value: a sheet generated on a laptop
   * and carrying the laptop's address is a stack of dead cards, and this is where
   * that is noticed rather than after 20 of them are cut.
   */
  const base = qrBaseUrl();
  const source = qrBaseUrlSource();
  console.log(
    `  QR base  ${base || '(none set - /print will not draw codes)'}` +
      `${source ? `   <- ${source}` : '   (data/config.json)'}\n`
  );
}

function fatal(err) {
  console.error(`\n  Could not start: ${err.message}\n`);
  process.exit(1);
}

function onPortBusy(port) {
  if (attempt >= PORT_ATTEMPTS) {
    fatal(
      Object.assign(new Error(`ports ${port} to ${port + PORT_ATTEMPTS} are all in use`), { code: 'EADDRINUSE' })
    );
  }
  attempt += 1;
  if (attempt === 1) console.log(`  Port ${port} is busy, trying ${port + attempt}…`);
  listen(PORT + attempt, 0);
}

/*
 * Fail closed on the network. With no HOST the server listens on the IPv4
 * loopback address only, so it is reachable from this computer and nowhere else.
 * The café PC's start script sets HOST=0.0.0.0 explicitly when staff phones on
 * the private network need to reach it. Never default to every interface.
 *
 * A busy port is a different problem: that moves to the next port, not the next
 * address, so the two cases are kept apart deliberately.
 */
function listen(port, hostIndex = 0) {
  const hosts = process.env.HOST ? [process.env.HOST] : ['127.0.0.1'];

  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE') return onPortBusy(port);
    if (hostIndex + 1 < hosts.length) return listen(port, hostIndex + 1);
    return fatal(err);
  });

  server.listen(port, hosts[hostIndex], () => onListen());
}

listen(PORT);

/*
 * Clean shutdown: stop accepting connections, then fold the log in before exiting.
 *
 * server.close() waits for in-flight requests, so the checkpoint runs after the
 * last write rather than alongside it - an order accepted in the final second is
 * in the log, and a checkpoint taken before it would leave the snapshot short by
 * exactly the order that arrived last. The -wal is then empty and orders.db
 * stands alone, which is what a file copy, a `VACUUM INTO` snapshot and a
 * git-tracked data/ directory each expect to find.
 *
 * The timeout is a guard, not a policy: a keep-alive socket that never closes
 * would otherwise hold the process open forever after Ctrl+C. Past it, the
 * checkpoint still runs and the exit still happens.
 */
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => {
      checkpointWAL();
      process.exit(0);
    });
    setTimeout(() => {
      checkpointWAL();
      process.exit(0);
    }, 5000).unref();
  });
}
