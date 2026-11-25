/*
 * Create or extend a persistent café trial data folder.
 *
 *   set DATA_DIR=C:\ClassicCafeTrial
 *   node scripts/trial-setup.js C:\Users\you\Desktop\trial-staff.txt
 *   node scripts/trial-setup.js C:\Users\you\Desktop\trial-staff.txt --tables 20
 *   node scripts/trial-setup.js C:\Users\you\Desktop\trial-staff.txt --qr-base https://classic-cafe-menu.synctect.com
 *
 * --tables N installs Table 1 to Table N in a NEW trial folder's config.json;
 * --tables-file PATH installs one table name per line from a file outside the
 * checkout. Rooms are always empty. --qr-base URL sets qr.baseUrl in a NEW
 * trial folder's config.json only: an https site address with no trailing
 * slash, path, query or fragment. Neither option changes an existing trial
 * folder's config, and neither writes demo/ or data/.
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
const MAX_TABLES = 500;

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

  Choose the tables of a NEW trial folder with one option:

    --tables N            install Table 1 to Table N (1 to ${MAX_TABLES})
    --tables-file PATH    read one table name per line from PATH

  Set the QR address of a NEW trial folder with:

    --qr-base URL         an https site address, no trailing slash, path or query

  The table list and the QR address are written only when this run creates
  config.json. Rooms are always empty. An existing trial folder's config.json
  is never changed, so the options are refused on a second run.

  DATA_DIR must be an empty folder outside this checkout, or a folder this
  script already marked with ${MARKER_NAME}. The script copies
  demo/classic-cafe/config.json and menu.json there, then creates the accounts
  listed in the people file that do not exist yet.

  The people file and any tables file must stay outside this checkout. One
  person per line in the people file:

    username,Display Name,role

  Roles: ${ROLES.join(', ')}. Blank lines and lines starting with # are ignored.
  A temporary password is shown once as a sign-in card and stored only as a
  hash. Nothing is deleted or overwritten; a second run only adds missing
  accounts.
`;

const args = process.argv.slice(2);
let accountsArg = null;
let tableCountArg = null;
let tablesFileArg = null;
let tablesOptionSeen = false;
let qrBaseArg = null;
let qrBaseSeen = false;

for (let index = 0; index < args.length; index++) {
  const arg = args[index];

  if (arg === '--help' || arg === '-h') {
    console.log(usage);
    process.exit(0);
  }

  if (arg === '--tables' || arg === '--tables-file') {
    if (tablesOptionSeen) {
      console.error('  Use only one of --tables and --tables-file, once. Nothing was written.');
      console.error(usage);
      process.exit(1);
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) {
      console.error(
        arg === '--tables'
          ? '  --tables needs a whole number, for example --tables 20. Nothing was written.'
          : '  --tables-file needs a file path. Nothing was written.'
      );
      process.exit(1);
    }
    index++;
    tablesOptionSeen = true;
    if (arg === '--tables') tableCountArg = value;
    else tablesFileArg = value;
    continue;
  }

  if (arg === '--qr-base') {
    if (qrBaseSeen) {
      console.error('  Use only one --qr-base, once. Nothing was written.');
      console.error(usage);
      process.exit(1);
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) {
      console.error(
        '  --qr-base needs an https address, for example --qr-base https://classic-cafe-menu.synctect.com. Nothing was written.'
      );
      process.exit(1);
    }
    index++;
    qrBaseSeen = true;
    qrBaseArg = value;
    continue;
  }

  if (arg.startsWith('--')) {
    console.error(`  Unknown option: ${arg}. Nothing was written.`);
    console.error(usage);
    process.exit(1);
  }

  if (accountsArg !== null) {
    console.error(`  Unexpected argument: ${arg}. Nothing was written.`);
    console.error(usage);
    process.exit(1);
  }
  accountsArg = arg;
}

if (accountsArg === null) {
  console.error('  The people file path is missing.');
  console.error(usage);
  process.exit(1);
}

let tableCount = null;
if (tableCountArg !== null) {
  if (!/^[0-9]+$/.test(tableCountArg)) {
    console.error(
      `\n  --tables needs a whole number, not "${tableCountArg}".\n\n` +
      `  Use a number from 1 to ${MAX_TABLES}, for example --tables 20.\n` +
      '  Nothing was written.\n'
    );
    process.exit(1);
  }
  tableCount = Number(tableCountArg);
  if (tableCount < 1 || tableCount > MAX_TABLES) {
    console.error(
      `\n  --tables must be between 1 and ${MAX_TABLES}, not ${tableCountArg}.\n\n` +
      '  Nothing was written.\n'
    );
    process.exit(1);
  }
}

/*
 * The address inside every printed card. It must be the public site itself:
 * a trailing slash, a path, a query or a fragment would put a different address
 * inside the code from the one the café prints above it.
 */
function qrBaseProblem(value) {
  const raw = String(value ?? '').trim();
  if (!raw) {
    return '--qr-base needs an https address, for example --qr-base https://classic-cafe-menu.synctect.com';
  }
  if (/\s/.test(raw)) return `--qr-base must not contain spaces: "${raw}"`;
  if (raw.endsWith('/')) return `--qr-base must not end with a slash: "${raw}"`;
  if (/[?#]/.test(raw)) {
    return `--qr-base must be only the site address - no path, query or fragment: "${raw}"`;
  }

  let url;
  try {
    url = new URL(raw);
  } catch {
    return `--qr-base is not a valid URL: "${raw}"`;
  }

  if (url.protocol !== 'https:') {
    return `--qr-base must use https, not "${url.protocol.replace(/:$/, '')}": "${raw}"`;
  }
  if (url.username || url.password) {
    return `--qr-base must not carry a username or password: "${raw}"`;
  }
  if (url.pathname !== '/') return `--qr-base must be only the site address - no path: "${raw}"`;
  if (url.search || url.hash) {
    return `--qr-base must be only the site address - no query or fragment: "${raw}"`;
  }
  return null;
}

let qrBase = null;
if (qrBaseArg !== null) {
  const problem = qrBaseProblem(qrBaseArg);
  if (problem) {
    console.error(`\n  ${problem}\n\n  Nothing was written.\n`);
    process.exit(1);
  }
  qrBase = new URL(qrBaseArg).origin;
}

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

/* ----------------------------------------------------------- tables input */

let tableNames = null;

if (tableCount !== null) {
  tableNames = Array.from({ length: tableCount }, (_, index) => `Table ${index + 1}`);
}

if (tablesFileArg !== null) {
  const tablesPath = resolve(process.cwd(), tablesFileArg);
  const tablesLower = tablesPath.toLowerCase();
  if (tablesLower === rootLower || tablesLower.startsWith(rootLower + sep)) {
    console.error(
      '\n  The tables file is inside the repository:\n\n' +
      `    ${tablesPath}\n\n` +
      '  Keep it outside the checkout, where a commit cannot pick it up. Move it\n' +
      '  somewhere else and pass that path. Nothing was written.\n'
    );
    process.exit(1);
  }

  if (!existsSync(tablesPath) || !statSync(tablesPath).isFile()) {
    console.error(
      '\n  No tables file there:\n\n' +
      `    ${tablesPath}\n\n` +
      '  Pass a plain text file outside the repository, one table name per line.\n' +
      '  Nothing was written.\n'
    );
    process.exit(1);
  }

  const tablesText = readFileSync(tablesPath, 'utf8').replace(/^\uFEFF/, '');
  const tableLines = tablesText.split(/\r?\n/);
  if (tableLines.length && tableLines[tableLines.length - 1] === '') tableLines.pop();

  const seenNames = new Set();
  tableNames = [];
  for (let index = 0; index < tableLines.length; index++) {
    const name = tableLines[index].trim();
    const where = `  ${tablesPath}:${index + 1}`;
    if (!name) {
      console.error(
        `\n${where}: the table name is empty.\n\n` +
        '  One name per line. Nothing was written.\n'
      );
      process.exit(1);
    }
    const key = name.toLowerCase();
    if (seenNames.has(key)) {
      console.error(
        `\n${where}: "${name}" is listed twice.\n\n` +
        '  Table names must be unique, ignoring capital letters. Nothing was written.\n'
      );
      process.exit(1);
    }
    seenNames.add(key);
    tableNames.push(name);
  }

  if (!tableNames.length) {
    console.error(
      '\n  The tables file has no table names:\n\n' +
      `    ${tablesPath}\n\n` +
      '  Put one table name per line. Nothing was written.\n'
    );
    process.exit(1);
  }
}

/*
 * The table list and the QR address are for a new config only. Refusing an
 * existing config before anything is created is what keeps a second run from
 * changing values the café may already have edited by hand.
 */
const CONFIG_PATH = join(TARGET, 'config.json');
let packConfig = null;
const writesConfig = tableNames !== null || qrBase !== null;

if (writesConfig) {
  if (existsSync(CONFIG_PATH)) {
    console.error(
      '\n  This trial folder already has config.json:\n\n' +
      `    ${CONFIG_PATH}\n\n` +
      "  --tables, --tables-file and --qr-base only set values when this run\n" +
      "  creates the config. An existing trial folder's config is never changed.\n" +
      '  Nothing was written.\n\n' +
      '  Run again without the options to add people, or choose a new DATA_DIR.\n'
    );
    process.exit(1);
  }

  try {
    packConfig = JSON.parse(readFileSync(join(PACK_DIR, 'config.json'), 'utf8'));
  } catch {
    console.error('\n  demo/classic-cafe/config.json is not valid JSON. Nothing was written.\n');
    process.exit(1);
  }
}

function tableEntries(names) {
  return names.map((name, index) => ({
    id: `T${index + 1}`,
    label: name,
    number: name.replace(/^table\s+/i, '').trim() || name
  }));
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

if (tableNames) {
  packConfig.locations = {
    ...(packConfig.locations ?? {}),
    tables: tableEntries(tableNames),
    rooms: []
  };
}

if (qrBase !== null) {
  packConfig.qr = { ...(packConfig.qr ?? {}), baseUrl: qrBase };
}

if (writesConfig) {
  /* wx: this run promised not to overwrite a config, and this enforces it even
     if a file appears after the guard above. */
  writeFileSync(CONFIG_PATH, `${JSON.stringify(packConfig, null, 2)}\n`, { flag: 'wx' });
} else if (!existsSync(CONFIG_PATH)) {
  copyFileSync(join(PACK_DIR, 'config.json'), CONFIG_PATH);
}

if (!existsSync(join(TARGET, 'menu.json'))) {
  copyFileSync(join(PACK_DIR, 'menu.json'), join(TARGET, 'menu.json'));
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
if (tableNames) {
  console.log(`  Tables: ${tableNames.length}; rooms: 0 (written to config.json)`);
} else {
  console.log('  Tables: from the Classic Café demo pack');
}
if (qrBase !== null) {
  console.log(`  QR base: ${qrBase} (written to config.json)`);
}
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
