/*
 * Phase 2 board presentation checks.
 *
 *   node scripts/test-board.js        (also part of `npm test`)
 *
 * No server, no browser and no new dependency. The real board render functions
 * are lifted verbatim out of public/assets/js/staff.js and run against fixture
 * orders, so role actions, card hierarchy, counts and empty states are tested
 * as rendered HTML rather than only as regex matches. The stylesheet checks pin
 * the phone / tablet / desktop breakpoints and the overflow-safe rules.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(SCRIPT, '..');
const staffHtml = readFileSync(join(ROOT, 'public', 'staff.html'), 'utf8');
const staffJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'staff.js'), 'utf8');
const brandCss = readFileSync(join(ROOT, 'public', 'assets', 'css', 'brand.css'), 'utf8');
const config = JSON.parse(readFileSync(join(ROOT, 'data', 'config.example.json'), 'utf8'));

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

/* ------------------------------------------------------------------ helpers */

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[c]);

const i18n = {
  code: 'en',
  t(path) {
    const value = path.split('.').reduce((node, key) => (node == null ? undefined : node[key]), config.copy);
    if (value == null) return path;
    if (typeof value === 'string') return value;
    return value.en ?? Object.values(value)[0] ?? '';
  },
  pick(name) {
    if (!name) return '';
    if (typeof name === 'string') return name;
    return name.en ?? Object.values(name)[0] ?? '';
  }
};

function constBlock(name, regex) {
  return staffJs.match(regex)?.[0] ?? '';
}

function simpleConst(name) {
  return (staffJs.match(new RegExp(`^const ${name} = .*$`, 'm'))?.[0] ?? '').trim();
}

function functionSource(name) {
  const source = staffJs.match(new RegExp(`function ${name}\\([^)]*\\) \\{\\n[\\s\\S]*?\\n\\}`))?.[0] ?? '';
  if (!source) throw new Error(`function ${name}() not found in staff.js`);
  return source;
}

const prelude = [
  constBlock('BOARD_TEXT', /const BOARD_TEXT = Object\.freeze\(\{[\s\S]*?\n\}\);/),
  constBlock('COMPOSER_TEXT', /const COMPOSER_TEXT = Object\.freeze\(\{[\s\S]*?\n\}\);/),
  constBlock('VOID_TEXT', /const VOID_TEXT = Object\.freeze\(\{[\s\S]*?\n\}\);/),
  simpleConst('RECEIPT_ROLES'),
  simpleConst('LATE_MINS'),
  simpleConst('LANES'),
  simpleConst('NEXT'),
  simpleConst('PREV'),
  simpleConst('BUTTON_LABEL'),
  ...[
    'boardLaneOrder', 'preferredLane', 'boardViewText', 'cardStageHint',
    'emptyLaneHtml', 'boardEmptyHtml', 'tilesHtml', 'servedListHtml',
    'orderKind', 'findPlace', 'placeLabel', 'laneHtml', 'cardHtml'
  ].map(functionSource)
].filter(Boolean).join('\n\n');

const boardFactory = new Function(
  'state', 'escapeHtml', 'sinceSent', 'deliveredClock', 'fulfilment',
  `${prelude}
   return {
     boardLaneOrder, preferredLane, boardViewText, cardStageHint,
     emptyLaneHtml, boardEmptyHtml, tilesHtml, servedListHtml,
     orderKind, findPlace, placeLabel, laneHtml, cardHtml
   };`
);

function sinceSent(createdAt, boardI18n) {
  if (!createdAt) return boardI18n.t('staff.notRecorded');
  const mins = Math.max(0, Math.floor((Date.now() - new Date(createdAt).getTime()) / 60000));
  return `${mins} min`;
}

function deliveredClock(order, boardI18n) {
  if (!order?.delivered_at) return boardI18n.t('staff.notRecorded');
  return new Date(order.delivered_at).toLocaleTimeString([], {
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
}

function fulfilment(order, boardI18n) {
  if (!order?.delivered_at || !order?.created_at) return null;
  const ms = new Date(order.delivered_at).getTime() - new Date(order.created_at).getTime();
  const mins = Math.max(0, Math.floor(ms / 60000));
  return `${mins} min`;
}

const MOVES = {
  waiter: ['ready>delivered'],
  kitchen: ['new>preparing', 'preparing>ready'],
  manager: [
    'new>preparing', 'preparing>ready', 'ready>delivered',
    'preparing>new', 'ready>preparing'
  ]
};

const tableId = config.locations.tables[0].id;
const minutesAgo = (mins) => new Date(Date.now() - mins * 60000).toISOString();

function makeState(role, moves = MOVES[role] ?? [], overrides = {}) {
  return {
    config,
    i18n,
    staff: { role, name: 'Test Person', mustChangePassword: false },
    forcedPassword: false,
    moves: new Set(moves),
    fresh: new Set(),
    lastUpdated: null,
    orders: [],
    lane: 'new',
    place: 'all',
    tab: 'orders',
    ...overrides
  };
}

function makeOrder(overrides = {}) {
  return {
    id: 'CC-0008',
    status: 'new',
    order_type: 'table',
    table_or_room: tableId,
    created_at: minutesAgo(3),
    delivered_at: null,
    note: 'No onions',
    item_count: 3,
    created_by: 'winta',
    created_by_name: 'Winta Waiter',
    items: [
      { name: { en: 'Beef Burger' }, quantity: 2 },
      { name: { en: 'Tea' }, quantity: 1 }
    ],
    ...overrides
  };
}

function renderCard(role, lane, overrides = {}, moves = undefined) {
  const board = boardFactory(
    makeState(role, moves ?? MOVES[role] ?? []),
    escapeHtml, sinceSent, deliveredClock, fulfilment
  );
  return board.cardHtml(makeOrder({ status: lane, ...overrides }), lane);
}

function countOf(html, needle) {
  return html.split(needle).length - 1;
}

/* ------------------------------------------------------- static board markup */

section('Board markup and Phase 2 assets');

for (const id of [
  'boardTitle', 'boardView', 'boardUpdated', 'boardTiles', 'placebar', 'tabs',
  'lanes', 'served', 'recentDetails', 'servedTitle', 'servedCount', 'servedList',
  'servedHistory'
]) {
  check(`staff.html carries #${id}`, staffHtml.includes(`id="${id}"`));
}

check('Recently completed is native <details> markup', /<details class="recent" id="recentDetails"/.test(staffHtml));
const recentTag = staffHtml.match(/<details[^>]*id="recentDetails"[^>]*>/)?.[0] ?? '';
check('Recently completed starts collapsed (no open attribute)', recentTag.length > 0 && !/\bopen\b/.test(recentTag));
check('Recently completed links to order history', staffHtml.includes('href="/staff/history" id="servedHistory"'));
check('the new-order button still lives in #ordersbar', staffHtml.includes('id="ordersbar"') && staffHtml.includes('id="newOrderBtn"'));
check('the new-order button stays hidden until the role gate shows it', /id="ordersbar"[^>]*hidden/.test(staffHtml));

check('BOARD_TEXT is one English-only constants block', /const BOARD_TEXT = Object\.freeze\(\{/.test(prelude));
check('all five status/state helpers are present', [
  'boardLaneOrder', 'preferredLane', 'cardStageHint', 'emptyLaneHtml', 'boardEmptyHtml'
].every((name) => prelude.includes(`function ${name}`)));
check('the board uses the existing copy for statuses and actions', /staff\.\$\{lane\}/.test(staffJs) && /BUTTON_LABEL\[lane\]/.test(staffJs));
check('the existing 15-minute late threshold is unchanged', simpleConst('LATE_MINS') === 'const LATE_MINS = 15;' && /const late = mins > LATE_MINS;/.test(staffJs));
check('no invented 5/10-minute thresholds appear in board timing', !/mins\s*[<>]=?\s*(5|10)\b/.test(staffJs));

const moveGate = staffJs.match(/const canAdvance[\s\S]*?const canBack[^\n]*/)?.[0] ?? '';
check('card actions are gated only by state.moves', moveGate.includes('state.moves.has(') && /canAdvance/.test(moveGate) && /canBack/.test(moveGate));
check('the move gate has no hard-coded role names', !/['"](?:waiter|kitchen|manager|owner)['"]/.test(moveGate) && !/state\.staff\?\.role/.test(moveGate));
check('the button markup keeps the existing data hooks', /canAdvance \? `<button class="card__advance"[\s\S]{0,300}?data-next=/.test(staffJs) && /canBack \? `<button class="card__back"[\s\S]{0,300}?data-back=/.test(staffJs));
check('owner still has no board tabs', /owner:\s*\[\]/.test(staffJs) && /RECEIPT_ROLES = \['waiter', 'manager'\]/.test(staffJs));

const renderBody = staffJs.match(/function render\(\)\s*\{[\s\S]*?\n}/)?.[0] ?? '';
check('render keeps Recent completed collapsed unless done tab selected', renderBody.includes('const showServedOnly = state.lane === \'delivered\';') && /if \(showServedOnly\) \{\s*recent\.open = true;/.test(renderBody) && /recent\.dataset\.auto === '1'/.test(renderBody));
check('render keeps the completed panel visible for its empty state', /const showServedBox = served\.length > 0 \|\| showServedOnly;/.test(renderBody) && /servedBox\.hidden = !showServedBox;/.test(renderBody) && /lane__empty/.test(renderBody));
check('render still paints lanes, tabs and the filter without rebuilding menu switches', renderBody.length > 0 && !/renderStock|paintStock|paintSwitches/.test(renderBody));

/* ------------------------------------------------------ rendered card roles */

section('Role permissions on rendered cards');

const waiterReady = renderCard('waiter', 'ready');
check('waiter Ready card has one Complete action', countOf(waiterReady, 'class="card__advance"') === 1 && waiterReady.includes('data-next="delivered"') && waiterReady.includes('Mark completed'));
check('waiter Ready card has no back-step', !waiterReady.includes('card__back'));
check('waiter New card shows the waiting line, not a kitchen action', !renderCard('waiter', 'new').includes('card__advance') && renderCard('waiter', 'new').includes('Sent to kitchen'));
check('waiter Preparing card shows Being cooked', !renderCard('waiter', 'preparing').includes('card__advance') && renderCard('waiter', 'preparing').includes('Being cooked'));
check('waiter cards offer the receipt link on staff orders', waiterReady.includes('card__receipt'));

const kitchenNew = renderCard('kitchen', 'new');
const kitchenPreparing = renderCard('kitchen', 'preparing');
const kitchenReady = renderCard('kitchen', 'ready');
check('kitchen New card advances to Preparing', countOf(kitchenNew, 'class="card__advance"') === 1 && kitchenNew.includes('data-next="preparing"'));
check('kitchen Preparing card advances to Ready', countOf(kitchenPreparing, 'class="card__advance"') === 1 && kitchenPreparing.includes('data-next="ready"'));
check('kitchen Ready card cannot complete an order', !kitchenReady.includes('card__advance') && !kitchenReady.includes('data-next="delivered"'));
check('kitchen Ready card tells the kitchen the waiter is needed', kitchenReady.includes('card__stage') && kitchenReady.includes('Waiting for the waiter'));
check('kitchen cards never show a receipt link', !kitchenNew.includes('card__receipt') && !kitchenReady.includes('card__receipt'));

const managerNew = renderCard('manager', 'new');
const managerPreparing = renderCard('manager', 'preparing');
const managerReady = renderCard('manager', 'ready');
check('manager New card advances to Preparing without a back-step', managerNew.includes('data-next="preparing"') && !managerNew.includes('card__back'));
check('manager Preparing card has advance and back-step', managerPreparing.includes('data-next="ready"') && managerPreparing.includes('data-back="new"'));
check('manager Ready card has complete and back-step', managerReady.includes('data-next="delivered"') && managerReady.includes('data-back="preparing"'));
check('manager cards keep one primary action each', countOf(managerNew, 'class="card__advance"') === 1 && countOf(managerPreparing, 'class="card__advance"') === 1 && countOf(managerReady, 'class="card__advance"') === 1);
check('manager cards have no stage placeholder when a move is allowed', !managerNew.includes('card__stage') && !managerPreparing.includes('card__stage') && !managerReady.includes('card__stage'));

const waiterNoMoves = renderCard('waiter', 'ready', {}, []);
check('an empty allowedMoves list hides the Complete action even for waiter', !waiterNoMoves.includes('card__advance'));
const kitchenWithComplete = renderCard('kitchen', 'ready', {}, ['ready>delivered']);
check('a move on allowedMoves is the only thing that shows the Complete action', kitchenWithComplete.includes('card__advance') && kitchenWithComplete.includes('data-next="delivered"'));
check('owner has no board view label', (() => {
  const board = boardFactory(makeState('owner', []), escapeHtml, sinceSent, deliveredClock, fulfilment);
  return board.boardViewText() === '';
})());

const managerVoidCard = renderCard('manager', 'new');
check('manager card offers a labelled Void order action', managerVoidCard.includes('class="card__void"') &&
  managerVoidCard.includes('data-void="CC-0008"') && managerVoidCard.includes('Void order') &&
  managerVoidCard.includes('aria-label="Void order CC-0008"'));
check('waiter, kitchen and owner cards expose no Void action',
  ['waiter', 'kitchen', 'owner'].every((role) =>
    !renderCard(role, 'new').includes('data-void') && !renderCard(role, 'ready').includes('data-void')));
check('a voided order renders no board card',
  renderCard('manager', 'new', { voided_at: '2026-12-26T10:00:00.000Z' }) === '');

/* ---------------------------------------------------- card visual content */

section('Card hierarchy and content');

const tableCard = renderCard('manager', 'new');
check('ticket reference is rendered', tableCard.includes('class="card__ref"') && tableCard.includes('CC-0008'));
check('Table label is the large place hero', tableCard.includes('class="card__place">Table 1</span>'));
check('Takeaway label is the place hero', renderCard('waiter', 'ready', { id: 'CC-0009', order_type: 'takeaway', table_or_room: null, created_by_name: '' }).includes('class="card__place">Takeaway</span>'));
check('item quantities are emphasized separately from dish names', tableCard.includes('class="q__num">2</span>') && tableCard.includes('class="q__x" aria-hidden="true">×</span>') && tableCard.includes('card__itemname">Beef Burger</span>'));
check('both dish lines are readable', tableCard.includes('Beef Burger') && tableCard.includes('Tea'));
check('kitchen note is highlighted with its label', tableCard.includes('class="card__note"') && tableCard.includes('No onions') && tableCard.includes('<b>Note:</b>'));
check('staff stamp stays on the card', tableCard.includes('class="card__by"') && tableCard.includes('by Winta Waiter'));
check('elapsed time shows a number, text label and symbol', tableCard.includes('card__age">3 min</span>') && tableCard.includes('On time') && tableCard.includes('✓') && tableCard.includes('data-age="ok"'));
check('the live timer caption is preserved', tableCard.includes('since sent'));

for (const mins of [5, 10, 15]) {
  const html = renderCard('manager', 'new', { created_at: minutesAgo(mins) });
  check(`${mins} min card is not marked late (15-minute threshold)`, !html.includes('card--late') && !html.includes('data-age="late"') && html.includes('On time'));
}
const lateCard = renderCard('manager', 'new', { created_at: minutesAgo(16) });
check('over 15 min card is late with text and warning symbol', lateCard.includes('card--late') && lateCard.includes('data-age="late"') && lateCard.includes('Late') && lateCard.includes('▲'));

/* --------------------------------------------------------- states and counts */

section('Lanes, counts, completed and empty states');

const board = boardFactory(makeState('manager'), escapeHtml, sinceSent, deliveredClock, fulfilment);
const renderedNewLane = board.laneHtml('new', [makeOrder()]);
check('New lane shows its name and count', renderedNewLane.includes('data-lane="new"') && renderedNewLane.includes('lane__name">New</h2>') && renderedNewLane.includes('lane__tally">1</span>'));
check('Preparing lane renders its card', board.laneHtml('preparing', [makeOrder({ status: 'preparing', id: 'CC-0006' })]).includes('card--preparing') && board.laneHtml('preparing', [makeOrder({ status: 'preparing', id: 'CC-0006' })]).includes('CC-0006'));
check('Ready lane renders its card', board.laneHtml('ready', [makeOrder({ status: 'ready', id: 'CC-0007' })]).includes('card--ready') && board.laneHtml('ready', [makeOrder({ status: 'ready', id: 'CC-0007' })]).includes('CC-0007'));
for (const [lane, title] of [['new', 'No new orders'], ['preparing', 'Nothing preparing'], ['ready', 'Nothing ready to serve']]) {
  const empty = board.laneHtml(lane, []);
  check(`${lane} empty state is intentional and labelled`, empty.includes('lane__empty') && empty.includes(`lane__empty-title">${title}<`) && empty.includes('lane__empty-note'));
}

const counts = board.tilesHtml([
  makeOrder({ id: 'A', status: 'new' }),
  makeOrder({ id: 'B', status: 'preparing' }),
  makeOrder({ id: 'C', status: 'preparing' }),
  makeOrder({ id: 'D', status: 'ready' }),
  makeOrder({ id: 'E', status: 'delivered' }),
  makeOrder({ id: 'F', status: 'delivered' })
]);
check('count tiles carry New, Preparing, Ready and Completed', ['new', 'preparing', 'ready', 'delivered'].every((lane) => counts.includes(`data-lane="${lane}"`)));
check('tile counts match the orders', counts.includes('data-lane="new">\n        <span class="boardtile__sym" aria-hidden="true"></span>\n        <span class="boardtile__count">1</span>') && counts.includes('data-lane="preparing">\n        <span class="boardtile__sym" aria-hidden="true"></span>\n        <span class="boardtile__count">2</span>') && counts.includes('data-lane="ready">\n        <span class="boardtile__sym" aria-hidden="true"></span>\n        <span class="boardtile__count">1</span>') && counts.includes('data-lane="delivered">\n        <span class="boardtile__sym" aria-hidden="true"></span>\n        <span class="boardtile__count">2</span>'));
check('tiles label the fourth status Completed', counts.includes('boardtile__label">Completed</span>'));
check('waiter tile/tab order starts with Ready to serve', (() => {
  const waiterBoard = boardFactory(makeState('waiter'), escapeHtml, sinceSent, deliveredClock, fulfilment);
  return waiterBoard.boardLaneOrder().join(',') === 'ready,new,preparing';
})());
check('kitchen and manager lane order stays New, Preparing, Ready', (() => {
  const kitchenBoard = boardFactory(makeState('kitchen'), escapeHtml, sinceSent, deliveredClock, fulfilment);
  const managerBoard = boardFactory(makeState('manager'), escapeHtml, sinceSent, deliveredClock, fulfilment);
  return kitchenBoard.boardLaneOrder().join(',') === 'new,preparing,ready' && managerBoard.boardLaneOrder().join(',') === 'new,preparing,ready';
})());
check('default phone lane is Ready for waiter and New for kitchen', (() => {
  const waiterBoard = boardFactory(makeState('waiter'), escapeHtml, sinceSent, deliveredClock, fulfilment);
  const kitchenBoard = boardFactory(makeState('kitchen'), escapeHtml, sinceSent, deliveredClock, fulfilment);
  const managerBoard = boardFactory(makeState('manager'), escapeHtml, sinceSent, deliveredClock, fulfilment);
  return waiterBoard.preferredLane('waiter') === 'ready'
    && kitchenBoard.preferredLane('kitchen') === 'new'
    && managerBoard.preferredLane('manager') === null;
})());
check('role view labels are present for board roles only', (() => {
  const waiterBoard = boardFactory(makeState('waiter'), escapeHtml, sinceSent, deliveredClock, fulfilment);
  const kitchenBoard = boardFactory(makeState('kitchen'), escapeHtml, sinceSent, deliveredClock, fulfilment);
  const managerBoard = boardFactory(makeState('manager'), escapeHtml, sinceSent, deliveredClock, fulfilment);
  return waiterBoard.boardViewText() === 'Waiter view' && kitchenBoard.boardViewText() === 'Kitchen view' && managerBoard.boardViewText() === 'Manager view';
})());

const completedOrder = makeOrder({
  id: 'CC-0005', status: 'delivered', created_at: minutesAgo(4), delivered_at: minutesAgo(3),
  item_count: 3
});
const completedHtml = board.servedListHtml([completedOrder]);
check('completed row shows ticket, place, item count and took time', completedHtml.includes('CC-0005') && completedHtml.includes('Table 1') && completedHtml.includes('3 items') && completedHtml.includes('took') && completedHtml.includes('1 min'));
check('completed row says not recorded when the stamp is missing', board.servedListHtml([{ ...completedOrder, delivered_at: null }]).includes('not recorded'));
check('the empty completed state has a clear line', /emptyCompleted: 'No completed orders yet\.'/.test(prelude) && renderBody.includes('BOARD_TEXT.emptyCompleted'));
check('active lanes only receive their own status; completed stays in recent', renderBody.includes('laneHtml(lane, orders.filter((o) => o.status === lane))') && renderBody.includes("orders.filter((o) => o.status === 'delivered')"));

const emptyCreate = board.boardEmptyHtml(true);
const emptyKitchen = board.boardEmptyHtml(false);
check('empty board hero says All caught up and explains itself', emptyCreate.includes('All caught up') && emptyCreate.includes('No open orders. New orders appear here as soon as they are sent.'));
check('empty board hero offers New order to waiter/manager only', emptyCreate.includes('data-new-order') && emptyCreate.includes('New order') && !emptyKitchen.includes('data-new-order'));

/* --------------------------------------------------------- responsive rules */

section('Responsive breakpoints and overflow safety');

const p2Start = brandCss.indexOf('Phase 2 - service board visual redesign');
const boardCss = p2Start >= 0 ? brandCss.slice(p2Start) : '';
check('Phase 2 stylesheet section is present', boardCss.length > 0);
check('status tabs are hidden by default and only shown under 700px', /\.staff \.tabs \{\s*display: none;/.test(boardCss));
check('390px phone uses four status tabs and one lane column', /@media \(max-width: 699px\) \{[\s\S]*?\.staff \.tabs \{\s*display: grid;\s*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\);/.test(boardCss));
check('phone tabs are 60px tall touch targets', /\.staff \.tabs button \{[\s\S]*?min-height: 60px;/.test(boardCss));
check('phone lanes are single-column and leave room for bottom navigation', /\.staff \.lanes \{[\s\S]*?grid-template-columns: minmax\(0, 1fr\);/.test(boardCss) && /\.staff #panel-orders \{ padding-bottom: calc\(80px \+ env\(safe-area-inset-bottom, 0\)\); \}/.test(boardCss));
check('768px tablet uses a two-column board', /@media \(min-width: 700px\) and \(max-width: 899px\) \{[\s\S]*?\.staff \.lanes \{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/.test(boardCss));
check('1366px desktop uses a three-column board', /@media \(min-width: 900px\) \{[\s\S]*?\.staff \.lanes \{\s*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/.test(boardCss));
check('desktop and tablet respect the 1500px content ceiling', /max-width: 1500px;/.test(boardCss));
check('card hierarchy uses the 28px place label, bold quantities and highlighted note', /\.staff \.card__place \{[\s\S]*?font-size: 28px;/.test(boardCss) && /\.staff \.card__items \.q \{[\s\S]*?font-size: 18px;/.test(boardCss) && /\.staff \.card__note \{[\s\S]*?background: var\(--status-warn-bg\);/.test(boardCss));
check('primary action is a 52px full-width target', /\.staff \.card__advance \{[\s\S]*?min-height: 52px;/.test(boardCss) && /\.staff \.card__advance \{[\s\S]*?width: 100%;/.test(boardCss));
for (const [label, regex] of [
  ['receipt link', /\.staff \.card__receipt \{[\s\S]*?min-height: 44px;/],
  ['back-step control', /\.staff \.card__back \{[\s\S]*?width: 44px;\s*height: 44px;/],
  ['stage line', /\.staff \.card__stage \{[\s\S]*?min-height: 44px;/],
  ['place filter', /\.staff \.boardbar \.placebar button \{[\s\S]*?min-height: 44px;/],
  ['count tile', /\.staff \.boardtile \{[\s\S]*?min-height: 48px;/],
  ['recent summary', /\.staff \.recent__summary \{[\s\S]*?min-height: 52px;/],
  ['history link', /\.staff \.recent__history \{[\s\S]*?min-height: 44px;/]
]) {
  check(`${label} meets the 44px touch floor`, regex.test(boardCss));
}
check('overflow-safe grids and text wrapping are in place', /minmax\(0, 1fr\)/.test(boardCss) && /min-width: 0;/.test(boardCss) && /overflow-wrap: anywhere;/.test(boardCss) && /flex-wrap: wrap;/.test(boardCss));
check('no overflow-x: hidden is used to paper over layout', !/overflow-x\s*:\s*hidden/.test(boardCss));
const fixedWide = [...boardCss.matchAll(/(?:^|\n)\s*(?:min-width|width):\s*(\d+)px/g)]
  .filter((m) => Number(m[1]) > 350);
check('no fixed-width board elements exceed a phone viewport', fixedWide.length === 0, fixedWide.map((m) => m[0].trim()).join(', '));

/* ------------------------------------------------------------------ result */

console.log(`\n  test-board: ${fails.length === 0 ? 'ok' : `${fails.length} failure(s)`}`);
if (fails.length) {
  for (const fail of fails) console.log(`    FAIL  ${fail}`);
  process.exit(1);
}
