import { randomBytes, scryptSync, timingSafeEqual, createHmac } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, config } from './config.js';
import { db, nowIso } from './db.js';

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

/** `scrypt$<salt hex>$<key hex>` */
export function hashPassword(password) {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, SCRYPT.keylen, SCRYPT);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const [scheme, saltHex, keyHex] = stored.split('$');
  if (scheme !== 'scrypt' || !saltHex || !keyHex) return false;
  let key;
  try {
    key = scryptSync(password, Buffer.from(saltHex, 'hex'), SCRYPT.keylen, SCRYPT);
  } catch {
    return false;
  }
  const expected = Buffer.from(keyHex, 'hex');
  if (expected.length !== key.length) return false;
  return timingSafeEqual(key, expected);
}

/* ------------------------------------------------------------- sessions */

const SECRET_FILE = join(DATA_DIR, '.session-secret');

function sessionSecret() {
  if (existsSync(SECRET_FILE)) return readFileSync(SECRET_FILE);
  const secret = randomBytes(32).toString('hex');
  writeFileSync(SECRET_FILE, secret, { mode: 0o600 });
  return secret;
}
const SECRET = sessionSecret();

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const sessions = new Map(); // token -> { username, expires }

export function createSession(username) {
  const token = randomBytes(24).toString('base64url');
  sessions.set(token, { username, expires: Date.now() + SESSION_TTL_MS });
  return token;
}

export function destroySession(token) {
  sessions.delete(token);
}

export function readSession(token) {
  const s = sessions.get(token);
  if (!s) return null;
  if (s.expires < Date.now()) {
    sessions.delete(token);
    return null;
  }
  return s;
}

/** Drop expired sessions. Called periodically so the map cannot grow forever. */
export function sweepSessions() {
  const now = Date.now();
  for (const [token, s] of sessions) if (s.expires < now) sessions.delete(token);
}

/* ------------------------------------------------------ request helpers */

export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function staffFromRequest(req) {
  const token = parseCookies(req.headers.cookie).gara_session;
  if (!token) return null;
  const session = readSession(token);
  if (!session) return null;
  /*
   * The session names a username; the account is read from the database on
   * every request. A deleted account therefore loses its session immediately,
   * and a role changed by a manager takes effect on the next click rather than
   * at the next restart.
   */
  const account = findStaff(session.username);
  if (!account) return null;
  /*
   * The role reaches every route check already canonical. An unknown stored
   * value becomes null and is denied everywhere rather than being passed
   * through as a display string.
   */
  return { username: account.username, name: account.name, role: normalizeRole(account.role) };
}

/* --------------------------------------------------------------- accounts */

/** One account row by username, or undefined. The hash stays server-side. */
export function findStaff(username) {
  return db.prepare('SELECT * FROM STAFF WHERE username = ?').get(String(username ?? '').trim());
}

/** Every account, without its password hash. Used by the café-PC scripts. */
export function listStaff() {
  return db.prepare(`
    SELECT username, name, role, must_change_password, failed_attempts, locked_until,
           created_at, updated_at
    FROM STAFF
    ORDER BY username
  `).all();
}

/**
 * Copy accounts from the old `config.staff` list into STAFF, once.
 *
 * The venue file held accounts before the database did. This runs at boot and
 * does three things on purpose:
 *
 *   - it never writes config.json, so the one-time import cannot damage the
 *     venue's own file;
 *   - it returns a count only, so no username, hash or password is printed;
 *   - it does nothing at all once STAFF has a single row, so a password changed
 *     in the database is never overwritten by the old file on the next restart.
 *
 * A role is stored canonical. A role this build does not know is stored as NULL,
 * which is how "no access" survives a restart honestly.
 */
export function importLegacyStaff(accounts = config()?.staff ?? []) {
  const existing = db.prepare('SELECT COUNT(*) AS n FROM STAFF').get().n;
  if (existing > 0) return 0;
  if (!Array.isArray(accounts) || accounts.length === 0) return 0;

  const insert = db.prepare(`
    INSERT OR IGNORE INTO STAFF
      (username, name, role, password_hash, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const at = nowIso();
  let imported = 0;

  db.exec('BEGIN');
  try {
    for (const account of accounts) {
      const username = String(account?.username ?? '').trim();
      if (!username) continue;
      const result = insert.run(
        username,
        String(account.name ?? username),
        normalizeRole(account.role),
        String(account.passwordHash ?? ''),
        at,
        at
      );
      imported += Number(result.changes);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return imported;
}

/* ---------------------------------------------------------------- roles */

/*
 * The four canonical roles, lowercase, exactly as the matrix in AGENTS.md §4
 * names them. Nothing outside this file may compare a display string.
 *
 * `Head waiter` is the legacy free-text role from the old config: it becomes
 * manager, because that person ran service and closed the till. Anything not in
 * the map - including a typo, an empty string, or a role invented later - maps
 * to null, and null is passed to hasRole() as "no access". A role this file does
 * not recognise can therefore never be mistaken for a manager.
 */
export const ROLES = ['waiter', 'kitchen', 'manager', 'owner'];

const ROLE_MAP = new Map([
  ['waiter', 'waiter'],
  ['kitchen', 'kitchen'],
  ['manager', 'manager'],
  ['owner', 'owner'],
  ['head waiter', 'manager'],
  ['headwaiter', 'manager']
]);

/** Map a stored or legacy role string to a canonical role, or null. */
export function normalizeRole(raw) {
  const key = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  return ROLE_MAP.get(key) ?? null;
}

/**
 * Whether `role` is one of `allowed`.
 *
 * The role is normalised again here rather than trusted, so a caller that hands
 * over a raw config value still gets the canonical answer. `allowed` is a list
 * of canonical roles; an empty or missing list means nobody.
 */
export function hasRole(role, allowed) {
  const canonical = normalizeRole(role);
  return !!canonical && Array.isArray(allowed) && allowed.includes(canonical);
}

export const SESSION_COOKIE = 'gara_session';

export function sessionCookie(token, { clear = false } = {}) {
  const bits = [
    `${SESSION_COOKIE}=${clear ? '' : token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    clear ? 'Max-Age=0' : `Max-Age=${SESSION_TTL_MS / 1000}`
  ];
  return bits.join('; ');
}

/** Unused today, but keeps the CSRF story honest if a cookie ever goes cross-site. */
export function signPayload(payload) {
  return createHmac('sha256', SECRET).update(payload).digest('base64url');
}
