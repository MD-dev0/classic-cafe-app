/*
 * Hosting-readiness tests.
 *
 *   node scripts/test-hosting.js        (also `npm run test:hosting`)
 *
 * Everything runs against temporary directories. No test reads or writes the
 * repository's live data/config.json, orders.db or .session-secret. The fresh
 * clone case copies the source tree without those three files and starts it with
 * the same one command a person would use.
 *
 * This file is deliberately not the e2e suite: it does not need a browser and it
 * does not depend on the devDependencies.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync
} from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { runInNewContext } from 'node:vm';
import { OrderLimiter, ORDER_LIMIT, ORDER_WINDOW_MS } from '../src/limits.js';
import { syncGuestSite } from './sync-guest-site.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TEMP_ROOT = mkdtempSync(join(tmpdir(), 'qr-hosting-'));

after(() => {
  try {
    rmSync(TEMP_ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    /* A still-open temporary server on Windows can hold a file; the OS temp
       directory is the correct place for that to be cleaned up later. */
  }
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A clean environment: tests must not inherit a developer's live overrides. */
function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of [
    'DATA_DIR', 'DEMO_MODE', 'PUBLIC_BASE_URL', 'QR_BASE_URL',
    'BACKUP_ROOT', 'TRUST_PROXY', 'HOST',
    'PUBLIC_MENU_LIMIT_MAX', 'PUBLIC_MENU_LIMIT_WINDOW_MIN'
  ]) {
    delete env[key];
  }
  return { ...env, ...extra };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list ?? []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address);
    }
  }
  return out;
}

async function canReach(host, port) {
  const address = host.includes(':') ? `[${host}]` : host;
  try {
    const res = await fetch(`http://${address}:${port}/healthz`, {
      signal: AbortSignal.timeout(2000)
    });
    await res.arrayBuffer();
    return true;
  } catch {
    return false;
  }
}

function readExample() {
  return JSON.parse(readFileSync(join(ROOT, 'data', 'config.example.json'), 'utf8'));
}

/**
 * A temporary data folder that deliberately turns the legacy guest endpoint on.
 *
 * Slice 3A ships it off. Only the limiter tests use this, because they exist to
 * prove the old guest-path ceilings still work; every other server in this file
 * starts from the committed example and must refuse guests.
 */
function legacyGuestDataDir() {
  const dir = mkdtempSync(join(TEMP_ROOT, 'legacy-guest-'));
  const config = readExample();
  config.service = { ...(config.service ?? {}), customerOrdering: true };
  writeFileSync(join(dir, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
  return dir;
}

async function waitForServer(child, output, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`server exited with ${child.exitCode}\n${output()}`);
    }
    const match = /Guest\s+http:\/\/localhost:(\d+)\//.exec(output());
    if (match) {
      const port = Number(match[1]);
      try {
        const res = await fetch(`http://127.0.0.1:${port}/healthz`);
        if (res.ok) return port;
      } catch {
        /* still binding */
      }
    }
    await sleep(50);
  }
  throw new Error(`server did not answer within ${timeoutMs}ms\n${output()}`);
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await Promise.race([
    once(child, 'exit'),
    sleep(7000).then(() => {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    })
  ]);
}

/** Start the real server from `cwd`, with the same command a person uses.
 *  `host: null` deliberately leaves HOST unset to test the default bind. */
async function startServer({ cwd = ROOT, env = {}, dataDir, host = '127.0.0.1' } = {}) {
  const port = await freePort();
  /* Every test gets its own DATA_DIR. A test must never write to the live
     orders.db beside the repository. */
  const isolatedData = dataDir ?? mkdtempSync(join(TEMP_ROOT, 'server-data-'));
  let output = '';
  const childEnv = cleanEnv({ PORT: String(port), DATA_DIR: isolatedData, ...env });
  if (host === null) delete childEnv.HOST;
  else if (childEnv.HOST === undefined) childEnv.HOST = host;
  const child = spawn(process.execPath, ['server.js'], {
    cwd,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  try {
    const actualPort = await waitForServer(child, () => output);
    return {
      child,
      port: actualPort,
      requestedPort: port,
      dataDir: isolatedData,
      output: () => output
    };
  } catch (err) {
    await stopServer(child);
    throw err;
  }
}

async function getJson(port, path) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`);
  return { status: res.status, body: await res.json() };
}

async function placeOrder(port, itemId, ip) {
  const headers = { 'content-type': 'application/json' };
  if (ip) headers['x-forwarded-for'] = ip;
  const res = await fetch(`http://127.0.0.1:${port}/api/orders`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      location: 'T7',
      items: [{ menu_item_id: itemId, quantity: 1 }],
      note: 'hosting test',
      lang: 'en'
    })
  });
  return { status: res.status, body: await res.json() };
}

async function firstOrderableItem(port) {
  const menu = await getJson(port, '/api/menu');
  assert.equal(menu.status, 200);
  const item = menu.body.items.find((entry) => entry.available !== false);
  assert.ok(item, 'the seeded menu has at least one orderable dish');
  return item;
}

/** Copy the source tree the way a fresh clone would look. */
function copyFreshSource(destination) {
  cpSync(ROOT, destination, {
    recursive: true,
    filter(source) {
      const rel = relative(ROOT, source).split(sep).join('/');
      if (!rel) return true;
      const top = rel.split('/')[0];
      if (top === '.git' || top === 'node_modules') return false;
      if (/^data-(backup|baseline)/.test(top)) return false;
      if (rel === 'data/config.json' || rel === 'data/.session-secret') return false;
      if (/^data\/orders\.db($|-)/.test(rel)) return false;
      if (rel === 'e2e-output.txt' || rel === '.env' || rel.startsWith('.env.')) return false;
      return true;
    }
  });
}

/* ------------------------------------------------------------ the suite */

test('Node version is pinned in package.json and .node-version', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.engines?.node ?? '', /^>=?\d+\.\d+(\.\d+)?$/, 'engines.node is a version range');
  assert.equal(pkg.engines.node, '>=22.5.0');
  assert.match(pkg.scripts?.test ?? '', /scripts\/test-hosting\.js/, 'npm test runs this suite');
  assert.equal(pkg.scripts?.['reset-demo'], 'node scripts/reset-demo.js');

  const version = readFileSync(join(ROOT, '.node-version'), 'utf8').trim();
  assert.match(version, /^\d+\.\d+\.\d+$/, '.node-version carries an exact version');
});

test('first start creates a demo-safe config from the committed example', () => {
  const dataDir = mkdtempSync(join(TEMP_ROOT, 'bootstrap-'));
  const script = `
    import { existsSync } from 'node:fs';
    import { join } from 'node:path';
    import { DATA_DIR, config, dataFile, demoMode, qrBaseUrl, qrBaseUrlSource, customerOrdering } from './src/config.js';
    const c = config();
    console.log(JSON.stringify({
      dataDir: DATA_DIR,
      created: existsSync(join(DATA_DIR, 'config.json')),
      demoAllowed: c.demo?.allowUnscannedDemo,
      customerOrdering: customerOrdering(c),
      demoNoteEn: c.copy?.guest?.demoOrderNote?.en,
      demoNoteAm: c.copy?.guest?.demoOrderNote?.am,
      rateLimited: c.copy?.guest?.rateLimited?.en,
      tooManyOpen: c.copy?.guest?.tooManyOpen?.en,
      menuFallsBack: dataFile('menu.json') !== join(DATA_DIR, 'menu.json'),
      qr: qrBaseUrl(c),
      source: qrBaseUrlSource(),
      demoMode: demoMode()
    }));
  `;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT,
    env: cleanEnv({
      DATA_DIR: dataDir,
      DEMO_MODE: '1',
      PUBLIC_BASE_URL: 'https://menu.example.test'
    }),
    encoding: 'utf8'
  });
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(result.dataDir, dataDir);
  assert.equal(result.created, true, 'config.json is created on first import');
  assert.equal(result.demoAllowed, true, 'the example allows an unscanned demo');
  assert.equal(result.customerOrdering, false, 'the example turns customer ordering off');
  assert.equal(result.demoNoteEn, "Demo: orders aren't real");
  assert.ok(result.demoNoteAm && result.demoNoteAm.trim(), 'the demo note exists in Amharic');
  assert.ok(result.rateLimited && result.tooManyOpen, 'both limit messages are present');
  assert.equal(result.menuFallsBack, true, 'menu.json is served from the shipped copy');
  assert.equal(result.qr, 'https://menu.example.test');
  assert.equal(result.source, 'PUBLIC_BASE_URL');
  assert.equal(result.demoMode, true);

  const created = JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8'));
  const example = readExample();
  assert.deepEqual(created, example, 'first start copies the example byte-for-byte in meaning');
  assert.equal(example.demo.allowUnscannedDemo, true);
  assert.equal(example.service.customerOrdering, false, 'the example turns customer ordering off');
  assert.equal(example.qr.baseUrl, 'https://example.com');
  assert.ok(!JSON.stringify(example).includes('qr.garahouse.et'), 'the example carries no production host');
  assert.equal(example.staff, undefined, 'the example carries no accounts; they live in STAFF');
  assert.match(JSON.stringify(example._readme), /STAFF table/, 'the readme says where accounts live');
  for (const key of ['demoOrderNote', 'rateLimited', 'tooManyOpen']) {
    for (const lang of ['en', 'am', 'af', 'so']) {
      assert.ok(example.copy.guest[key]?.[lang], `${key}.${lang} is written`);
    }
  }
});

test('DATA_DIR, PUBLIC_BASE_URL and QR_BASE_URL override the file', () => {
  const dataDir = mkdtempSync(join(TEMP_ROOT, 'overrides-'));
  const example = readExample();
  writeFileSync(join(dataDir, 'config.json'), `${JSON.stringify(example, null, 2)}\n`);

  const script = `
    import { config, qrBaseUrl, qrBaseUrlSource } from './src/config.js';
    const c = config();
    console.log(JSON.stringify({
      qr: qrBaseUrl(c),
      source: qrBaseUrlSource(),
      hasStaff: Object.prototype.hasOwnProperty.call(c, 'staff')
    }));
  `;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT,
    env: cleanEnv({
      DATA_DIR: dataDir,
      PUBLIC_BASE_URL: 'https://public.example.test',
      QR_BASE_URL: 'https://legacy.example.test',
      /* The variable is gone from src/config.js. Setting it here proves a
         leftover from an old deployment cannot add a shared account. */
      STAFF_PASSWORD_HASH: 'scrypt$hostingtest$notarealhash'
    }),
    encoding: 'utf8'
  });
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(result.qr, 'https://public.example.test', 'PUBLIC_BASE_URL wins over QR_BASE_URL');
  assert.equal(result.source, 'PUBLIC_BASE_URL');
  assert.equal(result.hasStaff, false, 'a shared env hash adds no account');

  const legacy = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR: dataDir, QR_BASE_URL: 'https://legacy.example.test' }),
    encoding: 'utf8'
  });
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.equal(JSON.parse(legacy.stdout).qr, 'https://legacy.example.test');

  const onDisk = JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8'));
  assert.equal(onDisk.staff, undefined, 'no account is written to the file');
});

test('a fresh clone starts with one command and opens the menu', async () => {
  const clone = join(TEMP_ROOT, 'fresh-clone');
  copyFreshSource(clone);
  assert.equal(existsSync(join(clone, 'data', 'config.json')), false);
  assert.equal(existsSync(join(clone, 'data', 'orders.db')), false);

  const server = await startServer({
    cwd: clone,
    dataDir: join(clone, 'data'),
    env: {
      DEMO_MODE: '1',
      PUBLIC_BASE_URL: 'https://fresh.example.test'
    }
  });
  try {
    assert.equal(server.port, server.requestedPort, 'PORT was honoured');

    const home = await fetch(`http://127.0.0.1:${server.port}/?t=T7`);
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type') ?? '', /text\/html/);
    const html = await home.text();
    assert.match(html, /<meta name="menu-source" content="api">/);
    assert.match(html, /<div class="menu-grid" id="menuGrid"><\/div>/);

    const oldGuest = await fetch(`http://127.0.0.1:${server.port}/classic-guest`);
    assert.equal(oldGuest.status, 200, 'the old guest page is still served for rollback');
    const oldHtml = await oldGuest.text();
    assert.match(oldHtml, /id="app"/);
    assert.match(oldHtml, /id="menu"/);
    assert.match(oldHtml, /id="demoNote"/);
    assert.match(oldHtml, /id="doneDemo"/);

    const menu = await getJson(server.port, '/api/menu');
    assert.equal(menu.status, 200);
    assert.ok(menu.body.items.length > 0, 'the shipped menu is served without a DATA_DIR copy');

    const config = await getJson(server.port, '/api/config');
    assert.equal(config.status, 200);
    assert.equal(config.body.demoMode, true);
    assert.equal(config.body.copy.guest.demoOrderNote.en, "Demo: orders aren't real");
    assert.equal(config.body.qr.baseUrl, 'https://fresh.example.test');

    const health = await getJson(server.port, '/healthz');
    assert.equal(health.status, 200);
    assert.deepEqual(health.body, { ok: true });

    const print = await fetch(`http://127.0.0.1:${server.port}/print`);
    assert.equal(print.status, 200, 'the print sheet is served');

    assert.equal(existsSync(join(clone, 'data', 'config.json')), true, 'first start created the config');
    assert.equal(existsSync(join(clone, 'data', 'orders.db')), true, 'the database lives in data/');

    const freshDb = new DatabaseSync(join(clone, 'data', 'orders.db'), { readOnly: true });
    try {
      assert.equal(
        freshDb.prepare('SELECT COUNT(*) AS n FROM STAFF').get().n,
        0,
        'a fresh clone has no accounts until scripts/add-staff.js runs'
      );
    } finally {
      freshDb.close();
    }
  } finally {
    await stopServer(server.child);
  }
});

test('without HOST the server listens on 127.0.0.1 only', async () => {
  const server = await startServer({ host: null, env: { DEMO_MODE: '1' } });
  try {
    assert.equal(await canReach('127.0.0.1', server.port), true, 'the loopback address answers');
    assert.equal(await canReach('::1', server.port), false, 'the IPv6 loopback does not answer');
    for (const address of lanAddresses()) {
      assert.equal(
        await canReach(address, server.port),
        false,
        `the default bind does not answer on LAN address ${address}`
      );
    }
    assert.match(server.output(), /Listening on 127\.0\.0\.1 only/);
  } finally {
    await stopServer(server.child);
  }
});

test('the boot output names the data folder and counts the staff accounts', async () => {
  const dir = mkdtempSync(join(TEMP_ROOT, 'boot-data-'));
  const created = spawnSync(
    process.execPath,
    ['scripts/add-staff.js', 'bootmanager', 'Boot Manager', 'manager'],
    { cwd: ROOT, env: cleanEnv({ DATA_DIR: dir }), encoding: 'utf8' }
  );
  assert.equal(created.status, 0, created.stderr);

  const server = await startServer({ dataDir: dir });
  try {
    const output = server.output();
    assert.ok(output.includes(`Data folder ${dir}`), 'the boot output names the folder the server opened');
    assert.match(output, /Staff accounts loaded: 1\b/, 'the boot output counts the accounts');
    assert.ok(!output.includes('Boot Manager'), 'the boot output names no staff member');
    assert.ok(!output.includes('scrypt$'), 'the boot output holds no password hash');
  } finally {
    await stopServer(server.child);
  }
});

test('the demo warning is wired into the header and confirmation in every language', () => {
  const html = readFileSync(join(ROOT, 'public', 'index.html'), 'utf8');
  const guest = readFileSync(join(ROOT, 'public', 'assets', 'js', 'guest.js'), 'utf8');
  const css = readFileSync(join(ROOT, 'public', 'assets', 'css', 'guest.css'), 'utf8');

  assert.match(html, /id="demoNote"/);
  assert.match(html, /id="doneDemo"/);
  assert.match(guest, /demoMode/);
  assert.match(guest, /guest\.demoOrderNote/);
  assert.match(guest, /\$\('demoNote'\)/);
  assert.match(guest, /\$\('doneDemo'\)/);
  assert.match(guest, /code === 'RATE_LIMITED'/);
  assert.match(guest, /guest\.rateLimited/);
  assert.match(guest, /code === 'TOO_MANY_OPEN'/);
  assert.match(guest, /guest\.tooManyOpen/);
  assert.match(css, /\.welcome__demo/);
  assert.match(css, /\.done__demo/);

  const printJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'print.js'), 'utf8');
  assert.match(printJs, /config\.qr\.baseUrl/);
  assert.doesNotMatch(printJs, /qr\.garahouse\.et/);
});

test('the rate limiter allows five orders in ten minutes per address', () => {
  let now = 1_000_000;
  const limiter = new OrderLimiter({ now: () => now });

  for (let i = 0; i < ORDER_LIMIT; i++) {
    assert.equal(limiter.isLimited('one'), false);
    limiter.record('one');
  }
  assert.equal(limiter.isLimited('one'), true);
  assert.equal(limiter.isLimited('two'), false, 'another address has its own window');

  now += ORDER_WINDOW_MS;
  assert.equal(limiter.isLimited('one'), false, 'the window slides open again');
});

test('customer ordering is off by default and fails closed on a missing or non-boolean flag', async () => {
  const cases = [
    ['the committed example', undefined, 403],
    ['a missing flag', null, 403],
    ['the string "true"', 'true', 403],
    ['the literal true', true, 201]
  ];
  for (const [label, value, expected] of cases) {
    let dataDir;
    if (value !== undefined) {
      dataDir = mkdtempSync(join(TEMP_ROOT, 'ordering-flag-'));
      const config = readExample();
      if (value === null) delete config.service.customerOrdering;
      else config.service.customerOrdering = value;
      writeFileSync(join(dataDir, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
    }
    const server = await startServer({ dataDir });
    try {
      const cfg = await getJson(server.port, '/api/config');
      assert.equal(
        cfg.body.service.customerOrdering,
        expected === 201,
        `${label}: /api/config reports customer ordering ${expected === 201 ? 'on' : 'off'}`
      );
      const item = await firstOrderableItem(server.port);
      const result = await placeOrder(server.port, item.id);
      assert.equal(result.status, expected, `${label}: guest order status`);
      if (expected === 403) {
        assert.equal(result.body.code, 'CUSTOMER_ORDERING_OFF', `${label}: refusal code`);
      }
    } finally {
      await stopServer(server.child);
    }
  }
});

test('the API returns 429 RATE_LIMITED after five accepted orders', async () => {
  const server = await startServer({ env: { DEMO_MODE: '1' }, dataDir: legacyGuestDataDir() });
  try {
    const item = await firstOrderableItem(server.port);
    for (let i = 1; i <= 5; i++) {
      const result = await placeOrder(server.port, item.id);
      assert.equal(result.status, 201, `order ${i} was accepted`);
    }
    const refused = await placeOrder(server.port, item.id);
    assert.equal(refused.status, 429);
    assert.equal(refused.body.code, 'RATE_LIMITED');
  } finally {
    await stopServer(server.child);
  }
});

test('the API returns 503 TOO_MANY_OPEN after forty open orders', async () => {
  const server = await startServer({
    env: { DEMO_MODE: '1', TRUST_PROXY: '1' },
    dataDir: legacyGuestDataDir()
  });
  try {
    const item = await firstOrderableItem(server.port);
    for (let i = 1; i <= 40; i++) {
      const result = await placeOrder(server.port, item.id, `203.0.113.${i}`);
      assert.equal(result.status, 201, `open order ${i} was accepted`);
    }
    const refused = await placeOrder(server.port, item.id, '203.0.113.41');
    assert.equal(refused.status, 503);
    assert.equal(refused.body.code, 'TOO_MANY_OPEN');
  } finally {
    await stopServer(server.child);
  }
});

test('voided open orders do not count toward the guest ceiling or wait estimate', async () => {
  const dataDir = legacyGuestDataDir();
  const server = await startServer({
    env: { DEMO_MODE: '1', TRUST_PROXY: '1' },
    dataDir
  });
  let db = null;
  try {
    const item = await firstOrderableItem(server.port);
    db = new DatabaseSync(join(dataDir, 'orders.db'));
    db.exec('PRAGMA busy_timeout = 10000');
    const stamp = new Date().toISOString();
    const insert = db.prepare(`
      INSERT INTO ORDERS (
        id, table_or_room, order_type, status, created_at, updated_at, note,
        guest_language, wait_minutes, voided_at, voided_by, voided_by_name, void_reason
      ) VALUES (?, 'T7', 'table', ?, ?, ?, '', 'en', 0, ?, 'makeda', 'Makeda Manager', 'fixture void')
    `);
    const statuses = ['new', 'preparing', 'ready'];
    for (let i = 1; i <= 40; i += 1) {
      insert.run(`VOID-GUEST-${i}`, statuses[(i - 1) % statuses.length], stamp, stamp, stamp);
    }
    const active = db.prepare(`
      INSERT INTO ORDERS (
        id, table_or_room, order_type, status, created_at, updated_at, note,
        guest_language, wait_minutes
      ) VALUES ('ACTIVE-GUEST-1', 'T7', 'table', 'new', ?, ?, '', 'en', 0)
    `);
    active.run(stamp, stamp);

    const accepted = await placeOrder(server.port, item.id, '203.0.113.200');
    assert.equal(
      accepted.status,
      201,
      '40 voided open orders do not trigger the 40-open-order ceiling'
    );
    const config = readExample();
    const w = config.service?.waitMinutes ?? { default: 18, busyFactor: 1.6 };
    const base = w.default ?? 18;
    const factor = w.busyFactor ?? 1.6;
    const load = Math.min(factor, 1 + (1 / 8) * factor);
    const expectedWait = Math.max(5, Math.min(60, Math.round(base * load)));
    assert.equal(
      accepted.body.wait_minutes,
      expectedWait,
      'the estimated wait counts the one active order, not the 40 voided ones'
    );
  } finally {
    if (db) db.close();
    await stopServer(server.child);
  }
});

test('reset-demo refuses to run without DEMO_MODE=1 and --yes', () => {
  const dataDir = mkdtempSync(join(TEMP_ROOT, 'reset-guards-'));
  writeFileSync(join(dataDir, 'config.json'), `${JSON.stringify(readExample(), null, 2)}\n`);

  const seed = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { seed, db } from './src/db.js';
    seed({ quiet: true });
    const item = db.prepare('SELECT id FROM MENU_ITEMS ORDER BY id LIMIT 1').get();
    const stamp = new Date().toISOString();
    const order = db.prepare('INSERT INTO ORDERS (id, table_or_room, status, created_at, updated_at, note, guest_language, wait_minutes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const line = db.prepare('INSERT INTO ORDER_ITEMS (order_id, menu_item_id, quantity, unit_price) VALUES (?, ?, ?, ?)');
    order.run('GUARD-1', 'T7', 'new', stamp, stamp, '', 'en', 10);
    line.run('GUARD-1', item.id, 1, 1);
    db.prepare("INSERT INTO VENUE_SETTINGS (key, value) VALUES ('orderingPaused', 'false') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    db.close();
  `], { cwd: ROOT, env: cleanEnv({ DATA_DIR: dataDir }), encoding: 'utf8' });
  assert.equal(seed.status, 0, seed.stderr);

  const count = () => {
    const probe = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { db } from './src/db.js';
      const out = {
        orders: db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n,
        lines: db.prepare('SELECT COUNT(*) AS n FROM ORDER_ITEMS').get().n
      };
      db.close();
      console.log(JSON.stringify(out));
    `], { cwd: ROOT, env: cleanEnv({ DATA_DIR: dataDir }), encoding: 'utf8' });
    assert.equal(probe.status, 0, probe.stderr);
    return JSON.parse(probe.stdout);
  };

  const noMode = spawnSync(process.execPath, ['scripts/reset-demo.js', '--yes'], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR: dataDir }),
    encoding: 'utf8'
  });
  assert.notEqual(noMode.status, 0);
  assert.match(`${noMode.stdout}${noMode.stderr}`, /DEMO_MODE=1/);
  assert.deepEqual(count(), { orders: 1, lines: 1 }, 'nothing was deleted without demo mode');

  const noYes = spawnSync(process.execPath, ['scripts/reset-demo.js'], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR: dataDir, DEMO_MODE: '1' }),
    encoding: 'utf8'
  });
  assert.notEqual(noYes.status, 0);
  assert.match(`${noYes.stdout}${noYes.stderr}`, /--yes/);
  assert.deepEqual(count(), { orders: 1, lines: 1 }, 'nothing was deleted without --yes');
});

test('reset-demo backs up first, then clears only orders and order lines', async () => {
  const dataDir = mkdtempSync(join(TEMP_ROOT, 'reset-run-'));
  const backupRoot = mkdtempSync(join(TEMP_ROOT, 'reset-backups-'));
  const configPath = join(dataDir, 'config.json');
  writeFileSync(configPath, `${JSON.stringify(readExample(), null, 2)}\n`);
  const configBefore = readFileSync(configPath, 'utf8');

  const seed = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { seed, db } from './src/db.js';
    seed({ quiet: true });
    const item = db.prepare('SELECT id FROM MENU_ITEMS ORDER BY id LIMIT 1').get();
    const stamp = new Date().toISOString();
    const order = db.prepare('INSERT INTO ORDERS (id, table_or_room, status, created_at, updated_at, note, guest_language, wait_minutes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const line = db.prepare('INSERT INTO ORDER_ITEMS (order_id, menu_item_id, quantity, unit_price) VALUES (?, ?, ?, ?)');
    order.run('RESET-1', 'T7', 'new', stamp, stamp, '', 'en', 10);
    line.run('RESET-1', item.id, 1, 1);
    order.run('RESET-2', 'T8', 'delivered', stamp, stamp, '', 'en', 10);
    line.run('RESET-2', item.id, 2, 1);
    db.prepare("INSERT INTO VENUE_SETTINGS (key, value) VALUES ('orderingPaused', 'false') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    db.close();
  `], { cwd: ROOT, env: cleanEnv({ DATA_DIR: dataDir }), encoding: 'utf8' });
  assert.equal(seed.status, 0, seed.stderr);

  const reset = spawnSync(process.execPath, ['scripts/reset-demo.js', '--yes'], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR: dataDir, DEMO_MODE: '1', BACKUP_ROOT: backupRoot }),
    encoding: 'utf8'
  });
  assert.equal(reset.status, 0, `${reset.stdout}\n${reset.stderr}`);
  assert.match(reset.stdout, /Cleared 2 order\(s\) and 2 line\(s\)/);

  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(dataDir, 'orders.db'), { readOnly: true });
  const afterCounts = {
    orders: db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n,
    lines: db.prepare('SELECT COUNT(*) AS n FROM ORDER_ITEMS').get().n,
    menu: db.prepare('SELECT COUNT(*) AS n FROM MENU_ITEMS').get().n,
    settings: db.prepare('SELECT COUNT(*) AS n FROM VENUE_SETTINGS').get().n
  };
  db.close();
  assert.equal(afterCounts.orders, 0);
  assert.equal(afterCounts.lines, 0);
  assert.ok(afterCounts.menu > 0, 'the menu was not touched');
  assert.equal(afterCounts.settings, 1, 'venue settings were not touched');
  assert.equal(readFileSync(configPath, 'utf8'), configBefore, 'config and password hashes were not touched');

  const backups = readdirSync(backupRoot).filter((name) => name.startsWith('data-backup-'));
  assert.equal(backups.length, 1, 'exactly one backup was taken');
  const backupDir = join(backupRoot, backups[0]);
  assert.match(backups[0], /-before-demo-reset$/);
  assert.equal(existsSync(join(backupDir, 'orders.db')), true);
  assert.equal(existsSync(join(backupDir, 'config.json')), true);
  assert.equal(readFileSync(join(backupDir, 'config.json'), 'utf8'), configBefore);

  const backupDb = new DatabaseSync(join(backupDir, 'orders.db'), { readOnly: true });
  const backupOrders = backupDb.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n;
  const backupLines = backupDb.prepare('SELECT COUNT(*) AS n FROM ORDER_ITEMS').get().n;
  backupDb.close();
  assert.equal(backupOrders, 2, 'the backup was taken before deletion');
  assert.equal(backupLines, 2);
});

test('assets are served with no-cache plus ETag, never immutable', async () => {
  const server = await startServer({ env: { DEMO_MODE: '1' } });
  try {
    for (const path of ['/assets/js/guest.js', '/assets/css/guest.css']) {
      const res = await fetch(`http://127.0.0.1:${server.port}${path}`);
      assert.equal(res.status, 200, `${path} is served`);
      assert.equal(res.headers.get('cache-control'), 'no-cache', `${path} is no-cache`);
      assert.ok(res.headers.get('etag'), `${path} sends an ETag`);
      assert.ok(!/immutable/.test(res.headers.get('cache-control') ?? ''),
        `${path} is not served immutable`);
      const etag = res.headers.get('etag');
      const again = await fetch(`http://127.0.0.1:${server.port}${path}`, {
        headers: { 'if-none-match': etag }
      });
      assert.equal(again.status, 304, `${path} revalidates with 304`);
    }
  } finally {
    await stopServer(server.child);
  }
});

test('unversioned fonts are no-cache too; only versioned photos may be immutable', async () => {
  const server = await startServer({ env: { DEMO_MODE: '1' } });
  try {
    const font = await fetch(`http://127.0.0.1:${server.port}/fonts/karla-latin-variable.woff2`);
    assert.equal(font.status, 200, 'a font is served');
    assert.equal(font.headers.get('cache-control'), 'no-cache', 'an unversioned font is not immutable');

    const photo = await fetch(`http://127.0.0.1:${server.port}/assets/photos/beef-burger-v2.webp`);
    assert.equal(photo.status, 200, 'a versioned photo is served');
    assert.equal(photo.headers.get('cache-control'), 'public, max-age=31536000, immutable',
      'a versioned photo may be immutable');
  } finally {
    await stopServer(server.child);
  }
});

test('fonts answer conditional requests with 304 and never double-respond', async () => {
  const server = await startServer({ env: { DEMO_MODE: '1' } });
  try {
    const first = await fetch(`http://127.0.0.1:${server.port}/fonts/karla-latin-variable.woff2`);
    assert.equal(first.status, 200, 'a font is served with 200');
    assert.equal(first.headers.get('cache-control'), 'no-cache', 'an unversioned font is no-cache');
    const etag = first.headers.get('etag');
    assert.ok(etag, 'a font sends an ETag');
    assert.ok((await first.arrayBuffer()).byteLength > 0, 'a font returns a body');

    const again = await fetch(`http://127.0.0.1:${server.port}/fonts/karla-latin-variable.woff2`, {
      headers: { 'if-none-match': etag }
    });
    assert.equal(again.status, 304, 'a matching If-None-Match returns 304');
    assert.equal(again.headers.get('etag'), etag, 'the 304 carries the ETag');
    assert.equal((await again.arrayBuffer()).byteLength, 0, 'a 304 has no response body');

    const healthy = await fetch(`http://127.0.0.1:${server.port}/healthz`);
    assert.equal(healthy.status, 200, 'the server stays healthy after a conditional font request');

    const notAllowed = await fetch(`http://127.0.0.1:${server.port}/fonts/OFL.txt`);
    assert.equal(notAllowed.status, 404, 'a font not on the allow-list returns 404');
  } finally {
    await stopServer(server.child);
  }
});

test('the order limiter only runs when DEMO_MODE=1', async () => {
  const live = await startServer({ dataDir: legacyGuestDataDir() });
  try {
    const item = await firstOrderableItem(live.port);
    for (let i = 1; i <= 6; i++) {
      const result = await placeOrder(live.port, item.id);
      assert.equal(result.status, 201, `order ${i} is accepted when not a demo`);
    }
  } finally {
    await stopServer(live.child);
  }

  const demo = await startServer({ env: { DEMO_MODE: '1' }, dataDir: legacyGuestDataDir() });
  try {
    const item = await firstOrderableItem(demo.port);
    for (let i = 1; i <= ORDER_LIMIT; i++) {
      const result = await placeOrder(demo.port, item.id);
      assert.equal(result.status, 201, `demo order ${i} is accepted`);
    }
    const refused = await placeOrder(demo.port, item.id);
    assert.equal(refused.status, 429, 'the demo limiter refuses after the cap');
    assert.equal(refused.body.code, 'RATE_LIMITED');
  } finally {
    await stopServer(demo.child);
  }
});

test('ORDER_LIMIT_MAX and ORDER_LIMIT_WINDOW_MIN set the demo limits', async () => {
  const server = await startServer({
    env: { DEMO_MODE: '1', ORDER_LIMIT_MAX: '2' },
    dataDir: legacyGuestDataDir()
  });
  try {
    const item = await firstOrderableItem(server.port);
    await placeOrder(server.port, item.id);
    await placeOrder(server.port, item.id);
    const refused = await placeOrder(server.port, item.id);
    assert.equal(refused.status, 429, 'ORDER_LIMIT_MAX overrides the cap');
    assert.equal(refused.body.code, 'RATE_LIMITED');
  } finally {
    await stopServer(server.child);
  }
});

test('the open-order ceiling only runs when DEMO_MODE=1', async () => {
  const live = await startServer({ dataDir: legacyGuestDataDir() });
  try {
    const item = await firstOrderableItem(live.port);
    for (let i = 1; i <= 41; i++) {
      const result = await placeOrder(live.port, item.id, `203.0.113.${i}`);
      assert.equal(result.status, 201, `open order ${i} is accepted when not a demo`);
    }
  } finally {
    await stopServer(live.child);
  }
});

test('REVIEW-am.txt logs the new boot-retry strings with English fallback', () => {
  const review = readFileSync(join(ROOT, 'data', 'REVIEW-am.txt'), 'utf8');
  assert.match(review, /retryWaking/);
  assert.match(review, /retryButton/);
  assert.match(review, /Waking up, one moment…/);
  assert.match(review, /Retry/);
  assert.match(review, /Amharic/);
});

test('guest.js retries config and menu on failure with a timeout and backoff', () => {
  const guest = readFileSync(join(ROOT, 'public', 'assets', 'js', 'guest.js'), 'utf8');
  assert.match(guest, /FETCH_TIMEOUT_MS/, 'a 10 second timeout is configured');
  assert.match(guest, /fetchWithTimeout/, 'boot fetches with a timeout');
  assert.match(guest, /RETRY_BACKOFF_S/, 'a backoff schedule is defined');
  assert.match(guest, /\[2, 4, 8, 16, 30\]/, 'the backoff is 2, 4, 8, 16, 30 seconds');
  assert.match(guest, /RETRY_STEADY_S/, 'the backoff settles at every 30 seconds');
  assert.match(guest, /fetchWithRetry\('\/api\/config'\)/, 'config is fetched with retry');
  assert.match(guest, /fetchWithRetry\('\/api\/menu'\)/, 'menu is fetched with retry');
  assert.match(guest, /Waking up, one moment…/, 'the waking message is shown');
  assert.match(guest, /id="retryBtn"/, 'a Retry button is shown');
});

test('staff.js parses /api/config into an object instead of storing the raw Response', () => {
  const staff = readFileSync(join(ROOT, 'public', 'assets', 'js', 'staff.js'), 'utf8');
  assert.match(staff, /function fetchConfig\(\)/, 'fetchConfig is defined');
  assert.match(staff, /\.then\s*\(\s*\(res\)\s*=>\s*res\.json\(\)\s*\)/, 'fetchConfig parses the JSON body');
  assert.doesNotMatch(staff, /return fetchWithRetry\('\.\/api\/config'\);/, 'fetchConfig does not return the raw Response');
});

test('the config endpoint returns the brand the staff login paints', async () => {
  const server = await startServer({ env: { DEMO_MODE: '1' } });
  try {
    const config = await getJson(server.port, '/api/config');
    assert.equal(config.status, 200, '/api/config is reachable');
    assert.equal(typeof config.body.brand?.name?.en, 'string', 'brand.name.en is a string');
    assert.ok(config.body.brand.name.en.trim(), 'brand.name.en is non-empty');
  } finally {
    await stopServer(server.child);
  }
});

/* -------------------------------------------- public menu and guest site */

test('the public menu matches all 116 built guest site items by slug', async () => {
  const dataDir = mkdtempSync(join(TEMP_ROOT, 'public-menu-pack-'));
  copyFileSync(join(ROOT, 'demo', 'classic-cafe', 'config.json'), join(dataDir, 'config.json'));
  copyFileSync(join(ROOT, 'demo', 'classic-cafe', 'menu.json'), join(dataDir, 'menu.json'));
  const server = await startServer({ dataDir });
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/public/menu`, {
      headers: { connection: 'close' }
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.items.length, 116, 'the Classic Cafe menu returns 116 dishes');
    assert.deepEqual(body.brand.hours, { open: '07:00', close: '22:00' });
    assert.equal(body.brand.timezone, 'Africa/Addis_Ababa');

    const builtSource = readFileSync(join(ROOT, 'public', 'guest-site', 'menu-data.js'), 'utf8');
    const built = new Function(`${builtSource}\nreturn menuData;`)();
    assert.equal(built.items.length, 116, 'the built guest site has 116 items');
    const builtBySlug = new Map(built.items.map((item) => [item.slug, item]));
    assert.equal(new Set(body.items.map((item) => item.slug)).size, 116, 'API slugs are unique');
    for (const item of body.items) {
      const hit = builtBySlug.get(item.slug);
      assert.ok(hit, `API slug ${item.slug} (${item.name}) matches the built guest menu`);
      assert.equal(hit.name, item.name, `${item.slug} has the same name`);
      assert.equal(hit.price, item.price, `${item.slug} has the same price`);
    }
    for (const slug of builtBySlug.keys()) {
      assert.ok(body.items.some((item) => item.slug === slug), `built slug ${slug} is in the API menu`);
    }
  } finally {
    await stopServer(server.child);
  }
});

test('the public menu rate limit is per address', async () => {
  const server = await startServer({
    env: { TRUST_PROXY: '1', PUBLIC_MENU_LIMIT_MAX: '2' }
  });
  try {
    const origin = `http://127.0.0.1:${server.port}`;
    const call = (ip) => fetch(`${origin}/api/public/menu`, {
      headers: { 'x-forwarded-for': ip, connection: 'close' }
    });
    assert.equal((await call('203.0.113.10')).status, 200);
    assert.equal((await call('203.0.113.10')).status, 200);
    const refused = await call('203.0.113.10');
    assert.equal(refused.status, 429, 'the third request from one address is refused');
    assert.equal((await refused.json()).code, 'RATE_LIMITED');
    assert.equal((await call('203.0.113.11')).status, 200, 'another address has its own window');
  } finally {
    await stopServer(server.child);
  }
});

test('sync-guest-site refuses a missing source without touching the target', () => {
  const target = mkdtempSync(join(TEMP_ROOT, 'sync-missing-target-'));
  const keep = join(target, 'keep.txt');
  writeFileSync(keep, 'keep me');
  assert.throws(
    () => syncGuestSite({
      sourceDir: join(TEMP_ROOT, 'no-such-guest-site-source'),
      targetDir: target
    }),
    /source folder is missing/
  );
  assert.equal(readFileSync(keep, 'utf8'), 'keep me', 'the target is untouched');
  assert.deepEqual(readdirSync(target), ['keep.txt']);
});

test('sync-guest-site copies the built site, adds menu-source=api and leaves the source alone', () => {
  const source = join(ROOT, '..', 'classic-cafe', 'site', 'dist', 'classic-cafe');
  const sourceIndex = readFileSync(join(source, 'index.html'), 'utf8');
  const sourceSw = readFileSync(join(source, 'sw.js'), 'utf8');
  const target = mkdtempSync(join(TEMP_ROOT, 'sync-copy-target-'));
  syncGuestSite({ sourceDir: source, targetDir: target });
  assert.equal(readFileSync(join(source, 'index.html'), 'utf8'), sourceIndex, 'source index is unchanged');
  assert.equal(readFileSync(join(source, 'sw.js'), 'utf8'), sourceSw, 'source service worker is unchanged');
  const html = readFileSync(join(target, 'index.html'), 'utf8');
  assert.match(html, /<meta name="menu-source" content="api">/);
  const sw = readFileSync(join(target, 'sw.js'), 'utf8');
  assert.match(sw, /path === '\/index\.html'/, 'the copied worker restricts itself to the menu files');
  assert.ok(existsSync(join(target, 'app.js')));
  assert.ok(existsSync(join(target, 'images', 'photos', 'combo.jpg')));
});

test('the guest service worker never intercepts or caches staff pages, API, health or photos', async () => {
  const server = await startServer({ env: { DEMO_MODE: '1' } });
  try {
    const origin = `http://127.0.0.1:${server.port}`;
    const swRes = await fetch(`${origin}/sw.js`, { headers: { connection: 'close' } });
    assert.equal(swRes.status, 200);
    const swSource = await swRes.text();

    const listeners = {};
    const stores = new Map();
    const storeFor = (name) => {
      if (!stores.has(name)) stores.set(name, new Map());
      return stores.get(name);
    };
    const keyOf = (request) => (typeof request === 'string' ? request : request.url);
    const makeCache = (name) => ({
      add(url) {
        storeFor(name).set(new URL(url, `${origin}/`).href, { ok: true });
        return Promise.resolve();
      },
      put(request, response) {
        storeFor(name).set(keyOf(request), response);
        return Promise.resolve();
      }
    });
    const caches = {
      open(name) { return Promise.resolve(makeCache(name)); },
      keys() { return Promise.resolve([...stores.keys()]); },
      delete(name) { stores.delete(name); return Promise.resolve(true); },
      match(request) {
        const key = keyOf(request);
        for (const store of stores.values()) {
          if (store.has(key)) return Promise.resolve(store.get(key));
        }
        return Promise.resolve(undefined);
      }
    };
    const fetchMock = () => Promise.resolve({ ok: true, status: 200, clone() { return { ok: true, status: 200 }; } });
    const self = {
      location: new URL(`${origin}/sw.js`),
      addEventListener(type, fn) { listeners[type] = fn; },
      skipWaiting() {},
      clients: { claim() {}, matchAll() { return Promise.resolve([]); } },
      registration: {}
    };
    runInNewContext(swSource, {
      self,
      caches,
      fetch: fetchMock,
      URL,
      setTimeout,
      clearTimeout,
      sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
      console
    });
    assert.equal(typeof listeners.fetch, 'function', 'the served service worker registers a fetch handler');

    const excluded = [
      '/staff', '/staff/', '/staff/history', '/staff/receipt?id=CC-1', '/print', '/print/',
      '/api', '/api/', '/api/public/menu', '/api/menu', '/api/orders', '/api/config', '/api/session',
      '/healthz', '/menu-photo/menu-1-v1-abcdef12.webp',
      '/assets/js/staff.js', '/assets/css/staff.css', '/assets/js/guest.js',
      '/classic-guest', '/staff.html', '/history.html', '/receipt.html'
    ];
    for (const path of excluded) {
      let responded = null;
      listeners.fetch({
        request: { method: 'GET', url: `${origin}${path}`, mode: 'navigate', destination: 'document' },
        respondWith(promise) { responded = promise; }
      });
      assert.equal(responded, null, `${path} bypasses the guest service worker`);
    }
    assert.equal(stores.size, 0, 'no excluded request was cached');

    // The menu itself is still handled and cached under its path only.
    let docResponded = null;
    listeners.fetch({
      request: { method: 'GET', url: `${origin}/?t=T7`, mode: 'navigate', destination: 'document' },
      respondWith(promise) { docResponded = promise; }
    });
    assert.ok(docResponded, 'the guest menu document is handled');
    await docResponded;
    await new Promise((resolve) => setTimeout(resolve, 0));
    const cachedKeys = [...stores.values()].flatMap((store) => [...store.keys()]);
    assert.ok(cachedKeys.includes(`${origin}/`), 'the guest document is cached at its path');
    assert.ok(!cachedKeys.some((key) => excluded.some((path) => key.endsWith(path))),
      'no excluded request is in the cache');

    // Even with a populated cache, an excluded path is never served by the worker.
    for (const path of ['/staff', '/api/public/menu', '/healthz']) {
      let responded = null;
      listeners.fetch({
        request: { method: 'GET', url: `${origin}${path}`, mode: 'navigate', destination: 'document' },
        respondWith(promise) { responded = promise; }
      });
      assert.equal(responded, null, `${path} is not served from the service worker cache`);
    }
  } finally {
    await stopServer(server.child);
  }
});

test('the guest site is served at / with ?t= and the old guest page stays at /classic-guest', async () => {
  const server = await startServer({ env: { DEMO_MODE: '1' } });
  try {
    for (const path of ['/', '/?t=T7', '/index.html']) {
      const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { headers: { connection: 'close' } });
      assert.equal(res.status, 200, `${path} is served`);
      assert.match(res.headers.get('content-type') ?? '', /text\/html/);
      const html = await res.text();
      assert.match(html, /<meta name="menu-source" content="api">/, `${path} carries the API meta tag`);
      assert.match(html, /id="menuGrid"/, `${path} is the built guest site`);
    }
    for (const asset of ['/styles.css', '/app.js', '/menu-data.js', '/sw.js', '/logo.png', '/images/photos/combo.jpg']) {
      const res = await fetch(`http://127.0.0.1:${server.port}${asset}`, { headers: { connection: 'close' } });
      assert.equal(res.status, 200, `${asset} is served from the guest site`);
      await res.arrayBuffer();
    }
    const oldGuest = await fetch(`http://127.0.0.1:${server.port}/classic-guest?t=T7`, {
      headers: { connection: 'close' }
    });
    assert.equal(oldGuest.status, 200);
    const oldHtml = await oldGuest.text();
    assert.match(oldHtml, /\/assets\/js\/guest\.js/, 'the old guest page remains for rollback');
    assert.doesNotMatch(oldHtml, /menu-source/, 'the old page is not the new API-mode page');
  } finally {
    await stopServer(server.child);
  }
});
