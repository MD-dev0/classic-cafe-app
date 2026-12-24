/*
 * Phase 3 New Order composer checks.
 *
 *   node scripts/test-composer.js        (also part of `npm test`)
 *
 * No server, no browser and no new dependency. The real composer render and
 * send functions are lifted verbatim out of public/assets/js/staff.js and run
 * against fixture config/menu data, so table choices, category/search
 * filtering, availability, quantities, notes, errors and receipt redirect are
 * tested as the code actually behaves. Static checks pin the markup contract,
 * the English-only constants block and the desktop/tablet/phone rules.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(SCRIPT, '..');
const staffHtml = readFileSync(join(ROOT, 'public', 'staff.html'), 'utf8');
const staffJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'staff.js'), 'utf8');
const brandCss = readFileSync(join(ROOT, 'public', 'assets', 'css', 'brand.css'), 'utf8');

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

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[c]);

function functionSource(name) {
  const source = staffJs.match(new RegExp(`(?:async )?function ${name}\\([^)]*\\) \\{\\n[\\s\\S]*?\\n\\}`))?.[0] ?? '';
  if (!source) throw new Error(`function ${name}() not found in staff.js`);
  return source;
}

const composerTextSource = staffJs.match(/const COMPOSER_TEXT = Object\.freeze\(\{[\s\S]*?\n\}\);/)?.[0] ?? '';
const composerLimitSource = staffJs.match(/const composerLimit = \(\) => \{[\s\S]*?\n\};/)?.[0] ?? '';
const receiptRolesSource = staffJs.match(/^const RECEIPT_ROLES = .*$/m)?.[0] ?? '';

const composerFunctions = [
  'composerTables', 'composerItemName', 'composerHaystack',
  'composerItem', 'composerFinished', 'composerTotal', 'composerTableLabel',
  'composerPlaceName', 'syncComposerPlace', 'paintComposerChrome',
  'setComposerReview', 'openComposer', 'closeComposer', 'setComposerType',
  'openComposerReview', 'closeComposerReview', 'composerAdd', 'composerDishHtml',
  'renderComposer', 'loadComposerMenu', 'sendComposer'
].map(functionSource).join('\n\n');

/* ------------------------------------------------------------------ fake DOM */

class FakeElement {
  constructor(id = '') {
    this.id = id;
    this._innerHTML = '';
    this.textContent = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.placeholder = '';
    this.dataset = {};
    this.attrs = {};
    this.children = [];
    this.focused = false;
    this.scrollTop = 0;
    this.className = '';
    const classes = new Set();
    this.classList = {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      toggle: (name, force) => {
        const on = force === undefined ? !classes.has(name) : !!force;
        if (on) classes.add(name);
        else classes.delete(name);
        return on;
      },
      contains: (name) => classes.has(name)
    };
  }

  get innerHTML() { return this._innerHTML; }
  set innerHTML(value) {
    this._innerHTML = String(value);
    this.children = [];
  }

  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  append(...nodes) { this.children.push(...nodes); }

  querySelectorAll(selector) {
    if (selector === '[data-table-id]') {
      return this.children.filter((child) => child && child.dataset
        && Object.prototype.hasOwnProperty.call(child.dataset, 'tableId'));
    }
    return [];
  }

  focus() { this.focused = true; }
}

const MENU = {
  categories: [
    { id: 'pizza', name: { en: 'Pizza' } },
    { id: 'burger', name: { en: 'Burger' } },
    { id: 'drinks', name: { en: 'Drinks' } }
  ],
  items: [
    { id: 1, category: 'pizza', name: { en: 'Combo' }, price: 2495, stockState: 'finished', available: false },
    { id: 2, category: 'pizza', name: { en: 'Classic Pizza' }, price: 1285, stockState: 'low', available: true },
    { id: 3, category: 'burger', name: { en: 'Beef Burger' }, price: 725, stockState: 'available', available: true },
    { id: 4, category: 'drinks', name: { en: 'Tea' }, price: 80, stockState: 'available', available: true }
  ]
};

const TABLES = [
  { id: 'A1', label: 'Garden A' },
  { id: 'B2', number: '2' },
  { id: 'C3', label: 'Window 3' }
];

function makeI18n() {
  return {
    code: 'en',
    secondaryLanguage: 'am',
    t(path) {
      if (path === 'guest.tableLabel') return 'Table';
      return path;
    },
    pick(name) {
      if (!name) return '';
      if (typeof name === 'string') return name;
      return name.en ?? Object.values(name)[0] ?? '';
    },
    secondaryOf() { return ''; }
  };
}

function makeConfig(overrides = {}) {
  return {
    currency: { symbol: 'Br', decimals: 0 },
    service: { noteCharacterLimit: 14 },
    locations: { tables: TABLES.map((t) => ({ ...t })) },
    ...overrides
  };
}

function makeHarness({ config = makeConfig(), staff = { role: 'waiter' }, forcedPassword = false } = {}) {
  const elements = new Map();
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, new FakeElement(id));
    return elements.get(id);
  };
  const document = {
    createElement: () => new FakeElement(),
    getElementById: (id) => get(id)
  };
  const $ = (id) => get(id);
  get('composer').hidden = true;
  get('composerReviewScrim').hidden = true;
  const state = {
    config,
    i18n: makeI18n(),
    money: (amount) => `${config.currency.symbol} ${amount}`,
    staff,
    forcedPassword,
    composer: {
      open: false,
      type: 'table',
      table: '',
      query: '',
      category: 'all',
      review: false,
      note: '',
      cart: new Map(),
      menu: null,
      loading: false,
      sending: false,
      error: ''
    }
  };
  const location = { href: '' };
  let loggedOut = 0;
  let apiImpl = async (path) => {
    if (path === '/api/menu/stock') return MENU;
    throw new Error(`unexpected API call: ${path}`);
  };
  const calls = [];
  const apiJson = async (path, options) => {
    calls.push({ path, options });
    return apiImpl(path, options);
  };
  const showLogin = () => { loggedOut += 1; };

  const factory = new Function(
    'state', 'escapeHtml', '$', 'document', 'location', 'apiJson', 'showLogin',
    `${composerTextSource}\n${composerLimitSource}\n${receiptRolesSource}\n\n${composerFunctions}
     return {
       openComposer, closeComposer, setComposerType, composerAdd, composerDishHtml,
       renderComposer, loadComposerMenu, sendComposer, paintComposerChrome,
       syncComposerPlace, openComposerReview, closeComposerReview,
       setComposerReview, composerTotal, composerPlaceName, composerFinished
     };`
  );
  const api = factory(state, escapeHtml, $, document, location, apiJson, showLogin);

  return {
    state, api, $, location, calls,
    get loggedOut() { return loggedOut; },
    setApi(fn) { apiImpl = fn; },
    async flush() { await new Promise((resolvePromise) => setImmediate(resolvePromise)); }
  };
}

/* -------------------------------------------------------------- static checks */

section('Composer markup and constants');

const composerStart = staffHtml.indexOf('<div class="composer" id="composer"');
const composerEnd = staffHtml.indexOf('price editor (manager only)', composerStart);
const composerMarkup = composerStart >= 0 && composerEnd > composerStart
  ? staffHtml.slice(composerStart, composerEnd)
  : '';

const composerIds = [
  'composer', 'composerPanel', 'composerTitle', 'composerClose', 'composerWhereTitle',
  'composerTypeLabel', 'composerTypeTable', 'composerTypeTakeaway',
  'composerTableField', 'composerTableLabel', 'composerTablePick',
  'composerMenuTitle', 'composerSearchLabel', 'composerSearch',
  'composerCategories', 'composerMenu', 'composerSummary',
  'composerReviewScrim', 'composerReviewTitle', 'composerReviewClose',
  'composerSummaryBody', 'composerCartTitle', 'composerSummaryPlace',
  'composerCart', 'composerCartEmpty', 'composerNoteLabel', 'composerNote',
  'composerNoteCount', 'composerError', 'composerTotalLabel', 'composerTotal',
  'composerSend', 'composerBar', 'composerBarCount', 'composerBarMeta',
  'composerReviewBtn'
];
for (const id of composerIds) {
  check(`staff.html carries #${id}`, composerMarkup.includes(`id="${id}"`));
}
check('composer keeps table/takeaway only', /id="composerTypeTable"/.test(composerMarkup)
  && /id="composerTypeTakeaway"/.test(composerMarkup)
  && !/composerTypeRoom|data-order-type="room"/.test(composerMarkup));
check('composer has no customer profile fields', !/type="(?:tel|email)"/i.test(composerMarkup)
  && !/\b(?:id|name)="[^"]*(?:customer|phone|email|address)/i.test(composerMarkup));
check('table selection is a dynamic group, not a hard-coded select list',
  /id="composerTablePick"[^>]*role="group"/.test(composerMarkup)
  && !/id="composerTablePick"[^>]*<option/.test(composerMarkup)
  && !/Table 1<\/button>[\s\S]*Table 10<\/button>/.test(staffJs));
check('composer has a two-pane main and order summary', composerMarkup.includes('class="composer__main"')
  && composerMarkup.includes('class="composer__summary"')
  && composerMarkup.includes('class="composer__bar"'));
check('composer has a dedicated review sheet header and scrim',
  composerMarkup.includes('class="composer__summaryhead"') && composerMarkup.includes('id="composerReviewScrim"'));
check('COMPOSER_TEXT is one frozen English constants block',
  /const COMPOSER_TEXT = Object\.freeze\(\{/.test(composerTextSource)
  && composerTextSource.includes("reviewTitle: 'Review order'")
  && composerTextSource.includes("whereTitle: 'Where is it going?'")
  && composerTextSource.includes("add: 'Add'"));
check('the send payload endpoint and request shape are unchanged',
  /apiJson\('\/api\/staff\/orders'/.test(functionSource('sendComposer'))
  && /type: c\.type, items, note/.test(functionSource('sendComposer'))
  && /if \(c\.type === 'table'\) body\.location = c\.table/.test(functionSource('sendComposer')));
check('receipt redirect still uses the server order id',
  /location\.href = `\/staff\/receipt\?id=\$\{encodeURIComponent\(order\.id\)\}`/.test(functionSource('sendComposer')));
check('composer still gates waiter and manager only',
  /RECEIPT_ROLES\.includes\(state\.staff\?\.role\) \|\| state\.forcedPassword/.test(functionSource('openComposer'))
  && /RECEIPT_ROLES = \['waiter', 'manager'\]/.test(staffJs));
check('note character limit remains server-configurable', /state\.config\?\.service\?\.noteCharacterLimit/.test(composerLimitSource)
  && composerLimitSource.length > 0);

/* ------------------------------------------------------------- render pipeline */

section('Tables, search, categories and availability');

{
  const h = makeHarness();
  h.state.composer.open = true;
  h.state.composer.type = 'table';
  h.state.composer.table = 'A1';
  h.state.composer.menu = MENU;
  h.api.paintComposerChrome();
  h.api.renderComposer();

  const tableButtons = h.$('composerTablePick').children.filter((c) => c.dataset.tableId);
  check('configured tables become selectable buttons', tableButtons.length === 3 && tableButtons[0].textContent === 'Garden A'
    && tableButtons[1].textContent === 'Table 2' && tableButtons[2].textContent === 'Window 3');
  check('the first configured table starts selected', tableButtons[0].getAttribute('aria-pressed') === 'true'
    && tableButtons[1].getAttribute('aria-pressed') === 'false');
  check('summary names the chosen table', h.$('composerSummaryPlace').textContent === 'Garden A');

  const twelve = Array.from({ length: 12 }, (_, i) => ({ id: `T${i + 1}`, label: `Table ${i + 1}` }));
  const h12 = makeHarness({ config: makeConfig({ locations: { tables: twelve } }) });
  h12.state.composer.open = true;
  h12.state.composer.table = 'T12';
  h12.api.paintComposerChrome();
  check('table grid follows any configured count, not a fixed ten',
    h12.$('composerTablePick').children.length === 12
    && h12.$('composerTablePick').children[11].dataset.tableId === 'T12');

  const hZero = makeHarness({ config: makeConfig({ locations: { tables: [] } }) });
  hZero.state.composer.open = true;
  hZero.api.paintComposerChrome();
  check('no configured tables falls back to takeaway', hZero.state.composer.type === 'takeaway'
    && hZero.$('composerTypeTable').disabled === true
    && hZero.$('composerTableField').hidden === true);

  const h18n = makeHarness();
  h18n.state.i18n.t = (path) => (path === 'guest.tableLabel' ? 'ጠረጴዛ' : path);
  h18n.state.composer.open = true;
  h18n.state.composer.table = 'B2';
  h18n.api.paintComposerChrome();
  const localized = h18n.$('composerTablePick').children.find((c) => c.dataset.tableId === 'B2');
  check('table fallback label uses the existing i18n table word', localized?.textContent === 'ጠረጴዛ 2');

  const cats = () => h.$('composerCategories').innerHTML;
  check('category chips cover all sections plus All', ['All', 'Pizza', 'Burger', 'Drinks'].every((name) => cats().includes(name))
    && /data-composer-category="all"[^>]*aria-pressed="true"/.test(cats()));

  h.state.composer.category = 'pizza';
  h.api.renderComposer();
  check('category selection filters the menu', h.$('composerMenu').innerHTML.includes('Classic Pizza')
    && !h.$('composerMenu').innerHTML.includes('Beef Burger')
    && !h.$('composerMenu').innerHTML.includes('Tea'));

  h.state.composer.category = 'all';
  h.state.composer.query = 'tea';
  h.api.renderComposer();
  check('search filters by dish name case-insensitively', h.$('composerMenu').innerHTML.includes('Tea')
    && !h.$('composerMenu').innerHTML.includes('Pizza')
    && !h.$('composerMenu').innerHTML.includes('Beef Burger'));

  h.state.composer.query = 'no-such-dish';
  h.api.renderComposer();
  check('empty search result shows the existing no-match copy', h.$('composerMenu').innerHTML.includes('No dish matches that.'));

  h.state.composer.query = '';
  h.api.renderComposer();
  const menuHtml = h.$('composerMenu').innerHTML;
  check('available and low dishes can be added', /data-dish="2"[\s\S]*?composer__low[^>]*>Running low/.test(menuHtml)
    && menuHtml.includes('data-cart-plus="2"') && menuHtml.includes('data-cart-plus="3"'));
  const finishedRow = menuHtml.slice(menuHtml.indexOf('data-dish="1"'), menuHtml.indexOf('data-dish="2"'));
  check('finished dish shows Finished + Unavailable and has no add button',
    finishedRow.includes('composer__finished') && finishedRow.includes('Finished')
    && finishedRow.includes('Unavailable') && !finishedRow.includes('data-cart-plus'));

  h.api.composerAdd(1, 1);
  check('adding a finished dish is refused', !h.state.composer.cart.has('1'));
  h.api.composerAdd(2, 1);
  check('adding an available low dish works', h.state.composer.cart.get('2') === 1);
}

section('Quantity controls, type selection, note and review sheet');

{
  const h = makeHarness();
  h.api.openComposer();
  await h.flush();
  check('waiter can open the composer and load the stock menu', h.state.composer.open === true
    && h.$('composer').hidden === false && h.state.composer.menu?.items?.length === 4);
  check('open composer starts with table type and all categories', h.state.composer.type === 'table'
    && h.state.composer.category === 'all' && h.state.composer.review === false);

  h.api.composerAdd(2, 1);
  h.api.composerAdd(2, 1);
  check('quantity changes update the cart and total', h.state.composer.cart.get('2') === 2
    && h.api.composerTotal() === 2570);
  check('menu row becomes minus / count / plus stepper', /data-dish="2"[\s\S]*?data-cart-minus="2"[\s\S]*?class="count"[^>]*>2<[\s\S]*?data-cart-plus="2"/.test(h.$('composerMenu').innerHTML));
  check('cart line, total and sticky bar show the amount and place',
    h.$('composerCart').innerHTML.includes('Classic Pizza') && h.$('composerCart').innerHTML.includes('Br 2570')
    && h.$('composerTotal').textContent === 'Br 2570'
    && h.$('composerBarCount').textContent === '2 items'
    && h.$('composerBarMeta').textContent === 'Garden A · Br 2570'
    && h.$('composerReviewBtn').disabled === false
    && h.$('composerReviewBtn').textContent === 'Review order');

  h.api.composerAdd(2, -1);
  check('minus reduces quantity', h.state.composer.cart.get('2') === 1);
  h.api.composerAdd(2, -1);
  check('last minus removes the cart line', !h.state.composer.cart.has('2') && h.$('composerReviewBtn').disabled === true
    && h.$('composerBarCount').textContent === 'No items yet');

  h.api.composerAdd(3, 1);
  h.api.setComposerType('takeaway');
  check('takeaway type hides table choice and updates summary/bar', h.state.composer.type === 'takeaway'
    && h.$('composerTableField').hidden === true
    && h.$('composerTypeTakeaway').getAttribute('aria-pressed') === 'true'
    && h.$('composerSummaryPlace').textContent === 'Takeaway'
    && h.$('composerBarMeta').textContent === 'Takeaway · Br 725');
  h.api.setComposerType('table');
  h.state.composer.table = 'C3';
  h.api.syncComposerPlace();
  check('choosing another configured table updates the summary', h.$('composerSummaryPlace').textContent === 'Window 3'
    && h.$('composerTableField').hidden === false);

  h.api.openComposerReview();
  check('review sheet opens with scrim and focuses its close control',
    h.state.composer.review === true && h.$('composer').classList.contains('composer--review')
    && h.$('composerReviewScrim').hidden === false && h.$('composerReviewClose').focused === true);
  h.api.closeComposerReview();
  check('review sheet closes back to the menu bar',
    h.state.composer.review === false && !h.$('composer').classList.contains('composer--review')
    && h.$('composerReviewScrim').hidden === true && h.$('composerReviewBtn').focused === true);

  h.state.composer.note = 'hi';
  h.api.renderComposer();
  check('note count reflects trimmed length against the configured limit',
    h.$('composerNoteCount').textContent === '2 of 14 characters' && h.$('composerNoteCount').dataset.tone === ''
    && h.$('composerSend').disabled === false);
  h.state.composer.note = '123456789012345';
  h.api.renderComposer();
  check('over-limit note shows the limit error and disables send',
    h.$('composerNoteCount').textContent === '15 of 14 characters'
    && h.$('composerNoteCount').dataset.tone === 'bad'
    && h.$('composerError').hidden === false
    && h.$('composerError').textContent.includes('longer than 14 characters')
    && h.$('composerSend').disabled === true);
}

section('Role gates and submission');

{
  for (const [label, opts] of [
    ['kitchen cannot open the composer', { staff: { role: 'kitchen' } }],
    ['owner cannot open the composer', { staff: { role: 'owner' } }],
    ['a forced-password session cannot open the composer', { staff: { role: 'waiter' }, forcedPassword: true }]
  ]) {
    const h = makeHarness(opts);
    h.api.openComposer();
    check(label, h.state.composer.open === false && h.$('composer').hidden === true && h.calls.length === 0);
  }

  const manager = makeHarness({ staff: { role: 'manager' } });
  manager.api.openComposer();
  await manager.flush();
  check('manager can open the composer', manager.state.composer.open === true && manager.calls[0]?.path === '/api/menu/stock');

  const h = makeHarness();
  h.api.openComposer();
  await h.flush();
  h.state.composer.type = 'table';
  h.state.composer.table = 'A1';
  h.state.composer.note = 'no onions';
  h.api.composerAdd(2, 1);
  h.api.composerAdd(2, 1);
  h.api.composerAdd(4, 1);
  h.setApi(async (path) => {
    if (path === '/api/staff/orders') return { order: { id: 'CC-0042' } };
    return MENU;
  });
  await h.api.sendComposer();
  const orderCall = h.calls.find((call) => call.path === '/api/staff/orders');
  const sentBody = orderCall ? JSON.parse(orderCall.options.body) : null;
  check('send posts the existing body shape to the staff orders endpoint',
    orderCall?.options?.method === 'POST'
    && JSON.stringify(sentBody) === JSON.stringify({
      type: 'table',
      items: [{ id: 2, quantity: 2 }, { id: 4, quantity: 1 }],
      note: 'no onions',
      location: 'A1'
    }), orderCall ? orderCall.options.body : 'no POST');
  check('success redirects to the receipt with the server order id',
    h.location.href === '/staff/receipt?id=CC-0042');

  const takeaway = makeHarness();
  takeaway.api.openComposer();
  await takeaway.flush();
  takeaway.api.setComposerType('takeaway');
  takeaway.api.composerAdd(3, 1);
  takeaway.setApi(async (path) => {
    if (path === '/api/staff/orders') return { order: { id: 'CC-0043' } };
    return MENU;
  });
  await takeaway.api.sendComposer();
  const awayCall = takeaway.calls.find((call) => call.path === '/api/staff/orders');
  check('takeaway send omits location and redirects to its receipt',
    JSON.stringify(JSON.parse(awayCall.options.body)) === JSON.stringify({
      type: 'takeaway', items: [{ id: 3, quantity: 1 }], note: ''
    }) && takeaway.location.href === '/staff/receipt?id=CC-0043');
}

section('Errors preserve the cart and refresh stale stock');

{
  const h = makeHarness();
  h.api.openComposer();
  await h.flush();
  h.api.composerAdd(2, 1);
  h.state.composer.note = 'keep me';

  h.setApi(async (path) => {
    if (path === '/api/staff/orders') {
      throw Object.assign(new Error('Classic Pizza is finished'), { status: 409, code: 'SOLD_OUT' });
    }
    if (path === '/api/menu/stock') {
      return {
        categories: MENU.categories,
        items: MENU.items.map((item) => item.id === 2 ? { ...item, stockState: 'finished', available: false } : item)
      };
    }
    return MENU;
  });
  await h.api.sendComposer();
  await h.flush();
  check('failed send keeps cart, note and error visible', h.state.composer.cart.get('2') === 1
    && h.state.composer.note === 'keep me'
    && h.$('composerError').hidden === false
    && h.$('composerError').textContent.includes('finished')
    && h.$('composerTotal').textContent === 'Br 1285');
  const refreshed = h.$('composerMenu').innerHTML;
  const row2Start = refreshed.indexOf('data-dish="2"');
  const row2 = refreshed.slice(refreshed.lastIndexOf('<li', row2Start), refreshed.indexOf('</li>', row2Start));
  check('stock refusal refreshes the stock list so the dish is labelled finished',
    h.calls.some((call) => call.path === '/api/menu/stock')
    && row2.includes('composer__dish--finished'));
  h.api.composerAdd(2, -1);
  check('a dish refused as finished can still be removed from the cart', !h.state.composer.cart.has('2'));

  const badLoad = makeHarness();
  badLoad.state.composer.open = true;
  badLoad.state.composer.menu = MENU;
  badLoad.state.composer.loading = false;
  badLoad.state.composer.cart.set('2', 1);
  badLoad.setApi(async () => { throw Object.assign(new Error('no stock'), { status: 403 }); });
  await badLoad.api.loadComposerMenu();
  check('stock load refusal keeps the cart and shows the stock error',
    badLoad.state.composer.cart.get('2') === 1
    && badLoad.state.composer.error === 'This account cannot read the menu stock list.'
    && badLoad.$('composerError').textContent === 'This account cannot read the menu stock list.');
  badLoad.setApi(async () => MENU);
  await badLoad.api.loadComposerMenu();
  check('a later stock refresh clears the load error without dropping the cart',
    badLoad.state.composer.error === '' && badLoad.state.composer.cart.get('2') === 1
    && badLoad.state.composer.menu.items.length === 4);

  const validation = makeHarness();
  validation.api.openComposer();
  await validation.flush();
  await validation.api.sendComposer();
  check('empty cart is refused before any request and shows the empty error',
    validation.calls.filter((c) => c.path === '/api/staff/orders').length === 0
    && validation.state.composer.error === 'Add at least one dish.');
  validation.api.composerAdd(3, 1);
  validation.state.composer.table = '';
  await validation.api.sendComposer();
  check('table order without a table is refused before any request',
    validation.calls.filter((c) => c.path === '/api/staff/orders').length === 0
    && validation.state.composer.error === 'Choose a table.');
  validation.state.composer.table = 'A1';
  validation.state.composer.note = '123456789012345';
  await validation.api.sendComposer();
  check('over-limit note is refused before any request',
    validation.calls.filter((c) => c.path === '/api/staff/orders').length === 0
    && validation.state.composer.error.includes('longer than 14 characters')
    && validation.state.composer.cart.get('3') === 1);

  validation.setApi(async (path) => {
    if (path === '/api/staff/orders') throw Object.assign(new Error('expired'), { status: 401 });
    return MENU;
  });
  validation.state.composer.note = '';
  await validation.api.sendComposer();
  check('a 401 send closes the composer and returns to sign-in',
    validation.$('composer').hidden === true && validation.loggedOut === 1);
}

/* ---------------------------------------------------------------- CSS checks */

section('Responsive composer styles');

const phase3Start = brandCss.indexOf('Phase 3 — New Order composer redesign');
const phase3 = phase3Start >= 0 ? brandCss.slice(phase3Start) : '';
check('Phase 3 stylesheet section is present', phase3.length > 0);

check('desktop 900+ is a two-pane grid with persistent summary',
  /\.staff \.composer__panel \{[\s\S]*?grid-template-columns: minmax\(0, 1fr\) 360px;/.test(phase3)
  && /\.staff \.composer__summary \{[\s\S]*?grid-column: 2;[\s\S]*?grid-row: 2;/.test(phase3));
check('main menu pane scrolls independently from the summary',
  /\.staff \.composer__main \{[\s\S]*?overflow-y: auto;/.test(phase3)
  && /\.staff \.composer__summarybody \{[\s\S]*?overflow-y: auto;/.test(phase3));

const max899 = phase3.match(/@media \(max-width: 899px\) \{[\s\S]*?\n  \}/)?.[0] ?? '';
check('under 900 the summary becomes a review drawer/sheet',
  /\.staff \.composer__summary \{[\s\S]*?display: none;[\s\S]*?width: min\(420px, 100%\);/.test(max899)
  && /\.staff \.composer--review \.composer__summary \{ display: flex; \}/.test(max899));
check('under 900 the sticky bottom summary bar is shown',
  /\.staff \.composer__bar \{[\s\S]*?display: flex;/.test(max899));

const tablet = phase3.match(/@media \(min-width: 700px\) and \(max-width: 899px\) \{[\s\S]*?\n  \}/)?.[0] ?? '';
check('768px tablet uses a two-column dish grid, not a shrunken desktop',
  /\.staff \.composer__dishes \{[\s\S]*?grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/.test(tablet)
  && /grid-template-columns: repeat\(auto-fill, minmax\(92px, 1fr\)\);/.test(tablet));

const phone = phase3.match(/@media \(max-width: 699px\) \{[\s\S]*?\n  \}/)?.[0] ?? '';
check('390px phone uses one column with a full-screen review sheet',
  /\.staff \.composer__summary \{[\s\S]*?width: 100%;/.test(phone)
  && /\.staff \.composer__main \{[\s\S]*?padding: 12px 14px 20px;/.test(phone)
  && /\.staff \.composer #composerTablePick \{[\s\S]*?minmax\(72px, 1fr\)/.test(phone));
check('phone and tablet table controls remain at least 44px',
  /\.staff \.composer__table \{[\s\S]*?min-height: 48px;/.test(phase3)
  && /\.staff \.composer__table \{[\s\S]*?min-height: 44px;/.test(phone)
  && /\.staff \.composer \.composer__dishstep \.step,[\s\S]*?width: 44px;[\s\S]*?height: 44px;/.test(phase3)
  && /\.staff \.composer__add \{[\s\S]*?min-height: 44px;/.test(phase3)
  && /\.staff \.composer__reviewbtn \{[\s\S]*?min-height: 48px;/.test(phase3)
  && /\.staff \.composer__send \{[\s\S]*?min-height: 52px;/.test(phase3));
check('composer colors use the shared theme tokens only',
  !/#[0-9a-fA-F]{3,8}\b/.test(phase3));
check('no overflow-x hidden papers over layout and no fixed wide boxes remain',
  !/overflow-x\s*:\s*hidden/.test(phase3)
  && ![...phase3.matchAll(/(?:^|\n)\s*(?:min-width|width):\s*(\d+)px/g)]
    .some((match) => Number(match[1]) > 350));
check('composer label/field controls carry visible focus and status text is not colour-only',
  /\.staff \.composer__field input:focus-visible/.test(phase3)
  && /\.composer__low::before/.test(phase3)
  && /\.composer__finished::before/.test(phase3));

/* ------------------------------------------------------------------ result */

console.log(`\n  test-composer: ${fails.length === 0 ? 'ok' : `${fails.length} failure(s)`}`);
if (fails.length) {
  for (const fail of fails) console.log(`    FAIL  ${fail}`);
  process.exit(1);
}
