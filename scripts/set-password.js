/*
 * Writes a new scrypt password for a staff account in the STAFF table.
 *
 *   node scripts/set-password.js headwaiter "the new password"
 *   STAFF_PASSWORD=... node scripts/set-password.js headwaiter      (POSIX)
 *
 * The account must already exist in STAFF. On a database that predates the
 * table, the same one-time import the server uses runs first, so an account
 * that was listed in the old config.json is found. Nothing is stored in plain
 * text, and the password is never printed.
 *
 * The password is read from an argument or the environment rather than an
 * interactive prompt on purpose: a hidden-input prompt needs a real TTY, and
 * this has to work the same way on Windows and on a server. Take it from a
 * secret store in anything but local development.
 */
import { db, nowIso } from '../src/db.js';
import {
  hashPassword, verifyPassword, findStaff, listStaff, importLegacyStaff
} from '../src/auth.js';

const [, , username, ...rest] = process.argv;

/*
 * The password is read from STAFF_PASSWORD in preference to the command line.
 *
 * This is not fussiness. PowerShell's native-argument passing can deliver a
 * quoted argument with the quotes still attached, and a script that stores
 * whatever it is handed will cheerfully save a password nobody can type - which
 * is exactly what happened here: a hash was written, success was reported, and
 * the account was then impossible to sign into. An environment variable has no
 * quoting layer at all.
 */
const password = process.env.STAFF_PASSWORD || rest.join(' ');

if (!username) {
  console.log(`
  Set a staff password.

    STAFF_PASSWORD=<password> node scripts/set-password.js <username>
    node scripts/set-password.js <username> "<password>"

  The username must already be listed in the STAFF table. Accounts are created
  with scripts/add-staff.js, or imported once from the old config.json on boot.
`);
  process.exit(1);
}

if (!password) {
  console.error('  No password given. Set STAFF_PASSWORD, or pass it as an argument.');
  process.exit(1);
}
if (password.length < 8) {
  console.error(`  Use at least 8 characters (got ${password.length}).`);
  process.exit(1);
}
if (password !== password.trim()) {
  console.error('  The password has leading or trailing whitespace. That is nearly always a');
  console.error('  quoting accident rather than the intended password. Refusing.');
  process.exit(1);
}

/* A fresh database may still hold its accounts only in the old config.json.
   Run the same one-time import the server runs, so the account is found. */
importLegacyStaff();

const account = findStaff(username);
if (!account) {
  console.error(`  No staff account called "${username}" in the STAFF table.`);
  console.error(`  Known accounts: ${listStaff().map((s) => s.username).join(', ') || 'none'}`);
  process.exit(1);
}

/* Verify before writing, and again after. A hash that cannot be verified is
   worse than no change at all, because it locks the account out silently. */
const candidate = hashPassword(password);
if (!verifyPassword(password, candidate)) {
  console.error('  Internal error: the new hash did not verify. Nothing was written.');
  process.exit(1);
}

db.prepare('UPDATE STAFF SET password_hash = ?, updated_at = ? WHERE username = ?')
  .run(candidate, nowIso(), username);

/* Read the row back, so what is confirmed is what is stored. */
const written = findStaff(username);
if (!written || !verifyPassword(password, written.password_hash)) {
  console.error('  Written, but the stored value does not verify. Restoring the previous hash.');
  db.prepare('UPDATE STAFF SET password_hash = ? WHERE username = ?')
    .run(account.password_hash, username);
  process.exit(1);
}
db.close();

console.log(`\n  Password updated for ${username} (${account.name ?? username}).`);
console.log('  Stored as a scrypt hash with a random salt, and verified by reading it back.');
console.log('  Sign in with that exact password now, to be sure.\n');
