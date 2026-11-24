/*
 * Create or extend a persistent café trial data folder.
 *
 *   set DATA_DIR=C:\ClassicCafeTrial
 *   node scripts/trial-setup.js C:\Users\you\Desktop\trial-staff.txt
 *
 * The people file is a plain text file outside this checkout, one person per
 * line:
 *
 *   username,Display Name,role
 *
 * Roles are the canonical four: waiter, kitchen, manager, owner. Blank lines
 * and lines starting with # are ignored.
 *
 * The folder gets the Classic Café demo pack (demo/classic-cafe/config.json and
 * menu.json) and a marker file, .classic-cafe-trial.json. The marker is what
 * lets a second run recognise the folder as a trial: a non-empty folder without
 * it is refused, because adding trial accounts to an unknown database is how
 * fake staff end up in a real venue's STAFF table.
 *
 * Every account is created with its own one-time temporary password. A password
 * is printed once as a sign-in card, stored only as a scrypt hash, and expires
 * after seven days or when the person sets their own password. A second run
 * only adds accounts that are missing; it never resets a password, never
 * changes an existing name or role, and never deletes or overwrites a file.
 *
 * The guard runs before anything is imported from src/. config.js creates a
 * data folder on import and db.js opens a database, so resolving and checking
 * the path first is what makes "refuse" mean nothing was written.
 */
import {
  copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..');
const PACK_DIR = join(ROOT, 'demo', 'classic-cafe');
const MARKER_NAME = '.classic-cafe-trial.json';
const MARKER_KIND = 'classic-cafe-trial';
const PACK_FILES = ['config.json', 'menu.json'];
const ROLES = ['waiter', 'kitchen', 'manager', 'owner'];

/*
 * The same rule scripts/add-staff.js enforces. Kept here as a list because this
 * script must validate the whole people file before it opens a database.
 */
const PLACEHOLDER_USERNAMES = new Set([
  'username', 'user-name', 'user_name', 'user name',
  'fullname', 'full-name', 'full_name', 'full name',
  'firstname', 'first-name', 'first_name', 'first name',
  'lastname', 'last-name', 'last_name', 'last name',
  'displayname', 'display-name', 'display_name', 'display name',
  'yourname', 'your-name', 'your_name', 'name',
  'placeholder', 'changeme', 'example'
]);

const usage = `
  Create or extend a persistent café trial data folder.

    set DATA_DIR=C:\\ClassicCafeTrial
    node scripts/trial-setup.js C:\\Users\\you\\Desktop\\trial-staff.txt

  DATA_DIR must be an empty folder outside this checkout, or a folder this
  script already marked with ${MARKER_NAME}. The script copies
  demo/classic-cafe/config.json and menu.json there, then creates the accounts
  listed in the people file that do not exist yet.

  The people file must stay outside this checkout. One line per person:

    username,Display Name,role

  Roles: ${ROLES.join(', ')}. Blank lines and lines starting with # are ignored.
  A temporary password is shown once as a sign-in card and stored only as a
  hash. Nothing is deleted or overwritten; a second run only adds missing
  accounts.
`;

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(usage);
  process.exit(0);
}
if (args.length !== 1 || args[0].startsWith('--')) {
  console.error(args.length ? `  Unknown option: ${args.join(' ')}` : '  The people file path is missing.');
  console.error(usage);
  process.exit(1);
}
const accountsArg = args[0];

/* ------------------------------------------------------------ DATA_DIR guard */

const raw = String(process.env.DATA_DIR ?? '').trim();
if (!raw) {
  console.error(
    '\n  DATA_DIR is not set.\n\n' +
    '  This script creates a persistent trial folder. It must never write to the\n' +
    "  repository's data folder or guess where the café's data lives.\n\n" +
    '  Set DATA_DIR to an empty folder outside the checkout first:\n\n' +
    '    set DATA_DIR=C:\\ClassicCafeTrial\n'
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
    '  A trial database and its staff accounts must not sit in the checkout, where\n' +
    '  an update, a backup or a commit could pick them up. Use a folder outside it:\n\n' +
    '    set DATA_DIR=C:\\ClassicCafeTrial\n'
  );
  process.exit(1);
}

if (existsSync(TARGET) && !statSync(TARGET).isDirectory()) {
  console.error(
    '\n  DATA_DIR points at a file, not a folder:\n\n' +
    `    ${TARGET}\n\n` +
    '  Point it at a folder outside the repository.\n'
  );
  process.exit(1);
}

/*
 * A non-empty folder is only accepted when it carries the marker this script
 * writes. The marker content is checked as well: a folder with a file of the
 * same name but another origin is still a folder this script does not own.
 */
const MARKER_PATH = join(TARGET, MARKER_NAME);
if (existsSync(TARGET) && readdirSync(TARGET).length > 0) {
  if (!existsSync(MARKER_PATH)) {
    console.error(
      '\n  This folder is not empty and has no trial marker:\n\n' +
      `    ${TARGET}\n\n` +
      `  Refusing to add trial accounts to a folder this script did not create.\n` +
      `  An existing trial folder carries ${MARKER_NAME}; a venue database does not.\n` +
      '  Point DATA_DIR at an empty folder for a new trial, or at the trial folder\n' +
      '  created by this script.\n'
    );
    process.exit(1);
  }

  let marker = null;
  try {
    marker = JSON.parse(readFileSync(MARKER_PATH, 'utf8'));
  } catch {
    marker = null;
  }
  if (!marker || marker.kind !== MARKER_KIND) {
    console.error(
      '\n  This folder has a marker this script did not write:\n\n' +
      `    ${MARKER_PATH}\n\n` +
      '  Refusing to treat an unknown folder as a trial. Nothing was changed.\n'
    );
    process.exit(1);
  }
}

/* ------------------------------------------------------- venue pack guard */

for (const name of PACK_FILES) {
  if (!existsSync(join(PACK_DIR, name))) {
    console.error(
      `\n  Missing demo/classic-cafe/${name}. Run this from a complete checkout.\n`
    );
    process.exit(1);
  }
}

/* -------------------------------------------------------- people file guard */

const accountsPath = resolve(process.cwd(), accountsArg);
const accountsLower = accountsPath.toLowerCase();
if (accountsLower === rootLower || accountsLower.startsWith(rootLower + sep)) {
  console.error(
    '\n  The people file is inside the repository:\n\n' +
    `    ${accountsPath}\n\n` +
    '  Staff names, usernames and roles must stay outside the checkout, where a\n' +
    '  commit cannot pick them up. Move the file somewhere else and pass that path.\n'
  );
  process.exit(1);
}

if (!existsSync(accountsPath) || !statSync(accountsPath).isFile()) {
  console.error(
    '\n  No people file there:\n\n' +
    `    ${accountsPath}\n\n` +
    '  Pass the path to a plain text file outside the repository, one line per\n' +
    '  person: username,Display Name,role\n'
  );
  process.exit(1);
}

const text = readFileSync(accountsPath, 'utf8').replace(/^\uFEFF/, '');
const lines = text.split(/\r?\n/);
const people = [];
const seen = new Set();

for (let index = 0; index < lines.length; index++) {
  const line = lines[index].trim();
  if (!line || line.startsWith('#')) continue;

  const where = `  ${accountsPath}:${index + 1}`;
  const parts = line.split(',').map((part) => part.trim());
  if (parts.length !== 3) {
    console.error(
      `\n${where}: expected username,Display Name,role\n\n` +
      '  A Display Name must not contain a comma. Nothing was written.\n'
    );
    process.exit(1);
  }

  const [username, name, roleArg] = parts;
  if (!username || !name || !roleArg) {
    console.error(`\n${where}: username, Display Name and role are all required. Nothing was written.\n`);
    process.exit(1);
  }

  if (PLACEHOLDER_USERNAMES.has(username.toLowerCase())) {
    console.error(
      `\n${where}: "${username}" is a placeholder, not a person's username.\n\n` +
      '  Use the name the person will sign in with, in lowercase, for example\n' +
      '  "dereje". Nothing was written.\n'
    );
    process.exit(1);
  }

  if (!/^[a-z0-9._-]{1,64}$/.test(username)) {
    console.error(
      `\n${where}: "${username}" is not safe as a username.\n\n` +
      '  Use 1-64 lowercase letters (a-z), digits, dots, underscores or hyphens:\n' +
      '  no spaces and no capital letters. Nothing was written.\n'
    );
    process.exit(1);
  }

  if (name.length > 80) {
    console.error(`\n${where}: the Display Name must be 80 characters or fewer. Nothing was written.\n`);
    process.exit(1);
  }

  const role = roleArg.toLowerCase();
  if (!ROLES.includes(role)) {
    console.error(
      `\n${where}: "${roleArg}" is not a role this build knows.\n\n` +
      `  Use one of: ${ROLES.join(', ')}. Nothing was written.\n`
    );
    process.exit(1);
  }

  if (seen.has(username)) {
    console.error(
      `\n${where}: "${username}" is listed twice.\n\n` +
      '  One line per person. Nothing was written.\n'
    );
    process.exit(1);
  }

  seen.add(username);
  people.push({ username, name, role });
}

/* ------------------------------------------------------------ create files */

mkdirSync(TARGET, { recursive: true });

if (!existsSync(MARKER_PATH)) {
  const marker = {
    kind: MARKER_KIND,
    createdBy: 'scripts/trial-setup.js',
    createdAt: new Date().toISOString()
  };
  writeFileSync(MARKER_PATH, `${JSON.stringify(marker, null, 2)}\n`, { flag: 'wx' });
}

for (const name of PACK_FILES) {
  const target = join(TARGET, name);
  if (!existsSync(target)) copyFileSync(join(PACK_DIR, name), target);
}

/* Only now may the data layer open its database. */
const { DATA_DIR } = await import('../src/config.js');
const { db, nowIso, audit } = await import('../src/db.js');
const {
  hashPassword, verifyPassword, findStaff, importLegacyStaff,
  generateTemporaryPassword, TEMP_PASSWORD_TTL_MS
} = await import('../src/auth.js');

if (resolve(DATA_DIR).toLowerCase() !== TARGET.toLowerCase()) {
  console.error('  Internal error: the data layer resolved a different DATA_DIR. Nothing was written.');
  process.exit(1);
}

importLegacyStaff();

const expiresAt = new Date(Date.now() + TEMP_PASSWORD_TTL_MS).toISOString();
const pending = people.map((person) => {
  const existing = findStaff(person.username);
  if (existing) {
    return {
      person,
      action: 'kept',
      existing,
      differs: existing.name !== person.name || existing.role !== person.role
    };
  }

  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = hashPassword(temporaryPassword);
  if (!verifyPassword(temporaryPassword, passwordHash)) {
    console.error('  Internal error: a temporary password did not hash correctly. Nothing was written.');
    process.exit(1);
  }
  return { person, action: 'created', temporaryPassword, passwordHash };
});

const at = nowIso();
db.exec('BEGIN');
try {
  for (const item of pending) {
    if (item.action !== 'created') continue;
    const { person } = item;

    db.prepare(`
      INSERT INTO STAFF
        (username, name, role, password_hash, must_change_password,
         temp_password_expires_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, 1, ?, ?, ?)
    `).run(
      person.username, person.name, person.role, item.passwordHash,
      expiresAt, at, at
    );

    /* Read back inside the transaction: a password is printed only if the row
       that was just written verifies it. */
    const written = findStaff(person.username);
    if (!written || !verifyPassword(item.temporaryPassword, written.password_hash)) {
      throw new Error(`the stored value for ${person.username} does not verify`);
    }

    audit({
      actor: 'script:trial-setup',
      actorName: 'trial setup script',
      action: 'staff.created',
      subject: person.username,
      after: {
        username: person.username,
        name: person.name,
        role: person.role,
        mustChangePassword: true,
        temporaryPasswordExpiresAt: expiresAt,
        via: 'scripts/trial-setup.js'
      }
    });
  }
  db.exec('COMMIT');
} catch (err) {
  db.exec('ROLLBACK');
  console.error(`  No account was added: ${err.message}. Existing files were left alone.`);
  process.exit(1);
}

const created = pending.filter((item) => item.action === 'created');
const kept = pending.filter((item) => item.action === 'kept');
db.close();

console.log(`\n  Trial data folder: ${TARGET}`);
console.log(`  Marker: ${MARKER_NAME}`);
console.log('  Venue pack: demo/classic-cafe (config.json and menu.json)');
console.log('  Customer ordering stays off: the pack sets service.customerOrdering to false.');

for (const item of created) {
  const { person, temporaryPassword } = item;
  const firstWord = person.name.trim().split(/\s+/)[0].toLowerCase();
  const mismatch = firstWord && firstWord !== person.username;

  console.log('\n  Sign-in card:');
  console.log(`  Sign in with username ${person.username}. Screen name: ${person.name}. Role: ${person.role}. Temporary password: ${temporaryPassword} (shown once; expires in 7 days or when the person sets their own)`);
  if (mismatch) {
    console.log(`  Warning: Tell the person to sign in with ${person.username}, not ${firstWord}.`);
  }
}

if (created.length) {
  console.log('\n  Each password is shown once and stored only as a scrypt hash.');
  console.log('  It works for seven days, and stops when the person sets their own password.');
} else {
  console.log('\n  No accounts were added. Every person in the file already existed.');
}

if (kept.length) {
  console.log(`\n  Already existed, left unchanged: ${kept.map((item) => item.person.username).join(', ')}`);
  for (const item of kept.filter((row) => row.differs)) {
    console.log(
      `  Note: "${item.person.username}" is stored as "${item.existing.name}" / ${item.existing.role}, ` +
      `not "${item.person.name}" / ${item.person.role}. The existing account was not changed.`
    );
  }
  console.log('  Use scripts/set-password.js only when a password really needs resetting.');
}

console.log('\n  Start the server in another window with the same DATA_DIR:');
console.log(`    set DATA_DIR=${TARGET}`);
console.log('    set HOST=0.0.0.0');
console.log('    set PORT=3125');
console.log('    npm.cmd start');
console.log('\n  Then sign in at the LAN address the server prints, followed by /staff.');
console.log('  HOST=0.0.0.0 exposes the trial on the café network, so use it only on the');
console.log('  private staff Wi-Fi. Leave HOST unset for this computer only.\n');
