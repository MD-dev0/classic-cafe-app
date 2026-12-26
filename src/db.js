import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { DATA_DIR, config, menu } from './config.js';

/** The database file itself, so a script can report on it or copy it. */
export const DB_FILE = join(DATA_DIR, 'orders.db');

export const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');
/* Wait briefly for a lock instead of failing immediately, so concurrent
   writers (the server and the add-staff / set-password scripts) do not turn a
   momentary SQLite lock into a hard failure or a dropped connection. */
db.exec('PRAGMA busy_timeout = 10000');

/*
 * The three tables from the brief, unchanged:
 *   MENU_ITEMS(id, category, name, description, price, image_url, available)
 *   ORDERS(id, table_or_room, status, created_at)
 *   ORDER_ITEMS(order_id, menu_item_id, quantity)
 *
 * MENU_ITEMS.name and .description hold the default-language text, so the base
 * schema stays exactly as specified. Translations, category names, the drawn
 * "art" descriptor and order extras live in side tables. Nothing in the brief is
 * moved or renamed.
 */
db.exec(`
CREATE TABLE IF NOT EXISTS MENU_ITEMS (
  id          INTEGER PRIMARY KEY,
  category    TEXT    NOT NULL,
  name        TEXT    NOT NULL,
  description TEXT    NOT NULL DEFAULT '',
  price       INTEGER NOT NULL,
  image_url   TEXT,
  available   INTEGER NOT NULL DEFAULT 1,
  photo_note  TEXT    NOT NULL DEFAULT '',
  retired     INTEGER NOT NULL DEFAULT 0,
  sold_out    INTEGER NOT NULL DEFAULT 0,
  stock_state TEXT    NOT NULL DEFAULT 'available'
                      CHECK (stock_state IN ('available', 'low', 'finished')),
  featured    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS MENU_ITEM_I18N (
  menu_item_id INTEGER NOT NULL REFERENCES MENU_ITEMS(id) ON DELETE CASCADE,
  lang         TEXT    NOT NULL,
  name         TEXT    NOT NULL,
  description  TEXT    NOT NULL DEFAULT '',
  PRIMARY KEY (menu_item_id, lang)
);

CREATE TABLE IF NOT EXISTS CATEGORIES (
  id    TEXT PRIMARY KEY,
  sort  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS CATEGORY_I18N (
  category_id TEXT NOT NULL REFERENCES CATEGORIES(id) ON DELETE CASCADE,
  lang        TEXT NOT NULL,
  name        TEXT NOT NULL,
  PRIMARY KEY (category_id, lang)
);

CREATE TABLE IF NOT EXISTS ORDERS (
  id             TEXT PRIMARY KEY,
  table_or_room  TEXT    NOT NULL,
  order_type     TEXT    NOT NULL DEFAULT 'table',
  created_by     TEXT,
  created_by_name TEXT,
  status         TEXT    NOT NULL DEFAULT 'new',
  created_at     TEXT    NOT NULL,
  updated_at     TEXT    NOT NULL,
  note           TEXT    NOT NULL DEFAULT '',
  guest_language TEXT    NOT NULL DEFAULT 'en',
  wait_minutes   INTEGER NOT NULL DEFAULT 15
);

CREATE TABLE IF NOT EXISTS ORDER_ITEMS (
  order_id     TEXT    NOT NULL REFERENCES ORDERS(id) ON DELETE CASCADE,
  menu_item_id INTEGER NOT NULL REFERENCES MENU_ITEMS(id),
  quantity     INTEGER NOT NULL CHECK (quantity > 0),
  /*
   * unit_price is the price actually charged for this line, copied off
   * MENU_ITEMS.price at the moment the order is placed and never read from
   * there again. See the migration below for why.
   */
  unit_price   INTEGER,
  PRIMARY KEY (order_id, menu_item_id)
);

CREATE INDEX IF NOT EXISTS idx_orders_status  ON ORDERS(status, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_created ON ORDERS(created_at);
`);

/*
 * The switches on the staff board: is ordering paused, does the board chime.
 * A key/value table rather than a column on ORDERS, because these are facts about
 * the venue right now, not about an order, and there will be more of them.
 */
db.exec(`
CREATE TABLE IF NOT EXISTS VENUE_SETTINGS (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

/*
 * Staff accounts.
 *
 * These live in the database, not in data/config.json, because a password
 * changes while the server is running and because the venue file is venue data
 * only. `role` holds a canonical role or NULL when the stored value is not one
 * this product knows; auth.js normalises again on every read, so an unknown role
 * is denied everywhere rather than accidentally trusted.
 *
 * must_change_password, failed_attempts and locked_until are part of the table
 * from the start. The one-time import leaves them at their defaults; the
 * password-reset and lockout work fills them in.
 */
db.exec(`
CREATE TABLE IF NOT EXISTS STAFF (
  username             TEXT PRIMARY KEY,
  name                 TEXT NOT NULL,
  role                 TEXT,
  password_hash        TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  temp_password_expires_at TEXT,
  failed_attempts      INTEGER NOT NULL DEFAULT 0,
  failed_window_start  TEXT,
  locked_until         TEXT,
  session_generation   INTEGER NOT NULL DEFAULT 0,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);
`);

/*
 * The audit log.
 *
 * Append-only is a property of the database, not a promise in a comment: the two
 * triggers below make UPDATE and DELETE raise, so no future route - and nobody
 * with a SQLite browser - can rewrite what was recorded. Every entry names the
 * actor, the action and the subject, and keeps before/after as JSON text.
 *
 * No seed touches this table, and nothing deletes from it.
 */
db.exec(`
CREATE TABLE IF NOT EXISTS AUDIT_LOG (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT    NOT NULL,
  actor       TEXT,
  actor_name  TEXT,
  role        TEXT,
  action      TEXT    NOT NULL,
  subject     TEXT,
  before_json TEXT,
  after_json  TEXT
);

CREATE INDEX IF NOT EXISTS idx_audit_at ON AUDIT_LOG(at);
CREATE INDEX IF NOT EXISTS idx_audit_subject_action ON AUDIT_LOG(subject, action);

CREATE TRIGGER IF NOT EXISTS audit_log_no_update
BEFORE UPDATE ON AUDIT_LOG
BEGIN
  SELECT RAISE(ABORT, 'AUDIT_LOG is append-only');
END;

CREATE TRIGGER IF NOT EXISTS audit_log_no_delete
BEFORE DELETE ON AUDIT_LOG
BEGIN
  SELECT RAISE(ABORT, 'AUDIT_LOG is append-only');
END;
`);

/*
 * Secret-shaped keys are redacted before an entry is stored, whatever the caller
 * passed in. The audit writer is server code, so this is a second line of
 * defence rather than the only one: a handler that spreads a request body into
 * `after` still cannot put a password or a hash in the log.
 */
const AUDIT_SECRET_KEY = /pass(word)?|hash|secret|token/i;

function auditSafe(value, depth = 0) {
  if (value == null) return value;
  if (depth > 6) return '[deep]';
  if (Array.isArray(value)) return value.map((entry) => auditSafe(entry, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = AUDIT_SECRET_KEY.test(key) ? '[redacted]' : auditSafe(entry, depth + 1);
    }
    return out;
  }
  return value;
}

const auditInsert = db.prepare(`
  INSERT INTO AUDIT_LOG (at, actor, actor_name, role, action, subject, before_json, after_json)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);

/**
 * Append one audit entry.
 *
 * `actor` is the username, `actorName` the display name, and `role` the
 * canonical role at the time of the action - all three are recorded so a later
 * role change does not rewrite what somebody was allowed to do yesterday.
 * `before` and `after` are stored for edits, not just the word "edited".
 *
 * There is no update or delete function here, deliberately: the only write this
 * module offers to AUDIT_LOG is an INSERT.
 */
export function audit({
  actor = null,
  actorName = null,
  role = null,
  action,
  subject = null,
  before = null,
  after = null
} = {}) {
  if (!action) throw new Error('audit() needs an action');
  auditInsert.run(
    nowIso(),
    actor == null ? null : String(actor),
    actorName == null ? null : String(actorName),
    role == null ? null : String(role),
    String(action),
    subject == null ? null : String(subject),
    before == null ? null : JSON.stringify(auditSafe(before)),
    after == null ? null : JSON.stringify(auditSafe(after))
  );
}

/*
 * Migrations. `CREATE TABLE IF NOT EXISTS` will not add a column to a table that
 * already exists, so a database created by an earlier version keeps the old shape
 * and the seed's INSERT then fails on a missing column. Check the real shape and
 * bring it forward.
 */
function columnsOf(table) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
}

/*
 * Staff recovery columns.
 *
 * These are additive and nullable (or NOT NULL with a default), so an existing
 * orders.db gains them without a rebuild:
 *
 *   temp_password_expires_at  when a one-time temporary password stops working.
 *                             Seven days after it was issued, whether or not it
 *                             was used. NULL on an account with its own password.
 *   failed_window_start       the start of the current 15-minute failure window.
 *                             Without it, five failures spread over an hour
 *                             would still lock the account, which is not D9.
 *   session_generation        incremented on every password change or reset. A
 *                             session carries the generation it was created
 *                             with, so every older session for that account stops
 *                             being accepted - including sessions created before
 *                             scripts/set-password.js ran in another process.
 */
if (!columnsOf('STAFF').has('temp_password_expires_at')) {
  db.exec('ALTER TABLE STAFF ADD COLUMN temp_password_expires_at TEXT');
  console.log('  migrated STAFF: added temp_password_expires_at');
}

if (!columnsOf('STAFF').has('failed_window_start')) {
  db.exec('ALTER TABLE STAFF ADD COLUMN failed_window_start TEXT');
  console.log('  migrated STAFF: added failed_window_start');
}

if (!columnsOf('STAFF').has('session_generation')) {
  db.exec('ALTER TABLE STAFF ADD COLUMN session_generation INTEGER NOT NULL DEFAULT 0');
  console.log('  migrated STAFF: added session_generation');
}

if (!columnsOf('MENU_ITEMS').has('photo_note')) {
  db.exec("ALTER TABLE MENU_ITEMS ADD COLUMN photo_note TEXT NOT NULL DEFAULT ''");
  console.log('  migrated MENU_ITEMS: added photo_note');
}

if (!columnsOf('MENU_ITEMS').has('retired')) {
  db.exec('ALTER TABLE MENU_ITEMS ADD COLUMN retired INTEGER NOT NULL DEFAULT 0');
  console.log('  migrated MENU_ITEMS: added retired');
}

/*
 * sold_out is deliberately NOT the same column as available.
 *
 * `available` belongs to the venue's data: it is seeded from menu.json on every
 * boot, so it always reflects what the file says. `sold_out` was the floor's own
 * column before Slice 3C: a member of staff marks a dish finished at 21:40 and
 * that has to still be finished after the server is restarted for a demo the next
 * morning. Sharing one column would mean the first `npm run reseed` - and the
 * server reseeds at boot - quietly put a sold-out dish back on the menu.
 *
 * From Slice 3C on, `stock_state` below is the authoritative floor column and
 * this one is a compatibility mirror. It is kept so an existing database gains
 * the new column without losing what the floor had already recorded.
 */
if (!columnsOf('MENU_ITEMS').has('sold_out')) {
  db.exec('ALTER TABLE MENU_ITEMS ADD COLUMN sold_out INTEGER NOT NULL DEFAULT 0');
  console.log('  migrated MENU_ITEMS: added sold_out');
}

/*
 * stock_state is the floor's answer in three parts: available, low, finished.
 *
 * This is the one authoritative floor column from Slice 3C on. It exists for the
 * same reason sold_out did: `available` belongs to the venue's menu file and is
 * reseeded on every boot, while a cook marking a dish low or finished must
 * survive that reseed. A single state column also means "low" and "finished"
 * cannot both be true at once, which two booleans could never guarantee.
 *
 * `sold_out` is kept and kept in sync (1 only for finished) so a database opened
 * by an older build still sees a finished dish as sold out. It is no longer read
 * to decide orderability. The migration is additive: an existing database gains
 * the column with every row available, then every row the old floor had marked
 * sold out is carried over as finished. Nothing is deleted and no other state is
 * invented.
 */
if (!columnsOf('MENU_ITEMS').has('stock_state')) {
  db.exec(`
    ALTER TABLE MENU_ITEMS ADD COLUMN stock_state TEXT NOT NULL DEFAULT 'available'
      CHECK (stock_state IN ('available', 'low', 'finished'))
  `);
  const finished = db
    .prepare("UPDATE MENU_ITEMS SET stock_state = 'finished' WHERE sold_out = 1")
    .run().changes;
  console.log(`  migrated MENU_ITEMS: added stock_state, ${finished} sold-out item(s) marked finished`);
}

/*
 * featured: the one dish the kitchen wants promoted above the menu.
 *
 * A column of its own, and NOT a column folded into `available` or `sold_out`.
 * Both of those answer a different question - is the dish on the menu, is it
 * finished today - and a menu that could not be described without also
 * describing its promotions is a menu whose promotions will be wrong. It is also
 * additive in the strict sense: NOT NULL DEFAULT 0, which SQLite can add to a
 * populated table by ALTER TABLE without rebuilding it, so an existing orders.db
 * gains the column at boot and every existing row reads back 0 - that is, no
 * dish is featured, which is what a database written before this feature existed
 * must honestly say. Nothing is backfilled and nothing is invented.
 *
 * It is venue data, like `available` and `price`: seeded from data/menu.json on
 * every boot. Nothing on the floor writes it, and no order touches it.
 */
if (!columnsOf('MENU_ITEMS').has('featured')) {
  db.exec('ALTER TABLE MENU_ITEMS ADD COLUMN featured INTEGER NOT NULL DEFAULT 0');
  console.log('  migrated MENU_ITEMS: added featured');
}

/*
 * delivered_at: when this order was actually delivered to the guest.
 *
 * `updated_at` could never answer that. It is re-stamped on every status write,
 * including a step backwards, so after ready -> delivered -> ready -> delivered
 * it holds the LAST transition and nothing else. A board that showed it as a
 * delivery time would report the moment somebody corrected a mis-tap.
 *
 * Nullable, and with no DEFAULT, which is the whole point. SQLite permits a
 * nullable column with no default to be added to a populated table by ALTER
 * TABLE, so this does not rebuild the table and every existing row reads back
 * NULL. A row that was delivered before this column existed therefore reports no
 * delivery time at all rather than one invented from updated_at, which would be a
 * guess presented as a record. An honest dash is the correct answer for it.
 *
 * Written exactly once (see api.js): on the transition INTO delivered, and only
 * while the column is still NULL. Never overwritten, never cleared, never
 * recomputed. It answers "when did this get to the table", which is a fact about
 * the past and does not stop being true because somebody stepped the order back.
 */
if (!columnsOf('ORDERS').has('delivered_at')) {
  db.exec('ALTER TABLE ORDERS ADD COLUMN delivered_at TEXT');
  console.log('  migrated ORDERS: added delivered_at');
}

/*
 * Slice 2: how an order was placed, and which member of staff placed it.
 *
 * order_type is `table`, `room` or `takeaway`. Staff may create only table and
 * takeaway orders; `room` stays for legacy guest orders and hotel mode (V4).
 * Existing rows are backfilled from the configured locations, because an older
 * order has no type of its own and the venue's room list is the only record of
 * which place was a room. Everything else is a table.
 *
 * created_by and created_by_name are snapshots, not foreign keys: the order keeps
 * the name of the person who took it even if that account is later removed.
 * Guest orders keep both NULL and therefore have no receipt.
 */
if (!columnsOf('ORDERS').has('order_type')) {
  db.exec("ALTER TABLE ORDERS ADD COLUMN order_type TEXT NOT NULL DEFAULT 'table'");
  const roomIds = new Set(
    (config()?.locations?.rooms ?? []).map((room) => String(room.id).trim().toLowerCase())
  );
  const update = db.prepare('UPDATE ORDERS SET order_type = ? WHERE id = ?');
  let rooms = 0;
  for (const row of db.prepare('SELECT id, table_or_room FROM ORDERS').all()) {
    if (roomIds.has(String(row.table_or_room).trim().toLowerCase())) {
      update.run('room', row.id);
      rooms += 1;
    }
  }
  console.log(`  migrated ORDERS: added order_type, ${rooms} room order(s) marked`);
}

if (!columnsOf('ORDERS').has('created_by')) {
  db.exec('ALTER TABLE ORDERS ADD COLUMN created_by TEXT');
  console.log('  migrated ORDERS: added created_by');
}

if (!columnsOf('ORDERS').has('created_by_name')) {
  db.exec('ALTER TABLE ORDERS ADD COLUMN created_by_name TEXT');
  console.log('  migrated ORDERS: added created_by_name');
}

/*
 * Slice 4 void fields. An order is never deleted, and a void is an orthogonal
 * flag on the existing row rather than a new status value: status keeps its
 * meaning for the kitchen flow, while voided_at excludes the row from the
 * board and from future sales calculations. The four columns are nullable and
 * have no defaults, so ALTER TABLE adds them to an existing database without
 * rebuilding ORDERS or touching ORDER_ITEMS, saved prices or totals.
 *
 * voided_by and voided_by_name are snapshots of the manager who voided the
 * order, matching created_by / created_by_name. void_reason is the mandatory
 * trimmed reason, and none of the four may be rewritten once set.
 */
if (!columnsOf('ORDERS').has('voided_at')) {
  db.exec('ALTER TABLE ORDERS ADD COLUMN voided_at TEXT');
  console.log('  migrated ORDERS: added voided_at');
}

if (!columnsOf('ORDERS').has('voided_by')) {
  db.exec('ALTER TABLE ORDERS ADD COLUMN voided_by TEXT');
  console.log('  migrated ORDERS: added voided_by');
}

if (!columnsOf('ORDERS').has('voided_by_name')) {
  db.exec('ALTER TABLE ORDERS ADD COLUMN voided_by_name TEXT');
  console.log('  migrated ORDERS: added voided_by_name');
}

if (!columnsOf('ORDERS').has('void_reason')) {
  db.exec('ALTER TABLE ORDERS ADD COLUMN void_reason TEXT');
  console.log('  migrated ORDERS: added void_reason');
}

/*
 * unit_price: what this line was actually charged, kept on the line itself.
 *
 * The brief's ORDER_ITEMS was (order_id, menu_item_id, quantity) and every total
 * in the product was computed at READ time by joining back to MENU_ITEMS.price.
 * That makes an order's money a function of the menu file, which is editable while
 * the venue is trading: raise Beef Tibs from 650 to 900 tomorrow and every order
 * that ever contained one silently becomes a bigger order. History, the staff
 * board and the guest confirmation all inherited that, because they all read the
 * same computed total. A receipt that changes after the food is eaten is not a
 * receipt.
 *
 * So the price is copied onto the line at order time and that copy is the truth
 * from then on. Raising a price affects future orders only, which is the only
 * thing a price change is allowed to affect.
 *
 * Nullable in the schema and in the migration, deliberately, and for the same
 * reason delivered_at is: a line written before this column existed cannot be
 * given a price that was actually charged, because nobody recorded it. The
 * backfill below fills what it honestly can - today's menu price - and leaves
 * NULL only where MENU_ITEMS has no row to read, which the reader below then
 * treats as 0 rather than inventing a figure.
 *
 * The backfill reads CURRENT prices on purpose. That is the only price this
 * database has ever held, so it is the closest true answer available, and it is
 * taken before any reseed can change the file underneath it.
 */
if (!columnsOf('ORDER_ITEMS').has('unit_price')) {
  db.exec('ALTER TABLE ORDER_ITEMS ADD COLUMN unit_price INTEGER');
  const backfilled = db
    .prepare(
      `UPDATE ORDER_ITEMS
          SET unit_price = (SELECT m.price FROM MENU_ITEMS m WHERE m.id = ORDER_ITEMS.menu_item_id)
        WHERE unit_price IS NULL`
    )
    .run().changes;
  console.log(`  migrated ORDER_ITEMS: added unit_price, backfilled ${backfilled} existing line(s)`);
}

/*
 * History is read by delivered event, not by current status.
 *
 * The status filter is deliberately absent here. An order that was delivered and
 * then stepped back to `ready` was still delivered - the food went out - so it
 * belongs in the history, and this is the one query in the file that can find it,
 * because delivered_at is the record of the event and status is only the record of
 * where the order sits now. The board's "Served today" is a different question
 * (what has the board finished right now) and filters on status there instead.
 *
 * Both read the same column, so the two can never disagree about when a delivery
 * happened or how long it took.
 */
if (!db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_orders_delivered'").get()) {
  db.exec('CREATE INDEX idx_orders_delivered ON ORDERS(delivered_at)');
  console.log('  migrated ORDERS: added idx_orders_delivered');
}

// Section emoji were in the menu and are now gone from it, along with the column
// that held them. They rendered per device - a flag pair is two letters on
// Windows - so nothing in the data or the database carries one.
if (columnsOf('CATEGORIES').has('emoji')) {
  db.exec('ALTER TABLE CATEGORIES DROP COLUMN emoji');
  console.log('  migrated: dropped CATEGORIES.emoji');
}

// The drawn-dish system was removed: a small illustration per dish is the generic
// template look, and it says nothing about the actual food. The old table is
// dropped rather than left behind as a trap.
if (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='MENU_ITEM_ART'").get()) {
  db.exec('DROP TABLE MENU_ITEM_ART');
  console.log('  migrated: dropped MENU_ITEM_ART');
}

export const STATUSES = ['new', 'preparing', 'ready', 'delivered'];

function defaultLang() {
  return config()?.copy?.defaultLanguage ?? 'en';
}

function pick(map, lang) {
  if (!map) return '';
  return map[lang] ?? map[defaultLang()] ?? Object.values(map)[0] ?? '';
}

/**
 * Load data/menu.json into the database. Existing rows are updated in place so
 * price and availability edits never orphan a past order. Item ids are stable.
 */
export function seed({ quiet = false } = {}) {
  const data = menu();
  if (!data.items?.length) return { items: 0, categories: 0 };

  const lang = defaultLang();
  const upsertItem = db.prepare(`
    INSERT INTO MENU_ITEMS (id, category, name, description, price, image_url, available, photo_note, retired, featured)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    ON CONFLICT(id) DO UPDATE SET
      category = excluded.category, name = excluded.name,
      description = excluded.description, price = excluded.price,
      image_url = excluded.image_url, available = excluded.available,
      photo_note = excluded.photo_note,
      featured = excluded.featured,
      retired = 0
  `);
  const clearI18n = db.prepare('DELETE FROM MENU_ITEM_I18N WHERE menu_item_id = ?');
  const putI18n = db.prepare(
    'INSERT OR REPLACE INTO MENU_ITEM_I18N (menu_item_id, lang, name, description) VALUES (?, ?, ?, ?)'
  );
  const upsertCat = db.prepare(
    'INSERT INTO CATEGORIES (id, sort) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET sort = excluded.sort'
  );
  const clearCatI18n = db.prepare('DELETE FROM CATEGORY_I18N WHERE category_id = ?');
  const putCatI18n = db.prepare('INSERT OR REPLACE INTO CATEGORY_I18N (category_id, lang, name) VALUES (?, ?, ?)');

  db.exec('BEGIN');
  let removed = 0;
  let removedCats = 0;
  try {
    for (const c of data.categories ?? []) {
      upsertCat.run(c.id, c.order ?? 0);
      clearCatI18n.run(c.id);
      for (const [l, name] of Object.entries(c.name ?? {})) putCatI18n.run(c.id, l, name);
    }

    for (const it of data.items ?? []) {
      upsertItem.run(
        it.id,
        it.category,
        pick(it.name, lang),
        pick(it.description, lang),
        it.price,
        it.photo ?? it.image_url ?? null,
        it.available === false ? 0 : 1,
        it.photoNote ?? '',
        it.featured === true ? 1 : 0
      );
      clearI18n.run(it.id);
      for (const [l, name] of Object.entries(it.name ?? {})) {
        putI18n.run(it.id, l, name, pick(it.description, l));
      }
    }

    /*
     * Retire anything the menu file no longer lists. Deleting would be simpler
     * but ORDER_ITEMS references MENU_ITEMS, and a dish taken off the menu must
     * keep its row so a past order can still say what it actually was. Retiring
     * hides it from the menu and keeps it readable in history; putting the item
     * back in the file un-retires it, because the upsert above always clears
     * the flag.
     */
    const keep = new Set((data.items ?? []).map((i) => i.id));
    const stale = db
      .prepare('SELECT id, name FROM MENU_ITEMS WHERE retired = 0')
      .all()
      .filter((r) => !keep.has(r.id));
    if (stale.length) {
      const retire = db.prepare('UPDATE MENU_ITEMS SET retired = 1, available = 0 WHERE id = ?');
      for (const row of stale) retire.run(row.id);
    }
    removed = stale.length;

    /* Sections are plain text, not a foreign key, so one that is gone from the
       file can be deleted outright. Left behind, the old sections sit in the
       category bar next to the new ones and every one of them opens onto an
       empty page. */
    const keepCats = new Set((data.categories ?? []).map((c) => c.id));
    const staleCats = db.prepare('SELECT id FROM CATEGORIES').all().filter((r) => !keepCats.has(r.id));
    for (const row of staleCats) db.prepare('DELETE FROM CATEGORIES WHERE id = ?').run(row.id);
    removedCats = staleCats.length;
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  if (!quiet) {
    console.log(`  menu seeded — ${data.items.length} items, ${data.categories.length} categories`);
    if (removed) console.log(`  retired ${removed} item(s) no longer on the menu`);
    if (removedCats) console.log(`  removed ${removedCats} section(s) no longer in the file`);
  }
  return { items: data.items.length, categories: data.categories.length ?? 0, removed, removedCats };
}

/** The three floor states, in the order the staff control offers them. */
export const STOCK_STATES = Object.freeze(['available', 'low', 'finished']);

/** Anything unrecognised is treated as available, never as a refusal. */
function normalizeStockState(value) {
  return STOCK_STATES.includes(value) ? value : 'available';
}

/** Menu rows joined with translations, ordered the way config says. */
export function readMenu() {
  /*
   * Translations live as one row per (item, language) with name and description
   * in separate columns, but the API hands them back as two parallel maps of
   * lang -> string. Keeping those two shapes apart matters: flattening them into
   * one map gives { en: { name, description } }, and every caller expecting a
   * plain string then quietly renders "[object Object]".
   */
  const names = new Map();
  const descs = new Map();
  for (const r of db.prepare('SELECT * FROM MENU_ITEM_I18N').all()) {
    if (!names.has(r.menu_item_id)) {
      names.set(r.menu_item_id, {});
      descs.set(r.menu_item_id, {});
    }
    names.get(r.menu_item_id)[r.lang] = r.name;
    descs.get(r.menu_item_id)[r.lang] = r.description;
  }

  const categories = db
    .prepare('SELECT * FROM CATEGORIES ORDER BY sort, id')
    .all()
    .map((c) => ({
      id: c.id,
      name: Object.fromEntries(
        db.prepare('SELECT lang, name FROM CATEGORY_I18N WHERE category_id = ?').all(c.id).map((r) => [r.lang, r.name])
      )
    }));

  const items = db
    .prepare('SELECT * FROM MENU_ITEMS WHERE retired = 0 ORDER BY category, id')
    .all()
    .map((r) => ({
      id: r.id,
      category: r.category,
      name: { [defaultLang()]: r.name, ...(names.get(r.id) ?? {}) },
      description: { [defaultLang()]: r.description, ...(descs.get(r.id) ?? {}) },
      price: r.price,
      /*
       * Orderable means both things at once: the file still lists it, and the
       * floor has not marked it finished. "low" is a warning, not a refusal, so
       * only `finished` clears `available`. The two facts live in separate
       * columns so a reseed cannot undo the floor, and they are folded together
       * here so no screen has to know that.
       */
      available: !!r.available && normalizeStockState(r.stock_state) !== 'finished',
      stockState: normalizeStockState(r.stock_state),
      image_url: r.image_url ?? null,
      /*
       * Whether the kitchen has marked this dish to be promoted. Sent as a
       * boolean rather than the stored 0/1 so no screen has to know that SQLite
       * has no boolean type, and deliberately not folded into `available`: the
       * guest app draws a hero card from it and nothing else reads it.
       */
      featured: !!r.featured,
      photoNote: r.photo_note ?? ''
    }));

  /*
   * Return items in menu order, not in whatever order the table hands them over.
   * SQL sorted by category name, which put "burgers" before "breakfast" and
   * every section in the wrong place relative to the file the venue actually
   * wrote. The section order in data/menu.json is the printed menu's order, so
   * the API has to agree with it.
   */
  const sectionOrder = new Map(categories.map((c, i) => [c.id, i]));
  items.sort((a, b) => {
    const bySection = (sectionOrder.get(a.category) ?? 999) - (sectionOrder.get(b.category) ?? 999);
    return bySection !== 0 ? bySection : a.id - b.id;
  });

  // diet is presentation-only, so it is merged in from the seed file rather than
  // widening the MENU_ITEMS schema the brief specifies.
  const dietById = new Map((menu().items ?? []).map((i) => [i.id, i.diet ?? null]));
  for (const it of items) it.diet = dietById.get(it.id) ?? null;

  return { categories, items };
}

/**
 * Delivered orders, newest delivery first, with their lines.
 *
 * "Delivered" here means delivered_at IS NOT NULL, not status = 'delivered'. An
 * order that went out and was then stepped back to ready was still delivered, and
 * hiding it from the venue's own history would mean the record of what it served
 * depended on whether a waiter later noticed a mis-tap.
 *
 * Every filter is optional and narrows only. The date filter is a half-open range
 * [date 00:00, next date 00:00) applied to delivered_at, because a stored ISO
 * timestamp compared against a bare YYYY-MM-DD as a string prefix is wrong the
 * moment a timezone is involved. An empty or unparseable date is ignored rather
 * than treated as "no results", so a half-typed date in a filter box does not blank
 * the page.
 *
 * Reuses the same per-order line loader as readOrders(), so a dish is named from
 * the same tables and a retired dish still resolves to "Removed from menu" rather
 * than vanishing from the record.
 *
 * Voided orders stay in history even when they were never delivered, so a void
 * is always reviewable. Membership is a completed event OR a void event; a
 * non-voided completed order is unaffected, and a voided never-delivered order
 * is dated and ordered by its void time.
 */
export function readHistory({ date = null, ref = null, place = null, limit = 50 } = {}) {
  const where = ['(delivered_at IS NOT NULL OR voided_at IS NOT NULL)'];
  const args = [];

  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
    const from = `${date.trim()}T00:00:00.000Z`;
    const next = new Date(Date.parse(from) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    where.push('COALESCE(delivered_at, voided_at) >= ? AND COALESCE(delivered_at, voided_at) < ?');
    args.push(from, `${next}T00:00:00.000Z`);
  }

  if (typeof ref === 'string' && ref.trim()) {
    // The venue's own ticket prefix and numbering, so GH-0042 and 42 both find it.
    where.push('(id = ? COLLATE NOCASE OR id LIKE ? COLLATE NOCASE)');
    args.push(ref.trim(), `%${ref.trim()}%`);
  }

  if (typeof place === 'string' && place.trim()) {
    where.push('table_or_room = ? COLLATE NOCASE');
    args.push(place.trim());
  }

  const rows = db
    .prepare(`SELECT * FROM ORDERS WHERE ${where.join(' AND ')} ORDER BY COALESCE(delivered_at, voided_at) DESC, id DESC LIMIT ?`)
    .all(...args, limit);

  return rows.map((o) => orderWithLines(o));
}

/**
 * One order plus its lines, in the shape the board, the guest confirmation and the
 * history page all consume. Extracted so readOrders() and readHistory() cannot
 * drift into describing the same order two different ways - the fulfilment
 * duration on the history page and on "Served today" is the same subtraction
 * because it is the same function reading the same two stored columns.
 */
function orderWithLines(o) {
  const itemStmt = db.prepare('SELECT * FROM ORDER_ITEMS WHERE order_id = ?');
  const names = db.prepare('SELECT lang, name FROM MENU_ITEM_I18N WHERE menu_item_id = ?');
  const getMenu = db.prepare('SELECT id, name, price, available, image_url FROM MENU_ITEMS WHERE id = ?');

  const lines = itemStmt.all(o.id).map((li) => {
    const m = getMenu.get(li.menu_item_id);
    const tr = {};
    for (const r of m ? names.all(li.menu_item_id) : []) tr[r.lang] = r.name;
    /*
     * The money on a line comes from the line, not from the menu. MENU_ITEMS
     * still holds today's price for this dish and is consulted only as a fallback
     * for a line whose unit_price is NULL - which after the migration is only a
     * line whose dish row no longer exists at all, and a dish that cannot be
     * named cannot be priced either.
     *
     * Every screen that shows money - the guest confirmation, the staff board and
     * the history page - goes through this function, so the saved price reaches
     * all three at once and none of them can disagree with another.
     */
    const unit = li.unit_price ?? m?.price ?? 0;
    return {
      menu_item_id: li.menu_item_id,
      quantity: li.quantity,
      name: m ? { [defaultLang()]: m.name, ...tr } : { en: 'Removed from menu' },
      price: unit,
      line_total: unit * li.quantity
    };
  });

  return {
    id: o.id,
    table_or_room: o.table_or_room,
    order_type: o.order_type ?? 'table',
    created_by: o.created_by ?? null,
    created_by_name: o.created_by_name ?? null,
    status: o.status,
    created_at: o.created_at,
    updated_at: o.updated_at,
    /*
     * Null on any order that has not been delivered, and null on any order
     * delivered before this column existed. Both are honest and both must reach
     * the browser as null rather than as a substituted value: a screen that
     * cannot tell an order that was never delivered apart from one whose
     * invent one of them.
     */
    delivered_at: o.delivered_at ?? null,
    voided_at: o.voided_at ?? null,
    voided_by: o.voided_by ?? null,
    voided_by_name: o.voided_by_name ?? null,
    void_reason: o.void_reason ?? null,
    note: o.note,
    guest_language: o.guest_language,
    wait_minutes: o.wait_minutes,
    total: lines.reduce((n, l) => n + l.line_total, 0),
    item_count: lines.reduce((n, l) => n + l.quantity, 0),
    items: lines
  };
}

export function nowIso() {
  return new Date().toISOString();
}

/* ------------------------------------------------------------- switches */

/*
 * The board's switches, as a map. Only two today, and a missing row means off:
 * a fresh database and a database that has never had a switch touched should
 * behave the same way, which is the whole point of a default.
 */
const SETTING_DEFAULTS = { ordering_paused: '0', chime: '0' };

/**
 * The staff-side view of availability.
 *
 * The floor state and the venue flag, kept apart, and that is the whole reason
 * this exists rather than the guest menu being reused. The guest endpoint folds
 * them together and is public, which is right for a guest; a member of staff
 * marking a dish finished needs to know which of the two said so, because "the
 * file has no such dish" and "somebody marked it finished" are different
 * problems with different fixes. The state is one of `available`, `low`,
 * `finished`; low is a warning, not a refusal.
 */
export function readStock() {
  const rows = db
    .prepare('SELECT id, stock_state, available FROM MENU_ITEMS WHERE retired = 0')
    .all();
  return new Map(rows.map((r) => [
    r.id,
    { stockState: normalizeStockState(r.stock_state), available: !!r.available }
  ]));
}

/**
 * The switches, as the shape both apps use. Read on every poll, so it is one
 *  small query and nothing clever.
 */
export function readSettings() {
  const stored = new Map(
    db.prepare('SELECT key, value FROM VENUE_SETTINGS').all().map((r) => [r.key, r.value])
  );
  const on = (key) => (stored.get(key) ?? SETTING_DEFAULTS[key]) === '1';
  /*
   * The sold-out count rides along with the switches rather than getting an
   * endpoint of its own. It is not a switch - it is the one fact a waiter wants
   * without opening the stock panel - and the board already re-reads this
   * object on a timer, so folding the number in costs one aggregate and saves
   * a second request per poll. Retired rows are excluded: a dish taken off the
   * menu is not sold out, it is gone, and counting it would put a number on the
   * header that nobody can act on.
   */
  const soldOut = db
    .prepare("SELECT COUNT(*) AS n FROM MENU_ITEMS WHERE stock_state = 'finished' AND retired = 0")
    .get().n;
  return { orderingPaused: on('ordering_paused'), chime: on('chime'), soldOutCount: soldOut };
}

/**
 * Write the switches that were actually sent and return the state afterwards.
 *
 * Returns the whole object rather than echoing the patch, so the board renders
 * the server's answer: two staff on two devices, and the one that lost the race
 * still shows what is true.
 */
export function writeSettings(patch = {}) {
  const put = db.prepare('INSERT INTO VENUE_SETTINGS (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const allowed = { ordering_paused: 'orderingPaused', chime: 'chime' };
  db.exec('BEGIN');
  try {
    for (const [key, flag] of Object.entries(allowed)) {
      if (typeof patch[flag] !== 'boolean') continue;
      put.run(key, patch[flag] ? '1' : '0');
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return readSettings();
}

/**
 * Set one dish's floor state and return what it became.
 *
 * `previous` is returned so the caller can write an audit row with the exact old
 * and new state; it is read inside the same transaction the caller opens, so two
 * staff changing the same dish cannot interleave into a false before/after.
 *
 * Returns null when the id is not on the menu. The board has to be able to tell
 * that its tap landed, rather than that a request for a dish nobody serves was
 * quietly accepted: a silent success is how a dish stays marked finished for the
 * rest of service.
 *
 * `sold_out` is written too, only as a compatibility mirror for an older build
 * reading the same database: 1 for finished, 0 for available and low. The
 * authoritative value is `stock_state`.
 */
export function setStockState(id, state) {
  const next = normalizeStockState(state);
  if (next !== state) throw new Error(`unknown stock state: ${state}`);
  const item = db
    .prepare('SELECT id, name, stock_state FROM MENU_ITEMS WHERE id = ? AND retired = 0')
    .get(id);
  if (!item) return null;
  const previous = normalizeStockState(item.stock_state);
  db.prepare('UPDATE MENU_ITEMS SET stock_state = ?, sold_out = ? WHERE id = ?')
    .run(next, next === 'finished' ? 1 : 0, id);
  const row = db
    .prepare('SELECT available, stock_state, sold_out FROM MENU_ITEMS WHERE id = ?')
    .get(id);
  return {
    menu_item_id: id,
    name: item.name,
    previous,
    stock_state: normalizeStockState(row.stock_state),
    sold_out: !!row.sold_out,
    available: !!row.available && normalizeStockState(row.stock_state) !== 'finished'
  };
}

/**
 * The old two-state write, kept as a compatibility wrapper.
 *
 * true means finished and false means available, which is exactly what the
 * binary switch meant before the third state existed. A caller that can only say
 * "sold out or not" must never be able to leave a dish low by accident.
 */
export function setSoldOut(id, soldOut) {
  return setStockState(id, soldOut ? 'finished' : 'available');
}

/**
 * Human order reference, e.g. GH-0042. Staff read these out across a room.
 *
 * The highest number already used is compared as a NUMBER, never as text. The
 * obvious query - `ORDER BY id DESC LIMIT 1` - sorts the strings, and padded
 * ids stop sorting correctly the moment the number outgrows the padding: at
 * GH-9999 the string order still puts "GH-9999" above "GH-10000" because '9'
 * > '1', so the next ticket comes out as GH-10000 again and the INSERT fails on
 * the primary key. That is a wall at 10000 tickets, reached by a venue that
 * never did anything unusual, and it fails as a 500 on a guest's order rather
 * than as an obvious error.
 *
 * SUBSTR(id, ?) is bound rather than written in, so the prefix length follows
 * the prefix. The leading `SUBSTR(id, 1, ?) = ?` compares the ticket prefix as a
 * plain string, so a prefix containing '%' or '_' - both LIKE wildcards - is
 * matched literally instead of turning into a pattern that matches other orders.
 * CAST of anything non-numeric is 0, which cannot raise the maximum, so a stray
 * row can only ever make the venue's own highest number not count.
 *
 * The optional second argument exists so scripts/check-order-ids.js can point the
 * same query at a throwaway database and prove the numbering past 9999 without
 * writing a single row into the venue's real ORDERS table.
 */
export function nextOrderId(prefix, conn = db) {
  const lead = `${prefix}-`;
  const row = conn
    .prepare(
      `SELECT MAX(CAST(SUBSTR(id, ?) AS INTEGER)) AS n
         FROM ORDERS
        WHERE SUBSTR(id, 1, ?) = ?`
    )
    .get(lead.length + 1, lead.length, lead);
  const last = row?.n ?? 0;
  return `${lead}${String(last + 1).padStart(4, '0')}`;
}

/**
 * Fold the write-ahead log back into the database file.
 *
 * WAL is the reason a crash cannot lose a committed order, and also the reason
 * a database is really three files: orders.db plus a -wal that can be several
 * megabytes and a -shm index. Left alone, that -wal grows to its 1000-page
 * threshold between checkpoints, and it is the copy a backup must not miss: a
 * plain file copy of orders.db taken while a -wal exists is a database with the
 * recent orders missing from it.
 *
 * TRUNCATE is asked for because it empties the log as well as folding it in, and
 * it reports what it managed rather than throwing when another process holds a
 * read lock - the e2e run keeps read-only connections open against this file.
 * So a busy checkpoint is reported, not hidden, and PASSIVE is the fallback.
 * It never throws: a checkpoint that fails must not stop the server from
 * starting or from shutting down cleanly.
 */
export function checkpointWAL() {
  for (const mode of ['TRUNCATE', 'PASSIVE']) {
    try {
      const r = db.prepare(`PRAGMA wal_checkpoint(${mode})`).get();
      if (!r || !r.busy) return { mode, ...r };
    } catch {
      // Fall through to the next mode; reported below if both fail.
    }
  }
  return { mode: 'none', busy: 1 };
}

/**
 * One order plus its lines, by id.
 *
 * The receipt needs exactly one order and must not read the whole board to find
 * it. Returns null for an unknown id so the caller can answer 404 without
 * turning "no such order" into an empty receipt.
 */
export function readOrder(id) {
  const row = db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(String(id ?? ''));
  return row ? orderWithLines(row) : null;
}

/**
 * Active orders plus their lines, newest first, with the current menu name for
 * each line. Returns the shape both the guest confirmation and the staff board
 * want. Voided orders are deliberately excluded here: the live board must not
 * show them, while readHistory() keeps them reviewable.
 */
export function readOrders({ since = null } = {}) {
  const rows = since
    ? db.prepare('SELECT * FROM ORDERS WHERE created_at > ? AND voided_at IS NULL ORDER BY created_at DESC').all(since)
    : db.prepare('SELECT * FROM ORDERS WHERE voided_at IS NULL ORDER BY created_at DESC LIMIT 200').all();

  return rows.map((o) => orderWithLines(o));
}
