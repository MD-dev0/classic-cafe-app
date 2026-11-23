/*
 * Create one per-person staff account.
 *
 *   node scripts/add-staff.js <username> "<display name>" <role>
 *
 * Role must be one of the canonical four: waiter, kitchen, manager, owner.
 * There is no add-account screen in V1; this script is the only way an account
 * is created.
 *
 * The account starts with a one-time temporary password:
 *
 *   - generated from Node's CSPRNG (crypto.randomInt), not Math.random();
 *   - twelve characters long, from an alphabet with no 0/O, 1/l/I;
 *   - printed once, on this machine, and never written to a file or a log;
 *   - stored only as a scrypt hash;
 *   - expired after seven days, and replaced the moment the person sets their
 *     own password at first sign-in.
 *
 * The audit entry records the account, the role and the expiry - never the
 * password or its hash.
 */
import { db, nowIso, audit } from '../src/db.js';
import {
  ROLES, hashPassword, verifyPassword, findStaff, importLegacyStaff,
  generateTemporaryPassword, TEMP_PASSWORD_TTL_MS
} from '../src/auth.js';

const [, , usernameArg, nameArg, roleArg, ...extra] = process.argv;
const username = String(usernameArg ?? '').trim();
const name = String(nameArg ?? '').trim();
const role = String(roleArg ?? '').trim().toLowerCase();

const usage = `
  Create a staff account with a one-time temporary password.

    node scripts/add-staff.js <username> "<display name>" <role>

  Roles: ${ROLES.join(', ')}

  The temporary password is shown once, works for 7 days, and must be changed
  at first sign-in. There is no add-account screen in V1.
`;

if (!username || !name || !role || extra.length) {
  console.log(usage);
  process.exit(1);
}

/*
 * A username is typed on a phone at every sign-in and read aloud when a
 * temporary password is handed over, so it is lowercase only. Capitals and
 * spaces are the two ways a placeholder such as "FULL NAME" reaches a database
 * and then cannot be matched to the person standing at the counter.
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

if (PLACEHOLDER_USERNAMES.has(username.toLowerCase())) {
  console.error(`  "${username}" is a placeholder, not a person's username.`);
  console.error('  Use the name the person will sign in with, in lowercase, for example "dereje".');
  process.exit(1);
}

if (!/^[a-z0-9._-]{1,64}$/.test(username)) {
  console.error(`  "${username}" is not safe as a username.`);
  console.error('  Use 1-64 lowercase letters (a-z), digits, dots, underscores or hyphens:');
  console.error('  no spaces and no capital letters. For example "dereje", not "Dereje" or "Full Name".');
  process.exit(1);
}

if (name.length > 80) {
  console.error('  The display name must be 80 characters or fewer.');
  process.exit(1);
}

if (!ROLES.includes(role)) {
  console.error(`  "${role}" is not a role this build knows. Use one of: ${ROLES.join(', ')}.`);
  process.exit(1);
}

/* A fresh database may still hold its accounts only in the old config.json. Run
   the same one-time import the server runs, so an existing username is seen. */
importLegacyStaff();

if (findStaff(username)) {
  console.error(`  An account called "${username}" already exists. Nothing was changed.`);
  console.error('  Use scripts/set-password.js to reset its password.');
  process.exit(1);
}

const temporaryPassword = generateTemporaryPassword();
const passwordHash = hashPassword(temporaryPassword);
if (!verifyPassword(temporaryPassword, passwordHash)) {
  console.error('  Internal error: the temporary password did not hash correctly. Nothing was written.');
  process.exit(1);
}
const expiresAt = new Date(Date.now() + TEMP_PASSWORD_TTL_MS).toISOString();
const at = nowIso();

db.exec('BEGIN');
try {
  db.prepare(`
    INSERT INTO STAFF
      (username, name, role, password_hash, must_change_password,
       temp_password_expires_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, ?, ?, ?)
  `).run(username, name, role, passwordHash, expiresAt, at, at);

  audit({
    actor: 'script:add-staff',
    actorName: 'add-staff script',
    action: 'staff.created',
    subject: username,
    after: {
      username,
      name,
      role,
      mustChangePassword: true,
      temporaryPasswordExpiresAt: expiresAt,
      via: 'scripts/add-staff.js'
    }
  });

  db.exec('COMMIT');
} catch (err) {
  db.exec('ROLLBACK');
  console.error(`  The account was not created: ${err.message}`);
  process.exit(1);
}

/* Read the row back before printing anything, so a reported account is one that
   exists and whose stored hash verifies the password about to be shown. */
const written = findStaff(username);
if (!written || !verifyPassword(temporaryPassword, written.password_hash)) {
  console.error('  The account was written but does not verify. Review the database before use.');
  db.close();
  process.exit(1);
}
db.close();

/* The sign-in card is the one place a temporary password is shown. It names the
   exact username, the screen name and the role, because the common failure is a
   person trying to sign in with their display name. */
const firstWord = name.trim().split(/\s+/)[0].toLowerCase();
const usernameMismatch = firstWord && firstWord !== username;

console.log('\n  Sign-in card:');
console.log(`  Sign in with username ${username}. Screen name: ${name}. Role: ${role}. Temporary password: ${temporaryPassword} (shown once; expires in 7 days or when the person sets their own)`);
if (usernameMismatch) {
  console.log(`  Warning: Tell the person to sign in with ${firstWord}, not ${username}.`);
}
console.log('  Keep this card private; the password is not shown again.\n');
