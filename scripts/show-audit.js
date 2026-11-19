/*
 * Read the last 20 audit entries.
 *
 *   npm run audit
 *   DATA_DIR=C:\path\to\data npm run audit
 *
 * Read-only, by construction:
 *
 *   - the database is opened with readOnly: true;
 *   - only SELECT is used, and nothing is inserted, updated or deleted;
 *   - no file is created or written.
 *
 * One caveat, so the claim is exact: SQLite keeps a memory-mapped index in the
 * database's own -shm file while a WAL database is open, and a reader may
 * refresh that map. That is SQLite's transient state, not this script writing
 * data: no row, table or file content is changed, and no audit entry is created.
 *
 * The data folder is resolved here instead of through src/config.js on purpose:
 * importing that module runs ensureData(), which creates config.json when it is
 * missing. A viewer that writes a file is not a viewer, so the path is derived
 * from DATA_DIR (or the default data folder) and src/ is never imported.
 *
 * The before_json and after_json columns are never selected. They hold the
 * before/after detail of an edit, and this command prints five columns only:
 * time, actor name, role, action and subject.
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = process.env.DATA_DIR?.trim()
  ? resolve(ROOT, process.env.DATA_DIR.trim())
  : join(ROOT, 'data');
const DB_PATH = join(DATA_DIR, 'orders.db');

if (!existsSync(DB_PATH)) {
  console.error(
    `\n  No database at ${DB_PATH}\n\n` +
    '  Start the server once to create it, or set DATA_DIR to the folder the\n' +
    '  server uses:\n\n' +
    '    set DATA_DIR=C:\\path\\to\\data\n' +
    '    npm.cmd run audit\n'
  );
  process.exit(1);
}

let db;
try {
  db = new DatabaseSync(DB_PATH, { readOnly: true });
} catch (err) {
  console.error(
    `\n  Could not open ${DB_PATH} read-only: ${err.message}\n\n` +
    '  Nothing was written. Close any program holding the file exclusively and\n' +
    '  run again.\n'
  );
  process.exit(1);
}

let rows;
try {
  rows = db.prepare(`
    SELECT at,
           COALESCE(actor_name, actor) AS actor,
           role,
           action,
           subject
      FROM AUDIT_LOG
     ORDER BY id DESC
     LIMIT 20
  `).all();
} catch (err) {
  db.close();
  console.error(
    `\n  Could not read AUDIT_LOG in ${DB_PATH}: ${err.message}\n\n` +
    '  This database may predate the audit log in Slice 1.\n'
  );
  process.exit(1);
}
db.close();

const show = (value) => {
  const text = value == null || value === '' ? '-' : String(value);
  return text;
};
const pad = (value, width) => {
  const text = show(value);
  return text.length > width ? `${text.slice(0, width - 1)}~` : text.padEnd(width);
};

const AT = 24;
const ACTOR = 18;
const ROLE = 9;
const ACTION = 24;
const SUBJECT = 20;

console.log(`\n  Last 20 audit entries - ${DB_PATH}\n`);

if (!rows.length) {
  console.log('  No audit entries yet.\n');
  process.exit(0);
}

console.log(
  `  ${pad('at (UTC)', AT)}  ${pad('actor name', ACTOR)}  ${pad('role', ROLE)}  ` +
  `${pad('action', ACTION)}  ${pad('subject', SUBJECT)}`
);
console.log(`  ${'-'.repeat(AT + ACTOR + ROLE + ACTION + SUBJECT + 8)}`);
for (const row of rows) {
  console.log(
    `  ${pad(row.at, AT)}  ${pad(row.actor, ACTOR)}  ${pad(row.role, ROLE)}  ` +
    `${pad(row.action, ACTION)}  ${pad(row.subject, SUBJECT)}`
  );
}
console.log('\n  Read-only. No before/after detail is selected or printed.\n');
