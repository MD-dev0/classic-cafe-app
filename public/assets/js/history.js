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
  makeI18n, makeMoney, fulfilment, deliveredClock, createdClock, elapsed,
  historyEventDate, historyEventClock, voidedClock
} from './i18n.js';
import { initPasswordReveals } from './password-reveal.js';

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
  receiptFor: 'Receipt for {id}',
  details: 'Order details',
  staff: 'Staff',
  sentAt: 'Sent at',
  openDetails: 'View details for {id}'
});

/*
 * Manager void UI and voided-order history labels. English only for the same
 * recorded V1 exception, kept in one block so translating this screen later is
 * one edit.
 */
const VOID_TEXT = Object.freeze({
  action: 'Void order',
  actionFor: 'Void order {id}',
  title: 'Void order {id}?',
  orderLine: '{id} at {place}',
  irreversible: 'Voiding removes this order from the board and from sales. It cannot be reversed through the normal interface.',
  reasonLabel: 'Reason for voiding (3-200 characters)',
  reasonPlaceholder: 'Why is this order being voided?',
  count: '{count} of 200 characters',
  cancel: 'Keep order',
  confirm: 'Void order',
  confirming: 'Voiding…',
  errorRequired: 'Enter a reason of 3 to 200 characters.',
  errorShort: 'The reason must be at least 3 characters.',
  errorLong: 'The reason must be 200 characters or fewer.',
  errorSave: 'The order could not be voided. Try again.',
  voidLabel: 'VOID',
  voidedBy: 'Voided by {name}',
  voidedByLabel: 'Voided by',
  reason: 'Reason',
  voidedAtLabel: 'Voided at',
  voidReason: 'Reason: {reason}'
});

/* Phase 6 sign-in loading label, one English-only block like above. */
const SIGNIN_TEXT = Object.freeze({
  signingIn: 'Signing in…'
});

/* Only these two roles may read a receipt; the server enforces it too. */
const RECEIPT_ROLES = ['waiter', 'manager'];

const state = {
  config: null,
  i18n: null,
  money: null,
  staff: null,
  orders: [],
  historyFilter: 'all',   // 'all' or 'delivered' - client-side; the API exposes
                          // delivered events (membership by event), and Cancelled
                          // is deliberately not added yet.
  selectedOrderId: null,
  voidOrderId: null,
  voiding: false,
  loading: false
};

const api = async (path, options) => {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    ...options
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(body.error ?? 'Something went wrong'), {
      status: res.status,
      code: body.code ?? null,
      body
    });
  }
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
  state.money = makeMoney(config);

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
  closeHistoryDetail();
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
  $('logoutBtn').textContent = i18n.t('staff.signOut');

  $('pageTitle').textContent = i18n.t('staff.historyTitle');
  $('pageIntro').textContent = i18n.t('staff.historyIntro');

  // With no rooms configured the place filter uses the table label from copy.
  const placeKey = placeFilterKey();

  // Filter labels and column headings, all from copy.
  $('fDateLabel').textContent = i18n.t('staff.historyFilterDate');
  $('fRefLabel').textContent = i18n.t('staff.historyFilterRef');
  $('fPlaceLabel').textContent = i18n.t(placeKey);
  $('clearBtn').textContent = i18n.t('staff.historyClear');
  $('findBtn').textContent = i18n.t('staff.historySearch');
  $('empty').textContent = i18n.t('staff.historyEmpty');

  $('histStatusLabel').textContent = i18n.t('staff.historyFilterStatus');
  $('histStatusAll').textContent = i18n.t('staff.historyFilterAll');
  $('histStatusDelivered').textContent = i18n.t('staff.historyFilterDelivered');
  $('histStatusAll').setAttribute('aria-pressed', String(state.historyFilter === 'all'));
  $('histStatusDelivered').setAttribute('aria-pressed', String(state.historyFilter === 'delivered'));

  const head = (id, key) => { $(id).textContent = i18n.t(key); };
  head('hRef', 'staff.historyFilterRef');
  head('hWhen', 'staff.historyFilterDate');
  head('hPlace', placeKey);
  $('hStaff').textContent = HISTORY_TEXT.staff;
  head('hItems', 'guest.items');
  head('hWait', 'staff.waiting');
  head('hTotal', 'guest.total');
  head('hStatus', 'staff.historyFilterStatus');

  $('historyDetailKicker').textContent = HISTORY_TEXT.details;
  $('historyDetailClose').setAttribute('aria-label', i18n.t('staff.close'));

  renderLangbar();
  i18n.onChange(() => {
    paintChrome();
    renderRows();   // the rows carry language, so they are rebuilt on a switch
  });
}

/* With no rooms configured the place label says "Table", never "Table or room". */
function placeFilterKey() {
  return (state.config?.locations?.rooms ?? []).length > 0 ? 'staff.historyFilterPlace' : 'guest.tableLabel';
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
      closeHistoryDetail();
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

function historyMoney(amount) {
  return state.money ? state.money(amount) : '';
}

function notRecordedText(i18n) {
  const text = i18n.t('staff.notRecorded');
  return text ? text.charAt(0).toLocaleUpperCase(i18n.code) + text.slice(1) : text;
}

function itemCountText(order, i18n) {
  const count = Number(order.item_count ?? 0);
  return `${count} ${i18n.t(count === 1 ? 'guest.item' : 'guest.items')}`;
}

function historyStaffName(order) {
  return order.created_by_name || order.created_by || '';
}

function voidStatusCell(order) {
  const who = order.voided_by_name || order.voided_by || '';
  const reason = order.void_reason || '';
  return `<span class="hist__voidwrap">
    <span class="hist__status hist__status--void">${escapeHtml(VOID_TEXT.voidLabel)}</span>
    <span class="hist__voidmeta">
      ${who ? `<span class="hist__voidby">${escapeHtml(VOID_TEXT.voidedBy.replace('{name}', who))}</span>` : ''}
      ${reason ? `<span class="hist__voidreason">${escapeHtml(VOID_TEXT.voidReason.replace('{reason}', reason))}</span>` : ''}
    </span>
  </span>`;
}

function renderRows() {
  const { i18n } = state;
  let orders = state.orders;
  if (state.historyFilter === 'delivered') {
    orders = orders.filter((o) => !!o.delivered_at && !o.voided_at);
  }
  const body = $('rows');

  const delivered = orders.filter((o) => !!o.delivered_at && !o.voided_at);
  const tookMs = delivered
    .map((o) => o.delivered_at && o.created_at
      ? new Date(o.delivered_at).getTime() - new Date(o.created_at).getTime()
      : null)
    .filter((t) => t != null && Number.isFinite(t));
  const average = tookMs.length ? tookMs.reduce((a, b) => a + b, 0) / tookMs.length : null;
  const avgText = average === null
    ? notRecordedText(i18n)
    : Math.round(average / 60000) + ' min';
  $('summary').hidden = false;
  $('summary').innerHTML =
    `<span class="hist__stat"><strong>${escapeHtml(delivered.length)}</strong> ${escapeHtml(i18n.t('staff.summaryDelivered'))}</span>` +
    `<span class="hist__stat"><strong>${escapeHtml(avgText)}</strong> ${escapeHtml(i18n.t('staff.summaryAverage'))}</span>`;

  $('empty').hidden = orders.length > 0;
  if (!orders.length) {
    body.innerHTML = '';
    $('count').textContent = '';
    $('more').hidden = true;
    closeHistoryDetail();
    return;
  }

  body.innerHTML = orders.map((o) => {
    const waitText = Number(o.wait_minutes) > 0
      ? elapsed(o.created_at, i18n.code, o.wait_minutes * 60000)
      : notRecordedText(i18n);
    const waitCell = Number(o.wait_minutes) > 0
      ? `<span class="hist__time">${escapeHtml(waitText)}</span>`
      : `<span class="hist__none">${escapeHtml(waitText)}</span>`;
    const dateText = historyEventDate(o) || notRecordedText(i18n);
    const clockText = historyEventClock(o, i18n);
    const statusKey = `staff.${o.status}`;
    const staffName = historyStaffName(o);
    const selected = state.selectedOrderId === o.id;

    /* A receipt exists only for a staff-created order, and only these two roles
       may open one. The server refuses the rest regardless of this link. */
    const receipt = RECEIPT_ROLES.includes(state.staff?.role) && o.created_by
      ? ` <a class="hist__receipt" href="/staff/receipt?id=${encodeURIComponent(o.id)}"
           aria-label="${escapeHtml(HISTORY_TEXT.receiptFor.replace('{id}', o.id))}">${escapeHtml(HISTORY_TEXT.receipt)}</a>`
      : '';
    const statusHtml = o.voided_at
      ? voidStatusCell(o)
      : `<span class="hist__status hist__status--${escapeHtml(o.status)}">${escapeHtml(i18n.t(statusKey))}</span>`;

    /*
     * data-label on every cell so the tablet/phone card layout rests on the same
     * cells, not a second table or a second wording; the labels are the column
     * headings' copy.
     */
    return `<tr class="hist__row${o.voided_at ? ' hist__row--void' : ''}${selected ? ' hist__row--selected' : ''}" data-order-id="${escapeHtml(o.id)}">
      <td class="hist__cell hist__cell--ref" data-label="${escapeHtml(i18n.t('staff.historyFilterRef'))}">
        <span class="hist__refwrap">
          <button class="hist__refbtn" type="button" data-detail-id="${escapeHtml(o.id)}"
                  aria-haspopup="dialog" aria-label="${escapeHtml(HISTORY_TEXT.openDetails.replace('{id}', o.id))}">
            <span class="hist__ref">${escapeHtml(o.id)}</span>
          </button>${receipt}
        </span>
      </td>
      <td class="hist__cell hist__cell--when" data-label="${escapeHtml(i18n.t('staff.historyFilterDate'))}">
        <span class="hist__date">${escapeHtml(dateText)}</span>
        <span class="hist__time">${escapeHtml(clockText)}</span>
      </td>
      <td class="hist__cell hist__cell--place" data-label="${escapeHtml(i18n.t(placeFilterKey()))}">
        <span class="hist__place">${escapeHtml(placeLabel(o))}</span>
      </td>
      <td class="hist__cell hist__cell--staff" data-label="${escapeHtml(HISTORY_TEXT.staff)}">
        ${staffName
          ? `<span class="hist__staffname">${escapeHtml(staffName)}</span>`
          : `<span class="hist__none">${escapeHtml(notRecordedText(i18n))}</span>`}
      </td>
      <td class="hist__cell hist__cell--items" data-label="${escapeHtml(i18n.t('guest.items'))}">
        <span class="hist__itemcount">${escapeHtml(itemCountText(o, i18n))}</span>
      </td>
      <td class="hist__cell hist__cell--wait" data-label="${escapeHtml(i18n.t('staff.waiting'))}">
        ${waitCell}
      </td>
      <td class="hist__cell hist__cell--total" data-label="${escapeHtml(i18n.t('guest.total'))}">
        <span class="hist__total">${escapeHtml(historyMoney(o.total))}</span>
      </td>
      <td class="hist__cell hist__cell--status" data-label="${escapeHtml(i18n.t('staff.historyFilterStatus'))}">
        ${statusHtml}
      </td>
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

  syncHistoryDetail(orders);
}

/* ------------------------------------------------------- order detail panel */

function historyDetailHtml(o) {
  const { i18n } = state;
  const statusKey = `staff.${o.status}`;
  const staffName = historyStaffName(o);
  const dateText = historyEventDate(o) || notRecordedText(i18n);
  const deliveredText = o.delivered_at ? deliveredClock(o, i18n) : notRecordedText(i18n);
  const sentText = createdClock(o, i18n);
  const took = fulfilment(o, i18n);
  const tookText = took === null ? notRecordedText(i18n) : took;
  const waitText = Number(o.wait_minutes) > 0
    ? elapsed(o.created_at, i18n.code, o.wait_minutes * 60000)
    : notRecordedText(i18n);
  const items = (o.items ?? []).map((l) => `<li class="hist__detailitem">
        <span class="hist__detailqty">${escapeHtml(l.quantity)} ×</span>
        <span class="hist__detailname">${escapeHtml(i18n.pick(l.name))}</span>
        <span class="hist__detailprice">${escapeHtml(historyMoney(l.line_total))}</span>
      </li>`).join('');
  const note = o.note
    ? `<section class="hist__detailnote">
        <h3 class="hist__detailsection">${escapeHtml(i18n.t('staff.guestNote'))}</h3>
        <p>${escapeHtml(o.note)}</p>
      </section>`
    : '';
  const receipt = RECEIPT_ROLES.includes(state.staff?.role) && o.created_by
    ? `<a class="plate plate--quiet hist__detailreceipt" href="/staff/receipt?id=${encodeURIComponent(o.id)}"
         aria-label="${escapeHtml(HISTORY_TEXT.receiptFor.replace('{id}', o.id))}">${escapeHtml(HISTORY_TEXT.receipt)}</a>`
    : '';
  const canVoid = state.staff?.role === 'manager' && !o.voided_at;
  const actions = [
    receipt,
    canVoid
      ? `<button class="plate plate--quiet hist__detailvoid" type="button" data-void="${escapeHtml(o.id)}"
                 aria-label="${escapeHtml(VOID_TEXT.actionFor.replace('{id}', o.id))}">${escapeHtml(VOID_TEXT.action)}</button>`
      : ''
  ].filter(Boolean).join('');
  const actionRow = actions ? `<div class="hist__detailactions">${actions}</div>` : '';
  const voidInfo = o.voided_at
    ? `<section class="hist__detailvoidinfo">
        <h3 class="hist__detailsection">${escapeHtml(VOID_TEXT.voidLabel)}</h3>
        <dl class="hist__detaillist">
          <div class="hist__detailrow"><dt>${escapeHtml(VOID_TEXT.voidedByLabel)}</dt><dd>${escapeHtml(o.voided_by_name || o.voided_by || notRecordedText(i18n))}</dd></div>
          <div class="hist__detailrow"><dt>${escapeHtml(VOID_TEXT.reason)}</dt><dd>${escapeHtml(o.void_reason || notRecordedText(i18n))}</dd></div>
          <div class="hist__detailrow"><dt>${escapeHtml(VOID_TEXT.voidedAtLabel)}</dt><dd>${escapeHtml(voidedClock(o, i18n))}</dd></div>
        </dl>
      </section>`
    : '';
  const statusHtml = o.voided_at
    ? `<span class="hist__status hist__status--void">${escapeHtml(VOID_TEXT.voidLabel)}</span>`
    : `<span class="hist__status hist__status--${escapeHtml(o.status)}">${escapeHtml(i18n.t(statusKey))}</span>`;

  return `
    <div class="hist__detailsummary">
      ${statusHtml}
      <strong class="hist__detailtotal">${escapeHtml(historyMoney(o.total))}</strong>
    </div>
    <dl class="hist__detaillist">
      <div class="hist__detailrow"><dt>${escapeHtml(i18n.t('staff.historyFilterDate'))}</dt><dd>${escapeHtml(dateText)}</dd></div>
      <div class="hist__detailrow"><dt>${escapeHtml(i18n.t('staff.deliveredAt'))}</dt><dd>${escapeHtml(deliveredText)}</dd></div>
      <div class="hist__detailrow"><dt>${escapeHtml(HISTORY_TEXT.sentAt)}</dt><dd>${escapeHtml(sentText)}</dd></div>
      <div class="hist__detailrow"><dt>${escapeHtml(i18n.t('staff.fulfilment'))}</dt><dd>${escapeHtml(tookText)}</dd></div>
      <div class="hist__detailrow"><dt>${escapeHtml(i18n.t('staff.waiting'))}</dt><dd>${escapeHtml(waitText)}</dd></div>
      <div class="hist__detailrow"><dt>${escapeHtml(i18n.t(placeFilterKey()))}</dt><dd>${escapeHtml(placeLabel(o))}</dd></div>
      <div class="hist__detailrow"><dt>${escapeHtml(HISTORY_TEXT.staff)}</dt><dd>${escapeHtml(staffName || notRecordedText(i18n))}</dd></div>
    </dl>
    <section class="hist__detailitems">
      <h3 class="hist__detailsection">${escapeHtml(i18n.t('guest.items'))}</h3>
      <ul class="hist__detailitemlist">${items}</ul>
      <p class="hist__detailgrand"><span>${escapeHtml(i18n.t('guest.total'))}</span><span>${escapeHtml(historyMoney(o.total))}</span></p>
    </section>
    ${voidInfo}
    ${note}
    ${actionRow}`;
}

function paintHistoryDetail(order) {
  const dialog = $('historyDetail');
  if (!dialog) return;
  $('historyDetailTitle').textContent = order.id;
  const body = $('historyDetailBody');
  const html = historyDetailHtml(order);
  if (body.innerHTML !== html) body.innerHTML = html;
}

function syncHistoryDetail(orders) {
  const dialog = $('historyDetail');
  if (!state.selectedOrderId) return;
  const order = orders.find((o) => o.id === state.selectedOrderId);
  if (!order) {
    closeHistoryDetail();
    return;
  }
  paintHistoryDetail(order);
  if (dialog && !dialog.open) {
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }
}

function openHistoryDetail(id) {
  const orders = state.orders.filter((o) =>
    state.historyFilter !== 'delivered' || (!!o.delivered_at && !o.voided_at)
  );
  const order = orders.find((o) => o.id === id);
  if (!order) return;
  state.selectedOrderId = id;
  syncHistorySelection();
  paintHistoryDetail(order);
  const dialog = $('historyDetail');
  if (dialog && !dialog.open) {
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }
}

function closeHistoryDetail() {
  state.selectedOrderId = null;
  const dialog = $('historyDetail');
  if (dialog?.open) {
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }
  syncHistorySelection();
}

function syncHistorySelection() {
  const body = $('rows');
  if (!body?.querySelectorAll) return;
  for (const row of body.querySelectorAll('.hist__row')) {
    row.classList.toggle('hist__row--selected', row.dataset.orderId === state.selectedOrderId);
  }
}

/* ----------------------------------------------------------- void dialog */

function showVoidError(message) {
  const el = $('voidError');
  el.textContent = message ?? '';
  el.hidden = !message;
}

function paintVoidDialog() {
  const reason = $('voidReason').value;
  $('voidCount').textContent = VOID_TEXT.count.replace('{count}', String(reason.trim().length));
  const confirm = $('voidConfirm');
  confirm.disabled = state.voiding;
  confirm.textContent = state.voiding ? VOID_TEXT.confirming : VOID_TEXT.confirm;
}

function openVoidDialog(id) {
  if (state.staff?.role !== 'manager') return;
  const order = state.orders.find((o) => o.id === id) ?? null;
  if (order?.voided_at) return;
  state.voidOrderId = id;
  state.voiding = false;
  $('voidTitle').textContent = VOID_TEXT.title.replace('{id}', id);
  $('voidOrder').textContent = VOID_TEXT.orderLine
    .replace('{id}', id)
    .replace('{place}', order ? placeLabel(order) : '');
  $('voidText').textContent = VOID_TEXT.irreversible;
  $('voidReasonLabel').textContent = VOID_TEXT.reasonLabel;
  const input = $('voidReason');
  input.value = '';
  input.placeholder = VOID_TEXT.reasonPlaceholder;
  input.disabled = false;
  $('voidCancel').textContent = VOID_TEXT.cancel;
  showVoidError('');
  paintVoidDialog();
  const dialog = $('voidDialog');
  if (dialog && !dialog.open) {
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.hidden = false;
  }
  input.focus();
}

function closeVoidDialog(force = false) {
  if (state.voiding && !force) return;
  state.voidOrderId = null;
  state.voiding = false;
  const dialog = $('voidDialog');
  if (dialog?.open) {
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.hidden = true;
  }
}

async function submitVoidOrder() {
  const id = state.voidOrderId;
  if (!id || state.voiding) return;
  const reason = $('voidReason').value.trim();
  if (!reason) return showVoidError(VOID_TEXT.errorRequired);
  if (reason.length < 3) return showVoidError(VOID_TEXT.errorShort);
  if (reason.length > 200) return showVoidError(VOID_TEXT.errorLong);
  showVoidError('');
  state.voiding = true;
  paintVoidDialog();
  try {
    await api(`/api/orders/${encodeURIComponent(id)}/void`, {
      method: 'POST',
      body: JSON.stringify({ reason })
    });
  } catch (err) {
    state.voiding = false;
    paintVoidDialog();
    if (err.status === 401) {
      closeVoidDialog(true);
      await load();
      return;
    }
    showVoidError(err.message || VOID_TEXT.errorSave);
    return;
  }
  state.voiding = false;
  closeVoidDialog(true);
  await load();
}

/* ------------------------------------------------------------------ wire */

function wire() {
  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('loginError');
    const btn = $('loginBtn');
    err.hidden = true;
    err.textContent = '';
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    btn.textContent = SIGNIN_TEXT.signingIn;
    passwordReveal.reset();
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
      $('password').value = '';
      const { staff } = await api('/api/session');
      state.staff = staff;
      enter();
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      passwordReveal.reset();
    } finally {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      btn.textContent = state.i18n.t('staff.signIn');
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

  /* Selecting a row or its ticket opens the detail panel; links keep working. */
  $('rows').addEventListener('click', (e) => {
    if (e.target.closest('a')) return;
    const row = e.target.closest('.hist__row');
    if (!row) return;
    const trigger = e.target.closest('[data-detail-id]');
    openHistoryDetail(trigger ? trigger.dataset.detailId : row.dataset.orderId);
  });
  const detail = $('historyDetail');
  $('historyDetailClose').addEventListener('click', closeHistoryDetail);
  detail.addEventListener('click', (e) => {
    if (e.target === detail) closeHistoryDetail();
  });
  detail.addEventListener('close', () => {
    state.selectedOrderId = null;
    syncHistorySelection();
  });
  $('historyDetailBody').addEventListener('click', (e) => {
    const voidBtn = e.target.closest('[data-void]');
    if (voidBtn) openVoidDialog(voidBtn.dataset.void);
  });

  $('voidReason').addEventListener('input', paintVoidDialog);
  $('voidCancel').addEventListener('click', () => closeVoidDialog());
  $('voidConfirm').addEventListener('click', submitVoidOrder);
  $('voidDialog').addEventListener('close', () => {
    state.voiding = false;
    state.voidOrderId = null;
    $('voidReason').value = '';
    showVoidError('');
  });
  $('voidDialog').addEventListener('cancel', (e) => {
    if (state.voiding) e.preventDefault();
  });
  $('voidDialog').addEventListener('click', (e) => {
    if (e.target === $('voidDialog')) closeVoidDialog();
  });

  $('logoutBtn').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    location.href = '/staff';
  });
}

const passwordReveal = initPasswordReveals();
window.addEventListener('pagehide', () => passwordReveal.reset());

boot();
