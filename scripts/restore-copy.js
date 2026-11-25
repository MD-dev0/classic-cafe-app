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
 * It copies orders.db, config.json and menu.json when they are in the backup.
 * It never copies .session-secret or a -wal/-shm file: a VACUUM INTO backup is
 * one complete database, and the session secret is a live credential that a
 * restored venue should replace by signing in again.
 *
 * Then it opens the copy read-only, runs PRAGMA integrity_check, and prints the
 * order and account counts. Exit 0 means the copy opens as an orders database.
 */
import { constants as fsConstants, copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR, ROOT } from '../src/config.js';
import { isInside, resolveGivenPath, samePath } from './backup-paths.js';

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
if (isInside(target, ROOT)) refuse('target is inside the repository.');

if (existsSync(target)) {
  if (!statSync(target).isDirectory()) refuse('target is a file, not a folder.');
  if (readdirSync(target).length > 0) refuse('target is not empty.');
} else {
  mkdirSync(target, { recursive: true });
}
if (readdirSync(target).length > 0) refuse('target is not empty.');

console.log(`\n  Restoring:\n    ${sourceDir}\n  into:\n    ${target}`);

const copied = [];
for (const file of ['orders.db', 'config.json', 'menu.json']) {
  const from = join(sourceDir, file);
  if (!existsSync(from)) {
    if (file === 'orders.db') {
      console.error(`\n  The backup has no orders.db: ${sourceDir}\n`);
      process.exit(1);
    }
    console.log(`  not in the backup: ${file}`);
    continue;
  }
  copyFileSync(from, join(target, file), fsConstants.COPYFILE_EXCL);
  copied.push(file);
}

for (const suffix of ['-wal', '-shm']) {
  if (existsSync(sourceDb + suffix)) {
    console.log(`  not copied: orders.db${suffix} (a VACUUM INTO backup does not need it)`);
  }
}

let db;
let bad = 0;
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

console.log(`  copied          : ${copied.join(', ')}`);
console.log('  live data       : not touched');
console.log(bad ? `\n  ${bad} problem(s) found.\n` : '\n  The restored copy opens and reads.\n');
process.exit(bad ? 1 : 0);
