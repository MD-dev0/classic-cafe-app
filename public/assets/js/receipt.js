/* =============================================================================
   receipt.js — one order, ready to print.

   The page is a shell. It asks /api/orders/:id for the order, which checks the
   signed-in role and refuses a guest order or an unknown id, then renders what
   the API returned. Nothing is read from the query string except the id, and
   the id itself is never drawn on the page.

   Printing is a server event. The Print button calls POST /api/orders/:id/print
   first and opens the browser dialog only when the server confirms. Opening the
   page does not count, a cancelled dialog does, and printing from the browser's
   own menu is not recorded — the page's Print button is the supported path.
   ========================================================================== */

import { applyTheme } from './theme.js';
import { makeMoney } from './i18n.js';

const $ = (id) => document.getElementById(id);

/*
 * Every word this screen draws, in one block. Slice 2B is English only for V1
 * (AGENTS.md rule 27); keeping it here makes translating the receipt one edit.
 * "Order receipt, not a tax invoice" is the exact required wording and
 * "REPRINT" is the banner the plan requires on a later print.
 */
const RECEIPT_TEXT = Object.freeze({
  pageTitle: 'Order receipt',
  loading: 'Loading the receipt…',
  disclaimer: 'Order receipt, not a tax invoice',
  order: 'Order',
  place: 'Place',
  ordered: 'Ordered',
  total: 'Total',
  items: 'Items',
  takenBy: 'Taken by {name}',
  print: 'Print',
  printing: 'Printing…',
  newOrder: 'New order',
  back: 'Back to board',
  sizeLabel: 'Paper size',
  size80: '80 mm',
  sizeA4: 'A4',
  reprint: 'REPRINT',
  reprintAt: 'Reprinted {at}',
  voidLabel: 'VOID',
  voidNote: 'Not a valid sale',
  voidedBy: 'Voided by {name}',
  voidedAt: 'Voided {at}',
  voidReason: 'Reason: {reason}',
  originalTotal: 'Original total',
  printVoided: 'Print disabled (voided)',
  errorVoid: 'Voided orders cannot be printed.',
  errorPrint: 'The print was not recorded, so nothing was printed. Try again.',
  refusedTitle: 'Receipt not available',
  refusedSignedOut: 'Sign in as a waiter or manager to open a receipt.',
  refusedRole: 'A receipt is for waiter and manager accounts only.',
  refusedPassword: 'Choose your own password before opening a receipt.',
  refusedUnknown: 'That order does not exist.',
  refusedGuest: 'This order has no receipt. Only staff-created orders have one.',
  refusedLoad: 'Could not load the receipt. Try again from the board.',
  refusedVoidRefresh: 'This order was voided. The receipt could not be refreshed, so it cannot be shown or printed.',
  backToSignIn: 'Sign in',
  backToBoard: 'Back to board'
});

const RECEIPT_ROLES = ['waiter', 'manager'];

const state = {
  config: null,
  money: () => '',
  order: null,
  printing: false,
  printBlocked: false,
  size: '80'
};

/* --------------------------------------------------------------- fetch */

async function api(path, options) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    ...options
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(body.error ?? 'Something went wrong'), {
      status: res.status,
      code: body.code ?? null
    });
  }
  return body;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
}

/* --------------------------------------------------------------- paint */

function paintText() {
  document.title = RECEIPT_TEXT.pageTitle;
  $('receiptLoading').textContent = RECEIPT_TEXT.loading;
  $('receiptSize80').textContent = RECEIPT_TEXT.size80;
  $('receiptSizeA4').textContent = RECEIPT_TEXT.sizeA4;
  $('receiptSizes').setAttribute('aria-label', RECEIPT_TEXT.sizeLabel);
  $('receiptNewOrder').textContent = RECEIPT_TEXT.newOrder;
  $('receiptBack').textContent = RECEIPT_TEXT.back;
  $('receiptPrint').textContent = RECEIPT_TEXT.print;
  $('receiptDisclaimer').textContent = RECEIPT_TEXT.disclaimer;
  $('receiptOrderLabel').textContent = RECEIPT_TEXT.order;
  $('receiptPlaceLabel').textContent = RECEIPT_TEXT.place;
  $('receiptTimeLabel').textContent = RECEIPT_TEXT.ordered;
  $('receiptTotalLabel').textContent = RECEIPT_TEXT.total;
  $('receiptItemsTable').setAttribute('aria-label', RECEIPT_TEXT.items);
}

function showRefused(kind) {
  const messages = {
    signedOut: RECEIPT_TEXT.refusedSignedOut,
    role: RECEIPT_TEXT.refusedRole,
    password: RECEIPT_TEXT.refusedPassword,
    unknown: RECEIPT_TEXT.refusedUnknown,
    guest: RECEIPT_TEXT.refusedGuest,
    load: RECEIPT_TEXT.refusedLoad,
    voidRefresh: RECEIPT_TEXT.refusedVoidRefresh
  };
  $('receiptLoading').hidden = true;
  $('receiptWrap').hidden = true;
  $('receiptRefused').hidden = false;
  $('receiptRefusedTitle').textContent = RECEIPT_TEXT.refusedTitle;
  $('receiptRefusedText').textContent = messages[kind] ?? RECEIPT_TEXT.refusedLoad;
  const back = $('receiptRefusedBack');
  if (kind === 'signedOut' || kind === 'password') {
    back.href = '/staff';
    back.textContent = RECEIPT_TEXT.backToSignIn;
  } else {
    back.href = '/staff#orders';
    back.textContent = RECEIPT_TEXT.backToBoard;
  }
}

function itemName(item) {
  return item?.name?.en ?? Object.values(item?.name ?? {})[0] ?? '';
}

function brandName(order) {
  return order.brand?.en ?? Object.values(order.brand ?? {})[0] ?? state.config?.brand?.name?.en ?? '';
}

function formatAt(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

function render(order) {
  state.order = order;
  state.printBlocked = false;
  $('receiptLoading').hidden = true;
  $('receiptRefused').hidden = true;
  $('receiptWrap').hidden = false;

  const voided = !!order.voided_at;
  document.body.classList.toggle('receipt--void', voided);
  $('receiptVoid').hidden = !voided;
  if (voided) {
    const by = order.voided_by_name ?? order.voided_by ?? '';
    $('receiptVoidLabel').textContent = RECEIPT_TEXT.voidLabel;
    $('receiptVoidNote').textContent = RECEIPT_TEXT.voidNote;
    $('receiptVoidBy').textContent = by
      ? RECEIPT_TEXT.voidedBy.replace('{name}', by)
      : '';
    $('receiptVoidAt').textContent = order.voided_at
      ? RECEIPT_TEXT.voidedAt.replace('{at}', formatAt(order.voided_at))
      : '';
    $('receiptVoidReason').textContent = order.void_reason
      ? RECEIPT_TEXT.voidReason.replace('{reason}', order.void_reason)
      : '';
  }
  $('receiptTotalLabel').textContent = voided
    ? RECEIPT_TEXT.originalTotal
    : RECEIPT_TEXT.total;

  $('receiptBrand').textContent = brandName(order);
  $('receiptDisclaimer').textContent = RECEIPT_TEXT.disclaimer;
  $('receiptOrder').textContent = order.id;
  $('receiptPlace').textContent =
    order.place || (order.type === 'takeaway' ? 'Takeaway' : '');
  $('receiptTime').textContent = formatAt(order.created_at);

  $('receiptItems').innerHTML = (order.items ?? []).map((line) => `<tr>
    <td class="paper__qty">${escapeHtml(line.quantity)}</td>
    <td class="paper__name">${escapeHtml(itemName(line))}</td>
    <td class="paper__amount">${escapeHtml(state.money(line.line_total))}</td>
  </tr>`).join('');

  $('receiptTotal').textContent = state.money(order.total);
  const takenBy = order.created_by_name ?? order.created_by ?? '';
  $('receiptTaken').textContent = takenBy
    ? RECEIPT_TEXT.takenBy.replace('{name}', takenBy)
    : '';
  paintPrint();
}

function paintPrint() {
  const button = $('receiptPrint');
  const voided = !!state.order?.voided_at || state.printBlocked;
  button.textContent = voided
    ? RECEIPT_TEXT.printVoided
    : state.printing ? RECEIPT_TEXT.printing : RECEIPT_TEXT.print;
  button.disabled = state.printing || !state.order || voided;
}

function setSize(size) {
  state.size = size === 'a4' ? 'a4' : '80';
  const a4 = state.size === 'a4';
  document.body.classList.toggle('receipt--a4', a4);
  $('pageRule').textContent = a4
    ? '@page { size: A4; margin: 16mm; }'
    : '@page { size: 80mm auto; margin: 4mm; }';
  $('receiptSize80').setAttribute('aria-pressed', String(!a4));
  $('receiptSizeA4').setAttribute('aria-pressed', String(a4));
}

function showPrintError(message) {
  $('receiptError').textContent = message;
  $('receiptError').hidden = !message;
}

/* -------------------------------------------------------------- print */

/*
 * A print request can lose a race with a manager voiding the same order. The
 * server refuses with ORDER_VOIDED; reload the order so the open receipt shows
 * the VOID banner, manager, time and reason instead of looking like a valid
 * sale. If that reload fails, hide the receipt behind the refusal screen:
 * showing the stale normal receipt would be worse than showing nothing.
 */
async function refreshVoidedReceipt() {
  state.printBlocked = true;
  try {
    const { order } = await api(`/api/orders/${encodeURIComponent(state.order.id)}`);
    if (!order?.voided_at) throw new Error('the order was not voided');
    render(order);
    showPrintError(RECEIPT_TEXT.errorVoid);
    return;
  } catch (err) {
    paintPrint();
    if (err.status === 401) return showRefused('signedOut');
    if (err.status === 403) return showRefused('role');
    if (err.code === 'RECEIPT_NOT_AVAILABLE') return showRefused('guest');
    if (err.status === 404) return showRefused('unknown');
    showRefused('voidRefresh');
  }
}

async function printReceipt() {
  if (!state.order || state.printing || state.order.voided_at || state.printBlocked) return;
  state.printing = true;
  showPrintError('');
  paintPrint();
  try {
    const result = await api(`/api/orders/${encodeURIComponent(state.order.id)}/print`, {
      method: 'POST'
    });
    if (result.reprint) {
      $('receiptReprint').hidden = false;
      $('receiptReprintLabel').textContent = RECEIPT_TEXT.reprint;
      $('receiptReprintAt').textContent = RECEIPT_TEXT.reprintAt.replace(
        '{at}',
        formatAt(result.at)
      );
    }
    /*
     * The server has recorded the print, so the dialog may open now. If the
     * recording had failed, the catch below shows the error and never calls
     * window.print().
     */
    window.print();
  } catch (err) {
    state.printing = false;
    if (err.code === 'ORDER_VOIDED') {
      await refreshVoidedReceipt();
      return;
    }
    paintPrint();
    if (err.status === 401) return showRefused('signedOut');
    if (err.status === 403) return showRefused('role');
    if (err.code === 'RECEIPT_NOT_AVAILABLE') return showRefused('guest');
    if (err.status === 404) return showRefused('unknown');
    showPrintError(RECEIPT_TEXT.errorPrint);
    return;
  }
  state.printing = false;
  paintPrint();
}

/* ---------------------------------------------------------------- wire */

function wire() {
  $('receiptSize80').addEventListener('click', () => setSize('80'));
  $('receiptSizeA4').addEventListener('click', () => setSize('a4'));
  $('receiptPrint').addEventListener('click', printReceipt);
}

/* ----------------------------------------------------------------- boot */

async function boot() {
  paintText();
  wire();

  const config = await api('/api/config').catch(() => null);
  if (!config) return showRefused('load');
  state.config = config;
  state.money = makeMoney(config);
  applyTheme(config);

  const { staff } = await api('/api/session').catch(() => ({ staff: null }));
  if (!staff) return showRefused('signedOut');
  if (staff.mustChangePassword) return showRefused('password');
  if (!RECEIPT_ROLES.includes(staff.role)) return showRefused('role');

  const id = new URLSearchParams(location.search).get('id')?.trim();
  if (!id) return showRefused('unknown');

  try {
    const { order } = await api(`/api/orders/${encodeURIComponent(id)}`);
    render(order);
  } catch (err) {
    if (err.status === 401) return showRefused('signedOut');
    if (err.status === 403) return showRefused('role');
    if (err.code === 'RECEIPT_NOT_AVAILABLE') return showRefused('guest');
    if (err.status === 404) return showRefused('unknown');
    showRefused('load');
  }
}

boot();
