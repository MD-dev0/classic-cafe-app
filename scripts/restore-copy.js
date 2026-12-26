/*
 * Restore a backup into a separate folder, without touching the live venue.
 *
 *   npm run restore-copy -- <backup folder or orders.db> <new empty folder>
 *
 * This is the restore rehearsal, not a live restore. It refuses to write into
 * the live DATA_DIR, into the repository, or into any folder that already holds
 * anything. Every file is copied with COPYFILE_EXCL, so even a race cannot
 * overwrite a file that appeared after the emptiness check.
 *
 * It copies orders.db, config.json, menu.json when they are in the backup, and
 * the complete menu-photos and menu-versions folders including nested files.
 * Before creating the target it validates the backup's manifest checksums, its
 * optional trees and its menu photo references; it refuses symlinks, unsafe
 * relative paths and any backup that would require writing outside the target.
 * It never copies .session-secret or a -wal/-shm file: a VACUUM INTO backup is
 * one complete database, and the session secret is a live credential that a
 * restored venue should replace by signing in again.
 *
 * Every copied file is checked against its SHA-256. Then it opens the copy
 * read-only, runs PRAGMA integrity_check, verifies that the restored menu photo
 * references resolve, and prints the order and account counts. Exit 0 means the
 * complete copy opens as an orders database with all referenced photos present.
 */
import {
  constants as fsConstants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, statSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR, ROOT } from '../src/config.js';
import { isInside, resolveGivenPath, samePath } from './backup-paths.js';
import {
  OPTIONAL_DIRS,
  TOP_LEVEL_FILES,
  inspectBackup,
  safeJoin,
  scanOptionalTree,
  sha256File
} from './backup-data.js';

function refuse(message) {
  console.error(`\n  Refusing: ${message}\n`);
  process.exit(1);
}

const [givenBackup, givenTarget] = process.argv.slice(2);
if (!givenBackup || !givenTarget) {
  console.error('\n  Usage: npm run restore-copy -- <backup folder or orders.db> <new empty folder>\n');
  process.exit(1);
}

const source = resolveGivenPath(givenBackup);
if (!existsSync(source)) {
  console.error(`\n  No backup there: ${source}\n`);
  process.exit(1);
}
const sourceDir = statSync(source).isDirectory() ? source : dirname(source);
const sourceDb = statSync(source).isDirectory() ? join(source, 'orders.db') : source;
if (!existsSync(sourceDb)) {
  console.error(`\n  No orders.db in that backup: ${sourceDir}\n`);
  process.exit(1);
}

const target = resolveGivenPath(givenTarget);
if (samePath(target, DATA_DIR)) refuse('target is the live DATA_DIR.');
if (isInside(target, DATA_DIR)) refuse('target is inside the live DATA_DIR.');
if (isInside(DATA_DIR, target)) refuse('target contains the live DATA_DIR.');
if (isInside(target, ROOT)) refuse('target is inside the repository.');

if (existsSync(target)) {
  const targetInfo = lstatSync(target);
  if (targetInfo.isSymbolicLink()) refuse('target is a symbolic link, not a folder.');
  if (!targetInfo.isDirectory()) refuse('target is a file, not a folder.');
  if (readdirSync(target).length > 0) refuse('target is not empty.');
}

/*
 * Prove the backup is complete before creating the target. This refuses a
 * missing checksum, a missing photo listed in the manifest, a menu.json photo
 * reference that does not resolve, or any path that would escape the folder.
 */
const inspection = inspectBackup(sourceDir);
if (inspection.problems.length > 0) {
  for (const problem of inspection.problems) {
    console.error(`\n  Invalid backup: ${problem}`);
  }
  refuse('the backup is incomplete or invalid.');
}

console.log(`\n  Restoring:\n    ${sourceDir}\n  into:\n    ${target}`);

if (!existsSync(target)) {
  mkdirSync(target, { recursive: true });
} else if (!statSync(target).isDirectory()) {
  refuse('target is a file, not a folder.');
}
if (readdirSync(target).length > 0) refuse('target is not empty.');

const copied = [];
const treeCounts = { 'menu-photos': null, 'menu-versions': null };
let bad = 0;
let copyError = null;

const copyVerified = (rel, expectedHash = null) => {
  const from = safeJoin(sourceDir, rel);
  const to = safeJoin(target, rel);
  const before = sha256File(from);
  if (expectedHash !== null && before !== expectedHash) {
    throw new Error(`${rel} changed after validation`);
  }
  copyFileSync(from, to, fsConstants.COPYFILE_EXCL);
  const after = sha256File(to);
  if (after !== before) {
    throw new Error(`restored ${rel} did not match the backup checksum`);
  }
};

try {
  if (inspection.manifest) {
    const manifest = inspection.manifest;
    for (const rel of manifest.directories) {
      mkdirSync(safeJoin(target, rel), { recursive: true });
    }
    for (const file of TOP_LEVEL_FILES) {
      const entry = manifest.files.find((item) => item.path === file);
      if (!entry) {
        if (file === 'orders.db') throw new Error('the backup has no orders.db');
        console.log(`  not in the backup: ${file}`);
        continue;
      }
      copyVerified(entry.path, entry.sha256);
      copied.push(entry.path);
    }
    for (const dirName of OPTIONAL_DIRS) {
      const entries = manifest.files.filter((entry) => entry.path.startsWith(`${dirName}/`));
      const hasDirectory = manifest.directories.some(
        (rel) => rel === dirName || rel.startsWith(`${dirName}/`)
      );
      if (!entries.length && !hasDirectory) {
        treeCounts[dirName] = null;
        console.log(`  not in the backup: ${dirName}`);
        continue;
      }
      treeCounts[dirName] = entries.length;
      for (const entry of entries) {
        const parent = dirname(entry.path);
        if (parent) mkdirSync(safeJoin(target, parent), { recursive: true });
        copyVerified(entry.path, entry.sha256);
      }
      copied.push(dirName);
    }
  } else {
    for (const file of TOP_LEVEL_FILES) {
      const from = join(sourceDir, file);
      if (!existsSync(from)) {
        if (file === 'orders.db') {
          console.error(`\n  The backup has no orders.db: ${sourceDir}\n`);
          process.exit(1);
        }
        console.log(`  not in the backup: ${file}`);
        continue;
      }
      copyVerified(file);
      copied.push(file);
    }
    for (const dirName of OPTIONAL_DIRS) {
      const scan = scanOptionalTree(sourceDir, dirName);
      if (!scan.present) {
        treeCounts[dirName] = null;
        console.log(`  not in the backup: ${dirName}`);
        continue;
      }
      treeCounts[dirName] = scan.files.length;
      for (const rel of scan.directories) {
        mkdirSync(safeJoin(target, rel), { recursive: true });
      }
      for (const rel of scan.files) {
        copyVerified(rel);
      }
      copied.push(dirName);
    }
  }
} catch (err) {
  copyError = err;
  console.error(`\n  The restore could not complete: ${err.message}\n`);
  bad++;
}

for (const suffix of ['-wal', '-shm']) {
  if (existsSync(sourceDb + suffix)) {
    console.log(`  not copied: orders.db${suffix} (a VACUUM INTO backup does not need it)`);
  }
}

if (!copyError) {
  /*
   * Check the restored folder itself: the menu references must resolve to the
   * restored photo files, and the optional trees must still be safe regular
   * files. Per-file SHA-256 was verified as each file was copied.
   */
  const restored = inspectBackup(target);
  for (const problem of restored.problems) {
    console.error(`\n  Restored copy problem: ${problem}`);
    bad++;
  }
}

let db;
if (existsSync(join(target, 'orders.db'))) {
  try {
    db = new DatabaseSync(join(target, 'orders.db'), { readOnly: true });
    const integrity = db.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]);
    const intact = integrity.length === 1 && integrity[0] === 'ok';
    console.log(`\n  integrity_check: ${intact ? 'ok' : integrity.join('; ')}`);
    if (!intact) bad++;

    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name)
    );
    if (!tables.has('ORDERS')) {
      console.error('\n  The copy has no ORDERS table. It is not an orders database.\n');
      bad++;
    } else {
      const orders = db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n;
      const accounts = tables.has('STAFF')
        ? db.prepare('SELECT COUNT(*) AS n FROM STAFF').get().n
        : 'STAFF table absent';
      console.log(`  orders          : ${orders}`);
      console.log(`  accounts        : ${accounts}`);
    }
  } catch (err) {
    console.error(`\n  Could not open the restored copy: ${err.message}\n`);
    bad++;
  } finally {
    db?.close();
  }
} else if (!copyError) {
  console.error('\n  The restored copy has no orders.db.\n');
  bad++;
}

console.log(`  copied          : ${copied.join(', ')}`);
for (const dirName of OPTIONAL_DIRS) {
  const count = treeCounts[dirName];
  console.log(`  ${dirName.padEnd(16)}: ${count === null ? 'not in the backup' : `${count} file(s)`}`);
}
console.log('  live data       : not touched');
console.log(bad ? `\n  ${bad} problem(s) found.\n` : '\n  The restored copy opens and reads.\n');
process.exit(bad ? 1 : 0);
