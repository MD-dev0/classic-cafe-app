import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(here, '..');
export const DATA_DIR = join(ROOT, 'data');
export const PUBLIC_DIR = join(ROOT, 'public');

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
  const path = join(DATA_DIR, file);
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

export const config = () => live('config.json', null);
export const menu = () => live('menu.json', { categories: [], items: [] });

/**
 * The address stamped inside every printed QR code.
 *
 * config.qr.baseUrl is the venue's real address, and it is the value
 * scripts/lint-data.js and scripts/verify-qr.js hold to account: those two read
 * data/config.json directly and know nothing about the environment, so the file
 * cannot be made to look correct by a variable that happens to be set on one
 * machine.
 *
 * QR_BASE_URL overrides it for a single run, which is what a demo or a tunnel
 * needs: the printed sheet has to carry whatever address the guests' phones can
 * actually reach, and that is a property of this boot, not of the venue's data.
 * Empty or whitespace is treated as unset, so `QR_BASE_URL=` behaves exactly as
 * if it had never been passed.
 *
 * Note this is the override for what is *printed*. The scanned link itself is a
 * path — /t/T7 — resolved by the server that answers it, so a code keeps working
 * on whatever domain is pointed at it without being reprinted.
 */
export function qrBaseUrl(c = config()) {
  const override = String(process.env.QR_BASE_URL ?? '').trim();
  return override || String(c?.qr?.baseUrl ?? '').trim();
}

/** Forget everything memoised. Used by scripts/reseed.js. */
export function reload() {
  cache.clear();
}
