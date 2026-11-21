/*
 * Create a disposable preview folder, ready to sign in to.
 *
 *   set DATA_DIR=%TEMP%\classic-cafe-preview
 *   node scripts/preview-setup.js
 *   node scripts/preview-setup.js --venue classic-cafe
 *   node scripts/preview-setup.js --reset
 *
 * --venue copies a demo venue pack from demo/<name>/ (config.json and menu.json)
 * instead of the example config and the shipped menu. The pack still lands only
 * in the throwaway DATA_DIR; nothing is read from or written to data/.
 *
 * The folder gets the committed example config and the shipped menu, then four
 * fake accounts - one waiter, one kitchen, one manager and one owner - each with
 * its own one-time temporary password. The passwords are printed once, on this
 * machine, and are stored only as scrypt hashes. Nothing is written to a file,
 * the audit log or a commit.
 *
 * This script never touches the repository's own data folder or the café's live
 * data. DATA_DIR must be set, and it must resolve to a folder outside the
 * checkout; without that guard a preview could add fake accounts to real staff.
 *
 * A second run keeps the four accounts and their passwords. --reset issues four
 * fresh temporary passwords and signs out every device using the old ones.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..');
const SOURCE_DATA = join(ROOT, 'data');

const ACCOUNTS = [
  { username: 'preview-waiter', name: 'Preview Waiter', role: 'waiter' },
  { username: 'preview-kitchen', name: 'Preview Kitchen', role: 'kitchen' },
  { username: 'preview-manager', name: 'Preview Manager', role: 'manager' },
  { username: 'preview-owner', name: 'Preview Owner', role: 'owner' }
];

const usage = `
  Create a disposable preview folder with four fake staff accounts.

    set DATA_DIR=%TEMP%\\classic-cafe-preview
    node scripts/preview-setup.js
    node scripts/preview-setup.js --venue classic-cafe
    node scripts/preview-setup.js --reset

  DATA_DIR must be set to a folder outside this checkout. The script copies the
  example config and the menu there, then creates preview-waiter,
  preview-kitchen, preview-manager and preview-owner with one-time temporary
  passwords. --reset replaces their passwords and signs out old sessions.

  --venue <name> copies demo/<name>/config.json and menu.json instead of the
  example config and the menu. The name must be a folder under demo/.
`;

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(usage);
  process.exit(0);
}
const reset = args.includes('--reset');
let venue = '';
const unknown = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--reset') continue;
  if (args[i] === '--venue') {
    const value = args[i + 1];
    if (!value || value.startsWith('--')) {
      unknown.push('--venue (needs a pack name)');
      break;
    }
    if (venue) unknown.push('--venue (given twice)');
    venue = value;
    i++;
    continue;
  }
  unknown.push(args[i]);
}
if (unknown.length) {
  console.error(`  Unknown option: ${unknown.join(' ')}`);
  console.error(usage);
  process.exit(1);
}

/*
 * The guard runs before anything is imported from src/. config.js creates a data
 * folder on import and db.js opens a database, so resolving the path first is
 * what makes "refuse" mean nothing was written, not "nothing was written after
 * the folder was created".
 */
const raw = String(process.env.DATA_DIR ?? '').trim();
if (!raw) {
  console.error(
    '\n  DATA_DIR is not set.\n\n' +
    '  This script creates a throwaway preview folder. It must never write to the\n' +
    "  repository's data folder or to the café's live data.\n\n" +
    '  Set DATA_DIR to an empty folder outside the checkout first:\n\n' +
    '    set DATA_DIR=%TEMP%\\classic-cafe-preview\n'
  );
  process.exit(1);
}

const TARGET = resolve(ROOT, raw);
const rootLower = ROOT.toLowerCase().replace(/[\\/]+$/, '');
const targetLower = TARGET.toLowerCase().replace(/[\\/]+$/, '');
if (targetLower === rootLower || targetLower.startsWith(rootLower + sep)) {
  console.error(
    '\n  DATA_DIR points inside the repository:\n\n' +
    `    ${TARGET}\n\n` +
    '  A preview database and its fake passwords must not sit in the checkout,\n' +
    '  where a commit could pick them up. Use a throwaway folder outside it:\n\n' +
    '    set DATA_DIR=%TEMP%\\classic-cafe-preview\n'
  );
  process.exit(1);
}

const EXAMPLE_CONFIG = join(SOURCE_DATA, 'config.example.json');
const SHIPPED_MENU = join(SOURCE_DATA, 'menu.json');

/*
 * --venue reads a pack from demo/<name>/ instead of the example. The name is a
 * folder under demo/, never a path, so it cannot reach data/ or anywhere else.
 * The pack is validated before the target folder is created.
 */
let sources = [[EXAMPLE_CONFIG, 'config.json'], [SHIPPED_MENU, 'menu.json']];
if (venue) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(venue)) {
    console.error(
      `\n  --venue takes a demo pack name such as classic-cafe, not a path:\n\n    ${venue}\n`
    );
    process.exit(1);
  }
  const packDir = join(ROOT, 'demo', venue);
  const packConfig = join(packDir, 'config.json');
  const packMenu = join(packDir, 'menu.json');
  if (!existsSync(packConfig) || !existsSync(packMenu)) {
    console.error(
      `\n  No demo venue pack named "${venue}".\n\n` +
      `  Expected ${packConfig}\n` +
      `  and      ${packMenu}\n`
    );
    process.exit(1);
  }
  sources = [[packConfig, 'config.json'], [packMenu, 'menu.json']];
}

/* Copy the files the server would otherwise seed or fall back to. An existing
   config or menu is kept exactly as it is; a second run never overwrites one.
   With --venue a file that differs from the pack is refused instead: silently
   keeping another venue's config would show the wrong menu under this name. */
if (venue) {
  for (const [from, name] of sources) {
    const to = join(TARGET, name);
    if (existsSync(to) && !readFileSync(to).equals(readFileSync(from))) {
      console.error(
        `\n  ${TARGET} already holds a different ${name}.\n\n` +
        '  This script never overwrites a config or menu it did not just write.\n' +
        '  Point DATA_DIR at an empty throwaway folder for the demo pack.\n'
      );
      process.exit(1);
    }
  }
}
mkdirSync(TARGET, { recursive: true });
for (const [from, name] of sources) {
  if (!existsSync(from)) {
    console.error(`  Missing ${from}. Run this from a complete checkout.`);
    process.exit(1);
  }
  const to = join(TARGET, name);
  if (!existsSync(to)) copyFileSync(from, to);
}

/* Only now may the data layer open its database. */
const { DATA_DIR } = await import('../src/config.js');
const { db, nowIso, audit } = await import('../src/db.js');
const {
  hashPassword, verifyPassword, findStaff,
  generateTemporaryPassword, TEMP_PASSWORD_TTL_MS
} = await import('../src/auth.js');

if (resolve(DATA_DIR).toLowerCase() !== TARGET.toLowerCase()) {
  console.error('  Internal error: the data layer resolved a different DATA_DIR. Nothing was written.');
  process.exit(1);
}

/* Refuse a folder that already holds somebody else's accounts. A preview must
   never add fake staff to a venue's database, even one outside the checkout. */
const foreign = db.prepare('SELECT username FROM STAFF').all()
  .filter((row) => !ACCOUNTS.some((a) => a.username === row.username));
if (foreign.length) {
  console.error(
    '\n  This data folder already holds ' + foreign.length + ' account(s) this script did not create.\n\n' +
    '  Refusing to add preview accounts to a database that may belong to real staff.\n' +
    '  Point DATA_DIR at an empty throwaway folder instead.\n'
  );
  process.exit(1);
}

const expiresAt = new Date(Date.now() + TEMP_PASSWORD_TTL_MS).toISOString();
const pending = ACCOUNTS.map((account) => {
  const existing = findStaff(account.username);
  if (existing && !reset) return { account, action: 'kept' };
  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = hashPassword(temporaryPassword);
  if (!verifyPassword(temporaryPassword, passwordHash)) {
    console.error('  Internal error: a temporary password did not hash correctly. Nothing was written.');
    process.exit(1);
  }
  return {
    account,
    action: existing ? 'reset' : 'created',
    existing,
    temporaryPassword,
    passwordHash
  };
});

const at = nowIso();
db.exec('BEGIN');
try {
  for (const item of pending) {
    const { account } = item;
    if (item.action === 'kept') continue;

    if (item.action === 'created') {
      db.prepare(`
        INSERT INTO STAFF
          (username, name, role, password_hash, must_change_password,
           temp_password_expires_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, 1, ?, ?, ?)
      `).run(
        account.username, account.name, account.role, item.passwordHash,
        expiresAt, at, at
      );
    } else {
      db.prepare(`
        UPDATE STAFF
           SET password_hash = ?, must_change_password = 1, temp_password_expires_at = ?,
               failed_attempts = 0, failed_window_start = NULL, locked_until = NULL,
               session_generation = session_generation + 1, updated_at = ?
         WHERE username = ?
      `).run(item.passwordHash, expiresAt, at, account.username);
    }

    /* Read back inside the transaction: a password is only printed if the row
       that was just written verifies it. */
    const written = findStaff(account.username);
    if (!written || !verifyPassword(item.temporaryPassword, written.password_hash)) {
      throw new Error(`the stored value for ${account.username} does not verify`);
    }

    audit(
      item.action === 'created'
        ? {
            actor: 'script:preview-setup',
            actorName: 'preview setup script',
            action: 'staff.created',
            subject: account.username,
            after: {
              username: account.username,
              name: account.name,
              role: account.role,
              mustChangePassword: true,
              temporaryPasswordExpiresAt: expiresAt,
              via: 'scripts/preview-setup.js'
            }
          }
        : {
            actor: 'script:preview-setup',
            actorName: 'preview setup script',
            action: 'staff.password_reset',
            subject: account.username,
            before: {
              mustChangePassword: !!item.existing.must_change_password,
              lockedUntil: item.existing.locked_until ?? null
            },
            after: {
              mustChangePassword: true,
              temporaryPasswordExpiresAt: expiresAt,
              otherSessionsEnded: true,
              via: 'scripts/preview-setup.js'
            }
          }
    );
  }
  db.exec('COMMIT');
} catch (err) {
  db.exec('ROLLBACK');
  console.error(`  The preview accounts were not written: ${err.message}`);
  process.exit(1);
}

/* Keep every row before closing, so the table below reports only accounts this
   run created or reset - and prints each temporary password exactly once. */
const written = pending
  .filter((item) => item.action !== 'kept')
  .map((item) => ({
    username: item.account.username,
    role: item.account.role,
    action: item.action,
    password: item.temporaryPassword
  }));
db.close();

console.log(`\n  Preview data folder: ${TARGET}`);
console.log('  Fake data only. Never point DATA_DIR at the café or at data\\.\n');

if (written.length) {
  console.log('  Temporary passwords, shown once:');
  for (const row of written) {
    console.log(`    ${row.username}    ${row.password}    (${row.action}, ${row.role})`);
  }
  console.log('\n  Each works for seven days and only until the person sets their own password.');
  console.log('  They are stored as scrypt hashes and are not written to any file or log.');
} else {
  console.log('  All four accounts already existed; their passwords were left alone.');
  console.log('  Re-run with --reset to issue fresh temporary passwords and end old sessions.');
}

const kept = pending.filter((item) => item.action === 'kept');
if (kept.length && written.length) {
  console.log(`\n  Left alone: ${kept.map((item) => item.account.username).join(', ')}.`);
}

console.log('\n  Start the server in another window with the same DATA_DIR:');
console.log(`    set DATA_DIR=${TARGET}`);
console.log('    set PORT=3125');
console.log('    npm.cmd start');
console.log('\n  Then sign in at http://localhost:3125/staff.');

if (written.some((row) => row.username === 'preview-manager')) {
  console.log('  To run the end-to-end suite, use the manager and its temporary password:');
  console.log('    set BASE=http://localhost:3125');
  console.log('    set E2E_STAFF_USERNAME=preview-manager');
  console.log('    set E2E_STAFF_TEMP_PASSWORD=<the manager password above>');
  console.log('    set E2E_STAFF_PASSWORD=<a new password of 8 characters or more>');
  console.log('    set E2E_STAFF_ROLE=manager');
  console.log('    node scripts/e2e.js');
  console.log('\n  The suite replaces the temporary password with E2E_STAFF_PASSWORD.\n');
} else {
  console.log('\n  The manager password was not changed this run. Add --reset if you need a');
  console.log('  temporary password for the end-to-end suite.\n');
}
