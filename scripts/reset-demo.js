/*
 * Clear the demonstration orders after a pitch.
 *
 *   DEMO_MODE=1 npm run reset-demo -- --yes
 *
 * Two keys, both required: the server has to be running as a demonstration, and
 * the caller has to say --yes. A reset is destructive and there is no undo in
 * this file, so a typo must not be able to empty a live kitchen.
 *
 * What it deletes: ORDER_ITEMS and ORDERS. Nothing else. The menu, the settings,
 * the venue's config and its staff password hashes are deliberately out of
 * scope - this script is for clearing demonstration tickets, not for resetting
 * a venue.
 *
 * What it preserves: a complete backup, taken before the first row is removed.
 * The backup is the ordinary scripts/backup.js snapshot, so it can be restored
 * with the same procedure as any other.
 *
 * The guards are checked BEFORE src/db.js is imported. Importing the database
 * opens the file (and creates it on a fresh install), which is a side effect a
 * refused invocation should not have.
 */
const args = process.argv.slice(2);
const known = new Set(['--yes']);
const unknown = args.filter((arg) => !known.has(arg));
const yes = args.includes('--yes');

if (String(process.env.DEMO_MODE ?? '').trim() !== '1') {
  console.error('\n  reset-demo only runs when DEMO_MODE=1. Nothing was changed.\n');
  process.exit(1);
}

if (unknown.length) {
  console.error(`\n  Unknown option: ${unknown.join(' ')}`);
  console.error('  Usage: DEMO_MODE=1 npm run reset-demo -- --yes\n');
  process.exit(1);
}

if (!yes) {
  console.error('\n  reset-demo deletes every order and order line.');
  console.error('  Run it again with --yes when you mean it:');
  console.error('    DEMO_MODE=1 npm run reset-demo -- --yes\n');
  process.exit(1);
}

const { spawnSync } = await import('node:child_process');
const { fileURLToPath } = await import('node:url');
const { join } = await import('node:path');

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/*
 * Backup first, in its own process. It checkpoints the WAL, vacuums a consistent
 * snapshot and copies config.json beside it, and it exits non-zero if anything
 * goes wrong - in which case the deletion below never starts.
 */
const backup = spawnSync(process.execPath, [join(ROOT, 'scripts', 'backup.js'), 'before-demo-reset'], {
  cwd: ROOT,
  env: process.env,
  stdio: 'inherit'
});

if (backup.error) {
  console.error(`\n  The backup could not be started: ${backup.error.message}`);
  console.error('  Nothing was deleted.\n');
  process.exit(1);
}
if (backup.status !== 0) {
  console.error('\n  The backup failed. Nothing was deleted.\n');
  process.exit(backup.status ?? 1);
}

const { db, checkpointWAL } = await import('../src/db.js');

const before = {
  orders: db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n,
  lines: db.prepare('SELECT COUNT(*) AS n FROM ORDER_ITEMS').get().n,
  menu: db.prepare('SELECT COUNT(*) AS n FROM MENU_ITEMS').get().n,
  settings: db.prepare('SELECT COUNT(*) AS n FROM VENUE_SETTINGS').get().n
};

if (!before.orders && !before.lines) {
  console.log('\n  There are no demonstration orders to clear. The backup is still on disk.\n');
  db.close();
  process.exit(0);
}

db.exec('BEGIN');
try {
  /* Children first: ORDER_ITEMS references ORDERS. */
  db.prepare('DELETE FROM ORDER_ITEMS').run();
  db.prepare('DELETE FROM ORDERS').run();
  db.exec('COMMIT');
} catch (err) {
  db.exec('ROLLBACK');
  console.error(`\n  Reset failed and was rolled back: ${err.message}\n`);
  db.close();
  process.exit(1);
}

const after = {
  orders: db.prepare('SELECT COUNT(*) AS n FROM ORDERS').get().n,
  lines: db.prepare('SELECT COUNT(*) AS n FROM ORDER_ITEMS').get().n,
  menu: db.prepare('SELECT COUNT(*) AS n FROM MENU_ITEMS').get().n,
  settings: db.prepare('SELECT COUNT(*) AS n FROM VENUE_SETTINGS').get().n
};

/* A guard on ourselves: if either of these moved, the script deleted too much. */
if (after.menu !== before.menu || after.settings !== before.settings) {
  console.error(
    `\n  STOP: menu or settings changed unexpectedly (menu ${before.menu} -> ${after.menu}, ` +
      `settings ${before.settings} -> ${after.settings}). Restore the backup above.\n`
  );
  db.close();
  process.exit(1);
}

checkpointWAL();
db.close();

console.log(`\n  Cleared ${before.orders} order(s) and ${before.lines} line(s).`);
console.log(`  Kept     ${after.menu} menu item(s) and ${after.settings} setting row(s).`);
console.log('  Config and staff password hashes were not touched.\n');
