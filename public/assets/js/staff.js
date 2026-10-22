/* =============================================================================
   staff.js — the service board.

   Sign in, then watch three lanes: new, preparing, ready. One tap moves an order
   on. A four-second poll keeps the board live; it is deliberately simple and
   robust, because a board that silently stops updating mid-service is worse than
   one that is a second behind.
   ========================================================================== */

import { applyTheme, renderLogo, escapeHtml } from './theme.js';
/*
 * sinceSent / fulfilment / deliveredClock / deliveredDate all live in i18n.js
 * rather than here, because the history page reads the same stored columns through
 * the same helpers. Two screens computing a duration each is how a board and a
 * history page end up disagreeing about the same order.
 */
import { makeI18n, elapsed, sinceSent, fulfilment, deliveredClock, deliveredDate, isoDate } from './i18n.js';

const $ = (id) => document.getElementById(id);
const POLL_MS = 4000;

const api = async (path, options) => {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    ...options
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error ?? 'Something went wrong'), { status: res.status });
  return body;
};

const LANES = ['new', 'preparing', 'ready'];
const NEXT = { new: 'preparing', preparing: 'ready', ready: 'delivered' };
const PREV = { preparing: 'new', ready: 'preparing', delivered: 'ready' };
/* Past the wait time the guest was promised, a card is late. Worth flagging. */
const LATE_FACTOR = 1.4;

/*
 * The table/room filter. The keys name a copy entry and a kind to match on; the
 * order of this list is the order the buttons appear in.
 */
const PLACES = [
  { key: 'staff.filterAll', kind: null },
  { key: 'staff.filterTables', kind: 'table' },
  { key: 'staff.filterRooms', kind: 'room' }
];

const state = {
  config: null,
  i18n: null,
  staff: null,
  orders: [],
  tab: 'new',
  place: 'all',
  known: new Set(),
  first: true,
  /*
   * The switches and the stock panel.
   *
   * None of this is touched by the four-second poll. That is the whole design
   * constraint of this part of the board: render() redraws the lanes, and a poll
   * that rebuilt a list of every dish switch would pull a half-pressed one out from
   * under a thumb. So the panel is built when it is opened, and afterwards only
   * by the thing the member of staff actually did.
   */
  settings: { orderingPaused: false, chime: false, soldOutCount: 0 },
  menu: null,
  stockQuery: '',
  stockOpen: false
};

/* ------------------------------------------------------------------ boot */

async function boot() {
  const config = await api('/api/config').catch(() => null);
  if (!config) {
    document.body.innerHTML = '<p style="padding:40px;font-family:system-ui">Could not reach the server.</p>';
    return;
  }
  state.config = config;
  applyTheme(config);
  // No phone-language guessing here: a waiter opening the board on a guest's
  // phone should see the venue's language, not the browser's guess at theirs.
  state.i18n = makeI18n(config, { storageKey: 'gara.stafflang', detect: false });
  paintLogin();
  renderLangbar();

  const { staff } = await api('/api/session').catch(() => ({ staff: null }));
  if (staff) enterBoard(staff);
  else showLogin();

  wire();
}

function paintLogin() {
  const { config, i18n } = state;
  $('loginMark').innerHTML = renderLogo(config, { size: 38, tone: 'brassLight' });
  $('loginName').textContent = config.brand.name.en;
  $('loginSub').textContent = i18n.t('staff.loginTitle');
  $('userLabel').textContent = i18n.t('staff.username');
  $('passLabel').textContent = i18n.t('staff.password');
  $('loginBtn').textContent = i18n.t('staff.signIn');
  $('loginHint').innerHTML = 'Demo account <b>headwaiter</b>. Set your own with <code>node scripts/set-password.js</code>.';
}

function showLogin() {
  $('login').hidden = false;
  $('board').hidden = true;
}

function renderLangbar() {
  const bar = $('langbar');
  if (!bar) return;
  bar.innerHTML = '';
  for (const lang of state.i18n.languages) {
    const b = document.createElement('button');
    b.type = 'button';
    b.lang = lang.code;
    b.textContent = lang.label;
    b.title = lang.name;
    b.setAttribute('aria-pressed', String(lang.code === state.i18n.current));
    b.addEventListener('click', () => state.i18n.set(lang.code));
    bar.append(b);
  }
  state.i18n.onChange(() => {
    for (const b of bar.children) b.setAttribute('aria-pressed', String(b.lang === state.i18n.current));
    paintLogin();
    // enterBoard() calls render(), which redraws the place filter too, so its
    // labels change language with the rest of the board.
    if (!$('board').hidden) enterBoard(state.staff);
  });
}

function enterBoard(staff) {
  state.staff = staff;
  $('login').hidden = true;
  $('board').hidden = false;
  $('sheadVenue').textContent = state.config.brand.name.en;
  $('sheadMark').innerHTML = renderLogo(state.config, { size: 24, tone: 'brassLight' });
  $('sheadTitle').textContent = state.i18n.t('staff.title');
  // A pipe, not a middle dot: the design rules ban middot metadata, and a piped
  // pair reads as two fields rather than as one decorated string.
  $('sheadWho').textContent = `${staff.name} | ${staff.role}`;
  $('printLink').textContent = state.i18n.t('staff.qrCodes');
  $('historyLink').textContent = state.i18n.t('staff.history');
  $('logoutBtn').textContent = state.i18n.t('staff.signOut');
  $('servedTitle').textContent = state.i18n.t('staff.servedToday');
  paintStock();
  tickClock();
  render();
  startPolling();
  loadSettings();
}

let polling = false;
function startPolling() {
  if (polling) return; // one timer for the life of the page
  polling = true;
  setInterval(tickClock, 20000);
  setInterval(refresh, POLL_MS);
  setInterval(tickAges, 20000);
  /*
   * The switches are read on the same four seconds as the orders rather than
   * only when the panel is opened. Two staff, two devices, and one of them
   * pauses ordering while the other has the panel shut: without this the second
   * board shows a working kitchen while its guests' orders are being refused.
   * The pause bar and the sold-out tally both hang off this read.
   *
   * It re-paints aria-pressed and nothing else - see paintSwitches() - so it
   * still cannot take a half-pressed switch out from under a thumb.
   */
  setInterval(loadSettings, POLL_MS);
  refresh();
}

/**
 * The live timers tick on their own, so the board never looks frozen.
 *
 * Open cards only. A delivered card's value is frozen by design - it comes from
 * delivered_at minus created_at and must not move - so this deliberately queries
 * `.card__age` inside `[data-open]` cards and never touches a delivered one. It
 * also never reads updated_at: that column is re-stamped on every status write,
 * including a step backwards, so a timer built on it jumps whenever anybody edits
 * an order. created_at is the only start time this product stores, and sinceSent()
 * says so on the card.
 */
function tickAges() {
  if ($('board').hidden) return;
  for (const card of document.querySelectorAll('.card[data-open="1"]')) {
    const order = state.orders.find((o) => o.id === card.dataset.order);
    if (!order) continue;
    const age = card.querySelector('.card__age');
    if (age) age.textContent = sinceSent(order.created_at, state.i18n);
  }
}

function tickClock() {
  $('clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/* ---------------------------------------------------------------- board */

async function refresh() {
  let orders;
  try {
    ({ orders } = await api('/api/orders'));
  } catch (err) {
    if (err.status === 401) {
      state.first = false;
      showLogin();
      return;
    }
    return;
  }

  // Anything not seen before gets the one-off arrival flash.
  if (state.first) {
    for (const o of orders) state.known.add(o.id);
    state.first = false;
  } else {
    state.fresh = new Set(orders.filter((o) => !state.known.has(o.id)).map((o) => o.id));
  }
  for (const o of orders) state.known.add(o.id);

  /*
   * One chime per order that has just appeared, not one per poll. A poll that
   * found two new orders rings twice, spaced so it reads as two arrivals rather
   * than as one broken noise. The first poll after signing in is silent, or the
   * board would ring for every order already on it.
   */
  if (!state.first && state.settings.chime && state.fresh?.size) {
    let n = 0;
    for (const id of state.fresh) chime(n++);
  }

  state.orders = orders;
  render();
}

function renderTabs(orders) {
  const { i18n } = state;
  const tabs = $('tabs');
  tabs.innerHTML = '';
  for (const lane of [...LANES, 'delivered']) {
    const count = orders.filter((o) => o.status === lane).length;
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.lane = lane;
    b.setAttribute('aria-current', String(lane === state.tab));
    b.innerHTML = `${escapeHtml(i18n.t(`staff.${lane}`))} <span class="tally" data-hot="${lane === 'new' && count > 0}">${count}</span>`;
    b.addEventListener('click', () => {
      state.tab = lane;
      render();
    });
    tabs.append(b);
  }
}

/**
 * All / Tables / Rooms.
 *
 * A room order and a table order look identical on a card apart from the word
 * in the corner, so with ten of each on file a waiter wants the board narrowed
 * to the one part of the venue they are working.
 *
 * The tallies count OPEN work only - new, preparing, ready - because that is
 * the number a waiter scans the room for. They used to count every order on
 * file, delivered included, so a board holding two live orders behind a long
 * history of a finished service read 43 and looked like a crisis. "Served
 * today" is where the history belongs, and it does not need a number on the
 * filter as well to prove it is there.
 *
 * The counts still come from the unfiltered board, not from what is on screen:
 * a filter whose own numbers move every time you press it tells a waiter
 * nothing. The three counts stay put and only the cards move, so the one they
 * want is readable at a glance.
 */
function renderPlaces(all) {
  const { i18n, config } = state;
  const bar = $('placebar');

  /*
   * Whether the filter exists is a fact about the venue, not about the orders
   * that happen to be open: a cafe with only tables has nothing to filter, but
   * a hotel with ten of each should not see the control appear and disappear as
   * the room orders come and go. So it is config that decides, and the tallies
   * are what move.
   */
  const kinds = new Set([
    ...(config.locations?.tables ?? []).map(() => 'table'),
    ...(config.locations?.rooms ?? []).map(() => 'room')
  ]);
  if (kinds.size < 2) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  bar.hidden = false;

  bar.innerHTML = '';
  /*
   * Delivered is the only status left out. Open means still on a board somebody
   * has to act on, and the lanes are exactly LANES, so the tally and the
   * columns below it are counting the same set of orders.
   */
  const open = all.filter((o) => LANES.includes(o.status));
  for (const { key, kind } of PLACES) {
    const count = kind === null
      ? open.length
      : open.filter((o) => {
        // An id that is not on file is counted under All only: it cannot be
        // attributed to a table or a room, so putting it in either would be a
        // guess, and hiding it from the other view is why the filter never
        // filters it out of the cards.
        return findPlace(o.table_or_room).kind === kind;
      }).length;
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.place = kind ?? 'all';
    b.setAttribute('aria-pressed', String(state.place === (kind ?? 'all')));
    // Only "new" work is worth a red tally: it is the one number a waiter is
    // scanning for across the room.
    b.innerHTML = `${escapeHtml(i18n.t(key))} <span class="tally" data-hot="${kind !== 'room' && count > 0}">${count}</span>`;
    b.addEventListener('click', () => {
      state.place = kind ?? 'all';
      render();
    });
    bar.append(b);
  }
}

/** Orders the current filter lets through. Unknown ids are never filtered out:
 *  an order from a table that has since been renamed still belongs on the
 *  board under "All", and hiding it would lose a paid-for dish.
 *
 *  This is the single list the three lanes, the status tabs and "Served today"
 *  are all built from, so the filter applies to all of them at once. The tab
 *  tallies and the All/Tables/Rooms tallies deliberately do not come from it -
 *  see renderPlaces(). */
function visibleOrders(orders) {
  if (state.place === 'all') return orders;
  return orders.filter((o) => {
    const kind = findPlace(o.table_or_room).kind;
    return kind === state.place || kind === null;
  });
}

function render() {
  const { i18n } = state;
  const orders = visibleOrders(state.orders);
  renderTabs(orders);
  renderPlaces(state.orders);

  // Only the three working lanes get cards. Delivered orders are a record, not
  // something to action, so they live in the "Served today" list at the bottom.
  // Rendering them as a fourth lane put a card there whose button had no next
  // step, and duplicated every order on the page.
  const showServedOnly = state.tab === 'delivered';
  const showAll = window.matchMedia('(min-width: 900px)').matches;

  $('lanes').innerHTML = showServedOnly
    ? ''
    : LANES.filter((lane) => showAll || lane === state.tab)
        .map((lane) => laneHtml(lane, orders.filter((o) => o.status === lane)))
        .join('');

  /*
   * "Served today" answers a different question from the history page, and the
   * distinction is deliberate:
   *
   *   This list  - what has the board finished RIGHT NOW. status = 'delivered'.
   *   History   - what has this venue ever delivered. delivered_at IS NOT NULL.
   *
   * So an order that was delivered and then stepped back to ready drops off this
   * list (the board does not currently hold it as finished) while remaining in the
   * history (the food went out). Both read the SAME delivered_at column and the
   * SAME fulfilment() helper, so they can never disagree about when a delivery
   * happened - they differ only in which orders they include.
   *
   * The number is fulfilment(): delivered_at - created_at. It used to be
   * elapsed(created_at), which measured to NOW on a four-second poll, so a row
   * that had been served forty minutes ago read "40 min" and climbed all evening.
   * An order with no recorded delivery time says notRecorded rather than showing a
   * duration computed from updated_at, which means "last changed" rather than
   * "delivered".
   */
  const served = orders.filter((o) => o.status === 'delivered');
  const servedBox = $('served');
  // On the Delivered tab the panel is the answer to the tab, so it stays on
  // screen even when this filter has nothing in it and says so. On the other
  // tabs an empty "Served today" is simply not shown.
  const showServedBox = served.length > 0 || showServedOnly;
  servedBox.hidden = !showServedBox;
  if (showServedBox) {
    const noun = (n) => i18n.t(n === 1 ? 'guest.item' : 'guest.items');
    $('servedList').innerHTML = served.length
      ? served
          .slice(0, 12)
          .map((o) => {
            const took = fulfilment(o, i18n);
            return `<li>
              <span><span class="ref">${escapeHtml(o.id)}</span> ${escapeHtml(placeLabel(o))}</span>
              <span>${o.item_count} ${escapeHtml(noun(o.item_count))} ${
                took === null
                  ? `<span class="served__none">${escapeHtml(i18n.t('staff.notRecorded'))}</span>`
                  : `<span class="served__took">${escapeHtml(i18n.t('staff.fulfilment'))} ${escapeHtml(took)}</span>`
              }</span>
            </li>`;
          })
          .join('')
      : `<li class="lane__empty">${escapeHtml(i18n.t('staff.empty'))}</li>`;
  }
}

function laneHtml(lane, orders) {
  const { i18n } = state;
  // Oldest first inside a lane: the thing that has waited longest is the thing
  // that is most urgent, and it should be the first card a waiter sees.
  const sorted = [...orders].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const tone = { new: 'var(--oxblood)', preparing: 'var(--brass)', ready: 'var(--jade)', delivered: 'var(--ink-faint)' }[lane];

  return `<section class="lane" data-lane="${lane}" style="--tone:${tone}">
    <div class="lane__head">
      <h2 class="lane__name">${escapeHtml(i18n.t(`staff.${lane}`))}</h2>
      <span class="lane__tally">${sorted.length}</span>
    </div>
    ${sorted.length === 0
      ? `<p class="lane__empty">${escapeHtml(i18n.t('staff.empty'))}</p>`
      : `<ul class="lane__list">${sorted.map((o) => cardHtml(o, lane)).join('')}</ul>`}
  </section>`;
}

/**
 * Resolve the internal id on an order to something a waiter can read out loud.
 * The order stores the id the QR code carried (T7, 201); the board shows the
 * display number (7, 201) and works out whether it is a table or a room.
 *
 * Both the type word and the number come from config, so a venue that renames
 * Table 7 gets that label here with no code change. An order whose id is not on
 * file - a table taken out of service, a card printed before a rename - falls
 * back to the raw id rather than losing the order from the board.
 */
function findPlace(id) {
  const wanted = String(id);
  const { tables = [], rooms = [] } = state.config?.locations ?? {};
  const room = rooms.find((r) => String(r.id) === wanted);
  if (room) return { kind: 'room', loc: room };
  const table = tables.find((t) => String(t.id) === wanted);
  if (table) return { kind: 'table', loc: table };
  return { kind: null, loc: null };
}

function placeLabel(order) {
  const { i18n } = state;
  const { kind, loc } = findPlace(order.table_or_room);
  const key = kind === 'room' ? 'guest.roomLabel' : 'guest.tableLabel';
  return `${i18n.t(key)} ${loc?.number ?? order.table_or_room}`;
}

function cardHtml(order, lane) {
  const { i18n } = state;
  const mins = Math.max(0, Math.floor((Date.now() - new Date(order.created_at).getTime()) / 60000));
  const late = order.wait_minutes ? mins > order.wait_minutes * LATE_FACTOR : false;
  const next = NEXT[lane];
  const back = PREV[lane];

  const items = order.items
    .map((l) => `<li><span class="q">${l.quantity}</span><span>${escapeHtml(i18n.pick(l.name))}</span></li>`)
    .join('');

  const note = order.note
    ? `<p class="card__note"><b>${escapeHtml(i18n.t('staff.guestNote'))}:</b> ${escapeHtml(order.note)}</p>`
    : '';

  /*
   * One card, two kinds of timing, decided by whether the order has been delivered
   * rather than by which lane it is in.
   *
   * Open (new / preparing / ready, no delivery recorded): a live "since sent"
   * figure measured from created_at and refreshed by tickAges(), with the words
   * "since sent" beside it so nobody has to guess which start time it is.
   *
   * Delivered: frozen. The exact delivery clock time and the real duration
   * delivered_at - created_at. Never updated_at, never a running figure. This is
   * only reached if a delivered order is drawn as a card - the board's own "Served
   * today" list is the usual path - so the rule is stated in one place.
   */
  const isOpen = !order.delivered_at;
  const took = fulfilment(order, i18n);
  const timing = isOpen
    ? `<span class="card__age">${escapeHtml(sinceSent(order.created_at, i18n))}</span>
       <span class="card__since">${escapeHtml(i18n.t('staff.sinceSent'))}</span>`
    : `<span class="card__age card__age--done">${escapeHtml(deliveredClock(order, i18n))}</span>
       <span class="card__since">${
         took === null
           ? escapeHtml(i18n.t('staff.notRecorded'))
           : `${escapeHtml(i18n.t('staff.fulfilment'))} ${escapeHtml(took)}`
       }</span>`;

  return `<li class="card card--${lane} ${late ? 'card--late' : ''}" data-order="${escapeHtml(order.id)}" data-open="${isOpen ? '1' : '0'}" ${state.fresh?.has(order.id) ? 'data-fresh' : ''}>
    <div class="card__top">
      <span class="card__ref">${escapeHtml(order.id)}</span>
      <span class="card__where">
        <span class="card__place">${escapeHtml(placeLabel(order))}</span><br>
        ${timing}
      </span>
    </div>
    <ul class="card__items">${items}</ul>
    ${note}
    <div class="card__foot">
      <button class="card__advance" type="button" data-next="${escapeHtml(next)}" data-id="${order.id}">
        ${escapeHtml(i18n.t(`staff.${next}`))}
      </button>
      <button class="card__back" type="button" data-back="${escapeHtml(back)}" data-id="${order.id}"
        aria-label="${escapeHtml(i18n.t('staff.back'))}">
        <!-- One stroke, drawn here, in the button's own ink. It was a U+21B0
             character entity, a mark whose shape the device font decided - the
             same class of problem the section rail fixed with a drawn chevron. -->
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
             stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"
             aria-hidden="true" focusable="false">
          <path d="M4 9h10.5a5 5 0 0 1 0 10H9"></path>
          <path d="M8 4.5 3.5 9 8 13.5"></path>
        </svg>
      </button>
    </div>
  </li>`;
}

/* -------------------------------------------------------------- actions */

async function move(id, status) {
  const card = document.querySelector(`[data-order="${CSS.escape(id)}"]`);
  const btn = card?.querySelector('.card__advance');
  if (btn) btn.disabled = true;
  try {
    await api(`/api/orders/${encodeURIComponent(id)}/status`, {
      method: 'POST',
      body: JSON.stringify({ status })
    });
    await refresh();
  } catch (err) {
    toast(err.message, 'bad');
    if (btn) btn.disabled = false;
  }
}

/* ============================================================== switches */
/* --------------------------------------------------- what the kitchen has */

/*
 * The panel holds two venue-wide switches and one switch per dish.
 *
 * Every switch is a real <button> with aria-pressed, not a checkbox and not a
 * div with a click handler: it is reachable by keyboard, it announces its state,
 * and it is already 44px tall and focus-ringed by the stylesheet.
 */

/** Labels and the current state of the two master switches. */
function paintStock() {
  const { i18n } = state;
  $('stockBtnLabel').textContent = i18n.t('staff.stockOpen');
  $('stockTitle').textContent = i18n.t('staff.stockTitle');
  $('stockClose').textContent = i18n.t('staff.stockClose');
  $('stockSearchLabel').textContent = i18n.t('staff.stockSearch');
  $('stockSearch').placeholder = i18n.t('staff.stockSearch');
  $('stockNote').textContent = i18n.t('staff.stockNote');
  $('pauseSwLabel').textContent = i18n.t('staff.pauseOrdering');
  $('chimeSwLabel').textContent = i18n.t('staff.chime');
  paintSwitches();
  if (state.menu) renderStock();
}

/** Reflect the settings we hold. The only place a switch is set from state, so
 *  a switch can never be styled by something other than its own aria-pressed.
 *  Deliberately does not touch `disabled`: that belongs to the request in flight,
 *  and a settings refresh landing mid-request must not re-arm a control the
 *  member of staff is still holding down. */
function paintSwitches() {
  $('pauseSw').setAttribute('aria-pressed', String(state.settings.orderingPaused));
  $('chimeSw').setAttribute('aria-pressed', String(state.settings.chime));
  // The paused bar and the sold-out tally read the same object, so they are
  // painted from the same place: one state, one paint, no second chance for
  // the bar to disagree with the switch above it.
  paintPauseBar();
}

/*
 * The pause, said on the board itself rather than only on a switch inside a
 * panel that is closed while somebody is carrying plates.
 *
 * The sentence is the guest's own, reused rather than rewritten: it is the one
 * already written and reviewed in all four languages, and the two boards should
 * not disagree about what the pause is. The bar disappears the moment the
 * switch goes off, so a stale bar cannot leave a waiter believing the kitchen
 * has shut when it has not.
 */
function paintPauseBar() {
  const { i18n, settings } = state;
  const paused = !!settings.orderingPaused;
  $('pausebar').hidden = !paused;
  $('pauseNote').textContent = paused ? i18n.t('guest.orderingPaused') : '';
  $('resumeLabel').textContent = i18n.t('staff.resumeOrdering');
  paintSoldOutBadge();
}

/**
 * Sold-out dishes on the Menu link, and only when there is something to say.
 *
 * The number comes from the settings poll rather than from the panel, so it is
 * there with the panel shut - which is the whole point: a waiter who did not
 * know a dish went off needs to be able to find that out without opening the
 * panel at all. At zero the badge is removed rather than shown as a zero, because a
 * badge reading zero is a badge that has to be looked at every single service.
 */
function paintSoldOutBadge() {
  const { i18n } = state;
  const btn = $('stockBtn');
  const badge = $('stockBadge');
  const n = Number(state.settings.soldOutCount) || 0;
  badge.hidden = n <= 0;
  badge.textContent = n > 0 ? String(n) : '';
  // The badge is a bare number, so the sentence is what a screen reader gets.
  // It is the count string from the data, so it reads properly in all four
  // languages rather than as "3" in an Amharic board.
  const label = n > 0 ? i18n.t('staff.stockSold').replace('{count}', String(n)) : '';
  btn.setAttribute('aria-label', label || i18n.t('staff.stockOpen'));
}

async function loadSettings() {
  try {
    state.settings = await api('/api/settings');
  } catch {
    return; // the board still works; the switches keep the state they had
  }
  paintSwitches();
}

/**
 * Flip one of the two master switches.
 *
 * The button is pressed and disabled first, then the board takes the server's
 * answer rather than the value that was asked for. Two staff on two devices, and
 * the one whose tap lost should end up showing what is true.
 */
async function setSetting(flag, on) {
  const id = flag === 'orderingPaused' ? 'pauseSw' : 'chimeSw';
  const btn = $(id);
  btn.disabled = true;
  try {
    state.settings = await api('/api/settings', {
      method: 'POST',
      body: JSON.stringify({ [flag]: on })
    });
    // Turning the chime on happens inside this click, which is the gesture that
    // unlocks audio in a browser. Playing it here means the member of staff
    // hears that it works, rather than finding out during service.
    if (flag === 'chime' && state.settings.chime) {
      unlockAudio();
      chime(0);
    }
  } catch (err) {
    toast(err.message, 'bad');
  } finally {
    paintSwitches();
    btn.disabled = false;
  }
}

/* ------------------------------------------------------------ the panel */

async function openStock() {
  state.stockOpen = true;
  $('stock').hidden = false;
  $('stockBtn').setAttribute('aria-expanded', 'true');
  $('stockSearch').focus({ preventScroll: true });
  /*
   * Read fresh every time it is opened, so a dish marked sold out on another
   * device is already showing when this one arrives. If it fails we keep the list
   * we already have rather than emptying the panel: a list of switches is not
   * useful if it is empty.
   */
  try {
    const body = await api('/api/menu/stock');
    state.menu = { categories: body.categories, items: body.items };
  } catch (err) {
    if (!state.menu) {
      toast(err.message, 'bad');
      return;
    }
  }
  renderStock();
  loadSettings();
}

function closeStock() {
  state.stockOpen = false;
  $('stock').hidden = true;
  $('stockBtn').setAttribute('aria-expanded', 'false');
  $('stockBtn').focus({ preventScroll: true });
}

/** Matches on every name the dish carries, in every language, like the guest search. */
function stockHaystack(item) {
  const { i18n } = state;
  return `${Object.values(item.name ?? {}).join(' ')} ${String(item.price)} ${state.config.currency?.symbol ?? ''}`.toLowerCase();
}

/**
 * The dish list, built from data and grouped by section.
 *
 * Two flags, kept apart on purpose: `soldOut` is what a member of staff pressed,
 * and `available` is what the venue's own file says. A dish the file has already
 * taken off shows its switch off, because nobody pressed it.
 */
function renderStock() {
  const { i18n } = state;
  const menu = state.menu;
  if (!menu) return;

  const query = state.stockQuery.trim().toLowerCase();
  const match = (item) => !query || stockHaystack(item).includes(query);

  const sections = menu.categories
    .map((cat) => {
      const rows = menu.items.filter((i) => i.category === cat.id && match(i));
      if (!rows.length) return '';
      return `<section class="stock__section">
        <h3 class="stock__sectionname">${escapeHtml(i18n.pick(cat.name))}</h3>
        <ul class="stock__sectionlist">${rows.map(stockRow).join('')}</ul>
      </section>`;
    })
    .join('');

  $('stockList').innerHTML = sections
    || `<p class="stock__none">${escapeHtml(i18n.t('staff.stockNone'))}</p>`;

  refreshStockCount();
}

function stockRow(item) {
  const { i18n } = state;
  const alt = i18n.secondaryOf(item.name);
  // The row names the dish and the switch names its action, so with a full panel
  // on screen the accessible name has to say which dish it belongs to.
  const label = i18n.t('staff.soldOutItem').replace('{name}', i18n.pick(item.name));
  return `<li class="stock__row" data-item="${item.id}" data-sold="${item.soldOut}">
    <span class="stock__rowname">
      ${escapeHtml(i18n.pick(item.name))}
      ${alt ? `<span class="stock__rowalt" lang="${escapeHtml(i18n.secondaryLanguage)}">${escapeHtml(alt)}</span>` : ''}
    </span>
    <button class="sw stock__sw" type="button" data-soldout="${item.id}"
      aria-pressed="${item.soldOut}" aria-label="${escapeHtml(label)}">
      <span class="sw__track" aria-hidden="true"><span class="sw__knob"></span></span>
    </button>
  </li>`;
}

/**
 * Mark one dish sold out, or back in.
 *
 * The row is updated from the server's answer and nothing else, so the switch
 * can never end up pressed while the kitchen is still serving the dish. The
 * request is per dish: there is no bulk "sold out everything in this section",
 * because a switch that takes 20 taps to undo is one nobody will undo.
 */
async function markSoldOut(id, on) {
  const row = document.querySelector(`.stock__row[data-item="${CSS.escape(String(id))}"]`);
  const btn = row?.querySelector('[data-soldout]');
  if (btn) btn.disabled = true;
  try {
    const result = await api(`/api/menu/items/${encodeURIComponent(id)}/sold-out`, {
      method: 'POST',
      body: JSON.stringify({ soldOut: on })
    });
    const item = state.menu?.items.find((i) => i.id === result.menu_item_id);
    if (item) {
      item.soldOut = result.sold_out;
      item.available = result.available;
    }
    if (row) {
      row.dataset.sold = String(result.sold_out);
      btn?.setAttribute('aria-pressed', String(result.sold_out));
    }
    if (btn) btn.disabled = false;
    refreshStockCount();
  } catch (err) {
    if (btn) {
      btn.disabled = false;
      btn.setAttribute('aria-pressed', String(!on));
    }
    toast(err.message, 'bad');
  }
}

/** The count line, recomputed from the list rather than by hand, so the number
 *  under the search box is never a number someone typed. */
function refreshStockCount() {
  const { i18n } = state;
  const menu = state.menu;
  if (!menu) return;
  const query = state.stockQuery.trim().toLowerCase();
  const shown = menu.items.filter((i) => !query || stockHaystack(i).includes(query)).length;
  const sold = menu.items.filter((i) => i.soldOut).length;
  $('stockCount').textContent = i18n
    .t('staff.stockCount')
    .replace('{shown}', String(shown))
    .replace('{total}', String(menu.items.length))
    .concat(sold ? `, ${i18n.t('staff.stockSold').replace('{count}', String(sold))}` : '');
}

/* -------------------------------------------------------------- the chime */
/*
 * Synthesised, not loaded: two sine notes a fifth apart, each with a soft attack
 * and a long tail, so it is a chime and not a beep. There is no audio file to
 * fetch, which keeps the board's "nothing leaves this server" promise on a page
 * that has never had it tested.
 *
 * Browsers refuse to make a sound until the page has been touched, so the
 * AudioContext is created and resumed inside the tap on the switch - the gesture
 * itself is the permission, and that is why the switch plays one chime when it
 * is turned on.
 */
let audio = null;

function unlockAudio() {
  try {
    const Ctor = window.AudioContext ?? window.webkitAudioContext;
    if (!Ctor) return null;
    if (!audio) audio = new Ctor();
    if (audio.state === 'suspended') audio.resume();
    return audio;
  } catch {
    return null;
  }
}

function chime(index = 0) {
  const ctx = audio;
  if (!ctx) return;
  const at = ctx.currentTime + index * 0.26;
  for (const [step, freq] of [784, 1046.5].entries()) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const t = at + step * 0.12;
    // 0.0001 rather than 0: an exponential ramp cannot start from silence, and
    // a hard start is a click.
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.08, t + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.85);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.95);
  }
}

/* ------------------------------------------------------ password reveal */

/**
 * Show or hide the password.
 *
 * Changing an input's `type` is the whole trick, but it is not free: the value
 * survives, yet the caret and the scroll position do not reliably, and some
 * browsers drop focus. So the caret and scroll are captured first and put back,
 * and focus is restored only if the field had it - pressing the button moves
 * focus to the button, and a person who was mid-word in their password should
 * not have to start again.
 *
 * The button also re-hides on submit, so a password is never left on screen
 * after it has been sent. The verification itself is untouched: this changes how
 * the field looks, never what gets sent.
 */
function setPasswordShown(shown, { refocus = false } = {}) {
  const input = $('password');
  const btn = $('passReveal');

  if (input.type === (shown ? 'text' : 'password')) return;

  // Captured before the type changes, because selectionStart is read off a
  // field whose type is about to be rewritten.
  const wasFocused = refocus || document.activeElement === input;
  let start = 0;
  let end = 0;
  let scroll = 0;
  try {
    start = input.selectionStart ?? 0;
    end = input.selectionEnd ?? 0;
    scroll = input.scrollLeft;
  } catch {
    /* Some engines refuse selection on a password field. Nothing to restore. */
  }

  input.type = shown ? 'text' : 'password';
  btn.setAttribute('aria-pressed', String(shown));
  btn.setAttribute('aria-label', shown ? 'Hide password' : 'Show password');

  if (wasFocused) {
    input.focus({ preventScroll: true });
    try {
      input.setSelectionRange(start, end);
    } catch {
      /* still fine, just no caret to put back */
    }
    input.scrollLeft = scroll;
  }
}

function wirePasswordReveal() {
  $('passReveal').addEventListener('click', (e) => {
    e.preventDefault();
    // The click lands on the button, so pass refocus: hand the caret straight
    // back to the field the person was typing in.
    setPasswordShown($('password').type !== 'text', { refocus: true });
  });
}

function wire() {
  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('loginError');
    err.hidden = true;
    $('loginBtn').disabled = true;
    // Hidden again the moment it is sent, whether or not the sign-in works.
    setPasswordShown(false);
    try {
      const { staff } = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: $('username').value, password: $('password').value })
      });
      $('password').value = '';
      state.first = true;
      state.known.clear();
      enterBoard(staff);
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    } finally {
      $('loginBtn').disabled = false;
    }
  });

  wirePasswordReveal();

  $('logoutBtn').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    location.reload();
  });

  document.addEventListener('click', (e) => {
    const fwd = e.target.closest('[data-next]');
    if (fwd) return move(fwd.dataset.id, fwd.dataset.next);
    const back = e.target.closest('[data-back]');
    if (back) return move(back.dataset.id, back.dataset.back);
  });

  /*
   * One delegated handler for the whole stock panel, so the dish switches are
   * wired once rather than once per dish, and a row that is rebuilt by the search
   * box needs no re-binding.
   */
  document.addEventListener('click', (e) => {
    const sw = e.target.closest('[data-soldout]');
    if (sw) {
      const on = sw.getAttribute('aria-pressed') !== 'true';
      sw.setAttribute('aria-pressed', String(on));
      return markSoldOut(sw.dataset.soldout, on);
    }
  });

  $('stockBtn').addEventListener('click', () => {
    if (state.stockOpen) closeStock();
    else openStock();
  });
  $('stockClose').addEventListener('click', closeStock);

  $('pauseSw').addEventListener('click', () => {
    setSetting('orderingPaused', $('pauseSw').getAttribute('aria-pressed') !== 'true');
  });

  /* The same action as the panel switch, reachable with the panel shut. Both
     buttons go through setSetting, so both take the server's answer and both
     end up showing what is true. */
  $('resumeBtn').addEventListener('click', () => {
    setSetting('orderingPaused', false);
  });

  $('chimeSw').addEventListener('click', () => {
    setSetting('chime', $('chimeSw').getAttribute('aria-pressed') !== 'true');
  });

  $('stockSearch').addEventListener('input', (e) => {
    state.stockQuery = e.target.value;
    renderStock();
  });

  /*
   * Audio needs a gesture, and the tap on the switch is not always the first one:
   * a board can be opened on a device where the chime is already on - switched on
   * by whoever signed in first, or restored from the venue's own state - and then
   * that device would sit silent for the whole service because its switch was
   * never pressed. So the first interaction anywhere on the page unlocks audio
   * too, once, and only while the chime is actually wanted.
   */
  const unlockOnce = () => {
    if (state.settings.chime) unlockAudio();
    window.removeEventListener('pointerdown', unlockOnce);
    window.removeEventListener('keydown', unlockOnce);
  };
  window.addEventListener('pointerdown', unlockOnce, { once: false });
  window.addEventListener('keydown', unlockOnce, { once: false });

  /*
   * Escape closes the panel, and only the panel. While it is open the member of
   * staff is working, not navigating, so the key is bound here rather than
   * globally - the guest app binds it for its own sheet and neither should be
   * listening when the other is showing.
   */
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.stockOpen) closeStock();
  });
}

let toastTimer;
function toast(message, tone = 'ok') {
  const el = $('toast');
  el.textContent = message;
  el.dataset.tone = tone;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3600);
}

boot();
