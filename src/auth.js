import { randomBytes, randomInt, scryptSync, timingSafeEqual, createHmac } from 'node:crypto';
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

/* ------------------------------------------------------ password policy */

export const PASSWORD_MIN_LENGTH = 8;
export const TEMP_PASSWORD_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const TEMP_PASSWORD_LENGTH = 12;

/*
 * No 0/O, no 1/l/I. A temporary password is read aloud and copied off a screen,
 * so the characters that get confused with one another are left out entirely.
 * The alphabet is still 57 characters wide; twelve choices from it are far
 * beyond guessing for the seven days the password lives.
 */
const TEMP_PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

/**
 * A cryptographically secure one-time password.
 *
 * randomInt() is Node's CSPRNG-backed integer generator, so this does not use
 * Math.random() and does not need rejection sampling of a byte stream. The
 * result is returned to the caller once; callers must hash it and must not log
 * it, store it, or put it in an audit entry.
 */
export function generateTemporaryPassword(length = TEMP_PASSWORD_LENGTH) {
  const size = Math.max(10, Math.floor(Number(length) || TEMP_PASSWORD_LENGTH));
  let out = '';
  for (let i = 0; i < size; i += 1) out += TEMP_PASSWORD_ALPHABET[randomInt(0, TEMP_PASSWORD_ALPHABET.length)];
  return out;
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
const sessions = new Map(); // token -> { username, generation, expires }

export function createSession(username) {
  const token = randomBytes(24).toString('base64url');
  /*
   * The generation is read from the account at the moment the session is made.
   * A password change bumps it, so every token carrying the old number fails at
   * the next request - including tokens held by another process or a lost phone.
   */
  const account = findStaff(username);
  sessions.set(token, {
    username,
    generation: account?.session_generation ?? 0,
    expires: Date.now() + SESSION_TTL_MS
  });
  return token;
}

/**
 * Drop every in-memory session for one account.
 *
 * The database generation is the real revocation: this only frees the map and
 * makes the loss immediate on this process. A script reset in another process
 * cannot call this, which is exactly why staffFromRequest() also compares the
 * generation on every request.
 */
export function destroySessionsFor(username) {
  for (const [token, s] of sessions) {
    if (s.username === username) sessions.delete(token);
  }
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
   * Password changes and resets bump session_generation. A token created before
   * that bump is refused here, even though it is still in this process's map -
   * this is what signs a lost phone out when the owner resets their password on
   * the café PC, where no API request can reach the in-memory map.
   */
  if ((session.generation ?? 0) !== (account.session_generation ?? 0)) {
    sessions.delete(token);
    return null;
  }
  /*
   * The role reaches every route check already canonical. An unknown stored
   * value becomes null and is denied everywhere rather than being passed
   * through as a display string.
   */
  return {
    username: account.username,
    name: account.name,
    role: normalizeRole(account.role),
    mustChangePassword: !!account.must_change_password
  };
}

/* --------------------------------------------------------------- accounts */

/** One account row by username, or undefined. The hash stays server-side. */
export function findStaff(username) {
  return db.prepare('SELECT * FROM STAFF WHERE username = ?').get(String(username ?? '').trim());
}

/** Every account, without its password hash. Used by the café-PC scripts. */
export function listStaff() {
  return db.prepare(`
    SELECT username, name, role, must_change_password, temp_password_expires_at,
           failed_attempts, locked_until, created_at, updated_at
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

/* ------------------------------------------------------- account state */

/*
 * D9, in numbers: five failures for one username inside fifteen minutes locks
 * that username for fifteen minutes. The counters live on the account row, so a
 * restart does not clear a lock or a failure window.
 */
export const LOCK_MAX_FAILURES = 5;
export const LOCK_WINDOW_MS = 15 * 60 * 1000;
export const LOCK_DURATION_MS = 15 * 60 * 1000;

/** Whether locked_until is still in the future. */
export function isAccountLocked(account, now = Date.now()) {
  const until = Date.parse(account?.locked_until ?? '');
  return Number.isFinite(until) && until > now;
}

/**
 * Whether a temporary password has run out.
 *
 * A `must_change_password` account with no expiry is treated as expired rather
 * than as valid forever: fail closed, and let a manager reset it again. Every
 * path that issues a temporary password writes the expiry in the same UPDATE.
 */
export function temporaryPasswordExpired(account, now = Date.now()) {
  if (!account?.must_change_password) return false;
  const until = Date.parse(account?.temp_password_expires_at ?? '');
  return !Number.isFinite(until) || until <= now;
}

/** Clear the failure counter, window and any expired lock. */
export function clearLoginFailures(username) {
  db.prepare(`
    UPDATE STAFF
       SET failed_attempts = 0, failed_window_start = NULL, locked_until = NULL,
           updated_at = ?
     WHERE username = ?
  `).run(nowIso(), username);
}

/**
 * Record one failed sign-in and lock the account on the fifth failure inside the
 * window. Returns the new state so the caller can audit it without re-reading.
 */
export function recordLoginFailure(account, now = Date.now()) {
  const started = Date.parse(account?.failed_window_start ?? '');
  const sameWindow = Number.isFinite(started) && now - started <= LOCK_WINDOW_MS;
  const attempts = sameWindow ? Number(account?.failed_attempts ?? 0) + 1 : 1;
  const windowStart = sameWindow ? account.failed_window_start : new Date(now).toISOString();
  const lockedUntil =
    attempts >= LOCK_MAX_FAILURES ? new Date(now + LOCK_DURATION_MS).toISOString() : null;
  db.prepare(`
    UPDATE STAFF
       SET failed_attempts = ?, failed_window_start = ?, locked_until = ?, updated_at = ?
     WHERE username = ?
  `).run(attempts, windowStart, lockedUntil, new Date(now).toISOString(), account.username);
  return { attempts, lockedUntil };
}

/**
 * Replace an account's password with one the person chose.
 *
 * Clears the forced-change flag and the temporary expiry, because the temporary
 * password is now dead. Bumps the session generation: every token issued before
 * this moment stops being accepted.
 */
export function applyOwnPassword(username, passwordHash) {
  db.prepare(`
    UPDATE STAFF
       SET password_hash = ?, must_change_password = 0, temp_password_expires_at = NULL,
           failed_attempts = 0, failed_window_start = NULL, locked_until = NULL,
           session_generation = session_generation + 1, updated_at = ?
     WHERE username = ?
  `).run(passwordHash, nowIso(), username);
}

/**
 * Replace an account's password with a one-time temporary password.
 *
 * The same function serves a manager reset; there is deliberately no second code
 * path. The password itself is never passed here - only its hash.
 */
export function applyTemporaryPassword(username, passwordHash, expiresAt) {
  db.prepare(`
    UPDATE STAFF
       SET password_hash = ?, must_change_password = 1, temp_password_expires_at = ?,
           failed_attempts = 0, failed_window_start = NULL, locked_until = NULL,
           session_generation = session_generation + 1, updated_at = ?
     WHERE username = ?
  `).run(passwordHash, expiresAt, nowIso(), username);
}

/** Clear a lock without changing the password. */
export function unlockStaffAccount(username) {
  db.prepare(`
    UPDATE STAFF
       SET locked_until = NULL, failed_attempts = 0, failed_window_start = NULL,
           updated_at = ?
     WHERE username = ?
  `).run(nowIso(), username);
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
