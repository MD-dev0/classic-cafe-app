/*
 * One-off recovery: rebuild data/menu.json from the seeded database plus the
 * per-diet tags recorded before the file was damaged.
 *
 * The database holds every item, all four translations, prices, categories and
 * availability. The one thing it does not store is `diet`, which src/db.js
 * merges in from menu.json at read time, so those values are listed here.
 *
 * Validates the rebuilt object completely before it writes anything, and keeps
 * the damaged file as .bak so a second mistake is recoverable.
 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs';

const LANGS = ['en', 'am', 'af', 'so'];

const DIET = {
  101: 'vegan', 102: 'vegan', 103: 'vegetarian', 104: 'vegan', 105: 'vegetarian',
  201: 'vegetarian', 202: 'vegan', 203: 'halal',
  301: 'halal', 302: 'vegan', 303: 'vegan', 304: 'vegan', 305: 'halal', 306: 'halal', 307: 'halal',
  401: 'halal', 402: 'halal', 403: 'halal', 404: 'halal',
  501: 'halal', 502: 'halal', 503: 'halal', 504: 'halal', 505: 'halal',
  601: 'vegetarian', 602: 'vegetarian', 603: 'vegetarian', 604: 'vegan',
  701: 'vegan', 702: 'vegan', 703: 'vegan', 704: 'vegan',
  801: 'vegan', 802: 'vegan', 803: 'vegan'
};

/* One photograph brief per dish, written as a shot list: what the dish is, the
   angle, and the one detail that makes it recognisable as this dish. Private
   notes for whoever shoots the menu - they are never rendered for a guest. */
const BRIEFS = {
  101: 'a black clay jebena pouring dark buna into a small white siini, steam rising',
  102: 'two siini and one jebena on a woven mesob, popcorn and roasted grain scattered on the mat',
  103: 'a banana-leaf packet of kolo opened on a newspaper, chickpeas spilling onto a tray',
  104: 'a glass of dark amber cheqa over ice with a lemon slice, condensation on the glass',
  105: 'a thin tea glass of milky tea, a steel teapot and one sugar cube on a saucer',

  201: 'two golden samosas broken open on a plate, meat and onion filling spilling out, lime beside them',
  202: 'a bowl of cubed avocado, tomato and onion dressed in oil and dusted with berbere',
  203: 'a wide bowl of clear lamb shurba with a slick of red oil on top, coriander and charred flatbread',

  301: 'a clay bowl of dark red doro wat with a whole bone-in chicken leg on top, a halved egg beside it',
  302: 'a shallow bowl of thick split-lentil stew, oil glistening on the surface, a scoop on rolled injera',
  303: 'a white bowl of smooth chickpea stew swirled with clarified butter, a red berbere spoon beside it',
  304: 'shredded collard greens glistening with garlic and oil, dusted with berbere, heaped on injera',
  305: 'minced raw beef worked with mitmita in a clay bowl, a coil of spiced butter melting on top, warm injera',
  306: 'a copper bowl of dark red beg wat with a whole lamb shank, green pepper and tomato on the rim',
  307: 'a bowl of dark beef stew flecked with butter, a piece of bone in the centre, butter melting on top',

  401: 'a hot charcoal pan of sizzling beef cubes with green pepper and onion, tongs lifting one piece',
  402: 'cubes of lamb shoulder charred on the edges, resting on rosemary and grilled onion on a metal tray',
  403: 'a whole tilapia scored and blistered on the grill, opened flat, a charred lemon half beside it',
  404: 'a shared platter of grilled lamb, beef and chicken with sliced tomato and onion, seen from above',

  501: 'a full plate of fried injera, scrambled eggs, sliced avocado and cubed pineapple, seen from above',
  502: 'a tall burger in a toasted bun, the patty crusted dark, melted cheese running down, on a board with fries',
  503: 'a triple-decker sandwich cut into triangles, chicken, bacon and salad visible at the cut edge',
  504: 'a fillet of grilled tilapia on a bed of chips with lemon, a little pot of tartar sauce beside it',
  505: "a slice of shepherd's pie with the crumb topping browned, minced beef and berbere at the cut",

  601: 'a thick ring of ambasha brushed with honey, cut and pulled apart so the layers show, on a brass tray',
  602: 'three pieces of baklava stacked to show the layers, honey and ground pistachio visible, one bitten',
  603: 'a slice of cheesecake with dark tej caramel running down the side, a crumb scattered on the plate',
  604: 'a fan of sliced mango, papaya, watermelon and pineapple on a white plate with a few mint leaves',

  701: 'a tall glass of thick orange mango juice with a straw, a half mango and a spoon beside it',
  702: 'a stemmed glass of pink fruit cocktail with a paper umbrella and an orange slice, on the bar',
  703: 'a tall glass of pale lime and mint over crushed ice, mint and lime at the glass, condensation running',
  704: 'cold soft drink bottles in an ice bucket, one open and sweating, labels facing the camera',

  801: "a bottle of Harar met'a darkening in an ice bucket with a filled glass beside it, foam just gone",
  802: 'a cold lager bottle beside a glass beaded with condensation, foam settling, on a brass bar top',
  803: 'a glass of red wine mid-pour, the bottle half out of frame, a dark table and low light'
};

/* ------------------------------------------------------------ read source */

const db = new DatabaseSync('data/orders.db');

const i18n = new Map();
for (const r of db.prepare('SELECT * FROM MENU_ITEM_I18N').all()) {
  if (!i18n.has(r.menu_item_id)) i18n.set(r.menu_item_id, {});
  i18n.get(r.menu_item_id)[r.lang] = { name: r.name, description: r.description };
}

const catI18n = new Map();
for (const r of db.prepare('SELECT * FROM CATEGORY_I18N').all()) {
  if (!catI18n.has(r.category_id)) catI18n.set(r.category_id, {});
  catI18n.get(r.category_id)[r.lang] = r.name;
}

const categories = db
  .prepare('SELECT * FROM CATEGORIES ORDER BY sort, id')
  .all()
  .map((c) => ({ id: c.id, name: catI18n.get(c.id) ?? {} }));

const items = db
  .prepare('SELECT * FROM MENU_ITEMS ORDER BY id')
  .all()
  .map((r) => {
    // Each row holds name and description in separate columns; menu.json wants
    // two parallel lang -> string maps, the same shape readMenu() serves.
    const rows = i18n.get(r.id) ?? {};
    const names = {};
    const descs = {};
    for (const [lang, v] of Object.entries(rows)) {
      names[lang] = v.name;
      descs[lang] = v.description;
    }
    return {
      id: r.id,
      category: r.category,
      name: names.en ? names : { en: r.name },
      description: descs.en ? descs : { en: r.description },
      price: r.price,
      available: !!r.available,
      diet: DIET[r.id] ?? null,
      photoNote: BRIEFS[r.id] ?? null
    };
  });

db.close();

/* -------------------------------------------------------------- validate */

const problems = [];
if (items.length !== 35) problems.push(`expected 35 items, got ${items.length}`);
if (categories.length !== 8) problems.push(`expected 8 categories, got ${categories.length}`);

for (const item of items) {
  for (const l of LANGS) {
    if (typeof item.name?.[l] !== 'string' || !item.name[l].trim()) {
      problems.push(`item ${item.id}: name.${l} missing`);
    }
    if (typeof item.description?.[l] !== 'string') {
      problems.push(`item ${item.id}: description.${l} missing`);
    }
  }
  if (!Number.isFinite(item.price) || item.price <= 0) problems.push(`item ${item.id}: bad price`);
  if (!categories.some((c) => c.id === item.category)) {
    problems.push(`item ${item.id}: unknown category "${item.category}"`);
  }
  if (!['halal', 'vegetarian', 'vegan'].includes(item.diet)) {
    problems.push(`item ${item.id}: bad diet "${item.diet}"`);
  }
  if (typeof item.photoNote !== 'string' || item.photoNote.length < 25) {
    problems.push(`item ${item.id}: photoNote missing or too short`);
  }
}

for (const cat of categories) {
  for (const l of LANGS) {
    if (typeof cat.name?.[l] !== 'string' || !cat.name[l].trim()) {
      problems.push(`category ${cat.id}: name.${l} missing`);
    }
  }
}

const unavailable = items.filter((i) => !i.available).map((i) => i.id);
if (unavailable.join(',') !== '305,505') {
  problems.push(`expected 305 and 505 sold out, got ${unavailable.join(',') || 'none'}`);
}

if (problems.length) {
  console.error(`\n  REFUSING TO WRITE — ${problems.length} problem(s):`);
  for (const p of problems) console.error(`    ${p}`);
  process.exit(1);
}

/* ----------------------------------------------------------------- write */

const menu = {
  _readme:
    'The menu. Edit this file and run `npm run reseed`. Past orders are left alone: an order is a ' +
    'record of what somebody was served and should not change when the menu is edited.\n\n' +
    'name          every language, required. A name is what a guest asks for and what the ' +
    'kitchen hears, so it is never worth translating badly.\n' +
    'description   may be given in a subset of languages; the rest fall back to the first one. ' +
    'copy.itemDescriptionLanguages in config.json says which.\n' +
    'diet          halal, vegetarian or vegan. "halal" is the house default and is not tagged in ' +
    'the app; the other two are called out, because that is the useful information.\n' +
    'photo         optional, local file only, under ' +
    '"public/assets/photos/<versioned-filename>.webp". Version the filename: /assets/ is served ' +
    'immutable for a year, so a re-shoot under the same name would not reach a guest who had ' +
    'already loaded the page. No external image URLs.\n' +
    'photoNote     what the photograph should show, written as a shot list. Private: never shown ' +
    'to a guest and never sent to a browser, /api/menu strips it. It is what you or your ' +
    'photographer shoot from. Set `photo` and clear the note. A dish with no photograph is a ' +
    'clean text row: no box, no gap, no "coming soon" badge. There is deliberately no ' +
    'illustration fallback either, because a drawn icon per dish says nothing about the food.\n' +
    'available     false keeps the item on the menu but marks it finished for the day.',

  categories,
  items
};

copyFileSync('data/menu.json', 'data/menu.json.bak');
writeFileSync('data/menu.json', `${JSON.stringify(menu, null, 2)}\n`);

console.log(`  Rebuilt data/menu.json: ${items.length} items, ${categories.length} categories.`);
console.log(`  All ${LANGS.length} languages present, every price and diet checked,`);
console.log(`  every photoNote written. Damaged file kept as data/menu.json.bak.`);
