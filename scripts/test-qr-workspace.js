/*
 * Phase 5B table QR workspace checks.
 *
 *   node scripts/test-qr-workspace.js        (also part of `npm test`)
 *
 * No browser and no new dependency. The real QR workspace functions are lifted
 * verbatim out of public/assets/js/staff.js and run against a fake DOM and a
 * 20-table fixture, so selection, counts, preview pagination, print selected /
 * print all, loading, empty, error and invalid-base states are tested as the
 * page actually behaves. A real server run against a throwaway 20-table trial
 * folder proves QR_BASE_URL reaches /api/config, every destination is the exact
 * public HTTPS URL, /qr.svg renders for all 20 and remains manager-only, and the
 * existing /print route is still served.
 */
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cardTarget } from '../public/assets/js/qr-links.js';

const SCRIPT = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(SCRIPT, '..');
const staffHtml = readFileSync(join(ROOT, 'public', 'staff.html'), 'utf8');
const staffJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'staff.js'), 'utf8');
const brandCss = readFileSync(join(ROOT, 'public', 'assets', 'css', 'brand.css'), 'utf8');
const printJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'print.js'), 'utf8');
const demoConfigPath = join(ROOT, 'demo', 'classic-cafe', 'config.json');
const demoConfig = JSON.parse(readFileSync(demoConfigPath, 'utf8'));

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

const qrTextSource = staffJs.match(/const QR_TEXT = Object\.freeze\(\{[\s\S]*?\n\}\);/)?.[0] ?? '';
const codeFunctionNames = [
  'codesBaseInfo', 'codesBaseUrl', 'codesTableKey', 'codesTables', 'codesTableLabel',
  'codesTableMeta', 'codesTableTarget', 'codesQrSrc', 'codesDestText', 'codesPaginate',
  'codesSelectedTables', 'codesSelectAll', 'codesClearSelection', 'codesSetTableSelected',
  'codesPrintTables', 'codesPageCount', 'codesCardHtml', 'codesSheetHtml',
  'paintCodesStatus', 'paintCodesChrome', 'paintCodesWarning', 'syncCodesPager',
  'renderCodesPreview', 'syncCodesSelection', 'markCodesImageError', 'waitForCodesImages',
  'renderCodesPanel', 'printCodes', 'wireCodesPanel'
];
const codesSource = [
  qrTextSource,
  ...codeFunctionNames.map(functionSource)
].join('\n\n');

const codesFactory = new Function(
  'escapeHtml', 'cardTarget', 'renderLogo', 'copyText', '$', 'document', 'state', 'window',
  `${codesSource}
   return {
     QR_TEXT,
     ${codeFunctionNames.join(', ')}
   };`
);

/* ------------------------------------------------------------ fixtures */

const PRODUCTION_BASE = 'https://classic.synctect.com';
const TABLES_20 = Array.from({ length: 20 }, (_, index) => {
  const n = index + 1;
  return {
    id: `T${n}`,
    label: `Table ${n}`,
    number: String(n),
    seats: n % 3 === 0 ? 6 : 4,
    zone: n <= 6 ? 'Garden' : n <= 14 ? 'Main room' : 'Terrace'
  };
});

function fixtureConfig(overrides = {}) {
  return {
    brand: { name: { en: 'Classic Café & Burger Zone' } },
    qr: { baseUrl: PRODUCTION_BASE },
    locations: { tables: TABLES_20.map((table) => ({ ...table })), rooms: [] },
    ...overrides
  };
}

function makeI18n() {
  return {
    t(path) {
      if (path === 'staff.qrCodes') return 'QR codes';
      return path;
    }
  };
}

/* -------------------------------------------------------------- fake DOM */

class FakeElement {
  constructor(id = '') {
    this.id = id;
    this._innerHTML = '';
    this.textContent = '';
    this.hidden = false;
    this.disabled = false;
    this.dataset = {};
    this.attrs = {};
    this.listeners = new Map();
    this._cards = [];
    this._pages = [];
    const classes = new Set();
    this.classList = {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      toggle: (name, on) => {
        const value = on === undefined ? !classes.has(name) : !!on;
        if (value) classes.add(name);
        else classes.delete(name);
        return value;
      },
      contains: (name) => classes.has(name)
    };
  }

  get innerHTML() { return this._innerHTML; }

  set innerHTML(value) {
    this._innerHTML = String(value);
    if (this.id === 'codesGrid') {
      this._cards = [...this._innerHTML.matchAll(/<label class="codes__card[^"]*" data-table-id="([^"]+)"/g)]
        .map((match) => {
          const cardClasses = new Set(['codes__card']);
          if (match[0].includes('codes__card--selected')) cardClasses.add('codes__card--selected');
          const check = { checked: cardClasses.has('codes__card--selected') };
          return {
            dataset: { tableId: match[1] },
            classList: {
              toggle: (name, on) => {
                if (on) cardClasses.add(name);
                else cardClasses.delete(name);
              },
              contains: (name) => cardClasses.has(name)
            },
            querySelector: (selector) => (selector === '.codes__check' ? check : null)
          };
        });
    }
    if (this.id === 'codesPreviewPages') {
      const count = (this._innerHTML.match(/<section class="qrp"/g) ?? []).length;
      this._pages = Array.from({ length: count }, () => ({ hidden: false }));
    }
  }

  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }
  emit(type, event = {}) {
    for (const handler of this.listeners.get(type) ?? []) handler(event);
  }
  click() { this.emit('click', {}); }
  querySelector(selector) {
    if (selector === '.codes__check') return this._check ?? null;
    return null;
  }
  querySelectorAll(selector) {
    if (selector === 'img') return [];
    return [];
  }
}

function makeHarness(config = fixtureConfig()) {
  const elements = new Map();
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, new FakeElement(id));
    return elements.get(id);
  };
  const document = {
    getElementById: (id) => get(id),
    querySelectorAll(selector) {
      if (selector === '#codesGrid .codes__card[data-table-id]') return get('codesGrid')._cards;
      if (selector === '#codesPreviewPages .qrp') return get('codesPreviewPages')._pages;
      return [];
    }
  };
  let printCalls = 0;
  const window = {
    print() { printCalls += 1; }
  };
  const state = {
    config,
    i18n: makeI18n(),
    codes: { status: 'idle', base: '', tables: [], selected: new Set(), page: 0 }
  };
  const copyText = (key, fallback) => {
    const value = state.i18n?.t(key);
    return value && value !== key ? value : fallback;
  };
  const renderLogo = () => '<svg class="logo" aria-hidden="true"></svg>';
  const api = codesFactory(
    escapeHtml, cardTarget, renderLogo, copyText, get, document, state, window
  );
  api.wireCodesPanel();
  return {
    api,
    state,
    get,
    document,
    window,
    printCalls: () => printCalls,
    async render() { await api.renderCodesPanel(); }
  };
}

const wait = (ms = 10) => new Promise((resolveWait) => setTimeout(resolveWait, ms));
const pageCardCounts = (html) => html
  .split('<section class="qrp"')
  .slice(1)
  .map((part) => (part.match(/class="qrp__card"/g) ?? []).length);

/* --------------------------------------------------------- markup source */

section('Workspace markup and source contracts');

check('the QR workspace markup is present with every control id',
  [
    'codesWarn', 'codesStatus', 'codesWorkspace', 'codesGrid', 'codesSummary',
    'codesSelectAll', 'codesDeselectAll', 'codesPrintBtn', 'codesPrintAllBtn',
    'codesClearPreview', 'codesPreviewMeta', 'codesPager', 'codesPagePrev',
    'codesPageLabel', 'codesPageNext', 'codesPreviewPages', 'codesPreviewEmpty'
  ].every((id) => staffHtml.includes(`id="${id}"`)));
check('the workspace keeps the original localized title/base/count hooks',
  ['codesTitle', 'codesBase', 'codesCount'].every((id) => staffHtml.includes(`id="${id}"`)));
check('the QR labels live in one frozen constants block',
  /const QR_TEXT = Object\.freeze\(\{/.test(staffJs));
check('staff.js still builds every destination through cardTarget and the real /qr.svg endpoint',
  staffJs.includes("from './qr-links.js'") && /cardTarget\(/.test(staffJs)
    && /\/qr\.svg\?target=/.test(staffJs));
check('the staff QR destination code never builds a /staff URL',
  !/\/staff/.test(codesSource));
check('production domain is not hardcoded in the served staff script',
  !staffJs.includes('classic.synctect.com'));
check('all new QR labels avoid the word profit',
  !/profit/i.test(qrTextSource));
const roleTabsSource = staffJs.match(/const ROLE_TABS = \{[\s\S]*?\n\};/)?.[0] ?? '';
check('manager is the only role with the Codes tab',
  /manager: \['orders', 'menu', 'history', 'codes'\]/.test(roleTabsSource)
    && (roleTabsSource.match(/'codes'/g) ?? []).length === 1);
check('the existing print sheet implementation is still present',
  printJs.includes('cardTarget(') && printJs.includes('config.qr?.baseUrl'));

/* ------------------------------------------------ base URL + destinations */

section('Base URL validation and 20 configured table destinations');

const valid = makeHarness().api;
check('production HTTPS base is accepted as its exact origin',
  valid.codesBaseInfo({ qr: { baseUrl: PRODUCTION_BASE } }).base === PRODUCTION_BASE);
check('a trailing slash is removed rather than doubled',
  valid.codesBaseInfo({ qr: { baseUrl: `${PRODUCTION_BASE}/` } }).base === PRODUCTION_BASE);
check('a missing base is reported as missing',
  valid.codesBaseInfo({ qr: {} }).reason === 'missing');
check('a malformed base and non-web protocol are reported as invalid',
  valid.codesBaseInfo({ qr: { baseUrl: 'not a url' } }).reason === 'invalid'
    && valid.codesBaseInfo({ qr: { baseUrl: 'ftp://classic.synctect.com' } }).reason === 'invalid');
check('loopback and private bases stay refused',
  ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://192.168.1.8',
    'http://10.0.0.4', 'http://172.16.1.9', 'https://menus.local']
    .every((baseUrl) => valid.codesBaseInfo({ qr: { baseUrl } }).reason === 'private'));
check('the fixture has exactly 20 unique configured table IDs',
  new Set(TABLES_20.map((table) => table.id)).size === 20
    && TABLES_20.length === 20);

const configuredTables = valid.codesTables(fixtureConfig());
const targets = configuredTables.map((table) => valid.codesTableTarget(PRODUCTION_BASE, table));
check('every configured table becomes the exact public query URL',
  targets.every((target, index) => target === `https://classic.synctect.com/?t=T${index + 1}`));
check('all 20 destinations are unique complete HTTPS URLs',
  new Set(targets).size === 20 && targets.every((target) => target.startsWith('https://')));
check('no destination contains /staff or a staff login path',
  targets.every((target) => !/\/staff\b/i.test(target) && !/login/i.test(target)));
check('configured labels and identifiers are kept as-is, not invented',
  configuredTables.every((table, index) =>
    table.id === `T${index + 1}` && table.label === `Table ${index + 1}`));

const cardsHtml = configuredTables
  .map((table) => valid.codesCardHtml(table, PRODUCTION_BASE, true))
  .join('');
const cardTargets = [...cardsHtml.matchAll(/<img class="codes__qr" src="\/qr\.svg\?target=([^&"]+)/g)]
  .map((match) => decodeURIComponent(match[1]));
check('the 20 table cards each carry one real /qr.svg image with the exact target',
  cardTargets.length === 20
    && cardTargets.every((target, index) => target === targets[index]));
check('table cards show their configured table name and identifier',
  configuredTables.every((table) => cardsHtml.includes(`>${escapeHtml(table.label)}<`)
    && cardsHtml.includes(`>${escapeHtml(table.id)}<`)));
check('table card QR images are eager, never lazy',
  !/class="codes__qr"[^>]*loading="lazy"/.test(staffJs) && !cardsHtml.includes('loading="lazy"'));

const pages = valid.codesPaginate(configuredTables, 6);
check('20 tables paginate into four A4 pages: 6 + 6 + 6 + 2',
  pages.length === 4 && pages.map((page) => page.length).join(',') === '6,6,6,2');
check('pagination keeps all 20 tables once, in configured order, with none missing or duplicated',
  pages.flat().length === 20
    && pages.flat().map((table) => table.id).join(',') === TABLES_20.map((table) => table.id).join(',')
    && new Set(pages.flat().map((table) => table.id)).size === 20);

const sheetHtml = pages
  .map((chunk, index) => valid.codesSheetHtml(chunk, PRODUCTION_BASE, fixtureConfig(), index, pages.length))
  .join('');
const sheetTargets = [...sheetHtml.matchAll(/class="qrp__card" data-table-id="[^"]+" data-target="([^"]+)"/g)]
  .map((match) => match[1]);
check('the four preview pages draw 20 cards in 6 + 6 + 6 + 2 order',
  pageCardCounts(sheetHtml).join(',') === '6,6,6,2');
check('the printed sheet carries each exact HTTPS destination once',
  sheetTargets.length === 20
    && new Set(sheetTargets).size === 20
    && sheetTargets.every((target, index) => target === targets[index]));
check('the printed sheet names each table and identifier and shows the café brand',
  configuredTables.every((table) => sheetHtml.includes(`class="qrp__tablename">${escapeHtml(table.label)}<`)
    && sheetHtml.includes(`class="qrp__id">${escapeHtml(table.id)}<`))
    && sheetHtml.includes('Classic Café &amp; Burger Zone'));
check('no printed card or page points at /staff',
  !/\/staff/i.test(sheetHtml));

/* ------------------------------------------- tracked demo venue configuration */

section('Tracked Classic Café demo configuration');

const demoInfo = valid.codesBaseInfo(demoConfig);
const demoTables = valid.codesTables(demoConfig);
const demoIds = demoTables.map((table) => table.id);
const demoLabels = demoTables.map((table) => table.label);
check('the demo config has exactly 20 configured tables',
  demoTables.length === 20 && demoIds.length === 20);
check('the demo tables are T1 through T20 with matching labels',
  demoIds.join(',') === Array.from({ length: 20 }, (_, index) => `T${index + 1}`).join(',')
    && demoLabels.join(',') === Array.from({ length: 20 }, (_, index) => `Table ${index + 1}`).join(',')
    && new Set(demoIds).size === 20);
check('the demo config has no rooms and uses the production QR base',
  Array.isArray(demoConfig.locations?.rooms) && demoConfig.locations.rooms.length === 0
    && demoInfo.base === PRODUCTION_BASE && demoInfo.reason === '');
check('the demo config keeps its existing venue, menu and service settings',
  demoConfig.brand?.name?.en === 'Classic Café & Burger Zone'
    && demoConfig.brand?.creditUrl === 'https://classic-cafe-menu.synctect.com'
    && demoConfig.service?.customerOrdering === false
    && demoConfig.copy?.guest?.demoNote === ''
    && demoConfig.service?.ticketPrefix === 'CC');
const demoTargets = demoTables.map((table) => valid.codesTableTarget(demoInfo.base, table));
check('the demo config builds exactly 20 unique complete HTTPS destinations',
  demoTargets.length === 20 && new Set(demoTargets).size === 20
    && demoTargets.every((target, index) => target === `https://classic.synctect.com/?t=T${index + 1}`)
    && demoTargets.every((target) => !/\/staff\b/i.test(target)));
const demoPages = valid.codesPaginate(demoTables, 6);
check('the demo config paginates as four A4 sheets: 6 + 6 + 6 + 2',
  demoPages.length === 4 && demoPages.map((page) => page.length).join(',') === '6,6,6,2');
const demoSheetHtml = demoPages
  .map((chunk, index) => valid.codesSheetHtml(chunk, demoInfo.base, demoConfig, index, demoPages.length))
  .join('');
const demoSheetTargets = [...demoSheetHtml.matchAll(/class="qrp__card" data-table-id="[^"]+" data-target="([^"]+)"/g)]
  .map((match) => match[1]);
check('the demo preview prints every table once with its exact URL and label',
  pageCardCounts(demoSheetHtml).join(',') === '6,6,6,2'
    && demoSheetTargets.length === 20 && new Set(demoSheetTargets).size === 20
    && demoSheetTargets.every((target, index) => target === demoTargets[index])
    && demoTables.every((table) => demoSheetHtml.includes(`class="qrp__tablename">${escapeHtml(table.label)}<`)));
const demoVerify = spawnSync(process.execPath, ['scripts/verify-qr.js'], {
  cwd: ROOT,
  env: cleanEnv({ DATA_DIR: join(ROOT, 'demo', 'classic-cafe') }),
  encoding: 'utf8'
});
const demoVerifyText = `${demoVerify.stdout}${demoVerify.stderr}`;
check('verify-qr decodes every card from the actual demo config to its public URL',
  demoVerify.status === 0
    && /Verifying 20 printed code\(s\) from config\.json \(20 tables, 0 rooms\) against https:\/\/classic\.synctect\.com/.test(demoVerifyText)
    && demoTables.every((table) => demoVerifyText.includes(`card  ${table.id}  ok`))
    && /20 card\(s\) decoded back to the exact printed URL/.test(demoVerifyText),
  `exit ${demoVerify.status}`);

/* ------------------------------------------------------ selection & print */

section('Selection, selected count, preview paging and print plans');

{
  const h = makeHarness();
  const pending = h.api.renderCodesPanel();
  check('opening the panel paints a loading state before drawing',
    h.get('codesStatus').hidden === false
      && h.get('codesStatus').dataset.tone === 'loading'
      && h.get('codesStatusText').textContent === h.api.QR_TEXT.loading
      && h.get('codesWorkspace').hidden === true);
  await pending;
  const state = h.state;
  check('ready state shows all 20 configured tables and selects them by default',
    state.codes.status === 'ready' && state.codes.tables.length === 20
      && state.codes.selected.size === 20
      && h.get('codesGrid').innerHTML.includes('data-table-id="T20"'));
  check('selected count summary and total are both shown',
    h.get('codesSummary').textContent === '20 of 20 selected'
      && h.get('codesCount').textContent === '20 tables configured');
  check('the preview lists the selected count and four A4 pages, six per page',
    h.get('codesPreviewMeta').textContent === '20 QR codes on 4 A4 pages (6 per page)'
      && pageCardCounts(h.get('codesPreviewPages').innerHTML).join(',') === '6,6,6,2');
  check('the pager starts on page 1 of 4 and only page 1 is shown on screen',
    h.get('codesPageLabel').textContent === 'Page 1 of 4'
      && h.get('codesPagePrev').disabled === true
      && h.get('codesPageNext').disabled === false
      && h.get('codesPreviewPages')._pages.map((page) => page.hidden).join(',') === 'false,true,true,true');

  /* Individual selection through the grid's change event. */
  const toggle = (id, checked) => {
    const input = {
      dataset: { tableId: id },
      checked,
      closest: (selector) => (selector === 'input.codes__check' ? input : null)
    };
    h.get('codesGrid').emit('change', { target: input });
  };
  toggle('T7', false);
  check('deselecting one table updates the count, its card and the preview',
    state.codes.selected.size === 19 && !state.codes.selected.has('T7')
      && h.get('codesSummary').textContent === '19 of 20 selected'
      && h.get('codesPreviewMeta').textContent === '19 QR codes on 4 A4 pages (6 per page)'
      && h.get('codesGrid')._cards.find((card) => card.dataset.tableId === 'T7')
        .classList.contains('codes__card--selected') === false
      && !h.get('codesPreviewPages').innerHTML.includes('data-target="https://classic.synctect.com/?t=T7"'));
  toggle('T7', true);
  check('reselecting the table restores 20 of 20 and its preview card',
    state.codes.selected.size === 20
      && h.get('codesSummary').textContent === '20 of 20 selected'
      && h.get('codesPreviewPages').innerHTML.includes('data-target="https://classic.synctect.com/?t=T7"'));

  /* Pager moves through the four preview pages. */
  h.get('codesPageNext').click();
  check('next page shows page 2 of 4',
    state.codes.page === 1 && h.get('codesPageLabel').textContent === 'Page 2 of 4'
      && h.get('codesPreviewPages')._pages.map((page) => page.hidden).join(',') === 'true,false,true,true');
  h.get('codesPagePrev').click();
  check('previous page returns to page 1 of 4',
    state.codes.page === 0 && h.get('codesPageLabel').textContent === 'Page 1 of 4');

  /* Clear preview empties the selection and shows a clear empty state. */
  h.get('codesClearPreview').click();
  check('clear preview empties selection, preview and selected count',
    state.codes.selected.size === 0
      && h.get('codesSummary').textContent === '0 of 20 selected'
      && h.get('codesPreviewPages').innerHTML === ''
      && h.get('codesPreviewEmpty').hidden === false
      && h.get('codesPreviewEmpty').textContent === h.api.QR_TEXT.previewEmpty
      && h.get('codesPager').hidden === true
      && h.get('codesPrintBtn').disabled === true
      && h.get('codesPrintAllBtn').disabled === false);
  h.get('codesSelectAll').click();
  check('select all restores all 20 selected and the four-page preview',
    state.codes.selected.size === 20
      && h.get('codesSummary').textContent === '20 of 20 selected'
      && pageCardCounts(h.get('codesPreviewPages').innerHTML).join(',') === '6,6,6,2');
  h.get('codesDeselectAll').click();
  check('deselect all clears the selection and selected count',
    state.codes.selected.size === 0
      && h.get('codesSummary').textContent === '0 of 20 selected'
      && h.get('codesPreviewEmpty').hidden === false);

  /* Print selected uses only the selected tables. */
  h.api.codesSelectAll(state.codes);
  h.api.codesClearSelection(state.codes);
  for (const id of ['T2', 'T7', 'T19']) h.api.codesSetTableSelected(state.codes, id, true);
  h.api.syncCodesSelection();
  h.get('codesPrintBtn').click();
  await wait();
  const selectedPrintHtml = h.get('codesPreviewPages').innerHTML;
  check('print selected waits for images and opens the browser print dialog once',
    h.printCalls() === 1);
  check('print selected contains exactly the selected tables and their exact URLs',
    pageCardCounts(selectedPrintHtml).join(',') === '3'
      && ['T2', 'T7', 'T19'].every((id) =>
        selectedPrintHtml.includes(`data-target="https://classic.synctect.com/?t=${id}"`))
      && !selectedPrintHtml.includes('data-target="https://classic.synctect.com/?t=T1"')
      && !selectedPrintHtml.includes('data-target="https://classic.synctect.com/?t=T20"')
      && selectedPrintHtml.includes('Page 1 of 1')
      && state.codes.selected.size === 3);
  check('print selected summary still reports the selection count',
    h.get('codesSummary').textContent === '3 of 20 selected'
      && h.get('codesPreviewMeta').textContent === '3 QR codes on 1 A4 page (6 per page)');

  /* Print all prints all 20 even when only a subset was selected. */
  h.get('codesPrintAllBtn').click();
  await wait();
  const allPrintHtml = h.get('codesPreviewPages').innerHTML;
  check('print all selects all 20 and opens the browser print dialog',
    h.printCalls() === 2 && state.codes.selected.size === 20
      && h.get('codesSummary').textContent === '20 of 20 selected');
  check('print all contains 20 unique cards over four pages in 6 + 6 + 6 + 2 order',
    pageCardCounts(allPrintHtml).join(',') === '6,6,6,2'
      && (allPrintHtml.match(/class="qrp__card"/g) ?? []).length === 20
      && new Set([...allPrintHtml.matchAll(/data-target="([^"]+)"/g)].map((m) => m[1])).size === 20);

  const printPlan = { tables: configuredTables, selected: new Set(['T3', 'T11']) };
  const selectedPlan = h.api.codesPrintTables(printPlan, 'selected');
  const allPlan = h.api.codesPrintTables(printPlan, 'all');
  check('the print-selected plan returns only chosen tables; print-all returns every table',
    selectedPlan.map((table) => table.id).join(',') === 'T3,T11'
      && allPlan.length === 20 && allPlan[0].id === 'T1' && allPlan[19].id === 'T20');
}

/* --------------------------------------------------- empty / invalid / error */

section('Empty, invalid-base and error states');

{
  const empty = makeHarness(fixtureConfig({ locations: { tables: [], rooms: [] } }));
  await empty.render();
  check('zero configured tables shows the empty state and draws no codes',
    empty.state.codes.status === 'empty'
      && empty.get('codesStatus').hidden === false
      && empty.get('codesStatus').dataset.tone === 'empty'
      && empty.get('codesStatusText').textContent.includes('No tables are configured')
      && empty.get('codesWorkspace').hidden === true
      && empty.get('codesCount').textContent === '0 tables configured'
      && empty.get('codesGrid').innerHTML === '');
}

for (const [label, baseUrl, reason, warningNeedle] of [
  ['missing', '', 'missing', 'No public base URL'],
  ['malformed', 'not a url', 'invalid', 'not a valid web address'],
  ['private', 'http://192.168.1.20:3000', 'private', 'local or private']
]) {
  const invalid = makeHarness(fixtureConfig({ qr: { baseUrl } }));
  await invalid.render();
  check(`${label} QR base URL shows a clear warning and draws nothing`,
    invalid.state.codes.status === reason
      && invalid.get('codesWarn').hidden === false
      && invalid.get('codesWarn').dataset.reason === reason
      && invalid.get('codesWarn').textContent.includes(warningNeedle)
      && invalid.get('codesWorkspace').hidden === true
      && invalid.get('codesGrid').innerHTML === ''
      && invalid.get('codesPreviewPages').innerHTML === ''
      && invalid.get('codesPrintBtn').hidden === false);
}

{
  const brokenConfig = {
    qr: { baseUrl: PRODUCTION_BASE },
    get locations() { throw new Error('broken config'); }
  };
  const broken = makeHarness(brokenConfig);
  await broken.render();
  check('a rendering error shows the error state rather than stale cards',
    broken.state.codes.status === 'error'
      && broken.get('codesStatus').hidden === false
      && broken.get('codesStatus').dataset.tone === 'error'
      && broken.get('codesStatusText').textContent.includes('Could not draw the QR codes')
      && broken.get('codesWorkspace').hidden === true);
}

/* ---------------------------------------------------------- CSS contracts */

section('Responsive and A4 print stylesheet contracts');

const phase5bStart = brandCss.indexOf('Phase 5B - QR management workspace');
const phase5b = phase5bStart >= 0 ? brandCss.slice(phase5bStart) : '';
check('Phase 5B stylesheet section is present', phase5b.length > 0);
check('desktop is a two-pane workspace with a table grid and preview column',
  /\.staff \.codes__workspace \{[\s\S]*?grid-template-columns: minmax\(0, 1fr\) minmax\(320px, 420px\);/.test(phase5b)
    && /\.staff \.codes__grid \{[\s\S]*?repeat\(auto-fill, minmax\(180px, 1fr\)\)/.test(phase5b));
check('tablet and below collapse to one column with a comfortable card grid',
  /@media \(max-width: 1099px\) \{[\s\S]*?\.staff \.codes__workspace \{[\s\S]*?grid-template-columns: minmax\(0, 1fr\);/.test(phase5b));
check('390px phone uses a two-column card grid inside the viewport',
  /@media \(max-width: 699px\) \{[\s\S]*?\.staff \.codes__grid \{[\s\S]*?grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/.test(phase5b));
check('phone controls remain large touch targets',
  /\.staff \.codes__action \{[\s\S]*?min-height: 44px;/.test(phase5b)
    && /\.staff \.codes__check \{[\s\S]*?width: 26px;[\s\S]*?height: 26px;/.test(phase5b)
    && /\.staff \.codes__pagesbtn \{[\s\S]*?min-height: 44px;/.test(phase5b)
    && /\.staff \.codes__printprimary \{[\s\S]*?min-height: 48px;/.test(phase5b)
    && /\.staff \.codes__printall,\s*\.staff \.codes__clear \{[\s\S]*?min-height: 44px;/.test(phase5b));
check('Phase 5B CSS uses shared theme tokens only and no overflow-x hidden',
  !/#[0-9a-fA-F]{3,8}\b/.test(phase5b) && !/overflow-x\s*:\s*hidden/.test(phase5b));
check('A4 print uses 10mm margins, two columns and three rows per page',
  /@media print \{[\s\S]*?@page \{ size: A4 portrait; margin: 10mm; \}/.test(phase5b)
    && /\.staff \.qrp__grid \{[\s\S]*?grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);[\s\S]*?grid-template-rows: repeat\(3, minmax\(0, 1fr\)\);/.test(phase5b));
check('each preview sheet is a full A4 page and breaks after every page except the last',
  /\.staff \.qrp,[\s\S]*?\.staff \.qrp\[hidden\] \{[\s\S]*?width: 190mm;[\s\S]*?height: 277mm;/.test(phase5b)
    && /break-after: page;[\s\S]*?page-break-after: always;/.test(phase5b)
    && /\.staff \.qrp:last-child \{[\s\S]*?break-after: auto;[\s\S]*?page-break-after: auto;/.test(phase5b));
const printCssBlock = phase5b.slice(phase5b.indexOf('@media print'));
check('hidden pager pages are still printed, six cards per page',
  /\.staff \.qrp\[hidden\] \{[\s\S]*?display: flex !important;/.test(printCssBlock)
    && /\.staff \.codes__library/.test(printCssBlock)
    && /display: none !important;/.test(printCssBlock));
check('print cards have clear labels, large QR codes and dashed cutting guides',
  /\.staff \.qrp__tablename \{[\s\S]*?font-size: 1\.5rem;/.test(phase5b)
    && /\.staff \.qrp__qr \{[\s\S]*?width: 46mm;[\s\S]*?height: 46mm;/.test(phase5b)
    && /\.staff \.qrp__card \{[\s\S]*?border: 1px dashed var\(--print-rule\);/.test(phase5b));

/* ------------------------------------------------------- live server run */

async function freePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolvePort(port));
    });
  });
}

async function waitForServer(port, child, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('server exited before it answered');
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (res.ok) return;
    } catch {
      /* still binding */
    }
    await wait(60);
  }
  throw new Error('server did not answer in time');
}

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of [
    'DATA_DIR', 'DEMO_MODE', 'PUBLIC_BASE_URL', 'QR_BASE_URL', 'STAFF_PASSWORD_HASH',
    'BACKUP_ROOT', 'BACKUP_COPY_DIR', 'TRUST_PROXY'
  ]) delete env[key];
  return { ...env, ...extra };
}

function temporaryPasswords(output) {
  const map = new Map();
  for (const line of output.split(/\r?\n/)) {
    const user = line.match(/Sign in with username\s+([a-z0-9._-]+?)\.\s+Screen name/)?.[1];
    const password = line.match(/Temporary password:\s*(\S+)/)?.[1];
    if (user && password) map.set(user, password);
  }
  return map;
}

async function runLiveFixture() {
  const tempRoot = mkdtempSync(join(tmpdir(), 'classic-cafe-qr-phase5b-'));
  const dataDir = join(tempRoot, 'data');
  mkdirSync(dataDir);
  const people = join(tempRoot, 'people.txt');
  writeFileSync(people, 'qamanager,QA Manager,manager\nqawaiter,QA Waiter,waiter\n');
  let child = null;
  try {
    const setup = spawnSync(
      process.execPath,
      ['scripts/trial-setup.js', people],
      { cwd: ROOT, env: cleanEnv({ DATA_DIR: dataDir }), encoding: 'utf8' }
    );
    if (setup.status !== 0) {
      check('the fresh 20-table Classic Café trial dataset is created', false);
      return;
    }
    check('the fresh 20-table Classic Café trial dataset is created', true);
    check('the fresh dataset copies the tracked 20-table demo config unchanged',
      readFileSync(join(dataDir, 'config.json')).equals(readFileSync(demoConfigPath)));
    const temp = temporaryPasswords(`${setup.stdout}\n${setup.stderr}`);
    check('the fixture creates one manager and one waiter account',
      temp.has('qamanager') && temp.has('qawaiter'));

    const port = await freePort();
    child = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      env: cleanEnv({
        DATA_DIR: dataDir,
        HOST: '127.0.0.1',
        PORT: String(port),
        QR_BASE_URL: PRODUCTION_BASE
      }),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    child.stdout.resume();
    child.stderr.resume();
    await waitForServer(port, child);
    const base = `http://127.0.0.1:${port}`;

    const login = async (username, password) => {
      const res = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      const body = await res.json().catch(() => ({}));
      const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0];
      return { status: res.status, body, cookie };
    };

    const managerTemp = await login('qamanager', temp.get('qamanager'));
    const waiterTemp = await login('qawaiter', temp.get('qawaiter'));
    const managerChanged = await fetch(`${base}/api/auth/change-password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: managerTemp.cookie },
      body: JSON.stringify({
        currentPassword: temp.get('qamanager'),
        newPassword: 'phase5b-manager-only-1'
      })
    });
    const managerBody = await managerChanged.json().catch(() => ({}));
    const managerCookie = (managerChanged.headers.get('set-cookie') ?? '').split(';')[0];
    const waiterChanged = await fetch(`${base}/api/auth/change-password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: waiterTemp.cookie },
      body: JSON.stringify({
        currentPassword: temp.get('qawaiter'),
        newPassword: 'phase5b-waiter-only-2'
      })
    });
    const waiterCookie = (waiterChanged.headers.get('set-cookie') ?? '').split(';')[0];
    check('the live manager and waiter accounts are signed in for the fixture checks',
      managerTemp.status === 200 && waiterTemp.status === 200
        && managerChanged.status === 200 && waiterChanged.status === 200
        && managerBody.staff?.role === 'manager' && managerBody.staff?.mustChangePassword === false);

    const cfgRes = await fetch(`${base}/api/config`);
    const cfg = await cfgRes.json();
    const tables = cfg.locations?.tables ?? [];
    check('QR_BASE_URL reaches /api/config as the exact production base',
      cfgRes.status === 200 && cfg.qr?.baseUrl === PRODUCTION_BASE,
      String(cfg.qr?.baseUrl));
    check('the live fixture exposes exactly 20 configured tables with unique IDs',
      tables.length === 20 && new Set(tables.map((table) => table.id)).size === 20
        && tables.every((table, index) => table.id === `T${index + 1}` && table.label === `Table ${index + 1}`));
    check('the live fixture has no rooms, so its sheet is 20 QR cards',
      Array.isArray(cfg.locations?.rooms) && cfg.locations.rooms.length === 0);

    const liveTargets = tables.map((table) => cardTarget(cfg.qr.baseUrl, { id: table.id, kind: 'table' }));
    check('all 20 live destinations are the exact complete HTTPS URLs',
      liveTargets.length === 20 && new Set(liveTargets).size === 20
        && liveTargets.every((target, index) => target === `https://classic.synctect.com/?t=T${index + 1}`));
    check('no live destination contains /staff',
      liveTargets.every((target) => !/\/staff\b/i.test(target)));

    const anonymous = await fetch(`${base}/qr.svg?target=${encodeURIComponent(liveTargets[0])}`);
    check('anonymous callers cannot read the QR generator', anonymous.status === 401);
    const asWaiter = await fetch(`${base}/qr.svg?target=${encodeURIComponent(liveTargets[0])}`, {
      headers: { cookie: waiterCookie }
    });
    check('waiter cannot read the QR generator', asWaiter.status === 403);
    let drawn = 0;
    for (const target of liveTargets) {
      const res = await fetch(
        `${base}/qr.svg?target=${encodeURIComponent(target)}&label=${encodeURIComponent('Table')}`,
        { headers: { cookie: managerCookie } }
      );
      const text = await res.text();
      if (res.status === 200
        && (res.headers.get('content-type') ?? '').startsWith('image/svg+xml')
        && text.startsWith('<svg') && text.includes('<path')) drawn += 1;
    }
    check('the manager renders all 20 table codes through the real /qr.svg endpoint',
      drawn === 20, `${drawn} of 20`);
    const noTarget = await fetch(`${base}/qr.svg`, { headers: { cookie: managerCookie } });
    check('the existing /qr.svg target requirement is unchanged', noTarget.status === 400);

    const printPage = await fetch(`${base}/print`);
    const printHtml = await printPage.text();
    check('the existing /print route and sign-in page are still served',
      printPage.status === 200 && printHtml.includes('id="sheetBase"')
        && printHtml.includes('id="sheetCount"') && printHtml.includes('id="signinForm"'));
    const staffPage = await fetch(`${base}/staff`);
    const staffPageHtml = await staffPage.text();
    check('the staff page serves the new QR workspace shell',
      staffPage.status === 200 && staffPageHtml.includes('id="codesPreviewPages"')
        && staffPageHtml.includes('id="codesPrintAllBtn"'));
  } finally {
    if (child && child.exitCode === null) {
      child.kill();
      await Promise.race([
        once(child, 'exit'),
        wait(5000).then(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } })
      ]);
    }
    try {
      rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      /* Windows may hold a file briefly; the folder is in the OS temp root. */
    }
  }
}

section('Fresh temporary Classic Café dataset and manager-only QR generation');
await runLiveFixture();

console.log(`\n  test-qr-workspace: ${fails.length === 0 ? 'ok' : `${fails.length} failure(s)`}`);
if (fails.length) {
  for (const fail of fails) console.log(`    FAIL  ${fail}`);
  process.exit(1);
}
