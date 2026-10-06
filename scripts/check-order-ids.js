/*
 * Ticket numbering, past the padding boundary.
 *
 *   node scripts/check-order-ids.js
 *
 * Order references read GH-0001, GH-0002 ... so a waiter can say "table 7, GH-0042"
 * over a phone line and be understood. The four-digit padding is what makes that
 * work, and it is also the bug: padded ids stop sorting correctly once the number
 * outgrows the padding. At GH-9999 the string order still puts "GH-9999" above
 * "GH-10000", because '9' > '1', so the obvious "the highest id we have" query
 * returns GH-9999 and the next ticket is issued as GH-10000 a second time - and
 * the INSERT fails on the primary key, on a guest's order, at ticket 10000.
 *
 * So this proves the boundary against a THROWAWAY database in the system temp
 * directory: every reference it checks is written to a table it created itself.
 * Importing src/db.js does open data/orders.db, exactly as the server does, so
 * the migrations run - but no row is ever written to the venue's ORDERS table, and
 * nothing here depends on what history the venue happens to have already.
 *
 * No server and no credentials: this is part of the offline gate.
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nextOrderId } from '../src/db.js';

let pass = 0;
let fail = 0;

function check(name, ok, detail = '') {
  if (ok) {
    pass++;
    console.log(`  ok    ${name}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  ${detail}` : ''}`);
  }
}

const dir = mkdtempSync(join(tmpdir(), 'order-ids-'));
let db;
try {
  db = new DatabaseSync(join(dir, 'ids.db'));
  db.exec(`
    CREATE TABLE ORDERS (
      id            TEXT PRIMARY KEY,
      table_or_room TEXT NOT NULL,
      status        TEXT NOT NULL DEFAULT 'new',
      created_at    TEXT NOT NULL,
      updated_at    TEXT NOT NULL
    )
  `);
  const put = (id) => db.prepare(
    `INSERT OR REPLACE INTO ORDERS (id, table_or_room, status, created_at, updated_at)
     VALUES (?, 'T1', 'new', '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z')`
  ).run(id);

  console.log('\nTicket numbering');
  check('an empty history starts at GH-0001', nextOrderId('GH', db) === 'GH-0001', nextOrderId('GH', db));

  put('GH-0001');
  check('the next ticket after GH-0001 is GH-0002', nextOrderId('GH', db) === 'GH-0002', nextOrderId('GH', db));

  /* The boundary. Ordering by the text is what a reader would do, and it is wrong
     here: 'GH-9999' > 'GH-10000' as strings, so the text-ordered query keeps
     handing back GH-9999 and the venue reissues a reference it already used. */
  put('GH-9998');
  put('GH-9999');
  check('at GH-9999 the next reference is GH-10000, not GH-10000-again',
    nextOrderId('GH', db) === 'GH-10000', nextOrderId('GH', db));

  put('GH-10000');
  check('with GH-10000 stored, the next is GH-10001 - the reference is not reused',
    nextOrderId('GH', db) === 'GH-10001', nextOrderId('GH', db));

  put('GH-10001');
  check('and it keeps counting past five digits', nextOrderId('GH', db) === 'GH-10002', nextOrderId('GH', db));

  /* The same data, read the old way, to show this is the failure that was fixed
     rather than a theoretical one. */
  const stringMax = db
    .prepare(`SELECT id FROM ORDERS WHERE id LIKE ? ORDER BY id DESC LIMIT 1`)
    .get('GH-%')?.id;
  check('...because the text-ordered query really does still see GH-9999 as the highest',
    stringMax === 'GH-9999', `string order says ${stringMax}`);

  /* A prefix is venue data (config.service.ticketPrefix), so it is matched as a
     plain string. LIKE would read '_' and '%' inside it as wildcards and match
     orders belonging to some other prefix. */
  put('XY-0500');
  check('a prefix containing an underscore is matched literally, not as a wildcard',
    nextOrderId('X_', db) === 'X_-0001', nextOrderId('X_', db));
  check('  ...so it is unaffected by another prefix that would pattern-match it',
    !nextOrderId('X_', db).includes('0500'));

  /* A row that is not a well-formed reference must not poison the count. CAST of
     a non-number is 0, which can only lower the maximum, never raise it. */
  put('GH-0007x');
  check('a malformed reference in the table cannot raise the highest number',
    nextOrderId('GH', db) === 'GH-10002', nextOrderId('GH', db));
} finally {
  db?.close();
  rmSync(dir, { recursive: true, force: true });
}

console.log(fail ? `\n${fail} failed\n` : '\nTicket numbering is sound.\n');
process.exit(fail ? 1 : 0);