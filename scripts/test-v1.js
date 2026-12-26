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
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  utimesSync, writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { dataDirEditProblem, PRICE_MAX, PRICE_MIN, snapshotMenu, writeMenuAtomic } from '../src/menu-store.js';
import {
  MENU_PHOTO_DIR, PHOTO_CARD, PHOTO_LARGE, PHOTO_MAX_BYTES, validatePhotoPayload
} from '../src/menu-photos.js';
import { encodeQR, qrToSVG } from '../src/qr.js';
import { cardTarget } from '../public/assets/js/qr-links.js';
import * as menuPhoto from '../public/assets/js/menu-photo.js';
import * as passwordReveal from '../public/assets/js/password-reveal.js';
import {
  createdClock, deliveredClock, deliveredDate, elapsed, fulfilment,
  historyEventAt, historyEventDate, historyEventClock, voidedClock
} from '../public/assets/js/i18n.js';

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

/*
 * The confirmed role-by-transition matrix. The acceptance test and the
 * session-contract test share this one list, so the moves the board is told
 * about cannot drift from the moves the server accepts.
 */
const ROLE_MOVES = {
  waiter: ['ready>delivered'],
  kitchen: ['new>preparing', 'preparing>ready'],
  manager: [
    'new>preparing', 'preparing>ready', 'ready>delivered',
    'preparing>new', 'ready>preparing', 'delivered>ready'
  ],
  owner: []
};

let server = null;
let port = 0;
let serverOutput = '';
let tableId = '';
let tableLabel = '';
let secondTableId = '';
let roomId = '';
let itemId = '';
let otherItemId = '';
let itemPrice = 0;
let noteLimit = 180;
let currencyCode = '';
let brandNameEn = '';
let staffTableOrderId = '';
let configText = '';
let menuOriginalImage = null;
let menuOldOrderId = '';
let menuNewOrderId = '';
let menuTargetPrice = 0;
let menuPersistPrice = 0;
let menuPhotoUrl = '';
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

function runTrial(peoplePath, dataDir, extraArgs = []) {
  return spawnSync(process.execPath, ['scripts/trial-setup.js', peoplePath, ...extraArgs], {
    cwd: ROOT,
    env: cleanEnv(dataDir === undefined ? {} : { DATA_DIR: dataDir }),
    encoding: 'utf8'
  });
}

function runScript(args, env = {}) {
  return spawnSync(process.execPath, args, {
    cwd: ROOT,
    env: cleanEnv(env),
    encoding: 'utf8'
  });
}

/** A valid orders database with the production schema and no orders. */
function createEmptyBackup(dir) {
  mkdirSync(dir, { recursive: true });
  const scratch = mkdtempSync(join(TEMP_ROOT, 'empty-backup-scratch-'));
  const script = `
    import { db } from './src/db.js';
    db.prepare('VACUUM INTO ?').run(process.argv[1]);
    db.close();
  `;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script, join(dir, 'orders.db')], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR: scratch }),
    encoding: 'utf8'
  });
  assert.equal(run.status, 0, run.stderr);
}

/** A live folder that has a readable orders database with zero orders. */
function createEmptyLiveDb(dir) {
  mkdirSync(dir, { recursive: true });
  const script = "import { db } from './src/db.js'; db.close();";
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR: dir }),
    encoding: 'utf8'
  });
  assert.equal(run.status, 0, run.stderr);
}

function nightlyDirectories(root) {
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^data-backup-\d{8}-\d{6}-nightly$/.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

function makeMarkedNightly(root, name, mtimeMs = null) {
  const full = join(root, name);
  mkdirSync(full, { recursive: true });
  writeFileSync(join(full, '.nightly-backup.json'), '{"kind":"classic-cafe-nightly-backup"}\n');
  if (mtimeMs !== null) {
    const at = new Date(mtimeMs);
    utimesSync(full, at, at);
  }
  return full;
}

function fileSha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** Relative directory and file-checksum snapshot for the optional backup trees. */
function treeSnapshot(root) {
  if (!existsSync(root)) return null;
  const directories = [];
  const files = {};
  const walk = (absolute, prefix) => {
    for (const entry of readdirSync(absolute, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        directories.push(rel);
        walk(join(absolute, entry.name), rel);
      } else if (entry.isFile()) {
        files[rel] = fileSha256(join(absolute, entry.name));
      }
    }
  };
  walk(root, '');
  directories.sort();
  return { directories, files };
}

const BACKUP_CARD_PHOTO = 'menu-1-v1700000000000-a1b2c3d4.webp';
const BACKUP_LARGE_PHOTO = 'menu-1-v1700000000000-a1b2c3d4-lg.webp';
const BACKUP_NESTED_PHOTO = 'archive/old-card-01234567.webp';

function backupMenuFixture(photoName) {
  const strings = (value) => ({ en: value, am: value, om: value, so: value });
  return {
    categories: [{ id: 'c1', order: 1, name: strings('Test') }],
    items: [{
      id: 1,
      category: 'c1',
      name: strings('Test Dish'),
      description: strings('Test dish'),
      price: 100,
      ...(photoName ? { photo: `/menu-photo/${photoName}` } : {})
    }]
  };
}

/**
 * An isolated venue folder for backup/restore tests. It never touches data/:
 * config comes from the committed example, and the database, menu, photos,
 * version snapshots and session secret are all created inside `dir`.
 */
function makeBackupFixture(dir, { photos = true, versions = true, photoRef = true } = {}) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'), readFileSync(join(ROOT, 'data', 'config.example.json')));
  const menu = backupMenuFixture(photos && photoRef ? BACKUP_CARD_PHOTO : null);
  writeFileSync(join(dir, 'menu.json'), `${JSON.stringify(menu, null, 2)}\n`);
  writeFileSync(join(dir, '.session-secret'), 'test-session-secret-never-backed-up\n');

  if (photos) {
    mkdirSync(join(dir, 'menu-photos', 'archive'), { recursive: true });
    writeFileSync(
      join(dir, 'menu-photos', BACKUP_CARD_PHOTO),
      webpFixture(PHOTO_CARD.width, PHOTO_CARD.height, 128)
    );
    writeFileSync(
      join(dir, 'menu-photos', BACKUP_LARGE_PHOTO),
      webpFixture(PHOTO_LARGE.width, PHOTO_LARGE.height, 256)
    );
    writeFileSync(
      join(dir, 'menu-photos', BACKUP_NESTED_PHOTO),
      webpFixture(PHOTO_CARD.width, PHOTO_CARD.height, 192)
    );
  }
  if (versions) {
    mkdirSync(join(dir, 'menu-versions', 'archive'), { recursive: true });
    writeFileSync(
      join(dir, 'menu-versions', 'menu-20261125T100000Z-aaaaaaaa.json'),
      `${JSON.stringify({ ...menu, snapshot: 1 }, null, 2)}\n`
    );
    writeFileSync(
      join(dir, 'menu-versions', 'menu-20261125T100100Z-bbbbbbbb.json'),
      `${JSON.stringify({ ...menu, snapshot: 2 }, null, 2)}\n`
    );
    writeFileSync(
      join(dir, 'menu-versions', 'archive', 'menu-old.json'),
      `${JSON.stringify({ ...menu, snapshot: 'old' }, null, 2)}\n`
    );
  }

  const script = `
    import { db, seed, checkpointWAL } from './src/db.js';
    seed({ quiet: true });
    const now = '2026-11-25T10:00:00.000Z';
    db.prepare(
      "INSERT INTO ORDERS (id, table_or_room, order_type, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run('CC-0001', 'T1', 'table', 'new', now, now);
    db.prepare(
      "INSERT INTO ORDER_ITEMS (order_id, menu_item_id, quantity, unit_price) VALUES (?, ?, ?, ?)"
    ).run('CC-0001', 1, 1, 100);
    checkpointWAL();
    db.close();
  `;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR: dir }),
    encoding: 'utf8'
  });
  assert.equal(run.status, 0, run.stderr);
  return dir;
}

function readBackupDb(file, work) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return work(db);
  } finally {
    db.close();
  }
}

function backupFolders(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('data-backup-'))
    .map((entry) => entry.name);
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
    'BACKUP_ROOT', 'BACKUP_COPY_DIR', 'TRUST_PROXY', 'ORDER_LIMIT_MAX', 'ORDER_LIMIT_WINDOW_MIN',
    'PUBLIC_MENU_LIMIT_MAX', 'PUBLIC_MENU_LIMIT_WINDOW_MIN'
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

async function startServer() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: cleanEnv({ HOST: '127.0.0.1', PORT: String(port), DATA_DIR }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout.on('data', (chunk) => { serverOutput += chunk; });
  server.stderr.on('data', (chunk) => { serverOutput += chunk; });
  await waitForServer(server);
}

/** Stop and start on the same DATA_DIR, on a fresh port. Sessions stay valid. */
async function restartServer() {
  await stopServer(server);
  port = await freePort();
  await startServer();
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

/**
 * A staff order used only as a fixture for the board/status tests.
 *
 * Slice 3A turns the guest endpoint off, so a fixture is created the only way a
 * V1 order can be created: by a signed-in manager through the staff endpoint.
 */
async function createFixtureOrder() {
  const result = await createStaffOrder(cookies.makeda);
  assert.equal(result.status, 201, `fixture order was created: ${JSON.stringify(result.body)}`);
  return result.body.order.id;
}

/**
 * The legacy guest order. Used only by the test that switches the temporary
 * config's `service.customerOrdering` to true on purpose, to prove the old path
 * still exists behind the flag. It is never a normal fixture in 3A.
 */
async function createLegacyGuestOrder() {
  const result = await api('/api/orders', {
    method: 'POST',
    body: {
      location: tableId,
      items: [{ menu_item_id: itemId, quantity: 1 }],
      lang: 'en'
    }
  });
  assert.equal(result.status, 201, `legacy guest order was created: ${JSON.stringify(result.body)}`);
  return result.body.order.id;
}

async function createStaffOrder(cookie, {
  type = 'table',
  location = tableId,
  items = [{ id: itemId, quantity: 1 }],
  note = ''
} = {}) {
  const body = { type, items, note };
  if (type === 'table') body.location = location;
  return api('/api/staff/orders', { method: 'POST', cookie, body });
}

/**
 * A WebP header of the requested canvas, with no image library involved.
 *
 * The server validates the RIFF/WEBP signature and the canvas in the header,
 * exactly as the shipped lint does. These tests drive that contract; the real
 * browser encoder is exercised by the 6B phone check.
 */
function webpFixture(width, height, size = 128) {
  const buf = Buffer.alloc(Math.max(size, 32));
  buf.write('RIFF', 0, 'latin1');
  buf.writeUInt32LE(Math.max(0, buf.length - 8), 4);
  buf.write('WEBP', 8, 'latin1');
  buf.write('VP8X', 12, 'latin1');
  buf.writeUInt32LE(10, 16);
  const w = width - 1;
  const h = height - 1;
  buf[24] = w & 0xff;
  buf[25] = (w >> 8) & 0xff;
  buf[26] = (w >> 16) & 0xff;
  buf[27] = h & 0xff;
  buf[28] = (h >> 8) & 0xff;
  buf[29] = (h >> 16) & 0xff;
  return buf;
}

function photoPayload({
  card = PHOTO_CARD,
  large = PHOTO_LARGE,
  cardSize = 128,
  largeSize = 256
} = {}) {
  return {
    card: webpFixture(card.width, card.height, cardSize).toString('base64'),
    large: webpFixture(large.width, large.height, largeSize).toString('base64')
  };
}

function menuEdit(cookie, body, id = itemId) {
  return api(`/api/menu/items/${id}`, { method: 'PATCH', cookie, body });
}

function setAvailability(cookie, state, id = itemId) {
  return api(`/api/menu/items/${id}/availability`, {
    method: 'POST', body: { state }, cookie
  });
}

async function menuItem(id = itemId) {
  const menu = await api('/api/menu');
  assert.equal(menu.status, 200);
  return menu.body.items.find((item) => item.id === id);
}

function menuFileItem(dir, id = itemId) {
  const file = JSON.parse(readFileSync(join(dir, 'menu.json'), 'utf8'));
  return file.items.find((item) => Number(item.id) === id);
}

async function rawGet(path) {
  const res = await fetch(`${base()}${path}`, { headers: { connection: 'close' } });
  return {
    status: res.status,
    headers: res.headers,
    body: Buffer.from(await res.arrayBuffer())
  };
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
  await startServer();

  const menu = await api('/api/menu');
  assert.equal(menu.status, 200);
  const item = menu.body.items.find((entry) => entry.available !== false);
  assert.ok(item, 'the seeded menu has an orderable dish');
  itemId = item.id;
  itemPrice = item.price;
  menuOriginalImage = item.image_url ?? null;
  otherItemId = menu.body.items.find((entry) => entry.available !== false && entry.id !== itemId)?.id ?? itemId;

  const config = await api('/api/config');
  tableId = config.body.locations.tables[0].id;
  tableLabel = config.body.locations.tables[0].label;
  secondTableId = config.body.locations.tables[1]?.id ?? tableId;
  roomId = config.body.locations.rooms?.[0]?.id ?? '';
  noteLimit = config.body.service.noteCharacterLimit;
  currencyCode = config.body.currency.code;
  brandNameEn = config.body.brand.name.en;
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

/* --------------------------------------------------------------- QR cards */

test('a printed card encodes the public query form, not the staff /t/ route', () => {
  const base = 'https://classic-cafe-menu.synctect.com';
  assert.equal(cardTarget(base, { id: 'T6', kind: 'table' }), `${base}/?t=T6`);
  assert.equal(
    cardTarget(`${base}/`, { id: 'T6', kind: 'table' }),
    `${base}/?t=T6`,
    'a trailing slash is removed rather than doubled'
  );
  assert.equal(cardTarget(base, { id: '201', kind: 'room' }), `${base}/?room=201`);
  assert.equal(cardTarget('', { id: 'T6', kind: 'table' }), '');
  assert.equal(cardTarget(base, { id: '', kind: 'table' }), '');

  const target = cardTarget(base, { id: 'T6', kind: 'table' });
  const { size } = encodeQR(target);
  const svg = qrToSVG(target, { margin: 0 });
  assert.match(svg, /shape-rendering="crispEdges"/, 'the SVG keeps crisp module edges');
  assert.ok(
    svg.includes(`width="${(size + 8) * 8}"`),
    'the default scale includes a quiet zone of four modules on each side'
  );
  assert.ok(
    svg.includes(`viewBox="0 0 ${(size + 8) * 8} ${(size + 8) * 8}"`),
    'the viewBox includes the same quiet zone'
  );
  assert.ok(!svg.includes('<image'), 'the code is vector, not a bitmap');
});

test('both QR sheets build the same public URL and print six cards on A4', () => {
  const printJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'print.js'), 'utf8');
  const staffJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'staff.js'), 'utf8');

  for (const [label, js] of [['print.js', printJs], ['staff.js', staffJs]]) {
    assert.match(js, /from '\.\/qr-links\.js'/, `${label} imports the shared card builder`);
    assert.match(js, /cardTarget\(/, `${label} builds its card through cardTarget`);
    assert.ok(!js.includes('/t/${loc.id}'), `${label} does not build the staff /t/ route`);
  }

  assert.ok(
    !/class="qcard__qr"[^>]*loading="lazy"/.test(printJs),
    'print.js loads every code before printing'
  );
  assert.ok(
    !/class="codes__qr"[^>]*loading="lazy"/.test(staffJs),
    'staff.js loads every code before printing'
  );

  assert.match(printJs, /config\.qr\?\.baseUrl/, 'the public base still comes from config');
  assert.ok(!printJs.includes('location.origin'), 'a card is never built from the serving host');

  const printCss = readFileSync(join(ROOT, 'public', 'assets', 'css', 'print.css'), 'utf8');
  const printBlock = printCss.slice(printCss.indexOf('@media print'));
  assert.match(printBlock, /@page\s*\{\s*size:\s*A4 portrait;\s*margin:\s*10mm;/);
  assert.ok(printBlock.includes('grid-template-columns: repeat(2, 1fr)'), 'two columns');
  assert.ok(printBlock.includes('break-inside: avoid'), 'cards are not split across pages');
  assert.ok(printBlock.includes('.pv__bar'), 'the toolbar is hidden on paper');
  assert.ok(printBlock.includes('.signin'), 'the sign-in screen is hidden on paper');
  assert.ok(printBlock.includes('font-size: 1.5rem'), 'the table name is large on paper');
  assert.ok(printBlock.includes('width: 38mm'), 'the code has a printable size');

  const staffCss = readFileSync(join(ROOT, 'public', 'assets', 'css', 'staff.css'), 'utf8');
  const staffPrint = staffCss.slice(staffCss.lastIndexOf('@media print'));
  assert.match(staffPrint, /@page\s*\{\s*size:\s*A4 portrait;\s*margin:\s*10mm;/);
  assert.ok(staffPrint.includes('.shead'), 'the staff header is hidden on paper');
  assert.ok(staffPrint.includes('.apptabs'), 'the tab bar is hidden on paper');
  assert.ok(staffPrint.includes('grid-template-columns: repeat(2, 1fr)'), 'two columns');
  assert.ok(staffPrint.includes('break-inside: avoid'), 'cards are not split across pages');
  assert.ok(staffPrint.includes('font-size: 1.5rem'), 'the table name is large on paper');
});

test('old /t/:id and /room/:id cards still redirect to the guest query form', async () => {
  const table = await fetch(`${base()}/t/${tableId}`, { redirect: 'manual' });
  assert.equal(table.status, 302);
  assert.equal(table.headers.get('location'), `/?t=${tableId}`);

  if (roomId) {
    const room = await fetch(`${base()}/room/${roomId}`, { redirect: 'manual' });
    assert.equal(room.status, 302);
    assert.equal(room.headers.get('location'), `/?room=${roomId}`);
  }
});

test('verify-qr decodes every table card to the exact public URL', () => {
  const people = join(TEMP_ROOT, 'trial-people-verify-qr.txt');
  writeFileSync(people, 'abdi,Abdi Bekele,waiter\n');
  const dir = join(TEMP_ROOT, 'trial-verify-qr');
  const site = 'https://classic-cafe-menu.synctect.com';

  const setup = runTrial(people, dir, ['--tables', '20', '--qr-base', site]);
  assert.equal(setup.status, 0, setup.stderr);

  for (let n = 1; n <= 20; n++) {
    assert.equal(
      cardTarget(site, { id: `T${n}`, kind: 'table' }),
      `${site}/?t=T${n}`,
      `T${n} is built as the exact public query URL`
    );
  }

  const run = spawnSync(process.execPath, ['scripts/verify-qr.js'], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR: dir }),
    encoding: 'utf8'
  });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);

  const output = `${run.stdout}${run.stderr}`;
  assert.match(
    output,
    /Verifying 20 printed code\(s\) from config\.json \(20 tables, 0 rooms\) against https:\/\/classic-cafe-menu\.synctect\.com/
  );
  for (let n = 1; n <= 20; n++) {
    assert.ok(output.includes(`card  T${n}  ok`), `T${n} decoded back to BASE/?t=T${n}`);
  }
  assert.match(output, /20 card\(s\) decoded back to the exact printed URL/);
});

test('trial-setup keeps the cafe hours at 7:00 AM to 10:00 PM', () => {
  const people = join(TEMP_ROOT, 'trial-people-hours.txt');
  writeFileSync(people, 'abdi,Abdi Bekele,waiter\n');
  const dir = join(TEMP_ROOT, 'trial-hours');
  const site = 'https://classic-cafe-menu.synctect.com';

  const run = runTrial(people, dir, ['--tables', '20', '--qr-base', site]);
  assert.equal(run.status, 0, run.stderr);

  const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  for (const lang of ['en', 'am', 'af', 'so']) {
    assert.equal(
      config.brand.hours[lang],
      '7:00 AM - 10:00 PM',
      `brand.hours.${lang} keeps the cafe's opening hours`
    );
  }
  assert.ok(!JSON.stringify(config.brand).includes('8:00 AM'), 'no old hours survive in the generated config');

  const menuText = readFileSync(join(dir, 'menu.json'), 'utf8');
  assert.ok(!menuText.includes('8:00 AM'), 'the generated menu carries no old hours line');
  assert.ok(!menuText.includes('10:00 PM'), 'the generated menu carries no hours line at all');
});

test('the Classic Cafe trial pack hides the guest footer DEMO line', () => {
  const pack = JSON.parse(readFileSync(join(ROOT, 'demo', 'classic-cafe', 'config.json'), 'utf8'));
  assert.equal(
    pack.copy.guest.demoNote,
    '',
    'the trial pack leaves copy.guest.demoNote empty, so the footer omits it'
  );

  const guestJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'guest.js'), 'utf8');
  assert.match(guestJs, /const demo = i18n\.t\('guest\.demoNote'\);/);
  assert.match(guestJs, /\$\{demo \?/);

  const preview = join(TEMP_ROOT, 'trial-demo-note');
  const people = join(TEMP_ROOT, 'trial-people-demo-note.txt');
  writeFileSync(people, 'abdi,Abdi Bekele,waiter\n');
  const run = runTrial(people, preview);
  assert.equal(run.status, 0, run.stderr);
  const installed = JSON.parse(readFileSync(join(preview, 'config.json'), 'utf8'));
  assert.equal(installed.copy.guest.demoNote, '', 'a new trial folder installs the empty footer line');
});

/* --------------------------------------------------------------------- skin */

/*
 * Phase A: the guest page wears the deployed site's header, open-now badge and
 * footer. These three tests cover the three things that were added.
 *
 * Every function is lifted out of public/assets/js/guest.js verbatim, the way
 * scripts/e2e.js lifts the DOM helpers, so a test cannot pass against a copy of
 * the logic that the browser no longer runs.
 */
const GUEST_JS = readFileSync(join(ROOT, 'public', 'assets', 'js', 'guest.js'), 'utf8');
const GUEST_HTML = readFileSync(join(ROOT, 'public', 'index.html'), 'utf8');

function liftGuest(name, closure = {}) {
  const body = GUEST_JS.match(
    new RegExp(`function ${name}\\([\\s\\S]*?\\)\\s*\\{[\\s\\S]*?\\n\\}`)
  )?.[0];
  assert.ok(body, `${name}() is still in public/assets/js/guest.js`);
  const names = Object.keys(closure);
  return new Function(...names, `return (${body})`)(...names.map((key) => closure[key]));
}

const guestEscapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/* The English copy block, read from the file rather than retyped here. */
function guestSkinCopy() {
  const literal = GUEST_JS.match(/const GUEST_SKIN_COPY = (\{[\s\S]*?\});/)?.[1];
  assert.ok(literal, 'GUEST_SKIN_COPY is still one block in guest.js');
  return new Function(`return (${literal})`)();
}

test('the guest header carries the logo and name from the venue config', () => {
  assert.match(GUEST_HTML, /id="brandMark"/, 'the header has the mark slot');
  assert.match(GUEST_HTML, /id="brandName"/, 'the header has the name slot');
  assert.match(
    GUEST_HTML,
    /<p class="welcome__open" id="openBadge" hidden><\/p>/,
    'the header has the badge slot, hidden until the venue gives readable hours'
  );

  /*
   * Both are filled from config rather than written into the page: the name
   * from brand.name, the mark from renderLogo(), which reads brand.logo.
   */
  assert.match(GUEST_JS, /\$\('brandMark'\)\.innerHTML = renderLogo\(config/);
  assert.match(GUEST_JS, /\$\('brandName'\)\.textContent = config\.brand\.name\.en/);

  const pack = JSON.parse(readFileSync(join(ROOT, 'demo', 'classic-cafe', 'config.json'), 'utf8'));
  assert.equal(pack.brand.logo.type, 'image', 'the café pack points the mark at its own artwork');

  /*
   * The restyle belongs to the guest page alone. guest.css is loaded by
   * index.html and by no other page, and no staff screen carries the badge -
   * which is what keeps this a look change rather than a staff-screen change.
   */
  for (const page of ['staff.html', 'history.html', 'print.html', 'receipt.html']) {
    const html = readFileSync(join(ROOT, 'public', page), 'utf8');
    assert.ok(!html.includes('guest.css'), `${page} does not load the guest stylesheet`);
    assert.ok(!html.includes('openBadge'), `${page} has no open-now badge`);
  }
});

test('the open-now badge reads the venue hours and fails closed', () => {
  const patternLiteral = GUEST_JS.match(/const CLOCK_PATTERN = (\/.*\/);/)?.[1];
  assert.ok(patternLiteral, 'CLOCK_PATTERN is still one literal in guest.js');
  const CLOCK_PATTERN = new Function(`return (${patternLiteral})`)();
  const copy = guestSkinCopy();

  const clockMinutes = liftGuest('clockMinutes', { CLOCK_PATTERN });
  const openHours = liftGuest('openHours', { clockMinutes });
  const isOpenAt = liftGuest('isOpenAt');
  const clockText = liftGuest('clockText');
  const openBadgeHtml = liftGuest('openBadgeHtml', {
    state: { config: null },
    escapeHtml: guestEscapeHtml,
    GUEST_SKIN_COPY: copy,
    openHours,
    isOpenAt,
    clockText
  });
  const badgeAt = (config, hhmm) => {
    const [h, m] = hhmm.split(':').map(Number);
    return openBadgeHtml(config, new Date(2026, 11, 14, h, m, 0, 0));
  };

  const hours = { brand: { openHours: { open: '07:00', close: '22:00' } } };
  assert.match(badgeAt(hours, '07:00'), /openbadge--open/, 'open at 07:00 exactly');
  assert.match(badgeAt(hours, '21:59'), /openbadge--open/, 'still open a minute before closing');
  assert.match(badgeAt(hours, '22:00'), /openbadge--closed/, 'closed at 22:00 exactly');
  assert.match(badgeAt(hours, '06:59'), /openbadge--closed/, 'closed a minute before opening');
  assert.match(badgeAt(hours, '00:00'), /openbadge--closed/, 'closed at midnight');
  assert.ok(badgeAt(hours, '12:00').includes(copy.open), 'the open badge says Open now');
  assert.ok(badgeAt(hours, '03:00').includes(copy.closed), 'the closed badge says Closed');

  /*
   * The hours are printed from the same pair that was just compared, in the
   * venue's own order, so a guest who arrives at 23:00 is told when to come back.
   */
  assert.ok(
    badgeAt(hours, '12:00').includes(`07:00${copy.hoursDash}22:00`),
    'the badge prints the venue hours beside the word'
  );
  assert.ok(
    badgeAt(hours, '23:00').includes(`07:00${copy.hoursDash}22:00`),
    'and prints the same range while closed'
  );

  /* No readable hours means no badge at all: the page never guesses at a clock. */
  assert.equal(badgeAt({ brand: {} }, '12:00'), '', 'no hours, no badge');
  assert.equal(
    badgeAt({ brand: { openHours: { open: '7:00', close: '22:00' } } }, '12:00'),
    '',
    'a 12-hour "7:00" is not silently read as 07:00'
  );
  assert.equal(
    badgeAt({ brand: { openHours: { open: '07:00', close: '07:00' } } }, '08:00'),
    '',
    'an empty span is not a venue that is always open'
  );

  /* A shift running past midnight is ordinary for a café, so it is handled. */
  const overnight = { brand: { openHours: { open: '22:00', close: '02:00' } } };
  assert.match(badgeAt(overnight, '23:30'), /openbadge--open/, 'open after midnight opening time');
  assert.match(badgeAt(overnight, '01:00'), /openbadge--open/, 'open before the early close');
  assert.match(badgeAt(overnight, '03:00'), /openbadge--closed/, 'closed after the early close');

  /*
   * The café's own pack: the pair and the sentence a guest reads have to agree,
   * or the header would say Open now beside "7:00 AM - 10:00 PM" at the wrong
   * hour.
   */
  const pack = JSON.parse(readFileSync(join(ROOT, 'demo', 'classic-cafe', 'config.json'), 'utf8'));
  assert.deepEqual(
    [pack.brand.openHours.open, pack.brand.openHours.close],
    ['07:00', '22:00'],
    'the pack keeps the café open 07:00 to 22:00'
  );
  assert.equal(pack.brand.hours.en, '7:00 AM - 10:00 PM', 'and the printed line says the same hours');

  /*
   * The template every new venue copies must not claim hours it has not been
   * given: it ships with the pair empty, so the badge is absent rather than
   * saying "Open now" on the strength of the example's own numbers.
   */
  const example = JSON.parse(readFileSync(join(ROOT, 'data', 'config.example.json'), 'utf8'));
  assert.equal(badgeAt(example, '12:00'), '', 'the example config draws no badge');
});

test('the guest footer links its social accounts and the credit address', () => {
  const copy = guestSkinCopy();
  const networksLiteral = GUEST_JS.match(/const SOCIAL_NETWORKS = (\[[\s\S]*?\n\]);/)?.[1];
  assert.ok(networksLiteral, 'SOCIAL_NETWORKS is still one list in guest.js');
  const SOCIAL_NETWORKS = new Function(`return (${networksLiteral})`)();
  const handleLiteral = GUEST_JS.match(/const HANDLE_PATTERN = (\/.*\/);/)?.[1];
  assert.ok(handleLiteral, 'HANDLE_PATTERN is still one literal in guest.js');
  const HANDLE_PATTERN = new Function(`return (${handleLiteral})`)();
  const socialLinksHtml = liftGuest('socialLinksHtml', {
    escapeHtml: guestEscapeHtml,
    SOCIAL_NETWORKS,
    HANDLE_PATTERN
  });
  const creditLinkHtml = liftGuest('creditLinkHtml', {
    escapeHtml: guestEscapeHtml,
    GUEST_SKIN_COPY: copy
  });

  const credit = creditLinkHtml('https://classic-cafe-menu.synctect.com');
  assert.match(credit, /^<a /, 'an https credit address becomes a link');
  assert.match(credit, /href="https:\/\/classic-cafe-menu\.synctect\.com"/);
  assert.match(credit, /target="_blank"/);
  assert.match(credit, /rel="noopener noreferrer"/);
  assert.ok(credit.includes(copy.creditName), 'the link still reads Synctect');

  /* Only https is followed, so a config typo cannot publish a bad href. */
  for (const unsafe of ['', 'http://synctect.com', 'javascript:alert(1)', 'https://a.test/"><script>']) {
    assert.ok(
      !creditLinkHtml(unsafe).includes('<a '),
      `"${unsafe}" stays plain text rather than becoming a link`
    );
  }

  const links = socialLinksHtml({
    instagram: '',
    facebook: '',
    tiktok: 'classiccafeandburgerzone',
    telegram: '@Classiccafe444'
  });
  assert.equal((links.match(/<a /g) ?? []).length, 2, 'only the published accounts are drawn');
  assert.ok(links.includes('href="https://tiktok.com/@classiccafeandburgerzone"'));
  assert.ok(links.includes('href="https://t.me/Classiccafe444"'), 'a leading @ is stripped');
  assert.ok(links.includes('>TikTok</a>'), 'the brand is spelled TikTok, not Tiktok');
  assert.ok(
    !socialLinksHtml({ tiktok: 'bad"handle' }).includes('<a '),
    'a handle with a quote in it is a typo, not a link'
  );

  /* And the footer the browser builds actually carries both. */
  const menuFoot = liftGuest('menuFootHtml', {
    PHONE_PLACEHOLDERS: new Set(['+251 000 000 000']),
    printablePhone: () => '',
    socialLinksHtml,
    creditLinkHtml,
    escapeHtml: guestEscapeHtml,
    GUEST_SKIN_COPY: copy,
    state: {
      i18n: { pick: (value) => value?.en ?? '', t: () => '' },
      config: {
        brand: {
          name: { en: 'Classic Café & Burger Zone' },
          address: { en: 'Meskellegna' },
          hours: { en: '7:00 AM - 10:00 PM' },
          phone: '',
          social: { tiktok: 'classiccafeandburgerzone', telegram: 'Classiccafe444' },
          creditUrl: 'https://classic-cafe-menu.synctect.com'
        }
      }
    }
  });
  const foot = menuFoot();
  assert.ok(foot.includes('menufoot__sociallink'), 'the footer draws the social links');
  assert.match(foot, /href="https:\/\/classic-cafe-menu\.synctect\.com"/, 'and the credit link');

  /* The pack carries the same values, so the live page is not a test-only shape. */
  const pack = JSON.parse(readFileSync(join(ROOT, 'demo', 'classic-cafe', 'config.json'), 'utf8'));
  assert.equal(pack.brand.creditUrl, 'https://classic-cafe-menu.synctect.com');
  assert.equal(pack.brand.social.instagram, '', 'an unpublished account stays empty');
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
  assert.equal(
    (await api('/api/menu/stock', { cookie })).status,
    200,
    'the composer needs the stock list, so a waiter may read it'
  );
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
  const orderId = await createFixtureOrder();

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
  const orderId = await createFixtureOrder();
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
  const orderId = await createFixtureOrder();
  const jump = await api(`/api/orders/${orderId}/status`, {
    method: 'POST', body: { status: 'delivered' }, cookie: cookies.makeda
  });
  assert.equal(jump.status, 409, 'New straight to Completed is not a transition');
  assert.equal(jump.body.code, 'INVALID_TRANSITION');

  assertDenied(
    await api(`/api/orders/${orderId}/status`, {
      method: 'POST', body: { status: 'preparing' }, cookie: cookies.omar
    }),
    'owner moving an order'
  );
});

/*
 * The full role-by-transition matrix.
 *
 * Every ordered pair of distinct statuses is attempted by every V1 role, and
 * every repeat of the current status by every role. A pair that is not a
 * transition is 409 INVALID_TRANSITION; a real pair the role does not own is
 * 403 FORBIDDEN; a repeat is 409 STATUS_UNCHANGED. The owner never reaches the
 * handler, so every owner attempt is 403. Every refusal must leave both the
 * order and the audit log exactly as they were.
 */
test('the full role-by-transition matrix is enforced and every refusal is inert', async () => {
  const path = ['new', 'preparing', 'ready', 'delivered'];
  const actor = {
    waiter: { username: 'winta', name: 'Winta Waiter' },
    kitchen: { username: 'kebede', name: 'Kebede Kitchen' },
    manager: { username: 'makeda', name: 'Makeda Manager' },
    owner: { username: 'omar', name: 'Omar Owner' }
  };
  const allowed = ROLE_MOVES;
  const auditName = {
    'new>preparing': 'order.status.preparing',
    'preparing>ready': 'order.status.ready',
    'ready>delivered': 'order.status.completed',
    'preparing>new': 'order.status.corrected',
    'ready>preparing': 'order.status.corrected',
    'delivered>ready': 'order.status.corrected'
  };

  const readRow = (id) => readDatabase((db) =>
    db.prepare('SELECT status, delivered_at FROM ORDERS WHERE id = ?').get(id));
  const orderAt = async (status) => {
    const id = await createFixtureOrder();
    for (const step of path.slice(1, path.indexOf(status) + 1)) {
      const moved = await api(`/api/orders/${id}/status`, {
        method: 'POST', body: { status: step }, cookie: cookies.makeda
      });
      assert.equal(moved.status, 200, `fixture ${id} reaches ${step}`);
    }
    return id;
  };
  const finishOrder = async (id) => {
    const current = readRow(id).status;
    for (const step of path.slice(path.indexOf(current) + 1)) {
      const moved = await api(`/api/orders/${id}/status`, {
        method: 'POST', body: { status: step }, cookie: cookies.makeda
      });
      assert.equal(moved.status, 200, `cleanup ${id} reaches ${step}`);
    }
  };

  for (const [role, who] of Object.entries(actor)) {
    for (const from of path) {
      for (const to of path) {
        const id = await orderAt(from);
        const before = readRow(id);
        const auditBefore = auditRows().length;
        const result = await api(`/api/orders/${id}/status`, {
          method: 'POST', body: { status: to }, cookie: cookies[who.username]
        });
        const label = `${role} ${from} -> ${to}`;
        const after = readRow(id);
        const rows = auditRows().slice(auditBefore);

        if (role === 'owner') {
          assertDenied(result, label);
          assert.equal(after.status, from, `${label}: the status did not move`);
          assert.equal(rows.length, 0, `${label}: no audit row`);
        } else if (from === to) {
          assert.equal(result.status, 409, `${label}: a repeat is 409`);
          assert.equal(result.body.code, 'STATUS_UNCHANGED', `${label}: STATUS_UNCHANGED`);
          assert.equal(after.status, from, `${label}: the status did not move`);
          assert.equal(rows.length, 0, `${label}: no audit row`);
        } else if (!auditName[`${from}>${to}`]) {
          assert.equal(result.status, 409, `${label}: not a transition, so 409`);
          assert.equal(result.body.code, 'INVALID_TRANSITION', `${label}: INVALID_TRANSITION`);
          assert.equal(after.status, from, `${label}: the status did not move`);
          assert.equal(rows.length, 0, `${label}: no audit row`);
        } else if (!allowed[role].includes(`${from}>${to}`)) {
          assertDenied(result, label);
          assert.equal(after.status, from, `${label}: the status did not move`);
          assert.equal(rows.length, 0, `${label}: no audit row`);
        } else {
          assert.equal(result.status, 200, `${label}: allowed`);
          assert.equal(result.body.order.status, to, `${label}: answered with ${to}`);
          assert.equal(after.status, to, `${label}: stored as ${to}`);
          assert.equal(rows.length, 1, `${label}: exactly one audit row`);
          const row = rows[0];
          assert.equal(row.action, auditName[`${from}>${to}`], `${label}: audit action`);
          assert.equal(row.actor, who.username, `${label}: audit actor`);
          assert.equal(row.actor_name, who.name, `${label}: audit actor name`);
          assert.equal(row.role, role, `${label}: audit role`);
          assert.equal(row.subject, id, `${label}: audit subject`);
          assert.deepEqual(JSON.parse(row.before_json), { from }, `${label}: audit before`);
          assert.deepEqual(JSON.parse(row.after_json), { to }, `${label}: audit after`);
          assert.ok(Number.isFinite(Date.parse(row.at)), `${label}: audit time`);
          if (to === 'delivered') {
            assert.ok(after.delivered_at, `${label}: delivered_at is stamped`);
          }
          if (from === 'delivered') {
            assert.equal(after.delivered_at, before.delivered_at,
              `${label}: a back-step keeps the first delivered_at`);
          }
        }

        await finishOrder(id);
      }
    }
  }
});

/*
 * The matrix test above proves which pairs the server accepts and refuses. This
 * test proves GET /api/session advertises exactly that same list for every V1
 * role, which is what the board builds its buttons from. Anonymous and unknown
 * roles get no moves.
 */
test('each role\'s session lists exactly the status moves the server accepts', async () => {
  const actor = {
    waiter: 'winta',
    kitchen: 'kebede',
    manager: 'makeda',
    owner: 'omar'
  };
  for (const [role, username] of Object.entries(actor)) {
    const session = await api('/api/session', { cookie: cookies[username] });
    assert.equal(session.status, 200, `${role}: the session reads`);
    assert.ok(Array.isArray(session.body.allowedMoves), `${role}: allowedMoves is a list`);
    assert.deepEqual(
      session.body.allowedMoves.map((move) => `${move.from}>${move.to}`),
      ROLE_MOVES[role],
      `${role}: the session lists exactly the accepted moves`
    );
  }
  assert.deepEqual((await api('/api/session')).body.allowedMoves, [],
    'anonymous: no moves are listed');
  assert.deepEqual((await api('/api/session', { cookie: cookies.bekele })).body.allowedMoves, [],
    'unknown role: no moves are listed');
});

test('an invalid status is 400 INVALID_STATUS, a missing order 404 NOT_FOUND, and neither writes', async () => {
  const id = await createFixtureOrder();
  const before = auditRows().length;
  for (const body of [{ status: '' }, { status: 'eaten' }, { status: 'Delivered' }, {}, { status: 4 }]) {
    const result = await api(`/api/orders/${id}/status`, {
      method: 'POST', body, cookie: cookies.winta
    });
    assert.equal(result.status, 400, `${JSON.stringify(body)} is refused as bad input`);
    assert.equal(result.body.code, 'INVALID_STATUS', `${JSON.stringify(body)} carries INVALID_STATUS`);
  }
  assert.equal(auditRows().length, before, 'no refused input wrote an audit row');
  assert.equal(
    readDatabase((db) => db.prepare('SELECT status FROM ORDERS WHERE id = ?').get(id)).status,
    'new',
    'no refused input moved the order'
  );

  const missing = await api('/api/orders/GH-9999/status', {
    method: 'POST', body: { status: 'preparing' }, cookie: cookies.makeda
  });
  assert.equal(missing.status, 404, 'an unknown order is 404');
  assert.equal(missing.body.code, 'NOT_FOUND');

  assertDenied(
    await api(`/api/orders/${id}/status`, {
      method: 'POST', body: { status: 'eaten' }, cookie: cookies.omar
    }),
    'owner sending an invalid status'
  );

  // Leave nothing open.
  for (const step of ['preparing', 'ready', 'delivered']) {
    assert.equal((await api(`/api/orders/${id}/status`, {
      method: 'POST', body: { status: step }, cookie: cookies.makeda
    })).status, 200);
  }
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

  const fixture = await createFixtureOrder();
  assertDenied(
    await api(`/api/orders/${fixture}/status`, {
      method: 'POST', body: { status: 'preparing' }, cookie
    }),
    'unknown role moving an order'
  );
  for (const step of ['preparing', 'ready', 'delivered']) {
    assert.equal((await api(`/api/orders/${fixture}/status`, {
      method: 'POST', body: { status: step }, cookie: cookies.makeda
    })).status, 200);
  }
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

test('add-staff prints a sign-in card and warns when the username is not the first name', () => {
  const run = runAddStaff('abdi', 'Dereje Bekele', 'waiter');
  assert.equal(run.status, 0, run.stderr);
  const output = `${run.stdout}${run.stderr}`;

  const card = output.match(
    /^  Sign in with username abdi\. Screen name: Dereje Bekele\. Role: waiter\. Temporary password: (\S+) \(shown once; expires in 7 days or when the person sets their own\)$/m
  );
  assert.ok(card, 'the card names the username, screen name, role and temporary password');
  assert.equal(output.split('Sign in with username').length - 1, 1, 'the card is printed once');
  assert.ok(
    output.includes('Warning: Tell the person to sign in with abdi, not dereje.'),
    'the card tells the person which username to use'
  );

  const temporaryPassword = card[1];
  assertTempPasswordShape(temporaryPassword, 'the card password');
  tempPasswords.push(temporaryPassword);

  const row = staffRow('abdi');
  assert.ok(row, 'the account exists');
  assert.equal(row.name, 'Dereje Bekele');
  assert.equal(row.role, 'waiter');
  assert.ok(!row.password_hash.includes(temporaryPassword), 'the card password is only a hash in the database');
});

test('add-staff refuses placeholder and unsafe usernames before writing', () => {
  const cases = [
    ['USERNAME', 'A Person', /placeholder/],
    ['FULL NAME', 'A Person', /placeholder/],
    ['full name', 'A Person', /placeholder/],
    ['Abdi', 'Abdi Bekele', /not safe as a username/],
    ['abdi bekele', 'Abdi Bekele', /not safe as a username/],
    ['Abdi.Bekele', 'Abdi Bekele', /not safe as a username/]
  ];

  for (const [username, name, message] of cases) {
    const run = runAddStaff(username, name, 'waiter');
    assert.notEqual(run.status, 0, `"${username}" is refused`);
    assert.match(`${run.stdout}${run.stderr}`, message, `"${username}" gets a clear message`);
    assert.equal(staffRow(username), undefined, `"${username}" was not written`);
  }

  const capitals = runAddStaff('Abdi', 'Abdi Bekele', 'waiter');
  assert.match(`${capitals.stdout}${capitals.stderr}`, /no spaces and no capital letters/);
});

test('add-staff does not warn when the username is the lowercase first word', () => {
  const run = runAddStaff('dereje', 'Dereje Bekele', 'waiter');
  assert.equal(run.status, 0, run.stderr);
  assert.ok(
    !`${run.stdout}${run.stderr}`.includes('Tell the person to sign in with'),
    'a matching username produces no warning'
  );
  const temporaryPassword = createdTemporaryPassword(run);
  assert.ok(temporaryPassword, 'the card still carries the temporary password');
  assertTempPasswordShape(temporaryPassword, 'the matching-name password');
});

test('the display-name warning names the real username first, in both scripts', () => {
  const expected = 'Warning: Tell the person to sign in with testmanager, not test.';
  const backwards = 'sign in with test, not testmanager';

  const addStaff = runAddStaff('testmanager', 'Test Manager', 'manager');
  assert.equal(addStaff.status, 0, addStaff.stderr);
  const addStaffOutput = `${addStaff.stdout}${addStaff.stderr}`;
  assert.ok(addStaffOutput.includes(expected), 'add-staff names testmanager, the username that works');
  assert.ok(!addStaffOutput.includes(backwards), 'add-staff never sends the person to the display name');
  assertTempPasswordShape(createdTemporaryPassword(addStaff), 'the add-staff warning password');

  const dir = join(TEMP_ROOT, 'trial-warning');
  const people = join(TEMP_ROOT, 'trial-people-warning.txt');
  writeFileSync(people, 'testmanager,Test Manager,manager\n');
  const trial = runTrial(people, dir);
  assert.equal(trial.status, 0, trial.stderr);
  const trialOutput = `${trial.stdout}${trial.stderr}`;
  assert.ok(trialOutput.includes(expected), 'trial-setup names testmanager, the username that works');
  assert.ok(!trialOutput.includes(backwards), 'trial-setup never sends the person to the display name');
  assertTempPasswordShape(createdTemporaryPassword(trial), 'the trial-setup warning password');
});

test('trial-setup refuses unset, in-repo, unmarked and non-folder DATA_DIR values', () => {
  const people = join(TEMP_ROOT, 'trial-people-refusals.txt');
  writeFileSync(people, 'abdi,Abdi Bekele,waiter\n');

  const unset = runTrial(people, undefined);
  assert.notEqual(unset.status, 0, 'refuses when DATA_DIR is not set');
  assert.match(`${unset.stdout}${unset.stderr}`, /DATA_DIR is not set/);

  const inside = join(ROOT, `trial-inside-repo-${process.pid}`);
  const inRepo = runTrial(people, inside);
  assert.notEqual(inRepo.status, 0, 'refuses a folder inside the repository');
  assert.match(`${inRepo.stdout}${inRepo.stderr}`, /inside the repository/);
  assert.equal(existsSync(inside), false, 'the refused in-repo folder was not created');

  const unmarked = join(TEMP_ROOT, 'trial-unmarked');
  mkdirSync(unmarked, { recursive: true });
  writeFileSync(join(unmarked, 'keep.txt'), 'keep me\n');
  const unmarkedRun = runTrial(people, unmarked);
  assert.notEqual(unmarkedRun.status, 0, 'refuses a non-empty folder without a marker');
  assert.match(`${unmarkedRun.stdout}${unmarkedRun.stderr}`, /no trial marker/);
  assert.deepEqual(readdirSync(unmarked), ['keep.txt'], 'the unmarked folder is untouched');

  const foreignMarker = join(TEMP_ROOT, 'trial-foreign-marker');
  mkdirSync(foreignMarker, { recursive: true });
  writeFileSync(join(foreignMarker, '.classic-cafe-trial.json'), '{"kind":"something-else"}\n');
  const foreign = runTrial(people, foreignMarker);
  assert.notEqual(foreign.status, 0, 'refuses a marker this script did not write');
  assert.match(`${foreign.stdout}${foreign.stderr}`, /did not write/);

  const dataFile = join(TEMP_ROOT, 'trial-data-is-a-file');
  writeFileSync(dataFile, 'not a folder\n');
  const notFolder = runTrial(people, dataFile);
  assert.notEqual(notFolder.status, 0, 'refuses a DATA_DIR that is a file');
  assert.match(`${notFolder.stdout}${notFolder.stderr}`, /file, not a folder/);
});

test('trial-setup refuses a missing, in-repo or malformed people file before creating the folder', () => {
  const missingDir = join(TEMP_ROOT, 'trial-missing-people');
  const missing = runTrial(join(TEMP_ROOT, 'no-such-people-file.txt'), missingDir);
  assert.notEqual(missing.status, 0, 'refuses a missing people file');
  assert.match(`${missing.stdout}${missing.stderr}`, /No people file there/);
  assert.equal(existsSync(missingDir), false, 'a missing people file creates nothing');

  const insideDir = join(TEMP_ROOT, 'trial-inside-people');
  const inside = runTrial(join(ROOT, 'package.json'), insideDir);
  assert.notEqual(inside.status, 0, 'refuses a people file inside the repository');
  assert.match(`${inside.stdout}${inside.stderr}`, /people file is inside the repository/);
  assert.equal(existsSync(insideDir), false, 'an in-repo people file creates nothing');

  const cases = [
    ['missing-field', 'abdi,Abdi Bekele\n', /expected username,Display Name,role/],
    ['comma-name', 'abdi,Abdi, Bekele,waiter\n', /expected username,Display Name,role/],
    ['placeholder', 'USERNAME,Abdi Bekele,waiter\n', /placeholder/],
    ['capital', 'Abdi,Abdi Bekele,waiter\n', /not safe as a username/],
    ['space', 'abdi bekele,Abdi Bekele,waiter\n', /not safe as a username/],
    ['role', 'abdi,Abdi Bekele,cashier\n', /not a role this build knows/],
    ['duplicate', 'abdi,Abdi Bekele,waiter\nabdi,Abdi Bekele,waiter\n', /listed twice/]
  ];

  for (const [label, content, message] of cases) {
    const file = join(TEMP_ROOT, `trial-people-${label}.txt`);
    writeFileSync(file, content);
    const dir = join(TEMP_ROOT, `trial-bad-${label}`);
    const run = runTrial(file, dir);
    assert.notEqual(run.status, 0, `${label}: refused`);
    assert.match(`${run.stdout}${run.stderr}`, message, `${label}: clear message`);
    assert.equal(existsSync(dir), false, `${label}: nothing was created`);
  }
});

test('trial-setup installs the Classic Café pack, prints cards once and only adds missing accounts', () => {
  const liveMenu = readFileSync(join(ROOT, 'data', 'menu.json'));
  const liveConfigPath = join(ROOT, 'data', 'config.json');
  const liveConfig = existsSync(liveConfigPath) ? readFileSync(liveConfigPath) : null;

  const dir = join(TEMP_ROOT, 'trial-success');
  const firstFile = join(TEMP_ROOT, 'trial-people-first.txt');
  writeFileSync(firstFile, 'abdi,Abdi Bekele,waiter\nhana,Hana Kitchen,kitchen\n');

  const first = runTrial(firstFile, dir);
  assert.equal(first.status, 0, first.stderr);
  const cardPattern = /^  Sign in with username (\S+)\. Screen name: (.+?)\. Role: (\w+)\. Temporary password: (\S+) \(shown once; expires in 7 days or when the person sets their own\)$/gm;
  const firstCards = [...first.stdout.matchAll(cardPattern)];
  assert.equal(firstCards.length, 2, 'one card per new account');
  const byUsername = Object.fromEntries(firstCards.map((match) => [match[1], match]));
  assert.equal(byUsername.abdi[2], 'Abdi Bekele');
  assert.equal(byUsername.abdi[3], 'waiter');
  assert.equal(byUsername.hana[2], 'Hana Kitchen');
  assert.equal(byUsername.hana[3], 'kitchen');
  assert.ok(!first.stdout.includes('Tell the person to sign in with'), 'matching usernames produce no warning');
  const passwords = firstCards.map((match) => match[4]);
  assert.equal(new Set(passwords).size, 2, 'each person gets a different password');
  for (const password of passwords) {
    assertTempPasswordShape(password, 'a trial password');
    tempPasswords.push(password);
  }

  assert.ok(existsSync(join(dir, '.classic-cafe-trial.json')), 'the trial marker was written');
  const markerText = readFileSync(join(dir, '.classic-cafe-trial.json'), 'utf8');
  assert.equal(JSON.parse(markerText).kind, 'classic-cafe-trial');
  assert.ok(
    readFileSync(join(dir, 'config.json')).equals(readFileSync(join(ROOT, 'demo', 'classic-cafe', 'config.json'))),
    'the Classic Café config was copied'
  );
  assert.ok(
    readFileSync(join(dir, 'menu.json')).equals(readFileSync(join(ROOT, 'demo', 'classic-cafe', 'menu.json'))),
    'the Classic Café menu was copied'
  );
  const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  assert.equal(config.service.customerOrdering, false, 'customer ordering is still off');
  assert.equal(config.brand.name.en, 'Classic Café & Burger Zone');

  const dbPath = join(dir, 'orders.db');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  let firstHashes;
  try {
    const rows = db.prepare('SELECT username, name, role, password_hash, must_change_password FROM STAFF ORDER BY username').all();
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((row) => row.role), ['waiter', 'kitchen']);
    for (const row of rows) {
      assert.equal(row.must_change_password, 1);
      assert.match(row.password_hash, /^scrypt\$/);
      const card = byUsername[row.username];
      assert.ok(!row.password_hash.includes(card[4]), 'no plaintext password is stored');
    }
    firstHashes = Object.fromEntries(rows.map((row) => [row.username, row.password_hash]));
    const auditText = JSON.stringify(db.prepare('SELECT * FROM AUDIT_LOG ORDER BY id').all());
    assert.ok(!auditText.includes('scrypt$'), 'the audit log holds no hash');
    for (const match of firstCards) assert.ok(!auditText.includes(match[4]), 'no card password is audited');
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM AUDIT_LOG WHERE action = 'staff.created' AND actor = 'script:trial-setup'").get().n,
      2
    );
  } finally {
    db.close();
  }

  writeFileSync(join(dir, 'keep.txt'), 'keep me\n');
  const firstConfig = readFileSync(join(dir, 'config.json'));
  const firstMenu = readFileSync(join(dir, 'menu.json'));

  const secondFile = join(TEMP_ROOT, 'trial-people-second.txt');
  writeFileSync(
    secondFile,
    'abdi,Abdi Changed,manager\nhana,Hana Kitchen,kitchen\nnewperson,New Person,owner\n'
  );
  const second = runTrial(secondFile, dir);
  assert.equal(second.status, 0, second.stderr);
  const secondCards = [...second.stdout.matchAll(cardPattern)];
  assert.equal(secondCards.length, 1, 'only the missing account gets a card');
  assert.equal(secondCards[0][1], 'newperson');
  assert.equal(secondCards[0][3], 'owner');
  assertTempPasswordShape(secondCards[0][4], 'the added password');
  tempPasswords.push(secondCards[0][4]);

  const db2 = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db2.prepare('SELECT username, name, role, password_hash FROM STAFF ORDER BY username').all();
    assert.equal(rows.length, 3);
    const abdi = rows.find((row) => row.username === 'abdi');
    assert.equal(abdi.name, 'Abdi Bekele', 'an existing display name is not overwritten');
    assert.equal(abdi.role, 'waiter', 'an existing role is not overwritten');
    assert.equal(abdi.password_hash, firstHashes.abdi, 'an existing password is not reset');
    assert.equal(rows.find((row) => row.username === 'hana').password_hash, firstHashes.hana);
    assert.equal(
      db2.prepare("SELECT COUNT(*) AS n FROM AUDIT_LOG WHERE action = 'staff.created' AND actor = 'script:trial-setup'").get().n,
      3
    );
  } finally {
    db2.close();
  }

  assert.ok(readFileSync(join(dir, 'config.json')).equals(firstConfig), 'config.json is not overwritten');
  assert.ok(readFileSync(join(dir, 'menu.json')).equals(firstMenu), 'menu.json is not overwritten');
  assert.equal(readFileSync(join(dir, '.classic-cafe-trial.json'), 'utf8'), markerText, 'the marker is not rewritten');
  assert.equal(readFileSync(join(dir, 'keep.txt'), 'utf8'), 'keep me\n', 'an unrelated file is untouched');

  const third = runTrial(secondFile, dir);
  assert.equal(third.status, 0, third.stderr);
  assert.match(third.stdout, /No accounts were added/);
  assert.ok(!third.stdout.includes('Sign in with username'), 'a third run prints no password');

  assert.ok(readFileSync(join(ROOT, 'data', 'menu.json')).equals(liveMenu), 'data/menu.json is unchanged');
  if (liveConfig) {
    assert.ok(readFileSync(liveConfigPath).equals(liveConfig), 'data/config.json is unchanged');
  }
});

test('trial-setup --tables writes Table 1..N into a new config and refuses an existing one', () => {
  const packConfigPath = join(ROOT, 'demo', 'classic-cafe', 'config.json');
  const packMenuPath = join(ROOT, 'demo', 'classic-cafe', 'menu.json');
  const liveConfigPath = join(ROOT, 'data', 'config.json');
  const packConfigBefore = readFileSync(packConfigPath);
  const packMenuBefore = readFileSync(packMenuPath);
  const liveConfigBefore = existsSync(liveConfigPath) ? readFileSync(liveConfigPath) : null;
  const liveMenuBefore = readFileSync(join(ROOT, 'data', 'menu.json'));

  const people = join(TEMP_ROOT, 'trial-people-tables-count.txt');
  writeFileSync(people, 'abdi,Abdi Bekele,waiter\n');
  const dir = join(TEMP_ROOT, 'trial-tables-count');

  const run = runTrial(people, dir, ['--tables', '20']);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Tables: 20; rooms: 0/);

  const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  assert.deepEqual(
    config.locations.tables.map((table) => table.label),
    Array.from({ length: 20 }, (_, index) => `Table ${index + 1}`),
    'the labels run from Table 1 to Table 20'
  );
  assert.deepEqual(
    config.locations.tables.map((table) => table.id),
    Array.from({ length: 20 }, (_, index) => `T${index + 1}`)
  );
  assert.deepEqual(
    config.locations.tables.map((table) => table.number),
    Array.from({ length: 20 }, (_, index) => String(index + 1))
  );
  assert.deepEqual(config.locations.rooms, [], 'rooms stay empty');
  assert.equal(config.service.customerOrdering, false, 'customer ordering is still off');
  assert.equal(config.brand.name.en, 'Classic Café & Burger Zone', 'the rest of the pack is kept');
  assert.ok(readFileSync(join(dir, 'menu.json')).equals(packMenuBefore), 'the pack menu is still copied');

  const db = new DatabaseSync(join(dir, 'orders.db'), { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM STAFF').get().n, 1, 'the account was still created');
  } finally {
    db.close();
  }

  const configBefore = readFileSync(join(dir, 'config.json'));
  const secondPeople = join(TEMP_ROOT, 'trial-people-tables-second.txt');
  writeFileSync(secondPeople, 'hana,Hana Kitchen,kitchen\n');
  const refused = runTrial(secondPeople, dir, ['--tables', '5']);
  assert.notEqual(refused.status, 0, 'a second run with --tables is refused');
  assert.match(`${refused.stdout}${refused.stderr}`, /already has config\.json/);
  assert.ok(
    readFileSync(join(dir, 'config.json')).equals(configBefore),
    'the existing trial config is byte-for-byte unchanged'
  );

  const afterRefusal = new DatabaseSync(join(dir, 'orders.db'), { readOnly: true });
  try {
    assert.equal(afterRefusal.prepare('SELECT COUNT(*) AS n FROM STAFF').get().n, 1, 'no account was added either');
  } finally {
    afterRefusal.close();
  }

  const added = runTrial(secondPeople, dir);
  assert.equal(added.status, 0, added.stderr);
  assertTempPasswordShape(createdTemporaryPassword(added), 'the table-option follow-up password');
  const afterAdd = new DatabaseSync(join(dir, 'orders.db'), { readOnly: true });
  try {
    assert.equal(afterAdd.prepare('SELECT COUNT(*) AS n FROM STAFF').get().n, 2, 'without the option a run adds people');
  } finally {
    afterAdd.close();
  }

  assert.ok(readFileSync(packConfigPath).equals(packConfigBefore), 'demo/classic-cafe/config.json is unchanged');
  assert.ok(readFileSync(packMenuPath).equals(packMenuBefore), 'demo/classic-cafe/menu.json is unchanged');
  assert.ok(readFileSync(join(ROOT, 'data', 'menu.json')).equals(liveMenuBefore), 'data/menu.json is unchanged');
  if (liveConfigBefore) {
    assert.ok(readFileSync(liveConfigPath).equals(liveConfigBefore), 'data/config.json is unchanged');
  }
});

test('trial-setup --qr-base writes the public site address into a new config only', () => {
  const people = join(TEMP_ROOT, 'trial-people-qr-base.txt');
  writeFileSync(people, 'abdi,Abdi Bekele,waiter\n');
  const base = 'https://classic-cafe-menu.synctect.com';

  const dir = join(TEMP_ROOT, 'trial-qr-base');
  const run = runTrial(people, dir, ['--tables', '20', '--qr-base', base]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Tables: 20; rooms: 0/);
  assert.ok(run.stdout.includes(`QR base: ${base} (written to config.json)`), 'the output names the base');

  const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  assert.equal(config.qr.baseUrl, base, 'qr.baseUrl is the new public address');
  assert.equal(config.locations.tables.length, 20);
  assert.deepEqual(config.locations.rooms, [], 'rooms stay empty');
  assert.equal(config.brand.name.en, 'Classic Café & Burger Zone', 'the rest of the pack is kept');
  assert.equal(config.service.customerOrdering, false, 'customer ordering is still off');

  const alone = join(TEMP_ROOT, 'trial-qr-base-alone');
  const runAlone = runTrial(people, alone, ['--qr-base', base]);
  assert.equal(runAlone.status, 0, runAlone.stderr);
  const aloneConfig = JSON.parse(readFileSync(join(alone, 'config.json'), 'utf8'));
  assert.equal(aloneConfig.qr.baseUrl, base);
  assert.equal(aloneConfig.locations.tables.length, 20, 'the pack 20-table list is kept when only the base is set');
  assert.deepEqual(
    aloneConfig.locations.tables.map((table) => table.id),
    Array.from({ length: 20 }, (_, index) => `T${index + 1}`),
    'the pack keeps T1 through T20'
  );
  assert.deepEqual(
    aloneConfig.locations.tables.map((table) => table.label),
    Array.from({ length: 20 }, (_, index) => `Table ${index + 1}`),
    'the pack keeps Table 1 through Table 20'
  );
  assert.deepEqual(aloneConfig.locations.rooms, [], 'rooms stay empty');

  const configBefore = readFileSync(join(dir, 'config.json'));
  const secondPeople = join(TEMP_ROOT, 'trial-people-qr-base-second.txt');
  writeFileSync(secondPeople, 'hana,Hana Kitchen,kitchen\n');
  const refused = runTrial(secondPeople, dir, ['--qr-base', 'https://another.example']);
  assert.notEqual(refused.status, 0, 'a second run with --qr-base is refused');
  assert.match(`${refused.stdout}${refused.stderr}`, /already has config\.json/);
  assert.ok(
    readFileSync(join(dir, 'config.json')).equals(configBefore),
    'the existing trial config is byte-for-byte unchanged'
  );

  const afterRefusal = new DatabaseSync(join(dir, 'orders.db'), { readOnly: true });
  try {
    assert.equal(afterRefusal.prepare('SELECT COUNT(*) AS n FROM STAFF').get().n, 1, 'no account was added either');
  } finally {
    afterRefusal.close();
  }
});

test('trial-setup refuses an unsafe --qr-base before writing', () => {
  const people = join(TEMP_ROOT, 'trial-people-qr-refusals.txt');
  writeFileSync(people, 'abdi,Abdi Bekele,waiter\n');

  const base = 'https://classic-cafe-menu.synctect.com';
  const cases = [
    ['http', ['--qr-base', 'http://classic-cafe-menu.synctect.com'], /must use https/],
    ['trailing-slash', ['--qr-base', `${base}/`], /must not end with a slash/],
    ['path', ['--qr-base', `${base}/menu`], /only the site address/],
    ['query', ['--qr-base', `${base}/?t=T6`], /only the site address/],
    ['fragment', ['--qr-base', `${base}/#t=T6`], /only the site address/],
    ['credentials', ['--qr-base', 'https://user:pass@classic-cafe-menu.synctect.com'], /username or password/],
    ['spaces', ['--qr-base', 'https://classic cafe.synctect.com'], /must not contain spaces/],
    ['not-a-url', ['--qr-base', 'classic-cafe-menu.synctect.com'], /not a valid URL/],
    ['missing', ['--qr-base'], /needs an https address/]
  ];

  for (const [label, extraArgs, message] of cases) {
    const dir = join(TEMP_ROOT, `trial-qr-base-bad-${label}`);
    const run = runTrial(people, dir, extraArgs);
    assert.notEqual(run.status, 0, `${label}: refused`);
    assert.match(`${run.stdout}${run.stderr}`, message, `${label}: clear message`);
    assert.equal(existsSync(dir), false, `${label}: nothing was created`);
  }

  const repeatedDir = join(TEMP_ROOT, 'trial-qr-base-repeated');
  const repeated = runTrial(people, repeatedDir, ['--qr-base', base, '--qr-base', base]);
  assert.notEqual(repeated.status, 0, 'the option cannot be repeated');
  assert.match(`${repeated.stdout}${repeated.stderr}`, /Use only one --qr-base/);
  assert.equal(existsSync(repeatedDir), false, 'a repeated option creates nothing');
});

test('trial-setup --tables-file keeps the file order and refuses duplicates and empty names', () => {
  const people = join(TEMP_ROOT, 'trial-people-tables-file.txt');
  writeFileSync(people, 'abdi,Abdi Bekele,waiter\n');

  const tablesFile = join(TEMP_ROOT, 'trial-tables-good.txt');
  writeFileSync(tablesFile, 'Table 1\r\nBar counter\r\nWindow seat\r\n');
  const dir = join(TEMP_ROOT, 'trial-tables-file');
  const run = runTrial(people, dir, ['--tables-file', tablesFile]);
  assert.equal(run.status, 0, run.stderr);

  const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  assert.deepEqual(config.locations.tables, [
    { id: 'T1', label: 'Table 1', number: '1' },
    { id: 'T2', label: 'Bar counter', number: 'Bar counter' },
    { id: 'T3', label: 'Window seat', number: 'Window seat' }
  ]);
  assert.deepEqual(config.locations.rooms, [], 'rooms stay empty');

  const cases = [
    ['duplicate', 'Table 1\nTable 1\n', /listed twice/],
    ['case-duplicate', 'Table 1\ntable 1\n', /listed twice/],
    ['empty-middle', 'Table 1\n   \nTable 2\n', /table name is empty/],
    ['empty-file', '', /has no table names/],
    ['blank-only', '   \n', /table name is empty/]
  ];

  for (const [label, content, message] of cases) {
    const file = join(TEMP_ROOT, `trial-tables-${label}.txt`);
    writeFileSync(file, content);
    const badDir = join(TEMP_ROOT, `trial-tables-bad-${label}`);
    const bad = runTrial(people, badDir, ['--tables-file', file]);
    assert.notEqual(bad.status, 0, `${label}: refused`);
    assert.match(`${bad.stdout}${bad.stderr}`, message, `${label}: clear message`);
    assert.equal(existsSync(badDir), false, `${label}: nothing was created`);
  }

  const bothDir = join(TEMP_ROOT, 'trial-tables-both-options');
  const both = runTrial(people, bothDir, ['--tables', '5', '--tables-file', tablesFile]);
  assert.notEqual(both.status, 0, 'the two options cannot be combined');
  assert.match(`${both.stdout}${both.stderr}`, /only one of --tables and --tables-file/);
  assert.equal(existsSync(bothDir), false, 'a refused option pair creates nothing');
});

test('trial-setup refuses bad table counts and unsafe tables files before writing', () => {
  const people = join(TEMP_ROOT, 'trial-people-table-refusals.txt');
  writeFileSync(people, 'abdi,Abdi Bekele,waiter\n');

  const countCases = [
    ['zero', ['--tables', '0'], /between 1 and 500/],
    ['too-many', ['--tables', '501'], /between 1 and 500/],
    ['negative', ['--tables', '-1'], /whole number/],
    ['decimal', ['--tables', '2.5'], /whole number/],
    ['text', ['--tables', 'twenty'], /whole number/],
    ['missing', ['--tables'], /needs a whole number/]
  ];

  for (const [label, extraArgs, message] of countCases) {
    const dir = join(TEMP_ROOT, `trial-table-count-${label}`);
    const run = runTrial(people, dir, extraArgs);
    assert.notEqual(run.status, 0, `${label}: refused`);
    assert.match(`${run.stdout}${run.stderr}`, message, `${label}: clear message`);
    assert.equal(existsSync(dir), false, `${label}: nothing was created`);
  }

  const unknownDir = join(TEMP_ROOT, 'trial-table-unknown-option');
  const unknown = runTrial(people, unknownDir, ['--table', '5']);
  assert.notEqual(unknown.status, 0, 'an unknown option is refused');
  assert.match(`${unknown.stdout}${unknown.stderr}`, /Unknown option: --table/);
  assert.equal(existsSync(unknownDir), false, 'an unknown option creates nothing');

  const inRepoDir = join(TEMP_ROOT, 'trial-tables-in-repo');
  const inRepo = runTrial(people, inRepoDir, ['--tables-file', join(ROOT, 'package.json')]);
  assert.notEqual(inRepo.status, 0, 'a tables file inside the repository is refused');
  assert.match(`${inRepo.stdout}${inRepo.stderr}`, /tables file is inside the repository/);
  assert.equal(existsSync(inRepoDir), false, 'an in-repo tables file creates nothing');

  const missingDir = join(TEMP_ROOT, 'trial-tables-missing');
  const missing = runTrial(people, missingDir, ['--tables-file', join(TEMP_ROOT, 'no-such-tables.txt')]);
  assert.notEqual(missing.status, 0, 'a missing tables file is refused');
  assert.match(`${missing.stdout}${missing.stderr}`, /No tables file there/);
  assert.equal(existsSync(missingDir), false, 'a missing tables file creates nothing');

  const folderDir = join(TEMP_ROOT, 'trial-tables-is-folder');
  const folder = runTrial(people, folderDir, ['--tables-file', TEMP_ROOT]);
  assert.notEqual(folder.status, 0, 'a tables path that is a folder is refused');
  assert.match(`${folder.stdout}${folder.stderr}`, /No tables file there/);
  assert.equal(existsSync(folderDir), false, 'a folder path creates nothing');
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

test('preview-setup --venue installs the Classic Café demo pack', () => {
  const preview = (args, env) => spawnSync(
    process.execPath,
    ['scripts/preview-setup.js', ...args],
    { cwd: ROOT, env: cleanEnv(env), encoding: 'utf8' }
  );

  /* Nothing under data/ may change while any of this runs. */
  const liveMenu = readFileSync(join(ROOT, 'data', 'menu.json'));
  const liveConfigPath = join(ROOT, 'data', 'config.json');
  const liveConfig = existsSync(liveConfigPath) ? readFileSync(liveConfigPath) : null;

  const packDir = join(TEMP_ROOT, 'preview-venue');
  const run = preview(['--venue', 'classic-cafe'], { DATA_DIR: packDir });
  assert.equal(run.status, 0, run.stderr);
  assert.ok(
    readFileSync(join(packDir, 'config.json')).equals(readFileSync(join(ROOT, 'demo', 'classic-cafe', 'config.json'))),
    'the pack config was copied, not the example'
  );
  assert.ok(
    readFileSync(join(packDir, 'menu.json')).equals(readFileSync(join(ROOT, 'demo', 'classic-cafe', 'menu.json'))),
    'the pack menu was copied'
  );

  const config = JSON.parse(readFileSync(join(packDir, 'config.json'), 'utf8'));
  const menu = JSON.parse(readFileSync(join(packDir, 'menu.json'), 'utf8'));
  const name = 'Classic Café & Burger Zone';
  assert.equal(config.brand.name.en, name);
  for (const lang of ['am', 'af', 'so']) {
    assert.equal(config.brand.name[lang], name, `the brand name is not translated into ${lang}`);
  }
  const address = 'Meskellegna, Dire Dawa-Next to Walga Mall';
  const hours = '7:00 AM - 10:00 PM';
  for (const lang of ['en', 'am', 'af', 'so']) {
    assert.equal(config.brand.address[lang], address, `brand.address.${lang}`);
    assert.equal(config.brand.hours[lang], hours, `brand.hours.${lang}`);
  }
  assert.equal(config.brand.phone, '+251910888786');
  assert.equal(config.brand.logo.src, '/assets/brand/logo-192.png', 'the logo is kept');
  assert.equal(config.colours.petrol, '#B00000', 'the palette is kept');
  assert.equal(config.currency.symbol, 'Br');
  assert.equal(config.service.ticketPrefix, 'CC');
  assert.equal(config.service.customerOrdering, false);
  assert.equal(config.qr.baseUrl, 'https://classic.synctect.com', 'the pack uses the production QR base');
  assert.deepEqual(
    config.locations.tables.map((table) => table.id),
    Array.from({ length: 20 }, (_, index) => `T${index + 1}`),
    'the pack has tables T1 through T20'
  );
  assert.deepEqual(
    config.locations.tables.map((table) => table.label),
    Array.from({ length: 20 }, (_, index) => `Table ${index + 1}`),
    'the pack has labels Table 1 through Table 20'
  );
  assert.deepEqual(config.locations.rooms, [], 'the pack has no rooms');
  assert.deepEqual(
    config.copy.languages.filter((language) => language.visible !== false).map((language) => language.code),
    ['en'],
    'the guest page offers English only'
  );
  assert.deepEqual(config.copy.itemNameLanguages, ['en']);
  assert.equal(config.copy.cardLabelLanguage, 'en');

  assert.equal(menu.categories.length, 17);
  assert.equal(menu.items.length, 116);
  for (const item of menu.items) {
    assert.ok(item.name.en, `item ${item.id} has an English name`);
    assert.ok(!('description' in item), `item ${item.id} has no invented description`);
    assert.ok(!('photo' in item), `item ${item.id} has no invented photo`);
    assert.equal(item.available, true);
  }
  const db = new DatabaseSync(join(packDir, 'orders.db'), { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM STAFF').get().n, 4);
  } finally {
    db.close();
  }

  /* Without the option the committed example and the shipped menu are still copied. */
  const plainDir = join(TEMP_ROOT, 'preview-plain');
  const plain = preview([], { DATA_DIR: plainDir });
  assert.equal(plain.status, 0, plain.stderr);
  assert.ok(
    readFileSync(join(plainDir, 'config.json')).equals(readFileSync(join(ROOT, 'data', 'config.example.json'))),
    'no option still copies the example config'
  );
  assert.ok(
    readFileSync(join(plainDir, 'menu.json')).equals(readFileSync(join(ROOT, 'data', 'menu.json'))),
    'no option still copies the shipped menu'
  );

  /* Refusals: no name, unknown pack, a path, and a folder holding another config. */
  const missing = preview(['--venue'], { DATA_DIR: join(TEMP_ROOT, 'preview-bad-1') });
  assert.notEqual(missing.status, 0);
  assert.match(`${missing.stdout}${missing.stderr}`, /needs a pack name/);

  const unknown = preview(['--venue', 'no-such-venue'], { DATA_DIR: join(TEMP_ROOT, 'preview-bad-2') });
  assert.notEqual(unknown.status, 0);
  assert.match(`${unknown.stdout}${unknown.stderr}`, /No demo venue pack/);
  assert.equal(existsSync(join(TEMP_ROOT, 'preview-bad-2')), false, 'a refused pack creates nothing');

  const traversal = preview(['--venue', '../data'], { DATA_DIR: join(TEMP_ROOT, 'preview-bad-3') });
  assert.notEqual(traversal.status, 0);
  assert.match(`${traversal.stdout}${traversal.stderr}`, /not a path/);

  const foreignDir = join(TEMP_ROOT, 'preview-bad-4');
  mkdirSync(foreignDir, { recursive: true });
  writeFileSync(join(foreignDir, 'config.json'), '{}\n');
  const foreign = preview(['--venue', 'classic-cafe'], { DATA_DIR: foreignDir });
  assert.notEqual(foreign.status, 0);
  assert.match(`${foreign.stdout}${foreign.stderr}`, /already holds a different config\.json/);
  assert.equal(readFileSync(join(foreignDir, 'config.json'), 'utf8'), '{}\n', 'the existing file is untouched');

  assert.ok(readFileSync(join(ROOT, 'data', 'menu.json')).equals(liveMenu), 'data/menu.json is unchanged');
  if (liveConfig) {
    assert.ok(readFileSync(liveConfigPath).equals(liveConfig), 'data/config.json is unchanged');
  }
});

test('lint-data --pack accepts the demo pack and only skips the orphan sweep', () => {
  const packData = join(ROOT, 'demo', 'classic-cafe');
  const withPack = spawnSync(process.execPath, ['scripts/lint-data.js', '--pack'], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR: packData }),
    encoding: 'utf8'
  });
  assert.equal(withPack.status, 0, `${withPack.stdout}\n${withPack.stderr}`);
  assert.match(withPack.stdout, /unreferenced-file sweep is skipped/);

  const withoutPack = spawnSync(process.execPath, ['scripts/lint-data.js'], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR: packData }),
    encoding: 'utf8'
  });
  assert.notEqual(withoutPack.status, 0, 'the default run still sweeps for unreferenced photos');
  assert.match(withoutPack.stdout, /unreferenced/);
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

/* ------------------------------------------- 2A: staff orders and receipts */

test('staff order and receipt routes refuse anonymous, kitchen, owner and unknown roles', async () => {
  const seed = await createStaffOrder(cookies.winta);
  assert.equal(seed.status, 201, JSON.stringify(seed.body));
  const orderId = seed.body.order.id;

  const hash = staffRow('winta').password_hash;
  const at = new Date().toISOString();
  database((db) => db.prepare(`
    INSERT OR IGNORE INTO STAFF (username, name, role, password_hash, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('nobody', 'Nobody Unknown', 'barista', hash, at, at));
  await signIn('nobody', ACCOUNTS.find((a) => a.username === 'winta').password);

  const validBody = { type: 'table', location: tableId, items: [{ id: itemId, quantity: 1 }] };
  const anonymous = [
    ['creating an order', () => api('/api/staff/orders', { method: 'POST', body: validBody })],
    ['reading a receipt', () => api(`/api/orders/${orderId}`)],
    ['printing a receipt', () => api(`/api/orders/${orderId}/print`, { method: 'POST' })]
  ];
  for (const [label, call] of anonymous) {
    const result = await call();
    assert.equal(result.status, 401, `${label} is 401 without a session`);
    assert.equal(result.body.code, 'UNAUTHENTICATED', `${label} carries UNAUTHENTICATED`);
  }

  const ordersBefore = readDatabase((db) => db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n);
  const printsBefore = auditRows().filter(
    (row) => row.subject === orderId && /^receipt\./.test(row.action)
  ).length;

  for (const [label, cookie] of [
    ['kitchen', cookies.kebede],
    ['owner', cookies.omar],
    ['unknown role', cookies.nobody]
  ]) {
    assertDenied(
      await api('/api/staff/orders', { method: 'POST', body: validBody, cookie }),
      `${label} creating an order`
    );
    assertDenied(await api(`/api/orders/${orderId}`, { cookie }), `${label} reading a receipt`);
    assertDenied(
      await api(`/api/orders/${orderId}/print`, { method: 'POST', cookie }),
      `${label} printing a receipt`
    );
  }

  assert.equal(
    readDatabase((db) => db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n),
    ordersBefore,
    'a refused creation writes no order'
  );
  assert.equal(
    auditRows().filter((row) => row.subject === orderId && /^receipt\./.test(row.action)).length,
    printsBefore,
    'a refused print writes no receipt row'
  );
});

test('a waiter creates a table order stamped with their account and a server total', async () => {
  const result = await createStaffOrder(cookies.winta, {
    items: [{ id: itemId, quantity: 2 }],
    note: 'no onions'
  });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  const order = result.body.order;
  staffTableOrderId = order.id;

  assert.equal(order.order_type, 'table');
  assert.equal(order.table_or_room, tableId);
  assert.equal(order.status, 'new');
  assert.equal(order.created_by, 'winta');
  assert.equal(order.created_by_name, 'Winta Waiter');
  assert.equal(order.total, itemPrice * 2, 'the server computes the total');
  assert.equal(order.wait_minutes, 0, 'a staff order quotes no guest wait');
  assert.equal(order.guest_language, '', 'a staff order has no guest language');
  assert.equal(order.note, 'no onions');

  const row = readDatabase((db) => db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(order.id));
  assert.equal(row.order_type, 'table');
  assert.equal(row.created_by, 'winta');
  assert.equal(row.created_by_name, 'Winta Waiter');
  assert.equal(row.wait_minutes, 0);
  assert.equal(row.guest_language, '');

  const lines = readDatabase((db) => db.prepare('SELECT * FROM ORDER_ITEMS WHERE order_id = ?').all(order.id));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].menu_item_id, itemId);
  assert.equal(lines[0].quantity, 2);
  assert.equal(lines[0].unit_price, itemPrice, 'the menu price is copied onto the line');

  const entry = auditRows().find((r) => r.action === 'order.created' && r.subject === order.id);
  assert.ok(entry, 'staff order creation is audited');
  assert.equal(entry.actor, 'winta');
  assert.equal(entry.actor_name, 'Winta Waiter');
  assert.equal(entry.role, 'waiter');
  const after = JSON.parse(entry.after_json);
  assert.equal(after.type, 'table');
  assert.equal(after.place, tableLabel);
  assert.equal(after.item_count, 2);
  assert.equal(after.total, itemPrice * 2);
});

test('a waiter creates a takeaway with no table and no customer fields', async () => {
  const result = await api('/api/staff/orders', {
    method: 'POST',
    cookie: cookies.winta,
    body: {
      type: 'takeaway',
      items: [{ id: itemId, quantity: 1 }],
      note: '',
      customer_name: 'Fake Customer Name',
      phone: '+251999999999',
      email: 'fake@example.test',
      address: 'Fake Street 1'
    }
  });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  const order = result.body.order;
  assert.equal(order.order_type, 'takeaway');
  assert.equal(order.table_or_room, '', 'a takeaway has no table');
  assert.equal(order.created_by, 'winta');

  const bodyText = JSON.stringify(result.body);
  for (const customer of ['Fake Customer Name', '+251999999999', 'fake@example.test', 'Fake Street 1']) {
    assert.ok(!bodyText.includes(customer), `the order carries no ${customer}`);
  }

  const row = readDatabase((db) => db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(order.id));
  assert.equal(row.table_or_room, '');
  assert.equal(row.order_type, 'takeaway');
  assert.equal(row.created_by, 'winta');
});

test('client-sent price, total, creator, wait and language are ignored', async () => {
  const result = await api('/api/staff/orders', {
    method: 'POST',
    cookie: cookies.winta,
    body: {
      type: 'table',
      location: tableId,
      items: [{ id: itemId, quantity: 1, unit_price: 1, price: 1, line_total: 1 }],
      total: 1,
      created_by: 'mallory',
      created_by_name: 'Mallory Fake',
      wait_minutes: 1,
      guest_language: 'am'
    }
  });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  const order = result.body.order;
  assert.equal(order.total, itemPrice, 'the stored menu price wins');
  assert.equal(order.created_by, 'winta', 'the session names the creator');
  assert.equal(order.created_by_name, 'Winta Waiter');
  assert.equal(order.wait_minutes, 0);
  assert.equal(order.guest_language, '');

  const line = readDatabase((db) => db.prepare('SELECT * FROM ORDER_ITEMS WHERE order_id = ?').get(order.id));
  assert.equal(line.unit_price, itemPrice);
});

test('an unknown, retired or unavailable dish is refused, and a finished dish is SOLD_OUT', async () => {
  const count = () => readDatabase((db) => db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n);
  const before = count();

  const unknown = await createStaffOrder(cookies.winta, { items: [{ id: 999999, quantity: 1 }] });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.code, 'UNKNOWN_ITEM');

  try {
    database((db) => db.prepare('UPDATE MENU_ITEMS SET retired = 1 WHERE id = ?').run(otherItemId));
    const retired = await createStaffOrder(cookies.winta, { items: [{ id: otherItemId, quantity: 1 }] });
    assert.equal(retired.status, 409);
    assert.equal(retired.body.code, 'UNAVAILABLE');
  } finally {
    database((db) => db.prepare('UPDATE MENU_ITEMS SET retired = 0 WHERE id = ?').run(otherItemId));
  }

  try {
    database((db) => db.prepare('UPDATE MENU_ITEMS SET available = 0 WHERE id = ?').run(otherItemId));
    const unavailable = await createStaffOrder(cookies.winta, { items: [{ id: otherItemId, quantity: 1 }] });
    assert.equal(unavailable.status, 409);
    assert.equal(unavailable.body.code, 'UNAVAILABLE');
  } finally {
    database((db) => db.prepare('UPDATE MENU_ITEMS SET available = 1 WHERE id = ?').run(otherItemId));
  }

  try {
    database((db) => db.prepare("UPDATE MENU_ITEMS SET stock_state = 'finished', sold_out = 1 WHERE id = ?").run(itemId));
    const finished = await createStaffOrder(cookies.winta, { items: [{ id: itemId, quantity: 1 }] });
    assert.equal(finished.status, 409);
    assert.equal(finished.body.code, 'SOLD_OUT');
  } finally {
    database((db) => db.prepare("UPDATE MENU_ITEMS SET stock_state = 'available', sold_out = 0 WHERE id = ?").run(itemId));
  }

  assert.equal(count(), before, 'no refused order was half-written');
});

test('bad type, table, quantity, cart and note are refused with stable codes', async () => {
  const count = () => readDatabase((db) => db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n);
  const before = count();
  const attempts = [
    ['room type', { type: 'room', location: roomId, items: [{ id: itemId, quantity: 1 }] }, 400, 'BAD_TYPE'],
    ['unknown table', { type: 'table', location: 'NO-SUCH-TABLE', items: [{ id: itemId, quantity: 1 }] }, 400, 'BAD_LOCATION'],
    ['takeaway with table', { type: 'takeaway', location: tableId, items: [{ id: itemId, quantity: 1 }] }, 400, 'BAD_LOCATION'],
    ['empty cart', { type: 'table', location: tableId, items: [] }, 400, 'EMPTY'],
    ['quantity 0', { type: 'table', location: tableId, items: [{ id: itemId, quantity: 0 }] }, 400, 'BAD_QUANTITY'],
    ['quantity 51', { type: 'table', location: tableId, items: [{ id: itemId, quantity: 51 }] }, 400, 'BAD_QUANTITY'],
    ['over-long note', { type: 'table', location: tableId, items: [{ id: itemId, quantity: 1 }], note: 'x'.repeat(noteLimit + 1) }, 400, 'NOTE_TOO_LONG']
  ];
  for (const [label, body, status, code] of attempts) {
    const result = await api('/api/staff/orders', { method: 'POST', body, cookie: cookies.winta });
    assert.equal(result.status, status, `${label}: ${JSON.stringify(result.body)}`);
    assert.equal(result.body.code, code, label);
  }
  assert.equal(count(), before, 'no refused order was written');
});

test('two staff create orders at the same time with different numbers and creators', async () => {
  const [first, second] = await Promise.all([
    createStaffOrder(cookies.winta, { location: tableId }),
    createStaffOrder(cookies.makeda, { location: secondTableId })
  ]);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(second.status, 201, JSON.stringify(second.body));
  const a = first.body.order;
  const b = second.body.order;
  assert.notEqual(a.id, b.id, 'the two orders have different numbers');
  assert.equal(a.created_by, 'winta');
  assert.equal(b.created_by, 'makeda');
  assert.equal(a.created_by_name, 'Winta Waiter');
  assert.equal(b.created_by_name, 'Makeda Manager');

  const board = await api('/api/orders', { cookie: cookies.winta });
  assert.equal(board.status, 200);
  const ids = new Set(board.body.orders.map((order) => order.id));
  assert.ok(ids.has(a.id) && ids.has(b.id), 'both orders are on the board');

  const entries = auditRows().filter(
    (row) => row.action === 'order.created' && (row.subject === a.id || row.subject === b.id)
  );
  assert.equal(entries.length, 2, 'each order has one order.created audit row');
  assert.deepEqual(
    Object.fromEntries(entries.map((row) => [row.subject, row.actor])),
    { [a.id]: 'winta', [b.id]: 'makeda' }
  );
});

test('a receipt read returns the saved order and writes no audit row', async () => {
  const before = auditRows().length;
  const result = await api(`/api/orders/${staffTableOrderId}`, { cookie: cookies.winta });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const receipt = result.body.order;

  assert.equal(receipt.id, staffTableOrderId);
  assert.equal(receipt.type, 'table');
  assert.equal(receipt.place, tableLabel);
  assert.equal(receipt.created_by, 'winta');
  assert.equal(receipt.created_by_name, 'Winta Waiter');
  assert.ok(Number.isFinite(Date.parse(receipt.created_at)), 'the order time is returned');
  assert.equal(receipt.total, itemPrice * 2);
  assert.equal(receipt.currency.code, currencyCode);
  assert.equal(receipt.brand.en, brandNameEn);
  assert.equal(receipt.items.length, 1);
  assert.equal(receipt.items[0].quantity, 2);
  assert.equal(receipt.items[0].price, itemPrice);
  assert.equal(receipt.items[0].line_total, itemPrice * 2);
  assert.ok(!('status' in receipt), 'a receipt carries no status');
  assert.ok(!('note' in receipt), 'the kitchen note is not part of the receipt');

  assert.equal(auditRows().length, before, 'opening a receipt writes nothing');

  const missing = await api('/api/orders/NO-SUCH-ORDER', { cookie: cookies.winta });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, 'NOT_FOUND');
});

test('first print is receipt.printed 1, the next is receipt.reprinted 2, and reads add nothing', async () => {
  const before = auditRows().filter(
    (row) => row.subject === staffTableOrderId && /^receipt\./.test(row.action)
  ).length;
  assert.equal(before, 0, 'the receipt has not been printed yet');

  const first = await api(`/api/orders/${staffTableOrderId}/print`, {
    method: 'POST',
    cookie: cookies.winta
  });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.reprint, false);
  assert.equal(first.body.print_number, 1);
  assert.ok(Number.isFinite(Date.parse(first.body.at)), 'the print time is returned');

  const read = await api(`/api/orders/${staffTableOrderId}`, { cookie: cookies.winta });
  assert.equal(read.status, 200);
  assert.equal(
    auditRows().filter((row) => row.subject === staffTableOrderId && /^receipt\./.test(row.action)).length,
    1,
    'a read after printing adds no row'
  );

  const second = await api(`/api/orders/${staffTableOrderId}/print`, {
    method: 'POST',
    cookie: cookies.makeda
  });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.reprint, true);
  assert.equal(second.body.print_number, 2);

  const rows = auditRows()
    .filter((row) => row.subject === staffTableOrderId && /^receipt\./.test(row.action))
    .sort((a, b) => a.id - b.id);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].action, 'receipt.printed');
  assert.equal(rows[0].actor, 'winta');
  assert.equal(rows[0].actor_name, 'Winta Waiter');
  assert.equal(rows[0].role, 'waiter');
  assert.equal(rows[0].at, first.body.at);
  assert.equal(JSON.parse(rows[0].after_json).print_number, 1);
  assert.equal(rows[1].action, 'receipt.reprinted');
  assert.equal(rows[1].actor, 'makeda');
  assert.equal(rows[1].actor_name, 'Makeda Manager');
  assert.equal(rows[1].role, 'manager');
  assert.equal(rows[1].at, second.body.at);
  assert.equal(JSON.parse(rows[1].after_json).print_number, 2);
});

test('two simultaneous first print taps produce one printed and one reprinted row', async () => {
  const created = await createStaffOrder(cookies.winta);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.order.id;

  const [one, two] = await Promise.all([
    api(`/api/orders/${id}/print`, { method: 'POST', cookie: cookies.winta }),
    api(`/api/orders/${id}/print`, { method: 'POST', cookie: cookies.winta })
  ]);
  assert.equal(one.status, 200, JSON.stringify(one.body));
  assert.equal(two.status, 200, JSON.stringify(two.body));

  const results = [one.body, two.body].sort((a, b) => a.print_number - b.print_number);
  assert.deepEqual(results.map((entry) => entry.print_number), [1, 2]);
  assert.deepEqual(results.map((entry) => entry.reprint), [false, true]);

  const rows = auditRows().filter((row) => row.subject === id && /^receipt\./.test(row.action));
  assert.equal(rows.length, 2);
  assert.equal(rows.filter((row) => row.action === 'receipt.printed').length, 1);
  assert.equal(rows.filter((row) => row.action === 'receipt.reprinted').length, 1);
});

test('customer ordering is off, refuses every guest order, and the legacy path needs an explicit true', async () => {
  /*
   * Slice 3A. The committed example says false, so the temporary server this
   * suite starts must refuse a guest order before it reads the body - a valid
   * cart, an empty one, an unknown table and a room all get the same answer.
   * The count proves a refused request wrote nothing.
   */
  const config = await api('/api/config');
  assert.equal(config.status, 200);
  assert.equal(config.body.service.customerOrdering, false, 'the example turns customer ordering off');

  const before = readDatabase((db) => db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n);
  const attempts = [
    ['a valid cart', { location: tableId, items: [{ menu_item_id: itemId, quantity: 1 }], lang: 'en' }],
    ['an empty cart', { location: tableId, items: [] }],
    ['an unknown table', { location: 'T999', items: [{ menu_item_id: itemId, quantity: 1 }] }],
    ['a room', { location: roomId, items: [{ menu_item_id: itemId, quantity: 1 }] }]
  ];
  for (const [label, body] of attempts) {
    const refused = await api('/api/orders', { method: 'POST', body });
    assert.equal(refused.status, 403, `${label} is refused with 403`);
    assert.equal(refused.body.code, 'CUSTOMER_ORDERING_OFF', `${label} carries the 3A code`);
  }
  const after = readDatabase((db) => db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n);
  assert.equal(after, before, 'a refused guest order wrote no row');

  /*
   * Missing, the string "true" and an explicit false all mean off. This is the
   * fail-closed half of rule 17: only the literal boolean true may open the old
   * path, and this suite's temporary data folder is the only place that is done.
   */
  const writeConfig = (mutate) => {
    const parsed = JSON.parse(configText);
    mutate(parsed);
    writeFileSync(join(DATA_DIR, 'config.json'), `${JSON.stringify(parsed, null, 2)}\n`);
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 40));

  try {
    for (const [label, mutate] of [
      ['a missing flag', (c) => { delete c.service.customerOrdering; }],
      ['the string "true"', (c) => { c.service.customerOrdering = 'true'; }],
      ['an explicit false', (c) => { c.service.customerOrdering = false; }]
    ]) {
      writeConfig(mutate);
      await settle();
      const served = await api('/api/config');
      assert.equal(served.body.service.customerOrdering, false, `${label} is reported as off`);
      const refused = await api('/api/orders', {
        method: 'POST',
        body: { location: tableId, items: [{ menu_item_id: itemId, quantity: 1 }] }
      });
      assert.equal(refused.status, 403, `${label} still refuses a guest order`);
      assert.equal(refused.body.code, 'CUSTOMER_ORDERING_OFF', `${label} carries the 3A code`);
    }

    /*
     * The old handler still exists behind the flag. It is exercised only here, in
     * a throwaway DATA_DIR, to keep its stored shape and the receipt refusal
     * honest; 3A never enables it for a venue.
     */
    writeConfig((c) => { c.service.customerOrdering = true; });
    await settle();
    assert.equal((await api('/api/config')).body.service.customerOrdering, true);

    const id = await createLegacyGuestOrder();
    const row = readDatabase((db) => db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(id));
    assert.equal(row.order_type, 'table', 'the legacy endpoint writes order_type from the table');
    assert.equal(row.created_by, null);
    assert.equal(row.created_by_name, null);
    assert.ok(row.wait_minutes > 0, 'the legacy guest wait is still quoted');
    assert.equal(row.guest_language, 'en');
    assert.equal(
      auditRows().filter((entry) => entry.subject === id && entry.action === 'order.created').length,
      0,
      'the legacy path stays unaudited; 3A keeps it unreachable'
    );

    const read = await api(`/api/orders/${id}`, { cookie: cookies.winta });
    assert.equal(read.status, 409);
    assert.equal(read.body.code, 'RECEIPT_NOT_AVAILABLE');
    const print = await api(`/api/orders/${id}/print`, { method: 'POST', cookie: cookies.winta });
    assert.equal(print.status, 409);
    assert.equal(print.body.code, 'RECEIPT_NOT_AVAILABLE');

    assert.ok(roomId, 'the test config has a room');
    const room = await api('/api/orders', {
      method: 'POST',
      body: { location: roomId, items: [{ menu_item_id: itemId, quantity: 1 }], lang: 'en' }
    });
    assert.equal(room.status, 201, JSON.stringify(room.body));
    assert.equal(room.body.order.order_type, 'room', 'a legacy guest room order keeps type room');
    assert.equal(room.body.order.created_by, null);
  } finally {
    // Put the temporary config back where every other test expects it.
    writeConfig((c) => { c.service.customerOrdering = false; });
    await settle();
  }

  const restored = await api('/api/orders', {
    method: 'POST',
    body: { location: tableId, items: [{ menu_item_id: itemId, quantity: 1 }] }
  });
  assert.equal(restored.status, 403, 'customer ordering is off again after the legacy proof');
  assert.equal(restored.body.code, 'CUSTOMER_ORDERING_OFF');
});

test('a waiter may read stock but only kitchen and manager may change it', async () => {
  const read = await api('/api/menu/stock', { cookie: cookies.winta });
  assert.equal(read.status, 200, 'the composer needs the stock list');
  assert.ok(Array.isArray(read.body.items) && read.body.items.length > 0);

  assertDenied(
    await api(`/api/menu/items/${itemId}/sold-out`, {
      method: 'POST', body: { soldOut: true }, cookie: cookies.winta
    }),
    'waiter setting availability'
  );
  for (const [label, cookie] of [['kitchen', cookies.kebede], ['manager', cookies.makeda]]) {
    const on = await api(`/api/menu/items/${itemId}/sold-out`, {
      method: 'POST', body: { soldOut: true }, cookie
    });
    assert.equal(on.status, 200, `${label} marks a dish finished`);
    const off = await api(`/api/menu/items/${itemId}/sold-out`, {
      method: 'POST', body: { soldOut: false }, cookie
    });
    assert.equal(off.status, 200, `${label} puts it back`);
  }

  assertDenied(await api('/api/menu/stock', { cookie: cookies.omar }), 'owner reading stock');
  assertDenied(
    await api(`/api/menu/items/${itemId}/sold-out`, {
      method: 'POST', body: { soldOut: true }, cookie: cookies.omar
    }),
    'owner setting availability'
  );
});

test('a dish is available, low or finished; low is orderable and finished is refused', async () => {
  const baseline = await setAvailability(cookies.kebede, 'available');
  assert.equal(baseline.status, 200, JSON.stringify(baseline.body));

  try {
    const low = await setAvailability(cookies.kebede, 'low');
    assert.equal(low.status, 200, JSON.stringify(low.body));
    assert.equal(low.body.stockState, 'low');
    assert.equal(low.body.available, true, 'low is not a refusal');
    assert.equal(low.body.sold_out, false, 'low is not finished');

    const guestLow = await menuItem(itemId);
    assert.equal(guestLow.stockState, 'low');
    assert.equal(guestLow.available, true, 'the guest menu still offers a low dish');
    assert.ok(!('soldOut' in guestLow), 'the guest payload carries no staff-side flag');

    const publicLow = await api('/api/public/menu');
    assert.equal(
      publicLow.body.items.find((entry) => entry.id === itemId)?.stock,
      'low',
      'the public menu reports a low dish'
    );

    const accepted = await createStaffOrder(cookies.winta, {
      items: [{ id: itemId, quantity: 1 }]
    });
    assert.equal(accepted.status, 201, `a low dish is accepted: ${JSON.stringify(accepted.body)}`);

    const finished = await setAvailability(cookies.makeda, 'finished');
    assert.equal(finished.status, 200);
    assert.equal(finished.body.stockState, 'finished');
    assert.equal(finished.body.available, false);
    assert.equal(finished.body.sold_out, true);

    const refused = await createStaffOrder(cookies.winta, {
      items: [{ id: itemId, quantity: 1 }]
    });
    assert.equal(refused.status, 409, 'a finished dish is still refused by the server');
    assert.equal(refused.body.code, 'SOLD_OUT');

    const guestFinished = await menuItem(itemId);
    assert.equal(guestFinished.stockState, 'finished');
    assert.equal(guestFinished.available, false);

    const publicFinished = await api('/api/public/menu');
    assert.equal(
      publicFinished.body.items.find((entry) => entry.id === itemId)?.stock,
      'finished',
      'the public menu reports a finished dish'
    );

    const bad = await setAvailability(cookies.kebede, 'nearly');
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, 'BAD_STOCK_STATE');

    const missing = await setAvailability(cookies.kebede, 'low', 999999);
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 'NO_SUCH_ITEM');

    for (const state of ['available', 'low', 'finished']) {
      assertDenied(await setAvailability(cookies.winta, state), `waiter setting ${state}`);
      assertDenied(await setAvailability(cookies.omar, state), `owner setting ${state}`);
    }
  } finally {
    await setAvailability(cookies.makeda, 'available');
  }
});

test('every availability change is audited with who, when, old and new state', async () => {
  await setAvailability(cookies.makeda, 'available');
  const before = auditRows().length;

  const low = await setAvailability(cookies.kebede, 'low');
  assert.equal(low.status, 200);

  const rows = auditRows();
  assert.equal(rows.length, before + 1, 'one change writes exactly one audit row');
  const entry = rows.at(-1);
  assert.equal(entry.action, 'menu.availability_changed');
  assert.equal(entry.actor, 'kebede');
  assert.equal(entry.actor_name, 'Kebede Kitchen');
  assert.equal(entry.role, 'kitchen');
  assert.equal(entry.subject, String(itemId));
  assert.ok(Number.isFinite(Date.parse(entry.at)), 'the change carries a readable time');
  assert.deepEqual(JSON.parse(entry.before_json), { state: 'available' });
  const after = JSON.parse(entry.after_json);
  assert.equal(after.state, 'low');
  assert.equal(typeof after.name, 'string', 'the audit row names the dish');

  const again = await setAvailability(cookies.kebede, 'low');
  assert.equal(again.status, 200);
  assert.equal(auditRows().length, before + 1, 'setting the same state writes no row');

  const old = await api(`/api/menu/items/${itemId}/sold-out`, {
    method: 'POST', body: { soldOut: true }, cookie: cookies.kebede
  });
  assert.equal(old.status, 200, 'the old binary route still works');
  assert.equal(old.body.stockState, 'finished');
  assert.equal(old.body.sold_out, true);
  assert.equal(old.body.available, false);
  const wrapperEntry = auditRows().at(-1);
  assert.equal(wrapperEntry.action, 'menu.availability_changed');
  assert.deepEqual(JSON.parse(wrapperEntry.before_json), { state: 'low' });
  assert.equal(JSON.parse(wrapperEntry.after_json).state, 'finished');

  const back = await api(`/api/menu/items/${itemId}/sold-out`, {
    method: 'POST', body: { soldOut: false }, cookie: cookies.kebede
  });
  assert.equal(back.status, 200);
  assert.equal(back.body.stockState, 'available');
});

test('the staff and guest screens carry the three states and the running-low label', () => {
  const staffJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'staff.js'), 'utf8');
  const guestJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'guest.js'), 'utf8');
  const staffCss = readFileSync(join(ROOT, 'public', 'assets', 'css', 'staff.css'), 'utf8');
  const guestCss = readFileSync(join(ROOT, 'public', 'assets', 'css', 'guest.css'), 'utf8');

  assert.match(
    staffJs,
    /const options = \['available', 'low', 'finished'\]/,
    'the Menu tab offers available, low and finished'
  );
  for (const [state, label] of [['available', 'Available'], ['low', 'Running low'], ['finished', 'Finished']]) {
    assert.ok(
      new RegExp(`\\b${state}: '${label}'`).test(staffJs),
      `the Menu tab labels ${state} as ${label}`
    );
  }
  assert.ok(staffJs.includes("runningLow: 'Running low'"), 'the composer has the low label');
  assert.ok(staffJs.includes('composer__low'), 'the composer draws a low badge');
  assert.match(
    staffJs,
    /function composerFinished\(item\) \{[\s\S]*?stockState === 'finished'/,
    'low is not treated as finished in the composer'
  );
  assert.ok(staffCss.includes('.menu__state'), 'the three-state control is styled');
  assert.ok(staffCss.includes('.composer__low'), 'the low badge is styled');

  /*
   * Run the guest badge itself, not only its source. The function is lifted the
   * same way e2e.js lifts makeI18n: no browser and no dependency, but the real
   * branch that decides the label is executed.
   */
  const source = guestJs.match(/function stockBadge\([\s\S]*?\n}/)?.[0] ?? '';
  assert.ok(source, 'stockBadge() is present in guest.js');
  const stockBadge = new Function(
    'GUEST_STOCK_COPY', 'escapeHtml', 'state',
    `${source}\nreturn stockBadge;`
  )({ runningLow: 'Running low' }, (text) => String(text), { i18n: { t: () => 'Finished today' } });

  const low = stockBadge({ available: true, stockState: 'low' });
  assert.match(low, /tag--low/, 'a low dish gets the low badge');
  assert.match(low, /Running low/, 'the low badge says Running low');

  const finished = stockBadge({ available: false, stockState: 'finished' });
  assert.match(finished, /tag--out/, 'a finished dish keeps the finished badge');
  assert.match(finished, /Finished today/, 'the finished badge uses the venue copy');

  assert.equal(stockBadge({ available: true, stockState: 'available' }), '',
    'an available dish gets no badge');
  assert.ok(guestCss.includes('.tag--low'), 'the low badge is styled on the guest menu');
});

test('the new audit rows carry no secret-shaped keys and the table is still append-only', () => {
  const rows = auditRows().filter((row) =>
    ['order.created', 'receipt.printed', 'receipt.reprinted'].includes(row.action)
  );
  assert.ok(rows.length >= 8, 'the suite wrote the new event types');
  for (const row of rows) {
    const after = JSON.parse(row.after_json ?? '{}');
    for (const key of Object.keys(after)) {
      assert.ok(!/pass(word)?|hash|secret|token/i.test(key), `${row.action} has no secret-shaped key`);
    }
    assert.ok(!JSON.stringify(row).includes('scrypt$'), `${row.action} holds no password hash`);
  }

  const db = new DatabaseSync(DB_FILE);
  try {
    assert.throws(() => db.prepare("UPDATE AUDIT_LOG SET actor = 'rewritten'").run(), /append-only/);
    assert.throws(() => db.prepare('DELETE FROM AUDIT_LOG').run(), /append-only/);
  } finally {
    db.close();
  }
});

test('an older ORDERS table gains order_type and the staff stamp, and rooms are backfilled', () => {
  const dir = join(TEMP_ROOT, 'order-type-migration');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'), configText);

  const db = new DatabaseSync(join(dir, 'orders.db'));
  db.exec(`
    CREATE TABLE ORDERS (
      id             TEXT PRIMARY KEY,
      table_or_room  TEXT    NOT NULL,
      status         TEXT    NOT NULL DEFAULT 'new',
      created_at     TEXT    NOT NULL,
      updated_at     TEXT    NOT NULL,
      note           TEXT    NOT NULL DEFAULT '',
      guest_language TEXT    NOT NULL DEFAULT 'en',
      wait_minutes   INTEGER NOT NULL DEFAULT 15
    )
  `);
  const stamp = '2026-01-01T00:00:00.000Z';
  db.prepare(`
    INSERT INTO ORDERS (id, table_or_room, status, created_at, updated_at)
    VALUES ('OLD-T', 'T1', 'new', ?, ?), ('OLD-R', '101', 'new', ?, ?)
  `).run(stamp, stamp, stamp, stamp);
  db.close();

  const script = `
    import { readOrder, db } from './src/db.js';
    console.log('MIG:' + JSON.stringify({ table: readOrder('OLD-T'), room: readOrder('OLD-R') }));
    db.close();
  `;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR: dir }),
    encoding: 'utf8'
  });
  assert.equal(run.status, 0, run.stderr);
  const marked = run.stdout.split(/\r?\n/).find((line) => line.startsWith('MIG:'));
  assert.ok(marked, 'the child reported the migrated rows');
  const result = JSON.parse(marked.slice('MIG:'.length));
  assert.equal(result.table.order_type, 'table');
  assert.equal(result.room.order_type, 'room', 'a configured room is backfilled as room');
  assert.equal(result.table.created_by, null);
  assert.equal(result.room.created_by_name, null);
});

test('an older MENU_ITEMS table gains stock_state and keeps sold-out and low rows', () => {
  const dir = join(TEMP_ROOT, 'stock-state-migration');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'), configText);

  const db = new DatabaseSync(join(dir, 'orders.db'));
  db.exec(`
    CREATE TABLE MENU_ITEMS (
      id          INTEGER PRIMARY KEY,
      category    TEXT    NOT NULL,
      name        TEXT    NOT NULL,
      description TEXT    NOT NULL DEFAULT '',
      price       INTEGER NOT NULL,
      image_url   TEXT,
      available   INTEGER NOT NULL DEFAULT 1,
      photo_note  TEXT    NOT NULL DEFAULT '',
      retired     INTEGER NOT NULL DEFAULT 0,
      sold_out    INTEGER NOT NULL DEFAULT 0,
      featured    INTEGER NOT NULL DEFAULT 0
    )
  `);
  db.prepare(`
    INSERT INTO MENU_ITEMS (id, category, name, price, available, sold_out)
    VALUES (1, 'Cakes', 'Sold out cake', 500, 1, 1),
           (2, 'Drinks', 'Available coffee', 300, 1, 0),
           (3, 'Drinks', 'Venue-hidden tea', 200, 0, 0)
  `).run();
  db.close();

  const script = `
    import { db, STOCK_STATES } from './src/db.js';
    const rows = db.prepare('SELECT id, stock_state, sold_out, available FROM MENU_ITEMS ORDER BY id').all();
    const columns = db.prepare('PRAGMA table_info(MENU_ITEMS)').all().map((c) => c.name);
    console.log('MIG:' + JSON.stringify({ rows, columns, states: [...STOCK_STATES] }));
    db.close();
  `;
  function migrateOnce() {
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT,
      env: cleanEnv({ DATA_DIR: dir }),
      encoding: 'utf8'
    });
    assert.equal(run.status, 0, run.stderr);
    const marked = run.stdout.split(/\r?\n/).find((line) => line.startsWith('MIG:'));
    assert.ok(marked, 'the child reported the migrated rows');
    return JSON.parse(marked.slice('MIG:'.length));
  }

  const first = migrateOnce();
  assert.deepEqual(first.states, ['available', 'low', 'finished']);
  assert.ok(first.columns.includes('stock_state'), 'the additive column was added');
  assert.ok(first.columns.includes('sold_out'), 'the old column is kept');
  assert.deepEqual(first.rows, [
    { id: 1, stock_state: 'finished', sold_out: 1, available: 1 },
    { id: 2, stock_state: 'available', sold_out: 0, available: 1 },
    { id: 3, stock_state: 'available', sold_out: 0, available: 0 }
  ], 'sold-out rows become finished and venue availability is untouched');

  const edit = new DatabaseSync(join(dir, 'orders.db'));
  try {
    edit.prepare("UPDATE MENU_ITEMS SET stock_state = 'low', sold_out = 0 WHERE id = 2").run();
  } finally {
    edit.close();
  }

  const second = migrateOnce();
  assert.deepEqual(second.rows, [
    { id: 1, stock_state: 'finished', sold_out: 1, available: 1 },
    { id: 2, stock_state: 'low', sold_out: 0, available: 1 },
    { id: 3, stock_state: 'available', sold_out: 0, available: 0 }
  ], 'a second boot does not reset low or repeat the backfill');
});

test('restore-check looks under BACKUP_ROOT and accepts an absolute path', () => {
  const root = mkdtempSync(join(TEMP_ROOT, 'backup-root-'));
  const first = runScript(['scripts/backup.js', 'first'], { DATA_DIR, BACKUP_ROOT: root });
  assert.equal(first.status, 0, first.stderr);
  const second = runScript(['scripts/backup.js', 'second'], { DATA_DIR, BACKUP_ROOT: root });
  assert.equal(second.status, 0, second.stderr);

  const names = readdirSync(root).filter((name) => name.startsWith('data-backup-'));
  assert.equal(names.length, 2, 'two backups were written under BACKUP_ROOT');
  const firstDir = join(root, names.find((name) => name.endsWith('-first')));
  const secondDir = join(root, names.find((name) => name.endsWith('-second')));

  const now = Date.now();
  utimesSync(firstDir, new Date(now - 60000), new Date(now - 60000));
  utimesSync(secondDir, new Date(now - 30000), new Date(now - 30000));

  const newest = runScript(['scripts/restore-check.js'], { DATA_DIR, BACKUP_ROOT: root });
  assert.equal(newest.status, 0, newest.stderr);
  assert.ok(newest.stdout.includes(secondDir), 'the newest folder under BACKUP_ROOT was chosen');
  assert.ok(
    !newest.stdout.includes(join(ROOT, 'data-backup-')),
    'the application folder was not scanned when BACKUP_ROOT was set'
  );

  const absolute = runScript(['scripts/restore-check.js', firstDir], { DATA_DIR, BACKUP_ROOT: root });
  assert.equal(absolute.status, 0, absolute.stderr);
  assert.ok(absolute.stdout.includes(firstDir), 'an absolute Windows path is used as given');
});

test('an empty backup fails when the live database has orders', () => {
  const dir = mkdtempSync(join(TEMP_ROOT, 'empty-backup-with-live-orders-'));
  createEmptyBackup(dir);
  const run = runScript(['scripts/restore-check.js', join(dir, 'orders.db')], { DATA_DIR });
  assert.equal(run.status, 1, 'an empty copy is refused while live orders exist');
  assert.match(run.stderr, /The copy contains no orders/);
  assert.match(run.stderr, /the live database has \d+/);
});

test('an empty backup passes with a note when the live database is empty', () => {
  const dir = mkdtempSync(join(TEMP_ROOT, 'empty-backup-empty-live-'));
  createEmptyBackup(dir);
  const live = mkdtempSync(join(TEMP_ROOT, 'empty-live-db-'));
  createEmptyLiveDb(live);

  const run = runScript(['scripts/restore-check.js', join(dir, 'orders.db')], { DATA_DIR: live });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /the live database in DATA_DIR has/);
  assert.match(run.stdout, /none either/);
  assert.match(run.stdout, /The backup opens and reads/);
});

test('an empty backup fails with the wrong-folder message when DATA_DIR has no database', () => {
  const dir = mkdtempSync(join(TEMP_ROOT, 'empty-backup-missing-live-'));
  createEmptyBackup(dir);
  const live = join(TEMP_ROOT, 'no-live-database-here');

  const run = runScript(['scripts/restore-check.js', join(dir, 'orders.db')], { DATA_DIR: live });
  assert.equal(run.status, 1, 'an absent live database is not a pass');
  assert.match(run.stderr, /No live database found in DATA_DIR - wrong folder\?/);
});

test('nightly takes a backup, passes the restore check and copies it to USB', () => {
  const root = mkdtempSync(join(TEMP_ROOT, 'nightly-pass-root-'));
  const usb = mkdtempSync(join(TEMP_ROOT, 'nightly-pass-usb-'));

  const run = runScript(['scripts/nightly.js'], {
    DATA_DIR, BACKUP_ROOT: root, BACKUP_COPY_DIR: usb
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Local: PASS - /);
  assert.match(run.stdout, /Restore check: PASS/);
  assert.match(run.stdout, /USB: copied to /);
  assert.match(run.stdout, /^\s*PASS\s*$/m);

  const names = nightlyDirectories(root);
  assert.equal(names.length, 1, 'one nightly folder was written');
  const backup = join(root, names[0]);
  for (const file of ['orders.db', 'config.json', 'menu.json', '.nightly-backup.json']) {
    assert.ok(existsSync(join(backup, file)), `${file} is in the backup`);
  }
  assert.ok(!existsSync(join(backup, '.session-secret')), 'the session secret is never copied');
  assert.ok(existsSync(join(usb, names[0], 'orders.db')), 'the USB copy holds the database');

  const checked = runScript(['scripts/restore-check.js', backup], { DATA_DIR, BACKUP_ROOT: root });
  assert.equal(checked.status, 0, checked.stderr);
});

test('nightly refuses a drive root, the live DATA_DIR, the app folder or a folder inside the repo', () => {
  const cases = [
    ['drive root', parse(ROOT).root, /drive root/],
    ['live DATA_DIR', DATA_DIR, /live DATA_DIR/],
    ['application folder and repository', ROOT, /application folder and repository/],
    ['inside the repository', join(ROOT, 'nightly-inside-repo-refusal'), /inside the repository/]
  ];
  const before = nightlyDirectories(ROOT);

  for (const [label, root, pattern] of cases) {
    const run = runScript(['scripts/nightly.js'], { DATA_DIR, BACKUP_ROOT: root });
    assert.equal(run.status, 1, label);
    assert.match(run.stderr, /Local: FAIL/, label);
    assert.match(run.stderr, pattern, label);
    assert.match(run.stderr, /USB: not attempted/, label);
    assert.ok(
      !`${run.stdout}${run.stderr}`.includes('Backing up the database'),
      `${label}: backup.js was never started`
    );
  }

  assert.deepEqual(nightlyDirectories(ROOT), before, 'nothing was written into the repository');
});

test('retention keeps the newest 14 marked nightly folders and leaves every other folder alone', () => {
  const root = mkdtempSync(join(TEMP_ROOT, 'nightly-retention-root-'));
  const base = Date.now() - 60 * 60 * 1000;
  const oldNames = [];
  for (let i = 0; i < 15; i += 1) {
    const name = `data-backup-20260101-${100000 + i}-nightly`;
    oldNames.push(name);
    makeMarkedNightly(root, name, base + i * 1000);
  }

  const unmarked = 'data-backup-20260101-999999-nightly';
  mkdirSync(join(root, unmarked));
  const manual = join(root, 'data-backup-manual');
  mkdirSync(manual);
  const nested = join(manual, 'nested', 'data-backup-20260101-888888-nightly');
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(nested, '.nightly-backup.json'), '{"kind":"classic-cafe-nightly-backup"}\n');

  const run = runScript(['scripts/nightly.js'], { DATA_DIR, BACKUP_ROOT: root });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /removed 2/);

  const after = nightlyDirectories(root);
  const marked = after.filter((name) => existsSync(join(root, name, '.nightly-backup.json')));
  assert.equal(marked.length, 14, 'the newest 14 marked nightly folders remain');
  assert.ok(existsSync(join(root, oldNames[0])) === false, 'the oldest marked folder was removed');
  assert.ok(existsSync(join(root, oldNames[1])) === false, 'the second oldest marked folder was removed');
  for (const name of oldNames.slice(2)) {
    assert.ok(existsSync(join(root, name)), `${name} is still there`);
  }
  assert.ok(existsSync(join(root, unmarked)), 'an unmarked folder is never deleted');
  assert.ok(existsSync(manual), 'a manual backup folder is never deleted');
  assert.ok(existsSync(nested), 'a nested folder is never a direct child candidate');

  const newName = after.find((name) => !oldNames.includes(name) && name !== unmarked);
  assert.ok(newName, 'the new backup is present');
  assert.ok(existsSync(join(root, newName, '.nightly-backup.json')), 'the newest backup was not deleted');
});

test('nightly deletes nothing when the new backup fails its restore check', () => {
  const root = mkdtempSync(join(TEMP_ROOT, 'nightly-no-prune-root-'));
  const first = makeMarkedNightly(root, 'data-backup-20260101-000000-nightly', Date.now() - 2000);
  const second = makeMarkedNightly(root, 'data-backup-20260101-000001-nightly', Date.now() - 1000);
  const pretend = join(root, 'pretend-new-backup');
  mkdirSync(pretend);

  const script = `
    import { runNightly } from './scripts/nightly.js';
    const code = runNightly({
      root: process.argv[1],
      copyRoot: null,
      runBackup: () => process.argv[2],
      runRestoreCheck: () => ({ ok: false, status: 1 }),
      prune: () => { console.log('PRUNE CALLED'); return { kept: 0, deleted: [] }; },
      copyBackup: () => { console.log('USB CALLED'); return process.argv[2]; }
    });
    process.exit(code);
  `;
  const run = runScript(
    ['--input-type=module', '-e', script, root, pretend],
    { DATA_DIR: mkdtempSync(join(TEMP_ROOT, 'nightly-no-prune-data-')) }
  );
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /Local: FAIL - restore check failed/);
  assert.match(run.stderr, /USB: not attempted/);
  assert.ok(!run.stdout.includes('PRUNE CALLED'), 'retention was not reached');
  assert.ok(!run.stdout.includes('USB CALLED'), 'the USB copy was not attempted');
  assert.ok(existsSync(first), 'the older backup was not deleted');
  assert.ok(existsSync(second), 'the second older backup was not deleted');
});

test('restore-copy refuses every unsafe target and never touches live data', () => {
  const root = mkdtempSync(join(TEMP_ROOT, 'restore-copy-source-root-'));
  const backupRun = runScript(['scripts/backup.js', 'restore-copy-source'], {
    DATA_DIR, BACKUP_ROOT: root
  });
  assert.equal(backupRun.status, 0, backupRun.stderr);
  const sourceName = readdirSync(root).find((name) => name.endsWith('-restore-copy-source'));
  const source = join(root, sourceName);
  const liveBefore = readDatabase((db) => db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n);

  const nonEmpty = mkdtempSync(join(TEMP_ROOT, 'restore-copy-non-empty-'));
  const keep = join(nonEmpty, 'keep.txt');
  writeFileSync(keep, 'keep me');
  const refusedNonEmpty = runScript(['scripts/restore-copy.js', source, nonEmpty], { DATA_DIR });
  assert.equal(refusedNonEmpty.status, 1);
  assert.match(refusedNonEmpty.stderr, /not empty/);
  assert.ok(existsSync(keep), 'the existing target file was not overwritten');

  const refusedLive = runScript(['scripts/restore-copy.js', source, DATA_DIR], { DATA_DIR });
  assert.equal(refusedLive.status, 1);
  assert.match(refusedLive.stderr, /live DATA_DIR/);

  const insideLive = join(DATA_DIR, 'restore-rehearsal-refused');
  const refusedInsideLive = runScript(['scripts/restore-copy.js', source, insideLive], { DATA_DIR });
  assert.equal(refusedInsideLive.status, 1);
  assert.match(refusedInsideLive.stderr, /inside the live DATA_DIR/);
  assert.ok(!existsSync(insideLive), 'nothing was created inside the live data folder');

  const insideRepo = join(ROOT, `restore-copy-refused-${process.pid}`);
  const refusedInsideRepo = runScript(['scripts/restore-copy.js', source, insideRepo], { DATA_DIR });
  assert.equal(refusedInsideRepo.status, 1);
  assert.match(refusedInsideRepo.stderr, /inside the repository/);
  assert.ok(!existsSync(insideRepo), 'nothing was created inside the repository');

  const targetFile = join(TEMP_ROOT, 'restore-copy-target-file.txt');
  writeFileSync(targetFile, 'not a folder');
  const refusedFile = runScript(['scripts/restore-copy.js', source, targetFile], { DATA_DIR });
  assert.equal(refusedFile.status, 1);
  assert.match(refusedFile.stderr, /is a file/);

  const missing = runScript(
    ['scripts/restore-copy.js', join(TEMP_ROOT, 'no-such-backup-folder'), join(TEMP_ROOT, 'unused-target')],
    { DATA_DIR }
  );
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /No backup there/);

  const noArgs = runScript(['scripts/restore-copy.js'], { DATA_DIR });
  assert.equal(noArgs.status, 1);
  assert.match(noArgs.stderr, /Usage:/);

  assert.equal(
    readDatabase((db) => db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n),
    liveBefore,
    'the live database was not touched'
  );
});

test('restore-copy restores an identical separate copy and prints the counts', () => {
  const root = mkdtempSync(join(TEMP_ROOT, 'restore-copy-match-root-'));
  const backupRun = runScript(['scripts/backup.js', 'restore-copy-match'], {
    DATA_DIR, BACKUP_ROOT: root
  });
  assert.equal(backupRun.status, 0, backupRun.stderr);
  const sourceName = readdirSync(root).find((name) => name.endsWith('-restore-copy-match'));
  const source = join(root, sourceName);
  const target = join(TEMP_ROOT, `restore-copy-match-target-${process.pid}`);

  const liveBefore = readDatabase((db) => db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n);
  const run = runScript(['scripts/restore-copy.js', source, target], { DATA_DIR });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /integrity_check: ok/);
  assert.match(run.stdout, /orders\s+:\s+\d+/);
  assert.match(run.stdout, /accounts\s+:\s+\d+/);
  assert.ok(!existsSync(join(target, '.session-secret')), 'no session secret was copied');

  const readIds = (file) => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return db.prepare('SELECT id FROM ORDERS ORDER BY id').all().map((row) => row.id);
    } finally {
      db.close();
    }
  };
  const readAccounts = (file) => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return db.prepare('SELECT username FROM STAFF ORDER BY username').all().map((row) => row.username);
    } finally {
      db.close();
    }
  };

  const sourceFile = join(source, 'orders.db');
  const targetFile = join(target, 'orders.db');
  assert.deepEqual(readIds(targetFile), readIds(sourceFile), 'the order rows match the backup');
  assert.deepEqual(readAccounts(targetFile), readAccounts(sourceFile), 'the account rows match the backup');
  assert.deepEqual(
    readFileSync(join(target, 'config.json')),
    readFileSync(join(source, 'config.json')),
    'config.json matches the backup'
  );
  assert.ok(existsSync(join(target, 'menu.json')), 'menu.json was restored');

  assert.equal(
    readDatabase((db) => db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n),
    liveBefore,
    'the live database was not touched'
  );
});

test('backup preserves database, config, menu, menu photos and menu versions with checksums', () => {
  const src = makeBackupFixture(mkdtempSync(join(TEMP_ROOT, 'backup-complete-src-')));
  const root = mkdtempSync(join(TEMP_ROOT, 'backup-complete-root-'));
  const before = {
    config: fileSha256(join(src, 'config.json')),
    menu: fileSha256(join(src, 'menu.json')),
    secret: fileSha256(join(src, '.session-secret')),
    photos: treeSnapshot(join(src, 'menu-photos')),
    versions: treeSnapshot(join(src, 'menu-versions'))
  };

  const run = runScript(['scripts/backup.js', 'complete'], { DATA_DIR: src, BACKUP_ROOT: root });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /backup-manifest\.json checksums written/);

  const names = backupFolders(root);
  assert.equal(names.length, 1, 'one complete backup folder was written');
  assert.match(names[0], /^data-backup-\d{8}-\d{6}-complete$/);
  const backup = join(root, names[0]);
  assert.deepEqual(
    readdirSync(root).filter((name) => name.startsWith('.backup-staging-')),
    [],
    'no partial staging folder was left behind'
  );
  for (const file of ['orders.db', 'config.json', 'menu.json', 'backup-manifest.json']) {
    assert.ok(existsSync(join(backup, file)), `${file} is in the backup`);
  }
  assert.ok(!existsSync(join(backup, '.session-secret')), 'the session secret is never copied');
  assert.ok(!existsSync(join(backup, 'orders.db-wal')), 'the WAL file is not copied');
  assert.ok(!existsSync(join(backup, 'orders.db-shm')), 'the SHM file is not copied');

  assert.equal(fileSha256(join(backup, 'config.json')), before.config, 'config.json checksum matches');
  assert.equal(fileSha256(join(backup, 'menu.json')), before.menu, 'menu.json checksum matches');
  const backupPhotos = treeSnapshot(join(backup, 'menu-photos'));
  const backupVersions = treeSnapshot(join(backup, 'menu-versions'));
  assert.deepEqual(backupPhotos, before.photos, 'the complete photo tree matches including nested files');
  assert.deepEqual(backupVersions, before.versions, 'the complete version tree matches including nested files');
  assert.equal(Object.keys(backupPhotos.files).length, 3);
  assert.equal(Object.keys(backupVersions.files).length, 3);

  const manifest = JSON.parse(readFileSync(join(backup, 'backup-manifest.json'), 'utf8'));
  assert.equal(manifest.format, 'classic-cafe-backup');
  assert.equal(manifest.version, 1);
  assert.deepEqual(manifest.directories, [
    'menu-photos', 'menu-photos/archive', 'menu-versions', 'menu-versions/archive'
  ]);
  const listed = Object.fromEntries(manifest.files.map((entry) => [entry.path, entry.sha256]));
  assert.deepEqual(
    Object.keys(listed).sort(),
    [
      'config.json', 'menu.json', 'orders.db',
      ...Object.keys(before.photos.files).map((rel) => `menu-photos/${rel}`),
      ...Object.keys(before.versions.files).map((rel) => `menu-versions/${rel}`)
    ].sort()
  );
  for (const [rel, hash] of Object.entries(listed)) {
    assert.equal(hash, fileSha256(join(backup, rel)), `${rel} manifest checksum matches the backup`);
  }

  const dbCheck = readBackupDb(join(backup, 'orders.db'), (db) => ({
    integrity: db.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]),
    orders: db.prepare('SELECT id FROM ORDERS ORDER BY id').all().map((row) => row.id),
    lines: db.prepare('SELECT COUNT(*) AS n FROM ORDER_ITEMS').get().n
  }));
  assert.deepEqual(dbCheck.integrity, ['ok']);
  assert.deepEqual(dbCheck.orders, ['CC-0001']);
  assert.equal(dbCheck.lines, 1);
  assert.ok(!existsSync(join(backup, 'orders.db-wal')), 'VACUUM INTO produced one database file');

  assert.equal(fileSha256(join(src, 'config.json')), before.config, 'source config is untouched');
  assert.equal(fileSha256(join(src, 'menu.json')), before.menu, 'source menu is untouched');
  assert.equal(fileSha256(join(src, '.session-secret')), before.secret, 'source secret is untouched');
  assert.deepEqual(treeSnapshot(join(src, 'menu-photos')), before.photos, 'source photos are untouched');
  assert.deepEqual(treeSnapshot(join(src, 'menu-versions')), before.versions, 'source versions are untouched');

  const checked = runScript(['scripts/restore-check.js', backup], { DATA_DIR: src, BACKUP_ROOT: root });
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /backup manifest\s*:\s*present and verified/);
  assert.match(checked.stdout, /menu-photos\s*:\s*3 file\(s\), 1 folder\(s\)/);
  assert.match(checked.stdout, /menu-versions\s*:\s*3 file\(s\), 1 folder\(s\)/);
  assert.match(checked.stdout, /The backup opens and reads/);
});

test('restore-copy restores the complete dataset and menu photo references resolve', () => {
  const src = makeBackupFixture(mkdtempSync(join(TEMP_ROOT, 'backup-restore-src-')));
  const root = mkdtempSync(join(TEMP_ROOT, 'backup-restore-root-'));
  const backupRun = runScript(['scripts/backup.js', 'restore-complete'], { DATA_DIR: src, BACKUP_ROOT: root });
  assert.equal(backupRun.status, 0, backupRun.stderr);
  const backupName = backupFolders(root).find((name) => name.endsWith('-restore-complete'));
  assert.ok(backupName, 'the complete backup was written');
  const backup = join(root, backupName);
  const restored = join(TEMP_ROOT, `backup-restore-target-${process.pid}`);
  assert.ok(!existsSync(restored), 'the restore target starts absent');

  const sourceBefore = {
    config: fileSha256(join(src, 'config.json')),
    menu: fileSha256(join(src, 'menu.json')),
    photos: treeSnapshot(join(src, 'menu-photos')),
    versions: treeSnapshot(join(src, 'menu-versions'))
  };
  const liveOrdersBefore = readDatabase((db) => db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n);

  const run = runScript(['scripts/restore-copy.js', backup, restored], { DATA_DIR: src });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /integrity_check: ok/);
  assert.match(run.stdout, /orders\s+:\s+1/);
  assert.match(run.stdout, /menu-photos\s*:\s*3 file\(s\)/);
  assert.match(run.stdout, /menu-versions\s*:\s*3 file\(s\)/);
  assert.match(run.stdout, /The restored copy opens and reads/);
  assert.ok(!existsSync(join(restored, '.session-secret')), 'no session secret was restored');
  assert.ok(!existsSync(join(restored, 'backup-manifest.json')), 'the manifest is not placed in DATA_DIR');

  assert.equal(fileSha256(join(restored, 'config.json')), sourceBefore.config, 'config.json matches');
  assert.equal(fileSha256(join(restored, 'menu.json')), sourceBefore.menu, 'menu.json matches');
  assert.deepEqual(
    treeSnapshot(join(restored, 'menu-photos')),
    sourceBefore.photos,
    'all photo files including nested files match their original checksums'
  );
  assert.deepEqual(
    treeSnapshot(join(restored, 'menu-versions')),
    sourceBefore.versions,
    'all version snapshots including nested files match their original checksums'
  );

  const restoredDb = readBackupDb(join(restored, 'orders.db'), (db) => ({
    integrity: db.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]),
    orders: db.prepare('SELECT id FROM ORDERS ORDER BY id').all().map((row) => row.id),
    lines: db.prepare('SELECT COUNT(*) AS n FROM ORDER_ITEMS').get().n
  }));
  assert.deepEqual(restoredDb.integrity, ['ok']);
  assert.deepEqual(restoredDb.orders, ['CC-0001']);
  assert.equal(restoredDb.lines, 1);

  const restoredMenu = JSON.parse(readFileSync(join(restored, 'menu.json'), 'utf8'));
  const refs = restoredMenu.items
    .map((item) => item.photo ?? item.image_url)
    .filter((value) => typeof value === 'string' && value.startsWith('/menu-photo/'));
  assert.deepEqual(refs, [`/menu-photo/${BACKUP_CARD_PHOTO}`]);
  for (const ref of refs) {
    const name = ref.slice('/menu-photo/'.length);
    const card = join(restored, 'menu-photos', name);
    const large = join(restored, 'menu-photos', name.replace(/\.webp$/, '-lg.webp'));
    assert.ok(existsSync(card), `menu reference ${ref} resolves to a restored card photo`);
    assert.ok(existsSync(large), `menu reference ${ref} resolves to a restored large photo`);
    assert.equal(fileSha256(card), sourceBefore.photos.files[name]);
    assert.equal(
      fileSha256(large),
      sourceBefore.photos.files[name.replace(/\.webp$/, '-lg.webp')]
    );
  }

  assert.equal(fileSha256(join(src, 'config.json')), sourceBefore.config, 'source config is untouched');
  assert.equal(fileSha256(join(src, 'menu.json')), sourceBefore.menu, 'source menu is untouched');
  assert.deepEqual(treeSnapshot(join(src, 'menu-photos')), sourceBefore.photos, 'source photos untouched');
  assert.deepEqual(treeSnapshot(join(src, 'menu-versions')), sourceBefore.versions, 'source versions untouched');
  assert.equal(
    readDatabase((db) => db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n),
    liveOrdersBefore,
    'the working test DATA_DIR database was not touched'
  );
  assert.equal(readFileSync(join(DATA_DIR, 'config.json'), 'utf8'), configText, 'working config untouched');
});

test('backup and restore tolerate missing optional photo and version directories', () => {
  const src = makeBackupFixture(
    mkdtempSync(join(TEMP_ROOT, 'backup-missing-optional-src-')),
    { photos: false, versions: false }
  );
  const root = mkdtempSync(join(TEMP_ROOT, 'backup-missing-optional-root-'));
  assert.ok(!existsSync(join(src, 'menu-photos')));
  assert.ok(!existsSync(join(src, 'menu-versions')));

  const run = runScript(['scripts/backup.js', 'no-optional'], { DATA_DIR: src, BACKUP_ROOT: root });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /skipped menu-photos - not on disk/);
  assert.match(run.stdout, /skipped menu-versions - not on disk/);
  const backup = join(root, backupFolders(root).find((name) => name.endsWith('-no-optional')));
  assert.ok(!existsSync(join(backup, 'menu-photos')), 'no empty photo folder is invented');
  assert.ok(!existsSync(join(backup, 'menu-versions')), 'no empty version folder is invented');
  const manifest = JSON.parse(readFileSync(join(backup, 'backup-manifest.json'), 'utf8'));
  assert.deepEqual(manifest.directories, []);
  assert.deepEqual(manifest.files.map((entry) => entry.path).sort(), ['config.json', 'menu.json', 'orders.db']);

  const checked = runScript(['scripts/restore-check.js', backup], { DATA_DIR: src, BACKUP_ROOT: root });
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /menu-photos\s*:\s*not present \(optional\)/);
  assert.match(checked.stdout, /menu-versions\s*:\s*not present \(optional\)/);

  const restored = join(TEMP_ROOT, `backup-missing-optional-target-${process.pid}`);
  const copy = runScript(['scripts/restore-copy.js', backup, restored], { DATA_DIR: src });
  assert.equal(copy.status, 0, copy.stderr);
  assert.match(copy.stdout, /not in the backup: menu-photos/);
  assert.match(copy.stdout, /not in the backup: menu-versions/);
  assert.ok(!existsSync(join(restored, 'menu-photos')), 'missing photo folder stays absent');
  assert.ok(!existsSync(join(restored, 'menu-versions')), 'missing version folder stays absent');
  assert.equal(fileSha256(join(restored, 'config.json')), fileSha256(join(src, 'config.json')));
  assert.equal(fileSha256(join(restored, 'menu.json')), fileSha256(join(src, 'menu.json')));
  assert.equal(readBackupDb(join(restored, 'orders.db'), (db) => db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n), 1);
});

test('backup refuses a BACKUP_ROOT inside the live DATA_DIR', () => {
  const src = makeBackupFixture(mkdtempSync(join(TEMP_ROOT, 'backup-inside-live-src-')));
  const inside = join(src, 'backups');
  const run = runScript(['scripts/backup.js', 'inside-live'], { DATA_DIR: src, BACKUP_ROOT: inside });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /BACKUP_ROOT is inside DATA_DIR/);
  assert.ok(!existsSync(inside), 'nothing was written inside the live data folder');
});

test('nightly preserves menu photos and menu versions in local and USB copies', () => {
  const src = makeBackupFixture(mkdtempSync(join(TEMP_ROOT, 'nightly-complete-src-')));
  const root = mkdtempSync(join(TEMP_ROOT, 'nightly-complete-root-'));
  const usb = mkdtempSync(join(TEMP_ROOT, 'nightly-complete-usb-'));
  const run = runScript(['scripts/nightly.js'], {
    DATA_DIR: src,
    BACKUP_ROOT: root,
    BACKUP_COPY_DIR: usb
  });
  assert.equal(run.status, 0, run.stderr);
  const names = nightlyDirectories(root);
  assert.equal(names.length, 1);
  const backup = join(root, names[0]);
  assert.ok(existsSync(join(backup, 'backup-manifest.json')));
  assert.deepEqual(
    treeSnapshot(join(backup, 'menu-photos')),
    treeSnapshot(join(src, 'menu-photos')),
    'local nightly backup has the complete photo tree'
  );
  assert.deepEqual(
    treeSnapshot(join(backup, 'menu-versions')),
    treeSnapshot(join(src, 'menu-versions')),
    'local nightly backup has the complete version tree'
  );
  assert.deepEqual(
    treeSnapshot(join(usb, names[0], 'menu-photos')),
    treeSnapshot(join(src, 'menu-photos')),
    'USB copy has the complete photo tree'
  );
  assert.deepEqual(
    treeSnapshot(join(usb, names[0], 'menu-versions')),
    treeSnapshot(join(src, 'menu-versions')),
    'USB copy has the complete version tree'
  );
});

test('restore-check and restore-copy reject incomplete or invalid backups', () => {
  const src = makeBackupFixture(mkdtempSync(join(TEMP_ROOT, 'backup-invalid-src-')));
  const root = mkdtempSync(join(TEMP_ROOT, 'backup-invalid-root-'));
  const sourceRun = runScript(['scripts/backup.js', 'invalid-source'], { DATA_DIR: src, BACKUP_ROOT: root });
  assert.equal(sourceRun.status, 0, sourceRun.stderr);
  const sourceBackup = join(root, backupFolders(root).find((name) => name.endsWith('-invalid-source')));

  const copyBackup = (label) => {
    const holder = mkdtempSync(join(TEMP_ROOT, `backup-invalid-${label}-`));
    const copy = join(holder, 'data-backup-copy');
    cpSync(sourceBackup, copy, { recursive: true });
    return { holder, copy };
  };
  const assertRejected = (label, backupDir, expectation) => {
    const check = runScript(['scripts/restore-check.js', backupDir], { DATA_DIR: src, BACKUP_ROOT: root });
    assert.equal(check.status, 1, `${label}: restore-check refuses the backup`);
    assert.match(check.stderr, expectation);
    const target = join(TEMP_ROOT, `backup-rejected-${label}-${process.pid}`);
    assert.ok(!existsSync(target), `${label}: target starts absent`);
    const copy = runScript(['scripts/restore-copy.js', backupDir, target], { DATA_DIR: src });
    assert.equal(copy.status, 1, `${label}: restore-copy refuses the backup`);
    assert.match(copy.stderr, /incomplete or invalid/);
    assert.ok(!existsSync(target), `${label}: no target folder was created`);
  };

  {
    const { copy } = copyBackup('missing-referenced-photo');
    rmSync(join(copy, 'menu-photos', BACKUP_CARD_PHOTO));
    assertRejected('missing-referenced-photo', copy, /missing file listed in backup-manifest\.json: menu-photos\/menu-1-v1700000000000-a1b2c3d4\.webp/);
    const check = runScript(['scripts/restore-check.js', copy], { DATA_DIR: src, BACKUP_ROOT: root });
    assert.match(check.stderr, /references a missing photo/);
  }
  {
    const { copy } = copyBackup('missing-nested-photo');
    rmSync(join(copy, 'menu-photos', BACKUP_NESTED_PHOTO));
    assertRejected('missing-nested-photo', copy, /missing file listed in backup-manifest\.json: menu-photos\/archive\/old-card-01234567\.webp/);
  }
  {
    const { copy } = copyBackup('checksum-mismatch');
    const corrupt = join(copy, 'menu-photos', BACKUP_LARGE_PHOTO);
    const bytes = readFileSync(corrupt);
    bytes[20] ^= 0xff;
    writeFileSync(corrupt, bytes);
    assertRejected('checksum-mismatch', copy, /checksum mismatch for menu-photos\/menu-1-v1700000000000-a1b2c3d4-lg\.webp/);
  }
  {
    const { copy } = copyBackup('missing-photo-directory');
    rmSync(join(copy, 'menu-photos'), { recursive: true, force: true });
    assertRejected('missing-photo-directory', copy, /missing directory listed in backup-manifest\.json: menu-photos/);
  }
  {
    const { holder, copy } = copyBackup('path-traversal');
    const manifestPath = join(copy, 'backup-manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.files.push({
      path: '../escaped.webp',
      size: 1,
      sha256: '0'.repeat(64)
    });
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    assertRejected('path-traversal', copy, /unsafe file path: \.\.\/escaped\.webp/);
    assert.ok(!existsSync(join(holder, 'escaped.webp')), 'no file was written outside the backup folder');
  }
  {
    const { copy } = copyBackup('invalid-manifest-json');
    writeFileSync(join(copy, 'backup-manifest.json'), '{not json');
    assertRejected('invalid-manifest-json', copy, /backup-manifest\.json is not valid JSON/);
  }
  {
    const { copy } = copyBackup('legacy-missing-photo');
    rmSync(join(copy, 'backup-manifest.json'));
    rmSync(join(copy, 'menu-photos', BACKUP_CARD_PHOTO));
    assertRejected('legacy-missing-photo', copy, /references a missing photo/);
  }
  assert.ok(!existsSync(join(src, '.session-secret')) === false, 'the source fixture still exists untouched');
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

/* ------------------------------------------- Slice 6A: manager menu editor */

test('menu editing is manager-only and refuses every other role', async () => {
  await signIn('winta');
  await signIn('kebede');
  await signIn('omar', OMAR_NEW);
  const item = await menuItem();
  const beforePrice = item.price;
  const beforeRows = auditRows().filter((row) => /^menu\./.test(row.action)).length;

  const anonymous = await menuEdit(null, { price: beforePrice + 1 });
  assert.equal(anonymous.status, 401, 'anonymous menu edit is refused');
  assert.equal(anonymous.body.code, 'UNAUTHENTICATED');

  for (const [label, cookie] of [
    ['waiter', cookies.winta],
    ['kitchen', cookies.kebede],
    ['owner', cookies.omar],
    ['unknown role', cookies.nobody]
  ]) {
    const refused = await menuEdit(cookie, { price: beforePrice + 1 });
    assert.equal(refused.status, 403, `${label} is refused`);
    assert.equal(refused.body.code, 'FORBIDDEN', `${label} carries the stable code`);
  }

  assert.equal((await menuItem()).price, beforePrice, 'no refused role changed the price');
  assert.equal(
    auditRows().filter((row) => /^menu\./.test(row.action)).length,
    beforeRows,
    'no refused role wrote a menu audit row'
  );
});

test('menu price editing is whole birr from 1 to 100000 and old orders keep their saved price', async () => {
  await signIn('makeda', MAKEDA_SCRIPT);
  const oldOrder = await createStaffOrder(cookies.makeda);
  assert.equal(oldOrder.status, 201, JSON.stringify(oldOrder.body));
  menuOldOrderId = oldOrder.body.order.id;

  assert.equal((await menuItem()).price, itemPrice, 'the fixture starts at the seeded price');

  for (const price of [0, PRICE_MAX + 1, 1.5, '650', null]) {
    const refused = await menuEdit(cookies.makeda, { price });
    assert.equal(refused.status, 400, `price ${String(price)} is refused`);
    assert.equal(refused.body.code, 'BAD_PRICE', `price ${String(price)} has a stable code`);
  }
  assert.equal((await menuItem()).price, itemPrice, 'a refused price changes nothing');

  for (const price of [PRICE_MIN, PRICE_MAX]) {
    const saved = await menuEdit(cookies.makeda, { price });
    assert.equal(saved.status, 200, `${price} is accepted: ${JSON.stringify(saved.body)}`);
    assert.deepEqual(saved.body.changed, ['price']);
    assert.equal((await menuItem()).price, price, `${price} is served by the API`);
    assert.equal(menuFileItem(DATA_DIR).price, price, `${price} is written to DATA_DIR/menu.json`);
  }

  menuTargetPrice = [itemPrice + 1, itemPrice - 1, PRICE_MIN, PRICE_MAX - 2]
    .find((price) => price >= PRICE_MIN && price <= PRICE_MAX && price !== PRICE_MAX);
  const saved = await menuEdit(cookies.makeda, { price: menuTargetPrice });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal((await menuItem()).price, menuTargetPrice);
  const publicAfterPrice = await api('/api/public/menu');
  assert.equal(
    publicAfterPrice.body.items.find((entry) => entry.id === itemId)?.price,
    menuTargetPrice,
    'a price edit is visible on the public menu immediately'
  );

  const same = await menuEdit(cookies.makeda, { price: menuTargetPrice });
  assert.equal(same.status, 200);
  assert.deepEqual(same.body.changed, [], 'saving the same price writes no audit row');

  const newOrder = await createStaffOrder(cookies.makeda);
  assert.equal(newOrder.status, 201, JSON.stringify(newOrder.body));
  menuNewOrderId = newOrder.body.order.id;

  const oldRead = await api(`/api/orders/${menuOldOrderId}`, { cookie: cookies.makeda });
  assert.equal(oldRead.status, 200, JSON.stringify(oldRead.body));
  assert.equal(oldRead.body.order.items[0].price, itemPrice, 'the old order keeps its saved line price');
  assert.equal(oldRead.body.order.total, itemPrice, 'the old total is unchanged');

  const newRead = await api(`/api/orders/${menuNewOrderId}`, { cookie: cookies.makeda });
  assert.equal(newRead.status, 200, JSON.stringify(newRead.body));
  assert.equal(newRead.body.order.items[0].price, menuTargetPrice, 'a new order uses the new price');

  const rows = auditRows()
    .filter((row) => row.subject === String(itemId) && row.action === 'menu.price_changed');
  const last = rows[rows.length - 1];
  assert.ok(last, 'the price edit is in the audit log');
  assert.equal(last.actor, 'makeda');
  assert.equal(last.actor_name, 'Makeda Manager');
  assert.equal(last.role, 'manager');
  assert.equal(last.subject, String(itemId));
  assert.deepEqual(JSON.parse(last.before_json), { price: PRICE_MAX });
  assert.deepEqual(JSON.parse(last.after_json), { price: menuTargetPrice });
});

test('menu photo editing validates both sizes, ignores client names and serves safely', async () => {
  await signIn('makeda', MAKEDA_SCRIPT);
  const upload = photoPayload();
  const saved = await menuEdit(cookies.makeda, {
    photo: { ...upload, filename: '../../evil.webp', name: 'chosen-by-client.webp' }
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.changed, ['photo']);
  menuPhotoUrl = saved.body.item.image_url;
  assert.match(
    menuPhotoUrl,
    new RegExp(`^/menu-photo/menu-${itemId}-v\\d+-[a-f0-9]{8}\\.webp$`),
    'the server generated the filename'
  );
  assert.ok(!menuPhotoUrl.includes('evil') && !menuPhotoUrl.includes('chosen-by-client'));

  const cardName = menuPhotoUrl.split('/').pop();
  const largeUrl = menuPhotoUrl.replace(/\.webp$/, '-lg.webp');
  const largeName = largeUrl.split('/').pop();
  assert.ok(existsSync(join(DATA_DIR, MENU_PHOTO_DIR, cardName)), 'the card file is under DATA_DIR');
  assert.ok(existsSync(join(DATA_DIR, MENU_PHOTO_DIR, largeName)), 'the large file is under DATA_DIR');
  assert.equal((await menuItem()).image_url, menuPhotoUrl);
  assert.equal(menuFileItem(DATA_DIR).photo, menuPhotoUrl, 'the menu file points at the new photo');
  const publicPhoto = await api('/api/public/menu');
  const publicPhotoItem = publicPhoto.body.items.find((entry) => entry.id === itemId);
  assert.equal(publicPhotoItem.cardPhotoUrl, menuPhotoUrl, 'the public menu exposes the uploaded card photo');
  assert.equal(publicPhotoItem.largePhotoUrl, largeUrl, 'the public menu exposes the uploaded large photo');

  const served = await rawGet(menuPhotoUrl);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('content-type'), 'image/webp');
  assert.match(served.headers.get('cache-control') ?? '', /immutable/);
  assert.equal(served.body.length, 128, 'the card bytes are served unchanged');
  const servedLarge = await rawGet(largeUrl);
  assert.equal(servedLarge.status, 200);
  assert.equal(servedLarge.headers.get('content-type'), 'image/webp');
  assert.equal(servedLarge.body.length, 256, 'the large bytes are served unchanged');

  const uploadRow = auditRows()
    .filter((row) => row.subject === String(itemId) && row.action === 'menu.photo_changed')
    .pop();
  assert.ok(uploadRow, 'the photo edit is in the audit log');
  assert.equal(uploadRow.actor, 'makeda');
  assert.equal(uploadRow.actor_name, 'Makeda Manager');
  assert.equal(uploadRow.role, 'manager');
  assert.deepEqual(JSON.parse(uploadRow.before_json), { photo: menuOriginalImage });
  assert.deepEqual(JSON.parse(uploadRow.after_json), { photo: menuPhotoUrl });

  const cases = [
    ['wrong type', {
      card: Buffer.from('not a webp').toString('base64'),
      large: photoPayload().large
    }, 'PHOTO_WRONG_TYPE'],
    ['wrong card size', photoPayload({ card: { width: 481, height: 360 } }), 'PHOTO_WRONG_SIZE'],
    ['wrong large size', photoPayload({ large: { width: 1024, height: 769 } }), 'PHOTO_WRONG_SIZE'],
    ['too big', photoPayload({ cardSize: PHOTO_MAX_BYTES + 1 }), 'PHOTO_TOO_LARGE'],
    ['missing large', { card: photoPayload().card }, 'BAD_PHOTO']
  ];
  for (const [label, photo, code] of cases) {
    const refused = await menuEdit(cookies.makeda, { photo });
    assert.equal(refused.status, 400, label);
    assert.equal(refused.body.code, code, label);
  }
  assert.equal((await menuItem()).image_url, menuPhotoUrl, 'a refused photo leaves the old one');

  for (const path of [
    '/menu-photo/..%2F..%2Fconfig.json',
    '/menu-photo/%2e%2e%5cconfig.json',
    '/menu-photo/%2e%2e%2f%2e%2e%2fdata%2fconfig.json',
    '/menu-photo/not-a-server-name.webp'
  ]) {
    const refused = await rawGet(path);
    assert.equal(refused.status, 404, `${path} is not a photo`);
  }

  const removed = await menuEdit(cookies.makeda, { photo: null });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.deepEqual(removed.body.changed, ['photo']);
  assert.equal(removed.body.item.image_url, null);
  assert.equal((await menuItem()).image_url, null, 'the guest menu shows no photo');
  const publicNoPhoto = await api('/api/public/menu');
  const publicNoPhotoItem = publicNoPhoto.body.items.find((entry) => entry.id === itemId);
  assert.equal(publicNoPhotoItem.cardPhotoUrl, null, 'no photo URL when the manager removed it');
  assert.equal(publicNoPhotoItem.largePhotoUrl, null, 'no large photo URL when the manager removed it');
  const removeRow = auditRows()
    .filter((row) => row.subject === String(itemId) && row.action === 'menu.photo_changed')
    .pop();
  assert.deepEqual(JSON.parse(removeRow.before_json), { photo: menuPhotoUrl });
  assert.deepEqual(JSON.parse(removeRow.after_json), { photo: null });
});

test('price and photo survive a restart, and a hand-restored version returns the old price', async () => {
  menuPersistPrice = menuTargetPrice >= PRICE_MAX ? PRICE_MAX - 1 : menuTargetPrice + 1;
  if (menuPersistPrice === menuTargetPrice) menuPersistPrice = PRICE_MIN;
  const payload = photoPayload({ cardSize: 192, largeSize: 384 });
  const saved = await menuEdit(cookies.makeda, {
    price: menuPersistPrice,
    photo: payload
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual([...saved.body.changed].sort(), ['photo', 'price']);
  menuPhotoUrl = saved.body.item.image_url;

  await restartServer();
  // Sessions live in memory, so the restarted process asks the manager to sign in again.
  await signIn('makeda', MAKEDA_SCRIPT);

  const afterRestart = await menuItem();
  assert.equal(afterRestart.price, menuPersistPrice, 'the price survives a restart');
  assert.equal(afterRestart.image_url, menuPhotoUrl, 'the photo survives a restart');
  const served = await rawGet(menuPhotoUrl);
  assert.equal(served.status, 200, 'the photo is served after a restart');
  assert.equal(served.body.length, 192);

  const oldRead = await api(`/api/orders/${menuOldOrderId}`, { cookie: cookies.makeda });
  assert.equal(oldRead.status, 200, JSON.stringify(oldRead.body));
  assert.equal(oldRead.body.order.items[0].price, itemPrice, 'the old order still has its price after a restart');
  const newRead = await api(`/api/orders/${menuNewOrderId}`, { cookie: cookies.makeda });
  assert.equal(newRead.status, 200, JSON.stringify(newRead.body));
  assert.equal(newRead.body.order.items[0].price, menuTargetPrice);

  /*
   * Undo the bad edit the way the runbook will: copy a menu-versions file over
   * DATA_DIR/menu.json by hand, then restart. Boot reseeds MENU_ITEMS from the
   * file, so the old price is what the board and the order route see again.
   */
  const versions = readdirSync(join(DATA_DIR, 'menu-versions')).sort();
  let restored = null;
  for (const name of versions) {
    const candidate = JSON.parse(readFileSync(join(DATA_DIR, 'menu-versions', name), 'utf8'));
    const entry = (candidate.items ?? []).find((item) => Number(item.id) === itemId);
    if (entry && entry.price === itemPrice && (entry.photo ?? entry.image_url ?? null) === menuOriginalImage) {
      restored = name;
    }
  }
  assert.ok(restored, 'a menu-versions file with the original price is on disk');
  copyFileSync(join(DATA_DIR, 'menu-versions', restored), join(DATA_DIR, 'menu.json'));

  await restartServer();
  await signIn('makeda', MAKEDA_SCRIPT);
  const afterRestore = await menuItem();
  assert.equal(afterRestore.price, itemPrice, 'the hand-restored file is the price a restart seeds');
  assert.equal(afterRestore.image_url, menuOriginalImage, 'the old photo reference is back');

  const oldReadAgain = await api(`/api/orders/${menuOldOrderId}`, { cookie: cookies.makeda });
  assert.equal(oldReadAgain.status, 200, JSON.stringify(oldReadAgain.body));
  assert.equal(oldReadAgain.body.order.items[0].price, itemPrice);
  const newReadAgain = await api(`/api/orders/${menuNewOrderId}`, { cookie: cookies.makeda });
  assert.equal(newReadAgain.status, 200, JSON.stringify(newReadAgain.body));
  assert.equal(
    newReadAgain.body.order.items[0].price,
    menuTargetPrice,
    'the order saved at the edited price still has that price'
  );
});

test('menu editing refuses a DATA_DIR that is unset or inside the repository', () => {
  assert.match(
    dataDirEditProblem(null, ROOT),
    /DATA_DIR is not set/,
    'an unset folder gets a clear message'
  );
  assert.match(
    dataDirEditProblem('', ROOT),
    /DATA_DIR is not set/,
    'an empty folder gets the same message'
  );
  assert.match(
    dataDirEditProblem(join(ROOT, 'data'), ROOT),
    /inside the application folder/,
    'the default repo/data folder is refused'
  );
  assert.match(
    dataDirEditProblem(ROOT, ROOT),
    /inside the application folder/,
    'the repository root is refused'
  );
  assert.equal(dataDirEditProblem(DATA_DIR, ROOT), null, 'the throwaway folder outside the repo is writable');
});

test('the manager price screen is manager-only, grouped by category and shows whole birr without commas', () => {
  const staffHtml = readFileSync(join(ROOT, 'public', 'staff.html'), 'utf8');
  const staffJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'staff.js'), 'utf8');
  const staffCss = readFileSync(join(ROOT, 'public', 'assets', 'css', 'staff.css'), 'utf8');

  for (const id of ['priceDialog', 'priceOld', 'priceInput', 'priceConfirm', 'priceConfirmSave', 'priceError']) {
    assert.ok(staffHtml.includes(`id="${id}"`), `staff.html has #${id}`);
  }
  const priceInputTag = staffHtml.match(/<input[^>]*id="priceInput"[^>]*>/)?.[0] ?? '';
  assert.match(priceInputTag, /type="number"/, 'the price field is numeric');
  assert.match(priceInputTag, /inputmode="numeric"/, 'a phone opens the number pad');
  assert.match(priceInputTag, /min="1"/);
  assert.match(priceInputTag, /max="100000"/);
  assert.match(priceInputTag, /step="1"/, 'only whole birr are allowed');
  assert.match(staffHtml, /id="priceError"[^>]*role="alert"/, 'the refusal is an alert');

  const formatSource = staffJs.match(/function formatWholeBirr\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(formatSource, 'formatWholeBirr() is present');
  const formatWholeBirr = new Function(
    'state',
    `${formatSource}\nreturn formatWholeBirr;`
  )({ config: { currency: { symbol: 'Br' } } });
  assert.equal(formatWholeBirr(2495), 'Br 2495', 'whole birr use the symbol with no thousands comma');
  assert.equal(formatWholeBirr(100000), 'Br 100000', 'large prices also have no comma');
  assert.ok(!formatWholeBirr(2495).includes(','), 'no thousands separator is drawn');

  const parseSource = staffJs.match(/function parseWholeBirr\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(parseSource, 'parseWholeBirr() is present');
  const parseWholeBirr = new Function(
    'PRICE_MIN', 'PRICE_MAX',
    `${parseSource}\nreturn parseWholeBirr;`
  )(1, 100000);
  assert.equal(parseWholeBirr('2495'), 2495);
  assert.equal(parseWholeBirr(' 7 '), 7);
  for (const bad of ['', '0', '-1', '1.5', '2,495', '100001', 'abc']) {
    assert.equal(parseWholeBirr(bad), null, `${JSON.stringify(bad)} is refused before saving`);
  }

  const canSource = staffJs.match(/function canEditPrices\(\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(canSource, 'canEditPrices() is present');
  const canEditFor = (staff, forcedPassword = false) =>
    new Function('state', `${canSource}\nreturn canEditPrices();`)({ staff, forcedPassword });
  assert.equal(canEditFor({ role: 'manager' }), true, 'manager sees price editing');
  for (const role of ['waiter', 'kitchen', 'owner', 'Barista', null]) {
    assert.equal(canEditFor(role ? { role } : null), false, `${role ?? 'no role'} does not see price editing`);
  }
  assert.equal(canEditFor({ role: 'manager' }, true), false, 'a forced-password session hides price editing');

  const renderSource = staffJs.match(/function renderMenuList\(\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(renderSource.includes('menu.categories'), 'menu items are grouped by category');
  assert.ok(renderSource.includes('menu.items.filter'), 'category groups come from the menu items');

  const menuRowSource = staffJs.match(/function menuRow\(item\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(menuRowSource, 'menuRow() is present');
  const menuThumbSource = staffJs.match(/function menuThumbHtml\(item\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(menuThumbSource, 'menuThumbHtml() is present');
  const photoCanSource = staffJs.match(/function canEditPhotos\(\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(photoCanSource, 'canEditPhotos() is present');
  const priceTextSource = staffJs.match(/const PRICE_TEXT = Object\.freeze\(\{[\s\S]*?\n\}\);/)?.[0] ?? '';
  assert.ok(priceTextSource, 'PRICE_TEXT labels are in one block');
  const PRICE_TEXT = new Function(`${priceTextSource}\nreturn PRICE_TEXT;`)();
  const photoTextSource = staffJs.match(/const PHOTO_TEXT = Object\.freeze\(\{[\s\S]*?\n\}\);/)?.[0] ?? '';
  assert.ok(photoTextSource, 'PHOTO_TEXT labels are in one block');
  const PHOTO_TEXT = new Function(`${photoTextSource}\nreturn PHOTO_TEXT;`)();
  const MENU_STATE_TEXT = { available: 'Available', low: 'Running low', finished: 'Finished', label: 'Availability: {name}' };
  const rowFor = (staff) => new Function(
    'state', 'escapeHtml', 'MENU_STATE_TEXT', 'PRICE_TEXT', 'PHOTO_TEXT',
    `${formatSource}\n${canSource}\n${photoCanSource}\n${menuThumbSource}\n${menuRowSource}\nreturn menuRow;`
  )(
    {
      staff,
      forcedPassword: false,
      config: { currency: { symbol: 'Br' } },
      i18n: { pick: (name) => name.en, secondaryOf: () => '', secondaryLanguage: 'am' }
    },
    (text) => String(text),
    MENU_STATE_TEXT,
    PRICE_TEXT,
    PHOTO_TEXT
  )({ id: 7, price: 2495, stockState: 'available', name: { en: 'Test dish' } });
  const managerRow = rowFor({ role: 'manager' });
  assert.ok(managerRow.includes('Br 2495'), 'the manager sees the current price as Br 2495');
  assert.ok(managerRow.includes('data-price="7"'), 'the manager gets a price button for the dish');
  assert.ok(managerRow.includes('Change price'), 'the button names the action');
  assert.ok(!managerRow.includes('2,495'), 'the menu row has no thousands comma');
  const kitchenRow = rowFor({ role: 'kitchen' });
  assert.ok(!kitchenRow.includes('data-price='), 'kitchen gets no price button');
  assert.ok(!kitchenRow.includes('Change price'), 'kitchen gets no price editor control');
  assert.ok(kitchenRow.includes('Br 2495'), 'kitchen sees the price read-only in the management table');

  assert.ok(staffJs.includes("method: 'PATCH'"), 'the editor uses the existing PATCH route');
  assert.ok(
    staffJs.includes('`/api/menu/items/${encodeURIComponent(p.itemId)}`'),
    'the editor targets the existing menu item route'
  );
  assert.match(
    staffJs,
    /function savePrice\(\) \{[\s\S]*?p\.step !== 'confirm'/,
    'saving waits for the confirmation step'
  );
  assert.ok(staffJs.includes('PRICE_TEXT.confirm'), 'the editor asks for confirmation before saving');
  assert.match(staffJs, /showPriceError\(message\)/, 'a server refusal is shown in the dialog');

  assert.ok(staffCss.includes('.menu__row--manager'), 'the manager row layout is styled');
  assert.match(staffCss, /\.menu__row--manager \{ flex-wrap: wrap/, 'price controls wrap on a phone');
  assert.match(staffCss, /\.menu__pricebtn \{[\s\S]*?min-height: 44px/, 'the price button is a phone-size target');
  assert.ok(staffCss.includes('#priceDialog'), 'the price dialog is styled');
  assert.match(staffCss, /#priceDialog \{[\s\S]*?width: min\(92vw, 420px\)/, 'the dialog fits a phone screen');
  assert.match(staffCss, /\.price__input \{[\s\S]*?min-height: 44px/, 'the price input is a phone-size target');
  assert.match(staffCss, /@media \(max-width: 380px\) \{[\s\S]*?\.price__foot/, 'the dialog footer adjusts for narrow phones');
});

test('the photo encoder center-crops 4:3, fits the 120 KB ceiling and matches the server contract', async () => {
  assert.deepEqual(
    { width: menuPhoto.PHOTO_CARD.width, height: menuPhoto.PHOTO_CARD.height },
    { width: PHOTO_CARD.width, height: PHOTO_CARD.height },
    'the browser card size matches the server'
  );
  assert.deepEqual(
    { width: menuPhoto.PHOTO_LARGE.width, height: menuPhoto.PHOTO_LARGE.height },
    { width: PHOTO_LARGE.width, height: PHOTO_LARGE.height },
    'the browser large size matches the server'
  );
  assert.equal(menuPhoto.PHOTO_MAX_BYTES, PHOTO_MAX_BYTES, 'the browser ceiling matches the server');

  assert.deepEqual(
    menuPhoto.centerCrop43(4000, 3000),
    { x: 0, y: 0, width: 4000, height: 3000 },
    'a 4:3 photo is used whole'
  );
  const wide = menuPhoto.centerCrop43(4000, 2000);
  assert.ok(Math.abs(wide.width / wide.height - 4 / 3) < 1e-9, 'a wide photo is cropped to 4:3');
  assert.equal(wide.height, 2000);
  assert.equal(wide.x, (4000 - wide.width) / 2, 'the wide crop is centered horizontally');
  assert.equal(wide.y, 0);
  const tall = menuPhoto.centerCrop43(3000, 4000);
  assert.equal(tall.width, 3000);
  assert.ok(Math.abs(tall.height - 2250) < 1e-9, 'a portrait photo is cropped to 4:3');
  assert.equal(tall.x, 0);
  assert.equal(tall.y, 875, 'the portrait crop is centered vertically');
  assert.equal(menuPhoto.centerCrop43(0, 100), null);
  assert.equal(menuPhoto.centerCrop43(100, -1), null);

  const canvases = [];
  const createCanvas = () => {
    const canvas = {
      width: 0,
      height: 0,
      drawn: null,
      types: [],
      qualities: [],
      getContext() {
        return {
          imageSmoothingEnabled: false,
          imageSmoothingQuality: 'low',
          drawImage(image, sx, sy, sw, sh, dx, dy, dw, dh) {
            canvas.drawn = {
              image, sx, sy, sw, sh, dx, dy, dw, dh,
              smoothing: this.imageSmoothingEnabled,
              smoothingQuality: this.imageSmoothingQuality
            };
          }
        };
      },
      toBlob(callback, type, quality) {
        canvas.types.push(type);
        canvas.qualities.push(quality);
        const size = canvas.width === PHOTO_LARGE.width ? 256 : 128;
        callback(new Blob([webpFixture(canvas.width, canvas.height, size)], { type: 'image/webp' }));
      }
    };
    canvases.push(canvas);
    return canvas;
  };

  const image = { fake: true };
  const crop = menuPhoto.centerCrop43(4000, 3000);
  const pair = await menuPhoto.encodePhotoPair({ image, crop, createCanvas });

  assert.equal(canvases.length, 2, 'one canvas is drawn for each required size');
  const [largeCanvas, cardCanvas] = canvases;
  assert.deepEqual(
    { width: largeCanvas.width, height: largeCanvas.height },
    { width: 1024, height: 768 },
    'the large canvas is exactly 1024x768'
  );
  assert.deepEqual(
    { width: cardCanvas.width, height: cardCanvas.height },
    { width: 480, height: 360 },
    'the card canvas is exactly 480x360'
  );
  for (const [canvas, width, height] of [[largeCanvas, 1024, 768], [cardCanvas, 480, 360]]) {
    assert.deepEqual(canvas.types, ['image/webp'], 'both canvases request WebP');
    assert.equal(canvas.drawn.image, image);
    assert.deepEqual(
      [canvas.drawn.sx, canvas.drawn.sy, canvas.drawn.sw, canvas.drawn.sh],
      [crop.x, crop.y, crop.width, crop.height],
      'both sizes use the same centered crop'
    );
    assert.deepEqual(
      [canvas.drawn.dx, canvas.drawn.dy, canvas.drawn.dw, canvas.drawn.dh],
      [0, 0, width, height],
      'the crop fills the exact canvas with no bars'
    );
    assert.equal(canvas.drawn.smoothing, true);
    assert.equal(canvas.drawn.smoothingQuality, 'high');
  }

  for (const value of [pair.card, pair.large]) {
    assert.equal(typeof value, 'string');
    assert.match(value, /^[A-Za-z0-9+/]+={0,2}$/, 'strict standard base64, no data URL prefix or whitespace');
    assert.equal(value.length % 4, 0);
  }
  const accepted = validatePhotoPayload(pair);
  assert.equal(accepted.error, undefined, 'the server validator accepts the encoded pair');
  assert.equal(accepted.card.length, 128);
  assert.equal(accepted.large.length, 256);
});

test('the photo encoder lowers quality under the ceiling and refuses wrong type, size or oversized frames', async () => {
  const canvasWith = (results) => {
    let index = 0;
    const calls = [];
    return {
      calls,
      toBlob(callback, type, quality) {
        calls.push({ type, quality });
        const next = results[Math.min(index, results.length - 1)];
        index += 1;
        callback(next);
      }
    };
  };
  const good = (w, h, size = 128) => new Blob([webpFixture(w, h, size)], { type: 'image/webp' });
  const over = (w, h) => new Blob([webpFixture(w, h, PHOTO_MAX_BYTES + 1)], { type: 'image/webp' });

  const retry = canvasWith([over(480, 360), good(480, 360)]);
  const saved = await menuPhoto.encodeCanvasWebp(retry, PHOTO_CARD);
  assert.equal(saved.size, 128, 'the first frame under the ceiling is kept');
  assert.equal(retry.calls.length, 2, 'an over-limit frame is re-encoded lower');
  assert.ok(retry.calls[0].quality > retry.calls[1].quality, 'quality steps down, not up');
  assert.ok(retry.calls.every((call) => call.type === 'image/webp'));

  const png = canvasWith([new Blob([webpFixture(480, 360)], { type: 'image/png' })]);
  await assert.rejects(
    () => menuPhoto.encodeCanvasWebp(png, PHOTO_CARD),
    (err) => err.code === 'PHOTO_WRONG_TYPE',
    'a browser that falls back to PNG is refused before upload'
  );

  const wrong = canvasWith([good(481, 360)]);
  await assert.rejects(
    () => menuPhoto.encodeCanvasWebp(wrong, PHOTO_CARD),
    (err) => err.code === 'PHOTO_WRONG_SIZE',
    'a WebP header with the wrong canvas is refused'
  );

  const neverFits = canvasWith([over(480, 360)]);
  await assert.rejects(
    () => menuPhoto.encodeCanvasWebp(neverFits, PHOTO_CARD),
    (err) => err.code === 'PHOTO_TOO_LARGE',
    'a frame still over 120 KB at the lowest quality is refused'
  );
  assert.ok(neverFits.calls.length > 1, 'every lower quality is tried before refusing');
  for (let i = 1; i < neverFits.calls.length; i += 1) {
    assert.ok(neverFits.calls[i].quality < neverFits.calls[i - 1].quality, 'each retry is lower quality');
  }
});

test('the manager photo screen is manager-only, previews the exact center crop and sends strict WebP', () => {
  const staffHtml = readFileSync(join(ROOT, 'public', 'staff.html'), 'utf8');
  const staffJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'staff.js'), 'utf8');
  const staffCss = readFileSync(join(ROOT, 'public', 'assets', 'css', 'staff.css'), 'utf8');

  for (const id of [
    'photoDialog', 'photoTitle', 'photoDish', 'photoNone', 'photoCurrent', 'photoCurrentImg',
    'photoCrop', 'photoPreview', 'photoHint', 'photoFile', 'photoAnother', 'photoCancel',
    'photoChoose', 'photoSave', 'photoRemoveRow', 'photoRemove', 'photoRemoveConfirm',
    'photoRemoveText', 'photoRemoveKeep', 'photoRemoveConfirmBtn', 'photoError'
  ]) {
    assert.ok(staffHtml.includes(`id="${id}"`), `staff.html has #${id}`);
  }
  assert.equal((staffHtml.match(/id="photoDialog"/g) ?? []).length, 1, 'there is one photo dialog');
  const fileTag = staffHtml.match(/<input[^>]*id="photoFile"[^>]*>/)?.[0] ?? '';
  assert.match(fileTag, /type="file"/, 'the picker is a file input');
  assert.match(fileTag, /accept="image\/\*"/, 'the picker accepts photos');
  assert.doesNotMatch(fileTag, /\bcapture\b/, 'gallery and camera are both offered');
  const previewTag = staffHtml.match(/<canvas[^>]*id="photoPreview"[^>]*>/)?.[0] ?? '';
  assert.match(previewTag, /width="480"/);
  assert.match(previewTag, /height="360"/);
  assert.match(previewTag, /role="img"/);
  assert.match(staffHtml, /id="photoError"[^>]*role="alert"/, 'the refusal is an alert');
  const dialogSource = staffHtml.match(/<dialog id="photoDialog"[\s\S]*?<\/dialog>/)?.[0] ?? '';
  assert.ok(dialogSource.length > 0, 'the photo dialog markup is present');
  assert.ok(!dialogSource.includes('type="range"'), 'center-crop only: no zoom slider');

  const photoTextSource = staffJs.match(/const PHOTO_TEXT = Object\.freeze\(\{[\s\S]*?\n\}\);/)?.[0] ?? '';
  assert.ok(photoTextSource, 'PHOTO_TEXT labels are in one constants block');
  const PHOTO_TEXT = new Function(`${photoTextSource}\nreturn PHOTO_TEXT;`)();
  for (const label of [
    'Change photo', 'Add photo', 'Choose photo', 'Choose another photo', 'Save photo', 'Remove photo'
  ]) {
    assert.ok(Object.values(PHOTO_TEXT).includes(label), `PHOTO_TEXT includes ${label}`);
  }

  const canPriceSource = staffJs.match(/function canEditPrices\(\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  const canPhotoSource = staffJs.match(/function canEditPhotos\(\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(canPriceSource && canPhotoSource, 'both menu editor role checks are present');
  const canUsePhotos = (staff, forcedPassword = false) => new Function(
    'state',
    `${canPriceSource}\n${canPhotoSource}\nreturn canEditPhotos();`
  )({ staff, forcedPassword });
  assert.equal(canUsePhotos({ role: 'manager' }), true, 'a manager gets photo editing');
  for (const role of ['waiter', 'kitchen', 'owner', 'Barista', null]) {
    assert.equal(canUsePhotos(role ? { role } : null), false, `${role ?? 'no role'} gets no photo editing`);
  }
  assert.equal(canUsePhotos({ role: 'manager' }, true), false, 'a forced-password session gets no photo editing');

  const formatSource = staffJs.match(/function formatWholeBirr\([\s\S]*?\n\}/)?.[0] ?? '';
  const menuRowSource = staffJs.match(/function menuRow\(item\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  const menuThumbSource = staffJs.match(/function menuThumbHtml\(item\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(menuThumbSource, 'menuThumbHtml() is present');
  const priceTextSource = staffJs.match(/const PRICE_TEXT = Object\.freeze\(\{[\s\S]*?\n\}\);/)?.[0] ?? '';
  const PRICE_TEXT = new Function(`${priceTextSource}\nreturn PRICE_TEXT;`)();
  const MENU_STATE_TEXT = { available: 'Available', low: 'Running low', finished: 'Finished', label: 'Availability: {name}' };
  const rowFor = (staff, item) => new Function(
    'state', 'escapeHtml', 'MENU_STATE_TEXT', 'PRICE_TEXT', 'PHOTO_TEXT',
    `${formatSource}\n${canPriceSource}\n${canPhotoSource}\n${menuThumbSource}\n${menuRowSource}\nreturn menuRow;`
  )(
    {
      staff,
      forcedPassword: false,
      config: { currency: { symbol: 'Br' } },
      i18n: { pick: (name) => name.en, secondaryOf: () => '', secondaryLanguage: 'am' }
    },
    (text) => String(text),
    MENU_STATE_TEXT,
    PRICE_TEXT,
    PHOTO_TEXT
  )(item);
  const plain = { id: 7, price: 2495, stockState: 'available', name: { en: 'Test dish' } };
  const withPhoto = { ...plain, image_url: '/menu-photo/menu-7-v1-abcd1234.webp' };
  const managerAdd = rowFor({ role: 'manager' }, plain);
  assert.ok(managerAdd.includes('data-photo="7"'), 'a manager gets a photo button for the dish');
  assert.ok(managerAdd.includes('Add photo'), 'a dish with no photo says Add photo');
  const managerChange = rowFor({ role: 'manager' }, withPhoto);
  assert.ok(managerChange.includes('Change photo'), 'a dish with a photo says Change photo');
  for (const role of ['waiter', 'kitchen', 'owner', 'Barista']) {
    assert.ok(!rowFor({ role }, plain).includes('data-photo='), `${role} gets no photo button`);
  }

  assert.ok(staffJs.includes("from './menu-photo.js'"), 'the screen uses the browser crop/encode module');
  assert.match(staffJs, /function openPhotoEditor\(id\)[\s\S]*?showModal\(\)/, 'the one dialog opens through showModal');
  assert.ok(staffJs.includes("imageOrientation: 'from-image'"), 'phone photo orientation is applied before cropping');
  assert.ok(staffJs.includes('centerCrop43(decoded.width, decoded.height)'), 'the chosen image is center-cropped to 4:3');
  assert.ok(
    staffJs.includes("drawPhotoCrop($('photoPreview'), decoded.image, crop, PHOTO_CARD.width, PHOTO_CARD.height)"),
    'the preview is the exact 480x360 card crop'
  );
  assert.ok(staffJs.includes('encodePhotoPair({ image, crop })'), 'save encodes both sizes locally');
  assert.ok(
    staffJs.includes('photo: { card: payload.card, large: payload.large }'),
    'the PATCH body uses the server field names photo.card and photo.large'
  );
  assert.ok(
    staffJs.includes('body: JSON.stringify({ photo: null })'),
    'removing sends photo: null'
  );
  assert.ok(staffJs.includes('PHOTO_TEXT.removeConfirm'), 'removal asks for one confirmation');
  assert.ok(!staffJs.includes('file.name'), 'the client file name is never sent');
  assert.ok(!staffJs.includes('type="range"'), 'no drag or zoom slider is wired');

  assert.ok(staffCss.includes('#photoDialog'), 'the photo dialog is styled');
  assert.match(staffCss, /#photoDialog \{[\s\S]*?width: min\(92vw, 420px\)/, 'the dialog fits a phone');
  assert.match(staffCss, /\.photo__crop canvas \{[\s\S]*?aspect-ratio: 4 \/ 3/, 'the preview box is 4:3');
  assert.match(staffCss, /\.photo__another \{[\s\S]*?min-height: 44px/, 'Choose another photo is a phone-size target');
  assert.match(staffCss, /\.photo__foot \.plate \{[\s\S]*?min-height: 44px/, 'the dialog buttons are phone-size targets');
});

test('a failed menu rename leaves the old menu intact', () => {
  const dir = mkdtempSync(join(TEMP_ROOT, 'menu-atomic-failure-'));
  const target = join(dir, 'menu.json');
  const oldText = '{"items":[{"id":1,"price":10}]}\n';
  writeFileSync(target, oldText);

  assert.throws(
    () => writeMenuAtomic({
      dataDir: dir,
      menu: { items: [{ id: 1, price: 20 }] },
      ops: { renameSync() { throw new Error('forced rename failure'); } }
    }),
    /forced rename failure/
  );
  assert.equal(readFileSync(target, 'utf8'), oldText, 'the old menu is still there');
  assert.deepEqual(
    readdirSync(dir).filter((name) => name.endsWith('.tmp')),
    [],
    'the temporary file did not survive the failure'
  );
});

test('every menu version is kept, not only the newest 50', () => {
  const dir = mkdtempSync(join(TEMP_ROOT, 'menu-versions-all-'));
  for (let i = 0; i < 55; i += 1) {
    snapshotMenu({ dataDir: dir, bytes: `{"n":${i}}\n` });
  }
  const files = readdirSync(join(dir, 'menu-versions'));
  assert.equal(files.length, 55, 'all 55 snapshots are still on disk');
  const numbers = files
    .map((name) => JSON.parse(readFileSync(join(dir, 'menu-versions', name), 'utf8')).n)
    .sort((a, b) => a - b);
  assert.deepEqual(numbers, Array.from({ length: 55 }, (_, i) => i));
});

/* ------------------------------------------------------- public guest menu */

test('the public menu endpoint has the exact shape, no private fields and a 30-second cache', async () => {
  const res = await fetch(`${base()}/api/public/menu`, { headers: { connection: 'close' } });
  assert.equal(res.status, 200, 'the public menu needs no sign-in');
  assert.equal(res.headers.get('cache-control'), 'public, max-age=30', 'cached for 30 seconds');
  const body = await res.json();

  assert.deepEqual(Object.keys(body).sort(), ['brand', 'categories', 'items', 'updatedAt']);
  assert.deepEqual(
    Object.keys(body.brand).sort(),
    ['creditUrl', 'hours', 'name', 'social', 'timezone']
  );
  assert.deepEqual(Object.keys(body.brand.hours).sort(), ['close', 'open']);
  assert.equal(typeof body.brand.name, 'string');
  assert.ok(body.brand.name.trim(), 'the brand name is present');
  assert.equal(typeof body.brand.hours.open, 'string');
  assert.equal(typeof body.brand.hours.close, 'string');
  assert.equal(typeof body.brand.timezone, 'string');
  assert.ok(body.brand.timezone.trim(), 'the timezone is present');
  assert.deepEqual(Object.keys(body.brand.social).sort(), ['facebook', 'instagram', 'telegram', 'tiktok']);
  assert.equal(typeof body.brand.creditUrl, 'string');
  assert.ok(Number.isFinite(Date.parse(body.updatedAt)), 'updatedAt is an ISO timestamp');

  assert.ok(Array.isArray(body.categories) && body.categories.length > 0);
  const categoryIds = new Set();
  for (const cat of body.categories) {
    assert.deepEqual(Object.keys(cat).sort(), ['id', 'name']);
    assert.equal(typeof cat.id, 'string');
    assert.equal(typeof cat.name, 'string');
    categoryIds.add(cat.id);
  }

  assert.ok(Array.isArray(body.items) && body.items.length > 0);
  for (const item of body.items) {
    assert.deepEqual(
      Object.keys(item).sort(),
      ['cardPhotoUrl', 'categoryId', 'id', 'largePhotoUrl', 'name', 'price', 'slug', 'stock']
    );
    assert.ok(Number.isInteger(item.id));
    assert.equal(typeof item.slug, 'string');
    assert.ok(item.slug.length > 0);
    assert.ok(categoryIds.has(item.categoryId), `${item.slug} names a real category`);
    assert.equal(typeof item.name, 'string');
    assert.ok(Number.isFinite(item.price));
    assert.equal(item.cardPhotoUrl, null, 'shipped photos are not exposed as manager uploads');
    assert.equal(item.largePhotoUrl, null, 'shipped photos are not exposed as manager uploads');
    assert.ok(['available', 'low', 'finished'].includes(item.stock), `${item.slug} has a valid stock state`);
  }
  assert.equal(body.items.find((item) => item.id === itemId)?.stock, 'available');

  const text = JSON.stringify(body);
  for (const secret of [
    '_note', '_readme', 'photoNote', 'password', 'scrypt$', 'password_hash',
    'must_change', 'customerOrdering', 'ticketPrefix', 'locations', 'waitMinutes',
    'orders', 'AUDIT_LOG', 'image_url', 'stockState', 'soldOut',
    'makeda', 'winta', 'kebede', 'omar', 'bekele'
  ]) {
    assert.ok(!text.includes(secret), `the public menu carries no ${secret}`);
  }
});

/* ------------------------------------- staff password reveal and thumbnails */

test('every staff password field has a 44px keyboard show/hide eye and resets hidden', () => {
  const staffHtml = readFileSync(join(ROOT, 'public', 'staff.html'), 'utf8');
  const historyHtml = readFileSync(join(ROOT, 'public', 'history.html'), 'utf8');
  const printHtml = readFileSync(join(ROOT, 'public', 'print.html'), 'utf8');
  const staffJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'staff.js'), 'utf8');
  const historyJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'history.js'), 'utf8');
  const printJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'print.js'), 'utf8');
  const baseCss = readFileSync(join(ROOT, 'public', 'assets', 'css', 'base.css'), 'utf8');
  const staffCss = readFileSync(join(ROOT, 'public', 'assets', 'css', 'staff.css'), 'utf8');

  assert.deepEqual(
    { ...passwordReveal.PASSWORD_TEXT },
    { show: 'Show password', hide: 'Hide password' },
    'the English labels live in the shared constants block'
  );
  assert.ok(Object.isFrozen(passwordReveal.PASSWORD_TEXT), 'the constants block is frozen');

  const pages = [
    ['staff.html', staffHtml, 4],
    ['history.html', historyHtml, 1],
    ['print.html', printHtml, 1]
  ];
  let fieldCount = 0;
  for (const [name, html, expected] of pages) {
    const inputs = [...html.matchAll(/<input[^>]*type="password"[^>]*>/g)].map((m) => m[0]);
    assert.equal(inputs.length, expected, `${name} has every password field`);
    assert.equal(
      (html.match(/field__control field__control--reveal/g) ?? []).length,
      expected,
      `${name} wraps every password field in a reveal control`
    );
    for (const input of inputs) {
      fieldCount += 1;
      const id = input.match(/\bid="([^"]+)"/)?.[1];
      assert.ok(id, `${name} password input has an id`);
      const button = html.match(new RegExp(`<button[^>]*data-reveal-password="${id}"[^>]*>`))?.[0] ?? '';
      assert.ok(button, `${name} has a reveal button for #${id}`);
      assert.match(button, /type="button"/, `${name} #${id} reveal cannot submit the form`);
      assert.match(button, /aria-pressed="false"/, `${name} #${id} starts hidden`);
      assert.match(button, /class="[^"]*field__reveal/, `${name} #${id} uses the shared reveal control`);
      assert.doesNotMatch(button, /aria-label=/, `${name} labels are painted from the constants block`);
    }
    assert.ok(html.includes('data-slash'), `${name} reveal icon shows the hidden state`);
    assert.ok(html.includes('aria-hidden="true"'), `${name} keeps the eye icon out of the name`);
  }
  assert.equal(fieldCount, 6, 'sign-in fields plus current, new and confirm are all covered');
  assert.ok(
    !staffHtml.includes('<label class="profile__field" for="currentPassword">'),
    'the profile eye button is not trapped inside a label'
  );
  for (const [name, source] of [['staff.js', staffJs], ['history.js', historyJs], ['print.js', printJs]]) {
    assert.ok(source.includes("from './password-reveal.js'"), `${name} imports the shared control`);
    assert.ok(source.includes('initPasswordReveals()'), `${name} initialises the reveal buttons`);
    assert.ok(
      source.includes("window.addEventListener('pagehide', () => passwordReveal.reset())"),
      `${name} hides every revealed password when the page is left`
    );
    assert.ok(!source.includes('Show password'), `${name} reads labels from the constants block`);
    assert.ok(!source.includes('Hide password'), `${name} reads labels from the constants block`);
  }
  const closeProfileSource = staffJs.match(/function closeProfile\(\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(closeProfileSource.includes('passwordReveal.reset()'), 'closing the profile dialog hides passwords');
  const showLoginSource = staffJs.match(/function showLogin\(\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(showLoginSource.includes('passwordReveal.reset()'), 'returning to sign-in hides passwords');
  assert.ok(staffJs.includes("$('passwordForm').reset();\n    passwordReveal.reset();"), 'password change hides fields again');

  const input = { type: 'password' };
  const attrs = new Map();
  const button = { setAttribute(key, value) { attrs.set(key, value); } };
  passwordReveal.setPasswordShown(input, button, true);
  assert.equal(input.type, 'text', 'pressing the eye reveals the value');
  assert.equal(attrs.get('aria-pressed'), 'true', 'aria-pressed reflects shown');
  assert.equal(attrs.get('aria-label'), 'Hide password', 'the screen-reader label says Hide password');
  passwordReveal.setPasswordShown(input, button, false);
  assert.equal(input.type, 'password', 'pressing it again hides the value');
  assert.equal(attrs.get('aria-pressed'), 'false', 'aria-pressed reflects hidden');
  assert.equal(attrs.get('aria-label'), 'Show password', 'the screen-reader label says Show password');

  const clickInput = { type: 'password', focus() {}, scrollLeft: 0 };
  const clickAttrs = new Map();
  let onClick = null;
  const clickButton = {
    dataset: { revealPassword: 'pw' },
    setAttribute(key, value) { clickAttrs.set(key, value); },
    addEventListener(type, fn) { if (type === 'click') onClick = fn; }
  };
  const fakeRoot = {
    querySelectorAll(selector) {
      assert.equal(selector, '[data-reveal-password]');
      return [clickButton];
    },
    ownerDocument: { getElementById(id) { return id === 'pw' ? clickInput : null; } }
  };
  const reveals = passwordReveal.initPasswordReveals(fakeRoot);
  assert.equal(clickInput.type, 'password', 'init starts hidden');
  assert.equal(clickAttrs.get('aria-pressed'), 'false', 'init sets aria-pressed false');
  assert.equal(clickAttrs.get('aria-label'), 'Show password', 'init gives the button a text label');
  onClick({ preventDefault() {} });
  assert.equal(clickInput.type, 'text', 'a click toggles show');
  assert.equal(clickAttrs.get('aria-label'), 'Hide password');
  reveals.reset();
  assert.equal(clickInput.type, 'password', 'reset returns to hidden');
  assert.equal(clickAttrs.get('aria-pressed'), 'false');
  assert.equal(clickAttrs.get('aria-label'), 'Show password');

  assert.match(
    baseCss,
    /\.field__reveal \{[\s\S]*?width: 44px;[\s\S]*?height: 44px;/,
    'the reveal control has a 44px touch target'
  );
  assert.match(baseCss, /\.field__reveal:focus-visible \{[\s\S]*?outline:/, 'the reveal control has a keyboard focus ring');
  assert.match(
    baseCss,
    /\.field__reveal\[aria-pressed='true'\] \[data-slash\] \{ display: none; \}/,
    'the slash comes off while shown'
  );
  assert.match(
    baseCss,
    /\.field__control--reveal > input \{ padding-right: 48px; \}/,
    'the input leaves room for the eye button'
  );
  assert.match(
    staffCss,
    /\.login__reveal \{[\s\S]*?width: 44px;[\s\S]*?height: 44px;/,
    'the sign-in reveal remains a 44px touch target'
  );
});

test('the staff Menu tab shows fixed 64x48 thumbnails that match the guest photo', async () => {
  const staffJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'staff.js'), 'utf8');
  const staffCss = readFileSync(join(ROOT, 'public', 'assets', 'css', 'staff.css'), 'utf8');
  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);

  const thumbSource = staffJs.match(/function menuThumbHtml\(item\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(thumbSource, 'menuThumbHtml() is present');
  const menuThumbHtml = new Function('escapeHtml', `${thumbSource}\nreturn menuThumbHtml;`)(escapeHtml);

  const uploaded = menuThumbHtml({ image_url: '/menu-photo/menu-7-v1-abcd1234.webp' });
  assert.ok(uploaded.includes('src="/menu-photo/menu-7-v1-abcd1234.webp"'), 'manager upload is used');
  assert.match(uploaded, /loading="lazy"/, 'thumbnails lazy-load');
  assert.match(uploaded, /decoding="async"/, 'thumbnails decode off the main paint');
  assert.match(uploaded, /width="64"/, 'thumbnail width is reserved');
  assert.match(uploaded, /height="48"/, 'thumbnail height is reserved');
  assert.doesNotMatch(uploaded, /class="menu__photo menu__photo--empty"/, 'a real photo is not drawn as a placeholder');
  assert.match(uploaded, /onerror="this\.parentElement\.classList\.add\('menu__photo--empty'\);this\.remove\(\)"/,
    'a failed photo falls back to the placeholder in place');

  const builtIn = menuThumbHtml({ image_url: '/assets/photos/beef-tibs-v2.webp' });
  assert.ok(builtIn.includes('src="/assets/photos/beef-tibs-v2.webp"'), 'the built-in dish photo is used when no upload exists');
  assert.doesNotMatch(builtIn, /class="menu__photo menu__photo--empty"/, 'the built-in photo is not a placeholder');

  for (const item of [{}, { image_url: null }, { image_url: '   ' }]) {
    const empty = menuThumbHtml(item);
    assert.match(empty, /class="menu__photo menu__photo--empty"/, 'a photo-less dish gets a neutral placeholder');
    assert.ok(empty.includes('aria-hidden="true"'), 'the decorative placeholder is hidden from screen readers');
    assert.ok(!empty.includes('<img'), 'no broken image element is drawn for a photo-less dish');
  }

  const rowSource = staffJs.match(/function menuRow\(item\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  const rowFor = (item) => new Function(
    'state', 'escapeHtml', 'MENU_STATE_TEXT', 'PRICE_TEXT', 'PHOTO_TEXT',
    'canEditPrices', 'canEditPhotos', 'formatWholeBirr', 'menuThumbHtml',
    `${rowSource}\nreturn menuRow;`
  )(
    {
      staff: { role: 'key' },
      forcedPassword: false,
      config: { currency: { symbol: 'Br' } },
      i18n: { pick: (name) => name.en, secondaryOf: () => '', secondaryLanguage: 'am' }
    },
    escapeHtml,
    { available: 'Available', low: 'Running low', finished: 'Finished', label: 'Availability: {name}' },
    { change: 'Change price', changeFor: 'Change price for {name}, now {price}' },
    { add: 'Add photo', change: 'Change photo', addFor: 'Add photo for {name}', changeFor: 'Change photo for {name}' },
    () => false,
    () => false,
    (n) => String(n),
    menuThumbHtml
  )(item);
  const plain = { id: 7, price: 2495, stockState: 'available', name: { en: 'Test dish' } };
  assert.ok(rowFor(plain).includes('menu__photo menu__photo--empty'), 'every row keeps a fixed thumbnail frame');
  assert.ok(
    rowFor({ ...plain, image_url: '/menu-photo/menu-7-v1-abcd1234.webp' }).includes('src="/menu-photo/menu-7-v1-abcd1234.webp"'),
    'the row draws the uploaded photo'
  );
  assert.ok(
    rowFor({ ...plain, image_url: '/assets/photos/beef-tibs-v2.webp' }).includes('src="/assets/photos/beef-tibs-v2.webp"'),
    'the row draws the built-in photo'
  );
  assert.ok(staffJs.includes('const photo = menuThumbHtml(item);'), 'menuRow uses the thumbnail helper');

  assert.match(
    staffCss,
    /\.menu__photo \{[\s\S]*?flex: 0 0 64px;[\s\S]*?width: 64px;[\s\S]*?height: 48px;[\s\S]*?aspect-ratio: 4 \/ 3;/,
    'the thumbnail frame is a fixed 64x48 4:3 box'
  );
  assert.match(staffCss, /\.menu__photo img \{ width: 100%; height: 100%; object-fit: cover;/, 'photos cover the fixed frame');
  assert.match(staffCss, /\.menu__photo--empty \{[\s\S]*?background:/, 'the placeholder has a neutral fill');
  assert.ok(!staffCss.includes('onerror'), 'broken-photo handling lives in the row markup, not CSS');

  for (const fn of ['savePhoto', 'removePhoto']) {
    const source = staffJs.match(new RegExp(`async function ${fn}\\(\\) \\{[\\s\\S]*?\\n\\}`))?.[0] ?? '';
    assert.ok(source, `${fn}() is present`);
    assert.ok(source.includes('item.image_url = result?.item?.image_url ?? null;'), `${fn} updates the thumbnail URL at once`);
    assert.ok(source.includes('renderMenuList();'), `${fn} repaints the menu rows at once`);
  }

  /*
   * Compare the real guest and staff endpoints around a manager upload and
   * removal: both must resolve to the same photo or no photo, in that order.
   */
  await signIn('makeda', MAKEDA_SCRIPT);
  const findItem = async (path) => {
    const result = await api(path, { cookie: cookies.makeda });
    assert.equal(result.status, 200, path);
    return result.body.items.find((entry) => entry.id === itemId);
  };
  const guestBefore = await findItem('/api/menu');
  const staffBefore = await findItem('/api/menu/stock');
  assert.equal(staffBefore.image_url, guestBefore.image_url, 'built-in photo matches the guest menu');
  assert.ok(menuThumbHtml(staffBefore).includes(`src="${escapeHtml(guestBefore.image_url)}"`), 'staff thumbnail uses that built-in photo');

  const saved = await menuEdit(cookies.makeda, { photo: photoPayload({ cardSize: 160, largeSize: 320 }) });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const guestAfter = await findItem('/api/menu');
  const staffAfter = await findItem('/api/menu/stock');
  assert.equal(guestAfter.image_url, saved.body.item.image_url, 'guest menu shows the manager upload');
  assert.equal(staffAfter.image_url, guestAfter.image_url, 'staff thumbnail source matches the guest upload');
  assert.ok(menuThumbHtml(staffAfter).includes(`src="${escapeHtml(guestAfter.image_url)}"`), 'staff thumbnail draws the uploaded photo');

  const removed = await menuEdit(cookies.makeda, { photo: null });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  const guestRemoved = await findItem('/api/menu');
  const staffRemoved = await findItem('/api/menu/stock');
  assert.equal(guestRemoved.image_url, null, 'guest menu has no photo after removal');
  assert.equal(staffRemoved.image_url, null, 'staff row matches the guest after removal');
  assert.ok(menuThumbHtml(staffRemoved).includes('menu__photo--empty'), 'staff row shows the placeholder after removal');
});

/* ------------------------------------------- Phase 7D-1: manager order voiding */

async function signInVoidRoles() {
  await signIn('winta');
  await signIn('kebede');
  await signIn('makeda', MAKEDA_SCRIPT);
  await signIn('omar', OMAR_NEW);
  await signIn('nobody', ACCOUNTS.find((a) => a.username === 'winta').password);
}

function voidRequest(cookie, id, body) {
  return api(`/api/orders/${encodeURIComponent(id)}/void`, {
    method: 'POST',
    cookie,
    body
  });
}

/** POST JSON, but hold the body until gate resolves so another request can commit first. */
function gatedBodyPost(path, cookie, body, gate) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = httpRequest(`${base()}${path}`, {
      method: 'POST',
      agent: false,
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload),
        cookie,
        connection: 'close'
      }
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        let parsed = {};
        try { parsed = JSON.parse(raw || '{}'); } catch { /* keep empty */ }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', reject);
    req.flushHeaders();
    Promise.resolve(gate).then(() => req.end(payload), reject);
  });
}

/** Hold the entire request until gate resolves, then send it and read the answer. */
function gatedPost(path, cookie, body, gate) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers = { cookie, connection: 'close' };
    if (payload !== undefined) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = Buffer.byteLength(payload);
    }
    const req = httpRequest(`${base()}${path}`, { method: 'POST', agent: false, headers }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        let parsed = {};
        try { parsed = JSON.parse(raw || '{}'); } catch { /* keep empty */ }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', reject);
    Promise.resolve(gate).then(() => req.end(payload), reject);
  });
}

function makeStubElement() {
  const classes = new Set();
  return {
    textContent: '',
    innerHTML: '',
    hidden: false,
    disabled: false,
    href: '',
    value: '',
    open: false,
    attributes: {},
    classList: {
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
        } else if (force) classes.add(name);
        else classes.delete(name);
      },
      contains(name) { return classes.has(name); },
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); }
    },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    addEventListener() {},
    showModal() { this.open = true; },
    close() { this.open = false; },
    querySelectorAll() { return []; }
  };
}

function makeStubDocument() {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, makeStubElement());
    return elements.get(id);
  };
  return {
    elements,
    document: {
      title: '',
      body: makeStubElement(),
      getElementById: element
    }
  };
}

function historyTestI18n() {
  const copy = JSON.parse(readFileSync(join(ROOT, 'data', 'config.example.json'), 'utf8')).copy;
  const t = (path) => {
    const value = path.split('.').reduce((node, key) => (node == null ? undefined : node[key]), copy);
    if (value == null) return path;
    if (typeof value === 'string') return value;
    return value.en ?? Object.values(value)[0] ?? '';
  };
  return {
    code: 'en',
    t,
    pick(name) {
      if (!name) return '';
      if (typeof name === 'string') return name;
      return name.en ?? Object.values(name)[0] ?? '';
    }
  };
}

function extractFunctionSource(source, name) {
  const match = source.match(new RegExp(`(?:async )?function ${name}\\([^)]*\\) \\{\\n[\\s\\S]*?\\n\\}`));
  assert.ok(match, `function ${name}() is present`);
  return match[0];
}

function extractHistoryConstants(source) {
  return [
    source.match(/const HISTORY_TEXT = Object\.freeze\(\{[\s\S]*?\n\}\);/)?.[0] ?? '',
    source.match(/const VOID_TEXT = Object\.freeze\(\{[\s\S]*?\n\}\);/)?.[0] ?? '',
    source.match(/const RECEIPT_ROLES = \[[^\]]*\];/)?.[0] ?? ''
  ].join('\n');
}

function makeHistoryHarness(kind) {
  const file = kind === 'staff' ? 'staff.js' : 'history.js';
  const source = readFileSync(join(ROOT, 'public', 'assets', 'js', file), 'utf8');
  const names = kind === 'staff'
    ? [
      'placeFilterKey', 'historyPlaceLabel', 'historyMoney', 'historyNotRecorded',
      'historyStaffName', 'historyItemCountText', 'historyVoidStatusCell',
      'renderHistoryRows', 'historyDetailHtml', 'paintHistoryDetail', 'openHistoryDetail'
    ]
    : [
      'placeFilterKey', 'placeLabel', 'historyMoney', 'notRecordedText',
      'itemCountText', 'historyStaffName', 'voidStatusCell',
      'renderRows', 'historyDetailHtml', 'paintHistoryDetail', 'openHistoryDetail'
    ];
  const prelude = `${extractHistoryConstants(source)}
${names.map((name) => extractFunctionSource(source, name)).join('\n\n')}`;
  const { document, elements } = makeStubDocument();
  const $ = (id) => document.getElementById(id);
  const state = kind === 'staff'
    ? {
      config: { locations: { tables: [{ id: 'T1', number: '1' }], rooms: [] } },
      i18n: historyTestI18n(),
      money: (amount) => `Br ${amount}`,
      staff: { role: 'manager' },
      historyOrders: [],
      historyFilter: 'all',
      historySelected: null,
      historyLoaded: true
    }
    : {
      config: { locations: { tables: [{ id: 'T1', number: '1' }], rooms: [] } },
      i18n: historyTestI18n(),
      money: (amount) => `Br ${amount}`,
      staff: { role: 'manager' },
      orders: [],
      historyFilter: 'all',
      selectedOrderId: null
    };
  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const factory = new Function(
    'state', '$', 'escapeHtml', 'elapsed', 'deliveredClock', 'createdClock', 'voidedClock',
    'fulfilment', 'historyEventDate', 'historyEventClock', 'PAGE_LIMIT',
    'closeHistoryDetail', 'syncHistoryDetail', 'syncHistorySelection',
    `${prelude}
     return {
       render: ${kind === 'staff' ? 'renderHistoryRows' : 'renderRows'},
       detailHtml: historyDetailHtml,
       paintDetail: paintHistoryDetail,
       openDetail: openHistoryDetail
     };`
  );
  const api = factory(
    state, $, escapeHtml, elapsed, deliveredClock, createdClock, voidedClock,
    fulfilment, historyEventDate, historyEventClock, 100,
    () => {}, () => {}, () => {}
  );
  return {
    kind,
    state,
    elements,
    rowsId: kind === 'staff' ? 'hRows' : 'rows',
    details: api,
    setOrders(orders) {
      if (kind === 'staff') state.historyOrders = orders;
      else state.orders = orders;
    }
  };
}

const escapeRegExp = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function rowWhenCell(html, id) {
  const row = html.match(
    new RegExp(`<tr[^>]*data-order-id="${escapeRegExp(id)}"[^>]*>[\\s\\S]*?<\\/tr>`)
  )?.[0] ?? '';
  return row.match(/<td class="hist__cell hist__cell--when"[\s\S]*?<\/td>/)?.[0] ?? '';
}

function makeReceiptHarness(handler) {
  const receiptBody = readFileSync(join(ROOT, 'public', 'assets', 'js', 'receipt.js'), 'utf8')
    .replace(/^import .*?;\r?\n/gm, '')
    .replace(/\nboot\(\);\s*$/, '\n');
  const { document, elements } = makeStubDocument();
  const fetchCalls = [];
  const fetchStub = async (path, options = {}) => {
    fetchCalls.push({ path, method: options.method ?? 'GET' });
    return handler(path, options);
  };
  let printCalls = 0;
  const windowStub = { print() { printCalls += 1; } };
  const locationStub = { search: '' };
  const factory = new Function(
    'applyTheme', 'makeMoney', 'document', 'fetch', 'window', 'location',
    `${receiptBody}
     return { state, render, printReceipt, RECEIPT_TEXT };`
  );
  const api = factory(() => {}, () => () => '', document, fetchStub, windowStub, locationStub);
  api.state.money = (amount) => `Br ${amount}`;
  api.state.config = { brand: { name: { en: 'Test Cafe' } } };
  return {
    api,
    elements,
    document,
    fetchCalls,
    get printCalls() { return printCalls; }
  };
}

function orderVoidColumns() {
  return readDatabase((db) => {
    const columns = db.prepare('PRAGMA table_info(ORDERS)').all();
    return Object.fromEntries(columns.map((c) => [c.name, c]));
  });
}

test('a fresh database gets the four nullable void columns on ORDERS', () => {
  const dir = mkdtempSync(join(TEMP_ROOT, 'void-fresh-schema-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'), configText);
  const script = `
    import { db } from './src/db.js';
    const columns = db.prepare('PRAGMA table_info(ORDERS)').all()
      .map((c) => ({ name: c.name, notnull: c.notnull, dflt: c.dflt_value }));
    console.log('SCHEMA:' + JSON.stringify(columns));
    db.close();
  `;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR: dir }),
    encoding: 'utf8'
  });
  assert.equal(run.status, 0, run.stderr);
  const line = run.stdout.split(/\r?\n/).find((entry) => entry.startsWith('SCHEMA:'));
  assert.ok(line, 'the child reported the fresh ORDER columns');
  const columns = Object.fromEntries(JSON.parse(line.slice('SCHEMA:'.length)).map((c) => [c.name, c]));
  for (const name of ['voided_at', 'voided_by', 'voided_by_name', 'void_reason']) {
    assert.ok(columns[name], `fresh ORDERS has ${name}`);
    assert.equal(columns[name].notnull, 0, `${name} is nullable`);
    assert.equal(columns[name].dflt, null, `${name} has no invented default`);
  }
  for (const existing of ['id', 'table_or_room', 'status', 'created_at', 'updated_at', 'delivered_at']) {
    assert.ok(columns[existing], `fresh ORDERS keeps ${existing}`);
  }
});

test('an older ORDERS database migrates additively and keeps historical orders and prices', () => {
  const dir = mkdtempSync(join(TEMP_ROOT, 'void-migration-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'), configText);
  const stamp = '2026-01-02T03:04:05.000Z';
  const delivered = '2026-01-02T03:14:05.000Z';
  const preVoid = new DatabaseSync(join(dir, 'orders.db'));
  try {
    preVoid.exec(`
      CREATE TABLE MENU_ITEMS (
        id INTEGER PRIMARY KEY, category TEXT NOT NULL, name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '', price INTEGER NOT NULL, image_url TEXT,
        available INTEGER NOT NULL DEFAULT 1, photo_note TEXT NOT NULL DEFAULT '',
        retired INTEGER NOT NULL DEFAULT 0, sold_out INTEGER NOT NULL DEFAULT 0,
        stock_state TEXT NOT NULL DEFAULT 'available' CHECK (stock_state IN ('available', 'low', 'finished')),
        featured INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE ORDERS (
        id TEXT PRIMARY KEY, table_or_room TEXT NOT NULL, order_type TEXT NOT NULL DEFAULT 'table',
        created_by TEXT, created_by_name TEXT, status TEXT NOT NULL DEFAULT 'new',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
        guest_language TEXT NOT NULL DEFAULT 'en', wait_minutes INTEGER NOT NULL DEFAULT 15,
        delivered_at TEXT
      );
      CREATE TABLE ORDER_ITEMS (
        order_id TEXT NOT NULL REFERENCES ORDERS(id) ON DELETE CASCADE,
        menu_item_id INTEGER NOT NULL REFERENCES MENU_ITEMS(id),
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        unit_price INTEGER,
        PRIMARY KEY (order_id, menu_item_id)
      );
    `);
    preVoid.prepare(
      "INSERT INTO MENU_ITEMS (id, category, name, price, available) VALUES (1, 'Mains', 'Old Dish', 100, 1), (2, 'Drinks', 'Old Tea', 250, 1)"
    ).run();
    preVoid.prepare(`
      INSERT INTO ORDERS (id, table_or_room, order_type, created_by, created_by_name, status,
                          created_at, updated_at, note, guest_language, wait_minutes, delivered_at)
      VALUES ('CC-HIST1', 'T1', 'table', 'winta', 'Winta Waiter', 'delivered',
              ?, ?, 'historical note', 'en', 0, ?),
             ('CC-HIST2', 'T1', 'table', 'winta', 'Winta Waiter', 'new',
              ?, ?, '', '', 0, NULL)
    `).run(stamp, delivered, delivered, stamp, stamp);
    preVoid.prepare(
      'INSERT INTO ORDER_ITEMS (order_id, menu_item_id, quantity, unit_price) VALUES (?, ?, ?, ?), (?, ?, ?, ?)'
    ).run('CC-HIST1', 1, 2, 100, 'CC-HIST1', 2, 1, 250);
  } finally {
    preVoid.close();
  }

  const script = `
    import { db, readOrder, readHistory } from './src/db.js';
    const order = readOrder('CC-HIST1');
    const history = readHistory();
    const board = db.prepare('SELECT id FROM ORDERS ORDER BY id').all().map((r) => r.id);
    const columns = db.prepare('PRAGMA table_info(ORDERS)').all().map((c) => c.name);
    const counts = {
      orders: db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n,
      lines: db.prepare('SELECT COUNT(*) AS n FROM ORDER_ITEMS').get().n
    };
    console.log('MIG:' + JSON.stringify({ order, historyIds: history.map((o) => o.id), board, columns, counts }));
    db.close();
  `;
  const migrateOnce = () => {
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT,
      env: cleanEnv({ DATA_DIR: dir }),
      encoding: 'utf8'
    });
    assert.equal(run.status, 0, run.stderr);
    const line = run.stdout.split(/\r?\n/).find((entry) => entry.startsWith('MIG:'));
    assert.ok(line, 'the child reported the migrated historical order');
    return JSON.parse(line.slice('MIG:'.length));
  };

  const first = migrateOnce();
  for (const name of ['voided_at', 'voided_by', 'voided_by_name', 'void_reason']) {
    assert.ok(first.columns.includes(name), `migration added ${name}`);
  }
  assert.deepEqual(first.counts, { orders: 2, lines: 2 }, 'no row was rebuilt or deleted');
  assert.equal(first.order.id, 'CC-HIST1');
  assert.equal(first.order.status, 'delivered');
  assert.equal(first.order.delivered_at, delivered);
  assert.equal(first.order.created_by, 'winta');
  assert.equal(first.order.created_by_name, 'Winta Waiter');
  assert.equal(first.order.note, 'historical note');
  assert.equal(first.order.total, 450, 'the saved prices and total survive');
  assert.deepEqual(
    [...first.order.items]
      .sort((x, y) => x.menu_item_id - y.menu_item_id)
      .map((l) => [l.menu_item_id, l.quantity, l.price, l.line_total]),
    [
      [1, 2, 100, 200],
      [2, 1, 250, 250]
    ]
  );
  for (const field of ['voided_at', 'voided_by', 'voided_by_name', 'void_reason']) {
    assert.equal(first.order[field], null, `an unvoided historical order reports null ${field}`);
  }
  assert.deepEqual(first.historyIds, ['CC-HIST1'], 'completed history is unchanged');
  assert.deepEqual(first.board, ['CC-HIST1', 'CC-HIST2']);

  const second = migrateOnce();
  assert.deepEqual(second.counts, first.counts, 'a second boot changes no rows');
  assert.deepEqual(
    [...second.order.items]
      .sort((x, y) => x.menu_item_id - y.menu_item_id)
      .map((l) => [l.menu_item_id, l.quantity, l.price]),
    [[1, 2, 100], [2, 1, 250]],
    'a second boot keeps the historical prices'
  );
});

test('the void endpoint refuses anonymous and every non-manager role without writing', async () => {
  await signInVoidRoles();
  const created = await createStaffOrder(cookies.makeda);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.order.id;
  const beforeAudit = auditRows().length;
  const beforeRow = readDatabase((db) => db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(id));
  assert.equal(beforeRow.voided_at, null);

  const anonymous = await api(`/api/orders/${id}/void`, {
    method: 'POST',
    body: { reason: 'anonymous void attempt' }
  });
  assert.equal(anonymous.status, 401, 'anonymous void is 401');
  assert.equal(anonymous.body.code, 'UNAUTHENTICATED');

  for (const [label, cookie] of [
    ['waiter', cookies.winta],
    ['kitchen', cookies.kebede],
    ['owner', cookies.omar],
    ['unknown role', cookies.nobody]
  ]) {
    const refused = await voidRequest(cookie, id, {
      reason: `${label} must not void`,
      actor: 'mallory',
      voided_by: 'mallory',
      role: 'manager'
    });
    assertDenied(refused, `${label} voiding an order`);
  }

  assert.equal(auditRows().length, beforeAudit, 'refused void attempts wrote no audit rows');
  const afterRow = readDatabase((db) => db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(id));
  assert.deepEqual(afterRow, beforeRow, 'refused void attempts changed nothing');

  const deleteOrder = await api(`/api/orders/${id}`, { method: 'DELETE', cookie: cookies.makeda });
  assert.equal(deleteOrder.status, 404, 'there is no order DELETE route');
  assert.equal(
    readDatabase((db) => db.prepare('SELECT COUNT(*) AS n FROM ORDERS WHERE id = ?').get(id)).n,
    1,
    'the order row still exists after a hand-made DELETE'
  );
});

test('a manager voids an order with a trimmed reason, preserving the row, lines, prices and totals', async () => {
  await signInVoidRoles();
  const created = await createStaffOrder(cookies.makeda, {
    items: [{ id: itemId, quantity: 2 }],
    note: 'void keeps this note'
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.order.id;
  const beforeRow = readDatabase((db) => db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(id));
  const beforeLines = readDatabase((db) =>
    db.prepare('SELECT * FROM ORDER_ITEMS WHERE order_id = ? ORDER BY menu_item_id').all(id)
  );
  const beforeOrder = readDatabase((db) => ({
    orders: db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n,
    lines: db.prepare('SELECT COUNT(*) AS n FROM ORDER_ITEMS').get().n
  }));
  const beforePayload = readDatabase((db) => db.prepare('SELECT status, created_at, updated_at FROM ORDERS WHERE id = ?').get(id));

  const result = await voidRequest(cookies.makeda, id, {
    reason: '  wrong table  ',
    actor: 'mallory',
    voided_by: 'mallory',
    voided_by_name: 'Mallory Fake',
    role: 'owner'
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const returned = result.body.order;
  assert.equal(returned.id, id);
  assert.equal(returned.void_reason, 'wrong table', 'the reason is trimmed before storing');
  assert.equal(returned.voided_by, 'makeda', 'the actor comes from the session, not the body');
  assert.equal(returned.voided_by_name, 'Makeda Manager');
  assert.ok(Number.isFinite(Date.parse(returned.voided_at)), 'voided_at is a real timestamp');
  assert.equal(returned.total, itemPrice * 2, 'the total is unchanged');
  assert.equal(returned.item_count, 2);
  assert.equal(returned.items[0].price, itemPrice, 'the saved unit price is unchanged');

  const afterRow = readDatabase((db) => db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(id));
  assert.ok(afterRow, 'the order row still exists');
  assert.equal(afterRow.voided_at, returned.voided_at);
  assert.equal(afterRow.voided_by, 'makeda');
  assert.equal(afterRow.voided_by_name, 'Makeda Manager');
  assert.equal(afterRow.void_reason, 'wrong table');
  assert.equal(afterRow.status, beforeRow.status, 'voiding does not invent a new status');
  assert.equal(afterRow.created_at, beforeRow.created_at);
  assert.equal(afterRow.updated_at, beforeRow.updated_at);
  assert.equal(afterRow.created_by, beforeRow.created_by);
  assert.equal(afterRow.created_by_name, beforeRow.created_by_name);
  assert.equal(afterRow.note, beforeRow.note);
  assert.equal(afterRow.total ?? null, null, 'no total column was added');
  const afterLines = readDatabase((db) =>
    db.prepare('SELECT * FROM ORDER_ITEMS WHERE order_id = ? ORDER BY menu_item_id').all(id)
  );
  assert.deepEqual(afterLines, beforeLines, 'ORDER_ITEMS rows and unit_price snapshots are unchanged');
  const afterOrder = readDatabase((db) => ({
    orders: db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n,
    lines: db.prepare('SELECT COUNT(*) AS n FROM ORDER_ITEMS').get().n
  }));
  assert.deepEqual(afterOrder, beforeOrder, 'no order or line count changed');
  assert.deepEqual(
    readDatabase((db) => db.prepare('SELECT status, created_at, updated_at FROM ORDERS WHERE id = ?').get(id)),
    beforePayload,
    'the original order status and timestamps are preserved'
  );

  const entries = auditRows().filter((row) => row.subject === id && row.action === 'order.voided');
  assert.equal(entries.length, 1, 'the void wrote one audit entry');
  const entry = entries[0];
  assert.equal(entry.actor, 'makeda');
  assert.equal(entry.actor_name, 'Makeda Manager');
  assert.equal(entry.role, 'manager');
  assert.ok(Number.isFinite(Date.parse(entry.at)), 'the audit entry has a timestamp');
  const before = JSON.parse(entry.before_json);
  const after = JSON.parse(entry.after_json);
  assert.equal(before.status, beforeRow.status);
  assert.equal(before.delivered_at, null);
  assert.equal(before.voided_at, null);
  assert.equal(before.voided_by, null);
  assert.equal(before.voided_by_name, null);
  assert.equal(before.void_reason, null);
  assert.equal(after.status, beforeRow.status);
  assert.equal(after.delivered_at, null);
  assert.equal(after.voided_at, afterRow.voided_at);
  assert.equal(after.voided_by, 'makeda');
  assert.equal(after.voided_by_name, 'Makeda Manager');
  assert.equal(after.void_reason, 'wrong table');
  assert.equal(after.reason, 'wrong table');
  assert.ok(!JSON.stringify(entry).includes('scrypt$'), 'the audit entry has no password hash');
  assert.ok(!JSON.stringify(entry).includes('Mallory'), 'body-supplied actor data never reaches the audit log');
});

test('void reasons must be 3-200 trimmed characters and invalid requests write nothing', async () => {
  await signInVoidRoles();
  const created = await createStaffOrder(cookies.makeda);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.order.id;
  const beforeAudit = auditRows().length;
  const beforeRow = readDatabase((db) => db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(id));

  const attempts = [
    ['missing body', undefined, 'REASON_REQUIRED'],
    ['missing reason', {}, 'REASON_REQUIRED'],
    ['blank reason', { reason: '   ' }, 'REASON_REQUIRED'],
    ['non-string reason', { reason: 42 }, 'REASON_REQUIRED'],
    ['two characters', { reason: 'ab' }, 'REASON_TOO_SHORT'],
    ['two characters padded', { reason: '  ab  ' }, 'REASON_TOO_SHORT'],
    ['201 characters', { reason: 'x'.repeat(201) }, 'REASON_TOO_LONG']
  ];
  for (const [label, body, code] of attempts) {
    const refused = await voidRequest(cookies.makeda, id, body);
    assert.equal(refused.status, 400, `${label} is refused with 400`);
    assert.equal(refused.body.code, code, `${label} carries ${code}`);
  }
  assert.equal(auditRows().length, beforeAudit, 'invalid reasons write no audit rows');
  assert.deepEqual(
    readDatabase((db) => db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(id)),
    beforeRow,
    'invalid reasons leave the order untouched'
  );

  for (const [label, raw, stored] of [
    ['minimum 3', '  abc  ', 'abc'],
    ['maximum 200', `  ${'z'.repeat(200)}  `, 'z'.repeat(200)]
  ]) {
    const order = await createStaffOrder(cookies.makeda);
    assert.equal(order.status, 201, JSON.stringify(order.body));
    const result = await voidRequest(cookies.makeda, order.body.order.id, { reason: raw });
    assert.equal(result.status, 200, `${label}: ${JSON.stringify(result.body)}`);
    const row = readDatabase((db) =>
      db.prepare('SELECT void_reason FROM ORDERS WHERE id = ?').get(order.body.order.id)
    );
    assert.equal(row.void_reason, stored, `${label} is trimmed and stored`);
  }
});

test('a repeated void is refused and never overwrites the original actor, time or reason', async () => {
  await signInVoidRoles();
  const created = await createStaffOrder(cookies.makeda, {
    items: [{ id: itemId, quantity: 1 }]
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.order.id;
  const first = await voidRequest(cookies.makeda, id, { reason: 'first recorded reason' });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const original = readDatabase((db) => db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(id));
  const auditCount = auditRows().length;

  const repeated = await voidRequest(cookies.makeda, id, {
    reason: 'a second reason must not win',
    voided_by: 'mallory',
    voided_by_name: 'Mallory Fake'
  });
  assert.equal(repeated.status, 409, 'a second void is refused');
  assert.equal(repeated.body.code, 'ALREADY_VOIDED');
  assert.deepEqual(
    readDatabase((db) => db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(id)),
    original,
    'the first void record is never rewritten'
  );
  assert.equal(auditRows().length, auditCount, 'a refused repeat writes no audit row');
  assert.equal(
    auditRows().filter((row) => row.subject === id && row.action === 'order.voided').length,
    1
  );
});

test('voided orders leave the board but stay in history, including never-completed orders', async () => {
  await signInVoidRoles();
  const open = await createStaffOrder(cookies.makeda, {
    items: [{ id: itemId, quantity: 1 }],
    note: 'voided while new'
  });
  assert.equal(open.status, 201, JSON.stringify(open.body));
  const openId = open.body.order.id;

  const completed = await createStaffOrder(cookies.makeda, {
    items: [{ id: itemId, quantity: 2 }]
  });
  assert.equal(completed.status, 201, JSON.stringify(completed.body));
  const completedId = completed.body.order.id;
  for (const status of ['preparing', 'ready', 'delivered']) {
    const moved = await api(`/api/orders/${completedId}/status`, {
      method: 'POST',
      body: { status },
      cookie: cookies.makeda
    });
    assert.equal(moved.status, 200, `${status}: ${JSON.stringify(moved.body)}`);
  }
  const completedBefore = readDatabase((db) =>
    db.prepare('SELECT delivered_at, status FROM ORDERS WHERE id = ?').get(completedId)
  );
  assert.ok(completedBefore.delivered_at, 'the completed fixture really was completed');

  const control = await createStaffOrder(cookies.makeda, {
    items: [{ id: itemId, quantity: 1 }]
  });
  assert.equal(control.status, 201, JSON.stringify(control.body));
  const controlId = control.body.order.id;
  for (const status of ['preparing', 'ready', 'delivered']) {
    assert.equal((await api(`/api/orders/${controlId}/status`, {
      method: 'POST',
      body: { status },
      cookie: cookies.makeda
    })).status, 200);
  }

  const voidOpen = await voidRequest(cookies.makeda, openId, { reason: 'never completed void' });
  assert.equal(voidOpen.status, 200, JSON.stringify(voidOpen.body));
  const voidCompleted = await voidRequest(cookies.makeda, completedId, { reason: 'completed then voided' });
  assert.equal(voidCompleted.status, 200, JSON.stringify(voidCompleted.body));

  const board = await api('/api/orders', { cookie: cookies.winta });
  assert.equal(board.status, 200);
  const boardIds = board.body.orders.map((o) => o.id);
  assert.ok(!boardIds.includes(openId), 'the voided open order is off the board');
  assert.ok(!boardIds.includes(completedId), 'the voided completed order is off the board');
  assert.ok(boardIds.includes(controlId), 'a non-voided order remains on the board');

  /*
   * GET /api/orders is the active board feed. Its `since` parameter narrows
   * that same feed by created_at; it is not a historical retrieval endpoint.
   * Voided orders therefore stay excluded with `since` too, while history keeps
   * them reviewable through /api/history.
   */
  const sinceBoard = await api(`/api/orders?since=${encodeURIComponent('2000-01-01T00:00:00.000Z')}`, {
    cookie: cookies.winta
  });
  assert.equal(sinceBoard.status, 200);
  const sinceIds = sinceBoard.body.orders.map((o) => o.id);
  assert.ok(!sinceIds.includes(openId), 'since feed keeps the voided open order off the board');
  assert.ok(!sinceIds.includes(completedId), 'since feed keeps the voided completed order off the board');
  assert.ok(sinceIds.includes(controlId), 'since feed keeps normal active orders');

  const history = await api('/api/history', { cookie: cookies.winta });
  assert.equal(history.status, 200);
  const byId = Object.fromEntries(history.body.orders.map((o) => [o.id, o]));
  for (const [id, reason] of [[openId, 'never completed void'], [completedId, 'completed then voided']]) {
    const listed = byId[id];
    assert.ok(listed, `voided order ${id} is in history`);
    assert.equal(listed.voided_by, 'makeda');
    assert.equal(listed.voided_by_name, 'Makeda Manager');
    assert.equal(listed.void_reason, reason);
    assert.ok(Number.isFinite(Date.parse(listed.voided_at)));
  }
  assert.equal(byId[openId].delivered_at, null, 'the never-completed order stays honestly undelivered');
  assert.equal(byId[completedId].delivered_at, completedBefore.delivered_at, 'the completion stamp is preserved');
  assert.ok(byId[controlId], 'the non-voided completed control remains in history');
  assert.equal(byId[controlId].voided_at, null);
  assert.equal(byId[controlId].void_reason, null);
  assert.equal(byId[controlId].voided_by, null);
  assert.equal(byId[controlId].voided_by_name, null);

  const byRef = await api(`/api/history?ref=${encodeURIComponent(openId)}`, { cookie: cookies.winta });
  assert.equal(byRef.status, 200);
  assert.ok(byRef.body.orders.some((o) => o.id === openId), 'a reference filter finds a voided order');
});

test('a voided order refuses every further status transition and writes no status audit', async () => {
  await signInVoidRoles();
  const created = await createStaffOrder(cookies.makeda);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.order.id;
  assert.equal((await api(`/api/orders/${id}/status`, {
    method: 'POST', body: { status: 'ready' }, cookie: cookies.makeda
  })).status, 409, 'the fixture skipped a step as expected');
  for (const status of ['preparing', 'ready']) {
    assert.equal((await api(`/api/orders/${id}/status`, {
      method: 'POST', body: { status }, cookie: cookies.makeda
    })).status, 200);
  }
  const voided = await voidRequest(cookies.makeda, id, { reason: 'ready order now void' });
  assert.equal(voided.status, 200, JSON.stringify(voided.body));
  const rowBefore = readDatabase((db) => db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(id));
  const auditBefore = auditRows().length;

  for (const [label, cookie] of [
    ['manager', cookies.makeda],
    ['waiter', cookies.winta],
    ['kitchen', cookies.kebede]
  ]) {
    for (const status of ['new', 'preparing', 'ready', 'delivered']) {
      const refused = await api(`/api/orders/${id}/status`, {
        method: 'POST',
        body: { status },
        cookie
      });
      assert.equal(refused.status, 409, `${label} ${status} is refused`);
      assert.equal(refused.body.code, 'ORDER_VOIDED');
    }
  }
  assert.equal(auditRows().length, auditBefore, 'no refused transition wrote an audit row');
  assert.deepEqual(
    readDatabase((db) => db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(id)),
    rowBefore,
    'refused transitions left the voided order untouched'
  );
});

test('voided receipts keep original items and prices, are marked VOID, and cannot be printed', async () => {
  await signInVoidRoles();
  const created = await createStaffOrder(cookies.makeda, {
    items: [{ id: itemId, quantity: 2 }],
    note: 'receipt void test'
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.order.id;
  const beforeReceipt = await api(`/api/orders/${id}`, { cookie: cookies.winta });
  assert.equal(beforeReceipt.status, 200);
  const originalReceipt = beforeReceipt.body.order;
  assert.equal(originalReceipt.voided_at, null);
  assert.equal(originalReceipt.total, itemPrice * 2);

  const firstPrint = await api(`/api/orders/${id}/print`, { method: 'POST', cookie: cookies.winta });
  assert.equal(firstPrint.status, 200, JSON.stringify(firstPrint.body));
  assert.equal(firstPrint.body.print_number, 1);

  const voided = await voidRequest(cookies.makeda, id, { reason: 'receipt is now void' });
  assert.equal(voided.status, 200, JSON.stringify(voided.body));
  const afterReceipt = await api(`/api/orders/${id}`, { cookie: cookies.winta });
  assert.equal(afterReceipt.status, 200, 'historical receipt access is preserved');
  const receipt = afterReceipt.body.order;
  assert.ok(receipt.voided_at, 'the receipt payload carries voided_at');
  assert.equal(receipt.voided_by, 'makeda');
  assert.equal(receipt.voided_by_name, 'Makeda Manager');
  assert.equal(receipt.void_reason, 'receipt is now void');
  assert.equal(receipt.total, originalReceipt.total, 'the original total is preserved');
  assert.equal(receipt.items.length, originalReceipt.items.length);
  assert.deepEqual(receipt.items.map((l) => [l.menu_item_id, l.quantity, l.price, l.line_total]), [
    [itemId, 2, itemPrice, itemPrice * 2]
  ]);

  const printAuditBefore = auditRows().filter(
    (row) => row.subject === id && /^receipt\./.test(row.action)
  ).length;
  assert.equal(printAuditBefore, 1, 'only the pre-void print was recorded');
  for (const cookie of [cookies.winta, cookies.makeda]) {
    const refused = await api(`/api/orders/${id}/print`, { method: 'POST', cookie });
    assert.equal(refused.status, 409, 'printing a voided receipt is refused');
    assert.equal(refused.body.code, 'ORDER_VOIDED');
  }
  assert.equal(
    auditRows().filter((row) => row.subject === id && /^receipt\./.test(row.action)).length,
    printAuditBefore,
    'refused voided prints do not increment the print count or write a receipt audit row'
  );

  const receiptHtml = readFileSync(join(ROOT, 'public', 'receipt.html'), 'utf8');
  const receiptJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'receipt.js'), 'utf8');
  const receiptCss = readFileSync(join(ROOT, 'public', 'assets', 'css', 'receipt.css'), 'utf8');
  assert.ok(receiptHtml.includes('id="receiptVoid"'), 'the receipt markup has the VOID marker');
  const paperStart = receiptHtml.indexOf('<article class="paper"');
  const paperEnd = receiptHtml.indexOf('</article>', paperStart);
  const voidAt = receiptHtml.indexOf('id="receiptVoid"');
  assert.ok(paperStart >= 0 && voidAt > paperStart && voidAt < paperEnd,
    'the VOID marker sits inside the printable paper, not only the screen toolbar');
  assert.ok(receiptJs.includes("voidLabel: 'VOID'"), 'the VOID label lives in RECEIPT_TEXT');
  assert.ok(receiptJs.includes("voidNote: 'Not a valid sale'"));
  assert.ok(/receiptVoid'\)\.hidden = !voided/.test(receiptJs), 'the marker is shown only for voided orders');
  assert.ok(receiptJs.includes('state.order.voided_at') && receiptJs.includes("err.code === 'ORDER_VOIDED'"),
    'the receipt disables printing and refuses the server code');
  assert.ok(/button\.disabled = state\.printing \|\| !state\.order \|\| voided/.test(receiptJs),
    'the Print button is disabled for voided orders');
  assert.ok(receiptCss.includes('.paper__void'), 'the receipt stylesheet styles the VOID marker');
  assert.match(
    receiptCss,
    /@media print \{[\s\S]*?\.paper__void:not\(\[hidden\]\) \{\s*display: flex;\s*border: 2px solid #000;\s*color: #000;/,
    'the VOID marker stays visible and styled in print output'
  );

  const normal = await createStaffOrder(cookies.makeda, {
    items: [{ id: itemId, quantity: 1 }]
  });
  assert.equal(normal.status, 201, JSON.stringify(normal.body));
  const normalId = normal.body.order.id;
  const normalRead = await api(`/api/orders/${normalId}`, { cookie: cookies.winta });
  assert.equal(normalRead.status, 200);
  assert.equal(normalRead.body.order.voided_at, null);
  assert.equal(normalRead.body.order.void_reason, null);
  const normalFirst = await api(`/api/orders/${normalId}/print`, {
    method: 'POST', cookie: cookies.winta
  });
  assert.equal(normalFirst.status, 200, JSON.stringify(normalFirst.body));
  assert.equal(normalFirst.body.print_number, 1);
  assert.equal(normalFirst.body.reprint, false);
  const normalSecond = await api(`/api/orders/${normalId}/print`, {
    method: 'POST', cookie: cookies.makeda
  });
  assert.equal(normalSecond.status, 200, JSON.stringify(normalSecond.body));
  assert.equal(normalSecond.body.print_number, 2);
  assert.equal(normalSecond.body.reprint, true);
  for (const status of ['preparing', 'ready', 'delivered']) {
    assert.equal((await api(`/api/orders/${normalId}/status`, {
      method: 'POST', body: { status }, cookie: cookies.makeda
    })).status, 200);
  }
});

test('simultaneous void taps produce one void and keep the original reason', async () => {
  await signInVoidRoles();
  const created = await createStaffOrder(cookies.makeda);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.order.id;
  const results = await Promise.all([
    voidRequest(cookies.makeda, id, { reason: 'first simultaneous reason' }),
    voidRequest(cookies.makeda, id, { reason: 'second simultaneous reason' })
  ]);
  const succeeded = results.filter((r) => r.status === 200);
  const refused = results.filter((r) => r.status === 409 && r.body.code === 'ALREADY_VOIDED');
  assert.equal(succeeded.length, 1, 'exactly one void tap succeeds');
  assert.equal(refused.length, 1, 'the other void tap gets ALREADY_VOIDED');
  const winner = succeeded[0].body.order;
  const row = readDatabase((db) => db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(id));
  assert.equal(row.void_reason, winner.void_reason);
  assert.equal(row.voided_at, winner.voided_at);
  assert.ok(['first simultaneous reason', 'second simultaneous reason'].includes(row.void_reason));
  const voids = auditRows().filter((r) => r.subject === id && r.action === 'order.voided');
  assert.equal(voids.length, 1, 'exactly one void audit entry exists');
  const after = JSON.parse(voids[0].after_json);
  assert.equal(after.void_reason, row.void_reason);
  assert.equal(after.voided_at, row.voided_at);
});

test('a void racing a status transition stays consistent for both orders of commit', async () => {
  await signInVoidRoles();
  for (let round = 0; round < 6; round += 1) {
    const created = await createStaffOrder(cookies.makeda);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.order.id;
    const [voidResult, statusResult] = await Promise.all([
      voidRequest(cookies.makeda, id, { reason: `race round ${round}` }),
      api(`/api/orders/${id}/status`, {
        method: 'POST',
        body: { status: 'preparing' },
        cookie: cookies.makeda
      })
    ]);
    assert.equal(voidResult.status, 200, JSON.stringify(voidResult.body));
    const row = readDatabase((db) => db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(id));
    assert.equal(row.voided_by, 'makeda');
    assert.equal(row.void_reason, `race round ${round}`);
    const rows = auditRows().filter((r) => r.subject === id);
    assert.equal(rows.filter((r) => r.action === 'order.voided').length, 1);
    const statusRows = rows.filter((r) => r.action.startsWith('order.status.'));
    if (statusResult.status === 200) {
      assert.equal(row.status, 'preparing', 'the status move that committed first is preserved');
      assert.equal(statusResult.body.order.status, 'preparing');
      assert.equal(statusRows.length, 1, 'that move has one status audit row');
      assert.equal(JSON.parse(statusRows[0].after_json).to, 'preparing');
    } else {
      assert.equal(statusResult.status, 409, `unexpected status response ${statusResult.status}`);
      assert.equal(statusResult.body.code, 'ORDER_VOIDED');
      assert.equal(row.status, 'new', 'a status move after void changes nothing');
      assert.equal(statusRows.length, 0, 'a refused status move writes no audit row');
    }
  }
});

test('append-only audit protections remain intact for the void entry', async () => {
  await signInVoidRoles();
  const created = await createStaffOrder(cookies.makeda);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.order.id;
  const result = await voidRequest(cookies.makeda, id, { reason: 'append only check' });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const entry = auditRows().find((row) => row.subject === id && row.action === 'order.voided');
  assert.ok(entry, 'the void audit entry exists before the append-only probes');
  database((db) => {
    assert.throws(
      () => db.prepare("UPDATE AUDIT_LOG SET after_json = '{}' WHERE id = ?").run(entry.id),
      /append-only/
    );
    assert.throws(
      () => db.prepare('DELETE FROM AUDIT_LOG WHERE id = ?').run(entry.id),
      /append-only/
    );
  });
  assert.deepEqual(
    auditRows().find((row) => row.id === entry.id),
    entry,
    'the void audit row is unchanged after refused updates and deletes'
  );
});

test('backup and restore preserve the void columns alongside the original order data', () => {
  const src = makeBackupFixture(mkdtempSync(join(TEMP_ROOT, 'backup-void-src-')));
  const root = mkdtempSync(join(TEMP_ROOT, 'backup-void-root-'));
  const at = '2026-12-26T10:15:00.000Z';
  const mark = `
    import { db, checkpointWAL } from './src/db.js';
    db.prepare('UPDATE ORDERS SET voided_at = ?, voided_by = ?, voided_by_name = ?, void_reason = ? WHERE id = ?')
      .run(${JSON.stringify(at)}, 'makeda', 'Makeda Manager', 'fixture void reason', 'CC-0001');
    checkpointWAL();
    db.close();
  `;
  const marked = spawnSync(process.execPath, ['--input-type=module', '-e', mark], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR: src }),
    encoding: 'utf8'
  });
  assert.equal(marked.status, 0, marked.stderr);

  const backupRun = runScript(['scripts/backup.js', 'void-fields'], { DATA_DIR: src, BACKUP_ROOT: root });
  assert.equal(backupRun.status, 0, backupRun.stderr);
  const backupName = backupFolders(root).find((name) => name.endsWith('-void-fields'));
  assert.ok(backupName, 'the backup folder was written');
  const backup = join(root, backupName);
  const checked = runScript(['scripts/restore-check.js', backup], { DATA_DIR: src, BACKUP_ROOT: root });
  assert.equal(checked.status, 0, checked.stderr);

  const restored = join(TEMP_ROOT, `backup-void-restored-${process.pid}`);
  const copy = runScript(['scripts/restore-copy.js', backup, restored], { DATA_DIR: src });
  assert.equal(copy.status, 0, copy.stderr);
  const originalRow = readBackupDb(join(src, 'orders.db'), (db) =>
    db.prepare('SELECT * FROM ORDERS WHERE id = ?').get('CC-0001')
  );
  const restoredRow = readBackupDb(join(restored, 'orders.db'), (db) =>
    db.prepare('SELECT * FROM ORDERS WHERE id = ?').get('CC-0001')
  );
  assert.ok(restoredRow, 'the restored database has the order');
  for (const field of ['id', 'table_or_room', 'order_type', 'status', 'created_at', 'updated_at',
    'note', 'guest_language', 'wait_minutes', 'delivered_at',
    'voided_at', 'voided_by', 'voided_by_name', 'void_reason']) {
    assert.equal(restoredRow[field], originalRow[field], `restore keeps ORDERS.${field}`);
  }
  assert.equal(restoredRow.voided_at, at);
  assert.equal(restoredRow.voided_by, 'makeda');
  assert.equal(restoredRow.voided_by_name, 'Makeda Manager');
  assert.equal(restoredRow.void_reason, 'fixture void reason');
  const restoredLines = readBackupDb(join(restored, 'orders.db'), (db) =>
    db.prepare('SELECT menu_item_id, quantity, unit_price FROM ORDER_ITEMS WHERE order_id = ?').all('CC-0001')
  ).map((line) => ({
    menu_item_id: line.menu_item_id,
    quantity: line.quantity,
    unit_price: line.unit_price
  }));
  assert.deepEqual(restoredLines, [{ menu_item_id: 1, quantity: 1, unit_price: 100 }],
    'the restored order lines and saved unit price are kept');
});

test('manager void controls and the confirmation dialog are present only behind the manager gate', () => {
  const staffHtml = readFileSync(join(ROOT, 'public', 'staff.html'), 'utf8');
  const historyHtml = readFileSync(join(ROOT, 'public', 'history.html'), 'utf8');
  const staffJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'staff.js'), 'utf8');
  const historyJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'history.js'), 'utf8');

  for (const [name, html] of [['staff.html', staffHtml], ['history.html', historyHtml]]) {
    for (const id of [
      'voidDialog', 'voidTitle', 'voidOrder', 'voidText', 'voidReason', 'voidReasonLabel',
      'voidCount', 'voidError', 'voidCancel', 'voidConfirm'
    ]) {
      assert.ok(html.includes(`id="${id}"`), `${name} carries #${id}`);
    }
    const dialog = html.match(/<dialog[^>]*id="voidDialog"[\s\S]*?<\/dialog>/)?.[0] ?? '';
    assert.ok(dialog.includes('aria-labelledby="voidTitle"'), `${name} labels the void dialog`);
    assert.ok(dialog.includes('id="voidError"') && dialog.includes('role="alert"'), `${name} shows void errors in an alert`);
    assert.ok(/id="voidReason"[^>]*maxlength="200"/.test(dialog), `${name} caps the reason field at 200`);
    assert.ok(dialog.includes('id="voidConfirm"') && dialog.includes('id="voidCancel"'), `${name} has confirm and cancel actions`);
  }

  for (const [name, source] of [['staff.js', staffJs], ['history.js', historyJs]]) {
    assert.ok(/const VOID_TEXT = Object\.freeze\(\{/.test(source), `${name} keeps void labels in one constants block`);
    assert.ok(source.includes("state.staff?.role === 'manager'"), `${name} gates void controls to managers`);
    assert.ok(source.includes('data-void='), `${name} exposes a void action hook`);
    assert.ok(source.includes('VOID_TEXT.irreversible'), `${name} explains voiding cannot be reversed normally`);
    assert.ok(source.includes('VOID_TEXT.errorRequired') &&
      source.includes('VOID_TEXT.errorShort') && source.includes('VOID_TEXT.errorLong'),
      `${name} validates reason length before submitting`);
    assert.ok(source.includes('state.voiding') && source.includes('confirm.disabled = state.voiding'),
      `${name} prevents accidental double submission`);
    assert.ok(source.includes('voided_by_name') && source.includes('void_reason'),
      `${name} displays the void actor and reason`);
    assert.ok(source.includes('hist__status--void') && source.includes('VOID_TEXT.voidLabel'),
      `${name} marks voided history rows clearly`);
    assert.ok(source.includes('/void`'), `${name} submits to the void endpoint`);
  }
  assert.match(
    staffJs,
    /const canVoid = state\.staff\?\.role === 'manager' && !order\.voided_at;/,
    'board cards gate the Void action to an unvoided manager order'
  );
  assert.ok(staffJs.includes('state.historyLoaded') && staffJs.includes('await loadHistory()'),
    'the board refreshes history after a void');
  assert.match(
    historyJs,
    /const canVoid = state\.staff\?\.role === 'manager' && !o\.voided_at;/,
    'history details gate the Void action to an unvoided manager order'
  );
  assert.ok(historyJs.includes('data-void') && historyJs.includes('submitVoidOrder'),
    'the standalone history page wires the void dialog');
});

test('voiding a nonexistent order returns 404 and writes nothing', async () => {
  await signInVoidRoles();
  const missingId = 'CC-NO-SUCH-ORDER';
  assert.equal(
    readDatabase((db) => db.prepare('SELECT COUNT(*) AS n FROM ORDERS WHERE id = ?').get(missingId)).n,
    0,
    'the chosen id really does not exist'
  );
  const beforeAudit = auditRows().length;
  const result = await voidRequest(cookies.makeda, missingId, { reason: 'this order does not exist' });
  assert.equal(result.status, 404);
  assert.equal(result.body.code, 'NOT_FOUND');
  assert.equal(auditRows().length, beforeAudit, 'a missing order writes no audit row');
});

test('void racing print stays consistent for both transaction orderings', async () => {
  await signInVoidRoles();

  /* Ordering 1: print commits first, then the delayed void body reaches the server. */
  const printFirstOrder = await createStaffOrder(cookies.makeda, {
    items: [{ id: itemId, quantity: 1 }]
  });
  assert.equal(printFirstOrder.status, 201, JSON.stringify(printFirstOrder.body));
  const printFirstId = printFirstOrder.body.order.id;
  let releaseVoidBody;
  const voidBodyGate = new Promise((resolve) => { releaseVoidBody = resolve; });
  const delayedVoid = gatedBodyPost(
    `/api/orders/${encodeURIComponent(printFirstId)}/void`,
    cookies.makeda,
    { reason: 'print committed before void' },
    voidBodyGate
  );
  await new Promise((resolve) => setTimeout(resolve, 80));
  const printWon = await api(`/api/orders/${printFirstId}/print`, {
    method: 'POST',
    cookie: cookies.winta
  });
  assert.equal(printWon.status, 200, JSON.stringify(printWon.body));
  assert.equal(printWon.body.print_number, 1);
  releaseVoidBody();
  const voidAfterPrint = await delayedVoid;
  assert.equal(voidAfterPrint.status, 200, JSON.stringify(voidAfterPrint.body));
  const firstRow = readDatabase((db) => db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(printFirstId));
  assert.ok(firstRow.voided_at, 'the order is voided after both transactions commit');
  const firstAudit = auditRows().filter((row) => row.subject === printFirstId);
  assert.equal(firstAudit.filter((row) => row.action === 'receipt.printed').length, 1);
  assert.equal(firstAudit.filter((row) => row.action === 'order.voided').length, 1);
  const printAfterVoid = await api(`/api/orders/${printFirstId}/print`, {
    method: 'POST',
    cookie: cookies.winta
  });
  assert.equal(printAfterVoid.status, 409);
  assert.equal(printAfterVoid.body.code, 'ORDER_VOIDED');
  assert.equal(
    auditRows().filter((row) => row.subject === printFirstId && /^receipt\./.test(row.action)).length,
    1,
    'a print after the later void writes no receipt audit row'
  );

  /* Ordering 2: void commits first, then the held print request is sent. */
  const voidFirstOrder = await createStaffOrder(cookies.makeda, {
    items: [{ id: itemId, quantity: 1 }]
  });
  assert.equal(voidFirstOrder.status, 201, JSON.stringify(voidFirstOrder.body));
  const voidFirstId = voidFirstOrder.body.order.id;
  let releasePrintRequest;
  const printRequestGate = new Promise((resolve) => { releasePrintRequest = resolve; });
  const heldPrint = gatedPost(
    `/api/orders/${encodeURIComponent(voidFirstId)}/print`,
    cookies.winta,
    undefined,
    printRequestGate
  );
  const voidWon = await voidRequest(cookies.makeda, voidFirstId, {
    reason: 'void committed before print'
  });
  assert.equal(voidWon.status, 200, JSON.stringify(voidWon.body));
  releasePrintRequest();
  const blockedPrint = await heldPrint;
  assert.equal(blockedPrint.status, 409);
  assert.equal(blockedPrint.body.code, 'ORDER_VOIDED');
  const secondRow = readDatabase((db) => db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(voidFirstId));
  assert.ok(secondRow.voided_at);
  const secondAudit = auditRows().filter((row) => row.subject === voidFirstId);
  assert.equal(secondAudit.filter((row) => row.action === 'order.voided').length, 1);
  assert.equal(secondAudit.filter((row) => /^receipt\./.test(row.action)).length, 0,
    'the refused print after void writes no receipt audit row');
});

test('a stale receipt refreshes to VOID after ORDER_VOIDED and a failed refresh never shows a valid sale', async () => {
  const normalOrder = {
    id: 'CC-VOID-01',
    brand: { en: 'Test Cafe' },
    place: 'Table 1',
    created_at: '2026-12-26T09:00:00.000Z',
    created_by: 'winta',
    created_by_name: 'Winta Waiter',
    total: 200,
    items: [{ quantity: 2, name: { en: 'Test Dish' }, line_total: 200 }],
    voided_at: null,
    voided_by: null,
    voided_by_name: null,
    void_reason: null
  };
  const voidedOrder = {
    ...normalOrder,
    voided_at: '2026-12-26T10:15:00.000Z',
    voided_by: 'makeda',
    voided_by_name: 'Makeda Manager',
    void_reason: 'wrong table'
  };
  let mode = 'success';
  const harness = makeReceiptHarness((path, options) => {
    const method = options.method ?? 'GET';
    if (path === '/api/orders/CC-VOID-01/print' && method === 'POST') {
      return {
        ok: false,
        status: 409,
        json: async () => ({ error: 'a voided order cannot be printed', code: 'ORDER_VOIDED' })
      };
    }
    if (path === '/api/orders/CC-VOID-01' && method === 'GET') {
      if (mode === 'success') {
        return { ok: true, status: 200, json: async () => ({ order: voidedOrder }) };
      }
      if (mode === 'stale') {
        return { ok: true, status: 200, json: async () => ({ order: normalOrder }) };
      }
      throw new Error('network unavailable');
    }
    throw new Error(`unexpected request ${method} ${path}`);
  });
  const el = (id) => harness.elements.get(id);

  harness.api.render(normalOrder);
  assert.equal(el('receiptVoid').hidden, true);
  assert.equal(el('receiptPrint').disabled, false);

  await harness.api.printReceipt();
  assert.equal(harness.printCalls, 0, 'the refused print never calls window.print()');
  assert.deepEqual(
    harness.fetchCalls.map((call) => `${call.method} ${call.path}`),
    ['POST /api/orders/CC-VOID-01/print', 'GET /api/orders/CC-VOID-01'],
    'ORDER_VOIDED triggers one refresh read of the order'
  );
  assert.equal(harness.document.body.classList.contains('receipt--void'), true);
  assert.equal(el('receiptVoid').hidden, false, 'the VOID banner is shown after the refresh');
  assert.equal(el('receiptVoidLabel').textContent, 'VOID');
  assert.equal(el('receiptVoidNote').textContent, 'Not a valid sale');
  assert.equal(el('receiptVoidBy').textContent, 'Voided by Makeda Manager');
  assert.match(el('receiptVoidAt').textContent, /^Voided .+/);
  assert.equal(el('receiptVoidReason').textContent, 'Reason: wrong table');
  assert.equal(el('receiptTotalLabel').textContent, 'Original total');
  assert.equal(el('receiptPrint').disabled, true, 'printing stays disabled after the refresh');
  assert.equal(el('receiptPrint').textContent, 'Print disabled (voided)');
  assert.equal(el('receiptError').hidden, false);
  assert.equal(el('receiptError').textContent, 'Voided orders cannot be printed.');
  assert.equal(el('receiptWrap').hidden, false);

  /* A failed refresh must never leave the old normal receipt looking printable. */
  mode = 'fail';
  harness.api.render(normalOrder);
  assert.equal(el('receiptWrap').hidden, false);
  await harness.api.printReceipt();
  assert.equal(harness.printCalls, 0);
  assert.equal(el('receiptWrap').hidden, true, 'the stale receipt is hidden on refresh failure');
  assert.equal(el('receiptRefused').hidden, false, 'the refusal screen replaces the stale receipt');
  assert.match(el('receiptRefusedText').textContent, /voided/i);
  assert.match(el('receiptRefusedText').textContent, /could not be refreshed/i);
  assert.equal(el('receiptPrint').disabled, true);

  /* A refresh that unexpectedly returns an unvoided order is equally unsafe. */
  mode = 'stale';
  harness.api.render(normalOrder);
  await harness.api.printReceipt();
  assert.equal(harness.printCalls, 0);
  assert.equal(el('receiptWrap').hidden, true);
  assert.equal(el('receiptRefused').hidden, false);
});

test('history filters exclude voided orders from Completed but keep them in All with VOID', () => {
  const i18n = historyTestI18n();
  const deliveredAt = '2026-12-20T09:00:00.000Z';
  const voidedAt = '2026-12-26T14:15:30.000Z';
  const baseItems = [{ quantity: 1, name: { en: 'Test Dish' }, line_total: 100 }];
  const completed = {
    id: 'CC-OK-01', status: 'delivered', order_type: 'table', table_or_room: 'T1',
    created_at: '2026-12-20T08:00:00.000Z', delivered_at: deliveredAt,
    voided_at: null, voided_by: null, voided_by_name: null, void_reason: null,
    created_by: 'winta', created_by_name: 'Winta Waiter',
    note: '', wait_minutes: 0, item_count: 1, total: 100, items: baseItems
  };
  const voidedCompleted = {
    ...completed,
    id: 'CC-VOID-DONE',
    voided_at: '2026-12-26T15:00:00.000Z',
    voided_by: 'makeda',
    voided_by_name: 'Makeda Manager',
    void_reason: 'completed then voided'
  };
  const voidedNever = {
    ...completed,
    id: 'CC-VOID-OPEN',
    status: 'new',
    created_at: '2026-12-26T13:00:00.000Z',
    delivered_at: null,
    voided_at: voidedAt,
    voided_by: 'makeda',
    voided_by_name: 'Makeda Manager',
    void_reason: 'never delivered void'
  };
  const orders = [voidedNever, voidedCompleted, completed];

  assert.equal(historyEventAt(completed), deliveredAt, 'delivery time wins when present');
  assert.equal(historyEventAt(voidedCompleted), deliveredAt, 'a completed-then-voided order keeps its delivery time');
  assert.equal(historyEventAt(voidedNever), voidedAt, 'a never-delivered void uses its void time');
  assert.equal(
    historyEventDate(voidedNever),
    deliveredDate({ delivered_at: voidedAt }),
    'history event date uses the same fallback as the server COALESCE'
  );
  assert.equal(
    historyEventClock(voidedNever, i18n),
    deliveredClock({ delivered_at: voidedAt }, i18n),
    'history event clock uses the same fallback as the server COALESCE'
  );

  const deliveredDateText = historyEventDate(completed);
  const deliveredClockText = historyEventClock(completed, i18n);
  const voidedDateText = historyEventDate(voidedNever);
  const voidedClockText = historyEventClock(voidedNever, i18n);
  const voidedCompletedWhen = historyEventDate(voidedCompleted);
  const voidedCompletedClock = historyEventClock(voidedCompleted, i18n);
  const completedAtLabel = i18n.t('staff.deliveredAt');
  const rawNotRecorded = i18n.t('staff.notRecorded');
  const notRecorded = rawNotRecorded.charAt(0).toLocaleUpperCase(i18n.code) + rawNotRecorded.slice(1);

  for (const kind of ['staff', 'history']) {
    const harness = makeHistoryHarness(kind);
    harness.setOrders(orders);
    const htmlOf = () => harness.elements.get(harness.rowsId).innerHTML;

    harness.state.historyFilter = 'delivered';
    harness.details.render();
    const completedHtml = htmlOf();
    assert.ok(completedHtml.includes('CC-OK-01'), `${kind}: normal completed order remains visible`);
    assert.ok(!completedHtml.includes('CC-VOID-DONE'), `${kind}: voided completed order is excluded from Completed`);
    assert.ok(!completedHtml.includes('CC-VOID-OPEN'), `${kind}: voided never-delivered order is excluded from Completed`);
    assert.ok(completedHtml.includes(deliveredDateText), `${kind}: completed row shows its delivery date`);
    assert.ok(completedHtml.includes(deliveredClockText), `${kind}: completed row shows its delivery time`);

    harness.state.historyFilter = 'all';
    harness.details.render();
    const allHtml = htmlOf();
    for (const id of ['CC-OK-01', 'CC-VOID-DONE', 'CC-VOID-OPEN']) {
      assert.ok(allHtml.includes(id), `${kind}: ${id} stays visible in All History`);
    }
    assert.ok(allHtml.includes('hist__status--void') && allHtml.includes('VOID'),
      `${kind}: voided rows keep the VOID marker`);
    assert.ok(allHtml.includes('/staff/receipt?id=CC-VOID-OPEN'),
      `${kind}: a voided row keeps its receipt link`);

    const neverWhen = rowWhenCell(allHtml, 'CC-VOID-OPEN');
    assert.ok(neverWhen.includes(voidedDateText), `${kind}: never-delivered void row shows void date`);
    assert.ok(neverWhen.includes(voidedClockText), `${kind}: never-delivered void row shows void time`);

    const completedVoidWhen = rowWhenCell(allHtml, 'CC-VOID-DONE');
    assert.ok(completedVoidWhen.includes(voidedCompletedWhen),
      `${kind}: completed-then-voided row shows its delivery date`);
    assert.ok(completedVoidWhen.includes(voidedCompletedClock),
      `${kind}: completed-then-voided row shows its delivery time`);
    assert.ok(!completedVoidWhen.includes(voidedClockText),
      `${kind}: completed-then-voided row does not replace delivery time with void time`);

    harness.details.openDetail('CC-VOID-OPEN');
    const detailHtml = harness.elements.get('historyDetailBody').innerHTML;
    assert.ok(detailHtml.includes('VOID'), `${kind}: detail keeps the VOID status`);
    assert.ok(detailHtml.includes('Makeda Manager'), `${kind}: detail shows the voiding manager`);
    assert.ok(detailHtml.includes('never delivered void'), `${kind}: detail shows the void reason`);
    assert.ok(detailHtml.includes(voidedClockText), `${kind}: detail keeps the separate void timestamp`);
    assert.ok(detailHtml.includes(voidedDateText), `${kind}: detail event date matches the row`);
    assert.ok(
      detailHtml.includes(`<dt>${completedAtLabel}</dt><dd>${notRecorded}</dd>`),
      `${kind}: detail still says Completed at is not recorded for a never-delivered void`
    );
  }
});

