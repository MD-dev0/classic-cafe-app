import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(here, '..');
export const PUBLIC_DIR = join(ROOT, 'public');

/*
 * Where the writable data lives.
 *
 * A packaged install often gives the application directory back read-only and
 * mounts one small volume for the things that change. DATA_DIR is that mount:
 * orders.db and config.json live there. A relative value is resolved from the
 * repository root, so `DATA_DIR=runtime-data` does what a person expects.
 */
const SOURCE_DATA_DIR = join(ROOT, 'data');
export const DATA_DIR = process.env.DATA_DIR?.trim()
  ? resolve(ROOT, process.env.DATA_DIR.trim())
  : SOURCE_DATA_DIR;

const EXAMPLE_CONFIG = join(SOURCE_DATA_DIR, 'config.example.json');

/**
 * Create the data directory and, on a fresh install, seed config.json from the
 * committed example.
 *
 * The example is deliberately the only copy of the brand file in version
 * control: config.json holds staff password hashes, so the live file stays out
 * of git and is created once, on the first start, with demo-safe values.
 */
export function ensureData() {
  mkdirSync(DATA_DIR, { recursive: true });
  const target = join(DATA_DIR, 'config.json');
  if (existsSync(target)) return { created: false, path: target };
  if (!existsSync(EXAMPLE_CONFIG)) {
    throw new Error(
      `data/config.json is missing and ${EXAMPLE_CONFIG} is not there to create it from.`
    );
  }
  copyFileSync(EXAMPLE_CONFIG, target);
  return { created: true, path: target };
}

ensureData();

/**
 * The real path to a data file.
 *
 * menu.json is shipped with the application and is not venue-writable state, so
 * a DATA_DIR volume that contains config.json and orders.db does not need a
 * second copy of it. config.json and the database always come from DATA_DIR.
 */
export function dataFile(name) {
  const local = join(DATA_DIR, name);
  if (existsSync(local)) return local;
  if (name === 'menu.json') {
    const shipped = join(SOURCE_DATA_DIR, name);
    if (existsSync(shipped)) return shipped;
  }
  return local;
}

const cache = new Map();

/**
 * Read a JSON file from data/, re-parsing only when it changes on disk.
 *
 * Branding, menu copy, prices and the location list all live in data/. Watching
 * the mtime means you can edit config.json in a text editor, hit refresh in the
 * browser, and see the new brand without restarting the server. That is the
 * whole reason branding is data and not code.
 */
function live(file, fallback) {
  const path = dataFile(file);
  let mtimeMs;
  try {
    mtimeMs = statSync(path).mtimeMs;
  } catch {
    return fallback;
  }
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === mtimeMs) return hit.value;
  const value = JSON.parse(readFileSync(path, 'utf8'));
  cache.set(file, { mtimeMs, value });
  return value;
}

/**
 * Environment overrides applied to the config as it is read.
 *
 * STAFF_PASSWORD_HASH lets a host keep the password out of the mounted config
 * file entirely. It replaces the hash on every account: there is one shared
 * venue password today, and the usernames and roles remain data.
 */
function withEnv(c) {
  if (!c) return c;
  const hash = String(process.env.STAFF_PASSWORD_HASH ?? '').trim();
  if (!hash) return c;
  const staff = c.staff ?? [];
  return {
    ...c,
    staff: staff.map((account) => ({ ...account, passwordHash: hash }))
  };
}

export const config = () => withEnv(live('config.json', null));
export const menu = () => live('menu.json', { categories: [], items: [] });

/** Whether this boot is a demo. Careful: only the exact string "1" is on. */
export function demoMode() {
  return String(process.env.DEMO_MODE ?? '').trim() === '1';
}

/**
 * The address stamped inside every printed QR code.
 *
 * PUBLIC_BASE_URL is the deployment's own address and wins for this boot, which
 * is what a hosted venue or a tunnel needs. QR_BASE_URL remains as a backwards-
 * compatible alias for demos that already set it. The file's qr.baseUrl is the
 * final fallback.
 *
 * Empty or whitespace is treated as unset, so `PUBLIC_BASE_URL=` behaves exactly
 * as if it had never been passed. The scanned link itself is a path (/t/T7),
 * resolved by the server that answers it, so a code keeps working on whatever
 * domain is pointed at it without being reprinted.
 */
export function qrBaseUrl(c = config()) {
  const override = String(process.env.PUBLIC_BASE_URL ?? process.env.QR_BASE_URL ?? '').trim();
  return override || String(c?.qr?.baseUrl ?? '').trim();
}

/** Which environment variable supplied the printed address, if any. */
export function qrBaseUrlSource() {
  if (String(process.env.PUBLIC_BASE_URL ?? '').trim()) return 'PUBLIC_BASE_URL';
  if (String(process.env.QR_BASE_URL ?? '').trim()) return 'QR_BASE_URL';
  return null;
}

/** Forget everything memoised. Used by scripts/reseed.js. */
export function reload() {
  cache.clear();
}
