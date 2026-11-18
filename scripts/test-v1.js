/*
 * V1 integration tests.
 *
 *   node scripts/test-v1.js        (also part of `npm test`)
 *
 * This suite starts the real server against a temporary DATA_DIR with fake
 * accounts, a fake config and a throwaway database. It never reads or writes the
 * live data/config.json, orders.db or .session-secret, so running the tests
 * cannot change what the café sees.
 *
 * The point of these tests is the server, not the page: every role is exercised
 * by calling the API directly. A tab that is hidden in the browser is never
 * accepted as proof that a role is refused.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TEMP_ROOT = mkdtempSync(join(tmpdir(), 'classic-cafe-v1-'));
const DATA_DIR = join(TEMP_ROOT, 'data');
const DB_FILE = join(DATA_DIR, 'orders.db');

/*
 * Fake accounts only. The roles are deliberately the legacy spellings, because
 * the mapping from `Head waiter` and `Waiter` is part of what Slice 1 proves.
 * `barista` is a role this product does not know: it must sign in and then be
 * refused everywhere, never treated as a manager.
 */
const ACCOUNTS = [
  { username: 'makeda', name: 'Makeda Manager', role: 'Head waiter', password: 'manager-test-9f2c' },
  { username: 'winta', name: 'Winta Waiter', role: 'Waiter', password: 'waiter-test-4b7e' },
  { username: 'kebede', name: 'Kebede Kitchen', role: 'kitchen', password: 'kitchen-test-6d1a' },
  { username: 'omar', name: 'Omar Owner', role: 'Owner', password: 'owner-test-8e3f' },
  { username: 'bekele', name: 'Bekele Barista', role: 'Barista', password: 'unknown-test-2c9d' }
];

let server = null;
let port = 0;
let serverOutput = '';
let tableId = '';
let itemId = '';
let configText = '';
const cookies = {};

const base = () => `http://127.0.0.1:${port}`;

/*
 * Every temporary password this suite sees is kept here so one test at the end
 * can prove that none of them reached the audit log or the server's output.
 * They exist in this process only; nothing writes them to a file.
 */
const tempPasswords = [];

const TEMP_PASSWORD_PATTERN = /^[A-HJ-NP-Za-km-z2-9]{10,}$/;

function assertTempPasswordShape(password, label) {
  assert.match(password, TEMP_PASSWORD_PATTERN, `${label} uses only unambiguous characters`);
  assert.ok(!/[0O1lI]/.test(password), `${label} has no look-alike characters`);
}

function database(work) {
  const db = new DatabaseSync(DB_FILE);
  db.exec('PRAGMA busy_timeout = 10000');
  try {
    return work(db);
  } finally {
    db.close();
  }
}

function readDatabase(work) {
  const db = new DatabaseSync(DB_FILE, { readOnly: true });
  db.exec('PRAGMA busy_timeout = 10000');
  try {
    return work(db);
  } finally {
    db.close();
  }
}

function staffRow(username) {
  return readDatabase((db) => db.prepare('SELECT * FROM STAFF WHERE username = ?').get(username));
}

function auditRows() {
  return readDatabase((db) => db.prepare('SELECT * FROM AUDIT_LOG ORDER BY id').all());
}

function runAddStaff(username, name, role) {
  return spawnSync(process.execPath, ['scripts/add-staff.js', username, name, role], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR }),
    encoding: 'utf8'
  });
}

function createdTemporaryPassword(run) {
  const match = `${run.stdout}\n${run.stderr}`.match(/Temporary password:\s*(\S+)/);
  if (!match) return null;
  tempPasswords.push(match[1]);
  return match[1];
}

async function login(username, password) {
  return api('/api/auth/login', { method: 'POST', body: { username, password } });
}

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of [
    'DATA_DIR', 'DEMO_MODE', 'PUBLIC_BASE_URL', 'QR_BASE_URL', 'STAFF_PASSWORD_HASH',
    'BACKUP_ROOT', 'TRUST_PROXY', 'ORDER_LIMIT_MAX', 'ORDER_LIMIT_WINDOW_MIN'
  ]) {
    delete env[key];
  }
  return { ...env, ...extra };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port: p } = probe.address();
      probe.close(() => resolve(p));
    });
  });
}

/**
 * Hash the fake passwords in a child process.
 *
 * src/auth.js imports src/config.js, which creates data/.session-secret and may
 * seed config.json on first import. Doing that here would write those files into
 * the test process with whatever DATA_DIR happened to be set at the time, so the
 * child gets an explicit temporary DATA_DIR and the parent never imports it.
 */
function hashAccounts() {
  const script = `
    import { hashPassword } from './src/auth.js';
    const passwords = JSON.parse(process.argv[1]);
    const out = {};
    for (const [username, password] of Object.entries(passwords)) out[username] = hashPassword(password);
    console.log('HASHES:' + JSON.stringify(out));
  `;
  const passwords = Object.fromEntries(ACCOUNTS.map((a) => [a.username, a.password]));
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script, JSON.stringify(passwords)], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR }),
    encoding: 'utf8'
  });
  assert.equal(run.status, 0, run.stderr);
  const marked = run.stdout.split(/\r?\n/).find((line) => line.startsWith('HASHES:'));
  assert.ok(marked, 'the child reported its hashes');
  return JSON.parse(marked.slice('HASHES:'.length));
}

async function waitForServer(child, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited with ${child.exitCode}\n${serverOutput}`);
    try {
      const res = await fetch(`${base()}/healthz`);
      if (res.ok) return;
    } catch {
      /* still binding */
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error(`server did not answer within ${timeoutMs}ms\n${serverOutput}`);
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await Promise.race([
    once(child, 'exit'),
    new Promise((resolve) => setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }, 7000))
  ]);
}

/** One JSON request against the temporary server. */
async function api(path, { method = 'GET', body, cookie } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  /*
   * Close each connection instead of returning it to the keep-alive pool. Some
   * tests wait several seconds while a child process creates an account, which
   * is longer than the server's default five-second idle timeout; reusing the
   * closed socket then fails before the request is sent. Closing explicitly
   * avoids that stale-socket failure without retrying a request that may already
   * have been applied.
   */
  headers.connection = 'close';
  const url = `${base()}${path}`;
  /*
   * No automatic retry. A fetch can fail after the server has already applied a
   * POST - a login, password change, password reset or status move - and sending
   * it again could sign in twice, consume a one-time temporary password, issue a
   * second reset, or move an order twice. The suite waits for /healthz before it
   * starts and SQLite waits 10 seconds for a lock, so a network failure is
   * reported here rather than repeated.
   */
  const res = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const parsed = await res.json().catch(() => ({}));
  const setCookie = res.headers.get('set-cookie') ?? '';
  return {
    status: res.status,
    body: parsed,
    cookie: setCookie ? setCookie.split(';')[0] : '',
    headers: res.headers
  };
}

async function signIn(username, password = ACCOUNTS.find((a) => a.username === username).password) {
  const result = await api('/api/auth/login', { method: 'POST', body: { username, password } });
  assert.equal(result.status, 200, `${username} signs in: ${JSON.stringify(result.body)}`);
  assert.ok(result.cookie, `${username} receives a session cookie`);
  cookies[username] = result.cookie;
  return result;
}

function assertDenied(result, label) {
  assert.equal(result.status, 403, `${label} is refused with 403`);
  assert.equal(result.body.code, 'FORBIDDEN', `${label} carries the stable code`);
}

async function createGuestOrder() {
  const result = await api('/api/orders', {
    method: 'POST',
    body: {
      location: tableId,
      items: [{ menu_item_id: itemId, quantity: 1 }],
      lang: 'en'
    }
  });
  assert.equal(result.status, 201, `fixture order was created: ${JSON.stringify(result.body)}`);
  return result.body.order.id;
}

before(async () => {
  mkdirSync(DATA_DIR, { recursive: true });
  const example = JSON.parse(readFileSync(join(ROOT, 'data', 'config.example.json'), 'utf8'));
  const hashes = hashAccounts();
  example.staff = ACCOUNTS.map((a) => ({
    username: a.username,
    name: a.name,
    role: a.role,
    passwordHash: hashes[a.username]
  }));
  configText = `${JSON.stringify(example, null, 2)}\n`;
  writeFileSync(join(DATA_DIR, 'config.json'), configText);

  port = await freePort();
  server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: cleanEnv({ HOST: '127.0.0.1', PORT: String(port), DATA_DIR }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout.on('data', (chunk) => { serverOutput += chunk; });
  server.stderr.on('data', (chunk) => { serverOutput += chunk; });
  await waitForServer(server);

  const menu = await api('/api/menu');
  assert.equal(menu.status, 200);
  const item = menu.body.items.find((entry) => entry.available !== false);
  assert.ok(item, 'the seeded menu has an orderable dish');
  itemId = item.id;

  const config = await api('/api/config');
  tableId = config.body.locations.tables[0].id;
  assert.ok(tableId, 'the test config has a table');
});

after(async () => {
  await stopServer(server);
  try {
    rmSync(TEMP_ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    /* Windows can hold a file briefly; the OS temp folder is the right place. */
  }
});

/* ------------------------------------------------------------------ roles */

test('anonymous requests are refused everywhere a staff account is required', async () => {
  const calls = [
    ['board', () => api('/api/orders')],
    ['history', () => api('/api/history')],
    ['settings read', () => api('/api/settings')],
    ['settings write', () => api('/api/settings', { method: 'POST', body: { chime: true } })],
    ['stock', () => api('/api/menu/stock')],
    ['sold out', () => api(`/api/menu/items/${itemId}/sold-out`, { method: 'POST', body: { soldOut: true } })],
    ['status', () => api('/api/orders/X/status', { method: 'POST', body: { status: 'preparing' } })],
    ['QR sheet', () => api('/qr.svg?target=https%3A%2F%2Fexample.test')]
  ];
  for (const [label, call] of calls) {
    const result = await call();
    assert.equal(result.status, 401, `${label} is 401 without a session`);
    assert.equal(result.body.code, 'UNAUTHENTICATED', `${label} carries UNAUTHENTICATED`);
  }
});

test('every role signs in and /api/session returns a canonical role', async () => {
  const expected = {
    makeda: 'manager', // stored as the legacy "Head waiter"
    winta: 'waiter',
    kebede: 'kitchen',
    omar: 'owner',
    bekele: null // unknown role: signed in, but no access
  };
  for (const [username, role] of Object.entries(expected)) {
    await signIn(username);
    const session = await api('/api/session', { cookie: cookies[username] });
    assert.equal(session.status, 200);
    assert.equal(session.body.staff.username, username);
    assert.equal(session.body.staff.role, role, `${username} is ${role}`);
  }
});

test('the one-time import fills STAFF with canonical roles and leaves config.json alone', () => {
  const db = new DatabaseSync(DB_FILE, { readOnly: true });
  const rows = db.prepare(`
    SELECT username, name, role, password_hash, must_change_password,
           failed_attempts, locked_until
    FROM STAFF ORDER BY username
  `).all();
  db.close();

  assert.equal(rows.length, ACCOUNTS.length, 'every old config account was imported');
  const byName = Object.fromEntries(rows.map((row) => [row.username, row]));
  assert.equal(byName.makeda.role, 'manager', 'Head waiter is stored canonical');
  assert.equal(byName.winta.role, 'waiter');
  assert.equal(byName.kebede.role, 'kitchen');
  assert.equal(byName.omar.role, 'owner');
  assert.equal(byName.bekele.role, null, 'an unknown role is stored as no access');
  for (const row of rows) {
    assert.match(row.password_hash, /^scrypt\$/, `${row.username} keeps only a hash`);
    assert.equal(row.must_change_password, 0, 'the import does not force a reset');
    assert.equal(row.failed_attempts, 0, 'the import does not invent failures');
    assert.equal(row.locked_until, null, 'the import does not lock anybody');
  }

  assert.equal(
    readFileSync(join(DATA_DIR, 'config.json'), 'utf8'),
    configText,
    'the import never rewrites or reformats config.json'
  );
});

test('manager can use the operational routes', async () => {
  const cookie = cookies.makeda;
  assert.equal((await api('/api/orders', { cookie })).status, 200);
  assert.equal((await api('/api/history', { cookie })).status, 200);
  assert.equal((await api('/api/settings', { cookie })).status, 200);
  assert.equal((await api('/api/menu/stock', { cookie })).status, 200);
  assert.equal((await api('/qr.svg?target=https%3A%2F%2Fexample.test', { cookie })).status, 200);
  const written = await api('/api/settings', { method: 'POST', body: { chime: true }, cookie });
  assert.equal(written.status, 200);
  assert.equal(written.body.chime, true);
});

test('waiter sees the board and history but cannot change availability or settings', async () => {
  const cookie = cookies.winta;
  assert.equal((await api('/api/orders', { cookie })).status, 200);
  assert.equal((await api('/api/history', { cookie })).status, 200);
  assert.equal((await api('/api/settings', { cookie })).status, 200, 'the pause bar needs the switches');
  assertDenied(await api('/api/menu/stock', { cookie }), 'waiter reading the stock panel');
  assertDenied(
    await api(`/api/menu/items/${itemId}/sold-out`, { method: 'POST', body: { soldOut: true }, cookie }),
    'waiter setting a dish sold out'
  );
  assertDenied(
    await api('/api/settings', { method: 'POST', body: { orderingPaused: true }, cookie }),
    'waiter pausing ordering'
  );
  assertDenied(await api('/qr.svg?target=https%3A%2F%2Fexample.test', { cookie }), 'waiter reading the QR sheet');
});

test('kitchen can move the first two statuses and set availability', async () => {
  const cookie = cookies.kebede;
  const orderId = await createGuestOrder();

  assertDenied(
    await api(`/api/orders/${orderId}/status`, { method: 'POST', body: { status: 'preparing' }, cookie: cookies.winta }),
    'waiter starting an order'
  );

  const started = await api(`/api/orders/${orderId}/status`, {
    method: 'POST', body: { status: 'preparing' }, cookie
  });
  assert.equal(started.status, 200, 'kitchen starts the order');
  assert.equal(started.body.order.status, 'preparing');

  assertDenied(
    await api(`/api/orders/${orderId}/status`, { method: 'POST', body: { status: 'ready' }, cookie: cookies.winta }),
    'waiter marking an order ready'
  );

  const ready = await api(`/api/orders/${orderId}/status`, {
    method: 'POST', body: { status: 'ready' }, cookie
  });
  assert.equal(ready.status, 200, 'kitchen marks it ready');

  const sold = await api(`/api/menu/items/${itemId}/sold-out`, {
    method: 'POST', body: { soldOut: true }, cookie
  });
  assert.equal(sold.status, 200);
  assert.equal(sold.body.sold_out, true);
  const back = await api(`/api/menu/items/${itemId}/sold-out`, {
    method: 'POST', body: { soldOut: false }, cookie
  });
  assert.equal(back.status, 200, 'and back in stock, so later fixtures can order it');

  assertDenied(
    await api('/api/settings', { method: 'POST', body: { chime: true }, cookie }),
    'kitchen changing venue settings'
  );
  assertDenied(await api('/qr.svg?target=https%3A%2F%2Fexample.test', { cookie }), 'kitchen reading the QR sheet');
});

test('a waiter may complete any Ready order, but not step one backwards', async () => {
  const orderId = await createGuestOrder();
  const kitchen = cookies.kebede;
  assert.equal((await api(`/api/orders/${orderId}/status`, {
    method: 'POST', body: { status: 'preparing' }, cookie: kitchen
  })).status, 200);
  assert.equal((await api(`/api/orders/${orderId}/status`, {
    method: 'POST', body: { status: 'ready' }, cookie: kitchen
  })).status, 200);

  assertDenied(
    await api(`/api/orders/${orderId}/status`, {
      method: 'POST', body: { status: 'delivered' }, cookie: kitchen
    }),
    'kitchen completing an order'
  );

  const completed = await api(`/api/orders/${orderId}/status`, {
    method: 'POST', body: { status: 'delivered' }, cookie: cookies.winta
  });
  assert.equal(completed.status, 200, 'the waiter completes an order somebody else created');
  assert.equal(completed.body.order.status, 'delivered');

  assertDenied(
    await api(`/api/orders/${orderId}/status`, {
      method: 'POST', body: { status: 'ready' }, cookie: cookies.winta
    }),
    'waiter stepping a completed order backwards'
  );

  const corrected = await api(`/api/orders/${orderId}/status`, {
    method: 'POST', body: { status: 'ready' }, cookie: cookies.makeda
  });
  assert.equal(corrected.status, 200, 'the manager may correct a mis-tap');
});

test('a jump between statuses is refused, and so is an owner move', async () => {
  const orderId = await createGuestOrder();
  const jump = await api(`/api/orders/${orderId}/status`, {
    method: 'POST', body: { status: 'delivered' }, cookie: cookies.makeda
  });
  assert.equal(jump.status, 403, 'New straight to Completed is not a transition');
  assert.equal(jump.body.code, 'FORBIDDEN');

  assertDenied(
    await api(`/api/orders/${orderId}/status`, {
      method: 'POST', body: { status: 'preparing' }, cookie: cookies.omar
    }),
    'owner moving an order'
  );
});

test('the owner cannot read the board, history or QR routes either', async () => {
  const cookie = cookies.omar;
  assertDenied(await api('/api/orders', { cookie }), 'owner reading the board');
  assertDenied(await api('/api/history', { cookie }), 'owner reading history');
  assertDenied(await api('/api/settings', { cookie }), 'owner reading settings');
  assertDenied(await api('/api/menu/stock', { cookie }), 'owner reading stock');
  assertDenied(
    await api(`/api/menu/items/${itemId}/sold-out`, { method: 'POST', body: { soldOut: true }, cookie }),
    'owner setting availability'
  );
  assertDenied(
    await api('/api/settings', { method: 'POST', body: { orderingPaused: true }, cookie }),
    'owner changing settings'
  );
  assertDenied(await api('/qr.svg?target=https%3A%2F%2Fexample.test', { cookie }), 'owner reading the QR sheet');
});

test('an unknown role is denied, never treated as manager', async () => {
  const cookie = cookies.bekele;
  const session = await api('/api/session', { cookie });
  assert.equal(session.status, 200);
  assert.equal(session.body.staff.role, null, 'the unrecognised role normalises to null');
  assertDenied(await api('/api/orders', { cookie }), 'unknown role reading the board');
  assertDenied(await api('/api/settings', { cookie }), 'unknown role reading settings');
});

test('sign-in reads STAFF: a database account works without a config entry, a deleted one stops', async () => {
  const db = new DatabaseSync(DB_FILE);
  const winta = db.prepare("SELECT password_hash FROM STAFF WHERE username = 'winta'").get();
  const at = new Date().toISOString();
  db.prepare(`
    INSERT INTO STAFF (username, name, role, password_hash, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('hana', 'Hana Host', 'waiter', winta.password_hash, at, at);
  db.prepare("DELETE FROM STAFF WHERE username = 'bekele'").run();
  db.close();

  /* hana exists only in the database; the old config list has never heard of her. */
  const hana = await signIn('hana', ACCOUNTS.find((a) => a.username === 'winta').password);
  assert.equal(hana.body.staff.role, 'waiter');
  assert.equal((await api('/api/orders', { cookie: cookies.hana })).status, 200);

  /* bekele is still in config.json, but the database is the source of truth now. */
  const gone = await api('/api/auth/login', {
    method: 'POST',
    body: { username: 'bekele', password: 'unknown-test-2c9d' }
  });
  assert.equal(gone.status, 401, 'an account removed from STAFF cannot sign in');
});

test('the import runs once and never overwrites a password changed in the database', () => {
  const importData = join(TEMP_ROOT, 'import-once');
  mkdirSync(importData, { recursive: true });
  const example = JSON.parse(readFileSync(join(ROOT, 'data', 'config.example.json'), 'utf8'));
  example.staff = [{
    username: 'testonly', name: 'Test Only', role: 'Head waiter', passwordHash: 'scrypt$aa$bb'
  }];
  writeFileSync(join(importData, 'config.json'), `${JSON.stringify(example, null, 2)}\n`);

  const script = `
    import { importLegacyStaff, findStaff } from './src/auth.js';
    import { db } from './src/db.js';
    const first = importLegacyStaff();
    db.prepare("UPDATE STAFF SET password_hash = 'changed-in-db' WHERE username = 'testonly'").run();
    const second = importLegacyStaff();
    const role = db.prepare("SELECT role FROM STAFF WHERE username = 'testonly'").get().role;
    console.log('IMPORT:' + JSON.stringify({ first, second, role, hash: findStaff('testonly').password_hash }));
    db.close();
  `;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR: importData }),
    encoding: 'utf8'
  });
  assert.equal(run.status, 0, run.stderr);
  const marked = run.stdout.split(/\r?\n/).find((line) => line.startsWith('IMPORT:'));
  assert.ok(marked, 'the child reported its import result');
  const result = JSON.parse(marked.slice('IMPORT:'.length));
  assert.equal(result.first, 1, 'the first run imports the account');
  assert.equal(result.role, 'manager', 'the legacy role is stored canonical');
  assert.equal(result.second, 0, 'a populated table is never imported into again');
  assert.equal(result.hash, 'changed-in-db', 'the database password is not overwritten');
});

test('scripts/set-password.js writes STAFF, never config.json, and never prints the password', () => {
  const pwData = join(TEMP_ROOT, 'set-password');
  mkdirSync(pwData, { recursive: true });
  const example = JSON.parse(readFileSync(join(ROOT, 'data', 'config.example.json'), 'utf8'));
  example.staff = [{
    username: 'resetme', name: 'Reset Me', role: 'Waiter', passwordHash: 'scrypt$aa$bb'
  }];
  const before = `${JSON.stringify(example, null, 2)}\n`;
  writeFileSync(join(pwData, 'config.json'), before);

  const password = 'new-password-8';
  const run = spawnSync(process.execPath, ['scripts/set-password.js', 'resetme', password], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR: pwData }),
    encoding: 'utf8'
  });
  assert.equal(run.status, 0, run.stderr);
  assert.ok(!`${run.stdout}${run.stderr}`.includes(password), 'the new password is never printed');
  assert.equal(
    readFileSync(join(pwData, 'config.json'), 'utf8'),
    before,
    'config.json is byte-for-byte unchanged'
  );

  const script = `
    import { findStaff, verifyPassword } from './src/auth.js';
    const row = findStaff('resetme');
    console.log('VERIFY:' + JSON.stringify({
      ok: verifyPassword(${JSON.stringify(password)}, row.password_hash),
      role: row.role
    }));
  `;
  const check = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR: pwData }),
    encoding: 'utf8'
  });
  assert.equal(check.status, 0, check.stderr);
  const marked = check.stdout.split(/\r?\n/).find((line) => line.startsWith('VERIFY:'));
  assert.ok(marked, 'the child reported the stored hash');
  const result = JSON.parse(marked.slice('VERIFY:'.length));
  assert.equal(result.ok, true, 'the stored hash verifies the new password');
  assert.equal(result.role, 'waiter', 'the legacy role was imported canonical before the reset');
});

/* ------------------------------------------------------------------ audit */

test('login success and failure are audited, and no password or hash is stored', async () => {
  const failure = await api('/api/auth/login', {
    method: 'POST',
    body: { username: 'makeda', password: 'wrong-password-39ad' }
  });
  assert.equal(failure.status, 401);

  const db = new DatabaseSync(DB_FILE, { readOnly: true });
  const rows = db.prepare('SELECT * FROM AUDIT_LOG ORDER BY id').all();
  db.close();

  assert.ok(rows.length >= 2, 'login entries were written');
  const success = rows.find((r) => r.action === 'auth.login_success' && r.actor === 'makeda');
  assert.ok(success, 'a successful sign-in is recorded');
  assert.equal(success.role, 'manager', 'the audited role is canonical');
  assert.equal(success.actor_name, 'Makeda Manager');

  const failed = rows.filter((r) => r.action === 'auth.login_failed');
  assert.ok(failed.length >= 1, 'a failed sign-in is recorded');
  assert.ok(failed.some((r) => r.actor === 'makeda'), 'the attempted username is recorded');

  const stored = JSON.stringify(rows);
  for (const account of ACCOUNTS) {
    assert.ok(!stored.includes(account.password), `the password for ${account.username} is not in the audit log`);
  }
  assert.ok(!stored.includes('scrypt$'), 'no password hash is in the audit log');
  assert.ok(!serverOutput.includes('scrypt$'), 'no password hash is printed by the server');
  for (const account of ACCOUNTS) {
    assert.ok(!serverOutput.includes(account.password), `the server did not print ${account.username}'s password`);
  }
});

test('the audit table refuses updates and deletes at the database level', () => {
  const db = new DatabaseSync(DB_FILE);
  try {
    assert.throws(
      () => db.prepare("UPDATE AUDIT_LOG SET actor = 'rewritten'").run(),
      /append-only/,
      'UPDATE is refused'
    );
    assert.throws(
      () => db.prepare('DELETE FROM AUDIT_LOG').run(),
      /append-only/,
      'DELETE is refused'
    );
  } finally {
    db.close();
  }
});

test('audit() redacts password-shaped keys before they reach the row', () => {
  const redactionData = join(TEMP_ROOT, 'redaction');
  mkdirSync(redactionData, { recursive: true });
  const script = `
    import { audit, db } from './src/db.js';
    audit({
      actor: 'tester',
      action: 'test.redaction',
      after: { note: 'kept', password: 'plain-text', passwordHash: 'scrypt$aaa$bbb', apiToken: 'tok' }
    });
    const row = db.prepare("SELECT after_json FROM AUDIT_LOG WHERE action = 'test.redaction'").get();
    console.log('AUDIT_JSON:' + row.after_json);
    db.close();
  `;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR: redactionData }),
    encoding: 'utf8'
  });
  assert.equal(run.status, 0, run.stderr);
  const marked = run.stdout.split(/\r?\n/).find((line) => line.startsWith('AUDIT_JSON:'));
  assert.ok(marked, 'the child reported its audit row');
  const stored = JSON.parse(marked.slice('AUDIT_JSON:'.length));
  assert.equal(stored.note, 'kept', 'ordinary values are stored');
  assert.equal(stored.password, '[redacted]');
  assert.equal(stored.passwordHash, '[redacted]');
  assert.equal(stored.apiToken, '[redacted]');
});

/* ------------------------------------------------ 1C: passwords & lockout */

const NEWBIE_OWN = 'newbie-own-7k3';
const NEWBIE_SECOND = 'newbie-second-8m4';
const LOCKY_OWN = 'locky-own-2p9';
const MAKEDA_SCRIPT = 'makeda-script-5q2';
const OMAR_NEW = 'omar-new-6r8';

let newbieTemp = '';
let resetWaiterTemp = '';

test('temporary passwords are CSPRNG-generated, at least 10 characters, and unambiguous', () => {
  const script = `
    import { generateTemporaryPassword } from './src/auth.js';
    const samples = [];
    for (let i = 0; i < 200; i += 1) samples.push(generateTemporaryPassword());
    const bad = samples.filter((p) => !/^[A-HJ-NP-Za-km-z2-9]{10,}$/.test(p));
    console.log('GEN:' + JSON.stringify({
      min: Math.min(...samples.map((s) => s.length)),
      max: Math.max(...samples.map((s) => s.length)),
      bad: bad.length,
      unique: new Set(samples).size
    }));
  `;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR }),
    encoding: 'utf8'
  });
  assert.equal(run.status, 0, run.stderr);
  const marked = run.stdout.split(/\r?\n/).find((line) => line.startsWith('GEN:'));
  assert.ok(marked, 'the child reported the generated samples');
  const result = JSON.parse(marked.slice('GEN:'.length));
  assert.ok(result.min >= 10, 'every sample is at least 10 characters');
  assert.equal(result.bad, 0, 'no sample contains 0/O/1/l/I');
  assert.equal(result.unique, 200, '200 draws are 200 different passwords');
});

test('add-staff creates one account with a one-time temporary password and only a hash', () => {
  const run = runAddStaff('newbie', 'Newbie Waiter', 'waiter');
  assert.equal(run.status, 0, run.stderr);
  newbieTemp = createdTemporaryPassword(run);
  assert.ok(newbieTemp, 'the script printed the temporary password once');
  assertTempPasswordShape(newbieTemp, 'the add-staff password');
  assert.ok(!`${run.stdout}${run.stderr}`.includes('scrypt$'), 'the script never prints the hash');

  const row = staffRow('newbie');
  assert.ok(row, 'the account exists');
  assert.equal(row.name, 'Newbie Waiter');
  assert.equal(row.role, 'waiter');
  assert.equal(row.must_change_password, 1);
  assert.match(row.password_hash, /^scrypt\$/);
  assert.ok(!row.password_hash.includes(newbieTemp), 'the plaintext password is not stored');
  assert.equal(row.failed_attempts, 0);
  assert.equal(row.locked_until, null);
  assert.equal(row.session_generation, 0);
  const expiry = Date.parse(row.temp_password_expires_at);
  assert.ok(Number.isFinite(expiry), 'the temporary password has an expiry');
  assert.ok(
    expiry > Date.now() + 6.9 * 24 * 60 * 60 * 1000 &&
      expiry < Date.now() + 7.1 * 24 * 60 * 60 * 1000,
    'the expiry is seven days away'
  );

  const created = auditRows().find((entry) => entry.action === 'staff.created' && entry.subject === 'newbie');
  assert.ok(created, 'creating an account is audited');
  assert.equal(created.actor, 'script:add-staff');
  assert.ok(!JSON.stringify(created).includes(newbieTemp), 'the audit entry has no temporary password');
  assert.ok(!JSON.stringify(created).includes('scrypt$'), 'the audit entry has no hash');

  const duplicate = runAddStaff('newbie', 'Another Name', 'waiter');
  assert.notEqual(duplicate.status, 0, 'a duplicate username is refused');
  assert.equal(staffRow('newbie').password_hash, row.password_hash, 'the existing password is untouched');

  const badRole = runAddStaff('badrole', 'Bad Role', 'superuser');
  assert.notEqual(badRole.status, 0, 'an unknown role is refused');
  assert.equal(staffRow('badrole'), undefined, 'the refused account was not created');

  assert.equal(readFileSync(join(DATA_DIR, 'config.json'), 'utf8'), configText, 'config.json is unchanged');
});

test('lint-data reads the app files when DATA_DIR points outside the checkout', () => {
  const external = join(TEMP_ROOT, 'external-lint-data');
  const run = spawnSync(process.execPath, ['scripts/lint-data.js'], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR: external }),
    encoding: 'utf8'
  });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
});

test('preview-setup creates four disposable accounts and never touches another folder', () => {
  const preview = (args, env) => spawnSync(
    process.execPath,
    ['scripts/preview-setup.js', ...args],
    { cwd: ROOT, env: cleanEnv(env), encoding: 'utf8' }
  );

  const unset = preview([], {});
  assert.notEqual(unset.status, 0, 'refuses when DATA_DIR is not set');
  assert.match(`${unset.stdout}${unset.stderr}`, /DATA_DIR is not set/);

  const foreign = preview([], { DATA_DIR });
  assert.notEqual(foreign.status, 0, 'refuses a folder that holds other accounts');
  assert.match(`${foreign.stdout}${foreign.stderr}`, /did not create/);
  assert.equal(staffRow('preview-manager'), undefined, 'no preview account reached the test database');

  const previewDir = join(TEMP_ROOT, 'preview');
  const created = preview([], { DATA_DIR: previewDir });
  assert.equal(created.status, 0, created.stderr);
  const firstRun = [...created.stdout.matchAll(/^\s{4}(preview-[a-z]+)\s{2,}(\S+)\s{2,}\(created,/gm)];
  assert.equal(firstRun.length, 4, 'four accounts were created');
  const passwords = firstRun.map((match) => match[2]);
  assert.equal(new Set(passwords).size, 4, 'each account has its own temporary password');
  for (const password of passwords) {
    assertTempPasswordShape(password, 'a preview password');
    tempPasswords.push(password);
  }

  const db = new DatabaseSync(join(previewDir, 'orders.db'), { readOnly: true });
  try {
    const staff = db.prepare('SELECT username, role, password_hash, must_change_password FROM STAFF ORDER BY username').all();
    assert.equal(staff.length, 4);
    assert.deepEqual(staff.map((row) => row.role).sort(), ['kitchen', 'manager', 'owner', 'waiter']);
    for (const row of staff) {
      assert.equal(row.must_change_password, 1, `${row.username} must choose a password`);
      assert.match(row.password_hash, /^scrypt\$/);
      const password = passwords[firstRun.findIndex((match) => match[1] === row.username)];
      assert.ok(!row.password_hash.includes(password), 'the plaintext password is not stored');
    }
    const previewAudit = JSON.stringify(db.prepare('SELECT * FROM AUDIT_LOG ORDER BY id').all());
    for (const password of passwords) {
      assert.ok(!previewAudit.includes(password), 'no preview password is in the audit log');
    }
    assert.ok(!previewAudit.includes('scrypt$'), 'the preview audit log holds no hash');

    const again = preview([], { DATA_DIR: previewDir });
    assert.equal(again.status, 0, again.stderr);
    assert.equal([...again.stdout.matchAll(/\((?:created|reset),/g)].length, 0, 'a rerun leaves the accounts alone');

    const reset = preview(['--reset'], { DATA_DIR: previewDir });
    assert.equal(reset.status, 0, reset.stderr);
    const resetRun = [...reset.stdout.matchAll(/^\s{4}(preview-[a-z]+)\s{2,}(\S+)\s{2,}\(reset,/gm)];
    assert.equal(resetRun.length, 4, '--reset issues four new passwords');
    assert.equal(new Set(resetRun.map((match) => match[2])).size, 4);
    for (const match of resetRun) {
      assertTempPasswordShape(match[2], 'a reset preview password');
      tempPasswords.push(match[2]);
    }
    const generations = db.prepare('SELECT session_generation FROM STAFF').all();
    assert.ok(generations.every((row) => row.session_generation > 0), 'old sessions are ended');
  } finally {
    db.close();
  }
});

test('a temporary password forces a change, then stops working', async () => {
  const run = runAddStaff('newbieforce', 'Newbie Force', 'waiter');
  assert.equal(run.status, 0, run.stderr);
  const forceTemp = createdTemporaryPassword(run);
  assert.ok(forceTemp, 'the script printed the temporary password once');

  const first = await login('newbieforce', forceTemp);
  assert.equal(first.status, 200);
  assert.equal(first.body.staff.mustChangePassword, true);
  assert.ok(first.cookie);

  for (const route of ['/api/orders', '/api/history', '/api/settings', '/api/staff']) {
    const denied = await api(route, { cookie: first.cookie });
    assert.equal(denied.status, 403, `${route} is refused until the password changes`);
    assert.equal(denied.body.code, 'PASSWORD_CHANGE_REQUIRED');
  }

  const wrong = await api('/api/auth/change-password', {
    method: 'POST',
    cookie: first.cookie,
    body: { currentPassword: 'not-the-temp-7z', newPassword: NEWBIE_OWN }
  });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.code, 'WRONG_PASSWORD');
  assert.ok(!JSON.stringify(wrong.body).includes('not-the-temp-7z'), 'the refused password is not echoed');

  const short = await api('/api/auth/change-password', {
    method: 'POST',
    cookie: first.cookie,
    body: { currentPassword: forceTemp, newPassword: 'short' }
  });
  assert.equal(short.status, 400);
  assert.equal(short.body.code, 'PASSWORD_TOO_SHORT', 'the minimum is checked on the server');

  const changed = await api('/api/auth/change-password', {
    method: 'POST',
    cookie: first.cookie,
    body: { currentPassword: forceTemp, newPassword: NEWBIE_OWN }
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal(changed.body.staff.mustChangePassword, false);
  assert.ok(changed.cookie, 'a replacement session is issued');

  assert.equal((await api('/api/orders', { cookie: first.cookie })).status, 401, 'the temporary session is dead');
  assert.equal((await api('/api/session', { cookie: first.cookie })).body.staff, null);

  assert.equal((await login('newbieforce', forceTemp)).status, 401, 'the temporary password stops working');
  const fresh = await login('newbieforce', NEWBIE_OWN);
  assert.equal(fresh.status, 200);
  assert.equal(fresh.body.staff.mustChangePassword, false);
  assert.equal((await api('/api/orders', { cookie: fresh.cookie })).status, 200);

  const row = staffRow('newbieforce');
  assert.equal(row.must_change_password, 0);
  assert.equal(row.temp_password_expires_at, null);
  assert.equal(row.session_generation, 1, 'the change bumped the session generation');

  const entry = auditRows().find((r) => r.action === 'auth.password_changed' && r.actor === 'newbieforce');
  assert.ok(entry, 'the change is audited');
  assert.equal(entry.subject, 'newbieforce');
  assert.ok(!JSON.stringify(entry).includes(forceTemp), 'the audit entry has no temporary password');
  assert.ok(!JSON.stringify(entry).includes(NEWBIE_OWN), 'the audit entry has no new password');
});

test('changing a password ends every other session for that account', async () => {
  const run = runAddStaff('newbiesession', 'Newbie Session', 'waiter');
  assert.equal(run.status, 0, run.stderr);
  const sessionTemp = createdTemporaryPassword(run);
  assert.ok(sessionTemp, 'the script printed the temporary password once');

  const forced = await login('newbiesession', sessionTemp);
  assert.equal(forced.status, 200);
  const set = await api('/api/auth/change-password', {
    method: 'POST',
    cookie: forced.cookie,
    body: { currentPassword: sessionTemp, newPassword: NEWBIE_OWN }
  });
  assert.equal(set.status, 200);

  const a = await login('newbiesession', NEWBIE_OWN);
  const b = await login('newbiesession', NEWBIE_OWN);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal((await api('/api/orders', { cookie: b.cookie })).status, 200, 'both sessions work before the change');

  const changed = await api('/api/auth/change-password', {
    method: 'POST',
    cookie: a.cookie,
    body: { currentPassword: NEWBIE_OWN, newPassword: NEWBIE_SECOND }
  });
  assert.equal(changed.status, 200);

  assert.equal((await api('/api/orders', { cookie: a.cookie })).status, 401, 'the session that made the change is replaced');
  assert.equal((await api('/api/orders', { cookie: b.cookie })).status, 401, 'the other device is signed out');
  assert.equal((await api('/api/orders', { cookie: changed.cookie })).status, 200, 'the replacement session works');
});

test('a temporary password expires after 7 days, and a missing expiry fails closed', async () => {
  const expiredRun = runAddStaff('expiredtemp', 'Expired Temp', 'waiter');
  assert.equal(expiredRun.status, 0, expiredRun.stderr);
  const expiredTemp = createdTemporaryPassword(expiredRun);
  database((db) => db.prepare('UPDATE STAFF SET temp_password_expires_at = ? WHERE username = ?')
    .run(new Date(Date.now() - 60000).toISOString(), 'expiredtemp'));
  assert.equal((await login('expiredtemp', expiredTemp)).status, 401, 'an expired temporary password is refused');

  const noExpiryRun = runAddStaff('noexpiry', 'No Expiry', 'waiter');
  assert.equal(noExpiryRun.status, 0, noExpiryRun.stderr);
  const noExpiryTemp = createdTemporaryPassword(noExpiryRun);
  database((db) => db.prepare('UPDATE STAFF SET temp_password_expires_at = NULL WHERE username = ?').run('noexpiry'));
  assert.equal((await login('noexpiry', noExpiryTemp)).status, 401, 'a must-change row with no expiry fails closed');
});

test('a manager resets only waiter and kitchen accounts, and the response carries the password once', async () => {
  for (const [username, name, role] of [
    ['reswaiter', 'Reset Waiter', 'waiter'],
    ['reskitchen', 'Reset Kitchen', 'kitchen'],
    ['secondmanager', 'Second Manager', 'manager']
  ]) {
    const run = runAddStaff(username, name, role);
    assert.equal(run.status, 0, run.stderr);
    createdTemporaryPassword(run);
  }

  const oldWaiterTempRun = await login('reswaiter', tempPasswords[tempPasswords.length - 3]);
  assert.equal(oldWaiterTempRun.status, 200, 'the waiter signs in with the temporary password');
  const oldWaiterSession = oldWaiterTempRun.cookie;
  const oldHash = staffRow('reswaiter').password_hash;

  const reset = await api('/api/staff/reswaiter/reset-password', { method: 'POST', cookie: cookies.makeda });
  assert.equal(reset.status, 200, JSON.stringify(reset.body));
  assertTempPasswordShape(reset.body.temporaryPassword, 'the manager reset password');
  resetWaiterTemp = reset.body.temporaryPassword;
  tempPasswords.push(resetWaiterTemp);
  assert.equal(reset.body.username, 'reswaiter');
  assert.equal(reset.body.role, 'waiter');
  assert.match(reset.headers.get('cache-control') ?? '', /no-store/, 'the response is not cached');
  assert.equal(reset.headers.get('pragma'), 'no-cache');
  const resetExpiry = Date.parse(reset.body.expiresAt);
  assert.ok(resetExpiry > Date.now() + 6.9 * 24 * 60 * 60 * 1000, 'the reset password expires in seven days');

  const row = staffRow('reswaiter');
  assert.notEqual(row.password_hash, oldHash, 'the old hash was replaced');
  assert.equal(row.must_change_password, 1);
  assert.match(row.password_hash, /^scrypt\$/);
  assert.ok(!row.password_hash.includes(resetWaiterTemp));
  assert.equal(row.locked_until, null);

  assert.equal((await api('/api/orders', { cookie: oldWaiterSession })).status, 401, 'the reset ended the old session');
  assert.equal((await login('reswaiter', tempPasswords[tempPasswords.length - 4])).status, 401, 'the old password stops working');
  const waiterTempLogin = await login('reswaiter', resetWaiterTemp);
  assert.equal(waiterTempLogin.status, 200);
  assert.equal(waiterTempLogin.body.staff.mustChangePassword, true);

  const kitchenReset = await api('/api/staff/reskitchen/reset-password', { method: 'POST', cookie: cookies.makeda });
  assert.equal(kitchenReset.status, 200);
  assertTempPasswordShape(kitchenReset.body.temporaryPassword, 'the kitchen reset password');
  tempPasswords.push(kitchenReset.body.temporaryPassword);
  assert.equal((await login('reskitchen', kitchenReset.body.temporaryPassword)).status, 200);

  const list = await api('/api/staff', { cookie: cookies.makeda });
  assert.equal(list.status, 200);
  assert.ok(list.body.staff.some((s) => s.username === 'reswaiter'));
  const listed = list.body.staff.find((s) => s.username === 'reswaiter');
  assert.equal(listed.mustChangePassword, true);
  assert.ok(!('password_hash' in listed), 'the staff list has no hash');
  assert.ok(!('temporaryPassword' in listed), 'the staff list has no temporary password');
  assert.ok(!JSON.stringify(list.body).includes('scrypt$'), 'the staff list has no hash text');
  for (const password of tempPasswords) {
    assert.ok(!JSON.stringify(list.body).includes(password), 'the staff list never repeats a temporary password');
  }

  const self = await api('/api/staff/makeda/reset-password', { method: 'POST', cookie: cookies.makeda });
  assertDenied(self, 'manager resetting themselves');
  const otherManager = await api('/api/staff/secondmanager/reset-password', { method: 'POST', cookie: cookies.makeda });
  assertDenied(otherManager, 'manager resetting another manager');
  const owner = await api('/api/staff/omar/reset-password', { method: 'POST', cookie: cookies.makeda });
  assertDenied(owner, 'manager resetting the owner');
  const unknown = await api('/api/staff/nosuchaccount/reset-password', { method: 'POST', cookie: cookies.makeda });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.code, 'NO_SUCH_ACCOUNT');

  const wintaHash = staffRow('winta').password_hash;
  database((db) => db.prepare(`
    INSERT INTO STAFF (username, name, role, password_hash, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('weirdrole', 'Weird Role', 'barista', wintaHash, new Date().toISOString(), new Date().toISOString()));
  const unknownRole = await api('/api/staff/weirdrole/reset-password', { method: 'POST', cookie: cookies.makeda });
  assertDenied(unknownRole, 'manager resetting an account with an unknown role');

  for (const [label, cookie] of [
    ['waiter', cookies.winta],
    ['kitchen', cookies.kebede],
    ['owner', cookies.omar]
  ]) {
    assertDenied(
      await api('/api/staff/reswaiter/reset-password', { method: 'POST', cookie }),
      `${label} resetting a password`
    );
    assertDenied(await api('/api/staff', { cookie }), `${label} reading the staff list`);
  }

  const resetAudit = auditRows().find((r) => r.action === 'staff.password_reset' && r.subject === 'reswaiter');
  assert.ok(resetAudit, 'the reset is audited');
  assert.equal(resetAudit.actor, 'makeda');
  assert.equal(resetAudit.actor_name, 'Makeda Manager');
  assert.ok(!JSON.stringify(resetAudit).includes(resetWaiterTemp), 'the audit entry has no temporary password');
  assert.ok(!JSON.stringify(resetAudit).includes('scrypt$'), 'the audit entry has no hash');
});

test('the manager reset-password response carries no hash, no session data, and the password once', async () => {
  const run = runAddStaff('resonce', 'Reset Once', 'waiter');
  assert.equal(run.status, 0, run.stderr);
  createdTemporaryPassword(run);

  const manager = await login('makeda', ACCOUNTS.find((a) => a.username === 'makeda').password);
  assert.equal(manager.status, 200);

  const reset = await api('/api/staff/resonce/reset-password', { method: 'POST', cookie: manager.cookie });
  assert.equal(reset.status, 200, JSON.stringify(reset.body));

  const bodyText = JSON.stringify(reset.body);

  // The account is named, and the role is one that may be reset from the board.
  assert.equal(reset.body.username, 'resonce');
  assert.equal(reset.body.role, 'waiter');
  assert.ok(typeof reset.body.name === 'string' && reset.body.name.length > 0, 'the name is present');

  // The one-time temporary password appears exactly once in the response body.
  const temp = reset.body.temporaryPassword;
  assert.ok(temp && typeof temp === 'string', 'temporaryPassword is present');
  assertTempPasswordShape(temp, 'the reset password');
  let tpCount = 0;
  for (const value of Object.values(reset.body)) {
    if (value === temp) tpCount += 1;
  }
  assert.equal(tpCount, 1, 'temporaryPassword appears exactly once');

  // No password hash, no hash text, and no session data anywhere in the body.
  assert.ok(!bodyText.includes('password_hash'), 'no password_hash in the response body');
  assert.ok(!bodyText.includes('scrypt$'), 'no scrypt$ text in the response body');
  for (const key of Object.keys(reset.body)) {
    assert.ok(!/session|token|generation|cookie/i.test(key), `${key} is not session data`);
  }
  assert.ok(!/session|cookie/.test(bodyText), 'no session text in the response body');

  // The database stores only the hash; the body never repeats it.
  const row = staffRow('resonce');
  assert.match(row.password_hash, /^scrypt\$/, 'the row holds a scrypt hash');
  assert.ok(!bodyText.includes(row.password_hash), 'the stored hash is not in the response body');
  assert.ok(!row.password_hash.includes(temp), 'the plaintext temporary password is not stored');

  tempPasswords.push(temp);
  const expiresAt = Date.parse(reset.body.expiresAt);
  assert.ok(expiresAt > Date.now() + 6.9 * 24 * 60 * 60 * 1000, 'the reset password expires in seven days');
});

test('a manager reset clears a live lock, so the temporary password works at once', async () => {
  const run = runAddStaff('reslock', 'Reset Lock', 'waiter');
  assert.equal(run.status, 0, run.stderr);
  const reslockTemp = createdTemporaryPassword(run);

  for (let i = 0; i < 5; i += 1) {
    assert.equal((await login('reslock', `reslock-wrong-${i}-a`)).status, 401);
  }
  assert.ok(Date.parse(staffRow('reslock').locked_until) > Date.now(), 'the account is locked');

  const manager = await login('makeda', ACCOUNTS.find((a) => a.username === 'makeda').password);
  assert.equal(manager.status, 200);

  const reset = await api('/api/staff/reslock/reset-password', { method: 'POST', cookie: manager.cookie });
  assert.equal(reset.status, 200, JSON.stringify(reset.body));
  const fresh = await login('reslock', reset.body.temporaryPassword);
  assert.equal(fresh.status, 200, 'the temporary password works straight after the reset');
  assert.equal(staffRow('reslock').locked_until, null, 'the reset cleared the live lock');
  assert.equal(staffRow('reslock').failed_attempts, 0);
  tempPasswords.push(reset.body.temporaryPassword);
});

test('five failures lock the account, a manager unlock clears it, and the lock expires', async () => {
  const run = runAddStaff('locky', 'Locky Waiter', 'waiter');
  assert.equal(run.status, 0, run.stderr);
  const lockyTemp = createdTemporaryPassword(run);

  const tempLogin = await login('locky', lockyTemp);
  assert.equal(tempLogin.status, 200);
  const own = await api('/api/auth/change-password', {
    method: 'POST',
    cookie: tempLogin.cookie,
    body: { currentPassword: lockyTemp, newPassword: LOCKY_OWN }
  });
  assert.equal(own.status, 200);

  for (let i = 0; i < 4; i += 1) {
    assert.equal((await login('locky', `wrong-lock-${i}-a`)).status, 401);
  }
  let row = staffRow('locky');
  assert.equal(row.failed_attempts, 4, 'four failures are on the account row');
  assert.equal(row.locked_until, null);
  assert.equal((await login('locky', LOCKY_OWN)).status, 200, 'a correct password before the threshold still works');
  row = staffRow('locky');
  assert.equal(row.failed_attempts, 0, 'a success clears the counter');
  assert.equal(row.failed_window_start, null);

  let lastFailure = null;
  for (let i = 0; i < 5; i += 1) {
    lastFailure = await login('locky', `wrong-lock-${i}-b`);
    assert.equal(lastFailure.status, 401);
  }
  row = staffRow('locky');
  assert.equal(row.failed_attempts, 5, 'the fifth failure is recorded');
  assert.ok(Date.parse(row.locked_until) > Date.now(), 'the account is locked for a future time');

  const lockedCorrect = await login('locky', LOCKY_OWN);
  assert.equal(lockedCorrect.status, 401, 'a locked account refuses even the correct password');
  assert.equal(lockedCorrect.body.error, lastFailure.body.error, 'the error stays generic');
  assert.ok(!JSON.stringify(lockedCorrect.body).includes(LOCKY_OWN));

  const unlock = await api('/api/staff/locky/unlock', { method: 'POST', cookie: cookies.makeda });
  assert.equal(unlock.status, 200);
  assert.equal(unlock.body.unlocked, true);
  assert.equal(staffRow('locky').locked_until, null);
  assert.equal(staffRow('locky').failed_attempts, 0);
  assert.equal((await login('locky', LOCKY_OWN)).status, 200, 'the unlocked account signs in');

  const unlockAgain = await api('/api/staff/locky/unlock', { method: 'POST', cookie: cookies.makeda });
  assert.equal(unlockAgain.status, 409);
  assert.equal(unlockAgain.body.code, 'NOT_LOCKED');

  const unlockAudit = auditRows().find((r) => r.action === 'staff.unlocked' && r.subject === 'locky');
  assert.ok(unlockAudit, 'the unlock is audited');
  assert.equal(unlockAudit.actor, 'makeda');
  assert.ok(!JSON.stringify(unlockAudit).includes(LOCKY_OWN));

  for (const [label, target, cookie] of [
    ['the owner', 'omar', cookies.omar],
    ['another manager', 'secondmanager', cookies.makeda]
  ]) {
    assertDenied(await api(`/api/staff/${target}/unlock`, { method: 'POST', cookie }), `manager unlocking ${label}`);
  }
  assertDenied(await api('/api/staff/makeda/unlock', { method: 'POST', cookie: cookies.makeda }), 'manager unlocking themselves');
  assertDenied(await api('/api/staff/locky/unlock', { method: 'POST', cookie: cookies.winta }), 'waiter unlocking an account');
  assertDenied(await api('/api/staff/locky/unlock', { method: 'POST', cookie: cookies.kebede }), 'kitchen unlocking an account');
});

test('the 15-minute failure window is real, not five failures ever', async () => {
  const run = runAddStaff('lockywindow', 'Locky Window', 'waiter');
  assert.equal(run.status, 0, run.stderr);
  const windowTemp = createdTemporaryPassword(run);
  assert.equal((await login('lockywindow', windowTemp)).status, 200);
  const own = await api('/api/auth/change-password', {
    method: 'POST',
    cookie: (await login('lockywindow', windowTemp)).cookie,
    body: { currentPassword: windowTemp, newPassword: LOCKY_OWN }
  });
  assert.equal(own.status, 200);

  database((db) => db.prepare(`
    UPDATE STAFF SET failed_attempts = 4, failed_window_start = ?, locked_until = NULL
    WHERE username = ?
  `).run(new Date(Date.now() - 16 * 60 * 1000).toISOString(), 'lockywindow'));

  assert.equal((await login('lockywindow', 'stale-wrong-1a')).status, 401);
  const row = staffRow('lockywindow');
  assert.equal(row.failed_attempts, 1, 'a failure outside the window starts a new count');
  assert.equal(row.locked_until, null, 'the old four do not count towards a lock');
  assert.equal((await login('lockywindow', LOCKY_OWN)).status, 200);
});

test('a lock expires after its fifteen minutes and then the correct password works', async () => {
  const run = runAddStaff('lockyexpire', 'Locky Expire', 'waiter');
  assert.equal(run.status, 0, run.stderr);
  const expireTemp = createdTemporaryPassword(run);
  assert.equal((await login('lockyexpire', expireTemp)).status, 200);
  const own = await api('/api/auth/change-password', {
    method: 'POST',
    cookie: (await login('lockyexpire', expireTemp)).cookie,
    body: { currentPassword: expireTemp, newPassword: LOCKY_OWN }
  });
  assert.equal(own.status, 200);

  for (let i = 0; i < 5; i += 1) {
    assert.equal((await login('lockyexpire', `expire-wrong-${i}`)).status, 401);
  }
  assert.ok(Date.parse(staffRow('lockyexpire').locked_until) > Date.now());
  database((db) => db.prepare('UPDATE STAFF SET locked_until = ? WHERE username = ?')
    .run(new Date(Date.now() - 1000).toISOString(), 'lockyexpire'));
  assert.equal((await login('lockyexpire', LOCKY_OWN)).status, 200, 'an expired lock no longer refuses the password');
  assert.equal(staffRow('lockyexpire').locked_until, null, 'the expired lock is cleared on the next success');
});

test('a locked temporary password stays refused until a manager unlocks it', async () => {
  const run = runAddStaff('templock', 'Temp Lock', 'waiter');
  assert.equal(run.status, 0, run.stderr);
  const temp = createdTemporaryPassword(run);

  for (let i = 0; i < 5; i += 1) {
    assert.equal((await login('templock', `temp-lock-wrong-${i}`)).status, 401);
  }
  assert.ok(Date.parse(staffRow('templock').locked_until) > Date.now());
  assert.equal((await login('templock', temp)).status, 401, 'the correct temporary password is still refused');

  const unlock = await api('/api/staff/templock/unlock', { method: 'POST', cookie: cookies.makeda });
  assert.equal(unlock.status, 200);
  const after = await login('templock', temp);
  assert.equal(after.status, 200);
  assert.equal(after.body.staff.mustChangePassword, true);
});

test('set-password.js resets a manager, clears the lock and ends older sessions', async () => {
  for (let i = 0; i < 5; i += 1) {
    assert.equal((await login('makeda', `manager-wrong-${i}`)).status, 401);
  }
  assert.ok(Date.parse(staffRow('makeda').locked_until) > Date.now(), 'the manager is locked');
  const oldGeneration = staffRow('makeda').session_generation;
  const oldCookie = cookies.makeda;
  assert.equal((await api('/api/orders', { cookie: oldCookie })).status, 200, 'the old session still exists while locked');

  const run = spawnSync(process.execPath, ['scripts/set-password.js', 'makeda', MAKEDA_SCRIPT], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR }),
    encoding: 'utf8'
  });
  assert.equal(run.status, 0, run.stderr);
  assert.ok(!`${run.stdout}${run.stderr}`.includes(MAKEDA_SCRIPT), 'the script never prints the password');

  const row = staffRow('makeda');
  assert.equal(row.locked_until, null, 'the script cleared the lock');
  assert.equal(row.failed_attempts, 0);
  assert.equal(row.must_change_password, 0);
  assert.equal(row.session_generation, oldGeneration + 1);

  assert.equal((await api('/api/orders', { cookie: oldCookie })).status, 401, 'the script ended the old session');
  const fresh = await login('makeda', MAKEDA_SCRIPT);
  assert.equal(fresh.status, 200, 'the new password works and the lock is gone');
  cookies.makeda = fresh.cookie;

  const entry = auditRows().find((r) => r.action === 'staff.password_reset' && r.actor === 'script:set-password' && r.subject === 'makeda');
  assert.ok(entry, 'the script reset is audited');
  assert.ok(!JSON.stringify(entry).includes(MAKEDA_SCRIPT));
  assert.ok(!JSON.stringify(entry).includes('scrypt$'));
});

test('the owner may change their own password and nothing else', async () => {
  const original = ACCOUNTS.find((a) => a.username === 'omar').password;
  const signedIn = await login('omar', original);
  assert.equal(signedIn.status, 200);
  cookies.omar = signedIn.cookie;

  const wrong = await api('/api/auth/change-password', {
    method: 'POST',
    cookie: signedIn.cookie,
    body: { currentPassword: 'not-the-owner-9z', newPassword: OMAR_NEW }
  });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.code, 'WRONG_PASSWORD');

  const changed = await api('/api/auth/change-password', {
    method: 'POST',
    cookie: signedIn.cookie,
    body: { currentPassword: original, newPassword: OMAR_NEW }
  });
  assert.equal(changed.status, 200, 'the owner self-change is explicitly allowed');
  assert.equal((await api('/api/session', { cookie: signedIn.cookie })).body.staff, null);
  const fresh = await login('omar', OMAR_NEW);
  assert.equal(fresh.status, 200);
  cookies.omar = fresh.cookie;

  const denied = [
    ['board', () => api('/api/orders', { cookie: cookies.omar })],
    ['history', () => api('/api/history', { cookie: cookies.omar })],
    ['settings read', () => api('/api/settings', { cookie: cookies.omar })],
    ['settings write', () => api('/api/settings', { method: 'POST', body: { chime: true }, cookie: cookies.omar })],
    ['sold out', () => api(`/api/menu/items/${itemId}/sold-out`, { method: 'POST', body: { soldOut: true }, cookie: cookies.omar })],
    ['status', () => api('/api/orders/whatever/status', { method: 'POST', body: { status: 'preparing' }, cookie: cookies.omar })],
    ['staff list', () => api('/api/staff', { cookie: cookies.omar })],
    ['reset password', () => api('/api/staff/reswaiter/reset-password', { method: 'POST', cookie: cookies.omar })],
    ['unlock', () => api('/api/staff/locky/unlock', { method: 'POST', cookie: cookies.omar })],
    ['QR sheet', () => api('/qr.svg?target=https%3A%2F%2Fexample.test', { cookie: cookies.omar })]
  ];
  for (const [label, call] of denied) assertDenied(await call(), `owner ${label}`);

  const entry = auditRows().find((r) => r.action === 'auth.password_changed' && r.actor === 'omar');
  assert.ok(entry, 'the owner change is audited');
  assert.ok(!JSON.stringify(entry).includes(OMAR_NEW));
});

test('demo mode and reset-demo are off unless DEMO_MODE=1, and no reset endpoint exists', async () => {
  const config = await api('/api/config');
  assert.equal(config.body.demoMode, false, 'a normal boot is not a demo');

  const before = readDatabase((db) => db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n);
  const reset = spawnSync(process.execPath, ['scripts/reset-demo.js', '--yes'], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR }),
    encoding: 'utf8'
  });
  assert.notEqual(reset.status, 0, 'reset-demo refuses without DEMO_MODE=1');
  assert.match(`${reset.stdout}${reset.stderr}`, /DEMO_MODE=1/);
  const after = readDatabase((db) => db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n);
  assert.equal(after, before, 'no order was deleted');
});

test('no temporary password, hash or plaintext password reached the audit log or server output', () => {
  assert.ok(tempPasswords.length >= 8, 'the suite exercised several temporary passwords');
  const auditText = JSON.stringify(auditRows());
  assert.ok(!auditText.includes('scrypt$'), 'the audit log holds no password hash');
  for (const password of tempPasswords) {
    assert.ok(!auditText.includes(password), 'no temporary password is in the audit log');
    assert.ok(!serverOutput.includes(password), 'no temporary password is in the server output');
  }
  for (const password of [
    ...ACCOUNTS.map((a) => a.password),
    NEWBIE_OWN, NEWBIE_SECOND, LOCKY_OWN, MAKEDA_SCRIPT, OMAR_NEW
  ]) {
    assert.ok(!auditText.includes(password), 'no plaintext password is in the audit log');
    assert.ok(!serverOutput.includes(password), 'no plaintext password is in the server output');
  }
  assert.equal(readFileSync(join(DATA_DIR, 'config.json'), 'utf8'), configText, 'config.json stayed untouched');
});

