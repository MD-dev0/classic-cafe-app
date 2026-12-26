/*
 * End-to-end check of the whole product, over real HTTP.
 *
 *   node scripts/e2e.js            (defaults to http://localhost:3100)
 *   BASE=http://localhost:3000 node scripts/e2e.js
 *
 * E2E_STAFF_USERNAME and E2E_STAFF_PASSWORD must be set; there is no default.
 * The run stops with a message and a non-zero exit if they are not.
 *
 * Covers the brief end to end: a QR link carrying a table number, the menu, an
 * order, the confirmation payload, staff sign-in, the one-tap status progression,
 * and the guards around it (unknown table, sold-out item, empty order, and the
 * staff endpoints refusing an unauthenticated caller).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR, dataFile } from '../src/config.js';

const BASE = process.env.BASE ?? 'http://localhost:3100';

/*
 * The staff credentials come from environment variables and there is NO default.
 *
 * A fallback would mean a run that silently signs in as some other venue's
 * account, and worse, a run that passes on one machine and fails on another for
 * a reason that has nothing to do with what is being tested. Missing credentials
 * are a setup mistake, so the run stops before it touches anything and says what
 * to do. The values are never echoed, so they cannot leak into a log or a CI
 * transcript.
 *
 * Create one throwaway per-person account with scripts/add-staff.js, set its own
 * password, then set these variables in your own CMD window:
 *
 *   set E2E_STAFF_USERNAME=<username>
 *   set E2E_STAFF_PASSWORD=<password>
 *   set E2E_STAFF_ROLE=<waiter|kitchen|manager|owner>   (optional, asserted)
 *
 *   node scripts/e2e.js
 *
 * For a just-created preview folder, the account still has a temporary password
 * that must be changed at first sign-in. Set both passwords instead:
 *
 *   set E2E_STAFF_TEMP_PASSWORD=<the temporary password>
 *   set E2E_STAFF_PASSWORD=<the new password to choose, 8+ characters>
 *
 * The run signs in with the temporary one, replaces it through the API, and
 * continues with the new one. scripts/preview-setup.js prints both the account
 * name and its temporary password.
 *
 * There is no default password on purpose: a silent fallback would sign in as
 * the demo venue without saying so.
 */
const USER = process.env.E2E_STAFF_USERNAME;
const PASS = process.env.E2E_STAFF_PASSWORD;
const TEMP_PASS = process.env.E2E_STAFF_TEMP_PASSWORD;
const EXPECTED_ROLE = process.env.E2E_STAFF_ROLE;

const missing = [];
if (!USER) missing.push('E2E_STAFF_USERNAME');
if (!PASS) missing.push('E2E_STAFF_PASSWORD');
if (missing.length) {
  console.error(
    '\n  ' + missing.join(', ') + ' is not set, so the staff checks cannot run.\n' +
    '  Create a throwaway per-person account with scripts/add-staff.js, set its own\n' +
    '  password, then set these variables in your own CMD window and run again:\n\n' +
    '    set E2E_STAFF_USERNAME=<username>\n' +
    '    set E2E_STAFF_PASSWORD=<password>\n' +
    "    node scripts/e2e.js\n\n" +
    '  The values are never echoed, so they cannot leak into a log or transcript.\n'
  );
  process.exit(1);
}

/*
 * The menu file, resolved exactly as the server resolves it: DATA_DIR/menu.json
 * when it exists, otherwise the shipped data/menu.json. A throwaway folder that
 * holds only config.json is a supported setup - menu.json is shipped with the
 * application and is not venue-writable state - so the run must not die with a
 * stack trace because it looked in one place only.
 */
const MENU_PATH = dataFile('menu.json');
if (!existsSync(MENU_PATH)) {
  console.error(
    '\n  No menu.json was found, so the menu checks cannot run.\n\n' +
    `  Looked in ${join(DATA_DIR, 'menu.json')} and in the shipped\n` +
    '  data/menu.json - the same two places the server reads. Neither file is\n' +
    '  there.\n\n' +
    '  Copy the shipped menu into the data folder, or run from a complete\n' +
    '  checkout:\n\n' +
    '    copy /Y data\\menu.json "%DATA_DIR%\\menu.json"\n'
  );
  process.exit(1);
}

let pass = 0;
let fail = 0;
const failures = [];

/* Items used by the ordering test below, chosen from data/menu.json in group 2
   so the test never hardcodes a dish that the venue may since have removed. */
const orderFixture = { first: null, second: null, soldOut: null };

/*
 * Ids of dishes that are on file nowhere: retired, which means the row survives
 * so order history can still name them, but the dish is off the menu. Read from
 * the database so this test does not depend on any particular menu having
 * existed here before. Empty if there is nothing retired, and the checks that
 * use it are simply skipped.
 */
const RETIRED_IDS = (() => {
  try {
    const db = new DatabaseSync(join(DATA_DIR, 'orders.db'), { readOnly: true });
    const rows = db.prepare('SELECT id FROM MENU_ITEMS WHERE retired = 1 ORDER BY id').all();
    db.close();
    return rows.map((r) => r.id);
  } catch {
    return [];
  }
})();

/* Which dishes the floor has marked sold out, independent of the file.
   Read from the database so the availability contract below can account for
   the floor state rather than assuming the file and the API always agree. */
const SOLD_OUT_IDS = (() => {
  try {
    const db = new DatabaseSync(join(DATA_DIR, 'orders.db'), { readOnly: true });
    const rows = db.prepare('SELECT id FROM MENU_ITEMS WHERE sold_out = 1 AND retired = 0 ORDER BY id').all();
    db.close();
    return new Set(rows.map((r) => r.id));
  } catch {
    return new Set();
  }
})();

/* Which languages the switcher actually offers. */
function cfg_offer() {
  const c = JSON.parse(readFileSync(join(DATA_DIR, 'config.json'), 'utf8'));
  return (c.copy?.languages ?? []).filter((l) => l.visible !== false).map((l) => l.code);
}

/*
 * Emoji. They were removed because they render per device: the Ethiopian flag
 * is two regional indicators, and Windows has no flag glyphs, so it drew the
 * letters "ET". A guest on a laptop and a guest on a phone saw different
 * section names.
 */
const EMOJI_G = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{1F1E6}-\u{1F1FF}]/gu;
const EMOJI = new RegExp(EMOJI_G.source, 'u');

/* An external host in a served page. Nothing may leave the venue's own server. */
const EXTERNAL = /(?:src|href)\s*=\s*["']https?:\/\//i;

function check(name, ok, detail = '') {
  if (ok) {
    pass++;
    console.log(`  ok    ${name}`);
  } else {
    fail++;
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  FAIL  ${name}${detail ? `  ${detail}` : ''}`);
  }
}

function group(title) {
  console.log(`\n${title}`);
}

/* ------------------------------------------------------------- helpers */

let cookie = '';
async function call(path, { method = 'GET', body, anonymous = false } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(cookie && !anonymous ? { cookie } : {})
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual'
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, location: res.headers.get('location') };
}

/* ----------------------------------------------------------------- run */

console.log(`\nEnd-to-end against ${BASE}\n${'='.repeat(46)}`);

/*
 * What the venue has on file. Read once here and used by every location check
 * below, so the counts, the ids and the printed address all come from
 * data/config.json: a test that wrote "10 tables and 10 rooms" into itself
 * would pass on a config with 3 tables and 30 rooms, and would fail the day the
 * venue added a private room.
 */
const CONFIG = JSON.parse(readFileSync(join(DATA_DIR, 'config.json'), 'utf8'));
const TABLES = CONFIG.locations?.tables ?? [];
const ROOMS = CONFIG.locations?.rooms ?? [];
const TICKET_PREFIX = String(CONFIG.service?.ticketPrefix ?? '').trim();
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TICKET_REF = new RegExp(`^${escapeRe(TICKET_PREFIX)}-\\d{4}$`);
const LOCATIONS = [
  ...TABLES.map((t) => ({ ...t, kind: 'table' })),
  ...ROOMS.map((r) => ({ ...r, kind: 'room' }))
];
/*
 * The address the codes carry, resolved the same way the server resolves it: the
 * file's value unless QR_BASE_URL overrides it for this run. Honoured here so a
 * server started with an override is checked against that override rather than
 * against a value it is deliberately not using.
 */
const BASE_URL = String(process.env.QR_BASE_URL ?? CONFIG.qr?.baseUrl ?? '').trim();
const ALL_LANGS = ['en', 'am', 'af', 'so'];
const EXAMPLE_PHONE = 'PHONE: [fill in]';
const CLASSIC_CAFE_PHONE = '+251910888786';
const FIXTURE =
  CONFIG.brand?.phone === CLASSIC_CAFE_PHONE ? 'classic-cafe'
    : CONFIG.brand?.phone === EXAMPLE_PHONE ? 'example'
      : 'custom';

/* 1. The QR link. The table number has to arrive in the URL, not be typed. */
group('1. The scanned code carries the location');
{
  const t = await call('/t/T7');
  check('GET /t/T7 redirects', t.status === 302, `got ${t.status}`);
  check('  ...and hands the table to the app', t.location === '/?t=T7', t.location ?? 'no Location');

  const r = await call('/room/201');
  check('GET /room/201 redirects', r.status === 302, `got ${r.status}`);
  check('  ...as a room', r.location === '/?room=201', r.location ?? 'no Location');

  const withLang = await call('/t/T3?lang=am');
  const kept = new URL(withLang.location ?? '', BASE).searchParams;
  check('  ...and keeps any language in the link', kept.get('t') === 'T3' && kept.get('lang') === 'am', withLang.location ?? '');
}

/* 2. Config and menu. */
group('2. Branding and menu come from data');
{
  /*
   * Expectations come from data/menu.json rather than being written into this
   * file. A test that hardcodes "35 items" and "id 101 costs 90" has to be
   * rewritten every time the venue changes its menu, and the day it is not, it
   * is asserting that the test author's memory of the menu is still correct
   * rather than that the code works.
   */
  const data = JSON.parse(readFileSync(MENU_PATH, 'utf8'));
  const expectedItems = data.items.length;
  const expectedSections = data.categories.length;
  const langs = data.categories.flatMap((c) => Object.keys(c.name));
  const offered = cfg_offer();

  const cfg = await call('/api/config');
  const configuredLangs = Object.keys(CONFIG.brand?.name ?? {});
  check('GET /api/config', cfg.status === 200);
  check('  ...carries the configured brand name', cfg.json?.brand?.name?.en === CONFIG.brand?.name?.en, cfg.json?.brand?.name?.en);
  check('  ...in every language on file',
    configuredLangs.length > 0 &&
    configuredLangs.every((l) => cfg.json?.brand?.name?.[l] === CONFIG.brand.name[l]));
  check('  ...carries the palette', typeof cfg.json?.colours?.petrol === 'string');
  check('  ...and the configured UI languages',
    cfg.json?.copy?.languages?.length === (CONFIG.copy?.languages ?? []).length,
    `${cfg.json?.copy?.languages?.length} of ${(CONFIG.copy?.languages ?? []).length}`);
  check('  ...but never the staff list', cfg.json?.staff === undefined);

  const menu = await call('/api/menu');
  check('GET /api/menu', menu.status === 200);
  const items = menu.json?.items ?? [];
  const cats = menu.json?.categories ?? [];

  check('  ...every section from the file is present, in order',
    cats.length === expectedSections && cats.map((c) => c.id).join() === data.categories.map((c) => c.id).join(),
    `${cats.length} of ${expectedSections}`);
  check('  ...every item from the file is present',
    items.length === expectedItems, `${items.length} of ${expectedItems}`);
  check('  ...ids match the file regardless of order',
    [...items.map((i) => i.id)].sort((a, b) => a - b).join() ===
      [...data.items.map((i) => i.id)].sort((a, b) => a - b).join());

  const nameLangs = cfg.json?.copy?.itemNameLanguages ?? ['en'];
  check('  ...every item has a name in each required language',
    items.every((i) => nameLangs.every((l) => typeof i.name?.[l] === 'string' && i.name[l].trim().length)));
  check('  ...prices match the file',
    items.every((i) => i.price === data.items.find((d) => d.id === i.id)?.price));
  check('  ...every item is priced', items.every((i) => Number.isInteger(i.price) && i.price > 0));

  /*
   * Guards a bug this project actually had: a translation row holding name and
   * description got folded into one map, so name.en arrived as an object and the
   * guest list rendered every dish as "[object Object]". Checking that keys exist
   * was not enough; the values have to be strings.
   */
  check('  ...no field has leaked an object',
    items.every((i) => Object.values(i.name).every((v) => typeof v === 'string') &&
      Object.values(i.description ?? {}).every((v) => typeof v === 'string')));
  /*
   * The one description changed in this batch. It names the ingredients the
   * kitchen actually uses, and the wide-card third line is what makes the whole
   * sentence fit; pinning it here keeps the two changes from drifting apart.
   */
  const shawarma = items.find((i) => i.name?.en === 'Beef Shawarma');
  const shawarmaFile = data.items.find((i) => (typeof i.name === 'string' ? i.name : i.name?.en) === 'Beef Shawarma');
  const nonEmpty = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  const shawarmaDesc = nonEmpty(shawarma?.description?.en);
  const shawarmaFileDesc = nonEmpty(shawarmaFile?.description?.en);
  if (FIXTURE === 'example') {
    check('  ...the example fixture Beef Shawarma description is the requested sentence',
      !!shawarma && shawarmaDesc === 'Beef, vegetables and garlic sauce' &&
      shawarmaFileDesc === 'Beef, vegetables and garlic sauce',
      shawarmaDesc ?? 'Beef Shawarma not on the menu');
  } else {
    check('  ...the Beef Shawarma description matches the menu file rather than an invented sentence',
      !!shawarma && shawarmaDesc === shawarmaFileDesc,
      `${shawarmaDesc ?? 'none'} against ${shawarmaFileDesc ?? 'none'}`);
  }
  check('  ...category names are plain strings too',
    cats.every((c) => Object.values(c.name).every((v) => typeof v === 'string')));
  check('  ...no section carries an emoji', cats.every((c) => !('emoji' in c)));
  check('  ...no character anywhere in the menu payload is an emoji',
    !EMOJI.test(JSON.stringify(menu.json)),
    (JSON.stringify(menu.json).match(EMOJI_G) ?? []).join(' '));

  /* A photograph is optional. An item with none is a clean text row, and the
     private shoot list must never reach a guest's browser. */
  check('  ...no item was sent a placeholder to show the guest',
    items.every((i) => !('photoNote' in i)));
  check('  ...the private shoot list is absent from the whole payload',
    !JSON.stringify(menu.json).includes('photoNote'));
  check('  ...photo paths are the ones in the file',
    items.every((i) => (i.image_url ?? null) === (data.items.find((d) => d.id === i.id)?.photo ?? null)));

  /* The menu is live: an item marked unavailable stays listed and is refused.
     Availability on the API is the file's `available` flag AND the floor's
     `sold_out` state folded together (db.readMenu): `available ===
     (file.available !== false) && !soldOut`. The file and the floor are
     independent, so neither alone predicts the API once the floor has marked a
     dish. Verify the folded contract for every listed item instead of assuming
     the file and the API always agree. */
  const soldOut = data.items.filter((i) => i.available === false);
  const byId = new Map(items.map((i) => [i.id, i]));
  let availabilityOk = true;
  let availabilityDetail = '';
  for (const it of data.items) {
    const expected = it.available !== false && !SOLD_OUT_IDS.has(it.id);
    const actual = byId.get(it.id)?.available === true;
    if (expected !== actual) {
      availabilityOk = false;
      availabilityDetail = `${it.id} ${it.name?.en ?? ''}: expected available=${expected}, got ${actual}`;
      break;
    }
  }
  check('  ...each listed item\u2019s availability is the file flag and the floor\u2019s sold-out state folded together',
    availabilityOk, availabilityDetail);

  /*
   * Items for the ordering test, taken from the file so they cannot go stale.
   *
   * This used to ask for a 250-birr dish and a 150-birr dish. It reads like
   * "any two dishes" but it is a second, hidden copy of the menu: on a menu that
   * happens not to contain those two prices, the `??` fallbacks it carried
   * quietly substituted data.items[0] and data.items[1] and the run went on,
   * green, against a fixture the check never described. A menu is edited
   * constantly - this one just went from 161 dishes to 22 - and a test that
   * silently changes what it is testing is worse than one that fails.
   *
   * So it now asks for exactly what the ordering group needs: two distinct
   * dishes the venue is actually selling today. The two prices must differ for
   * the total arithmetic downstream to mean anything, which is asserted rather
   * than assumed.
   */
  const orderable = data.items.filter((i) => i.available !== false);
  orderFixture.first = orderable[0] ?? null;
  orderFixture.second = orderable.find((i) => i.id !== orderFixture.first?.id) ?? null;
  orderFixture.soldOut = soldOut[0] ?? null;

  check('  ...the ordering fixture was found in the file',
    !!orderFixture.first && !!orderFixture.second,
    `${orderFixture.first?.name?.en} + ${orderFixture.second?.name?.en}`);
  check('  ...and its two dishes are priced differently, so the totals below can catch a mix-up',
    orderFixture.first?.price !== orderFixture.second?.price,
    `${orderFixture.first?.price} and ${orderFixture.second?.price}`);
  void offered;

  // The menu footer is drawn from the brand file, so these fields have to exist
  // in every language the guest can switch into.
  const brand = cfg.json.brand;
  const all4 = ALL_LANGS;
  check('  ...the brand has an address in all four languages',
    all4.every((l) => typeof brand.address?.[l] === 'string' && brand.address[l].length));
  check('  ...and kitchen hours in all four languages',
    all4.every((l) => typeof brand.hours?.[l] === 'string' && brand.hours[l].length));
  check('  ...and a hero brief on file for whoever photographs it',
    typeof brand.heroPhoto === 'string' && brand.heroPhoto.length > 60);
  check('  ...or a real hero photograph', brand.heroPhotoSrc === null || typeof brand.heroPhotoSrc === 'string');
  /*
   * There is deliberately no "REPLACE WITH REAL PHOTO" label in any language,
   * and no assertion that one exists: a dish with no photograph is a clean text
   * row and nothing is ever drawn in its place. The check that the placeholder
   * system stays gone is that copy.guest carries no key for it at all, which is
   * why the copy walk in lint-data.js is what holds this line rather than a
   * check here demanding a string nobody should translate again.
   */
  check('  ...and no placeholder label for a missing photograph exists to be shown',
    !('replacePhoto' in (cfg.json.copy?.guest ?? {})));
  /*
   * A language can be fully written and still not be offered to guests. The
   * switcher and the lint policy have to agree, or a guest meets a language the
   * menu has no names in.
   */
  check('  ...a language is offered only if the menu must carry it',
    offered.every((c) => (cfg.json.copy.itemNameLanguages ?? []).includes(c)),
    `offered: ${offered.join(',')}`);
  check('  ...and every required language is actually offered',
    (cfg.json.copy.itemNameLanguages ?? []).every((c) => offered.includes(c)));
  check('  ...languages not offered keep their strings rather than being deleted',
    (cfg.json.copy.languages ?? []).every((l) => typeof l.name === 'string' && l.name.length));
  check('  ...and a secondary-language policy',
    Array.isArray(cfg.json.copy?.secondaryLanguages) && cfg.json.copy.secondaryLanguages.length > 0);
  check('  ...and a language chosen for the printed QR cards',
    'cardLabelLanguage' in (cfg.json.copy ?? {}));
  check('  ...locations carry a display number, so the guest never sees the raw id',
    [...(cfg.json.locations?.tables ?? []), ...(cfg.json.locations?.rooms ?? [])]
      .every((l) => String(l.number ?? '').length > 0 && String(l.id).includes(String(l.number))));

  /* Fixture-specific guarantees, so a Classic Café run proves the real pack
     and an example run proves the example venue without substituting either. */
  if (FIXTURE === 'classic-cafe') {
    check('Classic Café fixture: 20 tables and zero rooms',
      TABLES.length === 20 && ROOMS.length === 0, `${TABLES.length} tables, ${ROOMS.length} rooms`);
    check('Classic Café fixture: 116 menu items in 17 sections',
      expectedItems === 116 && expectedSections === 17, `${expectedItems} items, ${expectedSections} sections`);
    check('Classic Café fixture: English-only item names',
      Array.isArray(CONFIG.copy?.itemNameLanguages) &&
      CONFIG.copy.itemNameLanguages.join() === 'en' &&
      offered.join() === 'en' &&
      data.items.every((i) => Object.keys(i.name ?? {}).join() === 'en'),
      `name languages ${CONFIG.copy?.itemNameLanguages?.join(',')}; offered ${offered.join(',')}`);
    check('Classic Café fixture: actual configured venue contact details reach the API',
      cfg.json?.brand?.phone === CLASSIC_CAFE_PHONE &&
      cfg.json?.brand?.address?.en === CONFIG.brand?.address?.en &&
      cfg.json?.brand?.hours?.en === CONFIG.brand?.hours?.en &&
      cfg.json?.brand?.phone !== EXAMPLE_PHONE,
      `${cfg.json?.brand?.phone} / ${cfg.json?.brand?.address?.en} / ${cfg.json?.brand?.hours?.en}`);
    check('Classic Café fixture: no descriptions were invented',
      data.items.every((i) => !i.description || !Object.values(i.description).some((v) => v)));
  } else if (FIXTURE === 'example') {
    check('example fixture: 10 tables and 10 rooms',
      TABLES.length === 10 && ROOMS.length === 10, `${TABLES.length} tables, ${ROOMS.length} rooms`);
    check('example fixture: 22 menu items in 6 sections',
      expectedItems === 22 && expectedSections === 6, `${expectedItems} items, ${expectedSections} sections`);
    check('example fixture: English and Amharic item names offered',
      CONFIG.copy?.itemNameLanguages?.join() === 'en,am' && offered.join() === 'en,am',
      `${(CONFIG.copy?.itemNameLanguages ?? []).join(',')} / ${offered.join(',')}`);
    check('example fixture: placeholder contact details stay placeholders',
      cfg.json?.brand?.phone === EXAMPLE_PHONE &&
      String(cfg.json?.brand?.address?.en ?? '').includes('[fill in]') &&
      String(cfg.json?.brand?.hours?.en ?? '').includes('[fill in]'));
  }

  /* The integrated guest site's public feed: public menu only, no private data. */
  const publicMenu = await call('/api/public/menu', { anonymous: true });
  const publicJson = publicMenu.json ?? {};
  const publicItems = publicJson.items ?? [];
  const publicItemKeys = ['id', 'slug', 'categoryId', 'name', 'price', 'cardPhotoUrl', 'largePhotoUrl', 'stock'];
  check('GET /api/public/menu serves the guest menu feed', publicMenu.status === 200);
  check('  ...with the configured brand name and hours',
    publicJson.brand?.name === (CONFIG.brand?.name?.en ?? CONFIG.brand?.name) &&
    publicJson.brand?.hours?.open === (CONFIG.brand?.openHours?.open ?? '') &&
    publicJson.brand?.hours?.close === (CONFIG.brand?.openHours?.close ?? ''),
    `${publicJson.brand?.name} ${publicJson.brand?.hours?.open}-${publicJson.brand?.hours?.close}`);
  check('  ...with every fixture menu item and category',
    publicItems.length === expectedItems &&
    (publicJson.categories ?? []).length === expectedSections,
    `${publicItems.length} of ${expectedItems} items, ${(publicJson.categories ?? []).length} of ${expectedSections}`);
  check('  ...each item carrying only the public fields and a valid stock state',
    publicItems.every((i) => Object.keys(i).every((k) => publicItemKeys.includes(k)) &&
      ['available', 'low', 'finished'].includes(i.stock)));
  check('  ...and never any staff, session or private field',
    !/password|password_hash|"staff"|"session"|created_by|customer_|photoNote|soldOut/i.test(publicMenu.text),
    (publicMenu.text.match(/password|password_hash|"staff"|"session"|created_by|customer_|photoNote|soldOut/i) ?? [''])[0]);
}

/* 2b. The locations themselves: 10 tables, 10 rooms, all of them reachable. */
/*
 * Slice 3A: the guest endpoint is off, so the location and ordering checks need
 * a signed-in staff member. Sign in once here and replace a temporary password
 * if the run was given one. Group 6 still checks the wrong and unknown password
 * refusals, and re-establishes the session with the final password.
 */
const earlyPassword = TEMP_PASS || PASS;
const earlyLogin = await call('/api/auth/login', {
  method: 'POST',
  body: { username: USER, password: earlyPassword }
});
check('the run account signs in before the staff order checks', earlyLogin.status === 200, `got ${earlyLogin.status}`);
if (earlyLogin.status !== 200) {
  console.error(
    '\n  The run account could not sign in, so the staff order checks cannot run.\n' +
    '  Check E2E_STAFF_USERNAME and E2E_STAFF_PASSWORD (or the temporary password\n' +
    '  pair) and run again. The values are never echoed.\n'
  );
  process.exit(1);
}
if (TEMP_PASS) {
  check('  ...and the account asks for a new password first',
    earlyLogin.json?.staff?.mustChangePassword === true);
  const changed = await call('/api/auth/change-password', {
    method: 'POST',
    body: { currentPassword: TEMP_PASS, newPassword: PASS }
  });
  check('the temporary password is replaced with the run password',
    changed.status === 200, `got ${changed.status}`);
  check('  ...and the forced change is over',
    changed.json?.staff?.mustChangePassword === false);
} else if (earlyLogin.json?.staff?.mustChangePassword) {
  console.error(
    '\n  This account still has a temporary password, so every board route will\n' +
    '  be refused until it is changed. Set both variables and run again:\n\n' +
    '    set E2E_STAFF_TEMP_PASSWORD=<the temporary password>\n' +
    '    set E2E_STAFF_PASSWORD=<the new password to choose>\n\n' +
    '  The run then replaces it through the API and continues.\n'
  );
  process.exit(1);
}

group('2b. Configured locations, driven by data');
{
  const cfg = (await call('/api/config')).json;
  const served = [...(cfg.locations?.tables ?? []), ...(cfg.locations?.rooms ?? [])];

  if (FIXTURE === 'classic-cafe') {
    check('the Classic Café file has 20 tables and zero rooms',
      TABLES.length === 20 && ROOMS.length === 0, `${TABLES.length} tables, ${ROOMS.length} rooms`);
  } else if (FIXTURE === 'example') {
    check('the example file has 10 tables and 10 rooms',
      TABLES.length === 10 && ROOMS.length === 10, `${TABLES.length} tables, ${ROOMS.length} rooms`);
  } else {
    check('the configured location lists are readable',
      Array.isArray(cfg.locations?.tables) && Array.isArray(cfg.locations?.rooms));
  }
  check('the config endpoint serves every one of them, in file order',
    cfg.locations?.tables?.map((t) => t.id).join() === TABLES.map((t) => t.id).join() &&
    cfg.locations?.rooms?.map((r) => r.id).join() === ROOMS.map((r) => r.id).join());
  check(`  ...so all ${LOCATIONS.length} configured locations are served, not a subset`,
    served.length === LOCATIONS.length, `${served.length} served of ${LOCATIONS.length}`);

  /* No id may appear twice across the two lists. resolveLocation searches tables
     first, so a duplicated id would silently make one room unreachable and
     label it "Table" on the guest header and the board. */
  const ids = LOCATIONS.map((l) => String(l.id));
  const dupes = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
  check('every location id is unique across tables and rooms', dupes.length === 0, dupes.join(', '));

  /* Each one must survive the QR redirect with the kind it was configured as. */
  let redirected = 0;
  for (const loc of LOCATIONS) {
    const res = await call(`/${loc.kind === 'room' ? 'room' : 't'}/${loc.id}`);
    const key = loc.kind === 'room' ? 'room' : 't';
    if (res.status === 302 && res.location === `/?${key}=${loc.id}`) redirected++;
    else check(`  /${key}/${loc.id} redirects`, false, `got ${res.status} ${res.location ?? ''}`);
  }
  check(`every one of the ${LOCATIONS.length} configured locations: /t/<id> and /room/<id> redirect correctly`,
    redirected === LOCATIONS.length, `${redirected} of ${LOCATIONS.length}`);
  if (FIXTURE === 'classic-cafe') {
    for (const id of ['T1', 'T7', 'T20']) {
      const res = await call(`/t/${id}`);
      check(`  ...Classic Café table ${id} redirects to /?t=${id}`,
        res.status === 302 && res.location === `/?t=${id}`, `${res.status} ${res.location ?? ''}`);
    }
  }

  /*
   * Slice 3A: a staff order is table or takeaway only. Every table must resolve
   * as a staff order location; every room must still be served and redirected
   * above, but refused as a staff order location, because rooms are legacy/hotel
   * only in V1.
   */
  let tablesAccepted = 0;
  const tableRefusals = [];
  let roomsRefused = 0;
  const roomRefusals = [];
  for (const loc of LOCATIONS) {
    const res = await call('/api/staff/orders', {
      method: 'POST',
      body: { type: 'table', location: loc.id, items: [] }
    });
    if (loc.kind === 'table') {
      // An empty order for a known table is refused as EMPTY, not BAD_LOCATION.
      if (res.json?.code === 'EMPTY') tablesAccepted++;
      else tableRefusals.push(`${loc.id}:${res.json?.code ?? res.status}`);
    } else if (res.json?.code === 'BAD_LOCATION') {
      roomsRefused++;
    } else {
      roomRefusals.push(`${loc.id}:${res.json?.code ?? res.status}`);
    }
  }
  check(`every one of the ${TABLES.length} configured tables is accepted as a staff order location`,
    tablesAccepted === TABLES.length,
    `${tablesAccepted} of ${TABLES.length}${tableRefusals.length ? ` (${tableRefusals.join(' ')})` : ''}`);
  check(`every one of the ${ROOMS.length} configured rooms is refused as a staff order location, as V1 requires`,
    roomsRefused === ROOMS.length,
    `${roomsRefused} of ${ROOMS.length}${roomRefusals.length ? ` (${roomRefusals.join(' ')})` : ''}`);
}

/* 3. Ordering: guests refused, staff orders accepted, and the guards around both. */
group('3. Ordering');
let orderId = null;
{
  const a = orderFixture.first;
  const b = orderFixture.second;
  const expectedTotal = a.price * 2 + b.price;

  /*
   * Slice 3A. The guest endpoint is off before it reads the body, so a valid
   * cart, an empty one, an unknown table and a room all get the same stable
   * refusal. This is the check that would fail if a page or a hand-made request
   * could still create an order without a staff session.
   */
  const guestCfg = await call('/api/config');
  check('the guest config says customer ordering is off',
    guestCfg.json?.service?.customerOrdering === false,
    String(guestCfg.json?.service?.customerOrdering));
  const guestAttempts = [
    ['a valid guest cart', { location: 'T7', items: [{ menu_item_id: a.id, quantity: 2 }], lang: 'am' }],
    ['an empty guest cart', { location: 'T7', items: [] }],
    ['an unknown table', { location: 'T999', items: [{ menu_item_id: a.id, quantity: 1 }] }],
    ['a room', { location: ROOMS[0]?.id ?? '201', items: [{ menu_item_id: a.id, quantity: 1 }] }]
  ];
  for (const [label, body] of guestAttempts) {
    const refused = await call('/api/orders', { method: 'POST', body });
    check(`${label} is refused with CUSTOMER_ORDERING_OFF`,
      refused.status === 403 && refused.json?.code === 'CUSTOMER_ORDERING_OFF',
      `got ${refused.status} ${refused.json?.code ?? ''}`);
  }

  /* The staff endpoint is now the only way a V1 order is created. */
  const bad = await call('/api/staff/orders', {
    method: 'POST',
    body: { type: 'table', location: 'T999', items: [{ id: a.id, quantity: 1 }] }
  });
  check('staff order: unknown table is refused',
    bad.status === 400 && bad.json?.code === 'BAD_LOCATION', `got ${bad.status}`);

  const empty = await call('/api/staff/orders', {
    method: 'POST',
    body: { type: 'table', location: 'T7', items: [] }
  });
  check('staff order: empty order is refused',
    empty.status === 400 && empty.json?.code === 'EMPTY', `got ${empty.status}`);

  const ghost = await call('/api/staff/orders', {
    method: 'POST',
    body: { type: 'table', location: 'T7', items: [{ id: 999999, quantity: 1 }] }
  });
  check('staff order: an item id that is not on the menu is refused',
    ghost.status >= 400, `got ${ghost.status}`);

  /*
   * A dish taken off the menu keeps its row, so a past order can still name it,
   * which means its id still resolves. It must not be orderable.
   */
  for (const id of RETIRED_IDS.slice(0, 3)) {
    const gone = await call('/api/staff/orders', {
      method: 'POST',
      body: { type: 'table', location: 'T7', items: [{ id, quantity: 1 }] }
    });
    check(`staff order: a dish taken off the menu cannot be ordered (id ${id})`,
      gone.status >= 400, `got ${gone.status}`);
  }

  const so = await call('/api/staff/orders', {
    method: 'POST',
    body: { type: 'table', location: 'T7', items: [{ id: (orderFixture.soldOut ?? a).id, quantity: 1 }] }
  });
  if (orderFixture.soldOut) {
    check(`staff order: an unavailable item is refused (${orderFixture.soldOut.name.en})`,
      so.status === 409 && so.json?.code === 'SOLD_OUT', `got ${so.status}`);
  } else {
    check('staff order: an available item is accepted by the same guard that refuses sold-out ones',
      so.status === 201, `got ${so.status}`);
  }

  const ok = await call('/api/staff/orders', {
    method: 'POST',
    body: {
      type: 'table',
      location: 'T7',
      items: [
        { id: a.id, quantity: 2 },
        { id: b.id, quantity: 1 }
      ],
      note: 'One without sugar, please.'
    }
  });
  check('a real staff order is accepted', ok.status === 201, `got ${ok.status} ${ok.text.slice(0, 80)}`);
  orderId = ok.json?.order?.id;
  check('  ...and gets a readable reference', TICKET_PREFIX !== '' && TICKET_REF.test(orderId ?? ''), orderId);
  check('  ...it knows the table', ok.json?.order?.table_or_room === 'T7');
  check('  ...it starts as new', ok.json?.order?.status === 'new');
  check('  ...it is stamped with the signed-in account',
    ok.json?.order?.created_by === USER, ok.json?.order?.created_by ?? 'no stamp');
  check('  ...and carries no guest language or guest wait',
    ok.json?.order?.guest_language === '' && ok.json?.order?.wait_minutes === 0,
    `${ok.json?.order?.guest_language} / ${ok.json?.order?.wait_minutes}`);
  check('  ...the note is kept', ok.json?.order?.note?.startsWith('One without sugar'));
  check('  ...quantities are right', ok.json?.order?.items?.find((l) => l.menu_item_id === a.id)?.quantity === 2);
  check('  ...the total is right', ok.json?.order?.total === expectedTotal,
    `${ok.json?.order?.total} against ${expectedTotal}`);
  check('  ...item count is right', ok.json?.order?.item_count === 3, `${ok.json?.order?.item_count}`);
  const requiredNameLangs = CONFIG.copy?.itemNameLanguages ?? ['en'];
  check('  ...and it names the dishes in every required menu language',
    requiredNameLangs.length > 0 &&
    ok.json?.order?.items?.every((l) => requiredNameLangs.every((lang) =>
      typeof l.name?.[lang] === 'string' && l.name[lang].trim().length)),
    `languages: ${requiredNameLangs.join(',')}`);
}

/* 4. Nothing leaves the building, and no emoji reach a guest. */
group('4. Served pages are self-contained');
{
  const pages = [
    ['/', 'integrated guest menu'],
    ['/classic-guest', 'legacy guest menu'],
    ['/staff', 'staff board'],
    ['/print', 'QR sheet']
  ];

  for (const [path, label] of pages) {
    const res = await call(path);
    const found = res.text.match(EMOJI_G) ?? [];
    check(`${label} (${path}) is served`, res.status === 200, `got ${res.status}`);
    check(`  ...carries no emoji`, found.length === 0, found.join(' '));
    check(`  ...loads nothing from another host`, !EXTERNAL.test(res.text),
      (res.text.match(EXTERNAL) ?? [''])[0]);
  }

  const cfg = await call('/api/config');
  check('GET /api/config carries no emoji', !EMOJI.test(cfg.text), (cfg.text.match(EMOJI_G) ?? []).join(' '));

  const menu = await call('/api/menu');
  check('GET /api/menu carries no emoji', !EMOJI.test(menu.text), (menu.text.match(EMOJI_G) ?? []).join(' '));

  /* The demo note belongs in the footer, and the dummy phone belongs on file. */
  const c = CONFIG;
  // A plain string, not a language map: it is one word and there is nothing to
  // translate. Either shape would render, so accept the shape that is documented.
  check('  ...the demo note is in the copy', typeof c.copy?.guest?.demoNote === 'string');
  if (FIXTURE === 'example') {
    check('  ...the example phone is an obvious placeholder', c.brand?.phone === EXAMPLE_PHONE, c.brand?.phone);
  } else if (FIXTURE === 'classic-cafe') {
    check('  ...Classic Café carries its actual configured phone number',
      c.brand?.phone === CLASSIC_CAFE_PHONE, String(c.brand?.phone));
  } else {
    check('  ...the configured phone number is present',
      typeof c.brand?.phone === 'string' && c.brand.phone.trim().length > 0);
  }
  check('  ...and no date is claimed anywhere in the brand',
    !/"19\d\d"/.test(JSON.stringify(c.brand)));
  /*
   * No serving path may decide where a printed code points. The sheet is made on
   * one machine and scanned on another, so the address comes from config; if any
   * of these ever falls back to the host serving the browser, the cards become
   * dead the moment they leave the laptop.
   */
  const servedScripts = await Promise.all(
    ['/assets/js/print.js', '/assets/js/guest.js', '/assets/js/staff.js', '/app.js'].map((p) => call(p))
  );
  const offenders = servedScripts
    .map((r, i) => ['print', 'guest', 'staff', 'guest-site app'][i])
    .filter((_, i) => /location\.origin|window\.location\.origin/.test(servedScripts[i].text));
  check('no serving script builds a link from the host it was served from',
    offenders.length === 0, offenders.join(', '));
}

/* 5. The one-page menu. */
group('5. One-page menu contract');
{
  /*
   * Comments out, so an assertion about CODE cannot be failed by PROSE about the
   * code. Declared at the top of the group because the first assertion that needs
   * it is several hundred lines above the one that first wanted it.
   */
  const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*\/\/.*$/gm, '');
  /*
   * These check what can be checked over HTTP: the structure the interaction
   * depends on, and the logic that implements it. The behaviour itself - a guest
   * typing, a chip being tapped - needs a real DOM, and this project ships no
   * headless browser by design, so it was exercised in a browser by hand and the
   * numbers are in the Stage 2B notes rather than asserted here.
   *
   * What is asserted is not cosmetic: a section that loses its anchor id, a
   * search that stops matching prices, or a missing clear button all break the
   * product, and all of them are invisible until this fails.
   */
  const integratedPage = await call('/');
  const integratedJs = await call('/app.js');
  const integratedCss = await call('/styles.css');
  const snapshotJs = await call('/menu-data.js');
  const legacyPage = await call('/classic-guest');
  const guestJs = await call('/assets/js/guest.js');
  const guestCss = await call('/assets/css/guest.css');
  const baseCss = await call('/assets/css/base.css');
  const staffJs = await call('/assets/js/staff.js');
  const printJs = await call('/assets/js/print.js');
  const staffPage = await call('/staff');
  const printPage = await call('/print');
  const guestCfg = (await call('/api/config')).json;

  /* ============================================================
   * 5a. The integrated guest menu at / (public/guest-site).
   * ============================================================ */
  const liftApp = (name, closure = {}) => {
    const body = integratedJs.text.match(
      new RegExp(`function ${name}\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n  \\}`)
    )?.[0];
    if (!body) return null;
    const names = Object.keys(closure);
    return new Function(...names, `return (${body})`)(...names.map((n) => closure[n]));
  };
  const extractConstObject = (name) => {
    const match = integratedJs.text.match(
      new RegExp(`var ${name} = \\{[\\s\\S]*?\\n  \\};`)
    )?.[0];
    if (!match) return null;
    try { return new Function(`${match}\nreturn ${name};`)(); } catch { return null; }
  };
  const BUILT = new Function(`${snapshotJs.text}\nreturn menuData;`)();

  check('the integrated guest menu is served at /', integratedPage.status === 200);
  check('  ...from the built guest-site files',
    ['/styles.css', '/app.js', '/menu-data.js'].every((p) => p === '/app.js'
      ? integratedJs.status === 200 : p === '/styles.css' ? integratedCss.status === 200 : snapshotJs.status === 200));
  check('  ...in API mode, carrying the menu-source meta tag',
    /<meta name="menu-source" content="api">/.test(integratedPage.text));
  check('  ...and it is not the legacy guest shell',
    !integratedPage.text.includes('id="startBtn"') &&
    !integratedPage.text.includes('class="welcome"') &&
    integratedPage.text.includes('id="menuGrid"'));

  check('the built snapshot has 116 menu items', snapshotJs.status === 200 &&
    BUILT.itemCount === 116 && BUILT.items.length === 116,
    `${BUILT.items?.length} items`);
  check('  ...with 107 mapped photos and nine legitimate no-photo placeholders',
    BUILT.imageCount === 107 &&
    BUILT.items.filter((i) => i.image).length === 107 &&
    BUILT.items.filter((i) => !i.image).length === 9,
    `${BUILT.items.filter((i) => i.image).length} photos, ${BUILT.items.filter((i) => !i.image).length} no-photo`);
  check('  ...and no staff or private fields in the snapshot',
    !/password|password_hash|"staff"|photoNote|soldOut|session/i.test(snapshotJs.text));
  if (FIXTURE === 'classic-cafe') {
    check('Classic Café fixture: the built guest menu carries the configured venue phone',
      BUILT.config?.phone === CONFIG.brand?.phone && BUILT.config?.phone === CLASSIC_CAFE_PHONE,
      `${BUILT.config?.phone ?? 'missing'} against ${CONFIG.brand?.phone ?? 'missing'}`);
  }

  /* Menu-only guidance and ordering off. */
  const orderCopy = extractConstObject('ORDERING_OFF_COPY');
  const orderingCfg = (await call('/api/config')).json;
  check('the integrated guest menu shows the menu-only ordering guidance',
    /<p[^>]*id="menuOnlyNote"[^>]*role="note"[^>]*>Menu only — please order with staff\.<\/p>/.test(integratedPage.text) ||
    (integratedPage.text.includes('id="menuOnlyNote"') && integratedPage.text.includes('Menu only — please order with staff.')),
    'the note element and exact wording are served');
  check('  ...from one English constants block, matching the legacy Slice 3A copy',
    orderCopy?.note === 'Menu only — please order with staff.' &&
    /els\.menuOnlyNote\.textContent\s*=\s*ORDERING_OFF_COPY\.note/.test(integratedJs.text));
  check('  ...styled as a visible, accessible note rather than a button',
    /\.menu-only-note\s*\{[^}]*background:\s*var\(--surface\)/.test(integratedCss.text) &&
    /\.menu-only-note\s*\{[^}]*color:\s*var\(--text\)/.test(integratedCss.text) &&
    !/\.menu-only-note\s*\{[^}]*cursor:\s*pointer/.test(integratedCss.text) &&
    !/<button[^>]*menuOnlyNote/.test(integratedPage.text));
  check('  ...with no cart, add or send control on the integrated guest page',
    !/orderbar|sendBtn|addBtn|submitOrder|\/api\/orders/i.test(integratedPage.text + '\n' + integratedJs.text));
  check('  ...and customer ordering is off in config and refused at the API',
    orderingCfg?.service?.customerOrdering === false);
  const guestOrderAttempt = await call('/api/orders', {
    method: 'POST',
    anonymous: true,
    body: { location: TABLES[0]?.id ?? 'T7', items: [{ menu_item_id: orderFixture.first?.id, quantity: 1 }] }
  });
  check('  ...direct POST /api/orders is refused with CUSTOMER_ORDERING_OFF',
    guestOrderAttempt.status === 403 && guestOrderAttempt.json?.code === 'CUSTOMER_ORDERING_OFF',
    `got ${guestOrderAttempt.status} ${guestOrderAttempt.json?.code ?? ''}`);

  /* Location validation, table/room banner, and the unknown-code screen. */
  const reqFrom = liftApp('locationRequestFromSearch');
  const findConfigured = liftApp('findConfiguredLocation');
  const labelLoc = liftApp('locationLabel');
  const resolveLoc = liftApp('resolveLocationRequest', {
    findConfiguredLocation: findConfigured,
    locationLabel: labelLoc
  });
  const locCopy = extractConstObject('LOCATION_COPY');
  const configuredLocations = { tables: TABLES, rooms: ROOMS };
  check('the integrated guest menu validates codes against /api/config locations',
    !!reqFrom && !!resolveLoc && !!findConfigured &&
    integratedJs.text.includes("fetch('/api/config'") &&
    integratedJs.text.includes('apiConfig.locations') &&
    /findConfiguredLocation\(configured, request\.kind, request\.id\)/.test(integratedJs.text));
  check('  ...and never invents a table/room from a regex alone',
    !/tableLabelFromSearch/.test(integratedJs.text) &&
    !/\^\(\[TR\]\)/.test(integratedJs.text));
  check('  ...with no table parameter the menu is left normal',
    resolveLoc(reqFrom(''), configuredLocations)?.status === 'none' &&
    resolveLoc(reqFrom('?t='), configuredLocations)?.status === 'none');
  let validTables = 0;
  for (const t of TABLES) {
    const got = resolveLoc(reqFrom(`?t=${encodeURIComponent(t.id)}`), configuredLocations);
    if (got?.status === 'valid' && got.kind === 'table' && got.id === String(t.id) &&
      got.label === (t.label ?? `Table ${t.number ?? t.id}`)) validTables++;
  }
  check(`every configured table in the fixture resolves to its banner (${TABLES.length})`,
    validTables === TABLES.length, `${validTables} of ${TABLES.length}`);
  let validRooms = 0;
  for (const r of ROOMS) {
    const got = resolveLoc(reqFrom(`?room=${encodeURIComponent(r.id)}`), configuredLocations);
    if (got?.status === 'valid' && got.kind === 'room' && got.id === String(r.id) &&
      got.label === (r.label ?? `Room ${r.number ?? r.id}`)) validRooms++;
  }
  check(`every configured room in the fixture resolves to its banner (${ROOMS.length})`,
    validRooms === ROOMS.length, `${validRooms} of ${ROOMS.length}`);
  for (const id of ['T1', 'T7', 'T20']) {
    const table = TABLES.find((t) => String(t.id).toLowerCase() === id.toLowerCase());
    const got = resolveLoc(reqFrom(`?t=${id}`), configuredLocations);
    if (table) {
      check(`configured table ?t=${id} displays its configured banner`,
        got?.status === 'valid' && got.kind === 'table' &&
        got.label === (table.label ?? `Table ${table.number ?? table.id}`),
        got?.label ?? 'no label');
    } else {
      check(`unconfigured table ?t=${id} is rejected rather than shown as valid`,
        got?.status === 'unknown' && got.kind === 'table', got?.status ?? 'no result');
    }
  }
  const unknownTable = resolveLoc(reqFrom('?t=T999'), configuredLocations);
  check('an unknown table code T999 is rejected', unknownTable?.status === 'unknown' && unknownTable.kind === 'table');
  const unknownRoom = resolveLoc(reqFrom('?room=UNKNOWN-ROOM-999'), configuredLocations);
  check('an unknown room code is rejected', unknownRoom?.status === 'unknown' && unknownRoom.kind === 'room');
  if (FIXTURE === 'classic-cafe') {
    const classicRoom = resolveLoc(reqFrom('?room=201'), configuredLocations);
    check('Classic Café has zero rooms, so ?room=201 is rejected',
      classicRoom?.status === 'unknown' && classicRoom.kind === 'room');
  }
  const malformedCode = resolveLoc(reqFrom('?t=T7-INVALID'), configuredLocations);
  check('a malformed table code is rejected', malformedCode?.status === 'unknown' && malformedCode.kind === 'table');
  const noConfigCode = resolveLoc(reqFrom(`?t=${encodeURIComponent(TABLES[0]?.id ?? 'T1')}`), null);
  check('a code is never treated as valid when configuration is unavailable',
    noConfigCode?.status === 'unavailable' && noConfigCode.kind === 'table');

  check('the table banner is a status region, hidden until a code validates',
    /<div class="table-banner" id="tableBanner" role="status" aria-live="polite" hidden>/.test(integratedPage.text) &&
    /banner\.textContent = LOCATION_COPY\.bannerPrefix \+ result\.label/.test(integratedJs.text) &&
    locCopy?.bannerPrefix === 'You are at ');

  const makeRootStub = () => {
    const classes = new Set();
    return {
      classes,
      attrs: {},
      classList: {
        add: (n) => classes.add(n),
        remove: (n) => classes.delete(n),
        contains: (n) => classes.has(n),
        toggle: (n, on) => { if (on) classes.add(n); else classes.delete(n); return !!on; }
      },
      setAttribute(k, v) { this.attrs[k] = v; }
    };
  };
  const makeBannerEls = () => ({
    tableBanner: { textContent: '', hidden: true },
    unknownCode: { hidden: true },
    unknownCodeTitle: { textContent: '' },
    unknownCodeBody: { textContent: '' }
  });
  const copyTextFn = liftApp('copyText');
  const testApplyLocation = (search, configured, config) => {
    const root = makeRootStub();
    const elsStub = makeBannerEls();
    const locStub = { search };
    const fn = liftApp('applyLocation', {
      ROOT: root,
      els: elsStub,
      location: locStub,
      LOCATION_COPY: locCopy,
      copyText: copyTextFn,
      resolveLocationRequest: resolveLoc,
      locationRequestFromSearch: reqFrom
    });
    if (!fn) return null;
    const result = fn(configured, config);
    return { result, root, els: elsStub };
  };
  if (TABLES[0]) {
    const good = testApplyLocation(`?t=${encodeURIComponent(TABLES[0].id)}`, configuredLocations, CONFIG);
    check('applyLocation shows the configured table banner for a valid code',
      good?.result?.status === 'valid' &&
      good.els.tableBanner.hidden === false &&
      good.els.tableBanner.textContent === `${locCopy?.bannerPrefix ?? ''}${TABLES[0].label ?? `Table ${TABLES[0].number ?? TABLES[0].id}`}` &&
      !good.root.classes.has('location-unknown') &&
      good.els.unknownCode.hidden === true,
      good?.els.tableBanner.textContent ?? 'no banner');
  }
  const badT999 = testApplyLocation('?t=T999', configuredLocations, CONFIG);
  check('applyLocation shows the unknown-code state for T999 and hides the menu banner',
    badT999?.result?.status === 'unknown' &&
    badT999.els.tableBanner.hidden === true &&
    badT999.els.tableBanner.textContent === '' &&
    badT999.root.classes.has('location-unknown') &&
    badT999.els.unknownCode.hidden === false &&
    badT999.els.unknownCodeTitle.textContent.length > 0 &&
    badT999.els.unknownCodeBody.textContent.length > 0);
  const badRoom = testApplyLocation('?room=UNKNOWN-ROOM-999', configuredLocations, CONFIG);
  check('applyLocation shows the unknown-code state for an unknown room',
    badRoom?.result?.status === 'unknown' &&
    badRoom.result.kind === 'room' &&
    badRoom.root.classes.has('location-unknown') &&
    badRoom.els.unknownCode.hidden === false);
  const noLocation = testApplyLocation('', null, CONFIG);
  check('applyLocation keeps the menu usable with no code and unavailable config',
    noLocation?.result?.status === 'none' &&
    noLocation.els.tableBanner.hidden === true &&
    noLocation.els.unknownCode.hidden === true &&
    !noLocation.root.classes.has('location-unknown'));
  const unverifiable = testApplyLocation(`?t=${encodeURIComponent(TABLES[0]?.id ?? 'T1')}`, null, CONFIG);
  check('applyLocation refuses to show a table when config is unavailable',
    unverifiable?.result?.status === 'unavailable' &&
    unverifiable.root.classes.has('location-unknown') &&
    unverifiable.els.tableBanner.hidden === true &&
    unverifiable.els.unknownCode.hidden === false &&
    unverifiable.els.unknownCodeTitle.textContent === locCopy?.unavailableTitle,
    unverifiable?.els.unknownCodeTitle.textContent ?? 'no title');

  check('the unknown-code screen is on the page and hidden until needed',
    /<section class="unknown-code" id="unknownCode" hidden/.test(integratedPage.text) &&
    integratedPage.text.includes('id="unknownCodeTitle"') &&
    integratedPage.text.includes('id="unknownCodeBody"'));
  check('  ...and the menu sections are hidden while it is shown',
    /\.location-unknown \.hero/.test(integratedCss.text) &&
    /\.location-unknown \.menu\b/.test(integratedCss.text) &&
    /\.location-unknown \.footer/.test(integratedCss.text));
  const unknownMarkup = integratedPage.text.match(/<section class="unknown-code"[\s\S]*?<\/section>/)?.[0] ?? '';
  check('  ...without any staff route or private link in the unknown-code screen',
    unknownMarkup.length > 0 &&
    !/\/staff\b|\/print\b|\/api\/|password|href\s*=/i.test(unknownMarkup));
  check('  ...and it reuses the configured venue copy keys',
    integratedJs.text.includes('locationUnknownTitle') &&
    integratedJs.text.includes('locationUnknownRoomTitle') &&
    integratedJs.text.includes('locationUnknownBody'));

  /* Search, categories, photos and stock states. */
  check('the integrated menu has search, clear, count, category chips and menu grid',
    ['searchInput', 'searchClear', 'searchCount', 'menuGrid'].every((id) => integratedPage.text.includes(`id="${id}"`)) &&
    integratedPage.text.includes('class="chip-wrap"'));
  check('search filters by item name and updates the result count',
    /function renderSearch\(term\)/.test(integratedJs.text) &&
    /data\.items\.filter/.test(integratedJs.text) &&
    /re\.test\(it\.name\)/.test(integratedJs.text) &&
    /searchCount\.textContent/.test(integratedJs.text));
  check('  ...and clearing restores the full menu',
    /searchInput\.addEventListener\('input'/.test(integratedJs.text) &&
    /clearSearchState\(\)/.test(integratedJs.text) &&
    /renderAll\(\)/.test(integratedJs.text));
  check('category chips are built from the menu categories with tab roles',
    /function buildChips\(\)/.test(integratedJs.text) &&
    /data\.categories\.forEach/.test(integratedJs.text) &&
    /role="tab"/.test(integratedJs.text) &&
    /aria-selected/.test(integratedJs.text) &&
    /data-cat=/.test(integratedJs.text));
  check('  ...we show one category at a time and All restores everything',
    /if \(cat\) renderMenu\(cat\);/.test(integratedJs.text) &&
    /else renderAll\(\);/.test(integratedJs.text) &&
    /if \(filterCat && cat !== filterCat\) return;/.test(integratedJs.text));
  check('a photographed dish uses a lazy card image and a no-photo dish uses a text row',
    /function makeItemCard/.test(integratedJs.text) &&
    /function makeTextRow/.test(integratedJs.text) &&
    /card-media/.test(integratedJs.text) &&
    /builtItem && builtItem\.image/.test(integratedJs.text) &&
    /if \(it\.image\)/.test(integratedJs.text));
  const stockStateFn = liftApp('stockState');
  const stockTagFn = liftApp('stockTag', { stockState: stockStateFn });
  check('stock states render the Running low and Finished today badges',
    !!stockStateFn && !!stockTagFn &&
    stockStateFn({ stock: 'low' }) === 'low' &&
    stockStateFn({ stock: 'finished' }) === 'finished' &&
    stockTagFn({ stock: 'low' }).includes('stock-low') &&
    stockTagFn({ stock: 'low' }).includes('Running low') &&
    stockTagFn({ stock: 'finished' }).includes('stock-finished') &&
    stockTagFn({ stock: 'finished' }).includes('Finished today') &&
    stockTagFn({ stock: 'available' }) === '');
  check('  ...with themed badge rules in the integrated stylesheet',
    /\.stock-badge\.stock-low/.test(integratedCss.text) &&
    /\.stock-badge\.stock-finished/.test(integratedCss.text));

  /* Theme toggle: inline SVG icons, real classes and aria-pressed state. */
  const toggleTag = integratedPage.text.match(/<button[^>]*id="themeToggle"[^>]*>/)?.[0] ?? '';
  check('the theme toggle is a real button with accessible labels and inline SVG icons',
    toggleTag.includes('type="button"') &&
    toggleTag.includes('aria-label="Switch theme"') &&
    toggleTag.includes('aria-pressed="false"') &&
    integratedPage.text.includes('theme-icon-moon') &&
    integratedPage.text.includes('theme-icon-sun') &&
    /<svg[^>]*theme-icon-moon/.test(integratedPage.text) &&
    !EMOJI.test(integratedPage.text) && !EMOJI.test(integratedJs.text) && !EMOJI.test(integratedCss.text));
  let themeWorks = false;
  try {
    const rootStub = makeRootStub();
    const toggleStub = { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
    let stored = null;
    const applyTheme = liftApp('applyTheme', {
      ROOT: rootStub,
      els: { themeToggle: toggleStub },
      THEME_KEY: 'cc-theme',
      localStorage: { setItem(k, v) { if (k === 'cc-theme') stored = v; } }
    });
    applyTheme(true);
    const darkOk = rootStub.classes.has('dark') && !rootStub.classes.has('light') &&
      rootStub.attrs['data-theme'] === 'dark' &&
      toggleStub.attrs['aria-pressed'] === 'true' && stored === 'dark';
    applyTheme(false);
    const lightOk = rootStub.classes.has('light') && !rootStub.classes.has('dark') &&
      rootStub.attrs['data-theme'] === 'light' &&
      toggleStub.attrs['aria-pressed'] === 'false' && stored === 'light';
    themeWorks = darkOk && lightOk;
  } catch { /* reported below */ }
  check('the theme toggle flips dark/light classes, data-theme, aria-pressed and localStorage',
    themeWorks);
  check('  ...and its click handler flips the current theme',
    /els\.themeToggle\.addEventListener\('click',[\s\S]{0,140}ROOT\.classList\.contains\('light'\)[\s\S]{0,60}applyTheme\(dark\)/.test(integratedJs.text));
  check('  ...with the icon swap driven by CSS in both themes',
    /\.theme-toggle\s+\.theme-icon-sun\s*\{\s*display:\s*none;?\s*\}/.test(integratedCss.text) &&
    /\.dark\s+\.theme-toggle\s+\.theme-icon-sun\s*\{\s*display:\s*block;?\s*\}/.test(integratedCss.text) &&
    /\.dark\s+\.theme-toggle\s+\.theme-icon-moon\s*\{\s*display:\s*none;?\s*\}/.test(integratedCss.text));

  /* Touch targets, keyboard focus and responsive breakpoints. */
  check('back-to-top is at least 44x44 CSS pixels',
    /\.back-to-top\s*\{[^}]*width:\s*44px/.test(integratedCss.text) &&
    /\.back-to-top\s*\{[^}]*height:\s*44px/.test(integratedCss.text));
  check('the brand link is at least 44px high',
    /\.brand\s*\{[^}]*min-height:\s*44px/.test(integratedCss.text));
  check('keyboard focus rings exist for the brand, cards, theme toggle and back-to-top',
    /\.brand:focus-visible/.test(integratedCss.text) &&
    /\.menu-card:focus-visible/.test(integratedCss.text) &&
    /\.theme-toggle:focus-visible/.test(integratedCss.text) &&
    /\.back-to-top:focus-visible/.test(integratedCss.text));
  check('the bottom sheet closes with Escape and returns focus to its trigger',
    /e\.key === 'Escape'/.test(integratedJs.text) &&
    /sheetTrigger/.test(integratedJs.text));
  check('the integrated menu has 2, 3 and 4 column layouts for 390, 768 and 1366 widths',
    /\.menu-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/.test(integratedCss.text) &&
    /@media \(min-width: 640px\)\s*\{\s*\.menu-grid\s*\{[^}]*repeat\(3,\s*minmax\(0,\s*1fr\)\)/.test(integratedCss.text) &&
    /@media \(min-width: 1024px\)\s*\{\s*\.menu-grid\s*\{[^}]*repeat\(4,\s*minmax\(0,\s*1fr\)\)/.test(integratedCss.text));
  check('  ...with mobile-first gutters and no horizontal page overflow',
    /body\s*\{[^}]*overflow-x:\s*hidden/.test(integratedCss.text) &&
    /\.menu\s*\{[^}]*max-width:\s*1100px/.test(integratedCss.text) &&
    /\.menu\s*\{[^}]*padding:\s*0 16px 110px/.test(integratedCss.text));

  /* API failure and built snapshot fallback. */
  const clonePlainFn = liftApp('clonePlain');
  const copyBuiltFn = liftApp('copyBuiltForFallback', {
    BUILT_SNAPSHOT: BUILT,
    clonePlain: clonePlainFn
  });
  let fallback = null;
  try { fallback = copyBuiltFn?.(); } catch { /* reported below */ }
  check('the built snapshot fallback keeps the menu and strips stale stock badges',
    !!fallback && fallback.items?.length === 116 &&
    fallback.items.every((it) => !('stock' in it) && it.status === 'available') &&
    fallback.config?.name === BUILT.config?.name,
    fallback ? `${fallback.items?.length} items` : 'fallback function not lifted');
  const fallbackStub = { items: [{ name: 'fallback' }] };
  const resolveMenuFn = liftApp('resolveMenuData', {
    mapApiToMenuData: () => ({ items: [{ name: 'api' }] }),
    copyBuiltForFallback: () => fallbackStub
  });
  check('the menu uses the fallback snapshot when the API fails or returns invalid data',
    !!resolveMenuFn &&
    resolveMenuFn(null, BUILT) === fallbackStub &&
    resolveMenuFn({ items: [], categories: [] }, BUILT)?.items?.[0]?.name === 'api' &&
    /function fetchApiMenu\(\)/.test(integratedJs.text) &&
    /finish\(false, null\)/.test(integratedJs.text) &&
    /setTimeout\(function\(\)\{[\s\S]{0,80}finish\(false, null\)/.test(integratedJs.text));
  check('  ...and the offline path never trusts a code just because the snapshot loaded',
    /applyLocation\(null, BUILT_SNAPSHOT && BUILT_SNAPSHOT\.config\)/.test(integratedJs.text) &&
    noConfigCode?.status === 'unavailable');

  /* ============================================================
   * 5b. The legacy guest route /classic-guest (rollback page).
   * ============================================================ */
  const page = legacyPage;
  check('the legacy guest page is served at /classic-guest', page.status === 200);
  check('  ...as one document, not a landing screen',
    page.text.includes('id="startBtn"') === false);
  check('  ...and it is the legacy welcome header, not the integrated shell',
    page.text.includes('class="welcome"') === true &&
    page.text.includes('id="whereName"') === true &&
    !page.text.includes('id="menuGrid"'));

  for (const [id, what] of [
    ['search', 'a search box'],
    ['searchClear', 'a clear button'],
    ['resultCount', 'a result count'],
    ['tiles', 'the category tiles'],
    ['nothing', 'the empty-results message'],
    ['orderbar', 'the order bar']
  ]) {
    check(`  ...legacy ${what} is present`, page.text.includes(`id="${id}"`));
  }

  /* The tile container is in the static page; the tiles themselves are built by
     renderTiles() after boot, so they are not in index.html's markup. */
  check('the legacy guest page holds the category tile container',
    page.text.includes('id="tiles"'));
  check('renderTiles() builds real buttons',
    guestJs.text.includes("document.createElement('button')"));
  check('each button is a plain button, not a link or a div',
    guestJs.text.includes("tile.type = 'button'"));
  check('each button carries its category identifier',
    guestJs.text.includes("tile.dataset.cat = cat.id"));
  check('the buttons are appended into the tile container',
    guestJs.text.includes('tiles.append(tile)'));
  check('tapping a tile scrolls to its own section',
    guestJs.text.includes("scrollToSection(cat.id)"));

  /* Search: matches names in every language and the price, hides a section with
     nothing in it, and never leaves a bare heading behind. */
  check('search matches on the price, not just the name',
    /digits\s*=|haystack/.test(guestJs.text) && guestJs.text.includes('String(item.price)'));
  check('search includes every name the menu carries',
    guestJs.text.includes('Object.values(item.name'));
  check('a section with no matching item is hidden outright',
    guestJs.text.includes('section.hidden = inSection === 0'));
  check('a row that does not match is hidden too',
    guestJs.text.includes('li.hidden = !hit'));
  check('the empty state uses the exact requested wording',
    guestCfg.copy?.guest?.nothingFound?.en === 'Nothing found. Ask your waiter.');

  /* Category navigation: the image tiles row is the single category-navigation
     system, built from the same category list, and the sticky offset is applied
     so a tap cannot land a heading behind the bar. */
  const cats = (await call('/api/menu')).json?.categories ?? [];
  check('every section is given an anchor id built from its own id',
    guestJs.text.includes('id="sec-') && guestJs.text.includes('data-section='));
  check('the category tiles are built from the menu category list (the nullish fallback is allowed)',
    /for\s*\(const\s+cat\s+of\s+menu\.categories\s*(\?\?\s*\[\])?\s*\)/.test(guestJs.text));
  check('tapping a category scrolls to its section', guestJs.text.includes('scrollIntoView'));
  check('  ...with smooth behaviour', /scrollIntoView\(\{[^}]*behavior:\s*'smooth'/.test(guestJs.text));
  check('sections reserve room for the sticky bar, so a tap cannot hide a heading',
    guestCss.text.includes('scroll-margin-top') && guestCss.text.includes('--tools-h'));
  check('the bar measures its own height rather than assuming one',
    guestJs.text.includes('--tools-h'));
  check('the spy tracks the section at the bar', guestJs.text.includes('spyUpdate'));
  /*
   * The active chip must be brought into view by moving the rail's own
  /*
   * The active tile is highlighted as the guest scrolls, so the single
   * navigation row stays synchronised with the visible section.
   */
  check('the active category tile is highlighted as the guest scrolls',
    guestJs.text.includes('setActiveTile') && guestJs.text.includes('data-active'));
  check('the tiles row scrolls horizontally on narrow phones',
    /\.tiles\s*\{[^}]*overflow-x:\s*auto/.test(guestCss.text));
  check('there is only one category-navigation row (no text pill row)',
    !guestJs.text.includes('rail__chip') && !guestCss.text.includes('.rail') &&
    !guestJs.text.includes('renderRail'));
  check('no dark overlay darkens the category photographs',
    !guestCss.text.includes('tile__strip'));
  void cats;

  /* Look: no emoji, and none of the things a template ships with. */
  const style = baseCss.text + guestCss.text;
  check('no emoji in the stylesheet or the script',
    !EMOJI.test(style) && !EMOJI.test(guestJs.text));
  check('the integrated guest menu uses its shared shadow token and removes it in print',
    /\.menu-card\s*\{[^}]*box-shadow:\s*var\(--shadow\)/.test(integratedCss.text) &&
    /@media print[\s\S]*box-shadow:\s*none/.test(integratedCss.text));
  check('  ...and the legacy guest sheet keeps its own single skin shadow token',
    (guestCss.text.match(/box-shadow\s*:/g) ?? []).length === 1 &&
    guestCss.text.includes('var(--skin-shadow)'));
  /*
   * No gradient on any surface. The category bar used to have an edge fade, but
   * it was deliberately removed: the row scrolls, the photographs stay clear and
   * unobstructed, and the labels sit beneath them. No gradient mask is required
   * or allowed, so any gradient wash anywhere still fails.
   */
  /* The edge mask is gone by design: the row scrolls, the photographs stay
     clear and unobstructed, and the labels sit beneath them in high-contrast
     ink. Nothing here requires a gradient mask. */
  check('no edge mask remains on the category row',
    !/-?(webkit-)?mask-image\s*:/.test(guestCss.text) &&
    !/-?(webkit-)?mask\s*:/.test(guestCss.text));
  check('no gradient is painted as a bar edge fade',
    !/linear-gradient|radial-gradient|conic-gradient/.test(guestCss.text));
  check('category names are legible beneath the photograph',
    /\.tile__label/.test(guestCss.text));
  /*
   * The grid and the card. Both halves of this used to be about ONE column of
   * list rows and neither survives: the grid is two equal columns, and a card is
   * a card rather than a hairline row. What is asserted here is the new shape,
   * not a weaker version of the old one - the claims below are the ones the
   * brief actually makes, and each of them would fail if the layout went back to
   * a single column.
   */
  check('the dishes are a two-column grid of equal columns at every width',
    /\.dishes\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/.test(guestCss.text),
    'exactly two tracks, and no media query anywhere changes them');
  check('  ...with no breakpoint that would give a phone a different number of columns',
    !/@media[^{]*\{[^}]*\.dishes\s*\{[^}]*grid-template-columns/.test(guestCss.text),
    'two columns at 320px and at 1366px, so the phone and the laptop see one menu');
  check('  ...and the gutter between them is 12px, from a named token',
    /--card-gap:\s*12px/.test(guestCss.text) && /\.dishes\s*\{[^}]*gap:\s*var\(--card-gap\)/.test(guestCss.text));
  check('  ...on a page padded by one value, used by the menu and the order bar alike',
    /--gutter:\s*16px/.test(guestCss.text) &&
      /\.menu\s*\{[^}]*padding:[^;]*var\(--gutter\)/.test(guestCss.text) &&
      /\.orderbar\s*\{[^}]*padding:[^;]*var\(--gutter\)/.test(guestCss.text),
    'so the order bar pill lines up with the cards it floats over');
  check('every card has the same 4:3 frame, so cards in a row never differ in height',
    /\.dish__frame,\s*\.hero__frame\s*\{[^}]*aspect-ratio:\s*4\s*\/\s*3/.test(guestCss.text));
  check('  ...and the frame is unconditional - not a class only a photographed dish gets',
    /function dishFrame\(/.test(guestJs.text) &&
      /function dishRow\([\s\S]{0,900}dishFrame\(item, action\)/.test(guestJs.text),
    'dishFrame() is called for every dish, so a card with no photograph is not shorter');
  check('the price lines up in every card, bottom right',
    /\.dish__price\s*\{[^}]*text-align:\s*right/.test(guestCss.text) &&
      /\.dish__price\s*\{[^}]*margin-top:\s*auto/.test(guestCss.text),
    'right-aligned, and pushed to the bottom so prices in a row share one y');
  /*
   * The name clamps at two lines, the Amharic line at one, the description at two.
   *
   * The name's clamp now lives on .dish__open and NOT on .dish__name, and this
   * is the one assertion in the group that had to follow it. A card's name is now
   * the button that opens the dish sheet, and -webkit-line-clamp counts the LINES
   * of the box it is declared on: a box with a child in it has one line that
   * happens to be as tall as the child, so a clamp declared on the heading around
   * the button does nothing at all. Measured on a card 104px wide,
   * "1 Whole Chicken Roasted" rendered three unclipped lines that way - the card
   * quietly grew past its neighbour and the row went ragged, which is the one
   * thing the two-column grid exists to prevent. On the button, whose content IS
   * the text, the clamp counts what it means to count. The claim is unchanged;
   * only the element carrying it moved, so the assertion moved with it and now
   * also pins the box-orient the clamp does nothing without.
   */
  check('the name clamps at two lines, the Amharic line at one, the description at two',
    /\.dish__open\s*\{[^}]*-webkit-line-clamp:\s*2/.test(guestCss.text) &&
      /\.dish__open\s*\{[^}]*-webkit-box-orient:\s*vertical/.test(guestCss.text) &&
      /\.dish__alt\s*\{[^}]*white-space:\s*nowrap/.test(guestCss.text) &&
      /\.dish__desc\s*\{[^}]*-webkit-line-clamp:\s*2/.test(guestCss.text));
  /* The wide card is the odd one out and is a sideways card, not a taller one:
     it has room for one more description line beside its photograph. */
  check('the wide card gets a third line for its description, and only the wide card',
    /\.dish--wide \.dish__desc\s*\{[^}]*-webkit-line-clamp:\s*3/.test(guestCss.text) &&
      /\.dish--wide \.dish__desc\s*\{[^}]*line-clamp:\s*3/.test(guestCss.text),
    'the normal card keeps the two-line clamp asserted above');
  check('the card is divided by its own hairline on every side, not by a shared row rule',
    /\.dish\s*\{[^}]*border:\s*1px solid var\(--line\)/.test(guestCss.text) &&
      /\.dish\s*\{[^}]*border-radius:\s*var\(--card-radius\)/.test(guestCss.text));
  check('the control sits on the photograph corner at 44px, and nothing sits beside the name',
    /\.dish__action\s*\{[^}]*position:\s*absolute/.test(guestCss.text) &&
      /\.hero__action\s*\{[^}]*position:\s*absolute/.test(guestCss.text) &&
      /\.dish__frame \.add,\s*\.hero__frame \.add\s*\{[^}]*width:\s*44px[^}]*height:\s*44px/.test(guestCss.text) &&
      /\.stepper \.step\s*\{[^}]*width:\s*44px[^}]*height:\s*44px/.test(guestCss.text));
  /*
   * The photograph placeholder. This is the one that reversed: it used to assert
   * that a dish with no photograph had NO box reserved for one, which is exactly
   * right for a list row and exactly wrong for a card grid, where the box is what
   * keeps a row of cards one height. The new claim is that the placeholder is the
   * SAME SIZE as a photograph and is drawn by every card - so a card never
   * reserves nothing, and a failed photograph lands on the same card as one that
   * never had a photograph.
   */
  check('a dish with no photograph gets a same-size placeholder panel, not a gap',
    /\.dish--photo \.dish__nophoto\s*\{\s*display:\s*none/.test(guestCss.text) &&
      /function dishFrame\(/.test(guestJs.text) &&
      /NO_PHOTO_MARK/.test(guestJs.text),
    'the mark is in every frame and .dish--photo - the only class that means "has a photograph" - hides it');
  check('  ...and it is the page tint, so it reads as part of the menu rather than as a fault',
    /\.dish__frame,\s*\.hero__frame\s*\{[^}]*background:\s*var\(--chalk-deep\)/.test(guestCss.text) &&
      /\.dish__nophoto\s*\{[^}]*color:\s*var\(--ink-faint\)/.test(guestCss.text));
  check('  ...and it is drawn, not typed, so it is the same shape on every device',
    guestJs.text.includes('<svg class="dish__nophoto"') && guestJs.text.includes('aria-hidden="true"'),
    'one inline svg, the same way the search glass and the rail chevrons are drawn');

  /*
   * A photograph that fails at runtime.
   *
   * lint-data proves a photo path names a real file, but that is the data at the
   * moment it is linted. Afterwards the file can be deleted, and /assets/ is
   * served immutable for a year, so the row would keep a 64px column and a grey
   * block in front of a paying guest. The two halves of that fix are asserted
   * here: that the failure is caught by one delegated handler that survives a
   * re-render, and that when it fires, that one row loses its photograph
   * presentation and lands on exactly the DOM a dish with no photograph has.
   *
   * There is no DOM in this process and this project ships no headless browser
   * by design, so both functions are lifted out of the served file and run
   * against the smallest tree that can express what they touch - closest(),
   * classList and remove(), and nothing else. A photograph is not created and no
   * fixture image is written to disk: the failing element here is a stub, which
   * is what keeps the assertion honest about the thing it is testing, the DOM
   * surgery, rather than about whether an image file decodes.
   *
   * Both functions are lifted verbatim out of the served file, so this asserts
   * the code the browser runs and cannot drift from a copy kept here.
   */
  const lift = (name, closure = {}) => {
    const body = guestJs.text.match(new RegExp(`function ${name}\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n\\}`))?.[0];
    if (!body) return null;
    const names = Object.keys(closure);
    return new Function(...names, `return (${body})`)(...names.map((n) => closure[n]));
  };

  /*
   * The footer rule, run against the geometry that produced the Android report:
   * the visitor had scrolled to the bottom, with Desserts and the footer plainly
   * on screen, and the lit chip still said Drinks.
   *
   * pickSpySection() is lifted verbatim and driven with rectangle stubs, so this
   * asserts the decision the browser makes rather than the presence of a selector.
   * The footer is tested at both edges: 24px of slack means a footer 23px past an
   * edge is visible, 25px is not. The heading test pins the +8px line as inclusive.
   */
  const spyHeadingGap = Number(guestJs.text.match(/const SPY_HEADING_GAP = (\d+)/)?.[1]);
  const spyFooterSlack = Number(guestJs.text.match(/const SPY_FOOTER_SLACK = (\d+)/)?.[1]);
  const pickSpySection = lift('pickSpySection', {
    SPY_HEADING_GAP: spyHeadingGap,
    SPY_FOOTER_SLACK: spyFooterSlack
  });
  const spySection = (id, top) => ({
    dataset: { section: id },
    getBoundingClientRect: () => ({ top })
  });
  const pickSpy = (tops, footerBox, barBottom = 100, viewportHeight = 800) => {
    if (!pickSpySection) return null;
    const sections = tops.map((top, i) => spySection(`s${i}`, top));
    return pickSpySection(sections, footerBox, viewportHeight, barBottom)?.dataset.section ?? null;
  };
  check('a footer in view lights the last section, whatever the headings say',
    spyHeadingGap === 8 && spyFooterSlack === 24 &&
      pickSpy([50, 80, 900], { top: 760, bottom: 900 }) === 's2' &&
      pickSpy([50, 80, 900], { top: 820, bottom: 960 }) === 's2',
    'the 8px heading gap and 24px footer slack are the values under test');
  check('the footer rule uses its rectangle with 24px of tolerance',
    pickSpy([50, 80, 900], { top: 825, bottom: 965 }) === 's1' &&
      pickSpy([50, 80, 900], { top: 700, bottom: -23 }) === 's2' &&
      pickSpy([50, 80, 900], { top: 700, bottom: -25 }) === 's1',
    'visible at 23px outside, not at 25px');
  check('without the footer, the last heading at or above the bar bottom + 8px wins',
    pickSpy([50, 108, 109], null) === 's1' &&
      pickSpy([50, 108.5, 109], null) === 's0',
    '108px is on the line; 108.5px is not');
  const spyBody = stripComments(guestJs.text.match(/function spyUpdate\(\)\s*\{[\s\S]*?\n}/)?.[0] ?? '');
  const pickSpyBody = stripComments(
    guestJs.text.match(/function pickSpySection\([^)]*\)\s*\{[\s\S]*?\n}/)?.[0] ?? ''
  );
  check('the spy compares the footer rectangle, never scrollHeight or innerHeight',
    !!pickSpyBody &&
      /\.menufoot/.test(spyBody) &&
      /getBoundingClientRect\(\)/.test(spyBody) &&
      !/scrollHeight/.test(spyBody) &&
      !/innerHeight/.test(spyBody) &&
      !/scrollHeight/.test(pickSpyBody) &&
      !/innerHeight/.test(pickSpyBody),
    pickSpyBody ? 'footer rect and heading rects only' : 'pickSpySection() not found');
  const applySearchBody = stripComments(
    guestJs.text.match(/function applySearch\(\)\s*\{[\s\S]*?\n}/)?.[0] ?? ''
  );
  const codeOnly = stripComments(guestJs.text);
  check('the spy is recomputed after search, fonts, images and resize',
    /measureTools\(\);[\s\S]{0,160}spyUpdate\(\);/.test(applySearchBody) &&
      /document\.fonts\?\.ready[\s\S]{0,160}refreshSpy/.test(codeOnly) &&
      /addEventListener\('load', refreshSpy\)/.test(codeOnly) &&
      /addEventListener\('load', \(e\)[\s\S]{0,160}IMG[\s\S]{0,100}spyUpdate\(\)/.test(codeOnly) &&
      /addEventListener\('resize'[\s\S]{0,800}startSpy\(\)/.test(codeOnly),
    'search, font, image and resize paths all reach the spy');
  /* escapeHtml is an import in the browser; these two functions close over it. */
  const itemFigure = lift('itemFigure', { escapeHtml: (v) => String(v) });
  const dropBrokenPhoto = lift('dropBrokenPhoto');
  const errorWiring = guestJs.text.match(/addEventListener\('error'[\s\S]{0,120}?true\);/)?.[0] ?? '';

  check('a photograph that fails is caught by a delegated listener, not inline markup',
    errorWiring.length > 0 && !/\sonerror\s*=/.test(guestJs.text),
    errorWiring ? "addEventListener('error', ..., true) - capture phase, so a replaced row still reports"
      : 'no capture-phase error listener found in guest.js');

  if (itemFigure && dropBrokenPhoto) {
    /* The smallest tree that behaves like the three elements involved. */
    const node = (tag, classes = [], parent = null) => {
      const self = {
        tagName: tag.toUpperCase(),
        parent,
        children: [],
        classes: new Set(classes),
        removed: false,
        classList: {
          remove: (...names) => names.forEach((n) => self.classes.delete(n)),
          contains: (n) => self.classes.has(n)
        },
        closest(sel) {
          const parts = sel.split(',').map((s) => s.trim()).filter(Boolean);
          for (let el = self; el; el = el.parent) {
            if (parts.some((p) => p.startsWith('.') && el.classes.has(p.slice(1)))) return el;
          }
          return null;
        },
        remove() {
          self.removed = true;
          const at = self.parent?.children.indexOf(self) ?? -1;
          if (at >= 0) self.parent.children.splice(at, 1);
          self.parent = null;
        }
      };
      return self;
    };

    /* One menu holding the four rows this is about, in the order a guest sees them. */
    const menu = node('ul', ['dishes']);
    const dish = (withPhoto) => {
      const row = node('li', withPhoto ? ['dish', 'dish--photo'] : ['dish'], menu);
      let fig = null;
      let img = null;
      if (withPhoto) {
        fig = node('figure', ['dish__figure'], row);
        row.children.push(fig);
        img = node('img', [], fig);
        fig.children.push(img);
      }
      return { row, fig, img };
    };
    const textOnly = dish(false);
    const working = dish(true);
    const broken = dish(true);
    const neighbour = dish(true);

    check('a dish with no photograph is text-only to begin with',
      textOnly.row.children.length === 0 && !textOnly.row.classList.contains('dish--photo'),
      'no figure, no reserved column');

    const rendered = itemFigure({ image_url: '/assets/photos/lint-self-test-never-v1.webp' });
    check('a photograph that loads still renders exactly as it did',
      rendered.includes('<figure class="dish__figure">') &&
        rendered.includes('alt=""') && rendered.includes('loading="lazy"') &&
        rendered.includes('decoding="async"') &&
        itemFigure({ image_url: null }) === '' && itemFigure({}) === '',
      'unchanged markup, and no photo still emits nothing at all');

    /* The one failure, handled once. */
    dropBrokenPhoto(broken.img);

    check('a photograph that fails is taken out of its row',
      broken.fig.removed === true && broken.row.children.length === 0,
      'the figure is gone, so no broken-image glyph and no grey block');
    check('  ...and the column it reserved is released with it',
      !broken.row.classList.contains('dish--photo'),
      'dish--photo removed, so the row is the no-photo row again');
    check('  ...and the failure stays on the one dish that had it',
      working.row.children.length === 1 && working.row.classList.contains('dish--photo') &&
        neighbour.row.children.length === 1 && neighbour.row.classList.contains('dish--photo') &&
        textOnly.row.children.length === 0,
      'the rows either side of it are untouched');

    /* An img that is not a dish photograph - the logo - must survive this. */
    const brand = node('header', ['brand'], menu);
    const logo = node('img', [], brand);
    dropBrokenPhoto(logo);
    check('  ...and an image that is not a dish photograph is left alone',
      logo.removed === false && brand.children.length === 0,
      'the handler is scoped to .dish__figure and .line__figure');

    /*
     * The review sheet draws its own thumbnail, in a different row class, from a
     * different string of markup. It gets no second handler: the one delegated
     * listener is already above both containers, and it names both figures, so
     * asserting here is what stops either half of that pairing being narrowed
     * later without anyone noticing the other went with it.
     */
    const sheet = node('div', ['reviewLines']);
    const line = node('div', ['line', 'line--photo'], sheet);
    const lineFig = node('figure', ['line__figure'], line);
    line.children.push(lineFig);
    const lineImg = node('img', [], lineFig);
    lineFig.children.push(lineImg);
    dropBrokenPhoto(lineImg);
    check('  ...and the review sheet thumbnail falls back the same way',
      lineFig.removed === true && line.children.length === 0 &&
        !line.classList.contains('line--photo') &&
        guestJs.text.includes("item.image_url\n          ? `<figure class=\"line__figure\">"),
      'the same handler, and the sheet still builds that thumbnail from image_url');
  } else {
    check('the photograph fallback is present in guest.js', false,
      'itemFigure() or dropBrokenPhoto() not found in the served file');
  }

  /*
   * The four card controls that were exercised by phone in this batch, checked
   * against the functions the browser actually runs rather than against a copy.
   */
  const openableName = lift('openableName', {
    state: { i18n: { pick: (name) => name?.en ?? '' } },
    escapeHtml: (value) => String(value)
  });
  const nameButton = openableName?.({ id: 7, name: { en: 'Beef Shawarma' } }) ?? '';
  const dishRowBody = guestJs.text.match(/function dishRow\([^)]*\)\s*\{[\s\S]*?\n}/)?.[0] ?? '';
  check('the dish name is the control that opens its sheet',
    nameButton.includes('class="dish__open"') &&
      nameButton.includes('data-open="7"') &&
      nameButton.includes('Beef Shawarma') &&
      /dishFrame\(item, action\)/.test(dishRowBody) &&
      guestJs.text.includes('<div class="dish__action">${action}</div>'),
    nameButton ? 'the name is a button; the + is drawn in a sibling action box' : 'openableName() not found');
  check('  ...and the + is not inside it, so adding a dish cannot open the sheet',
    !/data-act/.test(nameButton) &&
      /closest\('\[data-open\]'\)/.test(guestJs.text) &&
      /\.dish__action\s*\{[^}]*z-index:\s*1/.test(guestCss.text) &&
      /\.dish__open::after\s*\{[^}]*z-index:\s*0/.test(guestCss.text),
    'the + sits above the name hit area with no [data-open] ancestor');

  /*
   * The odd card out. layoutSection() is lifted whole and run against the
   * smallest tree it touches, so this asserts the visible-card arithmetic rather
   * than the presence of a class name. A hidden card must not count, because a
   * search that turns five dishes into three just moved the odd one.
   */
  const layoutSection = lift('layoutSection');
  const sectionOf = (hidden) => {
    const cards = hidden.map((isHidden) => {
      const card = {
        hidden: isHidden,
        wide: false,
        classList: {
          toggle(name, on) {
            if (name === 'dish--wide') card.wide = on;
          }
        }
      };
      return card;
    });
    return { cards, querySelectorAll: () => cards };
  };
  if (layoutSection) {
    const odd = sectionOf([false, false, false]);
    const fiveWithHidden = sectionOf([false, true, false, true, false]);
    const even = sectionOf([false, false]);
    layoutSection(odd);
    layoutSection(fiveWithHidden);
    layoutSection(even);
    check('an odd section turns only its last visible card into the wide one',
      odd.cards.map((c) => c.wide).join() === 'false,false,true' &&
        fiveWithHidden.cards.map((c) => c.wide).join() === 'false,false,false,false,true' &&
        even.cards.every((c) => !c.wide) &&
        /section\.hidden = inSection === 0;[\s\S]{0,600}layoutSection\(section\)/.test(guestJs.text),
      'hidden cards are skipped, and the layout is recomputed after a search');
  } else {
    check('the odd-card layout is present in guest.js', false, 'layoutSection() not found');
  }

  /* The price is a number then a currency mark, and a padded .00 is not a debt. */
  const symbol = guestCfg.currency?.symbol ?? '';
  const priceWith = (money) => lift('priceLabel', { state: { config: guestCfg, money } });
  const wholePrice = priceWith((n) => `${symbol} ${Math.round(n).toLocaleString('en-US')}`);
  const centPrice = priceWith((n) => `${symbol} ${Number(n).toFixed(2)}`);
  const expected = (body) => (symbol ? `${body} ${symbol}` : body);
  const price = wholePrice?.(650) ?? '';
  check('a price reads number first, then the currency symbol, with no padded .00',
    price === expected('650') &&
      wholePrice?.(1990) === expected('1,990') &&
      centPrice?.(650) === expected('650') &&
      centPrice?.(650.5) === expected('650.50') &&
      (symbol ? !price.startsWith(symbol) : true),
    price || 'priceLabel() not found');

  /*
   * The demo phone number is a placeholder, not a number to ring. The footer
   * drops that exact value and keeps any number the venue has replaced it with;
   * the line disappears rather than becoming a blank row.
   */
  const phoneLiteral = guestJs.text.match(/const PHONE_PLACEHOLDERS = new Set\(\[([^\]]*)\]\)/)?.[1] ?? '';
  const phonePlaceholders = new Set(
    [...phoneLiteral.matchAll(/(['"])(.*?)\1/g)].map((match) => match[2])
  );
  const printablePhone = lift('printablePhone', { PHONE_PLACEHOLDERS: phonePlaceholders });
  const storedPhone = CONFIG.brand?.phone ?? '';
  const placeholderPhone = !storedPhone || /\[fill in\]/.test(storedPhone) || phonePlaceholders.has(storedPhone);
  const phoneMarker = 'TEST-PHONE-VALUE';
  check('the footer phone rule hides only placeholders and keeps the configured phone',
    !!printablePhone && storedPhone.length > 0 &&
      (placeholderPhone
        ? printablePhone(storedPhone) === '' && printablePhone(`  ${storedPhone}  `) === ''
        : printablePhone(storedPhone) === storedPhone && printablePhone(`  ${storedPhone}  `) === storedPhone) &&
      printablePhone(phoneMarker) === phoneMarker &&
      [...phonePlaceholders].every((p) => printablePhone(p) === ''),
    printablePhone
      ? `${printablePhone(storedPhone) || 'omitted'} (${placeholderPhone ? 'placeholder' : 'configured'})`
      : 'printablePhone() not found');
  const menuFoot = lift('menuFootHtml', {
    PHONE_PLACEHOLDERS: phonePlaceholders,
    printablePhone,
    GUEST_SKIN_COPY: { socialLabel: 'Find us', poweredBy: 'Powered by', creditName: 'Synctect' },
    socialLinksHtml: () => '',
    creditLinkHtml: () => 'Synctect',
    state: {
      i18n: { pick: (value) => (typeof value === 'string' ? value : value?.en ?? ''), t: () => '' },
      config: { brand: CONFIG.brand }
    },
    escapeHtml: (value) => String(value)
  });
  let foot = '';
  try {
    foot = menuFoot?.() ?? '';
  } catch { /* the assertion below fails with a readable detail */ }
  const addressText = CONFIG.brand?.address?.en ?? '';
  const hoursText = CONFIG.brand?.hours?.en ?? '';
  const isPlaceholderText = (value) => !value || /\[fill in\]/.test(value);
  const expectedFootLines =
    (isPlaceholderText(addressText) ? 0 : 1) +
    (isPlaceholderText(hoursText) ? 0 : 1) +
    (placeholderPhone ? 0 : 1);
  check('  ...the footer prints the configured contact details and omits placeholder lines',
    !!menuFoot &&
    foot.includes(`class="menufoot__name">${CONFIG.brand?.name?.en ?? ''}</p>`) &&
    (isPlaceholderText(addressText) ? !foot.includes('[fill in]') : foot.includes(addressText)) &&
    (isPlaceholderText(hoursText) ? !foot.includes('[fill in]') : foot.includes(hoursText)) &&
    (placeholderPhone ? !foot.includes(storedPhone) : foot.includes(storedPhone)) &&
    (foot.match(/class="menufoot__line"/g) ?? []).length === expectedFootLines,
    menuFoot
      ? `${(foot.match(/class="menufoot__line"/g) ?? []).length} lines, ${expectedFootLines} expected`
      : 'menuFootHtml() not found');

  /*
   * Back to top. Five hit-tests across the button, four corners and the centre;
   * a price at ANY one of them hides the control. It is hidden rather than moved:
   * a moved control is a second position nobody designed.
   */
  const seenPoints = [];
  const priceNode = { closest: (selector) => (selector === '.dish__price' ? {} : null) };
  const toTopCoversPrice = lift('toTopCoversPrice', {
    document: {
      elementsFromPoint(x, y) {
        seenPoints.push([x, y]);
        return x === 32 && y === 42 ? [priceNode] : [];
      }
    }
  });
  const rect = { left: 10, top: 20, width: 44, height: 44, right: 54, bottom: 64 };
  check('the back-to-top control hides when any part of it would cover a price',
    !!toTopCoversPrice && toTopCoversPrice(rect) === true && seenPoints.length === 5 &&
      seenPoints.some(([x, y]) => x === 12 && y === 22) &&
      seenPoints.some(([x, y]) => x === 52 && y === 62) &&
      seenPoints.some(([x, y]) => x === 32 && y === 42),
    'four corners and the centre are asked; the price at the bottom-right is found');
  const clearToTop = lift('toTopCoversPrice', {
    document: { elementsFromPoint: () => [{ closest: () => null }] }
  });
  check('  ...and appears when no part of it is over one',
    !!clearToTop && clearToTop(rect) === false);
  const updateToTopBody = guestJs.text.match(/function updateToTop\(\)\s*\{[\s\S]*?\n}/)?.[0] ?? '';
  check('  ...by hiding rather than moving to a second designed position',
    /btn\.hidden = false;[\s\S]*btn\.hidden = toTopCoversPrice\(btn\.getBoundingClientRect\(\)\)/.test(updateToTopBody));
  check('  ...and it is 44px, clears the safe area, and lifts only over the order bar',
    /\.totop\s*\{[^}]*width:\s*44px/.test(guestCss.text) &&
      /\.totop\s*\{[^}]*height:\s*44px/.test(guestCss.text) &&
      /\.totop\s*\{[^}]*bottom:\s*calc\(16px \+ env\(safe-area-inset-bottom/.test(guestCss.text) &&
      /#orderbar:not\(\[hidden\]\) ~ \.totop\s*\{[^}]*bottom:\s*calc\(var\(--orderbar-h/.test(guestCss.text));
  check('  ...showing only on an upward scroll and going after two idle seconds',
    /TO_TOP_IDLE_MS = 2000/.test(guestJs.text) &&
      /topUp = y < lastTopY/.test(guestJs.text) &&
      /if \(topUp\)[\s\S]{0,140}setTimeout/.test(guestJs.text));

  /*
   * The cart survives a refresh. There is no DOM here, so this cannot exercise
   * the behaviour: localStorage does not exist in this process. What it CAN hold
   * is the contract the behaviour depends on, and every one of these is a way the
   * persistence has previously been got wrong - restoring before the catalogue
   * exists and silently dropping every line, keeping a quantity the server would
   * refuse, holding a price, or clearing storage before the server agreed to the
   * order. The restore itself has to be checked by hand in a browser.
   */
  check('the guest cart is persisted, so a refresh does not lose a built order',
    /localStorage\.setItem/.test(guestJs.text));
  check('  ...keyed by the location the guest arrived at, so one table cannot inherit another\'s cart',
    guestJs.text.includes('CART_PREFIX') && /location\?\.id/.test(guestJs.text) &&
    !guestJs.text.includes("localStorage.setItem('gara.cart'"));
  check('  ...and there is no location to key by for the demo picker, which is refused rather than shared',
    guestJs.text.includes('if (id === null || id === undefined') && /return null/.test(guestJs.text));

  /*
   * Read against the function bodies rather than the whole file, because these are
   * neighbours in the file and a window of text would match the wrong one.
   */
  const restoreBody = guestJs.text.match(/function restoreCart\([^)]*\)\s*{[\s\S]*?\n}/)?.[0] ?? '';
  const saveBody = guestJs.text.match(/function saveCart\([^)]*\)\s*{[\s\S]*?\n}/)?.[0] ?? '';
  const clearBody = guestJs.text.match(/function clearStoredCart\([^)]*\)\s*{[\s\S]*?\n}/)?.[0] ?? '';

  check('an unrecognised stored cart is discarded rather than guessed at',
    restoreBody.length > 0 && /stored\.v !== CART_VERSION/.test(restoreBody) &&
    /Array\.isArray\(stored\.items\)/.test(restoreBody),
    restoreBody ? 'guarded on version and shape' : 'restoreCart() body not found');
  check('  ...and only a valid id and quantity is restored',
    /!Number\.isInteger\(id\) \|\| !Number\.isInteger\(qty\)/.test(restoreBody) && /qty < 1/.test(restoreBody));
  check('  ...capped at the limit the order endpoint enforces, so a stored count can never be refused',
    /Math\.min\(CART_MAX_QTY, qty\)/.test(restoreBody) && /CART_MAX_QTY = 50/.test(guestJs.text));
  check('  ...and a line for a dish no longer on the menu is dropped, not rendered',
    restoreBody.length > 0 && /state\.catalogue\.has\(id\)/.test(restoreBody));

  /*
   * What is stored is ids and quantities. A stored price would let a kept cart
   * quote yesterday's figure, and a stored name would show a dish the menu has
   * since renamed, so neither may be written.
   */
  check('only ids and quantities are written, never a price, a name or a note',
    saveBody.length > 0 && /\[id, qty\]/.test(saveBody) &&
    !/price|note|\bname\b|total/i.test(saveBody),
    saveBody ? 'pairs of id and quantity only' : 'saveCart() body not found');
  check('  ...and an emptied cart is removed, not written as an empty array',
    /if \(!items\.length\) localStorage\.removeItem/.test(saveBody));
  check('  ...a storage failure never loses the cart',
    saveBody.length > 0 && /catch/.test(saveBody) && /catch/.test(clearBody));

  /*
   * The order matters more than the calls. The stored cart may only be dropped
   * once the server has accepted the order, so the clear has to sit inside the
   * success path rather than before the request or in a finally.
   */
  const submitBody = guestJs.text.match(/async function submitOrder\([^)]*\)\s*{[\s\S]*?\n}/)?.[0] ?? '';
  check('the stored cart is only dropped after the server accepts the order',
    submitBody.length > 0 &&
    submitBody.indexOf('await api(') < submitBody.indexOf('clearStoredCart()') &&
    submitBody.indexOf('clearStoredCart()') < submitBody.indexOf('} catch'),
    submitBody ? 'clear sits between the request and the catch' : 'submitOrder() body not found');
  check('  ...and the map is still the live source, cleared in the same place',
    submitBody.includes('state.items.clear()') && submitBody.includes('clearStoredCart()'));
  check('the stored cart is written wherever the map changes, not only at boot',
    /function setQty\([^)]*\)\s*{[\s\S]*?state\.items\.set\([\s\S]*?saveCart\(\)/.test(guestJs.text),
    'setQty is the only writer of the cart');
  check('  ...and restoring happens after the catalogue is built, or every line would be dropped',
    guestJs.text.indexOf('state.catalogue = new Map') < guestJs.text.indexOf('restoreCart();') &&
    guestJs.text.indexOf('restoreCart();') < guestJs.text.indexOf('renderMenu();'),
    'restore is between the catalogue and the first render');

  /*
   * Fonts. The brand faces are named in the stacks, which is correct - they are
   * self-hosted and served from /fonts by this server. What must never happen is
   * a host appearing in a src, which would be a CDN. The binaries are absent
   * today, so a 404 here is expected and harmless: the @font-face fails and the
   * stack falls through to the device's own fonts.
   */
  const faces = baseCss.text.match(/@font-face\s*{[^}]*}/g) ?? [];
  check('the two brand faces are declared with @font-face', faces.length === 3, `${faces.length} declared`);
  check('  ...every one uses font-display: swap, so text is never hidden',
    faces.length === 3 && faces.every((f) => /font-display:\s*swap/.test(f)));
  check('  ...and every one loads from this server, never a CDN',
    faces.length === 3 && faces.every((f) => /url\(['"]?\/fonts\//.test(f)) &&
    !/https?:\/\//.test(baseCss.text.match(/@font-face[\s\S]*?}/g)?.join('') ?? ''));
  check('  ...Latin subset only, so Amharic comes from the system',
    faces.every((f) => /unicode-range:\s*U\+0000-00FF/.test(f)));
  check('the font stacks name the brand faces first, then the device',
    /^'Archivo'/.test(guestCfg.type?.display ?? '') && /^'Karla'/.test(guestCfg.type?.body ?? ''));
  check('  ...with an Ethiopic fallback for Amharic',
    (guestCfg.type?.display ?? '').includes('Nirmala UI') && (guestCfg.type?.body ?? '').includes('Nirmala UI'));

  /* The whole app on one page: every section is in the document, not a tab. */
  check('the menu renders every section at once',
    guestJs.text.includes('menu.categories') && guestJs.text.includes('.map((cat) =>'));
  void cats;

  /*
   * The header. "Table 7" and "Room 201" are the two strings a guest reads most
   * often on the whole page, so the two things that break them are checked
   * directly: the type word comes from copy in every language, and the number
   * that follows it is the display number rather than the internal id.
   */
  const guest = guestCfg.copy?.guest ?? {};
  check('the header reads the type word from copy, in every language',
    ALL_LANGS.every((l) => typeof guest.tableLabel?.[l] === 'string' && guest.tableLabel[l].trim().length) &&
    ALL_LANGS.every((l) => typeof guest.roomLabel?.[l] === 'string' && guest.roomLabel[l].trim().length));
  check('  ...and the plural form used by the picker and the sheet is there too',
    ALL_LANGS.every((l) => typeof guest.tablesLabel?.[l] === 'string' && guest.tablesLabel[l].trim().length) &&
    ALL_LANGS.every((l) => typeof guest.roomsLabel?.[l] === 'string' && guest.roomsLabel[l].trim().length));
  check('the header label is built as the type word then the display number',
    /i18n\.t\(key\)\}\s*\$\{loc\.(number|id)/.test(guestJs.text),
    'locationLabel() must use number, not id');
  check('  ...so no guest ever reads "Table T7"',
    guestJs.text.includes('loc.number ?? loc.id') && !/\$\{loc\.id\}\s*\`/.test(guestJs.text));
  check('  ...and a room gets the room word, not the table word',
    guestJs.text.includes("'guest.roomLabel'") && guestJs.text.includes("'guest.tableLabel'"));
  check('  ...with a language switcher that redraws the header',
    guestJs.text.includes('paintChrome') && /i18n\.onChange/.test(guestJs.text));

  /* An unknown code has to be a page, not a crash and not a silent dead end. */
  check('an unknown code has its own section on the page', page.text.includes('id="lost"'));
  check('  ...which is hidden until it is needed', page.text.includes('id="lost" hidden'));
  check('  ...and it carries a title, a body and the venue address',
    ['lostTitle', 'lostBody', 'lostAddress'].every((id) => page.text.includes(`id="${id}"`)));
  check('  ...the app is taken off the page rather than left under it',
    guestJs.text.includes("$('app').hidden = true"));
  check('  ...and the copy is present in all four languages, for a table and a room',
    ALL_LANGS.every((l) => typeof guest.locationUnknownTitle?.[l] === 'string' && guest.locationUnknownTitle[l].trim().length) &&
    ALL_LANGS.every((l) => typeof guest.locationUnknownRoomTitle?.[l] === 'string' && guest.locationUnknownRoomTitle[l].trim().length) &&
    ALL_LANGS.every((l) => typeof guest.locationUnknownBody?.[l] === 'string' && guest.locationUnknownBody[l].trim().length));
  check('  ...a missing location stops the boot before the menu is built',
    /if \(state\.unknown\)[\s\S]{0,80}return/.test(guestJs.text));
  check('  ...and it is styled like the rest of the brand, not as an error',
    /^\.lost \{[\s\S]*background: var\(--petrol\)/m.test(guestCss.text));

  /* The board filter. */
  check('the board has a place filter', staffPage.text.includes('id="placebar"'));
  check('  ...with all three options',
    ['staff.filterAll', 'staff.filterTables', 'staff.filterRooms'].every((k) => staffJs.text.includes(k)));
  check('  ...and the labels come from copy in every language',
    ALL_LANGS.every((l) => {
      const c = guestCfg.copy?.staff ?? {};
      return ['filterLabel', 'filterAll', 'filterTables', 'filterRooms', 'sheetCount', 'noBaseUrl']
        .every((k) => typeof c[k]?.[l] === 'string' && c[k][l].trim().length);
    }));
  check('  ...the selected option is marked for assistive tech, not only styled',
    /aria-pressed/.test(staffJs.text) &&
    /\.placebar button\[aria-pressed='true'\]/.test((await call('/assets/css/staff.css')).text));
  check('  ...and it filters on the kind resolved from config, never on the id',
    staffJs.text.includes('findPlace') && /kind === state\.place/.test(staffJs.text));
  check('  ...an order whose place is not on file is never hidden',
    /kind === null/.test(staffJs.text));
  check('every card names the table or room it came from',
    staffJs.text.includes('placeLabel(order)') && (staffJs.text.match(/placeLabel\(/g) ?? []).length >= 3);

  /*
   * Two empty boxes on the phone board. The first was the language switcher
   * stretched to 100% of the navigation row by staff.css, which drew a wide
   * bordered plate with EN | አማ pushed to its right edge; the second was the
   * search input, which had a visually-hidden label and no placeholder, so a
   * guest-facing screen reader could name it but a waiter saw a blank field.
   */
  check('the phone language switcher keeps its own width, then the nav starts a new row',
    staffPage.text.includes('class="shead__break"') &&
      /\.shead__actions \.langbar\s*\{[^}]*flex:\s*0 0 auto;[^}]*margin-left:\s*auto/.test(staffPage.text) &&
      /\.shead__break\s*\{[^}]*flex-basis:\s*100%;[^}]*height:\s*0/.test(staffPage.text),
    'the header no longer draws a full-width empty bordered plate');
  check('the sold-out search field names itself instead of showing an empty box',
    /\$\('stockSearch'\)\.placeholder = i18n\.t\('staff\.stockSearch'\)/.test(staffJs.text));

  /*
   * The Completed today tab with a place filter that has no completed orders
   * used to hide the panel entirely, so the tab answered with nothing at all.
   * The panel now stays and its own list says the filter is empty.
   */
  const renderBody = staffJs.text.match(/function render\(\)\s*\{[\s\S]*?\n}/)?.[0] ?? '';
  check('the Completed today tab stays on screen and says when the filter has nothing',
    /const showServedOnly = state\.lane === 'delivered'/.test(renderBody) &&
      /const showServedBox = served\.length > 0 \|\| showServedOnly/.test(renderBody) &&
      /servedBox\.hidden = !showServedBox/.test(renderBody) &&
      /servedList'\)\.innerHTML = served\.length/.test(renderBody) &&
      /lane__empty/.test(renderBody),
    renderBody ? 'an empty served list keeps its panel and prints the empty line' : 'render() not found');

  /* The header navigation: one control system, and a page for the history. */
  const histPage = await call('/staff/history');
  const histJs = (await call('/assets/js/history.js')).text;
  const histCss = (await call('/assets/css/history.css')).text;
  /* staff.css is loaded here for the same reason histCss is: the nav rules live in
     it, and the group above reads the served staff page but not the served sheet.
     Read once, text taken here, because that is what the assertions below use. */
  const staffCss = (await call('/assets/css/staff.css')).text;
  const historyCopy = guestCfg.copy?.staff ?? {};

  check('there is an order history page', histPage.status === 200);
  check('  ...served from its own URL, both with and without the trailing slash',
    (await call('/staff/history/')).status === 200);
  check('  ...which is the same shell the board is, so it inherits the sign-in',
    histPage.text.includes('id="login"') && histPage.text.includes('id="loginForm"'));
  /*
   * Behaviour, not source layout. An earlier version matched "if (staff)" and
   * "enter()" within 200 characters of each other, so a comment inserted between
   * them failed the check while the page was still correct. What matters is the
   * served document carries no order rows and the API refuses an anonymous
   * caller outright.
   */
  const anonHistoryPage = await call('/staff/history', { anonymous: true });
  const anonHistoryApi = await call('/api/history', { anonymous: true });
  const anonRows = (anonHistoryPage.text.match(/<tr class="hist__row"/g) ?? []).length;
  check('  ...and it asks for a session before it shows anything',
    anonHistoryPage.status === 200 && anonRows === 0 &&
      anonHistoryPage.text.includes('id="login"') &&
      anonHistoryApi.status === 401,
    `page ${anonHistoryPage.status}, ${anonRows} order row(s), api ${anonHistoryApi.status}`);

  check('  ...while the history page marks itself as current',
    /id="historyLink"[^>]*aria-current="page"|aria-current="page"[^>]*id="historyLink"/.test(
      histPage.text.match(/<a[^>]*id="historyLink"[^>]*>/)?.[0] ?? ''
    ));
  check('  ...and the history page points back at the board', histPage.text.includes('href="/staff"'));
  /*
   * The board header is the tabbed shell now: Sign out moved into the profile
   * sheet, and the stock panel is the Menu tab - only the print link and the
   * profile button remain in the header.
   */
  check('the board header keeps the print link and gains the profile button',
    ['printLink', 'profileBtn'].every((id) => staffPage.text.includes(`id="${id}"`)));
  check('  ...and neither Sign out nor the stock panel is a header control any more',
    !staffPage.text.includes('id="logoutBtn"') && !staffPage.text.includes('id="stockBtn"'));
  check('  ...and the history page keeps its own controls',
    ['boardLink', 'printLink', 'historyLink', 'logoutBtn'].every((id) => histPage.text.includes(`id="${id}"`)));

  /* One control system: shared height, padding, type, hover, focus and current. */
  const navRules = (staffCss.match(/\.navlink[^{]*\{[^}]*\}/g) ?? []).join('\n');
  /*
   * Every control in the header nav has to be a .navlink, and the controls we
   * depend on have to be there. This used to be a count (=== 6), which went stale
   * the day the sound button joined the header; a count says nothing about which
   * control is wrong. Language buttons live in their own .langbar and are not
   * nav links, so that block is removed before the controls are read.
   */
  const headerControls = (html) => {
    const nav = html.match(/<nav class="shead__actions"[\s\S]*?<\/nav>/)?.[0] ?? '';
    const withoutLangbar = nav.replace(/<div class="langbar[\s\S]*?<\/div>/, '');
    return [...withoutLangbar.matchAll(/<(?:a|button)\b[^>]*>/g)].map((m) => m[0]);
  };
  const staffControls = headerControls(staffPage.text);
  const histControls = headerControls(histPage.text);
  const allControls = [...staffControls, ...histControls];
  const notNavlink = allControls.filter((tag) => !/\bclass="[^"]*\bnavlink\b/.test(tag));
  const wantedIds = ['profileBtn', 'sheadSound', 'printLink', 'boardLink', 'historyLink', 'logoutBtn'];
  const missingControls = wantedIds.filter(
    (id) => !allControls.some((tag) => new RegExp(`\\bid="${id}"`).test(tag))
  );
  check('every header control on both pages shares one class',
    staffControls.length > 0 && histControls.length > 0 && notNavlink.length === 0 && missingControls.length === 0,
    missingControls.length ? `missing: ${missingControls.join(', ')}` :
      notNavlink.length ? `not on .navlink: ${notNavlink.length}` :
        `${allControls.length} controls, one class`);
  check('  ...and no header control is left on the old link class',
    !/class="shead__(link|out)"/.test(staffPage.text + histPage.text));
  check('  ...with one height and one padding rather than three of each',
    /height: 34px/.test(navRules) && (navRules.match(/padding: 0 /g) ?? []).length >= 1);
  check('  ...and a hover state', /\.navlink:hover/.test(staffCss));
  check('  ...and a visible keyboard focus ring, which the old text links had none of',
    /\.navlink:focus-visible/.test(staffCss) && /outline:/.test(navRules));
  check('  ...and a current-page state', /\.navlink\[aria-current='page'\]/.test(staffCss));
  check('  ...growing to a 44px touch target on a coarse pointer',
    /@media \(pointer: coarse\)/.test(staffCss) && /\.navlink \{ height: 44px/.test(staffCss));
  check('  ...without becoming a row of filled buttons',
    !/\.navlink\b[^{]*\{[^}]*background:\s*var\(--brass\)/.test(staffCss),
    'brass stays a rule and a figure, not a fill');
  check('  ...and with no gradient or shadow introduced',
    !/linear-gradient|radial-gradient|box-shadow/.test(navRules));

  /*
   * Timing. The live figure is created_at to now and says so; the delivered figure
   * is frozen and comes from delivered_at. Neither may read updated_at.
   */
  const i18nText = (await call('/assets/js/i18n.js')).text;
  /*
   * The empty-translation rule, run rather than read. Amharic descriptions are
   * allowed to be unwritten, and the old `??` chain treated the empty string as
   * a real translation, so an Amharic guest got a blank line where the English
   * sentence should have been. The module is lifted out of the served file with
   * the four browser globals it touches at construction stubbed, and only pick()
   * is exercised.
   */
  const makeI18nSource = i18nText.match(/export function makeI18n\([^)]*\)\s*\{[\s\S]*?\n}/)?.[0] ?? '';
  let emptyFallsBack = false;
  if (makeI18nSource) {
    try {
      const makeI18n = new Function(
        'GUEST_KEY', 'STAFF_KEY', 'location', 'localStorage', 'navigator', 'document',
        `${makeI18nSource.replace(/^export\s+/, '')}\nreturn makeI18n;`
      )(
        'gara.lang',
        'gara.stafflang',
        { search: '' },
        { getItem: () => null, setItem: () => {} },
        { languages: ['en'] },
        { documentElement: {} }
      );
      const testI18n = makeI18n(
        { copy: { languages: [{ code: 'en' }, { code: 'am' }], defaultLanguage: 'en' } },
        { detect: false }
      );
      emptyFallsBack =
        testI18n.pick({ en: 'Beef, vegetables and garlic sauce', am: '' }) === 'Beef, vegetables and garlic sauce' &&
        testI18n.pick({ en: 'Beef', am: '   ' }) === 'Beef';
    } catch { /* the assertion below fails with a readable detail */ }
  }
  check('an empty translation is treated as missing, so Amharic falls back to English',
    emptyFallsBack,
    makeI18nSource ? 'empty and whitespace both fall through' : 'makeI18n() not found');
  const fulfilBody = i18nText.match(/export function fulfilment\([^)]*\)\s*{[\s\S]*?\n}/)?.[0] ?? '';
  const sinceBody = i18nText.match(/export function sinceSent\([^)]*\)\s*{[\s\S]*?\n}/)?.[0] ?? '';
  check('fulfilment time is delivered_at minus created_at',
    /order\.delivered_at/.test(fulfilBody) && /order\.created_at/.test(fulfilBody),
    fulfilBody ? 'the two stored columns' : 'fulfilment() not found');
  check('  ...and never reads updated_at', !/updated_at/.test(fulfilBody));
  check('  ...returning nothing rather than a substitute when a stamp is missing',
    /return null/.test(fulfilBody), 'an honest gap, not a guess');
  check('the live timer measures from created_at to now',
    /export function sinceSent/.test(i18nText) && /elapsed\(createdAt/.test(sinceBody),
    'open work is measured to now');
  check('  ...and never reads updated_at either', !/updated_at/.test(sinceBody));
  check('a delivered card is frozen rather than ticked',
    /data-open="\$\{isOpen/.test(staffJs.text) && /card__age--done/.test(staffJs.text));
  check('  ...and the tick only ever touches open cards',
    /querySelectorAll\('\.card\[data-open="1"\]'\)/.test(staffJs.text),
    'a delivered figure must not move');
  check('the board names the live timer so its start time is not a mystery',
    /staff\.sinceSent/.test(staffJs.text));
  check('"Served today" shows a frozen fulfilment figure',
    /fulfilment\(o, i18n\)/.test(staffJs.text) && /staff\.fulfilment/.test(staffJs.text));
  check('  ...and says not-recorded instead of inventing a duration',
    /staff\.notRecorded/.test(staffJs.text));
  check('  ...and still filters on current status, which is a different question from history',
    /orders\.filter\(\(o\) => o\.status === 'delivered'\)/.test(staffJs.text));
  check('the history page reads the same shared helpers, so the two cannot disagree',
    /fulfilment/.test(histJs) && /deliveredClock/.test(histJs));
  check('  ...and shows not-recorded for a missing delivery time',
    /staff\.notRecorded/.test(histJs));

  /* History: filters, and a table that reflows rather than duplicating itself. */
  check('the history page has date, reference and place filters',
    ['fDate', 'fRef', 'fPlace'].every((id) => histPage.text.includes(`id="${id}"`)));
  check('  ...sent to the API as real parameters', /filterParams/.test(histJs) && /\/api\/history\?/.test(histJs));
  check('  ...with a clear control', histPage.text.includes('id="clearBtn"'));
  check('the history table reflows on a phone using the same rows, not a second table',
    /@media \(max-width: 719px\)/.test(histCss) && /attr\(data-label\)/.test(histCss));
  check('  ...and every cell carries its own label', (histJs.match(/data-label=/g) ?? []).length >= 8);
  check('  ...which is the same copy the column headings use',
    ALL_LANGS.every((l) => typeof historyCopy.deliveredAt?.[l] === 'string' && historyCopy.deliveredAt[l].length));

  /* Every new word exists in all four languages. No inline literals. */
  const HISTORY_KEYS = [
    'history', 'historyTitle', 'historyIntro', 'historyFilters', 'historyFilterDate',
    'historyFilterRef', 'historyFilterPlace', 'historyClear', 'historyEmpty',
    'historyCount', 'historyMore', 'historyNoRecord', 'notRecorded', 'sinceSent',
    'fulfilment', 'deliveredAt'
  ];
  check('every new history string is in copy, in all four languages',
    ALL_LANGS.every((l) => HISTORY_KEYS.every((k) =>
      typeof historyCopy[k]?.[l] === 'string' && historyCopy[k][l].trim().length)),
    HISTORY_KEYS.filter((k) => !ALL_LANGS.every((l) => historyCopy[k]?.[l])).join(',') || 'all present');
  check('  ...and the page reads them rather than spelling them out',
    !/['"`]Order history['"`]|['"`]not recorded['"`]|['"`]since sent['"`]|['"`]Ticket number['"`]|['"`]Table or room['"`]/.test(
      histJs.replace(/\/\*[\s\S]*?\*\//g, '')),
    'no user-facing English literal in history.js');
  /*
   * Comments in these files quote the English deliberately, to explain what a key
   * means. What must not appear is the word in a POSITION that renders it, so the
   * literals are stripped first and what is left is checked. stripComments() is
   * declared at the top of this group, because the chip assertion above needs it.
   */
  check('  ...the board reads its new strings from copy too',
    !/['"`]since sent['"`]|['"`]not recorded['"`]/.test(stripComments(staffJs.text)));
  check('  ...and so does the history page, quoted strings included',
    !/['"`]Order history['"`]|['"`]not recorded['"`]|['"`]since sent['"`]|['"`]Ticket number['"`]/.test(stripComments(histJs)));

  /* White-label: no venue name, ticket prefix, account, type word or currency. */
  const VENUE_WORDS = /Gara|garahouse|Dire Dawa|headwaiter|\bGH\b|\bETB\b|Station Road/;
  check('the new page hardcodes no venue name, ticket prefix, account or currency',
    !VENUE_WORDS.test(histJs) && !VENUE_WORDS.test(histCss) && !VENUE_WORDS.test(histPage.text),
    'place and ticket wording come from config');
  check('  ...and takes its ticket and place wording from the shared helpers',
    /placeLabel/.test(histJs) && /guest\.tableLabel/.test(histJs) && /guest\.roomLabel/.test(histJs));

  /* The print sheet: 20 cards, labelled, pointing at the configured address. */
  check('the QR sheet carries the address every code will use',
    printPage.text.includes('id="sheetBase"') && printPage.text.includes('id="sheetCount"'));
  check('  ...built from qr.baseUrl in config, never from the serving host',
    printJs.text.includes('config.qr?.baseUrl') && !printJs.text.includes('location.origin'),
    'a card built from location.origin is a dead card once printed');
  check('  ...and the config endpoint supplies it', guestCfg.qr?.baseUrl === BASE_URL, guestCfg.qr?.baseUrl);
  check('  ...which is a real public address, not localhost',
    /^https?:\/\//.test(BASE_URL) && !/^https?:\/\/(localhost|127\.|10\.|192\.168\.)/i.test(BASE_URL), BASE_URL);
  check('  ...a private or loopback address is refused rather than printed',
    printJs.text.includes("'localhost'") && printJs.text.includes('unusable'));
  check('  ...and with no address it draws nothing, saying why',
    printJs.text.includes('staff.noBaseUrl') && /\$baseProblem|!base/.test(printJs.text));
  check('  ...the sheet counts what is on file rather than a number in the script',
    printJs.text.includes('staff.sheetCount') && !/\b20\b/.test(printJs.text));
  check('  ...the sheet is built from both location lists, tables and rooms',
    printJs.text.includes('config.locations?.tables') && printJs.text.includes('config.locations?.rooms'));
  check('  ...a card shows the label, the type word and the address it encodes',
    printJs.text.includes('qcard__name') && printJs.text.includes('qcard__url') && printJs.text.includes('qcard__alt'));
}

/* 5b. The staff composer and the printable receipt. */
group('5b. Staff composer and printable receipt');
{
  const receipt = await call('/staff/receipt');
  const receiptSlash = await call('/staff/receipt/');
  const receiptJs = (await call('/assets/js/receipt.js')).text;
  const staffPage = await call('/staff');
  const staffJs = (await call('/assets/js/staff.js')).text;

  /*
   * 2B is checked as a contract, not as pixels: tapping +, sending, and the
   * print dialog need a real browser and belong to the phone check. What is
   * asserted here is what can silently disappear - the served page, the exact
   * required wording, the reprint banner, the New order control, and the
   * absence of the customer fields V1 excludes. The two English strings are
   * the documented V1 exception (AGENTS.md rule 27), so they are pinned here
   * rather than in copy, and no other English-literal check is relaxed.
   */
  check('the printable receipt page is served', receipt.status === 200, `got ${receipt.status}`);
  check('  ...at the trailing-slash URL too', receiptSlash.status === 200, `got ${receiptSlash.status}`);
  check('  ...as a shell that holds no order data',
    !/\b[A-Z]{2}-\d{4}\b/.test(receipt.text) && !receipt.text.includes('menu_item_id'),
    'the receipt asks the API rather than embedding an order');

  check('the receipt carries the exact required disclaimer',
    receiptJs.includes("disclaimer: 'Order receipt, not a tax invoice'"));
  check('  ...and the exact reprint banner',
    receiptJs.includes("reprint: 'REPRINT'"));
  check('  ...drawn from the server\'s reprint answer, not a local guess',
    /result\.reprint/.test(receiptJs) && /result\.at/.test(receiptJs));

  check('the receipt offers New order and Back to board',
    ['receiptNewOrder', 'receiptBack'].every((id) => receipt.text.includes(`id="${id}"`)));
  check('  ...and the board offers New order to waiter and manager accounts only',
    staffPage.text.includes('id="newOrderBtn"') &&
      /RECEIPT_ROLES = \['waiter', 'manager'\]/.test(staffJs) &&
      /\$\('ordersbar'\)\.hidden = !canCreate/.test(staffJs),
    'one role list gates the control and the composer');

  /*
   * The order sheet collects a place, dishes and a kitchen note; it never
   * collects a customer profile. The slice is cut where the composer starts and
   * where the sign-out dialog begins, so a field elsewhere on the board cannot
   * make this pass or fail.
   */
  const composerStart = staffPage.text.indexOf('<div class="composer" id="composer"');
  const composerEnd = staffPage.text.indexOf('sign out confirm', composerStart);
  const composer = composerStart >= 0 && composerEnd > composerStart
    ? staffPage.text.slice(composerStart, composerEnd)
    : '';
  check('the order composer has no customer name, phone, email or address field',
    composer.length > 0 &&
      !/type="(?:tel|email)"/i.test(composer) &&
      !/\b(?:id|name)="[^"]*(?:customer|phone|email|address)/i.test(composer),
    composer ? 'a place, a dish search and a kitchen note only' : 'composer markup not found');
  check('  ...and offers table and takeaway only, never a room',
    /id="composerTypeTable"/.test(composer) &&
      /id="composerTypeTakeaway"/.test(composer) &&
      !/id="composerTypeRoom"/.test(composer));
}

/* 6. Staff access. */
group('6. Staff access');
{
  /*
   * Slice 3A signed the run account in before group 2b, so this check must be
   * anonymous on purpose: it is proving the route has no session, not that the
   * helper happens to be holding one.
   */
  const anon = await call('/api/orders', { anonymous: true });
  check('orders are refused without a session', anon.status === 401, `got ${anon.status}`);

  const wrong = await call('/api/auth/login', { method: 'POST', body: { username: USER, password: 'wrong' } });
  check('a wrong password is refused', wrong.status === 401, `got ${wrong.status}`);

  const ghost = await call('/api/auth/login', { method: 'POST', body: { username: 'nobody', password: PASS } });
  check('an unknown user is refused', ghost.status === 401, `got ${ghost.status}`);
  check('  ...with the same message, so accounts cannot be probed', ghost.json?.error === wrong.json?.error);

  /*
   * The early sign-in already proved the right password and replaced a temporary
   * one. Re-establish the session with the final password here, so the checks
   * below run against the credential the run will use from now on.
   */
  const good = await call('/api/auth/login', { method: 'POST', body: { username: USER, password: PASS } });
  check('the right password is accepted', good.status === 200, `got ${good.status}`);
  check('  ...and a session cookie is set', cookie.startsWith('gara_session='), cookie.slice(0, 24));

  const session = await call('/api/session');
  check('the session resolves to a staff member', session.json?.staff?.username === USER);
  if (EXPECTED_ROLE) {
    check('  ...and the session role is as expected', session.json?.staff?.role === EXPECTED_ROLE);
  }
}

/* 7. The board and the one-tap progression. */
group('7. Service board');
{
  const list = await call('/api/orders');
  check('the board loads', list.status === 200);
  const found = list.json?.orders?.find((o) => o.id === orderId);
  check('  ...and shows the order just placed', !!found, orderId);
  check('  ...newest first', list.json?.orders?.[0]?.id === orderId, list.json?.orders?.[0]?.id);

  for (const step of ['preparing', 'ready', 'delivered']) {
    const moved = await call(`/api/orders/${orderId}/status`, { method: 'POST', body: { status: step } });
    check(`  ...one tap moves it to ${step}`, moved.json?.order?.status === step, moved.json?.order?.status);
  }

  const bogus = await call(`/api/orders/${orderId}/status`, { method: 'POST', body: { status: 'eaten' } });
  check('an invented status is refused', bogus.status === 400, `got ${bogus.status}`);

  const missing = await call('/api/orders/GH-9999/status', { method: 'POST', body: { status: 'new' } });
  check('an unknown order is refused', missing.status === 404, `got ${missing.status}`);
}

/* 7b. The board's switches: sold out on a dish, and pause for the room. */
group('7b. Sold out and pause');
{
  const a = orderFixture.first;
  const b = orderFixture.second;

  /* The dishes come from data/menu.json via the fixture above, never written
     into this file, so a venue that retires a dish does not break the run. */

  // --- the guards, before anything is switched on -------------------------
  /*
   * anonymous: true is load-bearing here, not decoration. This group runs after
   * the staff sign-in, so `cookie` already holds a session and the helper would
   * otherwise send it - which makes these three checks pass a session to routes
   * meant to be probed without one, get 200 instead of 401, and - because two of
   * them are writes - actually pause the room and mark a dish. Every later check
   * in this group then reads that state. Same flag the QR check in group 8 uses.
   */
  const anonStock = await call('/api/menu/stock', { anonymous: true });
  check('the availability list is refused without a session', anonStock.status === 401, `got ${anonStock.status}`);
  const anonPause = await call('/api/settings', { method: 'POST', body: { orderingPaused: true }, anonymous: true });
  check('the switches are refused without a session', anonPause.status === 401, `got ${anonPause.status}`);
  const anonSold = await call(`/api/menu/items/${a.id}/sold-out`, { method: 'POST', body: { soldOut: true }, anonymous: true });
  check('marking a dish sold out is refused without a session', anonSold.status === 401, `got ${anonSold.status}`);

  const stillOpen = await call('/api/config');
  check('  ...so an anonymous caller cannot actually pause the room or mark a dish',
    stillOpen.json?.service?.orderingPaused === false &&
    (await call('/api/menu')).json?.items?.find((i) => i.id === a.id)?.available === true);

  // --- 1. sold out, on one dish -----------------------------------------
  const stock = await call('/api/menu/stock');
  check('the board can read availability', stock.status === 200);
  check('  ...as both flags kept apart, not the one the guest sees',
    stock.json?.items?.every((i) => typeof i.soldOut === 'boolean' && typeof i.available === 'boolean'));
  check('  ...and the guest payload does not carry the staff-side flag',
    !JSON.stringify((await call('/api/menu')).json).includes('soldOut'));

  const marked = await call(`/api/menu/items/${a.id}/sold-out`, { method: 'POST', body: { soldOut: true } });
  check(`a dish can be marked sold out (${a.name.en})`,
    marked.status === 200 && marked.json?.sold_out === true, `got ${marked.status}`);
  check('  ...and the answer says it is no longer orderable', marked.json?.available === false);

  const shown = (await call('/api/menu')).json?.items?.find((i) => i.id === a.id);
  check('  ...the guest menu shows it unavailable, so no Add button is drawn for it',
    shown?.available === false);
  const publicShown = (await call('/api/public/menu', { anonymous: true })).json?.items?.find((i) => i.id === a.id);
  check('  ...and the integrated guest feed marks it finished today',
    publicShown?.stock === 'finished', publicShown?.stock ?? 'missing');

  const refused = await call('/api/staff/orders', {
    method: 'POST',
    body: { type: 'table', location: 'T7', items: [{ id: a.id, quantity: 1 }] }
  });
  check('  ...and the server refuses a staff order containing it, not only the button',
    refused.status === 409 && refused.json?.code === 'SOLD_OUT', `got ${refused.status}`);

  const mixed = await call('/api/staff/orders', {
    method: 'POST',
    body: {
      type: 'table',
      location: 'T7',
      items: [
        { id: b.id, quantity: 1 },
        { id: a.id, quantity: 1 }
      ]
    }
  });
  check('  ...including when it is only one line among several', mixed.status === 409 && mixed.json?.code === 'SOLD_OUT',
    `got ${mixed.status}`);

  /*
   * The flag has to live in its own column, and this is the reason. server.js
   * reseeds on every boot and the seed rewrites MENU_ITEMS.available from
   * data/menu.json, so a sold-out dish stored in that column would be quietly
   * back on the menu after a restart - the one thing a sold-out switch must
   * never do. Read straight off the table, read-only, to hold that to account.
   */
  let row = null;
  try {
    const raw = new DatabaseSync(join(DATA_DIR, 'orders.db'), { readOnly: true });
    row = raw.prepare('SELECT available, sold_out FROM MENU_ITEMS WHERE id = ?').get(a.id);
    raw.close();
  } catch {
    /* reported as a failure below */
  }
  check('  ...stored beside `available` rather than in it, so a restart cannot undo it',
    row?.sold_out === 1 && row?.available === 1,
    row ? `available=${row.available} sold_out=${row.sold_out}` : 'could not read MENU_ITEMS');

  const notOnMenu = await call('/api/menu/items/999999/sold-out', { method: 'POST', body: { soldOut: true } });
  check('  ...and a dish that is not on the menu is a 404, not a quiet success',
    notOnMenu.status === 404, `got ${notOnMenu.status}`);

  const restored = await call(`/api/menu/items/${a.id}/sold-out`, { method: 'POST', body: { soldOut: false } });
  check('  ...and it can be put back', restored.status === 200 && restored.json?.available === true, `got ${restored.status}`);
  const publicRestored = (await call('/api/public/menu', { anonymous: true })).json?.items?.find((i) => i.id === a.id);
  check('  ...and the integrated guest feed returns it to available',
    publicRestored?.stock === 'available', publicRestored?.stock ?? 'missing');

  const lowMarked = await call(`/api/menu/items/${b.id}/availability`, { method: 'POST', body: { state: 'low' } });
  check(`a dish can be marked running low (${b.name.en})`,
    lowMarked.status === 200 && lowMarked.json?.stockState === 'low', `got ${lowMarked.status}`);
  const publicLow = (await call('/api/public/menu', { anonymous: true })).json?.items?.find((i) => i.id === b.id);
  check('  ...and the integrated guest feed exposes the low stock state',
    publicLow?.stock === 'low', publicLow?.stock ?? 'missing');
  const lowRestored = await call(`/api/menu/items/${b.id}/availability`, { method: 'POST', body: { state: 'available' } });
  check('  ...and it can be put back to available',
    lowRestored.status === 200 && lowRestored.json?.stockState === 'available', `got ${lowRestored.status}`);

  // Placed and then walked to delivered, so this run does not leave a dish on the
  // New board for the person demoing it.
  const again = await call('/api/staff/orders', {
    method: 'POST',
    body: { type: 'table', location: 'T7', items: [{ id: a.id, quantity: 1 }] }
  });
  check('  ...after which it orders normally again', again.status === 201, `got ${again.status}`);
  if (again.json?.order?.id) {
    for (const step of ['preparing', 'ready', 'delivered']) {
      await call(`/api/orders/${again.json.order.id}/status`, { method: 'POST', body: { status: step } });
    }
  }

  // --- 2. pause, for the whole room -------------------------------------
  const settings = await call('/api/settings');
  check('the switches can be read', settings.status === 200);
  check('  ...as the two the board has, as booleans',
    typeof settings.json?.orderingPaused === 'boolean' && typeof settings.json?.chime === 'boolean');

  const paused = await call('/api/settings', { method: 'POST', body: { orderingPaused: true } });
  check('ordering can be paused from the board', paused.json?.orderingPaused === true, JSON.stringify(paused.json));

  const guestCfg = await call('/api/config');
  check('  ...and the guest is told, so the menu can say so before they try',
    guestCfg.json?.service?.orderingPaused === true);

  const held = await call('/api/orders', {
    method: 'POST',
    body: { location: 'T7', items: [{ menu_item_id: a.id, quantity: 1 }] }
  });
  check('  ...while a guest order is refused by the 3A flag, before the pause is even read',
    held.status === 403 && held.json?.code === 'CUSTOMER_ORDERING_OFF', `got ${held.status} ${held.json?.code ?? ''}`);

  const staffHeld = await call('/api/staff/orders', {
    method: 'POST',
    body: { type: 'table', location: 'T7', items: [{ id: a.id, quantity: 1 }] }
  });
  check('  ...while staff can still take an order, because the pause is a guest switch',
    staffHeld.status === 201, `got ${staffHeld.status}`);
  if (staffHeld.json?.order?.id) {
    for (const step of ['preparing', 'ready', 'delivered']) {
      await call(`/api/orders/${staffHeld.json.order.id}/status`, { method: 'POST', body: { status: step } });
    }
  }

  const browsable = await call('/api/menu');
  check('  ...but the menu is still served, because a guest is held and not turned away',
    browsable.status === 200 && (browsable.json?.items?.length ?? 0) > 0);

  const resumed = await call('/api/settings', { method: 'POST', body: { orderingPaused: false } });
  check('  ...and it can be resumed', resumed.json?.orderingPaused === false);
  check('  ...after which the guest is told so again',
    (await call('/api/config')).json?.service?.orderingPaused === false);

  // --- what the guest is shown ------------------------------------------
  const guestJs = (await call('/assets/js/guest.js')).text;
  const guestPage = (await call('/classic-guest')).text;
  const integratedPage = (await call('/')).text;
  const staffJs = (await call('/assets/js/staff.js')).text;
  const guestCopy = guestCfg.json?.copy?.guest ?? {};

  check('the guest page has somewhere for the paused message', guestPage.includes('id="pausedNote"'));
  check('  ...which takes the place of Send rather than sitting above it',
    /\$\('sendBtn'\)\.hidden = paused/.test(guestJs) &&
    /\$\('pausedNote'\)\.hidden = !paused/.test(guestJs));
  check('  ...and the guest re-reads it when the order is opened, not only at boot',
    guestJs.includes('refreshService'));
  check('  ...because the server refuses the order, the page asks first',
    /code === 'ORDERING_PAUSED'/.test(guestJs));
  check('  ...the wording is in copy, in every language',
    ALL_LANGS.every((l) => typeof guestCopy.orderingPaused?.[l] === 'string' && guestCopy.orderingPaused[l].trim().length));

  /*
   * Slice 3A: the page is a menu with no cart. These checks hold the three
   * places the ordering path could come back: the note, the render gate and the
   * single quantity writer. The string block is English only under the recorded
   * exception, and no partial keys were added to the copy.
   */
  check('the legacy guest page says it is a menu only while ordering is off',
    guestPage.includes('id="menuNote"'));
  check('  ...and the integrated guest page shows the same menu-only guidance',
    integratedPage.includes('id="menuOnlyNote"') &&
    integratedPage.includes('Menu only — please order with staff.'));
  check('  ...from one English block, not partial translation keys',
    guestJs.includes('ORDERING_OFF_COPY') && guestJs.includes('Menu only') &&
    !('menuOnly' in guestCopy) && !('orderingOff' in guestCopy));
  check('  ...and the page takes the flag from the server, literal true only',
    /state\.customerOrdering = config\.service\?\.customerOrdering === true/.test(guestJs));
  check('  ...draws no add control while it is off',
    /if \(!state\.customerOrdering\) return '';/.test(guestJs));
  check('  ...hides the order bar and the dish sheet buy row',
    /if \(!state\.customerOrdering\) \{[\s\S]{0,160}bar\.hidden = true/.test(guestJs) &&
    /\$\('dishBuy'\)\.hidden = !item\.available \|\| !state\.customerOrdering/.test(guestJs));
  check('  ...and the only cart writer refuses too',
    /function setQty\([\s\S]{0,500}if \(!state\.customerOrdering\) return;/.test(guestJs));

  check('a dish that goes sold out is marked on the order sheet, not quietly dropped',
    guestJs.includes('line--out') && guestJs.includes("i18n.t('guest.soldOut')"));
  check('  ...so a guest can see which line to take out and place a different order',
    /code === 'SOLD_OUT'/.test(guestJs));

  /*
   * The one thing the four-second poll must not do. render() is what the poll
   * calls; a poll that rebuilt the switch list would take a half-pressed switch
   * out from under a thumb mid-tap.
   */
  const renderBody = staffJs.match(/function render\(\)\s*{[\s\S]*?\n}/)?.[0] ?? '';
  check('the four-second poll never rebuilds the switches, so a pressed one stays pressed',
    renderBody.length > 0 && !/renderStock|paintStock|paintSwitches/.test(renderBody),
    renderBody ? 'render() paints lanes, tabs and the filter only' : 'render() not found');
  const staffHtml = (await call('/staff')).text;
  const swButtons = [...staffHtml.matchAll(/<button\b[^>]*>/g)]
    .map((m) => m[0])
    .filter((tag) => (tag.match(/\bclass="([^"]*)"/)?.[1] ?? '').split(/\s+/).includes('sw'));
  check('  ...the switches are real buttons that announce their state',
    swButtons.length > 0 &&
    swButtons.every((tag) =>
      /\btype="button"/.test(tag) && /\baria-pressed="(?:true|false)"/.test(tag)) &&
    /\$\('pauseSw'\)\.addEventListener\('click'/.test(staffJs) &&
    /\$\('chimeSw'\)\.addEventListener\('click'/.test(staffJs) &&
    /pauseSw\.setAttribute\('aria-pressed'/.test(staffJs) &&
    /chimeSw\.setAttribute\('aria-pressed'/.test(staffJs) &&
    /getAttribute\('aria-pressed'\) !== 'true'/.test(staffJs),
    `${swButtons.length} switch button(s)`);
  check('  ...and every new word on the board is in copy, in all four languages',
    ALL_LANGS.every((l) => ['pauseOrdering', 'chime', 'soldOut', 'soldOutItem', 'stockTitle', 'stockOpen', 'stockNote']
      .every((k) => typeof guestCfg.json?.copy?.staff?.[k]?.[l] === 'string' && guestCfg.json.copy.staff[k][l].trim().length)));
}

/* 7c. delivered_at: the one honest record of when an order was completed. */
group('7c. Completed timestamp and order history');
let histFixture = null;
{
  /*
   * Two dishes to build the fixture order from, taken from data/menu.json through
   * orderFixture rather than written into this file, so a venue that retires a dish
   * does not break the run. Declared here for the same reason groups 3 and 7b
   * declare their own: each group is its own block, so `a` and `b` from the group
   * above are not in scope here.
   */
  const a = orderFixture.first;
  const b = orderFixture.second;

  const raw = new DatabaseSync(join(DATA_DIR, 'orders.db'), { readOnly: true });
  const cols = raw.prepare('PRAGMA table_info(ORDERS)').all().map((c) => ({ name: c.name, type: c.type }));
  raw.close();

  const deliveredCol = cols.find((c) => c.name === 'delivered_at');
  check('ORDERS has a delivered_at column', !!deliveredCol, cols.map((c) => c.name).join(','));
  check('  ...and it is nullable, so an order delivered before this existed can say so',
    !!deliveredCol && !/NOT NULL/i.test(String(deliveredCol.type ?? '')), `type=${deliveredCol?.type}`);

  /*
   * History is a staff record, so the endpoint has to be shut to an anonymous
   * caller before anything else is checked. anonymous: true is load-bearing, the
   * same reason as in 7b - the suite holds a session by this point.
   */
  const anon = await call('/api/history', { anonymous: true });
  check('order history is refused without a staff session', anon.status === 401, `got ${anon.status}`);
  check('  ...and returns no orders to one', !anon.json?.orders);
  const anonPage = await call('/staff/history', { anonymous: true });
  check('  ...while the page itself is served as a shell that holds no orders',
    anonPage.status === 200 && !/menu_item_id/.test(anonPage.text),
    'the page must fetch, not embed');
  check('  ...and it never embeds an order id in the markup',
    !/\b[A-Z]{2}-\d{4}\b/.test(anonPage.text));

  // A fresh staff order of our own, so the checks below are not racing another fixture.
  const placed = await call('/api/staff/orders', {
    method: 'POST',
    body: {
      type: 'table',
      location: 'T7',
      items: [{ id: a.id, quantity: 1 }, { id: b.id, quantity: 2 }],
      note: 'history check'
    }
  });
  histFixture = placed.json?.order?.id ?? null;
  check('a fixture order for the history checks was placed', placed.status === 201, histFixture);

  const readRow = (id) => {
    const r = new DatabaseSync(join(DATA_DIR, 'orders.db'), { readOnly: true });
    const row = r.prepare('SELECT status, created_at, updated_at, delivered_at FROM ORDERS WHERE id = ?').get(id);
    r.close();
    return row;
  };

  let before = readRow(histFixture);
  check('a brand new order has no delivery time', before?.delivered_at === null, String(before?.delivered_at));

  const step = async (status) =>
    (await call(`/api/orders/${histFixture}/status`, { method: 'POST', body: { status } })).json?.order;

  await step('preparing');
  await step('ready');
  before = readRow(histFixture);
  check('and still has none while it is open work',
    before?.delivered_at === null, String(before?.delivered_at));
  check('  ...even though it has been stepped twice, so updated_at has moved',
    before?.updated_at !== before?.created_at, 'updated_at must differ from created_at by now');

  const delivered = await step('delivered');
  const stamped = readRow(histFixture);
  check('moving to Completed writes delivered_at', !!stamped?.delivered_at, String(stamped?.delivered_at));
  check('  ...and the API returns it, so the board and history read the same field',
    delivered?.delivered_at === stamped?.delivered_at, `${delivered?.delivered_at} vs ${stamped?.delivered_at}`);
  check('  ...created_at is untouched by the transition',
    stamped?.created_at === before?.created_at);
  check('  ...and the delivery is at or after the order being placed',
    Date.parse(stamped.delivered_at) >= Date.parse(stamped.created_at));

  // The fulfilment figure the board and the history page both show.
  const tookMs = Date.parse(stamped.delivered_at) - Date.parse(stamped.created_at);
  check('the fulfilment duration is delivered_at minus created_at',
    Number.isFinite(tookMs) && tookMs >= 0, `${Math.round(tookMs / 1000)}s`);
  /*
   * Right after the transition, updated_at and delivered_at hold the same instant
   * because both are written by the same statement - so comparing them proves
   * nothing here. The real test comes after the backward step below, where
   * updated_at has moved on and delivered_at has not.
   */
  check('  ...and it is read from delivered_at, not from updated_at',
    !/updated_at/.test((await call('/assets/js/i18n.js')).text.match(
      /export function fulfilment\([^)]*\)\s*{[\s\S]*?\n}/)?.[0] ?? ''),
    'the shared helper never mentions updated_at');

  /*
   * Write-once. Re-delivering must not restamp it, and stepping back must not clear
   * it: a waiter correcting a mis-tap has not un-delivered the food.
   */
  const firstStamp = stamped.delivered_at;
  await call(`/api/orders/${histFixture}/status`, { method: 'POST', body: { status: 'ready' } });
  const stepped = readRow(histFixture);
  check('stepping a delivered order backwards keeps delivered_at', stepped?.delivered_at === firstStamp,
    `${stepped?.delivered_at} vs ${firstStamp}`);
  check('  ...and does change the status, so the step really happened', stepped?.status === 'ready');
  check('  ...while updated_at moves on, being last-modified rather than delivered',
    stepped?.updated_at !== firstStamp, `${stepped?.updated_at} vs ${firstStamp}`);
  /*
   * Now the two columns hold different instants, so this is the check that proves
   * the duration came from delivered_at. Computed from updated_at it would be a
   * larger number every time anybody corrects a mis-tap.
   */
  const tookFromDelivered = Date.parse(stepped.delivered_at) - Date.parse(stepped.created_at);
  const tookFromUpdated = Date.parse(stepped.updated_at) - Date.parse(stepped.created_at);
  check('  ...so the fulfilment figure is provably delivered_at minus created_at',
    tookFromDelivered !== tookFromUpdated && tookFromDelivered >= 0 && tookFromUpdated > tookFromDelivered,
    `delivered ${Math.round(tookFromDelivered / 1000)}s vs updated ${Math.round(tookFromUpdated / 1000)}s`);

  await step('delivered');
  const redelivered = readRow(histFixture);
  check('delivering it again does NOT restamp delivered_at', redelivered?.delivered_at === firstStamp,
    `${redelivered?.delivered_at} vs ${firstStamp}`);
  /*
   * `firstStamp` IS `stamped.delivered_at` (it was assigned from it a few lines
   * above), so the check this replaces asserted the identical comparison a second
   * time and added nothing. What is worth saying here is the part that is not a
   * repeat: the re-delivery really was a transition - updated_at moved on - and
   * delivered_at did not, read back from the database rather than from the copy
   * captured at the time.
   */
  const reread = readRow(histFixture);
  check('  ...so the first delivery time is the one kept, read back from the database',
    reread?.delivered_at === firstStamp && reread?.delivered_at === stamped?.delivered_at,
    `${reread?.delivered_at} vs first ${firstStamp}`);
  check('  ...even though the re-delivery was a real transition, so updated_at moved on',
    reread?.status === 'delivered' && reread?.updated_at !== firstStamp,
    `status ${reread?.status}, updated_at ${reread?.updated_at}`);

  /*
   * History membership is by event, not by current status. An order stepped back to
   * ready was still delivered and must still be in the history; the board's "Served
   * today" is the one that filters on status. The fixture is delivered now, so step
   * it back and confirm it is still listed.
   */
  await call(`/api/orders/${histFixture}/status`, { method: 'POST', body: { status: 'ready' } });
  const afterBack = await call('/api/history');
  const listed = afterBack.json?.orders?.find((o) => o.id === histFixture);
  check('an order delivered then stepped back is still in the history', !!listed,
    'membership is delivered_at IS NOT NULL, not status');
  check('  ...and it reports the delivery time, not the status it currently holds',
    listed?.delivered_at === firstStamp && listed?.status === 'ready',
    `${listed?.delivered_at} / ${listed?.status}`);

  const board = await call('/api/orders');
  const onBoard = board.json?.orders?.find((o) => o.id === histFixture);
  check('  ...while the board feed agrees about the delivery time, from the same column',
    onBoard?.delivered_at === firstStamp, String(onBoard?.delivered_at));
  check('  ...and "Served today" (status = delivered) correctly does NOT list it yet',
    onBoard?.status !== 'delivered');

  check('history returns the order with its items', Array.isArray(listed?.items) && listed.items.length === 2,
    `${listed?.items?.length} lines`);
  check('  ...with quantities intact',
    listed.items.find((l) => l.menu_item_id === b.id)?.quantity === 2);
  check('  ...and the guest note kept', listed.note === 'history check', listed.note);
  check('  ...and the total computed from the lines',
    listed.total === a.price + b.price * 2, `${listed.total}`);

  // Filters. Each narrows, and each is checked against a value from the data.
  const byRef = await call(`/api/history?ref=${encodeURIComponent(histFixture)}`);
  check('filtering by ticket reference finds it', byRef.json?.orders?.some((o) => o.id === histFixture),
    `${byRef.json?.orders?.length} orders`);

  const byPartial = await call(`/api/history?ref=${encodeURIComponent(histFixture.slice(-4))}`);
  check('  ...and by the number alone, so a waiter can type 0042',
    byPartial.json?.orders?.some((o) => o.id === histFixture));

  const byPlace = await call('/api/history?place=T7');
  check('filtering by place returns only that place',
    (byPlace.json?.orders ?? []).every((o) => o.table_or_room === 'T7'),
    `${byPlace.json?.orders?.length} orders`);
  check('  ...and includes the fixture', byPlace.json?.orders?.some((o) => o.id === histFixture));

  /*
   * The date filter as a real range, not a string prefix. The fixture was placed
   * today, so today's date must find it and a date in the past must not.
   */
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 24 * 3600 * 1000).toISOString().slice(0, 10);
  const byToday = await call(`/api/history?date=${today}`);
  check('filtering by today finds an order delivered today',
    byToday.json?.orders?.some((o) => o.id === histFixture), `${byToday.json?.orders?.length}`);
  const byYesterday = await call(`/api/history?date=${yesterday}`);
  check('  ...and yesterday finds nothing from today',
    !(byYesterday.json?.orders ?? []).some((o) => o.id === histFixture));

  const combined = await call(`/api/history?date=${today}&place=T7&ref=${histFixture}`);
  check('the filters combine and narrow together', combined.json?.orders?.length === 1,
    `${combined.json?.orders?.length} orders`);

  const noMatch = await call('/api/history?ref=nothing-matches-this');
  check('a filter that matches nothing returns an empty list, not an error',
    noMatch.status === 200 && (noMatch.json?.orders ?? []).length === 0);

  // Bad input is ignored, not treated as "no results": a half-typed date in a
  // filter box must not blank the page.
  const badDate = await call('/api/history?date=not-a-date');
  check('an unparseable date is ignored rather than blanking the page',
    badDate.status === 200 && Array.isArray(badDate.json?.orders));

  // Leave the fixture delivered and off the board's New lane, as the 7b group does.
  await step('delivered');
}

/* 7d. Staff order entry, the receipt and the recorded print. */
group('7d. Staff order entry, receipt and print');
{
  /*
   * The live counterpart to the 5b static checks: a real staff order over HTTP,
   * a real receipt read, two real prints, and the audit rows they must leave.
   * Everything is read back from DATA_DIR, so this proves what the server
   * stored rather than what a response promised.
   *
   * It sits after 7c on purpose: group 7 checks that the board's newest order is
   * the one group 3 placed, so an order created earlier here would displace it.
   *
   * The suite's documented run is the manager test account (SLICE_2_PLAN 2C).
   * A kitchen or owner account cannot take an order at all, so that case is a
   * failed setup check with a readable reason rather than a silent skip.
   */
  const me = (await call('/api/session')).json?.staff ?? null;
  const table = TABLES[0] ?? null;
  const a = orderFixture.first;
  const b = orderFixture.second;
  const canTakeOrders = ['waiter', 'manager'].includes(me?.role);

  const auditRows = (subject) => {
    const raw = new DatabaseSync(join(DATA_DIR, 'orders.db'), { readOnly: true });
    try {
      return raw
        .prepare('SELECT at, actor, actor_name, role, action, after_json FROM AUDIT_LOG WHERE subject = ? ORDER BY id')
        .all(subject);
    } finally {
      raw.close();
    }
  };
  const detailOf = (row) => {
    try { return JSON.parse(row?.after_json ?? '{}'); } catch { return {}; }
  };

  check('the e2e account may take an order and print a receipt',
    canTakeOrders, `role ${me?.role ?? 'none'} - run as the manager test account`);

  if (!canTakeOrders || !table || !a || !b) {
    console.log('  skipped  staff order and receipt checks (need a waiter or manager account and a configured table)');
  } else {
    const expectedTotal = a.price * 2 + b.price;
    const created = await call('/api/staff/orders', {
      method: 'POST',
      body: {
        type: 'table',
        location: table.id,
        items: [{ id: a.id, quantity: 2 }, { id: b.id, quantity: 1 }],
        note: 'e2e staff order',
        // None of these may be trusted: the server prices and stamps the order.
        unit_price: 1,
        total: 1,
        created_by: 'somebody-else',
        created_by_name: 'Somebody Else'
      }
    });
    const placed = created.json?.order ?? null;
    const staffOrderId = placed?.id ?? null;
    const orderPath = `/api/orders/${encodeURIComponent(staffOrderId ?? '')}`;

    check('a manager creates a table order from the board', created.status === 201,
      `got ${created.status} ${created.text.slice(0, 80)}`);
    check('  ...stamped with the signed-in account and name',
      placed?.created_by === USER && placed?.created_by_name === me.name,
      `${placed?.created_by} / ${placed?.created_by_name}`);
    check('  ...as a table order at the chosen table, starting New',
      placed?.order_type === 'table' && placed?.table_or_room === table.id && placed?.status === 'new',
      `${placed?.order_type} ${placed?.table_or_room} ${placed?.status}`);
    check('  ...with the total recomputed from the saved line prices',
      placed?.total === expectedTotal, `${placed?.total} against ${expectedTotal}`);
    check('  ...so a price or a staff name sent by the browser was ignored',
      placed?.total !== 1 && placed?.created_by !== 'somebody-else');

    const receipt = await call(orderPath);
    check('the receipt reads back over HTTP', receipt.status === 200, `got ${receipt.status}`);
    check('  ...with the order number, place, staff name and total',
      receipt.json?.order?.id === staffOrderId &&
      receipt.json?.order?.place === (table.label ?? table.id) &&
      receipt.json?.order?.created_by_name === me.name &&
      receipt.json?.order?.total === expectedTotal,
      receipt.json?.order?.place);
    check('  ...and every line with its quantity and line total',
      receipt.json?.order?.items?.length === 2 &&
      receipt.json?.order?.items?.find((l) => l.menu_item_id === a.id)?.quantity === 2 &&
      receipt.json?.order?.items?.find((l) => l.menu_item_id === a.id)?.line_total === a.price * 2);
    check('  ...carrying no status, kitchen note or customer field',
      !('status' in (receipt.json?.order ?? {})) &&
      !('note' in (receipt.json?.order ?? {})) &&
      !('customer_name' in (receipt.json?.order ?? {})));

    const afterRead = auditRows(staffOrderId);
    check('opening a receipt writes nothing to the audit log',
      afterRead.length === 1 && afterRead[0]?.action === 'order.created',
      afterRead.map((r) => r.action).join(',') || 'no rows');
    check('  ...while order.created names the account, its name and its role',
      afterRead[0]?.actor === USER && afterRead[0]?.actor_name === me.name &&
      afterRead[0]?.role === me.role && !!afterRead[0]?.at);

    const first = await call(`${orderPath}/print`, { method: 'POST' });
    check('the first print is recorded as print number 1',
      first.status === 200 && first.json?.reprint === false && first.json?.print_number === 1,
      `got ${first.status} ${JSON.stringify(first.json)}`);
    const afterFirst = auditRows(staffOrderId).filter((r) => r.action.startsWith('receipt.'));
    check('  ...as one receipt.printed row naming the account and role',
      afterFirst.length === 1 &&
      afterFirst[0]?.action === 'receipt.printed' &&
      afterFirst[0]?.actor === USER &&
      afterFirst[0]?.actor_name === me.name &&
      afterFirst[0]?.role === me.role,
      afterFirst.map((r) => r.action).join(','));
    check('  ...carrying print number 1', detailOf(afterFirst[0]).print_number === 1);

    const second = await call(`${orderPath}/print`, { method: 'POST' });
    check('a second tap is recorded as a reprint with the next number',
      second.status === 200 && second.json?.reprint === true && second.json?.print_number === 2,
      `got ${second.status} ${JSON.stringify(second.json)}`);

    const afterBoth = auditRows(staffOrderId);
    const printedRows = afterBoth.filter((r) => r.action === 'receipt.printed');
    const reprintRows = afterBoth.filter((r) => r.action === 'receipt.reprinted');
    check('the audit log holds exactly one receipt.printed and one receipt.reprinted',
      printedRows.length === 1 && reprintRows.length === 1,
      afterBoth.map((r) => r.action).join(','));
    check('  ...the reprint naming the account and carrying print number 2',
      reprintRows[0]?.actor === USER && reprintRows[0]?.actor_name === me.name &&
      reprintRows[0]?.role === me.role && detailOf(reprintRows[0]).print_number === 2);

    // Leave no open test order behind for whoever reads the board next.
    if (me.role === 'manager') {
      for (const step of ['preparing', 'ready', 'delivered']) {
        await call(`${orderPath}/status`, { method: 'POST', body: { status: step } });
      }
    }
  }
}

/* 7e. Strict status transitions and the audit trail they leave. */
group('7e. Status transitions and the audit trail');
{
  const staffJs = (await call('/assets/js/staff.js')).text;
  const staffCopy = (await call('/api/config')).json?.copy?.staff ?? {};
  const sameInEveryLanguage = (key, value) =>
    ALL_LANGS.every((l) => staffCopy[key]?.[l] === value);

  check('a 409 on a status tap reloads the board rather than raising a toast',
    /if \(err\.status === 409\) \{\s*await refresh\(\);/.test(staffJs),
    'the board reloads on a conflict');
  const conflictBranch = staffJs.match(/if \(err\.status === 409\) \{[\s\S]*?\n    \}/)?.[0] ?? '';
  check('  ...without adding a new user-facing message',
    conflictBranch.length > 0 && !/toast\(/.test(conflictBranch),
    conflictBranch ? 'the branch only refreshes' : 'the 409 branch was not found');

  /*
   * Slice 3B follow-up: the server owns the role matrix. The board must take
   * the signed-in role's moves from /api/session and draw a button only for a
   * move on that list; a role name hard-coded in the card would drift again.
   */
  check('the board reads its status moves from the session\'s allowedMoves list',
    /const \{ staff, allowedMoves \} = await apiJson\('\/api\/session'\)/.test(staffJs) &&
      /state\.moves = new Set\(\(allowedMoves \?\? \[\]\)/.test(staffJs),
    'GET /api/session feeds state.moves');
  const moveGate = staffJs.match(/const canAdvance[\s\S]*?const canBack[^\n]*/)?.[0] ?? '';
  check('  ...and each button is built only when that move is on the list',
    moveGate.length > 0 && /state\.moves\.has\(/.test(moveGate) &&
      /\$\{canAdvance \? `<button class="card__advance"[\s\S]{0,300}?data-next=/.test(staffJs) &&
      /\$\{canBack \? `<button class="card__back"[\s\S]{0,300}?data-back=/.test(staffJs),
    moveGate ? 'both buttons are conditional on state.moves' : 'the move gate was not found');
  check('  ...without a hard-coded role name deciding the buttons',
    moveGate.length > 0 &&
      !/['"](?:waiter|kitchen|manager|owner)['"]/.test(moveGate) &&
      !/state\.staff\?\.role/.test(moveGate),
    'the card asks the session move list');

  check('the fourth status is labelled Completed in every language slot',
    sameInEveryLanguage('delivered', 'Completed') &&
    sameInEveryLanguage('markDelivered', 'Mark completed') &&
    sameInEveryLanguage('deliveredAt', 'Completed at') &&
    sameInEveryLanguage('historyFilterDelivered', 'Completed') &&
    sameInEveryLanguage('summaryDelivered', 'Orders completed'),
    'the five 3B labels say Completed');
  check('  ...and the history wording says Completed too',
    sameInEveryLanguage('historyIntro', "Every order completed from this device's venue, newest first.") &&
    sameInEveryLanguage('historyFilterDate', 'Completed on') &&
    sameInEveryLanguage('historyEmpty', 'Nothing completed matches those filters.') &&
    sameInEveryLanguage('historyCount', '{shown} of {total} completed'));
  check('  ...while the stored status, key names and lane filter stay delivered',
    staffJs.includes("o.status === 'delivered'") &&
    /delivered: 'var\(--ink-faint\)'/.test(staffJs) &&
    /ready: 'staff\.markDelivered'/.test(staffJs));

  const me = (await call('/api/session')).json?.staff ?? null;
  const table = TABLES[0] ?? null;
  const a = orderFixture.first;
  if (me?.role !== 'manager' || !table || !a) {
    console.log('  skipped  live status transition checks (need the manager test account and a configured table)');
  } else {
    const created = await call('/api/staff/orders', {
      method: 'POST',
      body: {
        type: 'table',
        location: table.id,
        items: [{ id: a.id, quantity: 1 }],
        note: 'status transition check'
      }
    });
    const id = created.json?.order?.id ?? null;
    check('a fixture order for the status checks was placed', created.status === 201,
      `got ${created.status} ${created.text.slice(0, 80)}`);
    const path = `/api/orders/${encodeURIComponent(id ?? '')}/status`;
    const move = (status) => call(path, { method: 'POST', body: { status } });
    const readRow = () => {
      const raw = new DatabaseSync(join(DATA_DIR, 'orders.db'), { readOnly: true });
      try {
        return raw.prepare('SELECT status, delivered_at FROM ORDERS WHERE id = ?').get(id);
      } finally {
        raw.close();
      }
    };
    const statusAudit = () => {
      const raw = new DatabaseSync(join(DATA_DIR, 'orders.db'), { readOnly: true });
      try {
        return raw
          .prepare(`SELECT at, actor, actor_name, role, action, before_json, after_json
                      FROM AUDIT_LOG
                     WHERE subject = ? AND action LIKE 'order.status.%'
                     ORDER BY id`)
          .all(id);
      } finally {
        raw.close();
      }
    };

    const skipped = await move('ready');
    check('a skipped step is refused with 409 INVALID_TRANSITION',
      skipped.status === 409 && skipped.json?.code === 'INVALID_TRANSITION',
      `got ${skipped.status} ${skipped.json?.code ?? ''}`);
    check('  ...and the order is still New', readRow()?.status === 'new', readRow()?.status);

    const repeated = await move('new');
    check('repeating the current status is refused with 409 STATUS_UNCHANGED',
      repeated.status === 409 && repeated.json?.code === 'STATUS_UNCHANGED',
      `got ${repeated.status} ${repeated.json?.code ?? ''}`);
    check('  ...and neither refusal wrote a status audit row',
      statusAudit().length === 0, `${statusAudit().length} rows`);

    for (const status of ['preparing', 'ready', 'delivered']) {
      const moved = await move(status);
      check(`  ...one tap moves it to ${status}`,
        moved.status === 200 && moved.json?.order?.status === status,
        `got ${moved.status} ${moved.json?.order?.status ?? ''}`);
    }

    const forward = statusAudit();
    check('each forward move wrote one audit row, in order',
      forward.map((r) => r.action).join(',') ===
        'order.status.preparing,order.status.ready,order.status.completed',
      forward.map((r) => r.action).join(',') || 'no rows');
    check('  ...naming the manager, the display name and the role',
      forward.every((r) => r.actor === USER && r.actor_name === me.name && r.role === 'manager'));
    check('  ...and carrying the real clock time',
      forward.every((r) => Number.isFinite(Date.parse(r.at))));
    check('  ...with from and to in the detail',
      forward
        .map((r) => `${JSON.parse(r.before_json ?? '{}').from}>${JSON.parse(r.after_json ?? '{}').to}`)
        .join(',') === 'new>preparing,preparing>ready,ready>delivered');

    const firstStamp = readRow()?.delivered_at;
    const back = await move('ready');
    check('the manager back-step works',
      back.status === 200 && back.json?.order?.status === 'ready',
      `got ${back.status} ${back.json?.order?.status ?? ''}`);
    const corrected = statusAudit().at(-1);
    check('  ...and is audited as a correction, not a forward move',
      corrected?.action === 'order.status.corrected', corrected?.action);
    check('  ...with before and after naming the two statuses',
      JSON.parse(corrected?.before_json ?? '{}').from === 'delivered' &&
      JSON.parse(corrected?.after_json ?? '{}').to === 'ready');
    check('  ...naming the manager and the time',
      corrected?.actor === USER && corrected?.role === 'manager' &&
      Number.isFinite(Date.parse(corrected?.at)));
    check('  ...and keeps the first completion time',
      !!firstStamp && readRow()?.delivered_at === firstStamp,
      `${readRow()?.delivered_at} vs ${firstStamp}`);

    const finish = await move('delivered');
    check('the fixture is completed again and leaves nothing open',
      finish.status === 200 && readRow()?.status === 'delivered');
  }
}

/* 7f. Manager voiding, voided history and voided receipt safeguards. */
group('7f. Manager voiding, history and voided receipts');
{
  const staffPage = await call('/staff');
  const historyPage = await call('/staff/history');
  const receiptPage = await call('/staff/receipt');
  const staffJs = (await call('/assets/js/staff.js')).text;
  const historyJs = (await call('/assets/js/history.js')).text;
  const receiptJs = (await call('/assets/js/receipt.js')).text;
  const receiptCss = (await call('/assets/css/receipt.css')).text;

  check('the manager void dialog is present in both staff and history pages',
    staffPage.text.includes('id="voidDialog"') && historyPage.text.includes('id="voidDialog"') &&
    staffPage.text.includes('id="voidReason"') && historyPage.text.includes('id="voidReason"'));
  check('  ...with a required reason, alert error and confirm/cancel actions',
    /id="voidReason"[^>]*maxlength="200"/.test(staffPage.text) &&
    /id="voidError"[^>]*role="alert"/.test(staffPage.text) &&
    staffPage.text.includes('id="voidConfirm"') && staffPage.text.includes('id="voidCancel"'));
  check('both history screens mark VOID and show the manager name and reason',
    staffJs.includes('hist__status--void') && historyJs.includes('hist__status--void') &&
    staffJs.includes('VOID_TEXT.voidedBy') && historyJs.includes('VOID_TEXT.voidedBy') &&
    staffJs.includes('VOID_TEXT.voidReason') && historyJs.includes('VOID_TEXT.voidReason'));
  check('void actions are gated to the manager role in both screens',
    /state\.staff\?\.role === 'manager'/.test(staffJs) &&
    staffJs.includes("const canVoid = state.staff?.role === 'manager' && !order.voided_at;") &&
    historyJs.includes("const canVoid = state.staff?.role === 'manager' && !o.voided_at;"));
  check('the receipt screen shows VOID and disables printing for voided orders',
    receiptPage.text.includes('id="receiptVoid"') && receiptJs.includes("voidLabel: 'VOID'") &&
    receiptJs.includes("voidNote: 'Not a valid sale'") &&
    receiptJs.includes("err.code === 'ORDER_VOIDED'") &&
    /button\.disabled = state\.printing \|\| !state\.order \|\| voided/.test(receiptJs) &&
    /\.paper__void/.test(receiptCss));

  const me = (await call('/api/session')).json?.staff ?? null;
  const table = TABLES[0] ?? null;
  const a = orderFixture.first;
  const b = orderFixture.second;
  if (me?.role !== 'manager' || !table || !a || !b) {
    console.log('  skipped  live void checks (need the manager test account and a configured table)');
  } else {
    const readRows = (sql, ...args) => {
      const raw = new DatabaseSync(join(DATA_DIR, 'orders.db'), { readOnly: true });
      try {
        return raw.prepare(sql).all(...args);
      } finally {
        raw.close();
      }
    };
    const expectedTotal = a.price * 2 + b.price;

    const created = await call('/api/staff/orders', {
      method: 'POST',
      body: {
        type: 'table',
        location: table.id,
        items: [{ id: a.id, quantity: 2 }, { id: b.id, quantity: 1 }],
        note: 'e2e void fixture'
      }
    });
    const id = created.json?.order?.id ?? null;
    check('a fixture order for the void checks was placed', created.status === 201, `got ${created.status}`);
    const beforeLines = readRows(
      'SELECT menu_item_id, quantity, unit_price FROM ORDER_ITEMS WHERE order_id = ? ORDER BY menu_item_id',
      id
    );
    const boardBefore = await call('/api/orders');
    check('  ...and is on the board before voiding',
      (boardBefore.json?.orders ?? []).some((o) => o.id === id));

    const badReason = await call(`/api/orders/${id}/void`, { method: 'POST', body: {} });
    check('a void without a reason is refused',
      badReason.status === 400 && badReason.json?.code === 'REASON_REQUIRED',
      `got ${badReason.status} ${badReason.json?.code ?? ''}`);
    check('  ...and writes no void audit row',
      readRows("SELECT id FROM AUDIT_LOG WHERE subject = ? AND action = 'order.voided'", id).length === 0);

    const voided = await call(`/api/orders/${id}/void`, {
      method: 'POST',
      body: { reason: '  e2e wrong table  ', voided_by: 'mallory', voided_by_name: 'Mallory Fake' }
    });
    const row = readRows('SELECT * FROM ORDERS WHERE id = ?', id)[0] ?? null;
    check('the manager voids the order with a trimmed reason and session actor',
      voided.status === 200 &&
      row?.voided_by === USER && row?.voided_by_name === me.name &&
      row?.void_reason === 'e2e wrong table' && !!Date.parse(row?.voided_at ?? ''),
      `got ${voided.status} ${JSON.stringify(row)}`);
    check('  ...and the original order row, status, lines and prices are preserved',
      row?.status === 'new' && row?.created_by === USER &&
      JSON.stringify(readRows(
        'SELECT menu_item_id, quantity, unit_price FROM ORDER_ITEMS WHERE order_id = ? ORDER BY menu_item_id',
        id
      )) === JSON.stringify(beforeLines) &&
      readRows('SELECT COUNT(*) AS n FROM ORDER_ITEMS WHERE order_id = ?', id)[0]?.n === 2);

    const voidAudit = readRows(
      "SELECT at, actor, actor_name, role, before_json, after_json FROM AUDIT_LOG WHERE subject = ? AND action = 'order.voided' ORDER BY id",
      id
    );
    const voidBefore = JSON.parse(voidAudit[0]?.before_json ?? '{}');
    const voidAfter = JSON.parse(voidAudit[0]?.after_json ?? '{}');
    check('the void is audited once with actor, role, timestamp and before/after state',
      voidAudit.length === 1 && voidAudit[0]?.actor === USER &&
      voidAudit[0]?.actor_name === me.name && voidAudit[0]?.role === 'manager' &&
      Number.isFinite(Date.parse(voidAudit[0]?.at)) &&
      voidBefore.voided_at === null && voidBefore.status === 'new' &&
      voidAfter.voided_at === row?.voided_at && voidAfter.voided_by === USER &&
      voidAfter.voided_by_name === me.name && voidAfter.void_reason === 'e2e wrong table',
      JSON.stringify(voidAudit[0] ?? {}));

    const repeated = await call(`/api/orders/${id}/void`, {
      method: 'POST',
      body: { reason: 'a second reason' }
    });
    check('a repeated void is refused and keeps the original record',
      repeated.status === 409 && repeated.json?.code === 'ALREADY_VOIDED' &&
      JSON.stringify(readRows('SELECT * FROM ORDERS WHERE id = ?', id)[0]) === JSON.stringify(row),
      `got ${repeated.status} ${repeated.json?.code ?? ''}`);

    const afterVoidStatus = await call(`/api/orders/${id}/status`, {
      method: 'POST',
      body: { status: 'preparing' }
    });
    check('a voided order refuses a status transition with ORDER_VOIDED',
      afterVoidStatus.status === 409 && afterVoidStatus.json?.code === 'ORDER_VOIDED' &&
      readRows('SELECT status FROM ORDERS WHERE id = ?', id)[0]?.status === 'new' &&
      readRows("SELECT id FROM AUDIT_LOG WHERE subject = ? AND action LIKE 'order.status.%'", id).length === 0,
      `got ${afterVoidStatus.status} ${afterVoidStatus.json?.code ?? ''}`);

    const boardAfter = await call('/api/orders');
    check('the voided order disappears from the active board',
      !(boardAfter.json?.orders ?? []).some((o) => o.id === id));
    const history = await call('/api/history');
    const listed = (history.json?.orders ?? []).find((o) => o.id === id);
    check('the voided order stays in history with its VOID fields, manager name and reason',
      listed?.voided_by === USER && listed?.voided_by_name === me.name &&
      listed?.void_reason === 'e2e wrong table' && listed?.voided_at === row?.voided_at &&
      listed?.total === expectedTotal);

    const receipt = await call(`/api/orders/${id}`);
    check('the historical receipt stays readable and carries the VOID fields and original totals',
      receipt.status === 200 && receipt.json?.order?.id === id &&
      receipt.json?.order?.voided_by === USER &&
      receipt.json?.order?.voided_by_name === me.name &&
      receipt.json?.order?.void_reason === 'e2e wrong table' &&
      receipt.json?.order?.total === expectedTotal &&
      receipt.json?.order?.items?.length === 2,
      `got ${receipt.status}`);
    const printVoided = await call(`/api/orders/${id}/print`, { method: 'POST' });
    check('printing a voided receipt is refused with ORDER_VOIDED and writes no print audit',
      printVoided.status === 409 && printVoided.json?.code === 'ORDER_VOIDED' &&
      readRows("SELECT id FROM AUDIT_LOG WHERE subject = ? AND action LIKE 'receipt.%'", id).length === 0,
      `got ${printVoided.status} ${printVoided.json?.code ?? ''}`);

    const completed = await call('/api/staff/orders', {
      method: 'POST',
      body: {
        type: 'table',
        location: table.id,
        items: [{ id: a.id, quantity: 1 }],
        note: 'e2e completed void fixture'
      }
    });
    const completedId = completed.json?.order?.id ?? null;
    for (const status of ['preparing', 'ready', 'delivered']) {
      await call(`/api/orders/${completedId}/status`, { method: 'POST', body: { status } });
    }
    const deliveredBefore = readRows('SELECT delivered_at, status FROM ORDERS WHERE id = ?', completedId)[0];
    const voidCompleted = await call(`/api/orders/${completedId}/void`, {
      method: 'POST',
      body: { reason: 'e2e completed void' }
    });
    const completedRow = readRows('SELECT delivered_at, status, voided_at, void_reason FROM ORDERS WHERE id = ?', completedId)[0];
    check('the manager can void an order that was already Completed',
      voidCompleted.status === 200 && completedRow?.status === 'delivered' &&
      completedRow?.delivered_at === deliveredBefore?.delivered_at &&
      completedRow?.void_reason === 'e2e completed void' && !!completedRow?.voided_at,
      `got ${voidCompleted.status}`);
    const historyCompleted = await call(`/api/history?ref=${encodeURIComponent(completedId ?? '')}`);
    check('  ...and it stays in history marked with the preserved completion stamp',
      historyCompleted.json?.orders?.some((o) =>
        o.id === completedId && o.voided_at === completedRow?.voided_at &&
        o.delivered_at === deliveredBefore?.delivered_at));

    const normal = await call('/api/staff/orders', {
      method: 'POST',
      body: { type: 'table', location: table.id, items: [{ id: a.id, quantity: 1 }] }
    });
    const normalId = normal.json?.order?.id ?? null;
    const normalPrint = await call(`/api/orders/${normalId}/print`, { method: 'POST' });
    check('a normal receipt still prints after the void checks',
      normalPrint.status === 200 && normalPrint.json?.print_number === 1 && normalPrint.json?.reprint === false,
      `got ${normalPrint.status} ${JSON.stringify(normalPrint.json)}`);
    for (const status of ['preparing', 'ready', 'delivered']) {
      await call(`/api/orders/${normalId}/status`, { method: 'POST', body: { status } });
    }
  }
}

/* 8. The QR codes. */
group('8. QR codes');
{
  const target = `${BASE_URL}/t/${TABLES[0]?.id ?? 'T1'}`;
  const before = await call(`/qr.svg?target=${encodeURIComponent(target)}`, { anonymous: true });
  check('a code is refused without a staff session', before.status === 401, `got ${before.status}`);

  const svg = await call(`/qr.svg?target=${encodeURIComponent(target)}`);
  check('a code is generated once signed in', svg.status === 200 && svg.text.startsWith('<svg'), `got ${svg.status}`);
  check('  ...as real SVG', svg.text.includes('<path') && svg.text.includes('viewBox'));
  check('  ...encoding the venue address from config, not this test server',
    target.startsWith(BASE_URL) && !target.includes(BASE), target);
  // Correctness of the symbol itself is covered properly by scripts/verify-qr.js.
  const modules = (svg.text.match(/M/g) ?? []).length;
  check('  ...with a plausible number of dark modules', modules > 200, `${modules} modules`);

  /* One card per location, which is what the sheet asks the endpoint for. All 20
     are requested so a location whose id has a character the encoder cannot
     take fails here rather than as a blank square in a print queue. */
  let drawn = 0;
  const undrawn = [];
  for (const loc of LOCATIONS) {
    const url = `${BASE_URL}/${loc.kind === 'room' ? 'room' : 't'}/${loc.id}`;
    const res = await call(`/qr.svg?target=${encodeURIComponent(url)}&label=${encodeURIComponent(loc.label ?? loc.id)}`);
    if (res.status === 200 && res.text.startsWith('<svg')) drawn++;
    else undrawn.push(`${loc.id}:${res.status}`);
  }
  check('all 20 codes render through the endpoint the sheet uses',
    drawn === LOCATIONS.length, `${drawn} of ${LOCATIONS.length}${undrawn.length ? ` (${undrawn.join(' ')})` : ''}`);
}

/* 9. Sign out. */
group('9. Signing out');
{
  const out = await call('/api/auth/logout', { method: 'POST' });
  check('logout succeeds', out.status === 200);
  const after = await call('/api/orders');
  check('  ...and the session is gone', after.status === 401, `got ${after.status}`);
}

/* ------------------------------------------------------------- summary */

console.log(`\n${'='.repeat(46)}`);
if (fail === 0) {
  console.log(`All ${pass} checks passed.\n`);
} else {
  console.log(`${pass} passed, ${fail} failed:\n`);
  for (const f of failures) console.log(`  - ${f}`);
  console.log('');
}
process.exit(fail === 0 ? 0 : 1);
