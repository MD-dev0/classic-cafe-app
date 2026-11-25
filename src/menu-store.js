import { randomBytes } from 'node:crypto';
import {
  closeSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/*
 * The manager menu editor's file side.
 *
 * The master copy of the menu is DATA_DIR/menu.json. The database is a seeded
 * read model for the board and the order route, not the place a price edit is
 * authored: every save writes the file first, then updates MENU_ITEMS to match.
 * That is what makes a restart safe - boot reseeds from the same file - and it
 * is why a failed file write must leave the old file exactly as it was.
 *
 * No config import here. Callers pass DATA_DIR and ROOT so this module can be
 * tested without touching the live data folder or creating one on import.
 */

export const PRICE_MIN = 1;
export const PRICE_MAX = 100000;
export const MENU_VERSION_DIR = 'menu-versions';

const DEFAULT_OPS = {
  closeSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync
};

function opsWith(overrides = {}) {
  return { ...DEFAULT_OPS, ...overrides };
}

/** Is `child` the same folder as `parent` or inside it, after resolving both? */
export function isPathInside(parent, child) {
  if (!parent || !child) return false;
  const from = resolve(String(parent));
  const to = resolve(String(child));
  const rel = relative(from, to);
  if (rel === '') return true;
  const lower = rel.toLowerCase();
  return !isAbsolute(rel) && lower !== '..' && !lower.startsWith(`..${sep}`);
}

/**
 * Why the menu editor may not write here, or null when it may.
 *
 * The default DATA_DIR is <repo>/data. That is fine for the shipped demo and
 * the tests, but a manager edit must never write into the repository, demo/ or
 * public/. The café runs with DATA_DIR pointing at its own trial folder, which
 * is outside the checkout. The message names the fix rather than the rule.
 */
export function dataDirEditProblem(dataDir, repoRoot) {
  const dir = String(dataDir ?? '').trim();
  if (!dir) {
    return 'DATA_DIR is not set. Menu editing writes only outside the application folder; set DATA_DIR to the café data folder.';
  }
  if (isPathInside(repoRoot, dir)) {
    return 'DATA_DIR points inside the application folder. Menu editing writes only outside the repository; set DATA_DIR to the café data folder.';
  }
  return null;
}

export function menuFilePath(dataDir) {
  return join(dataDir, 'menu.json');
}

export function menuVersionsDir(dataDir) {
  return join(dataDir, MENU_VERSION_DIR);
}

/**
 * Write a file beside its target, flush it, then rename it into place.
 *
 * Rename is the atomic step: a reader sees the old file or the new one, never a
 * half-written menu. A failure before the rename leaves the target untouched;
 * the temporary file is the only thing removed, and only after the failure.
 */
function atomicWrite(path, contents, ops) {
  const directory = dirname(path);
  ops.mkdirSync(directory, { recursive: true });
  const temp = join(
    directory,
    `.${basename(path)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  );
  let fd = null;
  try {
    fd = ops.openSync(temp, 'wx');
    ops.writeSync(fd, Buffer.isBuffer(contents) ? contents : Buffer.from(String(contents), 'utf8'));
    ops.fsyncSync(fd);
    ops.closeSync(fd);
    fd = null;
    ops.renameSync(temp, path);
  } catch (err) {
    if (fd !== null) {
      try { ops.closeSync(fd); } catch { /* the original failure is the one to report */ }
    }
    try { ops.unlinkSync(temp); } catch { /* no temp file was created, or it is already gone */ }
    throw err;
  }
}

/** Keep the menu as it was before an edit. Every version is kept. */
export function snapshotMenu({ dataDir, bytes, ops = {} }) {
  const directory = menuVersionsDir(dataDir);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const name = `menu-${stamp}-${randomBytes(4).toString('hex')}.json`;
  const target = join(directory, name);
  atomicWrite(target, bytes, opsWith(ops));
  return target;
}

/** Replace DATA_DIR/menu.json in one atomic step. */
export function writeMenuAtomic({ dataDir, menu, ops = {} }) {
  const text = `${JSON.stringify(menu, null, 2)}\n`;
  const target = menuFilePath(dataDir);
  atomicWrite(target, text, opsWith(ops));
  return target;
}

/** Snapshot the old file, then write the new one. */
export function saveMenuFile({ dataDir, oldBytes, menu, ops = {} }) {
  const snapshot = snapshotMenu({ dataDir, bytes: oldBytes, ops: opsWith(ops) });
  const target = writeMenuAtomic({ dataDir, menu, ops: opsWith(ops) });
  return { snapshot, target };
}

/** Put a previous menu back, atomically. Used when the database save fails. */
export function restoreMenuFile({ dataDir, bytes, ops = {} }) {
  const target = menuFilePath(dataDir);
  atomicWrite(target, bytes, opsWith(ops));
  return target;
}
