/*
 * One nightly backup, proved before it is trusted.
 *
 *   npm run nightly
 *
 * The steps, in order:
 *   1. refuse a BACKUP_ROOT that must never be pruned;
 *   2. take the existing consistent backup (scripts/backup.js, VACUUM INTO);
 *   3. run restore-check against that exact new folder;
 *   4. only after that passes, keep the newest 14 marked nightly folders;
 *   5. optionally copy the new folder to BACKUP_COPY_DIR (a USB drive).
 *
 * Nothing is deleted when step 3 fails. Retention touches only direct children
 * of BACKUP_ROOT whose name matches data-backup-*-nightly AND which carry the
 * marker this script writes. A hand-made `npm run backup` folder, an older
 * `data-backup-night` folder, and an unmarked folder are never candidates.
 *
 * Output separates the local result from the USB result. Exit codes:
 *   0  PASS
 *   1  FAIL (backup, restore check or retention)
 *   2  WARN: local PASS, USB copy failed; the local backup is still valid
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DATA_DIR,
  NIGHTLY_MARKER,
  NIGHTLY_PATTERN,
  ROOT,
  backupRoot,
  isDriveRoot,
  isInside,
  resolveGivenPath,
  samePath
} from './backup-paths.js';
import { MANIFEST_FILE, OPTIONAL_DIRS } from './backup-data.js';

export const KEEP = 14;

/**
 * Fail before taking a backup when BACKUP_ROOT is a folder nightly must never
 * prune. Doing this first also means an unsafe setting cannot write a backup
 * into the live data folder or the repository.
 */
export function assertNightlyRoot(root) {
  const full = resolve(root);
  if (isDriveRoot(full)) {
    throw new Error(`BACKUP_ROOT is a drive root (${full}); choose a folder on the drive.`);
  }
  if (samePath(full, DATA_DIR)) {
    throw new Error(`BACKUP_ROOT is the live DATA_DIR (${full}); choose a different folder.`);
  }
  if (isInside(full, DATA_DIR)) {
    throw new Error(`BACKUP_ROOT is inside the live DATA_DIR (${full}); choose a different folder.`);
  }
  if (samePath(full, ROOT)) {
    throw new Error(`BACKUP_ROOT is the application folder and repository (${full}); choose a folder outside it.`);
  }
  if (isInside(full, ROOT)) {
    throw new Error(`BACKUP_ROOT is inside the repository (${full}); choose a folder outside it.`);
  }
}

/**
 * Keep the newest KEEP marked nightly folders and delete older ones.
 *
 * The newest folder is passed in explicitly and is never a deletion candidate,
 * even if a clock change makes an older folder look newer. Only direct children
 * are listed; a nested folder is never discovered.
 */
export function pruneNightlyBackups(root, newest) {
  assertNightlyRoot(root);
  const newestPath = resolve(newest);
  const dirs = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && NIGHTLY_PATTERN.test(entry.name))
    .map((entry) => {
      const full = join(root, entry.name);
      return {
        full,
        name: entry.name,
        mtimeMs: statSync(full).mtimeMs,
        marked: existsSync(join(full, NIGHTLY_MARKER))
      };
    })
    .filter((entry) => entry.marked)
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));

  const keep = new Set(dirs.slice(0, KEEP).map((entry) => resolve(entry.full)));
  keep.add(newestPath);

  const deleted = [];
  for (const entry of dirs) {
    if (keep.has(resolve(entry.full))) continue;
    rmSync(entry.full, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    deleted.push(entry.full);
  }

  const newestIsMarked = dirs.some((entry) => resolve(entry.full) === newestPath);
  return { kept: dirs.length - deleted.length + (newestIsMarked ? 0 : 1), deleted };
}

function runBackupStep(root) {
  const run = spawnSync(process.execPath, ['scripts/backup.js', 'nightly'], {
    cwd: ROOT,
    env: process.env,
    encoding: 'utf8'
  });
  if (run.stdout) process.stdout.write(run.stdout);
  if (run.stderr) process.stderr.write(run.stderr);
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(`backup.js exited ${run.status}`);

  const marked = `${run.stdout}\n${run.stderr}`.match(/^\s*Wrote (.+)$/m);
  if (!marked) throw new Error('backup.js did not report the folder it wrote');
  const dir = resolve(marked[1].trim());
  if (!isInside(dir, root)) throw new Error(`backup.js wrote outside BACKUP_ROOT: ${dir}`);

  for (const file of ['orders.db', 'config.json', 'menu.json', MANIFEST_FILE]) {
    if (!existsSync(join(dir, file))) throw new Error(`the new backup is missing ${file}`);
  }
  for (const dirName of OPTIONAL_DIRS) {
    if (existsSync(join(DATA_DIR, dirName)) && !existsSync(join(dir, dirName))) {
      throw new Error(`the new backup is missing ${dirName}`);
    }
  }

  const marker = {
    kind: 'classic-cafe-nightly-backup',
    version: 1,
    created_at: new Date().toISOString()
  };
  writeFileSync(join(dir, NIGHTLY_MARKER), `${JSON.stringify(marker, null, 2)}\n`, { flag: 'wx' });
  return dir;
}

function runRestoreCheckStep(dir) {
  const run = spawnSync(process.execPath, ['scripts/restore-check.js', dir], {
    cwd: ROOT,
    env: process.env,
    encoding: 'utf8'
  });
  if (run.stdout) process.stdout.write(run.stdout);
  if (run.stderr) process.stderr.write(run.stderr);
  if (run.error) return { ok: false, status: 1, error: run.error.message };
  return { ok: run.status === 0, status: run.status ?? 1 };
}

function copyBackupStep(dir, copyRoot) {
  const destinationRoot = resolveGivenPath(copyRoot);
  const dest = join(destinationRoot, basename(dir));
  if (existsSync(dest)) throw new Error(`destination already exists: ${dest}`);
  mkdirSync(destinationRoot, { recursive: true });
  cpSync(dir, dest, { recursive: true, force: false, errorOnExist: true });
  return dest;
}

/**
 * Run the whole night, with the steps injectable so the retention rule can be
 * tested without pretending a corrupt database into existence.
 */
export function runNightly({
  root = backupRoot(),
  copyRoot = String(process.env.BACKUP_COPY_DIR ?? '').trim() || null,
  runBackup = runBackupStep,
  runRestoreCheck = runRestoreCheckStep,
  prune = pruneNightlyBackups,
  copyBackup = copyBackupStep,
  log = console.log,
  logError = console.error
} = {}) {
  log('\n  Nightly backup');

  try {
    assertNightlyRoot(root);
  } catch (err) {
    logError(`  Local: FAIL - ${err.message}`);
    logError('  USB: not attempted');
    logError('\n  FAIL\n');
    return 1;
  }

  let dir;
  try {
    dir = runBackup(root);
  } catch (err) {
    logError(`  Local: FAIL - backup failed: ${err.message}`);
    logError('  USB: not attempted');
    logError('\n  FAIL\n');
    return 1;
  }

  const checked = runRestoreCheck(dir);
  if (!checked.ok) {
    logError(`  Local: FAIL - restore check failed for ${dir}`);
    logError('  USB: not attempted');
    logError('\n  FAIL\n');
    return 1;
  }

  let retention;
  try {
    retention = prune(root, dir);
  } catch (err) {
    logError(`  Local: FAIL - retention failed: ${err.message}`);
    logError('  USB: not attempted');
    logError('\n  FAIL\n');
    return 1;
  }

  let usb;
  if (!copyRoot) {
    usb = { state: 'not set' };
  } else {
    try {
      usb = { state: 'copied', dest: copyBackup(dir, copyRoot) };
    } catch (err) {
      usb = { state: 'failed', message: err.message };
    }
  }

  log(`  Local: PASS - ${dir}`);
  log(`  Restore check: PASS; retention kept ${retention.kept}, removed ${retention.deleted.length}.`);
  if (usb.state === 'not set') {
    log('  USB: not set');
  } else if (usb.state === 'copied') {
    log(`  USB: copied to ${usb.dest}`);
  } else {
    logError(`  USB: FAILED - ${usb.message}`);
  }

  if (usb.state === 'failed') {
    logError('\n  WARN (local PASS, USB copy failed)\n');
    return 2;
  }

  log('\n  PASS\n');
  return 0;
}

const invokedDirectly =
  process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) process.exitCode = runNightly();
