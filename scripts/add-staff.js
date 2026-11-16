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

if (!/^[A-Za-z0-9._-]{1,64}$/.test(username)) {
  console.error('  The username must be 1-64 letters, digits, dots, underscores or hyphens.');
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

console.log(`\n  Account created: ${username} (${name}) — role ${role}`);
console.log(`  Temporary password: ${temporaryPassword}`);
console.log(`  Shown once. Expires ${expiresAt} (7 days), or when the person sets their own password.`);
console.log('  Hand it over, then tell them to sign in and choose a new password.\n');
