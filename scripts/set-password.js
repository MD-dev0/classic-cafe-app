/*
 * Writes a scrypt hash for a staff password into data/config.json.
 *
 *   node scripts/set-password.js headwaiter "the new password"
 *   STAFF_PASSWORD=... node scripts/set-password.js headwaiter      (POSIX)
 *
 * The username must already exist under `staff` in config.json; this only
 * replaces its passwordHash. Nothing is stored in plain text, not even in the
 * showcase config.
 *
 * The password is read from an argument or the environment rather than an
 * interactive prompt on purpose: a hidden-input prompt needs a real TTY, and
 * this has to work the same way on Windows and on a server. Take it from a
 * secret store in anything but local development.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from '../src/config.js';
import { hashPassword, verifyPassword } from '../src/auth.js';

const [, , username, ...rest] = process.argv;
const file = join(DATA_DIR, 'config.json');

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

  The username must already be listed under "staff" in data/config.json.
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

const raw = readFileSync(file, 'utf8');
const config = JSON.parse(raw);
const account = (config.staff ?? []).find((s) => s.username === username);

if (!account) {
  console.error(`  No staff account called "${username}" in data/config.json.`);
  console.error(`  Known accounts: ${(config.staff ?? []).map((s) => s.username).join(', ') || 'none'}`);
  process.exit(1);
}

/* Verify before writing, and again after. A hash that cannot be verified is
   worse than no change at all, because it locks the account out silently. */
const candidate = hashPassword(password);
if (!verifyPassword(password, candidate)) {
  console.error('  Internal error: the new hash did not verify. Nothing was written.');
  process.exit(1);
}

account.passwordHash = candidate;
delete account._note;

writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);

/* Read the file back, so what is confirmed is what is on disk. */
const written = JSON.parse(readFileSync(file, 'utf8'))
  .staff.find((s) => s.username === username);
if (!written || !verifyPassword(password, written.passwordHash)) {
  console.error('  Written, but the value on disk does not verify. Restoring the previous hash.');
  const restore = JSON.parse(raw);
  const back = (restore.staff ?? []).find((s) => s.username === username);
  if (back) back.passwordHash = account.passwordHash;
  writeFileSync(file, `${JSON.stringify(restore, null, 2)}\n`);
  process.exit(1);
}

console.log(`\n  Password updated for ${username} (${account.name ?? username}).`);
console.log('  Stored as a scrypt hash with a random salt, and verified by reading it back.');
console.log('  Sign in with that exact password now, to be sure.\n');
