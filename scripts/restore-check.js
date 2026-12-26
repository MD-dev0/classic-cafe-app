/*
 * Open a backup and prove it is readable and complete.
 *
 *   npm run restore-check                              (newest under BACKUP_ROOT)
 *   npm run restore-check -- data-backup-20261006-143012
 *   npm run restore-check -- C:\ClassicCafeBackups\data-backup-20261006-143012
 *   npm run restore-check -- <path to a directory or to an orders.db>
 *
 * BACKUP_ROOT decides where "newest" is, and an absolute Windows path is used
 * exactly as given. Unset BACKUP_ROOT keeps the old behaviour: the application
 * folder.
 *
 * A backup nobody has opened is a belief, not a backup. This opens the copy,
 * asks SQLite whether it is internally consistent, and counts the orders in it,
 * so "we have a backup" becomes a number somebody read. It also checks the full
 * backup contents: backup-manifest.json sizes and SHA-256 checksums when present,
 * the optional menu-photos and menu-versions trees, and that every /menu-photo/
 * reference in menu.json resolves to a photo inside the backup.
 *
 * It only ever READS. The copy is opened read-only, and nothing is written back
 * to it or to data/orders.db. Run this against the live file and it will tell you
 * what the live file holds, which is useful but is not a check of any backup.
 *
 * Exits non-zero when the copy cannot be opened, fails its integrity check, or
 * is empty while the live database has orders. An empty copy passes only when
 * the live database can be read and is empty too; a missing live database is a
 * failure, because that usually means DATA_DIR points at the wrong folder.
 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DATA_DIR } from '../src/config.js';
import { backupRoot, newestBackupDir, resolveGivenPath } from './backup-paths.js';
import { inspectBackup } from './backup-data.js';

/**
 * The most recent data-backup-* directory, or null when there is none.
 *
 * Chosen by when the directory was last written, not by sorting its names. These
 * directories are named inconsistently - data-backup-20261006-102050, but also
 * data-backup-stage2b and data-backup-night - and a name sort puts every dated
 * one first and then picks the alphabetically-last leftover, which is how this
 * ended up offering a months-old stage snapshot as "the most recent backup".
 * Modification time is what "most recent" actually means here, and the name is
 * only used to break a tie between two written in the same second.
 *
 * BACKUP_ROOT decides where to look. Unset, it stays the application folder.
 */

const given = process.argv.slice(2).join(' ').trim();
const root = backupRoot();
let file;
let backupDir;

if (!given) {
  const dir = newestBackupDir(root);
  if (!dir) {
    console.error(`\n  No data-backup-* directory found in ${root}. Take one first:  npm run backup\n`);
    process.exit(1);
  }
  file = join(dir, 'orders.db');
  backupDir = dir;
  console.log(`\n  Checking the most recent backup:\n    ${file}`);
} else {
  const path = resolveGivenPath(given);
  const isDirectory = existsSync(path) && statSync(path).isDirectory();
  file = isDirectory ? join(path, 'orders.db') : path;
  backupDir = isDirectory ? path : dirname(path);
  console.log(`\n  Checking:\n    ${file}`);
}

if (!existsSync(file)) {
  console.error('\n  No orders.db there. Pass a data-backup-* directory or an orders.db file.\n');
  process.exit(1);
}

/**
 * What the live database holds, for the one case where it matters: a copy with
 * no orders is only a failure when the live folder actually has orders to lose.
 *
 * Absent is not the same as empty. A missing live database usually means
 * DATA_DIR points at the wrong folder, and an empty backup taken from the wrong
 * folder must not be blessed as a clean result.
 */
function liveDatabase() {
  const liveFile = join(DATA_DIR, 'orders.db');
  if (!existsSync(liveFile)) return { state: 'absent' };
  try {
    const live = new DatabaseSync(liveFile, { readOnly: true });
    try {
      const tables = new Set(
        live.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name)
      );
      if (!tables.has('ORDERS')) return { state: 'unreadable', reason: 'no ORDERS table' };
      return { state: 'readable', orders: live.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n };
    } finally {
      live.close();
    }
  } catch (err) {
    return { state: 'unreadable', reason: err.message };
  }
}

let db;
let bad = 0;
try {
  db = new DatabaseSync(file, { readOnly: true });

  /*
   * integrity_check first, before anything is counted. If the file is damaged,
   * every count read out of it is a number from a broken database, and reporting
   * those numbers as if they were a result is worse than reporting nothing.
   */
  const integrity = db.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
  const intact = integrity.length === 1 && integrity[0] === 'ok';
  console.log(`\n  integrity_check: ${intact ? 'ok' : integrity.join('; ')}`);
  if (!intact) bad++;

  const tables = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name)
  );
  const orderTable = tables.has('ORDERS');
  console.log(`  tables present   : ${[...tables].sort().join(', ') || '(none)'}`);
  if (!orderTable) {
    console.error('\n  That file has no ORDERS table. It is not an orders database.\n');
    process.exit(1);
  }

  /*
   * A snapshot can be older than the schema. An early backup has no delivered_at,
   * and a checker that threw on that would refuse to report on a perfectly good
   * old copy - so a column that is not there is reported as absent, not queried.
   */
  const columns = new Set(db.prepare('PRAGMA table_info(ORDERS)').all().map((c) => c.name));
  const orders = db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n;
  const lines = tables.has('ORDER_ITEMS')
    ? db.prepare('SELECT COUNT(*) AS n FROM ORDER_ITEMS').get().n
    : null;
  const delivered = columns.has('delivered_at')
    ? db.prepare('SELECT COUNT(*) AS n FROM ORDERS WHERE delivered_at IS NOT NULL').get().n
    : 'delivered_at column absent (snapshot predates it)';
  const items = tables.has('MENU_ITEMS')
    ? db.prepare('SELECT COUNT(*) AS n FROM MENU_ITEMS').get().n
    : null;
  const newest = db.prepare('SELECT MAX(created_at) AS t FROM ORDERS').get().t;

  console.log(`  orders          : ${orders}`);
  console.log(`  order lines     : ${lines ?? 'ORDER_ITEMS absent'}`);
  console.log(`  with delivered_at: ${delivered}`);
  console.log(`  menu items      : ${items ?? 'MENU_ITEMS absent'}`);
  console.log(`  newest order    : ${newest ?? '(none)'}`);

  /*
   * A -wal beside the copy is the sign the copy was made by copying files rather
   * than by VACUUM INTO. Such a copy can be missing committed rows, and its -wal
   * is the only place they exist - so it is only intact if that -wal comes with
   * it, which is exactly the assumption this script exists to stop anyone making.
   */
  for (const suffix of ['-wal', '-shm']) {
    if (existsSync(file + suffix)) {
      console.log(`\n  Note: ${file.split(/[\\/]/).pop()}${suffix} sits beside the copy.`);
      console.log('  That means it was copied file-by-file rather than written by VACUUM INTO,');
      console.log('  so some committed rows may live only in that log. Copy the log too, or');
      console.log('  re-take the snapshot with `npm run backup`.');
    }
  }

  /*
   * Completeness is more than an openable database. The manifest proves every
   * copied file is present with the same size and SHA-256, the optional photo
   * and version folders are checked as trees, and menu.json references to
   * manager-uploaded photos must resolve inside the backup. Older backups with
   * no manifest still get the structural and photo-reference checks.
   */
  try {
    const inspection = inspectBackup(backupDir);
    for (const problem of inspection.problems) {
      console.error(`\n  Backup problem: ${problem}`);
      bad++;
    }
    const describe = (name) => {
      const stat = inspection.stats[name];
      if (!stat.present) return 'not present (optional)';
      return `${stat.files} file(s), ${stat.directories} folder(s)`;
    };
    const manifestState = !inspection.manifestPresent
      ? 'absent (older backup: structural checks only)'
      : inspection.problems.length
        ? 'present with problems'
        : 'present and verified';
    console.log(`\n  backup manifest : ${manifestState}`);
    console.log(`  menu-photos     : ${describe('menu-photos')}`);
    console.log(`  menu-versions   : ${describe('menu-versions')}`);
  } catch (err) {
    console.error(`\n  Backup contents could not be checked: ${err.message}`);
    bad++;
  }

  if (orders === 0) {
    /*
     * An empty copy used to fail unconditionally. That was right when every live
     * database already had orders, but a new trial folder has none yet, and a
     * first nightly run must not report a false failure. The live database is
     * the only thing that can tell the two apart.
     */
    const live = liveDatabase();
    if (live.state === 'absent') {
      console.error('\n  No live database found in DATA_DIR - wrong folder?\n');
      bad++;
    } else if (live.state === 'unreadable') {
      console.error(`\n  Could not read the live database in DATA_DIR: ${live.reason}`);
      console.error('  An empty copy cannot be accepted without proving the live database is empty.\n');
      bad++;
    } else if (live.orders === 0) {
      console.log('\n  Note: the copy contains no orders, and the live database in DATA_DIR has');
      console.log('  none either. The empty copy is accepted because there is nothing to lose.\n');
    } else {
      console.error(`\n  The copy contains no orders, but the live database has ${live.orders}.`);
      console.error('  A snapshot with nothing in it is what a failed backup looks like from the');
      console.error('  outside - do not rely on this one.\n');
      bad++;
    }
  }

  console.log(bad ? `\n  ${bad} problem(s) found.\n` : '\n  The backup opens and reads.\n');
} catch (err) {
  console.error(`\n  Could not open the copy: ${err.message}\n`);
  bad++;
} finally {
  db?.close();
}

process.exit(bad ? 1 : 0);