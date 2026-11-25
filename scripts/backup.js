/*
 * A consistent copy of the database, without stopping the server.
 *
 *   npm run backup
 *   npm run backup -- before-the-menu-change      (optional label)
 *
 * The database runs in WAL mode, so a live venue's data is really three files:
 * orders.db, plus a -wal holding everything committed since the last checkpoint
 * and a -shm index beside it. Copying orders.db on its own therefore produces a
 * file that is missing the recent orders - recent enough to be exactly the ones
 * somebody would go looking for after something went wrong.
 *
 * VACUUM INTO is used rather than a file copy because SQLite writes the output
 * itself, from its own consistent read of the database, so the copy includes
 * everything committed at the moment it ran and cannot catch a half-written
 * page. It also lands as ONE file: the -wal and -shm do not come along, so what
 * comes out is a complete database rather than a set of files that only make
 * sense next to each other.
 *
 * config.json and menu.json are copied alongside it, because a database without
 * the venue's own brand, locations and staff accounts is not something you can
 * restore a venue onto. data/.session-secret is deliberately NOT copied: it is a
 * live credential, and a backup directory is the wrong place to accumulate more
 * copies of one. A restored venue gets a new session secret and staff log in
 * again, which costs nothing and is the safer of the two trades.
 *
 * Runs while the server is up. It never writes to ORDERS.
 */
import { mkdirSync, copyFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { db, checkpointWAL, DB_FILE } from '../src/db.js';
import { ROOT, dataFile } from '../src/config.js';

/* Local time, zero-padded, so a directory listing sorts the way the day ran:
   data-backup-20261006-143012. Local rather than UTC because the person reading
   the name is thinking about the afternoon they pressed the button. */
function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

const label = process.argv.slice(2).join(' ').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '');

/*
 * BACKUP_ROOT exists for tests and for hosts that keep backups on another
 * volume. Unset, backups stay beside the repository exactly as before.
 */
const backupRoot = process.env.BACKUP_ROOT?.trim() ? resolve(process.env.BACKUP_ROOT.trim()) : ROOT;
mkdirSync(backupRoot, { recursive: true });
const dir = join(backupRoot, `data-backup-${stamp()}${label ? `-${label}` : ''}`);

if (existsSync(dir)) {
  console.error(`\n  ${dir} already exists. Nothing was written.\n`);
  process.exit(1);
}

console.log('\n  Backing up the database…');

/*
 * Fold the -wal into orders.db first. VACUUM INTO would read the log anyway, so
 * this is not needed for the copy to be complete - it is here so the snapshot is
 * taken from a settled database rather than one with a log mid-flight, and so the
 * folder on disk afterwards matches what was copied.
 */
const cp = checkpointWAL();
console.log(
  `  WAL checkpoint: ${cp.mode}${cp.busy ? ' (busy - another connection is reading; the copy reads the log anyway)' : ''}`
);

mkdirSync(dir, { recursive: true });

const target = join(dir, 'orders.db');
/* Bound parameter, not string interpolation: VACUUM INTO takes the destination
   as a value, and this way a path can never become part of the statement. */
db.prepare('VACUUM INTO ?').run(target);

const copied = ['config.json', 'menu.json'];
for (const file of copied) {
  /*
   * menu.json may live only beside the application, not in DATA_DIR. dataFile()
   * applies that fallback, so a backup always carries the menu the venue is
   * actually serving instead of skipping it and calling the backup complete.
   */
  const from = dataFile(file);
  if (!existsSync(from)) {
    console.log(`  skipped ${file} - not on disk`);
    continue;
  }
  copyFileSync(from, join(dir, file));
}

const orders = db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n;
const lines = db.prepare('SELECT COUNT(*) AS n FROM ORDER_ITEMS').get().n;
const bytes = statSync(target).size;

console.log(`\n  Wrote ${dir}`);
console.log(`    orders.db        ${(bytes / 1024).toFixed(1)} KiB, ${orders} order(s), ${lines} line(s)`);
for (const file of copied) {
  if (existsSync(join(dir, file))) console.log(`    ${file.padEnd(16)}copied`);
}
console.log('    (data/.session-secret deliberately not copied - a live credential)');
console.log('\n  Check it before you need it:  npm run restore-check\n');

db.close();