import { randomBytes, scryptSync, timingSafeEqual, createHmac } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, config } from './config.js';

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
  const account = (config().staff ?? []).find((s) => s.username === session.username);
  if (!account) return null;
  return { username: account.username, name: account.name, role: account.role };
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
