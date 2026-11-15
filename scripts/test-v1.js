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
  const res = await fetch(`${base()}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const parsed = await res.json().catch(() => ({}));
  const setCookie = res.headers.get('set-cookie') ?? '';
  return {
    status: res.status,
    body: parsed,
    cookie: setCookie ? setCookie.split(';')[0] : ''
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
