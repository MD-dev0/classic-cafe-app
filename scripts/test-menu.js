/*
 * Phase 4 — Menu management redesign and real photo mapping checks.
 *
 *   node scripts/test-menu.js        (also part of `npm test`)
 *
 * Part 1 lifts the real menu render functions out of public/assets/js/staff.js
 * and runs them against the Classic Café demo menu mapped through the guest
 * menu-data.js index. Part 2 boots a real server against a fresh temporary
 * Classic Café preview DATA_DIR and checks the staff API contract, image URL
 * responses, role permissions, price changes, photo upload priority/removal and
 * audit rows. It never reads or writes the live data/ folder or an existing
 * DATA_DIR.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, copyFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  GUEST_IMAGE_ALIASES, buildGuestImageIndex, canonicalSlug, findGuestImage,
  guestImageUrl, loadGuestImageIndex, menuImageReport, parseGuestMenuItems,
  withGuestMenuImages
} from '../src/menu-images.js';
import { PHOTO_CARD, PHOTO_LARGE } from '../src/menu-photos.js';

const SCRIPT = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(SCRIPT, '..');
const staffHtml = readFileSync(join(ROOT, 'public', 'staff.html'), 'utf8');
const staffJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'staff.js'), 'utf8');
const brandCss = readFileSync(join(ROOT, 'public', 'assets', 'css', 'brand.css'), 'utf8');
const exampleConfig = JSON.parse(readFileSync(join(ROOT, 'data', 'config.example.json'), 'utf8'));
const demoMenu = JSON.parse(readFileSync(join(ROOT, 'demo', 'classic-cafe', 'menu.json'), 'utf8'));
const guestDataText = readFileSync(join(ROOT, 'public', 'guest-site', 'menu-data.js'), 'utf8');

const fails = [];
function check(name, cond, detail = '') {
  if (cond) {
    console.log(`  ok    ${name}`);
    return;
  }
  fails.push(`${name}${detail ? ` - ${detail}` : ''}`);
  console.log(`  FAIL  ${name}${detail ? `  ${detail}` : ''}`);
}
function section(title) {
  console.log(`\n${title}`);
}
function expectThrows(label, fn, matcher) {
  try {
    fn();
    check(label, false, 'did not throw');
  } catch (err) {
    check(label, matcher ? matcher.test(String(err?.message ?? err)) : true, String(err?.message ?? err));
  }
}

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[c]);

function functionSource(name) {
  const source = staffJs.match(new RegExp(`(?:async )?function ${name}\\([^)]*\\) \\{\\n[\\s\\S]*?\\n\\}`))?.[0] ?? '';
  if (!source) throw new Error(`function ${name}() not found in staff.js`);
  return source;
}

function constSource(name) {
  const source = staffJs.match(new RegExp(`const ${name} = Object\\.freeze\\(\\{[\\s\\S]*?\\n\\}\\);`))?.[0] ?? '';
  if (!source) throw new Error(`const ${name} not found in staff.js`);
  return source;
}

/* ====================================================================== */
/* Part 1 — photo mapping                                                 */
/* ====================================================================== */

section('Photo mapping from the guest menu-data.js source of truth');

const index = loadGuestImageIndex();
const guestItems = parseGuestMenuItems(guestDataText);
const report = menuImageReport(demoMenu.items, index);
const guestWithImage = guestItems.filter((item) => item.image);
const guestWithoutImage = guestItems.filter((item) => !item.image);

check('the guest image index reads every guest menu item', index.items.length === guestItems.length,
  `${index.items.length} vs ${guestItems.length}`);
check('every guest item with an image resolves to an app route',
  index.items.filter((item) => item.imageUrl).length === guestWithImage.length);
check('every resolved image URL starts with /images/ and is a real file',
  index.items.filter((item) => item.imageUrl).every((item) => item.imageUrl.startsWith('/images/')
    && existsSync(join(ROOT, 'public', 'guest-site', item.imageUrl.replace(/^\//, '')))));
check('exact matching reuses the exact guest image path',
  report.matched.every((entry) => entry.imageUrl === `/${guestItems.find((g) => g.slug === entry.guestSlug).image}`));
check('the report accounts for every demo dish',
  report.total === demoMenu.items.length && report.matched.length + report.unmatched.length === report.total,
  `${report.matched.length}+${report.unmatched.length} vs ${report.total}`);
check('the matched count equals the guest items that have photos',
  report.matched.length === demoMenu.items.length - guestWithoutImage.length,
  `${report.matched.length} matched`);
check('the seven approved spelling aliases are declared explicitly',
  Object.keys(GUEST_IMAGE_ALIASES).length === 7 && Object.isFrozen(GUEST_IMAGE_ALIASES)
    && GUEST_IMAGE_ALIASES.frrf === 'firfir'
    && GUEST_IMAGE_ALIASES['tbs-frrf'] === 'tibs-firfir'
    && GUEST_IMAGE_ALIASES['quanta-frrf'] === 'quanta-firfir'
    && GUEST_IMAGE_ALIASES['spreec-juice'] === 'spris-juice'
    && GUEST_IMAGE_ALIASES['water-1-litter'] === 'water-1-liter'
    && GUEST_IMAGE_ALIASES['ambo-mineral-mater'] === 'ambo-mineral-water'
    && GUEST_IMAGE_ALIASES['mozzarell-cheese'] === 'mozzarella-cheese');

const aliasCases = [
  ['frrf', 'firfir', '/images/ai/frrf.jpg'],
  ['Tbs frrf', 'tibs-firfir', '/images/ai/tbs-frrf.jpg'],
  ['Quanta frrf', 'quanta-firfir', '/images/ai/quanta-frrf.jpg'],
  ['Spreec Juice', 'spris-juice', '/images/ai/spreec-juice.jpg'],
  ['Water 1 litter', 'water-1-liter', '/images/ai/water-1-litter.jpg'],
  ['Ambo Mineral Mater', 'ambo-mineral-water', null],
  ['Mozzarell Cheese', 'mozzarella-cheese', '/images/ai/mozzarell-cheese.jpg']
];
for (const [oldName, slug, imageUrl] of aliasCases) {
  const hit = findGuestImage(index, oldName);
  check(`alias "${oldName}" reaches "${slug}" with the exact guest photo`,
    hit?.slug === slug && hit?.via === 'alias' && hit?.imageUrl === imageUrl,
    JSON.stringify(hit));
}

check('water 1/2 litter matches directly and is not an alias',
  findGuestImage(index, 'Water 1/2 litter')?.slug === 'water-1-2-litter'
    && findGuestImage(index, 'Water 1/2 litter')?.via === 'slug'
    && findGuestImage(index, 'Water 1/2 litter')?.imageUrl === '/images/ai/water-1-litter.jpg');
check('unapproved near spellings are not fuzzy-matched',
  findGuestImage(index, 'Firfirr') === null
    && findGuestImage(index, 'Cheese Burgers') === null
    && findGuestImage(index, 'Unknown dish') === null
    && findGuestImage(index, 'Pizza') === null);
check('matching by exact name still works when a guest slug differs',
  (() => {
    const fake = buildGuestImageIndex([{ name: 'Test Dish', slug: 'legacy-slug', image: 'images/ai/egg.jpg' }]);
    const hit = findGuestImage(fake, '  test dish ');
    return hit?.slug === 'legacy-slug' && hit?.via === 'name' && hit?.imageUrl === '/images/ai/egg.jpg';
  })());

const unmatchedNames = report.unmatched.map((entry) => entry.name).sort();
check('the nine guest dishes without a photo stay unmatched with a reason',
  unmatchedNames.length === guestWithoutImage.length
    && unmatchedNames.every((name) => guestWithoutImage.some((g) => g.name === name))
    && report.unmatched.every((entry) => entry.reason === 'guest menu has no image'),
  unmatchedNames.join(', '));

const notMutation = demoMenu.items.map((item) => ({ ...item }));
const mapped = withGuestMenuImages(notMutation, index);
check('withGuestMenuImages fills mapped photos without mutating the source',
  mapped.find((i) => i.id === 1)?.image_url === '/images/photos/combo.jpg'
    && mapped.find((i) => i.name.en === 'Noodles Combo')?.image_url === null
    && (notMutation.find((i) => i.id === 1)?.image_url ?? null) === null);
check('explicit built-in and manager-upload photos always win over the mapping',
  withGuestMenuImages([
    { id: 1, name: { en: 'Combo' }, image_url: '/menu-photo/menu-1-v1-abcd1234.webp' },
    { id: 2, name: { en: 'Classic Pizza' }, image_url: '/assets/photos/beef-tibs-v2.webp' },
    { id: 3, name: { en: 'Combo' }, image_url: null }
  ], index).map((item) => item.image_url).join('|') ===
    '/menu-photo/menu-1-v1-abcd1234.webp|/assets/photos/beef-tibs-v2.webp|/images/photos/combo.jpg');
check('a malformed, absolute, external or missing guest path is never invented',
  guestImageUrl('images/../config.json') === null
    && guestImageUrl('/images/photos/combo.jpg') === null
    && guestImageUrl('https://example.test/x.jpg') === null
    && guestImageUrl('images/ai/does-not-exist.jpg') === null
    && guestImageUrl(null) === null);
check('canonical slug matches the public staff slug rule',
  canonicalSlug('Rice with sauce & meat') === 'rice-with-sauce-meat'
    && canonicalSlug('Water 1/2 litter') === 'water-1-2-litter');

/* ====================================================================== */
/* Part 2 — Menu UI render, filters, counts, search, categories, layout    */
/* ====================================================================== */

section('Menu UI markup and responsive layout');

for (const id of [
  'menuTitle', 'menuSummary', 'menuStatus', 'pauseSw', 'pauseSwLabel', 'pauseExplanation',
  'stockSearch', 'stockSearchLabel', 'menuCategory', 'menuCategoryLabel', 'menuFilters',
  'menuCount', 'menuList'
]) {
  check(`staff.html carries #${id}`, staffHtml.includes(`id="${id}"`));
}
check('menu markup has no hardcoded rows, dish count or sample prices',
  !/\b116\b/.test(staffHtml.match(/<section[^>]*id="panel-menu"[\s\S]*?<\/section>/)?.[0] ?? '')
    && !/2495|1285/.test(staffHtml.match(/<section[^>]*id="panel-menu"[\s\S]*?<\/section>/)?.[0] ?? ''));

const phase4Start = brandCss.indexOf('Phase 4');
const phase4 = phase4Start >= 0 ? brandCss.slice(phase4Start) : '';
check('Phase 4 stylesheet section is present', phase4.length > 0);
check('desktop 900+ is a real management table',
  /\.staff \.menu__table \{/.test(phase4)
    && /\.staff \.menu__table tr\.menu__row \{\s*display: table-row;/.test(phase4)
    && /\.staff \.menu__th--actions \{ width: 240px; \}/.test(phase4));
check('desktop table keeps compact spacing and readable controls',
  /\.staff \.menu__table th \{[\s\S]*?padding: 10px 12px;/.test(phase4)
    && /\.staff \.menu__table td \{[\s\S]*?padding: 10px 12px;/.test(phase4)
    && /\.staff \.menu__price \{[\s\S]*?font-variant-numeric: tabular-nums;/.test(phase4));
check('under 900 rows become dish cards with a fixed 4:3 thumbnail',
  /@media \(max-width: 899px\) \{[\s\S]*?\.staff \.menu__table tr\.menu__row \{\s*display: grid;[\s\S]*?grid-template-columns: 92px minmax\(0, 1fr\) auto;[\s\S]*?'photo dish price'/.test(phase4)
    && /\.staff \.menu__table \.menu__photo \{\s*width: 92px;\s*height: 69px;\s*aspect-ratio: 4 \/ 3;/.test(phase4)
    && /\.staff \.menu__cell--photo \{ grid-area: photo; \}/.test(phase4));
check('768px tablet cards widen the photo and keep the layout uncramped',
  /@media \(min-width: 700px\) and \(max-width: 899px\) \{[\s\S]*?\.staff \.menu__table tr\.menu__row \{[\s\S]*?grid-template-columns: 120px minmax\(0, 1fr\) auto;/.test(phase4)
    && /\.staff \.menu__table \.menu__photo \{\s*width: 120px;\s*height: 90px;\s*aspect-ratio: 4 \/ 3;/.test(phase4));
check('card availability and manager actions stack full width and stay easy to tap',
  /\.staff \.menu__cell--stock \.menu__state \{ width: 100%; \}/.test(phase4)
    && /\.staff \.menu__actions \{ justify-content: flex-start; \}/.test(phase4)
    && /\.staff \.menu__actions \.menu__pricebtn \{ flex: 1 1 130px; \}/.test(phase4));
check('every menu control meets the 44px touch floor',
  /\.staff \.menu__filter \{[\s\S]*?min-height: 44px;/.test(phase4)
    && /\.staff \.menu__pricebtn \{[\s\S]*?min-height: 44px;/.test(phase4)
    && /\.staff \.menu__state \{[\s\S]*?min-height: 44px;/.test(phase4)
    && /\.staff \.menutools input,[\s\S]*?min-height: 44px;/.test(phase4)
    && /\.staff \.menu__clear \{[\s\S]*?min-height: 44px;/.test(phase4)
    && /\.staff \.menu__pause \{ min-height: 44px; \}/.test(phase4));
check('price and photo dialogs open as right drawers and full-screen on phones',
  /\.staff dialog#priceDialog,\s*\.staff dialog#photoDialog \{[\s\S]*?position: fixed;[\s\S]*?inset: 0 0 0 auto;[\s\S]*?width: min\(440px, 100vw\);/.test(phase4)
    && /@media \(max-width: 699px\) \{[\s\S]*?\.staff dialog#priceDialog,\s*\.staff dialog#photoDialog \{[\s\S]*?inset: 0;[\s\S]*?width: 100vw;/.test(phase4));
check('Phase 4 CSS uses shared tokens only (no literal hex colours)',
  !/#[0-9a-fA-F]{3,8}\b/.test(phase4));
check('Phase 4 CSS does not hide overflow with overflow-x: hidden',
  !/overflow-x\s*:\s*hidden/.test(phase4));
check('Phase 4 CSS has no fixed width above a phone viewport',
  ![...phase4.matchAll(/(?:^|\n)\s*(?:min-width|width):\s*(\d+)px/g)]
    .some((match) => Number(match[1]) > 350));

/* ---------------------------------------------------------- render harness */

const menuPrelude = [
  constSource('MENU_STATE_TEXT'),
  constSource('MENU_MANAGE_TEXT'),
  constSource('PRICE_TEXT'),
  constSource('PHOTO_TEXT'),
  functionSource('formatWholeBirr'),
  functionSource('canEditPrices'),
  functionSource('canEditPhotos'),
  functionSource('menuStateOf'),
  functionSource('menuThumbHtml'),
  functionSource('menuRow'),
  functionSource('renderMenuFilters'),
  functionSource('renderMenuList'),
  functionSource('stockHaystack'),
  functionSource('refreshMenuCount'),
  functionSource('clearMenuFilters')
].join('\n\n');

const menuFactory = new Function(
  'state', 'escapeHtml', '$',
  `${menuPrelude}
   return {
     renderMenuList, renderMenuFilters, menuRow, menuThumbHtml, menuStateOf,
     stockHaystack, refreshMenuCount, clearMenuFilters, canEditPrices, canEditPhotos
   };`
);

class FakeElement {
  constructor(id = '') {
    this.id = id;
    this._innerHTML = '';
    this.textContent = '';
    this.value = '';
    this.dataset = {};
    this.attrs = {};
    this.hidden = false;
    this.disabled = false;
    this.open = false;
  }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(value) { this._innerHTML = String(value); }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  close() { this.open = false; }
  showModal() { this.open = true; }
  focus() {}
  click() {}
}

function makeI18n() {
  return {
    code: 'en',
    secondaryLanguage: 'am',
    t(path) {
      const value = path.split('.').reduce((node, key) => (node == null ? undefined : node[key]), exampleConfig.copy);
      if (value == null) return path;
      if (typeof value === 'string') return value;
      return value.en ?? Object.values(value)[0] ?? '';
    },
    pick(name) {
      if (!name) return '';
      if (typeof name === 'string') return name;
      return name.en ?? Object.values(name)[0] ?? '';
    },
    secondaryOf(name) { return name?.am ?? ''; }
  };
}

function demoMappedMenu() {
  const items = withGuestMenuImages(demoMenu.items, index).map((item) => ({
    ...item,
    stockState: 'available',
    available: true,
    soldOut: false
  }));
  return { categories: demoMenu.categories, items };
}

function makeMenuHarness({ role = 'manager', menu = demoMappedMenu() } = {}) {
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, new FakeElement(id));
    return elements.get(id);
  };
  const state = {
    config: { currency: { symbol: 'Br' } },
    i18n: makeI18n(),
    staff: { role },
    forcedPassword: false,
    menu,
    stockQuery: '',
    menuCategory: 'all',
    menuAvailability: 'all'
  };
  const api = menuFactory(state, escapeHtml, $);
  return { state, api, $, menu };
}

function filterState(html) {
  return html.split('<button').slice(1).map((chunk) => ({
    id: chunk.match(/data-menu-filter="([^"]+)"/)?.[1] ?? '',
    pressed: chunk.match(/aria-pressed="([^"]+)"/)?.[1] ?? '',
    count: Number(chunk.match(/menu__filtercount">(\d+)</)?.[1] ?? NaN)
  }));
}

function rowIds(html) {
  return [...html.matchAll(/<tr class="menu__row[^>]*data-item="([^"]+)"/g)].map((match) => Number(match[1]));
}

function findByName(menu, name) {
  return menu.items.find((item) => item.name?.en === name);
}

section('Real data renders, availability filters and counts');

{
  const h = makeMenuHarness();
  const menu = h.menu;
  const combo = findByName(menu, 'Combo');
  const classic = findByName(menu, 'Classic Pizza');
  const tea = findByName(menu, 'Tea');
  combo.stockState = 'low'; combo.available = true; combo.soldOut = false;
  classic.stockState = 'finished'; classic.available = false; classic.soldOut = true;
  tea.stockState = 'finished'; tea.available = false; tea.soldOut = true;

  h.api.renderMenuList();
  const total = menu.items.length;
  const finished = menu.items.filter((item) => item.stockState === 'finished').length;
  const low = menu.items.filter((item) => item.stockState === 'low').length;
  check('the header summary uses the real API item and finished counts',
    h.$('menuSummary').textContent.includes(`${total} dishes`)
      && h.$('menuSummary').textContent.includes(`${finished} marked sold out`),
    h.$('menuSummary').textContent);
  check('category navigation is built from the real categories',
    /<option value="all">All categories<\/option>/.test(h.$('menuCategory').innerHTML)
      && menu.categories.every((cat) => h.$('menuCategory').innerHTML.includes(`value="${cat.id}"`))
      && h.$('menuCategory').value === 'all');

  const filters = filterState(h.$('menuFilters').innerHTML);
  const byId = Object.fromEntries(filters.map((f) => [f.id, f]));
  check('all four availability filters are present and All is selected',
    filters.map((f) => f.id).join(',') === 'all,available,low,finished' && byId.all.pressed === 'true');
  check('availability counts are accurate for the real menu states',
    byId.all.count === total
      && byId.available.count === total - finished - low
      && byId.low.count === low
      && byId.finished.count === finished,
    JSON.stringify(byId));
  check('the result count matches the unfiltered API data',
    h.$('menuCount').textContent.includes(String(total))
      && rowIds(h.$('menuList').innerHTML).length === total);

  h.state.menuAvailability = 'finished';
  h.api.renderMenuList();
  const finishedRows = rowIds(h.$('menuList').innerHTML);
  check('the Finished filter shows only finished dishes',
    finishedRows.length === finished
      && finishedRows.includes(classic.id)
      && finishedRows.includes(tea.id)
      && !finishedRows.includes(combo.id));
  check('the active filter is marked pressed for assistive tech',
    filterState(h.$('menuFilters').innerHTML).find((f) => f.id === 'finished')?.pressed === 'true');

  h.state.menuAvailability = 'low';
  h.api.renderMenuList();
  check('the Running low filter shows only low dishes',
    rowIds(h.$('menuList').innerHTML).join(',') === String(combo.id));

  h.state.menuAvailability = 'available';
  h.api.renderMenuList();
  const availableRows = rowIds(h.$('menuList').innerHTML);
  check('the Available filter shows only available dishes',
    availableRows.length === total - finished - low
      && !availableRows.includes(combo.id)
      && !availableRows.includes(classic.id));
}

section('Search and category filtering with live counts');

{
  const h = makeMenuHarness();
  const menu = h.menu;
  const haystack = (item) => {
    const category = menu.categories.find((cat) => cat.id === item.category);
    return `${Object.values(item.name).join(' ')} ${Object.values(category?.name ?? {}).join(' ')} ${item.price} Br`.toLowerCase();
  };

  h.state.stockQuery = 'tuna';
  h.api.renderMenuList();
  const expectedTuna = menu.items.filter((item) => haystack(item).includes('tuna'));
  const tunaIds = rowIds(h.$('menuList').innerHTML);
  check('search filters by dish name case-insensitively against real data',
    tunaIds.length === expectedTuna.length
      && expectedTuna.every((item) => tunaIds.includes(item.id))
      && tunaIds.length < menu.items.length,
    `${tunaIds.length} vs ${expectedTuna.length}`);
  const tunaFilters = filterState(h.$('menuFilters').innerHTML);
  const tunaTotal = tunaFilters.find((f) => f.id === 'all')?.count ?? -1;
  const stateSum = tunaFilters.filter((f) => f.id !== 'all').reduce((sum, f) => sum + f.count, 0);
  check('availability counts narrow to the search pool accurately',
    tunaTotal === expectedTuna.length && stateSum === expectedTuna.length);

  const pizza = menu.categories.find((cat) => cat.name?.en === 'Pizza') ?? menu.categories[0];
  h.state.stockQuery = '';
  h.state.menuCategory = pizza.id;
  h.api.renderMenuList();
  const expectedPizza = menu.items.filter((item) => item.category === pizza.id);
  const pizzaIds = rowIds(h.$('menuList').innerHTML);
  check('category navigation filters to that section only',
    pizzaIds.length === expectedPizza.length
      && expectedPizza.every((item) => pizzaIds.includes(item.id))
      && h.$('menuCategory').value === pizza.id);
  const pizzaFilters = filterState(h.$('menuFilters').innerHTML);
  check('category totals and filter counts match the filtered pool',
    (pizzaFilters.find((f) => f.id === 'all')?.count ?? -1) === expectedPizza.length
      && pizzaFilters.filter((f) => f.id !== 'all').reduce((sum, f) => sum + f.count, 0) === expectedPizza.length);

  h.state.stockQuery = 'tuna';
  h.api.renderMenuList();
  const expectedCombo = expectedPizza.filter((item) => haystack(item).includes('tuna'));
  const comboIds = rowIds(h.$('menuList').innerHTML);
  check('search and category combine',
    comboIds.length === expectedCombo.length && expectedCombo.every((item) => comboIds.includes(item.id)));

  h.state.stockQuery = 'no-such-dish';
  h.api.renderMenuList();
  check('an empty result shows the existing no-match copy and a clear-filters action',
    h.$('menuList').innerHTML.includes('menu__empty')
      && h.$('menuList').innerHTML.includes('data-menu-clear')
      && h.$('menuCount').textContent.includes('0')
      && h.$('menuList').innerHTML.includes('Clear filters'));
  h.state.menuAvailability = 'finished';
  h.$('stockSearch').value = 'no-such-dish';
  h.api.clearMenuFilters();
  check('clear filters resets search, category and availability to All',
    h.state.stockQuery === '' && h.state.menuCategory === 'all' && h.state.menuAvailability === 'all'
      && h.$('stockSearch').value === ''
      && rowIds(h.$('menuList').innerHTML).length === menu.items.length);
}

section('Thumbnails, fallback and role actions in rows');

{
  const h = makeMenuHarness({ role: 'manager' });
  const menu = h.menu;
  const combo = findByName(menu, 'Combo');
  const noPhoto = findByName(menu, 'Noodles Combo');
  check('a matched dish gets the exact guest photo URL through image_url',
    combo.image_url === '/images/photos/combo.jpg'
      && h.api.menuThumbHtml(combo).includes('src="/images/photos/combo.jpg"'));
  check('an unmatched dish stays on a neutral placeholder with no fabricated image',
    noPhoto.image_url === null
      && h.api.menuThumbHtml(noPhoto).includes('menu__photo menu__photo--empty')
      && !h.api.menuThumbHtml(noPhoto).includes('<img'));
  const thumbSource = functionSource('menuThumbHtml');
  check('menuThumbHtml never hardcodes guest-site image paths',
    !/images\/(?:ai|photos)|guest-site|\/images\//.test(thumbSource)
      && thumbSource.includes('item.image_url'));
  check('the thumbnail frame reserves a fixed 4:3 ratio and lazy-loads',
    /width="64"/.test(h.api.menuThumbHtml(combo))
      && /height="48"/.test(h.api.menuThumbHtml(combo))
      && /loading="lazy"/.test(h.api.menuThumbHtml(combo))
      && /decoding="async"/.test(h.api.menuThumbHtml(combo)));

  const managerRow = h.api.menuRow(combo);
  const managerAddRow = h.api.menuRow(noPhoto);
  check('manager row carries Change price and Change/Add photo actions',
    managerRow.includes('data-price="1"') && managerRow.includes('Change price')
      && managerRow.includes('data-photo="1"') && managerRow.includes('Change photo')
      && managerAddRow.includes('data-photo="61"') && managerAddRow.includes('Add photo'));
  check('manager row carries the availability select and all row fields',
    managerRow.includes('data-stock="1"')
      && /<option value="available"/.test(managerRow)
      && /<option value="low"/.test(managerRow)
      && /<option value="finished"/.test(managerRow)
      && managerRow.includes(`Br ${combo.price}`));

  for (const role of ['kitchen', 'waiter', 'owner']) {
    const hr = makeMenuHarness({ role });
    const row = hr.api.menuRow(combo);
    check(`${role} gets no price or photo management controls`,
      !row.includes('data-price=') && !row.includes('data-photo=')
        && !row.includes('Change price') && !row.includes('Add photo') && !row.includes('Change photo'));
  }
  const kitchenRow = makeMenuHarness({ role: 'kitchen' }).api.menuRow(combo);
  check('kitchen keeps the availability select only', kitchenRow.includes('data-stock="1"'));
  check('price/photo helpers are manager-only',
    makeMenuHarness({ role: 'manager' }).api.canEditPrices()
      && makeMenuHarness({ role: 'manager' }).api.canEditPhotos()
      && ['waiter', 'kitchen', 'owner'].every((role) => {
        const r = makeMenuHarness({ role });
        return !r.api.canEditPrices() && !r.api.canEditPhotos();
      }));
  const roleTabsSource = staffJs.match(/const ROLE_TABS = \{[\s\S]*?\n\};/)?.[0] ?? '';
  const roleTabs = new Function(`${roleTabsSource}\nreturn ROLE_TABS;`)();
  check('waiter has no Menu tab and owner has no tabs',
    !roleTabs.waiter.includes('menu') && roleTabs.owner.length === 0
      && roleTabs.kitchen.includes('menu') && roleTabs.manager.includes('menu'));
  const menuUiSource = [
    constSource('MENU_MANAGE_TEXT'),
    functionSource('renderMenuList'),
    functionSource('renderMenuFilters'),
    functionSource('menuRow')
  ].join('\n');
  check('menu rendering carries no hardcoded item count or sample prices',
    !/\b116\b/.test(menuUiSource) && !/2495|1285|725/.test(menuUiSource));
}

section('Photo removal refreshes the affected item from the stock API');

const removalPrelude = [
  menuPrelude,
  functionSource('photoItem'),
  functionSource('refreshMenuItemImage'),
  functionSource('releasePhotoSource'),
  functionSource('photoSaveError'),
  functionSource('paintPhotoDialog'),
  functionSource('closePhotoEditor'),
  functionSource('removePhoto')
].join('\n\n');

const removalFactory = new Function(
  'state', 'escapeHtml', '$', 'apiJson', 'toast', 'showLogin', 'window',
  `${removalPrelude}
   return { removePhoto, refreshMenuItemImage };`
);

function makeRemovalHarness() {
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, new FakeElement(id));
    return elements.get(id);
  };
  const menu = demoMappedMenu();
  const freshMenu = demoMappedMenu();
  for (const [id, upload] of [
    [1, '/menu-photo/menu-1-v1-abcd1234.webp'],
    [61, '/menu-photo/menu-61-v1-abcd1234.webp']
  ]) {
    menu.items.find((item) => item.id === id).image_url = upload;
  }
  const state = {
    config: { currency: { symbol: 'Br' } },
    i18n: makeI18n(),
    staff: { role: 'manager' },
    forcedPassword: false,
    menu,
    stockQuery: '',
    menuCategory: 'all',
    menuAvailability: 'all',
    photo: {
      open: false, itemId: null, confirmRemove: false, busy: false,
      action: null, error: '', image: null, crop: null, release: null
    }
  };
  const calls = [];
  const toasts = [];
  const window = {
    scrollX: 0,
    scrollY: 0,
    scrollCalls: [],
    scrollTo(x, y) { this.scrollCalls.push([x, y]); this.scrollX = x; this.scrollY = y; }
  };
  let loginCount = 0;
  const api = removalFactory(
    state,
    escapeHtml,
    $,
    async (path, options = {}) => {
      calls.push({ path, method: options.method ?? 'GET', body: options.body });
      if (options.method === 'PATCH' && /^\/api\/menu\/items\/\d+$/.test(path)) {
        return { item: { id: Number(path.split('/').pop()), price: 0, image_url: null } };
      }
      if (path === '/api/menu/stock') {
        return {
          categories: freshMenu.categories,
          items: freshMenu.items.map((item) => ({ ...item }))
        };
      }
      throw new Error(`unexpected API call ${path}`);
    },
    (msg, tone) => toasts.push({ msg, tone }),
    () => { loginCount += 1; },
    window
  );
  const beginRemove = (itemId) => {
    state.photo.open = true;
    state.photo.itemId = itemId;
    state.photo.confirmRemove = true;
    state.photo.busy = false;
    state.photo.action = null;
    state.photo.error = '';
    state.photo.image = null;
    state.photo.crop = null;
    state.photo.release = null;
    $('photoDialog').open = true;
  };
  return {
    state, api, $, menu, freshMenu, calls, toasts, window, beginRemove,
    get loginCount() { return loginCount; }
  };
}

{
  const h = makeRemovalHarness();
  const combo = findByName(h.menu, 'Combo');
  h.state.stockQuery = 'Combo';
  h.state.menuCategory = 'pizza';
  h.state.menuAvailability = 'available';
  h.$('stockSearch').value = 'Combo';
  h.window.scrollX = 17;
  h.window.scrollY = 438;
  h.beginRemove(combo.id);
  await h.api.removePhoto();

  check('removing an uploaded photo refreshes the item through GET /api/menu/stock',
    h.calls.length === 2
      && h.calls[0].path === `/api/menu/items/${combo.id}`
      && h.calls[0].method === 'PATCH'
      && h.calls[0].body === JSON.stringify({ photo: null })
      && h.calls[1].path === '/api/menu/stock'
      && h.calls[1].method === 'GET');
  check('a matched dish immediately shows the mapped guest-menu image again',
    combo.image_url === '/images/photos/combo.jpg'
      && h.$('menuList').innerHTML.includes('src="/images/photos/combo.jpg"')
      && !h.$('menuList').innerHTML.includes('menu-photo/menu-1'));
  check('photo removal preserves search, category, availability filter and scroll',
    h.state.stockQuery === 'Combo' && h.state.menuCategory === 'pizza'
      && h.state.menuAvailability === 'available'
      && h.$('stockSearch').value === 'Combo'
      && h.$('menuCategory').value === 'pizza'
      && filterState(h.$('menuFilters').innerHTML).find((f) => f.id === 'available')?.pressed === 'true'
      && h.window.scrollCalls.length === 1
      && h.window.scrollCalls[0][0] === 17 && h.window.scrollCalls[0][1] === 438);
  check('the photo dialog closes and the removal toast still fires',
    h.state.photo.open === false && h.toasts.length === 1
      && h.toasts[0].msg.includes('Combo') && h.loginCount === 0);
  check('the browser refresh helper contains no photo mapping logic',
    /\/api\/menu\/stock/.test(functionSource('refreshMenuItemImage'))
      && !/images\/|\/images\/|guestImage|menu-data\.js/.test(functionSource('refreshMenuItemImage')));
}

{
  const h = makeRemovalHarness();
  const noodles = findByName(h.menu, 'Noodles Combo');
  h.state.stockQuery = 'Noodles Combo';
  h.state.menuCategory = 'noodles-combo';
  h.state.menuAvailability = 'available';
  h.$('stockSearch').value = 'Noodles Combo';
  h.window.scrollX = 3;
  h.window.scrollY = 921;
  h.beginRemove(noodles.id);
  await h.api.removePhoto();
  const html = h.$('menuList').innerHTML;
  const row61 = html.match(/<tr class="menu__row[^>]*data-item="61"[\s\S]*?<\/tr>/)?.[0] ?? '';

  check('an unmatched dish stays on the neutral placeholder after removal',
    noodles.image_url === null
      && row61.includes('menu__photo menu__photo--empty')
      && !row61.includes('<img')
      && !row61.includes('menu-photo/menu-61'));
  check('unmatched removal also preserves search, category, filter and scroll',
    h.state.stockQuery === 'Noodles Combo' && h.state.menuCategory === 'noodles-combo'
      && h.state.menuAvailability === 'available'
      && h.$('stockSearch').value === 'Noodles Combo'
      && h.$('menuCategory').value === 'noodles-combo'
      && filterState(h.$('menuFilters').innerHTML).find((f) => f.id === 'available')?.pressed === 'true'
      && h.window.scrollCalls.length === 1
      && h.window.scrollCalls[0][0] === 3 && h.window.scrollCalls[0][1] === 921);
}

/* ====================================================================== */
/* Part 3 — fresh temporary Classic Café preview server                   */
/* ====================================================================== */

const ACCOUNTS = [
  { username: 'menumanager', name: 'Menu Manager', role: 'manager', password: 'menu-manager-test-7a1c' },
  { username: 'menukitchen', name: 'Menu Kitchen', role: 'kitchen', password: 'menu-kitchen-test-4b2e' },
  { username: 'menuwaiter', name: 'Menu Waiter', role: 'waiter', password: 'menu-waiter-test-9d3f' },
  { username: 'menuowner', name: 'Menu Owner', role: 'owner', password: 'menu-owner-test-2e8a' }
];

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of [
    'DATA_DIR', 'DEMO_MODE', 'PUBLIC_BASE_URL', 'QR_BASE_URL', 'STAFF_PASSWORD_HASH',
    'BACKUP_ROOT', 'BACKUP_COPY_DIR', 'TRUST_PROXY', 'ORDER_LIMIT_MAX', 'ORDER_LIMIT_WINDOW_MIN',
    'PUBLIC_MENU_LIMIT_MAX', 'PUBLIC_MENU_LIMIT_WINDOW_MIN'
  ]) delete env[key];
  return { ...env, ...extra };
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolvePort(port));
    });
  });
}

function hashAccounts(dataDir) {
  const script = `
    import { hashPassword } from './src/auth.js';
    const passwords = JSON.parse(process.argv[1]);
    const out = {};
    for (const [username, password] of Object.entries(passwords)) out[username] = hashPassword(password);
    console.log('HASHES:' + JSON.stringify(out));
  `;
  const passwords = Object.fromEntries(ACCOUNTS.map((account) => [account.username, account.password]));
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script, JSON.stringify(passwords)], {
    cwd: ROOT,
    env: cleanEnv({ DATA_DIR: dataDir }),
    encoding: 'utf8'
  });
  if (run.status !== 0) throw new Error(`hash child failed: ${run.stderr}`);
  const line = run.stdout.split(/\r?\n/).find((entry) => entry.startsWith('HASHES:'));
  if (!line) throw new Error('hash child printed no hashes');
  return JSON.parse(line.slice('HASHES:'.length));
}

function webpFixture(width, height, size = 128) {
  const buf = Buffer.alloc(Math.max(size, 32));
  buf.write('RIFF', 0, 'latin1');
  buf.writeUInt32LE(Math.max(0, buf.length - 8), 4);
  buf.write('WEBP', 8, 'latin1');
  buf.write('VP8X', 12, 'latin1');
  buf.writeUInt32LE(10, 16);
  const w = width - 1;
  const h = height - 1;
  buf[24] = w & 0xff;
  buf[25] = (w >> 8) & 0xff;
  buf[26] = (w >> 16) & 0xff;
  buf[27] = h & 0xff;
  buf[28] = (h >> 8) & 0xff;
  buf[29] = (h >> 16) & 0xff;
  return buf;
}

function photoPayload({ card = PHOTO_CARD, large = PHOTO_LARGE, cardSize = 128, largeSize = 256 } = {}) {
  return {
    card: webpFixture(card.width, card.height, cardSize).toString('base64'),
    large: webpFixture(large.width, large.height, largeSize).toString('base64')
  };
}

async function runIntegration() {
  section('Fresh temporary Classic Café preview: API, images, permissions, edits');

  const root = mkdtempSync(join(tmpdir(), 'classic-cafe-menu-phase4-'));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  const demoConfig = JSON.parse(readFileSync(join(ROOT, 'demo', 'classic-cafe', 'config.json'), 'utf8'));
  copyFileSync(join(ROOT, 'demo', 'classic-cafe', 'menu.json'), join(dataDir, 'menu.json'));
  writeFileSync(join(dataDir, 'config.json'), `${JSON.stringify(demoConfig, null, 2)}\n`);
  const hashes = hashAccounts(dataDir);
  const seededConfig = {
    ...demoConfig,
    staff: ACCOUNTS.map((account) => ({
      username: account.username,
      name: account.name,
      role: account.role,
      passwordHash: hashes[account.username]
    }))
  };
  writeFileSync(join(dataDir, 'config.json'), `${JSON.stringify(seededConfig, null, 2)}\n`);

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let output = '';
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: cleanEnv({ HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dataDir }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });

  const api = async (path, { method = 'GET', body, cookie } = {}) => {
    const headers = { connection: 'close' };
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const parsed = await res.json().catch(() => ({}));
    return { status: res.status, body: parsed, cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] };
  };
  const rawGet = async (path) => {
    const res = await fetch(`${base}${path}`, { headers: { connection: 'close' } });
    return { status: res.status, headers: res.headers, body: Buffer.from(await res.arrayBuffer()) };
  };
  const login = async (account) => {
    const res = await api('/api/auth/login', {
      method: 'POST',
      body: { username: account.username, password: account.password }
    });
    if (res.status !== 200) throw new Error(`${account.username} login failed: ${res.status} ${JSON.stringify(res.body)}`);
    return res.cookie;
  };
  const readAudit = () => {
    const db = new DatabaseSync(join(dataDir, 'orders.db'), { readOnly: true });
    db.exec('PRAGMA busy_timeout = 10000');
    try {
      return db.prepare('SELECT * FROM AUDIT_LOG ORDER BY id').all();
    } finally {
      db.close();
    }
  };
  const readDbMenuImage = (id) => {
    const db = new DatabaseSync(join(dataDir, 'orders.db'), { readOnly: true });
    db.exec('PRAGMA busy_timeout = 10000');
    try {
      return db.prepare('SELECT image_url FROM MENU_ITEMS WHERE id = ?').get(id)?.image_url ?? null;
    } finally {
      db.close();
    }
  };
  const readMenuFile = () => JSON.parse(readFileSync(join(dataDir, 'menu.json'), 'utf8'));

  try {
    let ready = false;
    for (let i = 0; i < 120; i += 1) {
      try {
        const res = await fetch(`${base}/healthz`, { headers: { connection: 'close' } });
        if (res.ok) { ready = true; break; }
      } catch { /* waiting for boot */ }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 150));
    }
    if (!ready) throw new Error(`server did not answer\n${output}`);

    const manager = await login(ACCOUNTS[0]);
    const kitchen = await login(ACCOUNTS[1]);
    const waiter = await login(ACCOUNTS[2]);
    const owner = await login(ACCOUNTS[3]);

    const menuFileBefore = readFileSync(join(dataDir, 'menu.json'));
    const stockRead = await api('/api/menu/stock', { cookie: manager });
    check('manager reads the staff menu contract', stockRead.status === 200);
    const items = stockRead.body.items ?? [];
    const expectedReport = menuImageReport(demoMenu.items, index);
    check('the fresh preview dataset has every demo dish from the actual menu',
      items.length === demoMenu.items.length && stockRead.body.categories.length === demoMenu.categories.length);
    check('mapped image_url values are supplied through the existing staff payload',
      items.filter((item) => typeof item.image_url === 'string' && item.image_url.startsWith('/images/')).length
        === expectedReport.matched.length
      && items.filter((item) => item.image_url === null).length === expectedReport.unmatched.length);
    check('no new mapping field was added to the staff item shape',
      items.every((item) => !Object.prototype.hasOwnProperty.call(item, 'guestImageUrl')
        && !Object.prototype.hasOwnProperty.call(item, 'guest_image_url')));

    const comboItem = items.find((item) => item.id === 1);
    const noodlesItem = items.find((item) => item.name?.en === 'Noodles Combo');
    const aliasGuestItem = guestItems.find((item) => item.slug === 'firfir');
    const firfirItem = items.find((item) => item.name?.en === 'Firfir');
    check('a mapped dish uses the exact guest menu image path',
      comboItem?.image_url === `/${guestItems.find((item) => item.slug === 'combo').image}`
        && firfirItem?.image_url === `/${aliasGuestItem.image}`);
    check('an unmatched demo dish keeps image_url null for the neutral placeholder',
      noodlesItem?.image_url === null);
    check('reading the staff menu does not rewrite menu.json or MENU_ITEMS with demo photo paths',
      readFileSync(join(dataDir, 'menu.json')).equals(menuFileBefore)
        && readDbMenuImage(1) === null
        && readDbMenuImage(firfirItem.id) === null);

    const imageUrls = [...new Set(items.map((item) => item.image_url).filter(Boolean))];
    let available = 0;
    let badContentType = 0;
    for (const url of imageUrls) {
      const res = await rawGet(url);
      if (res.status === 200 && res.body.length > 0) available += 1;
      if (!(res.headers.get('content-type') ?? '').startsWith('image/')) badContentType += 1;
    }
    check('every mapped image URL resolves through the existing server routes',
      imageUrls.length > 0 && available === imageUrls.length && badContentType === 0,
      `${available}/${imageUrls.length}, bad types ${badContentType}`);

    const publicBefore = await api('/api/public/menu');
    check('the public menu shape is unchanged and exposes no shipped guest image fields',
      publicBefore.status === 200
        && publicBefore.body.items.every((item) => Object.keys(item).sort().join(',')
          === 'cardPhotoUrl,categoryId,id,largePhotoUrl,name,price,slug,stock')
        && publicBefore.body.items.every((item) => item.cardPhotoUrl === null && item.largePhotoUrl === null));

    /* Roles and permissions. */
    check('kitchen can read the staff menu', (await api('/api/menu/stock', { cookie: kitchen })).status === 200);
    check('waiter can read the staff stock list but waiter UI has no Menu tab',
      (await api('/api/menu/stock', { cookie: waiter })).status === 200);
    check('owner is refused the staff menu', (await api('/api/menu/stock', { cookie: owner })).status === 403);

    const priceEdit = (cookie, body) => api('/api/menu/items/1', { method: 'PATCH', cookie, body });
    for (const [label, cookie] of [['kitchen', kitchen], ['waiter', waiter], ['owner', owner]]) {
      const refused = await priceEdit(cookie, { price: comboItem.price + 1 });
      check(`${label} cannot change price or photo`,
        refused.status === 403 && refused.body.code === 'FORBIDDEN');
    }
    const availability = (cookie, state) => api('/api/menu/items/1/availability', {
      method: 'POST', cookie, body: { state }
    });
    check('waiter cannot change availability',
      (await availability(waiter, 'low')).status === 403);
    check('owner cannot change availability',
      (await availability(owner, 'low')).status === 403);
    check('kitchen can change availability only',
      (await availability(kitchen, 'low')).status === 200);
    check('manager can change availability', (await availability(manager, 'available')).status === 200);

    /* Price changes and validation. */
    const oldPrice = comboItem.price;
    const badPrices = await Promise.all([0, 100001, 1.5, '10'].map((price) => priceEdit(manager, { price })));
    check('price validation is preserved: non-whole, zero and over-limit values are refused',
      badPrices.every((res) => res.status === 400 && res.body.code === 'BAD_PRICE'));
    const newPrice = oldPrice + 1;
    const priceSaved = await priceEdit(manager, { price: newPrice });
    const stockAfterPrice = await api('/api/menu/stock', { cookie: manager });
    const menuAfterPrice = readMenuFile();
    check('manager can change a price through the existing PATCH route',
      priceSaved.status === 200
        && priceSaved.body.item.price === newPrice
        && stockAfterPrice.body.items.find((item) => item.id === 1)?.price === newPrice
        && menuAfterPrice.items.find((item) => item.id === 1)?.price === newPrice
        && readAudit().some((row) => row.action === 'menu.price_changed' && row.subject === '1'
          && JSON.parse(row.after_json).price === newPrice));

    /* Photo upload priority, validation and removal. */
    const tooBigCard = photoPayload({ card: { width: 481, height: 360 } });
    const badPhoto = await priceEdit(manager, { photo: tooBigCard });
    check('photo canvas validation is preserved (480x360 / 1024x768 WebP)',
      badPhoto.status === 400 && badPhoto.body.code === 'PHOTO_WRONG_SIZE');

    const uploaded = await priceEdit(manager, { photo: photoPayload() });
    const uploadUrl = uploaded.body?.item?.image_url ?? '';
    const staffAfterUpload = await api('/api/menu/stock', { cookie: manager });
    const publicAfterUpload = await api('/api/public/menu');
    const uploadedFile = uploadUrl.split('/').pop();
    const servedUpload = await rawGet(uploadUrl);
    const uploadAudit = readAudit().filter((row) => row.action === 'menu.photo_changed'
      && row.subject === '1' && JSON.parse(row.after_json ?? '{}').photo === uploadUrl).pop();
    check('manager can upload a WebP photo pair under DATA_DIR',
      uploaded.status === 200
        && /^\/menu-photo\/menu-1-v\d+-[a-f0-9]{8}\.webp$/.test(uploadUrl)
        && existsSync(join(dataDir, 'menu-photos', uploadedFile))
        && existsSync(join(dataDir, 'menu-photos', uploadedFile.replace(/\.webp$/, '-lg.webp')))
        && servedUpload.status === 200 && servedUpload.headers.get('content-type') === 'image/webp'
        && uploadAudit?.actor === 'menumanager'
        && uploadAudit?.role === 'manager');
    const afterUploadFile = readMenuFile().items.find((item) => item.id === 1);
    check('a manager-uploaded photo wins over the guest photo mapping',
      staffAfterUpload.body.items.find((item) => item.id === 1)?.image_url === uploadUrl
        && publicAfterUpload.body.items.find((item) => item.id === 1)?.cardPhotoUrl === uploadUrl
        && afterUploadFile?.photo === uploadUrl
        && afterUploadFile?.price === newPrice);

    const removed = await priceEdit(manager, { photo: null });
    const staffAfterRemove = await api('/api/menu/stock', { cookie: manager });
    const publicAfterRemove = await api('/api/public/menu');
    const removedAudit = readAudit().filter((row) => row.action === 'menu.photo_changed'
      && row.subject === '1' && JSON.parse(row.after_json ?? '{}').photo === null).pop();
    check('manager can remove a photo and the demo mapping returns as the guest fallback',
      removed.status === 200
        && removed.body.item.image_url === null
        && staffAfterRemove.body.items.find((item) => item.id === 1)?.image_url === '/images/photos/combo.jpg'
        && publicAfterRemove.body.items.find((item) => item.id === 1)?.cardPhotoUrl === null
        && readMenuFile().items.find((item) => item.id === 1)?.photo === undefined
        && removedAudit?.actor === 'menumanager');

    /* Availability through the existing route and real audit rows. */
    const finished = await availability(kitchen, 'finished');
    const stockAfterFinished = await api('/api/menu/stock', { cookie: manager });
    check('kitchen availability change is persisted and returned by the staff API',
      finished.status === 200 && finished.body.stockState === 'finished'
        && stockAfterFinished.body.items.find((item) => item.id === 1)?.stockState === 'finished'
        && stockAfterFinished.body.items.find((item) => item.id === 1)?.available === false
        && readAudit().some((row) => row.action === 'menu.availability_changed' && row.subject === '1'
          && row.actor === 'menukitchen' && JSON.parse(row.after_json).state === 'finished'));
    await availability(manager, 'available');
  } finally {
    if (child.exitCode === null) child.kill();
    await new Promise((resolveExit) => {
      if (child.exitCode !== null) return resolveExit();
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* gone */ }
      }, 5000);
      child.once('exit', () => { clearTimeout(timer); resolveExit(); });
    });
  }
}

try {
  await runIntegration();
} catch (err) {
  fails.push(`integration run threw: ${err?.stack ?? err}`);
  console.log(`  FAIL  integration run threw: ${err?.message ?? err}`);
}

console.log(`\n  test-menu: ${fails.length === 0 ? 'ok' : `${fails.length} failure(s)`}`);
if (fails.length) {
  for (const fail of fails) console.log(`    FAIL  ${fail}`);
  process.exit(1);
}
