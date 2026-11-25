/*
 * Where backups live, and how one is named.
 *
 * backup.js, restore-check.js, nightly.js and restore-copy.js all need the same
 * answer to three questions: which folder holds the backups, which folder is the
 * newest, and does this path point inside that folder. Keeping the answers here
 * means the four scripts cannot drift apart.
 *
 * BACKUP_ROOT is resolved from the application folder when it is relative, so a
 * person can write `set BACKUP_ROOT=..\ClassicCafeBackups` in CMD. Unset, it is
 * the application folder itself, which is what the scripts have always done.
 */
import { readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { DATA_DIR, ROOT } from '../src/config.js';

/** The marker nightly writes into a folder it created. */
export const NIGHTLY_MARKER = '.nightly-backup.json';

/** Only folders nightly itself named, never `data-backup-night` or a manual one. */
export const NIGHTLY_PATTERN = /^data-backup-\d{8}-\d{6}-nightly$/;

const fold = process.platform === 'win32' ? (value) => value.toLowerCase() : (value) => value;

/** The folder that holds backups: BACKUP_ROOT when set, else the app folder. */
export function backupRoot(env = process.env) {
  const value = String(env.BACKUP_ROOT ?? '').trim();
  return value ? resolve(ROOT, value) : ROOT;
}

/** A path given on the command line: absolute stays absolute, relative from app. */
export function resolveGivenPath(given) {
  return isAbsolute(given) ? resolve(given) : resolve(ROOT, given);
}

/** The most recent data-backup-* direct child, or null when there is none. */
export function newestBackupDir(root) {
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  const dirs = entries
    .filter((entry) => entry.isDirectory() && /^data-backup-/.test(entry.name))
    .map((entry) => {
      const full = join(root, entry.name);
      return { full, name: entry.name, mtimeMs: statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  return dirs.length ? dirs[0].full : null;
}

/** True when two paths name the same place, ignoring Windows case. */
export function samePath(a, b) {
  return fold(resolve(a)) === fold(resolve(b));
}

/** True when child is parent or sits under it. */
export function isInside(child, parent) {
  const base = fold(resolve(parent));
  const target = fold(resolve(child));
  const rel = relative(base, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** True for C:\ or \\server\share\, the roots nightly must never prune. */
export function isDriveRoot(path) {
  const full = resolve(path);
  const root = parse(full).root;
  return fold(full) === fold(root) || fold(full) === fold(root.replace(/[\\/]+$/, ''));
}

/** The live data folder, exported so the scripts agree on what "live" means. */
export { DATA_DIR, ROOT };
