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
import { db, nowIso, audit } from '../src/db.js';
import {
  hashPassword, verifyPassword, findStaff, listStaff, importLegacyStaff, isAccountLocked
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

/*
 * Write the password, clear the lock and any temporary-password state, and bump
 * the session generation. All of it is one transaction, and the read-back below
 * runs before the commit: either the new password is stored and proven, or the
 * previous state survives untouched.
 *
 * session_generation is what signs the account out everywhere. This script is a
 * separate process from the server, so it cannot reach the server's in-memory
 * session map; staffFromRequest() compares this number on every request, which
 * makes every older token fail at the next click.
 */
const wasLocked = isAccountLocked(account);
const wasForced = !!account.must_change_password;
db.exec('BEGIN');
try {
  db.prepare(`
    UPDATE STAFF
       SET password_hash = ?, must_change_password = 0, temp_password_expires_at = NULL,
           failed_attempts = 0, failed_window_start = NULL, locked_until = NULL,
           session_generation = session_generation + 1, updated_at = ?
     WHERE username = ?
  `).run(candidate, nowIso(), username);

  const written = findStaff(username);
  if (!written || !verifyPassword(password, written.password_hash)) {
    throw new Error('the stored value does not verify');
  }

  /*
   * The audit entry records who (the script on the café PC), for whom, and when.
   * It deliberately contains no password and no hash - only the fact that the
   * account was reset and what state was cleared.
   */
  audit({
    actor: 'script:set-password',
    actorName: 'set-password script',
    action: 'staff.password_reset',
    subject: username,
    before: { lockedUntil: account.locked_until ?? null, mustChangePassword: wasForced },
    after: {
      mustChangePassword: false,
      lockCleared: wasLocked,
      otherSessionsEnded: true,
      via: 'scripts/set-password.js'
    }
  });

  db.exec('COMMIT');
} catch (err) {
  db.exec('ROLLBACK');
  console.error(`  Password was not changed: ${err.message}. The previous hash is still in place.`);
  process.exit(1);
}

db.close();

console.log(`\n  Password updated for ${username} (${account.name ?? username}).`);
console.log('  Stored as a scrypt hash with a random salt, and verified by reading it back.');
console.log(`  ${wasLocked ? 'The account lock was cleared. ' : ''}Every older session for this account is signed out.`);
console.log('  Sign in with that exact password now, to be sure.\n');
