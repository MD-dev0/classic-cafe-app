/* =============================================================================
   history.js - the staff order history.

   A record of what this venue has delivered, read straight from the same ORDERS
   and ORDER_ITEMS rows the board reads. There is no second store and nothing is
   copied: an order that appears here is the order the board saw.

   Two ideas carry the whole page.

   Membership is by EVENT, not by current status. The query asks for
   delivered_at IS NOT NULL, so an order that went out and was later stepped back
   to "ready" is still here - the food reached the table, and that happened. The
   board's compact "Served today" list asks the different question "what has the
   board finished right now" and filters on status there instead. Same stored
   column, same duration helper, different question - so the two pages can never
   contradict each other about when a delivery happened.

   Every figure comes from stored timestamps. delivered_at - created_at is the
   duration, computed once per render from two columns that are not going to
   change under us. An order delivered before the product began recording
   delivered_at has no honest duration and says so; it is never filled in from
   updated_at, which records when somebody last edited the order rather than when
   the food arrived.

   Nothing here is venue-specific. The business name, the ticket prefix, the
   table and room labels and every word on the page come from /api/config.
   ========================================================================== */

import { applyTheme, renderLogo, escapeHtml } from './theme.js';
import {
  makeI18n, fulfilment, deliveredClock, createdClock, deliveredDate, elapsed
} from './i18n.js';

const $ = (id) => document.getElementById(id);

/* How many the page asks for. The server caps this separately, so a hand-edited
   ?limit= does not become an unbounded read. */
const PAGE_LIMIT = 100;

/* Roles the server allows to read /api/history. Kept here only to choose the
   right screen; the refusal itself is the server's job. */
const HISTORY_ROLES = ['waiter', 'kitchen', 'manager'];

/*
 * Slice 2B labels, English only for V1 (AGENTS.md rule 27). One block, so the
 * receipt link and the Takeaway place can be translated in one edit later.
 */
const HISTORY_TEXT = Object.freeze({
  takeaway: 'Takeaway',
  receipt: 'Receipt',
  receiptFor: 'Receipt for {id}'
});

/* Only these two roles may read a receipt; the server enforces it too. */
const RECEIPT_ROLES = ['waiter', 'manager'];

const state = {
  config: null,
  i18n: null,
  staff: null,
  orders: [],
  historyFilter: 'all',   // 'all' or 'delivered' - client-side; the API exposes
                          // delivered events (membership by event), and Cancelled
                          // is deliberately not added yet.
  loading: false
};

const api = async (path, options) => {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    ...options
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error ?? 'Something went wrong'), { status: res.status, body });
  return body;
};

/* ------------------------------------------------------------------ boot */

async function boot() {
  const config = await api('/api/config').catch(() => null);
  if (!config) {
    document.body.innerHTML =
      '<p style="padding:40px;font-family:system-ui">Could not reach the server.</p>';
    return;
  }
  state.config = config;
  applyTheme(config);

  /*
   * No phone-language guessing here, exactly as on the board: a waiter opening
   * this on a guest's phone should read the venue's language, not the browser's
   * guess at theirs. The storage key is shared with the board on purpose, so the
   * language chosen on one is the language on the other.
   */
  state.i18n = makeI18n(config, { storageKey: 'gara.stafflang', detect: false });

  paintChrome();
  wire();

  /*
   * The session decides which of the two screens is shown, before anything is
   * fetched. An anonymous visitor sees the sign-in form and never reaches the
   * table; the orders themselves are behind the same check on the API, so this is
   * about not showing an empty page that reads as "no history" rather than about
   * secrecy.
   */
  const { staff } = await api('/api/session').catch(() => ({ staff: null }));
  if (staff) {
    state.staff = staff;
    /*
     * Being signed in is not the same as being allowed. The owner is read-only
     * and has no history in V1; the API refuses `/api/history` for that role, so
     * the page must say why instead of rendering a table that looks empty.
     */
    if (!HISTORY_ROLES.includes(staff.role)) showDenied();
    else enter();
  } else {
    $('login').hidden = false;
  }
}

/*
 * The page a signed-in role without history access sees. It names the reason and
 * offers a way back, so nobody is left on a blank screen or a misleading zero.
 */
function showDenied() {
  $('hist').hidden = true;
  $('login').hidden = true;
  const denied = $('denied');
  denied.hidden = false;
  $('deniedTitle').textContent = state.i18n.t('staff.historyTitle');
  $('deniedText').textContent = `${state.staff?.name ?? 'This account'} cannot view order history. History is for waiters, kitchen and managers.`;
  $('deniedBack').textContent = 'Back to the service board';
}

function paintChrome() {
  const { config, i18n } = state;

  $('loginMark').innerHTML = renderLogo(config, { size: 38, tone: 'brassLight' });
  $('loginName').textContent = config.brand.name.en;
  $('loginSub').textContent = i18n.t('staff.loginTitle');
  $('userLabel').textContent = i18n.t('staff.username');
  $('passLabel').textContent = i18n.t('staff.password');
  $('loginBtn').textContent = i18n.t('staff.signIn');

  $('histMark').innerHTML = renderLogo(config, { size: 26, tone: 'brassLight' });
  $('histVenue').textContent = config.brand.name.en;
  $('histTitle').textContent = i18n.t('staff.history');
  $('printLink').textContent = i18n.t('staff.qrCodes');
  $('historyLink').textContent = i18n.t('staff.history');
  $('boardLink').textContent = i18n.t('staff.title');

  $('pageTitle').textContent = i18n.t('staff.historyTitle');
  $('pageIntro').textContent = i18n.t('staff.historyIntro');

  // With no rooms configured the place filter says "Table", never "Table or room".
  const placeKey = (config.locations?.rooms ?? []).length > 0 ? 'staff.historyFilterPlace' : 'guest.tableLabel';

  // Filter labels and column headings, all from copy.
  $('fDateLabel').textContent = i18n.t('staff.historyFilterDate');
  $('fRefLabel').textContent = i18n.t('staff.historyFilterRef');
  $('fPlaceLabel').textContent = i18n.t(placeKey);
  $('clearBtn').textContent = i18n.t('staff.historyClear');
  $('empty').textContent = i18n.t('staff.historyEmpty');

  $('histStatusLabel').textContent = i18n.t('staff.historyFilterStatus');
  $('histStatusAll').textContent = i18n.t('staff.historyFilterAll');
  $('histStatusDelivered').textContent = i18n.t('staff.historyFilterDelivered');
  $('histStatusAll').setAttribute('aria-pressed', String(state.historyFilter === 'all'));
  $('histStatusDelivered').setAttribute('aria-pressed', String(state.historyFilter === 'delivered'));

  const head = (id, key) => { $(id).textContent = i18n.t(key); };
  head('hRef', 'staff.historyFilterRef');
  head('hDate', 'staff.historyFilterDate');
  head('hCreated', 'staff.sinceSent');
  head('hDelivered', 'staff.deliveredAt');
  head('hTook', 'staff.fulfilment');
  head('hWait', 'staff.waiting');
  head('hPlace', placeKey);
  head('hItems', 'guest.items');
  head('hStatus', 'staff.delivered');

  renderLangbar();
  i18n.onChange(() => {
    paintChrome();
    renderRows();   // the rows carry language, so they are rebuilt on a switch
  });
}

function renderLangbar() {
  const bar = $('langbar');
  bar.innerHTML = '';
  for (const lang of state.i18n.languages) {
    const b = document.createElement('button');
    b.type = 'button';
    b.lang = lang.code;
    b.textContent = lang.label;
    b.title = lang.name;
    b.setAttribute('aria-pressed', String(lang.code === state.i18n.code));
    b.addEventListener('click', () => state.i18n.set(lang.code));
    bar.append(b);
  }
}

/* ------------------------------------------------------------------ data */

/** The filters, sent as query parameters. Only what has been typed is sent, so an
 *  empty box does not narrow the result to nothing. */
function filterParams() {
  const p = new URLSearchParams();
  const date = $('fDate').value;
  const ref = $('fRef').value.trim();
  const place = $('fPlace').value.trim();
  if (date) p.set('date', date);
  if (ref) p.set('ref', ref);
  if (place) p.set('place', place);
  p.set('limit', String(PAGE_LIMIT));
  return p;
}

async function load() {
  if (state.loading) return;
  state.loading = true;
  try {
    const { orders } = await api(`/api/history?${filterParams()}`);
    state.orders = orders;
    /*
     * A 401 here means the session expired while the page was open, which happens
     * over a long shift. Handing the visitor the sign-in form is the honest
     * response: the data is not theirs to keep looking at.
     */
  } catch (err) {
    if (err.status === 401) {
      state.orders = [];
      $('hist').hidden = true;
      $('login').hidden = false;
      return;
    }
    /*
     * 403 is a role refusal, not an expiring session. Show the denied screen:
     * an empty table here would claim the venue served nothing.
     */
    if (err.status === 403) {
      state.orders = [];
      showDenied();
      return;
    }
    state.orders = [];
  } finally {
    state.loading = false;
  }
  renderRows();
}

/* --------------------------------------------------------------- render */

function enter() {
  $('login').hidden = true;
  $('hist').hidden = false;
  $('histWho').textContent = state.staff
    ? `${state.staff.name} | ${state.staff.role}`
    : '';
  load();
}

/** The venue's own word for a place, from config.locations, falling back to the raw
 *  id for a table that has been taken out of service since the order was placed. */
function placeLabel(order) {
  const { i18n, config } = state;
  if (order.order_type === 'takeaway' || !order.table_or_room) return HISTORY_TEXT.takeaway;
  const { tables = [], rooms = [] } = config?.locations ?? {};
  const room = rooms.find((r) => String(r.id) === String(order.table_or_room));
  const table = tables.find((t) => String(t.id) === String(order.table_or_room));
  const loc = room ?? table;
  const key = room ? 'guest.roomLabel' : 'guest.tableLabel';
  return `${i18n.t(key)} ${loc?.number ?? order.table_or_room}`;
}

function renderRows() {
  const { i18n } = state;
  let orders = state.orders;
  if (state.historyFilter === 'delivered') orders = orders.filter((o) => !!o.delivered_at);
  const body = $('rows');

  $('empty').hidden = orders.length > 0;
  if (!orders.length) {
    body.innerHTML = '';
    return;
  }

  body.innerHTML = orders.map((o) => {
    const took = fulfilment(o, i18n);

    /*
     * The duration cell. A dash-with-caption when there is no recorded delivery
     * time, because that order genuinely has no honest fulfilment figure and a
     * number here would be a guess wearing a fact's clothes.
     */
    const tookCell = took === null
      ? `<span class="hist__none">${escapeHtml(i18n.t('staff.notRecorded'))}</span>`
      : escapeHtml(took);

    const deliveredCell = o.delivered_at
      ? `<span class="hist__time">${escapeHtml(deliveredClock(o, i18n))}</span>`
      : `<span class="hist__none">${escapeHtml(i18n.t('staff.notRecorded'))}</span>`;

    /*
     * Current status, kept distinct from the delivery record. An order delivered
     * and then stepped back to ready shows BOTH "delivered 14:32" and a status of
     * "ready", which is exactly right: the food went out, and the board now holds
     * the order again.
     */
    const statusKey = `staff.${o.status}`;

    /*
     * The wait this guest was quoted, which is a stored column on the order and
     * not something this page measures.
     *
     * It goes through the same shared elapsed() as every other duration here, and
     * is given a fixed span instead of a start time - that is the difference
     * between "how long ago" and "how long", and elapsed() already takes one.
     * So the quoted wait, the fulfilment figure and the board's own timers cannot
     * end up spelling a minute two different ways on two different screens.
     */
    const waitCell = Number(o.wait_minutes) > 0
      ? `<span class="hist__time">${escapeHtml(elapsed(o.created_at, i18n.code, o.wait_minutes * 60000))}</span>`
      : `<span class="hist__none">${escapeHtml(i18n.t('staff.notRecorded'))}</span>`;

    const items = o.items
      .map((l) => `<li><span class="hist__q">${l.quantity}</span><span>${escapeHtml(i18n.pick(l.name))}</span></li>`)
      .join('');

    const note = o.note
      ? `<p class="hist__note"><b>${escapeHtml(i18n.t('staff.guestNote'))}:</b> ${escapeHtml(o.note)}</p>`
      : '';

    /* A receipt exists only for a staff-created order, and only these two roles
       may open one. The server refuses the rest regardless of this link. */
    const receipt = RECEIPT_ROLES.includes(state.staff?.role) && o.created_by
      ? ` <a class="hist__receipt" href="/staff/receipt?id=${encodeURIComponent(o.id)}"
           aria-label="${escapeHtml(HISTORY_TEXT.receiptFor.replace('{id}', o.id))}">${escapeHtml(HISTORY_TEXT.receipt)}</a>`
      : '';

    /*
     * data-label on every cell so the phone layout can restyle the table into
     * stacked records without a second set of markup or a second render path. The
     * label text is the same copy the column headings use.
     */
    /*
     * The cell order here and the phone card in history.css are one decision, not
     * two: nth-child 1..9 is what that layout places, so the quoted wait sits at 6
     * and the status last. A comment in the stylesheet says the same thing.
     */
    return `<tr class="hist__row">
      <td data-label="${escapeHtml(i18n.t('staff.historyFilterRef'))}"><span class="hist__ref">${escapeHtml(o.id)}</span>${receipt}</td>
      <td data-label="${escapeHtml(i18n.t('staff.historyFilterDate'))}">${escapeHtml(deliveredDate(o) || i18n.t('staff.notRecorded'))}</td>
      <td data-label="${escapeHtml(i18n.t('staff.sinceSent'))}"><span class="hist__time">${escapeHtml(createdClock(o, i18n))}</span></td>
      <td data-label="${escapeHtml(i18n.t('staff.deliveredAt'))}">${deliveredCell}</td>
      <td data-label="${escapeHtml(i18n.t('staff.fulfilment'))}">${tookCell}</td>
      <td data-label="${escapeHtml(i18n.t('staff.waiting'))}">${waitCell}</td>
      <td data-label="${escapeHtml(i18n.t('staff.historyFilterPlace'))}">${escapeHtml(placeLabel(o))}</td>
      <td data-label="${escapeHtml(i18n.t('guest.items'))}" class="hist__cellitems">
        <ul class="hist__items">${items}</ul>
        ${note}
      </td>
      <td data-label="${escapeHtml(i18n.t('staff.delivered'))}"><span class="hist__status hist__status--${escapeHtml(o.status)}">${escapeHtml(i18n.t(statusKey))}</span></td>
    </tr>`;
  }).join('');

  const shown = orders.length;
  $('count').textContent = i18n
    .t('staff.historyCount')
    .replace('{shown}', String(shown))
    .replace('{total}', String(shown));

  // Honest about truncation: if the server returned a full page there is more
  // behind it, and saying so beats a silently incomplete record.
  const more = shown >= PAGE_LIMIT;
  $('more').hidden = !more;
  if (more) {
    $('more').textContent = i18n
      .t('staff.historyMore')
      .replace('{shown}', String(shown))
      .replace('{total}', `+${PAGE_LIMIT}`);
  }

  /* Day summary: orders delivered and their average fulfilment time. */
  const delivered = orders.filter((o) => !!o.delivered_at);
  const tooks = delivered.map((o) => fulfilment(o, i18n)).filter((t) => t !== null);
  const average = tooks.length ? tooks.reduce((a, b) => a + b, 0) / tooks.length : null;
  const noun = delivered.length === 1 ? i18n.t('guest.item') : i18n.t('guest.items');
  const avgText = average === null
    ? i18n.t('staff.notRecorded')
    : Math.round(average / 60000) + ' min';
  $('summary').hidden = false;
  $('summary').textContent =
    `${escapeHtml(delivered.length)} ${escapeHtml(noun)} ${escapeHtml(i18n.t('staff.summaryDelivered'))}  •  ` +
    `<strong>${escapeHtml(avgText)}</strong> ${escapeHtml(i18n.t('staff.summaryAverage'))}`;
}

/* ------------------------------------------------------------------ wire */

function wire() {
  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('loginError').hidden = true;
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ username: $('username').value.trim(), password: $('password').value })
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? 'That username and password do not match.');
      }
      const { staff } = await api('/api/session');
      state.staff = staff;
      enter();
    } catch (err) {
      $('loginError').textContent = err.message;
      $('loginError').hidden = false;
      setPasswordShown(false, { refocus: true });
    }
  });

  /*
   * Filters are read on submit rather than on every keystroke. A history list can
   * be long, and re-fetching on each character means either a request per letter
   * or a debounce timer that is one more thing to get wrong. The Find button is
   * here for touch, and Enter works in the fields for a keyboard.
   */
  $('filters').addEventListener('submit', (e) => {
    e.preventDefault();
    load();
  });

  $('clearBtn').addEventListener('click', () => {
    $('fDate').value = '';
    $('fRef').value = '';
    $('fPlace').value = '';
    load();
  });

  $('histStatusAll').addEventListener('click', () => {
    state.historyFilter = 'all';
    $('histStatusAll').setAttribute('aria-pressed', 'true');
    $('histStatusDelivered').setAttribute('aria-pressed', 'false');
    load();
  });
  $('histStatusDelivered').addEventListener('click', () => {
    state.historyFilter = 'delivered';
    $('histStatusDelivered').setAttribute('aria-pressed', 'true');
    $('histStatusAll').setAttribute('aria-pressed', 'false');
    load();
  });

  $('logoutBtn').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    location.href = '/staff';
  });

  wirePasswordReveal();
}

/* The same eye control as the board's sign-in, in the same place. Duplicated
 * rather than shared because these two pages are separate documents with separate
 * scripts and sharing would mean a module for nine lines - the logic is the same
 * and the comment on the board's copy explains why the icon shows the state. */
function setPasswordShown(shown, { refocus = false } = {}) {
  const input = $('password');
  const btn = $('passReveal');
  input.type = shown ? 'text' : 'password';
  btn.setAttribute('aria-pressed', String(shown));
  btn.setAttribute('aria-label', shown ? 'Hide password' : 'Show password');
  if (refocus) input.focus();
}

function wirePasswordReveal() {
  $('passReveal').addEventListener('click', () => {
    setPasswordShown($('password').type === 'password');
  });
}

boot();
