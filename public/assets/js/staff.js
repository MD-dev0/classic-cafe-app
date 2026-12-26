/* =============================================================================
   staff.js — the staff app: Orders, Menu, History, Codes in one shell.

   Sign in, then work the live board. A poll keeps the Orders panel live; it is
   deliberately robust - a timeout on every fetch, an in-flight guard, and a
   backoff that resets on success. While the server is silent the board says so
   instead of pretending nothing is happening.

   Each tab shows only its own content: the board never appears under the menu
   panel or vice versa. Deep links #orders #menu #history #codes.
   ========================================================================== */

import { applyTheme, renderLogo, escapeHtml } from './theme.js';
import { cardTarget } from './qr-links.js';
/*
 * sinceSent / fulfilment / deliveredClock / deliveredDate / elapsed all live in
 * i18n.js rather than here, because the history panel reads the same stored
 * columns through the same helpers.
 */
import {
  makeI18n, makeMoney, elapsed, sinceSent, fulfilment, deliveredClock,
  historyEventDate, historyEventClock, createdClock, isoDate, voidedClock
} from './i18n.js';
import {
  PHOTO_CARD, centerCrop43, drawPhotoCrop, encodePhotoPair
} from './menu-photo.js';
import { initPasswordReveals } from './password-reveal.js';

const $ = (id) => document.getElementById(id);

/*
 * New labels have an English fallback because data/config.json is the venue's
 * own file and may predate them. Existing copy still comes from the language
 * tree; a missing key never renders as "staff.changePassword".
 */
const copyText = (key, fallback) => {
  const value = state.i18n?.t(key);
  return value && value !== key ? value : fallback;
};

/*
 * Slice 2B labels are English only, a recorded V1 exception (AGENTS.md rule 27).
 * Every new waiter-facing word on the board, in the composer and on a receipt
 * link lives in one of these blocks, so translating the slice later is one edit
 * per screen rather than a hunt through the render code. No key is added to
 * data/config.example.json and no half-translated language map is invented.
 */
const COMPOSER_TEXT = Object.freeze({
  newOrder: 'New order',
  title: 'New order',
  close: 'Close',
  typeLabel: 'Order type',
  table: 'Table',
  takeaway: 'Takeaway',
  chooseTable: 'Choose a table',
  noTables: 'No tables are configured. Use Takeaway.',
  whereTitle: 'Where is it going?',
  searchLabel: 'Find a dish',
  searchPlaceholder: 'Search the menu',
  menuTitle: 'Dishes',
  categoryAll: 'All',
  categoryLabel: 'Category',
  loading: 'Loading the menu…',
  emptyMenu: 'No dish matches that.',
  finished: 'Finished',
  unavailable: 'Unavailable',
  runningLow: 'Running low',
  add: 'Add',
  cartTitle: 'Order',
  summaryTitle: 'Order summary',
  cartEmpty: 'Nothing added yet.',
  noteLabel: 'A note for the kitchen',
  notePlaceholder: 'Anything the kitchen should know…',
  noteCount: '{count} of {limit} characters',
  noteTooLong: 'The kitchen note is longer than {limit} characters.',
  total: 'Total',
  send: 'Send to the kitchen',
  sending: 'Sending…',
  reviewTitle: 'Review order',
  reviewBack: 'Back to menu',
  reviewOrder: 'Review order',
  addItemsToSend: 'Add items to send',
  noItems: 'No items yet',
  addToContinue: 'Add a dish to continue',
  itemOne: '1 item',
  itemMany: '{count} items',
  addOne: 'Add one more: {name}',
  quantityLabel: '{name} quantity',
  removeOne: 'Remove one: {name}',
  removeDish: 'Remove {name}',
  removedDish: 'Removed from menu',
  errorEmpty: 'Add at least one dish.',
  errorTable: 'Choose a table.',
  errorLoad: 'Could not load the menu.',
  errorStock: 'This account cannot read the menu stock list.',
  errorSend: 'Could not send the order.',
  receipt: 'Receipt',
  receiptFor: 'Receipt for {id}',
  by: 'by {name}'
});

const RECEIPT_ROLES = ['waiter', 'manager'];

/*
 * Slice 3C Menu-tab labels. English only for the same recorded V1 exception, in
 * one block so translating the three-state control later is one edit.
 */
const MENU_STATE_TEXT = Object.freeze({
  available: 'Available',
  low: 'Running low',
  finished: 'Finished',
  label: 'Availability: {name}'
});

/*
 * Phase 4 Menu management labels. New strings live in one frozen block (the
 * same V1 exception as MENU_STATE_TEXT); existing labels still come from the
 * venue copy tree, so a venue's language choice keeps working for them.
 */
const MENU_MANAGE_TEXT = Object.freeze({
  all: 'All',
  filtersLabel: 'Availability',
  categoryLabel: 'Category',
  allCategories: 'All categories',
  dishCount: '{count} dishes',
  colPhoto: 'Photo',
  colDish: 'Dish',
  colCategory: 'Category',
  colPrice: 'Price',
  colAvailability: 'Availability',
  colActions: 'Actions',
  clearFilters: 'Clear filters',
  statusOpen: 'Guests can order',
  statusPaused: 'Ordering paused'
});

/*
 * Slice 6 manager price-editor labels. English only for the same recorded V1
 * exception, in one block so translating the screen later is one edit.
 */
const PRICE_TEXT = Object.freeze({
  change: 'Change price',
  changeFor: 'Change price for {name}, now {price}',
  title: 'Change price',
  oldPrice: 'Old price',
  inputLabel: 'New price (whole birr)',
  newPrice: 'New price',
  hint: 'Enter a whole number of birr from 1 to 100000.',
  preview: 'New price: {price}',
  cancel: 'Cancel',
  next: 'Continue',
  confirm: 'Change the price of {name} from {old} to {new}?',
  back: 'Back',
  confirmSave: 'Save price',
  saving: 'Saving…',
  saved: 'Price saved: {name} is now {price}.',
  errorRange: 'Enter a whole number of birr from 1 to 100000.',
  errorSave: 'The server refused the price. Check the amount and try again.'
});
const PRICE_MIN = 1;
const PRICE_MAX = 100000;

/*
 * Slice 6 manager photo-editor labels. English only for the same recorded V1
 * exception, in one block so translating the screen later is one edit.
 */
const PHOTO_TEXT = Object.freeze({
  change: 'Change photo',
  add: 'Add photo',
  changeFor: 'Change photo for {name}',
  addFor: 'Add photo for {name}',
  title: 'Change photo',
  titleAdd: 'Add photo',
  noPhoto: 'No photo yet',
  current: 'Current photo',
  previewLabel: 'Preview of the exact 4:3 crop',
  hint: 'Photos are cropped to 4:3 and saved as WebP at 1024 × 768 and 480 × 360, each up to 120 KB.',
  previewHint: 'This is the exact 4:3 crop that will be saved.',
  choose: 'Choose photo',
  chooseAnother: 'Choose another photo',
  save: 'Save photo',
  saving: 'Saving…',
  cancel: 'Cancel',
  remove: 'Remove photo',
  removeConfirm: 'Remove the photo for {name}? The dish will have no photo.',
  removeKeep: 'Keep photo',
  removeGo: 'Remove photo',
  removing: 'Removing…',
  saved: 'Photo saved for {name}.',
  removed: 'Photo removed for {name}.',
  errorDecode: 'That file could not be read as an image. Try another photo.',
  errorEncode: 'This browser could not encode the photo as WebP. Try another photo or a current browser.',
  errorSize: 'The photo is still over 120 KB at the lowest quality. Choose a simpler photo.',
  errorSave: 'The server refused the photo. Check it and try again.'
});

/* Slice 2B history labels, English only for V1, kept in one block as above. */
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
 * Manager void confirmation and voided-order history labels. English only for
 * the same recorded V1 exception, kept in one block so translating later is one
 * edit.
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
  done: 'Order {id} voided.',
  voidLabel: 'VOID',
  voidedBy: 'Voided by {name}',
  voidedByLabel: 'Voided by',
  reason: 'Reason',
  voidedAtLabel: 'Voided at',
  voidReason: 'Reason: {reason}'
});

/*
 * Phase 2 board presentation labels. English only for the same recorded V1
 * exception, kept in one block so translating the board later is one edit.
 * Status names, action labels and notes still come from the venue copy tree;
 * these strings are only the new visual helpers around them.
 */
const BOARD_TEXT = Object.freeze({
  recentlyCompleted: 'Recently completed',
  emptyCompleted: 'No completed orders yet.',
  allCaughtUp: 'All caught up',
  allCaughtUpNote: 'No open orders. New orders appear here as soon as they are sent.',
  emptyNewTitle: 'No new orders',
  emptyNewNote: 'New orders appear here as soon as they are sent.',
  emptyPreparingTitle: 'Nothing preparing',
  emptyPreparingNote: 'Orders the kitchen is working on appear here.',
  emptyReadyTitle: 'Nothing ready to serve',
  emptyReadyNote: 'Ready orders appear here for the waiter.',
  onTime: 'On time',
  late: 'Late',
  sentToKitchen: 'Sent to kitchen',
  beingCooked: 'Being cooked',
  waitingForWaiter: 'Waiting for the waiter',
  waiterView: 'Waiter view',
  kitchenView: 'Kitchen view',
  managerView: 'Manager view',
  updated: 'Updated {time}',
  countsLabel: 'Order counts'
});

/*
 * Phase 5B table QR workspace labels. English only for the same recorded V1
 * exception as the board/composer/history blocks; existing localized strings
 * still come from the venue copy tree. One frozen block keeps translation a
 * single edit later.
 */
const QR_TEXT = Object.freeze({
  tableList: 'Tables',
  selectionSummary: '{selected} of {total} selected',
  selectAll: 'Select all',
  deselectAll: 'Deselect all',
  printSelected: 'Print selected',
  printAll: 'Print all tables',
  clearPreview: 'Clear preview',
  previewTitle: 'Print preview',
  previewMeta: '{count} QR codes on {pages} A4 pages (6 per page)',
  previewMetaOne: '{count} QR codes on 1 A4 page (6 per page)',
  previewEmpty: 'Select one or more tables to preview and print their QR codes.',
  pageOf: 'Page {page} of {pages}',
  pagePrev: 'Previous',
  pageNext: 'Next',
  pageLabel: 'Print preview page {page} of {pages}',
  tableCount: '{count} tables configured',
  tableCountOne: '1 table configured',
  seats: '{count} seats',
  selectTable: 'Select {name} ({id})',
  missingId: 'Table without an identifier',
  qrError: 'QR code could not be loaded',
  scanHint: 'Scan for the menu',
  printSheetTitle: 'Table QR codes',
  loading: 'Loading table QR codes...',
  emptyTitle: 'No tables are configured',
  emptyHint: 'Add tables to locations.tables in the venue config, then reload this page.',
  loadError: 'Could not draw the QR codes. Reload the page and try again.',
  missingBase: 'No public base URL is configured, so no QR codes were drawn. Set qr.baseUrl in the venue config or QR_BASE_URL to the public menu address, then reload.',
  invalidBase: 'The configured QR base URL is not a valid web address, so no QR codes were drawn. Set qr.baseUrl in the venue config or QR_BASE_URL to the public menu address, then reload.',
  privateBase: 'The configured QR base URL is a local or private address, so printed codes would only open on this machine. Set qr.baseUrl in the venue config or QR_BASE_URL to the public menu address, then reload.'
});

/*
 * Phase 6 profile, staff-account and sign-in labels. English only for the same
 * recorded V1 exception; existing labels keep coming from the venue copy tree
 * and these sit in one frozen block so translating the new chrome later is one
 * edit.
 */
const PROFILE_TEXT = Object.freeze({
  settingsTitle: 'Profile and settings',
  sectionsLabel: 'Profile sections',
  preferences: 'Preferences',
  security: 'Password and security',
  access: 'Account access',
  role: 'Role',
  active: 'Active',
  resetPassword: 'Reset password',
  resetFor: 'Reset password for {name}',
  unlockFor: 'Unlock account for {name}',
  you: 'You',
  viewOnly: 'View only',
  loadingStaff: 'Loading staff accounts…',
  loadStaffError: 'Could not load staff accounts.',
  retry: 'Try again',
  on: 'On',
  off: 'Off',
  forcedPassword: 'You must set a new password to continue.',
  signOutHint: 'End this session on this device. You will need your password to sign in again.',
  signingIn: 'Signing in…',
  updating: 'Updating…',
  colWho: 'Staff',
  colRole: 'Role',
  colStatus: 'Status',
  colActions: 'Actions'
});

const ROLE_LABELS = Object.freeze({
  waiter: 'Waiter',
  kitchen: 'Kitchen',
  manager: 'Manager',
  owner: 'Owner'
});

const POLL_MS = 4000;
const POLL_TIMEOUT_MS = 8000;
/* Back off 4 -> 8 -> 16 -> 30 s after consecutive poll failures, reset on success. */
const BACKOFF_MS = [4000, 8000, 16000, 30000];
const OFFLINE_FAILURES = 2;
/* Past this many minutes an open card is late, whatever the quoted wait was. */
const LATE_MINS = 15;
/* Repeat the chime every 10 s while any order is still "to confirm". */
const CHIME_REPEAT_MS = 10000;

const TABS = ['orders', 'menu', 'history', 'codes'];
/*
 * Which tabs each canonical role may see. This is convenience, not access
 * control: the same rules are enforced on the server, and a tab hidden here is
 * still refused there if somebody calls the route by hand.
 *
 * The owner has no board at all in V1: the summary is read-only and arrives in
 * Slice 5, so the owner gets the placeholder panel until then. A role this list
 * does not know gets no tabs and the same placeholder, which is the UI side of
 * "unknown roles get no access".
 */
const ROLE_TABS = {
  waiter: ['orders', 'history'],
  kitchen: ['orders', 'menu', 'history'],
  manager: ['orders', 'menu', 'history', 'codes'],
  owner: []
};
const TAB_TITLES = {
  orders: 'staff.title',
  menu: 'staff.stockOpen',
  history: 'staff.historyTitle',
  codes: 'staff.qrCodes'
};

const LANES = ['new', 'preparing', 'ready'];
const NEXT = { new: 'preparing', preparing: 'ready', ready: 'delivered' };
const PREV = { preparing: 'new', ready: 'preparing', delivered: 'ready' };
/* The advance button says what the tap does, not what the next lane is called. */
const BUTTON_LABEL = { new: 'staff.confirmStart', preparing: 'staff.markReady', ready: 'staff.markDelivered' };

/* The place filters are built in renderPlaces(), because which filters exist
   depends on the venue's configured rooms and on takeaway being always offered. */

const state = {
  config: null,
  i18n: null,
  staff: null,
  /* A temporary password opens a restricted session: password or sign out only. */
  forcedPassword: false,
  staffRows: [],
  profileSection: 'profile',
  /* Filled on sign-in from ROLE_TABS; empty means "no board for this role". */
  tabs: [],
  /* Filled on sign-in from the session's allowedMoves: the server owns the matrix. */
  moves: new Set(),
  orders: [],
  tab: 'orders',
  lane: 'new',
  place: 'all',
  known: new Set(),
  first: true,
  settings: { orderingPaused: false, chime: false, soldOutCount: 0 },
  menu: null,
  stockQuery: '',
  menuCategory: 'all',
  menuAvailability: 'all',
  stockOpen: false,
  price: {
    open: false,
    itemId: null,
    oldPrice: 0,
    newPrice: null,
    step: 'edit',
    saving: false
  },
  photo: {
    open: false,
    itemId: null,
    confirmRemove: false,
    busy: false,
    action: null,
    error: '',
    image: null,
    crop: null,
    release: null
  },
  /*
   * The order composer. Kept separate from the Menu panel's state because the
   * two read the same stock endpoint for different jobs: one marks a dish
   * finished, the other builds a cart. Closing the sheet keeps the draft until
   * the next "New order", which starts clean.
   */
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
  },
  /*
   * Polling reliability.
   *
   * pollInFlight guards against overlapping polls; backoffIndex walks
   * BACKOFF_MS after failures and resets to 0 on success; failCount counts
   * consecutive failures and switches the board to its offline state at 2.
   */
  pollInFlight: false,
  backoffIndex: 0,
  failCount: 0,
  lastUpdated: null,
  /*
   * True until the first poll has picked the lane to open on. A phone should
   * open on the first lane that actually has orders, not always on "To confirm".
   */
  initialLane: true,
  historyFilter: 'all',
  historyLoaded: false,
  historyOrders: [],
  historySelected: null,
  voidOrderId: null,
  voiding: false,
  codesRendered: false,
  codes: {
    status: 'idle',
    base: '',
    tables: [],
    selected: new Set(),
    page: 0
  },
  /*
   * Sound.
   *
   * The sound loop repeats every CHIME_REPEAT_MS while any order is "to
   * confirm" and stops when none is.
   */
  audio: null,
  soundOn: false,
  soundTimer: null,
  wakeLock: null,
  /*
   * Orders that have already been chimed, so an order is announced at most once
   * and an order already on the board at sign-in is never announced.
   */
  chimed: new Set()
};

/* ------------------------------------------------------------------ fetch */

const api = async (path, options) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), POLL_TIMEOUT_MS);
  try {
    return await fetch(path, {
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      signal: controller.signal,
      ...options
    });
  } finally {
    clearTimeout(timer);
  }
};

const apiJson = async (path, options) => {
  const res = await api(path, options);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(body.error ?? 'Something went wrong'), {
      status: res.status,
      code: body.code ?? null
    });
  }
  return body;
};

/* ---------------------------------------------------------- boot & shell */

async function boot() {
  const config = await fetchConfig().catch(() => null);
  if (!config) {
    document.body.innerHTML = '<p style="padding:40px;font-family:system-ui">Could not reach the server.</p>';
    return;
  }
  state.config = config;
  applyTheme(config);
  state.i18n = makeI18n(config, { storageKey: 'gara.stafflang', detect: false });
  state.money = makeMoney(config);
  paintLogin();
  renderLangbar();
  hideRetryOverlay();
  /* The overlay, if still showing, now speaks the venue's language. */
  const msg = $('retryMessage');
  const btn = $('retryBtn');
  if (msg) msg.textContent = state.i18n.t('staff.wakingUp');
  if (btn) btn.textContent = state.i18n.t('staff.retry');

  const { staff, allowedMoves } = await apiJson('/api/session').catch(() => ({ staff: null }));
  if (staff) enterApp(staff, allowedMoves);
  else showLogin();

  wire();
}

function fetchConfig() {
  return fetchWithRetry('/api/config', true).then((res) => res.json());
}

/*
 * Boot fetches retry with "Waking up..." and a Retry button, on an expanding
 * backoff that settles at every 30 seconds. A page reload is never required:
 * once the fetch succeeds, booting continues straight on.
 */
let retryGate = null;
let retryOverlay = null;

function showRetryOverlay() {
  if (retryOverlay) return;
  const wrap = document.createElement('div');
  wrap.className = 'retry';
  wrap.style = 'padding:40px 20px;text-align:center;font-family:system-ui';
  wrap.innerHTML =
    '<p id="retryMessage" style="margin:0 0 16px">Waking up, one moment…</p>' +
    '<button type="button" id="retryBtn">Retry</button>';
  wrap.querySelector('#retryBtn').addEventListener('click', () => {
    retryOverlay = null;
    wrap.remove();
    const gate = retryGate;
    if (gate) { retryGate = null; gate(); }
  });
  document.body.appendChild(wrap);
  retryOverlay = wrap;
}

function hideRetryOverlay() {
  if (retryOverlay) {
    retryOverlay.remove();
    retryOverlay = null;
  }
}

async function fetchWithRetry(path, boot = false) {
  const backoff = [4, 8, 16, 30];
  let attempt = 0;
  for (;;) {
    try {
      const res = await api(path);
      hideRetryOverlay();
      return res;
    } catch {
      if (boot) showRetryOverlay();
      const delayMs = (attempt < backoff.length ? backoff[attempt] : 30) * 1000;
      attempt += 1;
      await new Promise((resolve) => {
        retryGate = resolve;
        const t = setTimeout(() => {
          if (retryGate === resolve) { retryGate = null; resolve(); }
        }, delayMs);
        /* The Retry button resolves the gate early and tries immediately. */
      });
    }
  }
}

function paintLogin() {
  const { config, i18n } = state;
  $('loginMark').innerHTML = renderLogo(config, { size: 38, tone: 'brassLight' });
  $('loginName').textContent = config.brand.name.en;
  $('loginSub').textContent = i18n.t('staff.loginTitle');
  $('userLabel').textContent = i18n.t('staff.username');
  $('passLabel').textContent = i18n.t('staff.password');
  $('loginBtn').textContent = i18n.t('staff.signIn');

}

function showLogin() {
  passwordReveal.reset();
  if (!$('profileSheet').hidden) $('profileSheet').hidden = true;
  if ($('tempDialog').open) closeTempDialog();
  if ($('photoDialog').open) closePhotoEditor(true);
  if ($('historyDetail')?.open) $('historyDetail').close();
  if ($('voidDialog')?.open) closeVoidDialog(true);
  state.profileSection = 'profile';
  const err = $('loginError');
  if (err) {
    err.hidden = true;
    err.textContent = '';
  }
  const pw = $('password');
  if (pw) pw.value = '';
  const loginBtn = $('loginBtn');
  if (loginBtn) {
    loginBtn.disabled = false;
    loginBtn.removeAttribute('aria-busy');
    loginBtn.textContent = state.i18n.t('staff.signIn');
  }
  $('login').hidden = false;
  $('app').hidden = true;
}

function enterApp(staff, allowedMoves = []) {
  state.staff = staff;
  state.moves = new Set((allowedMoves ?? []).map((move) => `${move.from}>${move.to}`));
  state.forcedPassword = !!staff.mustChangePassword;
  state.tabs = state.forcedPassword ? [] : (ROLE_TABS[staff.role] ?? []);
  state.tab = state.tabs[0] ?? 'summary';
  const startLane = preferredLane(staff.role);
  if (startLane) state.lane = startLane;
  $('login').hidden = true;
  $('app').hidden = false;
  $('sheadVenue').textContent = state.config.brand.name.en;
  $('sheadWho').textContent = `${staff.name} | ${staff.role ?? 'no access'}`;
  $('sheadMark').innerHTML = renderLogo(state.config, { size: 24, tone: 'brassLight' });
  $('profileName').textContent = staff.name;
  $('profileRole').textContent = staff.role ?? 'no access';
  state.soundOn = soundLoad();
  $('profileBtn').textContent = state.i18n.t('staff.profile');
  $('sheadSound').setAttribute('aria-pressed', String(state.soundOn));
  /* The speaker and the QR sheet belong to tabs this role may not have. */
  $('sheadSound').hidden = !state.tabs.includes('orders');
  $('printLink').hidden = !state.tabs.includes('codes');
  /*
   * Only a waiter or manager may build an order, and a temporary password
   * session can do nothing but change the password. The server checks the role
   * again; this only decides whether the control is worth showing.
   */
  const canCreate = !state.forcedPassword && RECEIPT_ROLES.includes(staff.role);
  $('ordersbar').hidden = !canCreate;
  $('newOrderBtn').textContent = COMPOSER_TEXT.newOrder;
  paintProfile();
  paintTabs();
  tickClock();
  render();
  if (state.forcedPassword) {
    /*
     * The server refuses every other route for this session, so there is no
     * board to poll. Open the only screen that can do anything useful: the
     * password form. Sign out stays available in the same sheet.
     */
    paintSummary();
    openProfile();
    return;
  }
  if (!state.tabs.length) {
    /*
     * Owner, or an account whose role is not recognised: there is no live board
     * to poll and nothing to switch. The placeholder explains the account, and
     * the profile sheet still offers sign out.
     */
    paintSummary();
    return;
  }
  startPolling();
  loadSettings();
  startSoundLoop();
  updateWakeLock();
  gotoTabFromHash();
  openComposerFromQuery();
}

/*
 * The receipt page's "New order" link comes back as /staff?new=order#orders.
 * The query is consumed once and removed from the address bar, so a reload of
 * the board is just a board and does not reopen an empty sheet.
 */
function openComposerFromQuery() {
  const url = new URL(location.href);
  if (url.searchParams.get('new') !== 'order') return;
  url.searchParams.delete('new');
  history.replaceState(null, '', url);
  if (state.tabs.includes('orders') && RECEIPT_ROLES.includes(state.staff?.role) && !state.forcedPassword) {
    openComposer();
  }
}

/*
 * Profile sheet copy and navigation. Set once at sign-in and repainted
 * whenever the language changes, so every label and button is readable in the
 * venue's language. New Phase 6 chrome text lives in PROFILE_TEXT; existing
 * copy keys keep their translations from config.json.
 */
function profileSections() {
  const sections = ['profile', 'preferences', 'security'];
  if (state.staff?.role === 'manager' && !state.forcedPassword) sections.push('staff');
  sections.push('access');
  return state.forcedPassword ? ['security', 'access'] : sections;
}

function profileInitial(name) {
  const chars = [...String(name ?? '').trim()];
  return chars.length ? chars[0].toLocaleUpperCase() : '?';
}

function setProfileSection(section) {
  const allowed = profileSections();
  const next = allowed.includes(section) ? section : allowed[0];
  state.profileSection = next;
  for (const button of document.querySelectorAll('[data-profile-section]')) {
    const visible = allowed.includes(button.dataset.profileSection);
    button.hidden = !visible;
    button.setAttribute('aria-current', String(button.dataset.profileSection === next));
  }
  for (const panel of document.querySelectorAll('[data-profile-panel]')) {
    const visible = allowed.includes(panel.dataset.profilePanel);
    panel.hidden = !visible || panel.dataset.profilePanel !== next;
  }
  $('staffAdmin').hidden = !allowed.includes('staff') || next !== 'staff';
  const content = $('profileContent');
  if (content) content.scrollTop = 0;
}

function paintSoundState() {
  const stateEl = $('chimeState');
  const sw = $('chimeSw');
  if (stateEl) stateEl.textContent = state.soundOn ? PROFILE_TEXT.on : PROFILE_TEXT.off;
  if (sw) {
    const label = $('chimeSwLabel')?.textContent ?? '';
    sw.setAttribute('aria-label', `${label}: ${stateEl?.textContent ?? ''}`.trim());
  }
}

function paintProfile() {
  const { i18n } = state;
  const staff = state.staff;
  const role = staff?.role ?? '';
  const forced = !!state.forcedPassword;

  $('profileTitle').textContent = forced
    ? copyText('staff.setPasswordTitle', 'Set a new password')
    : PROFILE_TEXT.settingsTitle;
  $('profileBackLabel').textContent = copyText('staff.close', 'Close');
  $('profileNav').setAttribute('aria-label', PROFILE_TEXT.sectionsLabel);
  $('profileNavProfile').textContent = i18n.t('staff.profile');
  $('profileNavPreferences').textContent = PROFILE_TEXT.preferences;
  $('profileNavSecurity').textContent = PROFILE_TEXT.security;
  $('profileNavStaff').textContent = copyText('staff.staffAccounts', 'Staff accounts');
  $('profileNavAccess').textContent = PROFILE_TEXT.access;

  $('profileSectionTitle').textContent = i18n.t('staff.profile');
  $('profilePrefsTitle').textContent = PROFILE_TEXT.preferences;
  $('profileAccessTitle').textContent = PROFILE_TEXT.access;
  $('profileRoleLabel').textContent = PROFILE_TEXT.role;
  $('profileUsernameLabel').textContent = i18n.t('staff.username');

  $('profileName').textContent = staff?.name ?? '';
  $('profileUsername').textContent = staff?.username ?? '';
  $('profileAvatar').textContent = profileInitial(staff?.name || staff?.username || '');
  const roleText = roleLabel(role);
  $('profileRole').textContent = role === 'owner' ? `${roleText} · ${PROFILE_TEXT.viewOnly}` : roleText;
  $('profileRole').dataset.role = role || 'unknown';

  $('profileLanguageLabel').textContent = i18n.t('staff.language');
  $('chimeSwLabel').textContent = i18n.t('staff.chime');
  $('testSoundBtn').textContent = i18n.t('staff.testSound');
  paintSoundState();

  $('passwordLabel').textContent = copyText('staff.changePassword', 'Change password');
  $('currentPasswordLabel').textContent = copyText('staff.currentPassword', 'Current password');
  $('newPasswordLabel').textContent = copyText('staff.newPassword', 'New password');
  $('confirmPasswordLabel').textContent = copyText('staff.confirmPassword', 'Confirm new password');
  $('passwordBtn').textContent = copyText('staff.updatePassword', 'Update password');
  const forcedNote = $('forcedPasswordNote');
  forcedNote.textContent = forced ? PROFILE_TEXT.forcedPassword : '';
  forcedNote.hidden = !forced;

  $('staffAdminLabel').textContent = copyText('staff.staffAccounts', 'Staff accounts');
  $('staffAdminHint').textContent = copyText(
    'staff.staffAdminHint',
    'Reset a waiter or kitchen password, or unlock a locked account. A temporary password is shown once.'
  );
  $('staffColWho').textContent = PROFILE_TEXT.colWho;
  $('staffColRole').textContent = PROFILE_TEXT.colRole;
  $('staffColStatus').textContent = PROFILE_TEXT.colStatus;
  $('staffColActions').textContent = PROFILE_TEXT.colActions;
  $('staffRetry').textContent = PROFILE_TEXT.retry;

  $('profileAccessHint').textContent = PROFILE_TEXT.signOutHint;
  $('signOutBtn').textContent = i18n.t('staff.signOut');
  paintSignOutDialog();

  if (forced) state.profileSection = 'security';
  const allowed = profileSections();
  if (!allowed.includes(state.profileSection)) state.profileSection = allowed[0];
  setProfileSection(state.profileSection);
}

/*
 * The sign-out confirmation. It used to open with no text at all: the markup
 * had three empty elements and nothing ever painted them, so the only copy key
 * on file (staff.signOutConfirm) was never read. Every line is set here with an
 * English fallback, so a config.json that predates the keys can never leave an
 * empty heading or an unnamed button in front of someone trying to leave.
 */
function paintSignOutDialog() {
  $('signoutTitle').textContent = copyText('staff.signOutTitle', 'Sign out?');
  $('signoutText').textContent = copyText(
    'staff.signOutConfirm',
    "You won't get new-order alerts on this device."
  );
  $('signoutStay').textContent = copyText('staff.signOutStay', 'Stay signed in');
  $('signoutGo').textContent = copyText('staff.signOut', 'Sign out');
}

function paintTabs() {
  const { i18n } = state;
  for (const tab of TABS) {
    const b = $(`tab${tab[0].toUpperCase() + tab.slice(1)}`);
    const allowed = state.tabs.includes(tab);
    b.hidden = !allowed;
    b.textContent = i18n.t(TAB_TITLES[tab]);
    b.setAttribute('aria-current', String(allowed && tab === state.tab));
  }
  $('sheadTitle').textContent = state.tab === 'summary'
    ? i18n.t('staff.title')
    : i18n.t(TAB_TITLES[state.tab]);
  $('printLink').textContent = i18n.t('staff.qrCodes');
  /* A role with no tabs gets no empty bar above the placeholder. */
  $('apptabs').style.display = state.tabs.length ? '' : 'none';
}

/*
 * The owner's read-only placeholder.
 *
 * Slice 5 replaces this with orders today, sales today, top dishes and "sales
 * minus recorded expenses". Until that data exists, the screen says plainly
 * that the account is read-only rather than showing an empty board. An account
 * with an unrecognised role gets a different sentence: it has no access at all.
 */
function paintSummary() {
  const name = state.staff?.name ?? '';
  const owner = state.staff?.role === 'owner';
  if (state.forcedPassword) {
    $('summaryTitle').textContent = copyText('staff.setPasswordTitle', 'Set a new password');
    $('summaryNote').textContent = copyText(
      'staff.setPasswordNote',
      `${name}, this is a temporary password. Open Profile and choose your own password to continue.`
    );
    return;
  }
  $('summaryTitle').textContent = owner ? 'Owner summary' : 'No access';
  $('summaryNote').textContent = owner
    ? `${name}, this account is read-only. Orders today, sales today, top dishes and expenses arrive in Slice 5. Sign out from the profile button when you are done.`
    : `${name}, this account has no access. Ask the manager to check the role, then sign out and sign in again.`;
}

function renderLangbar() {
  const bars = [$('profileLangbar'), $('langbar')].filter(Boolean);
  if (!bars.length) return;
  for (const bar of bars) {
    bar.innerHTML = '';
    bar.setAttribute('aria-label', state.i18n.t('staff.language'));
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
  }
  state.i18n.onChange(() => {
    for (const bar of bars) {
      for (const b of bar.children) b.setAttribute('aria-pressed', String(b.lang === state.i18n.current));
    }
    if (!$('app').hidden) {
      paintTabs();
      render();
      paintProfile();
      if (state.tab === 'menu') {
        paintStock();
        if (state.menu) renderMenuList();
      }
      if (state.price.open) paintPriceDialog();
      if (state.photo.open) paintPhotoDialog();
    }
  });
}

function gotoTabFromHash() {
  if (!state.tabs.length) return;
  const hash = location.hash.replace(/^#/, '');
  if (state.tabs.includes(hash)) {
    state.tab = hash;
    paintTabs();
    render();
    if (hash === 'menu') openMenu();
    updateWakeLock();
  }
  window.addEventListener('hashchange', () => {
    const hash = location.hash.replace(/^#/, '');
    if (!state.tabs.includes(hash)) return;
    state.tab = hash;
    paintTabs();
    render();
    if (hash === 'menu') openMenu();
    updateWakeLock();
  });
}

function selectTab(tab) {
  if (!state.tabs.includes(tab)) return;
  state.tab = tab;
  const url = new URL(location.href);
  url.hash = tab;
  history.replaceState(null, '', url);
  paintTabs();
  render();
  if (tab === 'menu') openMenu();
  updateWakeLock();
}

/* ---------------------------------------------------------------- clock */

function tickClock() {
  $('clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/* ------------------------------------------------------------------ board */

/*
 * The live timers tick on their own, so the board never looks frozen.
 *
 * Open cards only. A delivered card's value is frozen by design, so this
 * deliberately queries `.card__age` inside `[data-open]` cards. While the board
 * is offline the ages are hidden by CSS and this write lands on nothing.
 */
function tickAges() {
  if ($('app').hidden) return;
  for (const card of document.querySelectorAll('.card[data-open="1"]')) {
    const order = state.orders.find((o) => o.id === card.dataset.order);
    if (!order) continue;
    const age = card.querySelector('.card__age');
    if (age) age.textContent = sinceSent(order.created_at, state.i18n);
  }
}

/* Reliability: dim cards and hide ages while offline. */
function paintOffline() {
  const offline = state.failCount >= OFFLINE_FAILURES;
  $('offlinebar').hidden = !offline;
  if (offline) {
    const when = state.lastUpdated ? new Date(state.lastUpdated).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '--:--:--';
    $('offlineNote').textContent = state.i18n.t('staff.offline').replace('{time}', when);
    $('offlineRetry').textContent = state.i18n.t('staff.retry');
    document.documentElement.setAttribute('data-offline', '1');
  } else {
    document.documentElement.removeAttribute('data-offline');
  }
}

async function refresh() {
  if (state.pollInFlight) return;
  state.pollInFlight = true;
  let orders;
  try {
    ({ orders } = await apiJson('/api/orders'));
    state.failCount = 0;
    state.backoffIndex = 0;
    state.lastUpdated = Date.now();
  } catch (err) {
    state.pollInFlight = false;
    if (err.status === 401) {
      showLogin();
      return;
    }
    if (err.status === 403) {
      /*
       * The server refused the board for this role. Backing off and retrying
       * cannot change the answer, so drop the tabs and show the placeholder
       * that explains the account - without pretending the network is down.
       */
      state.tabs = [];
      state.tab = 'summary';
      state.orders = [];
      paintTabs();
      render();
      toast(err.message, 'bad');
      return;
    }
    state.failCount += 1;
    state.backoffIndex += 1;
    paintOffline();
    schedulePoll();
    render();
    return;
  }

  // Anything not seen before gets the one-off arrival flash.
  if (state.first) {
    for (const o of orders) {
      state.known.add(o.id);
      state.chimed.add(o.id); // already on the board: never announced
    }
    state.first = false;
  } else {
    state.fresh = new Set(orders.filter((o) => !state.known.has(o.id)).map((o) => o.id));
  }
  for (const o of orders) state.known.add(o.id);

  /*
   * One chime per order that has just appeared, not one per poll. The first poll
   * after signing in is silent, or the board would ring for every order on it.
   * Silent while sound is off.
   */
  if (!state.first && state.soundOn && state.fresh?.size) {
    let n = 0;
    for (const id of state.fresh) {
      if (state.chimed.has(id)) continue;
      state.chimed.add(id);
      chime(n++);
    }
  }

  state.orders = orders;
  /*
   * Open on a role-appropriate lane the first time. Waiter starts on Ready to
   * serve, kitchen on New; a manager opens on the first active lane that has
   * orders. Only on the very first poll - a later lane choice is respected.
   */
  if (state.initialLane) {
    state.initialLane = false;
    const preferred = preferredLane(state.staff?.role);
    if (preferred) {
      state.lane = preferred;
    } else {
      const picked = LANES.find((lane) => orders.some((o) => o.status === lane));
      if (picked) state.lane = picked;
    }
  }
  paintOffline();
  render();
  state.pollInFlight = false;
  schedulePoll();
}

function schedulePoll() {
  const delay = state.failCount === 0 ? POLL_MS : BACKOFF_MS[Math.min(state.backoffIndex, BACKOFF_MS.length - 1)];
  setTimeout(refresh, delay);
}

function startPolling() {
  if (state.pollTimer) return;
  state.pollTimer = true;
  refresh();
  setInterval(tickClock, 20000);
  setInterval(tickAges, 20000);
  /*
   * The settings poll re-reads the switches on the same cadence as the orders,
   * but paintSwitches only re-paints aria-pressed - it never rebuilds the menu
   * panel, so a half-pressed switch survives the poll.
   */
  setInterval(loadSettings, POLL_MS);
}

/*
 * Board layout helpers. The lane order and starting tab are role-specific
 * presentation choices; they never decide which action a card may show. That
 * stays entirely with the server's allowedMoves in state.moves.
 */
function boardLaneOrder() {
  return state.staff?.role === 'waiter'
    ? ['ready', 'new', 'preparing']
    : [...LANES];
}

function preferredLane(role) {
  if (role === 'waiter') return 'ready';
  if (role === 'kitchen') return 'new';
  return null;
}

function boardViewText() {
  const role = state.staff?.role;
  if (role === 'waiter') return BOARD_TEXT.waiterView;
  if (role === 'kitchen') return BOARD_TEXT.kitchenView;
  if (role === 'manager') return BOARD_TEXT.managerView;
  return '';
}

function cardStageHint(lane) {
  if (lane === 'new') return BOARD_TEXT.sentToKitchen;
  if (lane === 'preparing') return BOARD_TEXT.beingCooked;
  if (lane === 'ready') return BOARD_TEXT.waitingForWaiter;
  return '';
}

function emptyLaneHtml(lane) {
  const titles = {
    new: BOARD_TEXT.emptyNewTitle,
    preparing: BOARD_TEXT.emptyPreparingTitle,
    ready: BOARD_TEXT.emptyReadyTitle
  };
  const notes = {
    new: BOARD_TEXT.emptyNewNote,
    preparing: BOARD_TEXT.emptyPreparingNote,
    ready: BOARD_TEXT.emptyReadyNote
  };
  return `<div class="lane__empty">
    <p class="lane__empty-title">${escapeHtml(titles[lane] ?? '')}</p>
    <p class="lane__empty-note">${escapeHtml(notes[lane] ?? '')}</p>
  </div>`;
}

function boardEmptyHtml(canCreate) {
  return `<div class="boardempty">
    <div class="boardempty__ring" aria-hidden="true">✓</div>
    <h2 class="boardempty__title">${escapeHtml(BOARD_TEXT.allCaughtUp)}</h2>
    <p class="boardempty__note">${escapeHtml(BOARD_TEXT.allCaughtUpNote)}</p>
    ${canCreate ? `<button class="plate plate--brass boardempty__new" type="button" data-new-order>${escapeHtml(COMPOSER_TEXT.newOrder)}</button>` : ''}
  </div>`;
}

function tilesHtml(orders) {
  const { i18n } = state;
  return [...boardLaneOrder(), 'delivered']
    .map((lane) => {
      const count = orders.filter((o) => o.status === lane).length;
      return `<div class="boardtile" data-lane="${lane}">
        <span class="boardtile__sym" aria-hidden="true"></span>
        <span class="boardtile__count">${count}</span>
        <span class="boardtile__label">${escapeHtml(i18n.t(`staff.${lane}`))}</span>
      </div>`;
    })
    .join('');
}

function renderBoardHead() {
  const { i18n } = state;
  $('boardTitle').textContent = i18n.t('staff.title');
  const view = $('boardView');
  view.textContent = boardViewText();
  view.hidden = !view.textContent;
  const updated = $('boardUpdated');
  if (state.lastUpdated) {
    const time = new Date(state.lastUpdated).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    updated.textContent = BOARD_TEXT.updated.replace('{time}', time);
  } else {
    updated.textContent = '';
  }
}

function renderTiles(orders) {
  const tiles = $('boardTiles');
  tiles.setAttribute('aria-label', BOARD_TEXT.countsLabel);
  tiles.innerHTML = tilesHtml(orders);
}

function servedListHtml(served) {
  const { i18n } = state;
  const noun = (n) => i18n.t(n === 1 ? 'guest.item' : 'guest.items');
  return served
    .slice(0, 12)
    .map((o) => {
      const took = fulfilment(o, i18n);
      return `<li>
        <span class="served__id"><span class="ref">${escapeHtml(o.id)}</span><span class="served__place">${escapeHtml(placeLabel(o))}</span></span>
        <span class="served__meta">${o.item_count} ${escapeHtml(noun(o.item_count))} ${
          took === null
            ? `<span class="served__none">${escapeHtml(i18n.t('staff.notRecorded'))}</span>`
            : `<span class="served__took">${escapeHtml(i18n.t('staff.fulfilment'))} ${escapeHtml(took)}</span>`
        }</span>
      </li>`;
    })
    .join('');
}

function renderTabs(orders) {
  const { i18n } = state;
  const tabs = $('tabs');
  tabs.innerHTML = '';
  for (const lane of [...boardLaneOrder(), 'delivered']) {
    const count = orders.filter((o) => o.status === lane).length;
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.lane = lane;
    b.setAttribute('aria-current', String(lane === state.lane));
    b.innerHTML = `${escapeHtml(i18n.t(`staff.${lane}`))} <span class="tally" data-hot="${lane === 'new' && count > 0}">${count}</span>`;
    b.addEventListener('click', () => {
      state.lane = lane;
      render();
    });
    tabs.append(b);
  }
}

/* With no rooms configured the place filter says "Table", never "Table or room". */
function placeFilterKey() {
  const hasRooms = (state.config?.locations?.rooms ?? []).length > 0;
  return hasRooms ? 'staff.historyFilterPlace' : 'guest.tableLabel';
}

function renderPlaces(all) {
  const { i18n, config } = state;
  const bar = $('placebar');
  const hasRooms = (config.locations?.rooms ?? []).length > 0;
  /*
   * Takeaway is always offered, so a venue with tables only still gets the
   * All / Tables / Takeaway filter it needs. Rooms appear only when the venue
   * has rooms configured; a tables-only café is never shown an empty filter.
   */
  const filters = [
    { label: i18n.t('staff.filterAll'), kind: null },
    { label: i18n.t('staff.filterTables'), kind: 'table' },
    ...(hasRooms ? [{ label: i18n.t('staff.filterRooms'), kind: 'room' }] : []),
    { label: COMPOSER_TEXT.takeaway, kind: 'takeaway' }
  ];
  bar.hidden = false;
  bar.innerHTML = '';
  const open = all.filter((o) => LANES.includes(o.status));
  for (const { label, kind } of filters) {
    const count = kind === null
      ? open.length
      : open.filter((o) => orderKind(o) === kind).length;
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.place = kind ?? 'all';
    b.setAttribute('aria-pressed', String(state.place === (kind ?? 'all')));
    b.innerHTML = `${escapeHtml(label)} <span class="tally" data-hot="${kind === 'takeaway' ? count > 0 : kind !== 'room' && count > 0}">${count}</span>`;
    b.addEventListener('click', () => {
      state.place = kind ?? 'all';
      render();
    });
    bar.append(b);
  }
}

function visibleOrders(orders) {
  if (state.place === 'all') return orders;
  return orders.filter((o) => {
    const kind = orderKind(o);
    /* A takeaway has no table, so it can never match the Tables filter. An
       order whose location has since left config stays under Tables. */
    return kind === state.place || (kind === null && state.place !== 'takeaway');
  });
}

function render() {
  const { i18n } = state;
  const orders = visibleOrders(state.orders);

  /* Only the active panel is ever visible. The board, menu, history, codes and
     the owner placeholder all ship hidden, and this loop is the only thing that
     shows one of them. Keep it in step with state.tab on every render so
     switching tabs always shows the matching panel and nothing else. */
  for (const panel of ['orders', 'menu', 'history', 'codes', 'summary']) {
    $(`panel-${panel}`).hidden = panel !== state.tab;
  }
  if (state.tab !== 'history' && $('historyDetail')?.open) $('historyDetail').close();

  if (state.tab === 'summary') {
    paintSummary();
    return;
  }

  if (state.tab === 'orders') {
    renderBoardHead();
    renderTiles(orders);
    renderTabs(orders);
    renderPlaces(state.orders);
  }
  if (state.tab === 'history') {
    renderHistoryPanel();
    if (!state.historyLoaded) {
      loadHistory();
      state.historyLoaded = true;
    }
  }
  if (state.tab === 'codes' && !state.codesRendered) {
    renderCodesPanel();
    state.codesRendered = true;
  }

  const showServedOnly = state.lane === 'delivered';
  const showAll = window.matchMedia('(min-width: 700px)').matches;
  const openOrders = state.orders.filter((o) => LANES.includes(o.status));
  const laneOrder = boardLaneOrder();
  const canCreate = !state.forcedPassword && RECEIPT_ROLES.includes(state.staff?.role);

  if (showServedOnly) {
    $('lanes').innerHTML = '';
  } else if (openOrders.length === 0) {
    $('lanes').innerHTML = boardEmptyHtml(canCreate);
  } else {
    $('lanes').innerHTML = (showAll ? laneOrder : [state.lane])
      .map((lane) => laneHtml(lane, orders.filter((o) => o.status === lane)))
      .join('');
  }

  const served = orders.filter((o) => o.status === 'delivered');
  const servedBox = $('served');
  const showServedBox = served.length > 0 || showServedOnly;
  servedBox.hidden = !showServedBox;
  if (showServedBox) {
    $('servedTitle').textContent = BOARD_TEXT.recentlyCompleted;
    $('servedCount').textContent = String(served.length);
    $('servedHistory').textContent = `${i18n.t('staff.history')} →`;
    const recent = $('recentDetails');
    if (showServedOnly) {
      recent.open = true;
      recent.dataset.auto = '1';
    } else if (recent.dataset.auto === '1') {
      recent.open = false;
      delete recent.dataset.auto;
    }
    $('servedList').innerHTML = served.length
      ? servedListHtml(served)
      : `<li class="lane__empty">${escapeHtml(BOARD_TEXT.emptyCompleted)}</li>`;
  }
}

function laneHtml(lane, orders) {
  const { i18n } = state;
  const sorted = [...orders].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const tone = { new: 'var(--oxblood)', preparing: 'var(--brass)', ready: 'var(--jade)', delivered: 'var(--ink-faint)' }[lane];

  return `<section class="lane" data-lane="${lane}" style="--tone:${tone}">
    <div class="lane__head">
      <h2 class="lane__name">${escapeHtml(i18n.t(`staff.${lane}`))}</h2>
      <span class="lane__tally">${sorted.length}</span>
    </div>
    ${sorted.length === 0
      ? emptyLaneHtml(lane)
      : `<ul class="lane__list">${sorted.map((o) => cardHtml(o, lane)).join('')}</ul>`}
  </section>`;
}

function orderKind(order) {
  if (order.order_type === 'takeaway' || !order.table_or_room) return 'takeaway';
  return findPlace(order.table_or_room).kind;
}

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
  if (orderKind(order) === 'takeaway') return COMPOSER_TEXT.takeaway;
  const { kind, loc } = findPlace(order.table_or_room);
  const key = kind === 'room' ? 'guest.roomLabel' : 'guest.tableLabel';
  return `${i18n.t(key)} ${loc?.number ?? order.table_or_room}`;
}

function cardHtml(order, lane) {
  const { i18n } = state;
  if (order.voided_at) return '';
  const mins = Math.max(0, Math.floor((Date.now() - new Date(order.created_at).getTime()) / 60000));
  const late = mins > LATE_MINS;
  const next = NEXT[lane];
  const back = PREV[lane];
  /*
   * The server owns the role matrix and sends this role's moves with the
   * session. The card draws a button only for a move on that list, so a kitchen
   * account never sees a completion or back-step it cannot make.
   */
  const canAdvance = !!next && state.moves.has(`${lane}>${next}`);
  const canBack = !!back && state.moves.has(`${lane}>${back}`);

  const items = order.items
    .map((l) => `<li><span class="q"><span class="q__num">${l.quantity}</span><span class="q__x" aria-hidden="true">×</span></span><span class="card__itemname">${escapeHtml(i18n.pick(l.name))}</span></li>`)
    .join('');

  const note = order.note
    ? `<p class="card__note"><b>${escapeHtml(i18n.t('staff.guestNote'))}:</b> ${escapeHtml(order.note)}</p>`
    : '';

  const isOpen = !order.delivered_at;
  const took = fulfilment(order, i18n);
  const ageState = late
    ? `<span class="card__elapsed-state"><span class="card__elapsed-symbol" aria-hidden="true">▲</span>${escapeHtml(BOARD_TEXT.late)}</span>`
    : `<span class="card__elapsed-state"><span class="card__elapsed-symbol" aria-hidden="true">✓</span>${escapeHtml(BOARD_TEXT.onTime)}</span>`;
  const timing = isOpen
    ? `<span class="card__elapsed" data-age="${late ? 'late' : 'ok'}">
         <span class="card__age">${escapeHtml(sinceSent(order.created_at, i18n))}</span>
         ${ageState}
       </span>
       <span class="card__since">${escapeHtml(i18n.t('staff.sinceSent'))}</span>`
    : `<span class="card__elapsed card__elapsed--done">
         <span class="card__age card__age--done">${escapeHtml(deliveredClock(order, i18n))}</span>
       </span>
       <span class="card__since">${
         took === null
           ? escapeHtml(i18n.t('staff.notRecorded'))
           : `${escapeHtml(i18n.t('staff.fulfilment'))} ${escapeHtml(took)}`
       }</span>`;
  /* A staff-created order carries the name it was stamped with. Guest orders
     have no creator and show no line, rather than a guessed one. */
  const by = order.created_by_name
    ? `<p class="card__by">${escapeHtml(COMPOSER_TEXT.by.replace('{name}', order.created_by_name))}</p>`
    : '';
  /*
   * A receipt exists only for a staff-created order, and only waiter and manager
   * may read it. It is offered on an open card as well as in history so an
   * order can be reprinted before it is completed.
   */
  const receipt = isOpen && order.created_by && RECEIPT_ROLES.includes(state.staff?.role)
    ? `<a class="card__receipt" href="/staff/receipt?id=${encodeURIComponent(order.id)}"
         aria-label="${escapeHtml(COMPOSER_TEXT.receiptFor.replace('{id}', order.id))}">${escapeHtml(COMPOSER_TEXT.receipt)}</a>`
    : '';
  const stageHint = !canAdvance && !canBack ? cardStageHint(lane) : '';
  /*
   * Void is manager-only. Hiding it for other roles is convenience; the server
   * enforces the role on POST /api/orders/:id/void regardless.
   */
  const canVoid = state.staff?.role === 'manager' && !order.voided_at;

  return `<li class="card card--${lane} ${late ? 'card--late' : ''}" data-order="${escapeHtml(order.id)}" data-open="${isOpen ? '1' : '0'}" data-age="${late ? 'late' : 'ok'}" ${state.fresh?.has(order.id) ? 'data-fresh' : ''}>
    <div class="card__top">
      <span class="card__ref">${escapeHtml(order.id)}</span>
      <span class="card__where">${timing}</span>
    </div>
    <div class="card__hero">
      <span class="card__place">${escapeHtml(placeLabel(order))}</span>
      ${by}
    </div>
    <ul class="card__items">${items}</ul>
    ${note}
    <div class="card__foot">
      ${canAdvance ? `<button class="card__advance" type="button" data-next="${escapeHtml(next)}" data-id="${order.id}">
        ${escapeHtml(i18n.t(BUTTON_LABEL[lane]))}
      </button>` : ''}
      ${stageHint ? `<p class="card__stage"><span class="card__stage-mark" aria-hidden="true"></span>${escapeHtml(stageHint)}</p>` : ''}
      ${(receipt || canBack || canVoid) ? `<div class="card__tools">
        ${receipt}
        ${canVoid ? `<button class="card__void" type="button" data-void="${escapeHtml(order.id)}"
          aria-label="${escapeHtml(VOID_TEXT.actionFor.replace('{id}', order.id))}">${escapeHtml(VOID_TEXT.action)}</button>` : ''}
        ${canBack ? `<button class="card__back" type="button" data-back="${escapeHtml(back)}" data-id="${order.id}"
          aria-label="${escapeHtml(i18n.t('staff.back'))}">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
               stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"
               aria-hidden="true" focusable="false">
            <path d="M4 9h10.5a5 5 0 0 1 0 10H9"></path>
            <path d="M8 4.5 3.5 9 8 13.5"></path>
          </svg>
        </button>` : ''}
      </div>` : ''}
    </div>
  </li>`;
}

/* -------------------------------------------------------------- actions */

async function move(id, status) {
  const card = document.querySelector(`[data-order="${CSS.escape(id)}"]`);
  const btn = card?.querySelector('.card__advance');
  if (btn) btn.disabled = true;
  try {
    await apiJson(`/api/orders/${encodeURIComponent(id)}/status`, {
      method: 'POST',
      body: JSON.stringify({ status })
    });
    await refresh();
  } catch (err) {
    /*
     * 409 means the board is out of date: somebody else moved the order, or the
     * tap asked for a step that is not allowed from where it now sits. Reloading
     * is the whole answer - no new wording, and no invented retry.
     */
    if (err.status === 409) {
      await refresh();
      if (btn) btn.disabled = false;
      return;
    }
    toast(err.message, 'bad');
    if (btn) btn.disabled = false;
  }
}

/* --------------------------------------------------- what the kitchen has */

function paintStock() {
  const { i18n } = state;
  $('menuTitle').textContent = i18n.t('staff.stockOpen');
  $('pauseSwLabel').textContent = i18n.t('staff.pauseOrdering');
  $('pauseExplanation').textContent = i18n.t('staff.pauseExplanation');
  $('stockSearchLabel').textContent = i18n.t('staff.stockSearch');
  $('stockSearch').placeholder = i18n.t('staff.stockSearch');
  if ($('menuCategoryLabel')) $('menuCategoryLabel').textContent = MENU_MANAGE_TEXT.categoryLabel;
  if ($('menuFilters')) $('menuFilters').setAttribute('aria-label', MENU_MANAGE_TEXT.filtersLabel);
  paintSwitches();
  paintMenuStatus();
}

/*
 * Shared sound toggle used by the Profile switch and the header speaker.
 * Persists to localStorage (off by default, enabled only by a tap) and keeps
 * the switch, banner and wake lock in step.
 */
function toggleSound(on) {
  state.soundOn = on;
  soundSave(on);
  paintSwitches();
  updateWakeLock();
  if (on) unlockAudio();
}

/** Reflect the settings we hold. Both the menu panel switch and the profile
 *  sheet switch are painted from the same aria-pressed state. */
function paintSwitches() {
  const pauseSw = $('pauseSw');
  const chimeSw = $('chimeSw');
  if (pauseSw) pauseSw.setAttribute('aria-pressed', String(state.settings.orderingPaused));
  if (chimeSw) chimeSw.setAttribute('aria-pressed', String(state.soundOn));
  paintSoundState();
  paintPauseBar();
  paintMenuStatus();
  paintOffline();
  soundBanner();
}

/** The ordering state chip beside the Menu title follows the shared setting. */
function paintMenuStatus() {
  const chip = $('menuStatus');
  if (!chip) return;
  const paused = !!state.settings?.orderingPaused;
  chip.dataset.paused = String(paused);
  chip.textContent = paused ? MENU_MANAGE_TEXT.statusPaused : MENU_MANAGE_TEXT.statusOpen;
}

function paintPauseBar() {
  const { i18n, settings } = state;
  const paused = !!settings.orderingPaused;
  $('pausebar').hidden = !paused;
  $('pauseNote').textContent = paused ? i18n.t('guest.orderingPaused') : '';
  $('resumeLabel').textContent = i18n.t('staff.resumeOrdering');
}

async function loadSettings() {
  try {
    state.settings = await apiJson('/api/settings');
  } catch {
    return;
  }
  paintSwitches();
}

async function setSetting(flag, on) {
  const id = flag === 'orderingPaused' ? 'pauseSw' : 'chimeSw';
  const btn = $(id);
  if (btn) btn.disabled = true;
  try {
    state.settings = await apiJson('/api/settings', {
      method: 'POST',
      body: JSON.stringify({ [flag]: on })
    });
    if (flag === 'chime' && state.settings.chime) {
      unlockAudio();
      chime(0);
    }
    state.soundOn = !!state.settings.chime;
  } catch (err) {
    toast(err.message, 'bad');
  } finally {
    paintSwitches();
    updateWakeLock();
    if (btn) btn.disabled = false;
  }
}

/* ------------------------------------------------------------ menu panel */

/** Whole birr with the venue's currency symbol and no thousands comma: Br 2495. */
function formatWholeBirr(amount, symbol = state.config?.currency?.symbol ?? '') {
  const whole = String(Math.round(Number(amount) || 0));
  return symbol ? `${symbol} ${whole}` : whole;
}

/** Parse a typed price as whole birr; null means the form must show an error. */
function parseWholeBirr(raw) {
  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isInteger(value) || value < PRICE_MIN || value > PRICE_MAX) return null;
  return value;
}

/** Only a signed-in manager may see or use the price editor. */
function canEditPrices() {
  return !state.forcedPassword && state.staff?.role === 'manager';
}

/** Photo editing follows the same manager-only rule as price editing. */
function canEditPhotos() {
  return canEditPrices();
}

/** Normalise the floor state a dish row/control uses. */
function menuStateOf(item) {
  if (MENU_STATE_TEXT[item?.stockState]) return item.stockState;
  if (item?.soldOut) return 'finished';
  return 'available';
}

/**
 * The Menu tab: a compact management table on desktop and dish cards below
 * 900px. Everything is driven by /api/menu/stock, so counts, categories,
 * prices, availability and image_url (including the guest-menu photo mapping)
 * are real data rather than hardcoded numbers.
 */
function renderMenuList() {
  const { i18n } = state;
  const menu = state.menu;
  if (!menu) return;

  const categories = menu.categories ?? [];
  const categoryIds = new Set(categories.map((cat) => cat.id));
  if (state.menuCategory !== 'all' && !categoryIds.has(state.menuCategory)) state.menuCategory = 'all';
  if (!['all', 'available', 'low', 'finished'].includes(state.menuAvailability)) state.menuAvailability = 'all';

  const total = menu.items.length;
  const finishedCount = menu.items.filter((item) => menuStateOf(item) === 'finished').length;
  const summary = $('menuSummary');
  if (summary) {
    summary.textContent = `${MENU_MANAGE_TEXT.dishCount.replace('{count}', String(total))} · ${i18n.t('staff.stockSold').replace('{count}', String(finishedCount))}`;
  }

  const categorySelect = $('menuCategory');
  if (categorySelect) {
    categorySelect.innerHTML =
      `<option value="all">${escapeHtml(MENU_MANAGE_TEXT.allCategories)}</option>` +
      categories
        .map((cat) => `<option value="${escapeHtml(cat.id)}">${escapeHtml(i18n.pick(cat.name))}</option>`)
        .join('');
    categorySelect.value = state.menuCategory;
  }

  const query = state.stockQuery.trim().toLowerCase();
  const pool = menu.items.filter((item) => {
    if (state.menuCategory !== 'all' && item.category !== state.menuCategory) return false;
    return !query || stockHaystack(item).includes(query);
  });
  renderMenuFilters(pool);

  const visible = state.menuAvailability === 'all'
    ? pool
    : pool.filter((item) => menuStateOf(item) === state.menuAvailability);
  const categoryNames = new Map(categories.map((cat) => [cat.id, i18n.pick(cat.name)]));
  const menuList = $('menuList');
  if (!visible.length) {
    menuList.innerHTML = `<div class="menu__empty">
      <p class="menu__emptynote">${escapeHtml(i18n.t('staff.stockNone'))}</p>
      <button class="menu__clear" type="button" data-menu-clear>${escapeHtml(MENU_MANAGE_TEXT.clearFilters)}</button>
    </div>`;
  } else {
    const rows = visible
      .map((item) => menuRow({
        ...item,
        categoryLabel: categoryNames.get(item.category) ?? item.category
      }))
      .join('');
    menuList.innerHTML = `<div class="menu__tablewrap">
      <table class="menu__table">
        <thead>
          <tr>
            <th scope="col" class="menu__th menu__th--photo">${escapeHtml(MENU_MANAGE_TEXT.colPhoto)}</th>
            <th scope="col" class="menu__th menu__th--dish">${escapeHtml(MENU_MANAGE_TEXT.colDish)}</th>
            <th scope="col" class="menu__th menu__th--category">${escapeHtml(MENU_MANAGE_TEXT.colCategory)}</th>
            <th scope="col" class="menu__th menu__th--price">${escapeHtml(MENU_MANAGE_TEXT.colPrice)}</th>
            <th scope="col" class="menu__th menu__th--stock">${escapeHtml(MENU_MANAGE_TEXT.colAvailability)}</th>
            <th scope="col" class="menu__th menu__th--actions">${escapeHtml(MENU_MANAGE_TEXT.colActions)}</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
  }
  refreshMenuCount(pool, visible);
}

/** Availability chips with live counts over the current search/category pool. */
function renderMenuFilters(pool) {
  const bar = $('menuFilters');
  if (!bar) return;
  bar.setAttribute('aria-label', MENU_MANAGE_TEXT.filtersLabel);
  const counts = { available: 0, low: 0, finished: 0 };
  for (const item of pool) counts[menuStateOf(item)] += 1;
  const filters = [
    { id: 'all', label: MENU_MANAGE_TEXT.all, count: pool.length },
    { id: 'available', label: MENU_STATE_TEXT.available, count: counts.available },
    { id: 'low', label: MENU_STATE_TEXT.low, count: counts.low },
    { id: 'finished', label: MENU_STATE_TEXT.finished, count: counts.finished }
  ];
  bar.innerHTML = filters
    .map(({ id, label, count }) => `<button class="menu__filter menu__filter--${id}" type="button"
      data-menu-filter="${id}" aria-pressed="${String(state.menuAvailability === id)}">
      <span class="menu__filterlabel">${escapeHtml(label)}</span>
      <span class="menu__filtercount">${count}</span>
    </button>`)
    .join('');
}

function stockHaystack(item) {
  const { i18n } = state;
  const category = (state.menu?.categories ?? []).find((cat) => cat.id === item.category);
  const categoryText = category ? Object.values(category.name ?? {}).join(' ') : String(item.category ?? '');
  return `${Object.values(item.name ?? {}).join(' ')} ${categoryText} ${String(item.price)} ${state.config.currency?.symbol ?? ''}`.toLowerCase();
}

/*
 * A fixed 4:3 thumbnail: the same image_url the guest menu renders for the
 * dish (manager upload, else the mapped guest photo supplied by the staff API),
 * or a neutral frame when the dish has no photo. The frame is always present so
 * rows never change width or jump when images load or fail.
 */
function menuThumbHtml(item) {
  const src = typeof item.image_url === 'string' && item.image_url.trim() !== ''
    ? item.image_url
    : '';
  if (!src) {
    return '<span class="menu__photo menu__photo--empty" aria-hidden="true"></span>';
  }
  return `<span class="menu__photo" aria-hidden="true"><img src="${escapeHtml(src)}" alt=""
    width="64" height="48" loading="lazy" decoding="async"
    onerror="this.parentElement.classList.add('menu__photo--empty');this.remove()"></span>`;
}

function menuRow(item) {
  const { i18n } = state;
  const alt = i18n.secondaryOf(item.name);
  const name = i18n.pick(item.name);
  const stock = MENU_STATE_TEXT[item.stockState] ? item.stockState : (item.soldOut ? 'finished' : 'available');
  const label = MENU_STATE_TEXT.label.replace('{name}', name);
  const options = ['available', 'low', 'finished']
    .map((state) => `<option value="${state}"${state === stock ? ' selected' : ''}>${escapeHtml(MENU_STATE_TEXT[state])}</option>`)
    .join('');
  const photo = menuThumbHtml(item);
  const manager = canEditPrices();
  const photoManager = canEditPhotos();
  const price = formatWholeBirr(item.price);
  const hasPhoto = typeof item.image_url === 'string' && item.image_url.trim() !== '';
  const photoLabel = hasPhoto ? PHOTO_TEXT.change : PHOTO_TEXT.add;
  const photoAria = (hasPhoto ? PHOTO_TEXT.changeFor : PHOTO_TEXT.addFor).replace('{name}', name);
  const category = item.categoryLabel ?? item.category ?? '';
  const actions = manager || photoManager
    ? `<div class="menu__actions">
        ${manager ? `<button class="menu__pricebtn menu__pricebtn--price" type="button" data-price="${escapeHtml(item.id)}"
          aria-label="${escapeHtml(PRICE_TEXT.changeFor.replace('{name}', name).replace('{price}', price))}">${escapeHtml(PRICE_TEXT.change)}</button>` : ''}
        ${photoManager ? `<button class="menu__pricebtn menu__pricebtn--photo" type="button" data-photo="${escapeHtml(item.id)}"
          aria-label="${escapeHtml(photoAria)}">${escapeHtml(photoLabel)}</button>` : ''}
      </div>`
    : '';
  return `<tr class="menu__row menu__row--${stock}${manager || photoManager ? ' menu__row--manager' : ''}" data-item="${escapeHtml(item.id)}" data-state="${stock}">
    <td class="menu__cell menu__cell--photo">${photo}</td>
    <td class="menu__cell menu__cell--dish">
      <span class="menu__rowname">
        ${escapeHtml(name)}
        ${alt ? `<span class="menu__rowalt" lang="${escapeHtml(i18n.secondaryLanguage)}">${escapeHtml(alt)}</span>` : ''}
      </span>
    </td>
    <td class="menu__cell menu__cell--category"><span class="menu__category">${escapeHtml(category)}</span></td>
    <td class="menu__cell menu__cell--price"><span class="menu__price">${escapeHtml(price)}</span></td>
    <td class="menu__cell menu__cell--stock">
      <select class="menu__state" data-stock="${escapeHtml(item.id)}" aria-label="${escapeHtml(label)}">${options}</select>
    </td>
    <td class="menu__cell menu__cell--actions">${actions}</td>
  </tr>`;
}

async function openMenu() {
  state.stockOpen = true;
  paintStock();
  try {
    const body = await apiJson('/api/menu/stock');
    state.menu = { categories: body.categories, items: body.items };
  } catch (err) {
    if (!state.menu) {
      toast(err.message, 'bad');
      return;
    }
  }
  renderMenuList();
  loadSettings();
}

async function markAvailability(id, next) {
  const row = document.querySelector(`.menu__row[data-item="${CSS.escape(String(id))}"]`);
  const select = row?.querySelector('[data-stock]');
  const before = row?.dataset.state || 'available';
  if (select) select.disabled = true;
  try {
    const result = await apiJson(`/api/menu/items/${encodeURIComponent(id)}/availability`, {
      method: 'POST',
      body: JSON.stringify({ state: next })
    });
    const item = state.menu?.items.find((i) => i.id === result.menu_item_id);
    if (item) {
      item.stockState = result.stockState;
      item.soldOut = result.sold_out;
      item.available = result.available;
    }
    renderMenuList();
  } catch (err) {
    if (select) select.value = before;
    toast(err.message, 'bad');
  } finally {
    if (select) select.disabled = false;
  }
}

function refreshMenuCount(pool, visible) {
  const { i18n } = state;
  const menu = state.menu;
  if (!menu) return;
  if (!pool) {
    const query = state.stockQuery.trim().toLowerCase();
    pool = menu.items.filter((item) => {
      if (state.menuCategory !== 'all' && item.category !== state.menuCategory) return false;
      return !query || stockHaystack(item).includes(query);
    });
  }
  if (!visible) {
    visible = state.menuAvailability === 'all'
      ? pool
      : pool.filter((item) => menuStateOf(item) === state.menuAvailability);
  }
  $('menuCount').textContent = i18n
    .t('staff.stockCount')
    .replace('{shown}', String(visible.length))
    .replace('{total}', String(menu.items.length));
}

/** Reset search, category and availability filters from the empty state. */
function clearMenuFilters() {
  state.stockQuery = '';
  state.menuCategory = 'all';
  state.menuAvailability = 'all';
  const input = $('stockSearch');
  if (input) input.value = '';
  renderMenuList();
}

/* ---------------------------------------------------- manager price editor */

function priceItem() {
  return state.menu?.items.find((item) => String(item.id) === String(state.price.itemId)) ?? null;
}

function showPriceError(message) {
  const el = $('priceError');
  el.textContent = message || '';
  el.hidden = !message;
}

function paintPriceDialog() {
  const p = state.price;
  const item = priceItem();
  if (!item) return;
  const name = state.i18n.pick(item.name);
  const oldPrice = formatWholeBirr(p.oldPrice);
  const newPrice = formatWholeBirr(p.newPrice ?? p.oldPrice);
  $('priceTitle').textContent = PRICE_TEXT.title;
  $('priceDish').textContent = name;
  $('priceOldLabel').textContent = PRICE_TEXT.oldPrice;
  $('priceOld').textContent = oldPrice;
  $('priceInputLabel').textContent = PRICE_TEXT.inputLabel;
  $('priceHint').textContent = PRICE_TEXT.hint;
  $('priceCancel').textContent = PRICE_TEXT.cancel;
  $('priceSubmit').textContent = PRICE_TEXT.next;
  $('priceConfirmText').textContent = PRICE_TEXT.confirm
    .replace('{name}', name)
    .replace('{old}', oldPrice)
    .replace('{new}', newPrice);
  $('priceNewLabel').textContent = PRICE_TEXT.newPrice;
  $('priceNew').textContent = newPrice;
  $('priceBack').textContent = PRICE_TEXT.back;
  $('priceConfirmSave').textContent = PRICE_TEXT.confirmSave;
  $('priceConfirmSave').disabled = p.saving;
  $('priceForm').hidden = p.step !== 'edit';
  $('priceConfirm').hidden = p.step !== 'confirm';
}

function updatePricePreview() {
  const next = parseWholeBirr($('priceInput').value);
  $('pricePreview').textContent = next === null
    ? ''
    : PRICE_TEXT.preview.replace('{price}', formatWholeBirr(next));
}

function openPriceEditor(id) {
  if (!canEditPrices()) return;
  const item = state.menu?.items.find((entry) => String(entry.id) === String(id));
  if (!item) return;
  state.price = {
    open: true,
    itemId: item.id,
    oldPrice: Number(item.price),
    newPrice: null,
    step: 'edit',
    saving: false
  };
  $('priceInput').value = '';
  $('pricePreview').textContent = '';
  showPriceError('');
  paintPriceDialog();
  const dialog = $('priceDialog');
  if (typeof dialog.showModal === 'function') {
    if (!dialog.open) dialog.showModal();
  } else {
    dialog.hidden = false;
  }
  $('priceInput').focus({ preventScroll: true });
}

function closePriceEditor(force = false) {
  if (state.price.saving && !force) return;
  const dialog = $('priceDialog');
  if (dialog.open && typeof dialog.close === 'function') dialog.close();
  else dialog.hidden = true;
  state.price.open = false;
  state.price.saving = false;
}

function submitPriceEntry(event) {
  if (event) event.preventDefault();
  if (state.price.step !== 'edit') return;
  const next = parseWholeBirr($('priceInput').value);
  if (next === null) {
    showPriceError(PRICE_TEXT.errorRange);
    $('priceInput').focus({ preventScroll: true });
    return;
  }
  state.price.newPrice = next;
  state.price.step = 'confirm';
  showPriceError('');
  paintPriceDialog();
  $('priceConfirmSave').focus({ preventScroll: true });
}

function editPriceAgain() {
  if (state.price.saving) return;
  state.price.step = 'edit';
  showPriceError('');
  paintPriceDialog();
  updatePricePreview();
  $('priceInput').focus({ preventScroll: true });
}

async function savePrice() {
  const p = state.price;
  if (p.step !== 'confirm' || p.saving || p.newPrice === null) return;
  const item = priceItem();
  if (!item) return;
  p.saving = true;
  showPriceError('');
  const save = $('priceConfirmSave');
  save.disabled = true;
  save.textContent = PRICE_TEXT.saving;
  try {
    const result = await apiJson(`/api/menu/items/${encodeURIComponent(p.itemId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ price: p.newPrice })
    });
    const saved = Number(result?.item?.price);
    item.price = Number.isFinite(saved) ? saved : p.newPrice;
    const name = state.i18n.pick(item.name);
    p.saving = false;
    closePriceEditor(true);
    renderMenuList();
    toast(PRICE_TEXT.saved.replace('{name}', name).replace('{price}', formatWholeBirr(item.price)));
  } catch (err) {
    p.saving = false;
    save.disabled = false;
    save.textContent = PRICE_TEXT.confirmSave;
    if (err.status === 401) {
      closePriceEditor(true);
      showLogin();
      return;
    }
    const message = err.message || PRICE_TEXT.errorSave;
    showPriceError(message);
    toast(message, 'bad');
  }
}

/* ----------------------------------------------------- manager photo editor */

function photoItem() {
  return state.menu?.items.find((item) => String(item.id) === String(state.photo.itemId)) ?? null;
}

/**
 * Re-read only the affected dish from the existing staff stock payload after a
 * photo removal, so the guest-menu photo mapping (or null for an unmatched
 * dish) comes from the server rather than being duplicated in the browser.
 */
async function refreshMenuItemImage(item) {
  try {
    const stock = await apiJson('/api/menu/stock');
    const fresh = (stock?.items ?? []).find((entry) => String(entry.id) === String(item.id));
    if (fresh) item.image_url = fresh.image_url ?? null;
  } catch (err) {
    if (err?.status === 401) throw err;
    /* The removal already succeeded; keep the raw value until the next refresh. */
  }
}

function releasePhotoSource() {
  const p = state.photo;
  try { p.release?.(); } catch { /* ignore */ }
  p.release = null;
  p.image = null;
  p.crop = null;
}

async function decodePhotoFile(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      if (bitmap.width > 0 && bitmap.height > 0) {
        return {
          image: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          release: () => bitmap.close?.()
        };
      }
      bitmap.close?.();
    } catch { /* fall back to an <img> decode */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('decode'));
      img.src = url;
    });
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('decode');
    return {
      image: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      release: () => URL.revokeObjectURL(url)
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

function photoSaveError(err) {
  if (err?.code === 'PHOTO_TOO_LARGE') return PHOTO_TEXT.errorSize;
  if (['PHOTO_WRONG_TYPE', 'PHOTO_WRONG_SIZE', 'CANVAS_UNAVAILABLE'].includes(err?.code)) {
    return PHOTO_TEXT.errorEncode;
  }
  return err?.message || PHOTO_TEXT.errorSave;
}

function paintPhotoDialog() {
  const p = state.photo;
  const item = photoItem();
  if (!item) return;
  const name = state.i18n.pick(item.name);
  const hasCurrent = typeof item.image_url === 'string' && item.image_url.trim() !== '';
  const hasCrop = !!p.image && !!p.crop;
  $('photoTitle').textContent = hasCurrent ? PHOTO_TEXT.title : PHOTO_TEXT.titleAdd;
  $('photoDish').textContent = name;
  $('photoEdit').hidden = p.confirmRemove;
  $('photoRemoveConfirm').hidden = !p.confirmRemove;
  $('photoRemoveText').textContent = PHOTO_TEXT.removeConfirm.replace('{name}', name);
  $('photoRemoveKeep').textContent = PHOTO_TEXT.removeKeep;
  $('photoRemoveKeep').disabled = p.busy;
  $('photoRemoveConfirmBtn').textContent = p.busy && p.action === 'remove'
    ? PHOTO_TEXT.removing
    : PHOTO_TEXT.removeGo;
  $('photoRemoveConfirmBtn').disabled = p.busy;

  $('photoCurrent').hidden = !hasCurrent || hasCrop;
  if (hasCurrent && !hasCrop) {
    const img = $('photoCurrentImg');
    if (img.getAttribute('src') !== item.image_url) img.src = item.image_url;
    $('photoCurrentLabel').textContent = PHOTO_TEXT.current;
  }
  $('photoNone').textContent = PHOTO_TEXT.noPhoto;
  $('photoNone').hidden = hasCurrent || hasCrop;
  $('photoCrop').hidden = !hasCrop;
  if (hasCrop) $('photoPreview').setAttribute('aria-label', PHOTO_TEXT.previewLabel);
  $('photoHint').textContent = hasCrop ? PHOTO_TEXT.previewHint : PHOTO_TEXT.hint;

  const another = $('photoAnother');
  another.hidden = !hasCrop;
  another.textContent = PHOTO_TEXT.chooseAnother;
  another.disabled = p.busy;
  const choose = $('photoChoose');
  choose.hidden = hasCrop;
  choose.textContent = PHOTO_TEXT.choose;
  choose.disabled = p.busy;
  const save = $('photoSave');
  save.hidden = !hasCrop;
  save.textContent = p.busy && p.action === 'save' ? PHOTO_TEXT.saving : PHOTO_TEXT.save;
  save.disabled = p.busy;
  const cancel = $('photoCancel');
  cancel.textContent = PHOTO_TEXT.cancel;
  cancel.disabled = p.busy;
  const remove = $('photoRemove');
  $('photoRemoveRow').hidden = hasCrop || !hasCurrent;
  remove.hidden = hasCrop || !hasCurrent;
  remove.textContent = PHOTO_TEXT.remove;
  remove.disabled = p.busy;
  const error = $('photoError');
  error.textContent = p.error || '';
  error.hidden = !p.error;
}

function openPhotoEditor(id) {
  if (!canEditPhotos()) return;
  const item = state.menu?.items.find((entry) => String(entry.id) === String(id));
  if (!item) return;
  releasePhotoSource();
  state.photo = {
    open: true,
    itemId: item.id,
    confirmRemove: false,
    busy: false,
    action: null,
    error: '',
    image: null,
    crop: null,
    release: null
  };
  $('photoFile').value = '';
  paintPhotoDialog();
  const dialog = $('photoDialog');
  if (typeof dialog.showModal === 'function') {
    if (!dialog.open) dialog.showModal();
  } else {
    dialog.hidden = false;
  }
  $('photoChoose').focus({ preventScroll: true });
}

function closePhotoEditor(force = false) {
  const p = state.photo;
  if (p.busy && !force) return;
  const dialog = $('photoDialog');
  if (dialog.open && typeof dialog.close === 'function') dialog.close();
  else dialog.hidden = true;
  p.open = false;
  p.busy = false;
  p.action = null;
  p.confirmRemove = false;
  p.error = '';
  releasePhotoSource();
}

function openPhotoPicker() {
  const p = state.photo;
  if (!p.open || p.busy) return;
  const input = $('photoFile');
  input.value = '';
  input.click();
}

async function choosePhotoFile(event) {
  const input = event.target;
  const file = input.files && input.files[0];
  input.value = '';
  const p = state.photo;
  if (!file || !p.open || p.busy) return;
  const itemId = p.itemId;
  p.error = '';
  p.busy = true;
  p.action = 'decode';
  paintPhotoDialog();
  let decoded = null;
  let attached = false;
  try {
    decoded = await decodePhotoFile(file);
    if (state.photo !== p || !p.open || p.itemId !== itemId) {
      decoded.release();
      decoded = null;
      return;
    }
    const crop = centerCrop43(decoded.width, decoded.height);
    if (!crop) throw new Error('empty image');
    drawPhotoCrop($('photoPreview'), decoded.image, crop, PHOTO_CARD.width, PHOTO_CARD.height);
    releasePhotoSource();
    p.image = decoded.image;
    p.crop = crop;
    p.release = decoded.release;
    decoded = null;
    attached = true;
  } catch {
    if (decoded) decoded.release();
    if (state.photo === p && p.open && p.itemId === itemId) p.error = PHOTO_TEXT.errorDecode;
  } finally {
    if (state.photo === p && p.open && p.itemId === itemId) {
      p.busy = false;
      p.action = null;
      paintPhotoDialog();
      if (attached) $('photoSave').focus({ preventScroll: true });
    }
  }
}

async function savePhoto() {
  const p = state.photo;
  if (!p.open || p.busy || !p.image || !p.crop) return;
  const item = photoItem();
  if (!item) return;
  const itemId = p.itemId;
  const name = state.i18n.pick(item.name);
  const image = p.image;
  const crop = p.crop;
  p.error = '';
  p.busy = true;
  p.action = 'save';
  paintPhotoDialog();
  try {
    const payload = await encodePhotoPair({ image, crop });
    if (state.photo !== p || !p.open) return;
    const result = await apiJson(`/api/menu/items/${encodeURIComponent(itemId)}`, {
      method: 'PATCH',
      body: JSON.stringify({
        photo: { card: payload.card, large: payload.large }
      })
    });
    item.image_url = result?.item?.image_url ?? null;
    if (state.photo !== p || !p.open) return;
    p.busy = false;
    p.action = null;
    closePhotoEditor(true);
    renderMenuList();
    toast(PHOTO_TEXT.saved.replace('{name}', name));
  } catch (err) {
    if (state.photo !== p || !p.open) return;
    p.busy = false;
    p.action = null;
    if (err?.status === 401) {
      closePhotoEditor(true);
      showLogin();
      return;
    }
    p.error = photoSaveError(err);
    paintPhotoDialog();
  }
}

function askRemovePhoto() {
  const p = state.photo;
  if (!p.open || p.busy || p.image) return;
  p.error = '';
  p.confirmRemove = true;
  paintPhotoDialog();
  $('photoRemoveKeep').focus({ preventScroll: true });
}

function cancelRemovePhoto() {
  const p = state.photo;
  if (!p.open || p.busy) return;
  p.confirmRemove = false;
  p.error = '';
  paintPhotoDialog();
  $('photoRemove').focus({ preventScroll: true });
}

async function removePhoto() {
  const p = state.photo;
  if (!p.open || p.busy || !p.confirmRemove) return;
  const item = photoItem();
  if (!item) return;
  const itemId = p.itemId;
  const name = state.i18n.pick(item.name);
  p.error = '';
  p.busy = true;
  p.action = 'remove';
  paintPhotoDialog();
  try {
    const result = await apiJson(`/api/menu/items/${encodeURIComponent(itemId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ photo: null })
    });
    item.image_url = result?.item?.image_url ?? null;
    if (state.photo !== p || !p.open) return;
    await refreshMenuItemImage(item);
    if (state.photo !== p || !p.open) return;
    p.busy = false;
    p.action = null;
    const scrollX = window.scrollX;
    const scrollY = window.scrollY;
    closePhotoEditor(true);
    renderMenuList();
    window.scrollTo(scrollX, scrollY);
    toast(PHOTO_TEXT.removed.replace('{name}', name));
  } catch (err) {
    if (state.photo !== p || !p.open) return;
    p.busy = false;
    p.action = null;
    if (err?.status === 401) {
      closePhotoEditor(true);
      showLogin();
      return;
    }
    p.error = photoSaveError(err);
    paintPhotoDialog();
  }
}

/* ------------------------------------------------------------------ history */

/*
 * History membership is by event (delivered_at IS NOT NULL), exactly as on the
 * standalone /staff/history page. The API carries no status filter, so the
 * All / Delivered toggle below is applied client-side over what the endpoint
 * returns. Cancelled is deliberately not added yet.
 */
function renderHistoryPanel() {
  const { i18n } = state;
  $('historyTitle').textContent = i18n.t('staff.historyTitle');
  $('hDateLabel').textContent = i18n.t('staff.historyFilterDate');
  $('hRefLabel').textContent = i18n.t('staff.historyFilterRef');
  $('hPlaceLabel').textContent = i18n.t(placeFilterKey());
  $('hStatusLabel').textContent = i18n.t('staff.historyFilterStatus');
  $('hClearBtn').textContent = i18n.t('staff.historyClear');
  $('hFindBtn').textContent = i18n.t('staff.historySearch');
  $('hEmpty').textContent = i18n.t('staff.historyEmpty');

  const head = (id, key) => { $(id).textContent = i18n.t(key); };
  head('hhRef', 'staff.historyFilterRef');
  head('hhWhen', 'staff.historyFilterDate');
  head('hhPlace', placeFilterKey());
  $('hhStaff').textContent = HISTORY_TEXT.staff;
  head('hhItems', 'guest.items');
  head('hhWait', 'staff.waiting');
  head('hhTotal', 'guest.total');
  head('hhStatus', 'staff.historyFilterStatus');

  $('historyDetailKicker').textContent = HISTORY_TEXT.details;
  $('historyDetailClose').setAttribute('aria-label', i18n.t('staff.close'));

  const filter = $('historyStatusFilter');
  filter.innerHTML = '';
  for (const [key, label, value] of [
    ['staff.historyFilterAll', i18n.t('staff.historyFilterAll'), 'all'],
    ['staff.historyFilterDelivered', i18n.t('staff.historyFilterDelivered'), 'delivered']
  ]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'hist__statusbtn';
    b.textContent = escapeHtml(label);
    b.setAttribute('aria-pressed', String(state.historyFilter === value));
    b.dataset.filter = value;
    b.addEventListener('click', () => {
      state.historyFilter = value;
      renderHistoryPanel();
      loadHistory();
    });
    filter.append(b);
  }
  renderHistoryRows();
}

function historyParams() {
  const p = new URLSearchParams();
  const date = $('hDate').value;
  const ref = $('hRef').value.trim();
  const place = $('hPlace').value.trim();
  if (date) p.set('date', date);
  if (ref) p.set('ref', ref);
  if (place) p.set('place', place);
  p.set('limit', '100');
  return p;
}

async function loadHistory() {
  try {
    const { orders } = await apiJson(`/api/history?${historyParams()}`);
    state.historyOrders = orders;
  } catch (err) {
    if (err.status === 401) {
      showLogin();
      return;
    }
    state.historyOrders = [];
    if (err.status === 403) toast(err.message, 'bad');
    renderHistoryRows();
    return;
  }
  renderHistoryRows();
}

function historyPlaceLabel(order) {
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

function historyNotRecorded(i18n) {
  const text = i18n.t('staff.notRecorded');
  return text ? text.charAt(0).toLocaleUpperCase(i18n.code) + text.slice(1) : text;
}

function historyStaffName(order) {
  return order.created_by_name || order.created_by || '';
}

function historyItemCountText(order, i18n) {
  const count = Number(order.item_count ?? 0);
  return `${count} ${i18n.t(count === 1 ? 'guest.item' : 'guest.items')}`;
}

function historyVoidStatusCell(order) {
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

function renderHistoryRows() {
  const { i18n } = state;
  let orders = state.historyOrders;
  if (state.historyFilter === 'delivered') {
    orders = orders.filter((o) => !!o.delivered_at && !o.voided_at);
  }

  const body = $('hRows');
  const summary = $('historySummary');

  const delivered = orders.filter((o) => !!o.delivered_at && !o.voided_at);
  const tookMs = delivered
    .map((o) => o.delivered_at && o.created_at
      ? new Date(o.delivered_at).getTime() - new Date(o.created_at).getTime()
      : null)
    .filter((t) => t != null && Number.isFinite(t));
  const average = tookMs.length ? tookMs.reduce((a, b) => a + b, 0) / tookMs.length : null;

  summary.hidden = false;
  $('historySummary').innerHTML =
    `<span class="hist__stat"><strong>${escapeHtml(delivered.length)}</strong> ${escapeHtml(i18n.t('staff.summaryDelivered'))}</span>` +
    `<span class="hist__stat"><strong>${escapeHtml(average === null ? historyNotRecorded(i18n) : Math.round(average / 60000) + ' min')}</strong> ${escapeHtml(i18n.t('staff.summaryAverage'))}</span>`;

  $('hEmpty').hidden = orders.length > 0;
  if (!orders.length) {
    body.innerHTML = '';
    $('hCount').textContent = '';
    $('hMore').hidden = true;
    closeHistoryDetail();
    return;
  }

  body.innerHTML = orders.map((o) => {
    const statusKey = `staff.${o.status}`;
    const waitValue = Number(o.wait_minutes) > 0
      ? elapsed(o.created_at, i18n.code, o.wait_minutes * 60000)
      : historyNotRecorded(i18n);
    const waitCell = Number(o.wait_minutes) > 0
      ? `<span class="hist__time">${escapeHtml(waitValue)}</span>`
      : `<span class="hist__none">${escapeHtml(waitValue)}</span>`;
    const dateText = historyEventDate(o) || historyNotRecorded(i18n);
    const clockText = historyEventClock(o, i18n);
    const staffName = historyStaffName(o);
    const selected = state.historySelected === o.id;
    /*
     * A receipt link is offered only where a receipt can exist (a staff-created
     * order) and only to the two roles the server lets read one.
     */
    const receipt = RECEIPT_ROLES.includes(state.staff?.role) && o.created_by
      ? ` <a class="hist__receipt" href="/staff/receipt?id=${encodeURIComponent(o.id)}"
           aria-label="${escapeHtml(HISTORY_TEXT.receiptFor.replace('{id}', o.id))}">${escapeHtml(HISTORY_TEXT.receipt)}</a>`
      : '';
    const statusHtml = o.voided_at
      ? historyVoidStatusCell(o)
      : `<span class="hist__status hist__status--${escapeHtml(o.status)}">${escapeHtml(i18n.t(statusKey))}</span>`;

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
        <span class="hist__place">${escapeHtml(historyPlaceLabel(o))}</span>
      </td>
      <td class="hist__cell hist__cell--staff" data-label="${escapeHtml(HISTORY_TEXT.staff)}">
        ${staffName
          ? `<span class="hist__staffname">${escapeHtml(staffName)}</span>`
          : `<span class="hist__none">${escapeHtml(historyNotRecorded(i18n))}</span>`}
      </td>
      <td class="hist__cell hist__cell--items" data-label="${escapeHtml(i18n.t('guest.items'))}">
        <span class="hist__itemcount">${escapeHtml(historyItemCountText(o, i18n))}</span>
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
  $('hCount').textContent = i18n
    .t('staff.historyCount')
    .replace('{shown}', String(shown))
    .replace('{total}', String(shown));
  const more = shown >= 100;
  $('hMore').hidden = !more;
  if (more) {
    $('hMore').textContent = i18n
      .t('staff.historyMore')
      .replace('{shown}', String(shown))
      .replace('{total}', `+100`);
  }

  syncHistoryDetail(orders);
}

/* ------------------------------------------------------- order detail panel */

function historyDetailHtml(o) {
  const { i18n } = state;
  const statusKey = `staff.${o.status}`;
  const staffName = historyStaffName(o);
  const dateText = historyEventDate(o) || historyNotRecorded(i18n);
  const deliveredText = o.delivered_at ? deliveredClock(o, i18n) : historyNotRecorded(i18n);
  const sentText = createdClock(o, i18n);
  const took = fulfilment(o, i18n);
  const tookText = took === null ? historyNotRecorded(i18n) : took;
  const waitText = Number(o.wait_minutes) > 0
    ? elapsed(o.created_at, i18n.code, o.wait_minutes * 60000)
    : historyNotRecorded(i18n);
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
          <div class="hist__detailrow"><dt>${escapeHtml(VOID_TEXT.voidedByLabel)}</dt><dd>${escapeHtml(o.voided_by_name || o.voided_by || historyNotRecorded(i18n))}</dd></div>
          <div class="hist__detailrow"><dt>${escapeHtml(VOID_TEXT.reason)}</dt><dd>${escapeHtml(o.void_reason || historyNotRecorded(i18n))}</dd></div>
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
      <div class="hist__detailrow"><dt>${escapeHtml(i18n.t(placeFilterKey()))}</dt><dd>${escapeHtml(historyPlaceLabel(o))}</dd></div>
      <div class="hist__detailrow"><dt>${escapeHtml(HISTORY_TEXT.staff)}</dt><dd>${escapeHtml(staffName || historyNotRecorded(i18n))}</dd></div>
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
  if (!state.historySelected) return;
  const order = orders.find((o) => o.id === state.historySelected);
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
  const orders = state.historyOrders.filter((o) =>
    state.historyFilter !== 'delivered' || (!!o.delivered_at && !o.voided_at)
  );
  const order = orders.find((o) => o.id === id);
  if (!order) return;
  state.historySelected = id;
  syncHistorySelection();
  paintHistoryDetail(order);
  const dialog = $('historyDetail');
  if (dialog && !dialog.open) {
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }
}

function closeHistoryDetail() {
  state.historySelected = null;
  const dialog = $('historyDetail');
  if (dialog?.open) {
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }
  syncHistorySelection();
}

function syncHistorySelection() {
  const body = $('hRows');
  if (!body?.querySelectorAll) return;
  for (const row of body.querySelectorAll('.hist__row')) {
    row.classList.toggle('hist__row--selected', row.dataset.orderId === state.historySelected);
  }
}

/* ----------------------------------------------------------- void dialog */

function voidOrderFor(id) {
  return state.orders.find((o) => o.id === id)
    ?? state.historyOrders.find((o) => o.id === id)
    ?? null;
}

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
  const order = voidOrderFor(id);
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
    await apiJson(`/api/orders/${encodeURIComponent(id)}/void`, {
      method: 'POST',
      body: JSON.stringify({ reason })
    });
  } catch (err) {
    state.voiding = false;
    paintVoidDialog();
    if (err.status === 401) {
      closeVoidDialog(true);
      showLogin();
      return;
    }
    showVoidError(err.message || VOID_TEXT.errorSave);
    return;
  }
  state.voiding = false;
  closeVoidDialog(true);
  toast(VOID_TEXT.done.replace('{id}', id));
  await refresh();
  if (state.historyLoaded) await loadHistory();
}

/* ------------------------------------------------------------------ codes panel */

/*
 * The QR destination and validation rules, kept from the original sheet.
 * cardTarget() is still the one builder for the public BASE/?t=TABLE_ID URL.
 * The returned reason is only used to choose a clear warning message; every
 * unusable address still produces no codes at all.
 */
function codesBaseInfo(config) {
  const raw = String(config?.qr?.baseUrl ?? '').trim();
  if (!raw) return { base: '', reason: 'missing' };
  let url;
  try { url = new URL(raw); } catch { return { base: '', reason: 'invalid' }; }
  if (!/^https?:$/.test(url.protocol)) return { base: '', reason: 'invalid' };
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const unusable = host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
    host === '::1' || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  if (unusable) return { base: '', reason: 'private' };
  return { base: url.origin, reason: '' };
}

/* Kept for callers/tests that only need the usable origin or an empty string. */
function codesBaseUrl(config) {
  return codesBaseInfo(config).base;
}

function codesTableKey(table) {
  return String(table?.id ?? '').trim();
}

function codesTables(config) {
  const list = config?.locations?.tables;
  if (!Array.isArray(list)) return [];
  return list.map((table) => ({
    id: codesTableKey(table),
    label: String(table?.label ?? table?.id ?? '').trim(),
    number: table?.number,
    seats: table?.seats,
    zone: table?.zone
  }));
}

function codesTableLabel(table) {
  const label = String(table?.label ?? '').trim();
  return label || codesTableKey(table);
}

function codesTableMeta(table) {
  const parts = [];
  const seats = Number(table?.seats);
  if (Number.isFinite(seats) && seats > 0) {
    parts.push(QR_TEXT.seats.replace('{count}', String(seats)));
  }
  const zone = String(table?.zone ?? '').trim();
  if (zone) parts.push(zone);
  return parts.join(' / ');
}

function codesTableTarget(base, table) {
  const id = codesTableKey(table);
  if (!id) return '';
  return cardTarget(base, { id, kind: 'table' });
}

function codesQrSrc(target, label) {
  return `/qr.svg?target=${encodeURIComponent(target)}&label=${encodeURIComponent(label)}`;
}

function codesDestText(target) {
  return String(target ?? '').replace(/^https?:\/\//, '');
}

/* A4 sheet packing: always six cards in reading order, last sheet may be short. */
function codesPaginate(tables, perPage = 6) {
  const size = Math.max(1, Math.floor(Number(perPage) || 6));
  const pages = [];
  for (let i = 0; i < tables.length; i += size) pages.push(tables.slice(i, i + size));
  return pages;
}

function codesSelectedTables(codes) {
  return (codes?.tables ?? []).filter((table) => {
    const id = codesTableKey(table);
    return id && codes.selected?.has(id);
  });
}

function codesSelectAll(codes) {
  codes.selected = new Set((codes.tables ?? []).map(codesTableKey).filter(Boolean));
  codes.page = 0;
}

function codesClearSelection(codes) {
  codes.selected = new Set();
  codes.page = 0;
}

function codesSetTableSelected(codes, id, selected) {
  const key = String(id ?? '').trim();
  if (!key) return;
  if (selected) codes.selected.add(key);
  else codes.selected.delete(key);
}

function codesPrintTables(codes, mode) {
  if (mode === 'all') {
    return (codes?.tables ?? []).filter((table) => codesTableKey(table));
  }
  return codesSelectedTables(codes);
}

function codesPageCount(codes) {
  return codesPaginate(codesSelectedTables(codes), 6).length;
}

function codesCardHtml(table, base, selected) {
  const id = codesTableKey(table);
  const label = codesTableLabel(table);
  const target = codesTableTarget(base, table);
  if (!id || !target) {
    return `<div class="codes__card codes__card--invalid">
      <span class="codes__name">${escapeHtml(label || QR_TEXT.missingId)}</span>
      <span class="codes__meta">${escapeHtml(QR_TEXT.missingId)}</span>
    </div>`;
  }
  const meta = codesTableMeta(table);
  const checkLabel = QR_TEXT.selectTable.replace('{name}', label).replace('{id}', id);
  return `<label class="codes__card${selected ? ' codes__card--selected' : ''}" data-table-id="${escapeHtml(id)}">
    <input class="codes__check" type="checkbox" data-table-id="${escapeHtml(id)}" aria-label="${escapeHtml(checkLabel)}"${selected ? ' checked' : ''}>
    <span class="codes__thumb">
      <img class="codes__qr" src="${codesQrSrc(target, label)}" alt="" width="132" height="132" decoding="sync">
      <span class="codes__qrerror" hidden>${escapeHtml(QR_TEXT.qrError)}</span>
    </span>
    <span class="codes__cardbody">
      <span class="codes__name">${escapeHtml(label)}</span>
      <span class="codes__id">${escapeHtml(id)}</span>
      ${meta ? `<span class="codes__meta">${escapeHtml(meta)}</span>` : ''}
      <span class="codes__dest">${escapeHtml(codesDestText(target))}</span>
    </span>
  </label>`;
}

function codesSheetHtml(chunk, base, config, pageIndex, pageCount) {
  const brandName = String(config?.brand?.name?.en ?? '').trim();
  const logo = renderLogo(config, { size: 20, tone: 'petrol' });
  const cards = chunk.map((table) => {
    const id = codesTableKey(table);
    const label = codesTableLabel(table);
    const target = codesTableTarget(base, table);
    if (!id || !target) return '';
    return `<article class="qrp__card" data-table-id="${escapeHtml(id)}" data-target="${escapeHtml(target)}">
      <header class="qrp__cardhead">
        <span class="qrp__tablename">${escapeHtml(label)}</span>
        <span class="qrp__id">${escapeHtml(id)}</span>
      </header>
      <img class="qrp__qr" src="${codesQrSrc(target, label)}" alt="" width="148" height="148" decoding="sync">
      <p class="qrp__url">${escapeHtml(target)}</p>
      <footer class="qrp__cardfoot">
        <span class="qrp__venue">${escapeHtml(brandName)}</span>
        <span class="qrp__scan">${escapeHtml(QR_TEXT.scanHint)}</span>
      </footer>
    </article>`;
  }).join('');
  const pageNo = pageIndex + 1;
  const pageLabel = QR_TEXT.pageLabel.replace('{page}', String(pageNo)).replace('{pages}', String(pageCount));
  return `<section class="qrp" data-page="${pageNo}" aria-label="${escapeHtml(pageLabel)}"${pageIndex === 0 ? '' : ' hidden'}>
    <header class="qrp__head">
      <span class="qrp__logo">${logo}</span>
      <span class="qrp__brandblock">
        <span class="qrp__brand">${escapeHtml(brandName)}</span>
        <span class="qrp__sheet">${escapeHtml(QR_TEXT.printSheetTitle)}</span>
      </span>
      <span class="qrp__pageno">${escapeHtml(QR_TEXT.pageOf.replace('{page}', String(pageNo)).replace('{pages}', String(pageCount)))}</span>
    </header>
    <div class="qrp__grid">${cards}</div>
  </section>`;
}

function paintCodesStatus(tone, message) {
  const status = $('codesStatus');
  const text = $('codesStatusText');
  if (!tone || !message) {
    status.hidden = true;
    delete status.dataset.tone;
    text.textContent = '';
    return;
  }
  status.hidden = false;
  status.dataset.tone = tone;
  text.textContent = message;
}

function paintCodesChrome() {
  const i18n = state.i18n;
  $('codesTitle').textContent = i18n.t('staff.qrCodes');
  $('codesListTitle').textContent = QR_TEXT.tableList;
  $('codesPreviewTitle').textContent = QR_TEXT.previewTitle;
  $('codesSelectAll').textContent = QR_TEXT.selectAll;
  $('codesDeselectAll').textContent = QR_TEXT.deselectAll;
  $('codesPrintBtn').textContent = QR_TEXT.printSelected;
  $('codesPrintAllBtn').textContent = QR_TEXT.printAll;
  $('codesClearPreview').textContent = QR_TEXT.clearPreview;
  $('codesPagePrev').textContent = QR_TEXT.pagePrev;
  $('codesPageNext').textContent = QR_TEXT.pageNext;
  $('codesPreviewEmpty').textContent = QR_TEXT.previewEmpty;
  $('codesPreviewMeta').textContent = '';
  $('codesSummary').textContent = '';
  $('codesBase').textContent = '';
  $('codesCount').textContent = '';
  $('codesPreviewEmpty').hidden = true;
}

function paintCodesWarning(reason) {
  let message;
  if (reason === 'missing') message = copyText('staff.noBaseUrl', QR_TEXT.missingBase);
  else if (reason === 'invalid') message = QR_TEXT.invalidBase;
  else message = QR_TEXT.privateBase;
  const warn = $('codesWarn');
  warn.textContent = message;
  warn.dataset.reason = reason;
  warn.hidden = false;
}

function syncCodesPager(pageCount) {
  const codes = state.codes;
  const pages = [...document.querySelectorAll('#codesPreviewPages .qrp')];
  pages.forEach((page, index) => {
    page.hidden = index !== codes.page;
  });
  $('codesPagePrev').disabled = codes.page <= 0;
  $('codesPageNext').disabled = codes.page >= pageCount - 1;
  $('codesPageLabel').textContent = QR_TEXT.pageOf
    .replace('{page}', String(codes.page + 1))
    .replace('{pages}', String(pageCount));
}

function renderCodesPreview() {
  const codes = state.codes;
  const selected = codesSelectedTables(codes);
  const pagesEl = $('codesPreviewPages');
  const emptyEl = $('codesPreviewEmpty');
  const pager = $('codesPager');
  if (!selected.length) {
    codes.page = 0;
    pagesEl.innerHTML = '';
    emptyEl.textContent = QR_TEXT.previewEmpty;
    emptyEl.hidden = false;
    pager.hidden = true;
    $('codesPreviewMeta').textContent = '';
    return;
  }
  const pages = codesPaginate(selected, 6);
  if (codes.page >= pages.length) codes.page = pages.length - 1;
  if (codes.page < 0) codes.page = 0;
  pagesEl.innerHTML = pages
    .map((chunk, index) => codesSheetHtml(chunk, codes.base, state.config, index, pages.length))
    .join('');
  emptyEl.hidden = true;
  emptyEl.textContent = '';
  pager.hidden = false;
  const meta = pages.length === 1 ? QR_TEXT.previewMetaOne : QR_TEXT.previewMeta;
  $('codesPreviewMeta').textContent = meta
    .replace('{count}', String(selected.length))
    .replace('{pages}', String(pages.length));
  syncCodesPager(pages.length);
}

function syncCodesSelection() {
  const codes = state.codes;
  const total = codes.tables.length;
  const selected = codesSelectedTables(codes);
  for (const card of document.querySelectorAll('#codesGrid .codes__card[data-table-id]')) {
    const on = codes.selected.has(card.dataset.tableId);
    card.classList.toggle('codes__card--selected', on);
    const check = card.querySelector('.codes__check');
    if (check) check.checked = on;
  }
  $('codesSummary').textContent = QR_TEXT.selectionSummary
    .replace('{selected}', String(selected.length))
    .replace('{total}', String(total));
  $('codesCount').textContent = total === 1
    ? QR_TEXT.tableCountOne
    : QR_TEXT.tableCount.replace('{count}', String(total));
  $('codesSelectAll').disabled = total === 0 || selected.length === total;
  $('codesDeselectAll').disabled = selected.length === 0;
  $('codesPrintBtn').disabled = selected.length === 0;
  $('codesPrintBtn').textContent = `${QR_TEXT.printSelected} (${selected.length})`;
  $('codesPrintAllBtn').disabled = total === 0;
  $('codesPrintAllBtn').textContent = `${QR_TEXT.printAll} (${total})`;
  $('codesClearPreview').disabled = selected.length === 0;
  $('codesClearPreview').textContent = QR_TEXT.clearPreview;
  renderCodesPreview();
}

function markCodesImageError(img) {
  img.classList.add('is-error');
  const card = img.closest('.codes__card');
  const fallback = card?.querySelector('.codes__qrerror');
  if (fallback) fallback.hidden = false;
  const sheetCard = img.closest('.qrp__card');
  if (sheetCard) sheetCard.classList.add('qrp__card--error');
}

function waitForCodesImages(root) {
  const images = root ? [...root.querySelectorAll('img')] : [];
  return Promise.all(images.map((img) => new Promise((resolve) => {
    if (img.complete) return resolve();
    img.addEventListener('load', resolve, { once: true });
    img.addEventListener('error', resolve, { once: true });
  })));
}

async function renderCodesPanel() {
  paintCodesChrome();
  $('codesWarn').hidden = true;
  $('codesWorkspace').hidden = true;
  $('codesGrid').innerHTML = '';
  $('codesPreviewPages').innerHTML = '';
  paintCodesStatus('loading', QR_TEXT.loading);
  /* Let the loading state paint before the QR work starts. */
  await new Promise((resolve) => setTimeout(resolve, 0));
  try {
    const info = codesBaseInfo(state.config);
    const tables = codesTables(state.config);
    state.codes = { status: 'loading', base: info.base, tables, selected: new Set(), page: 0 };
    if (info.reason) {
      state.codes.status = info.reason;
      paintCodesStatus('', '');
      paintCodesWarning(info.reason);
      return;
    }
    $('codesBase').textContent = info.base;
    if (!tables.length) {
      state.codes.status = 'empty';
      paintCodesStatus('empty', `${QR_TEXT.emptyTitle}. ${QR_TEXT.emptyHint}`);
      $('codesCount').textContent = QR_TEXT.tableCount.replace('{count}', '0');
      return;
    }
    state.codes.status = 'ready';
    codesSelectAll(state.codes);
    $('codesGrid').innerHTML = tables
      .map((table) => codesCardHtml(table, info.base, state.codes.selected.has(codesTableKey(table))))
      .join('');
    paintCodesStatus('', '');
    $('codesWorkspace').hidden = false;
    syncCodesSelection();
  } catch {
    state.codes.status = 'error';
    paintCodesStatus('error', QR_TEXT.loadError);
  }
}

async function printCodes(mode) {
  if (state.codes.status !== 'ready') return;
  const tables = codesPrintTables(state.codes, mode);
  if (!tables.length) return;
  if (mode === 'all') {
    codesSelectAll(state.codes);
    syncCodesSelection();
  }
  await waitForCodesImages($('codesPreviewPages'));
  window.print();
}

function wireCodesPanel() {
  const grid = $('codesGrid');
  if (!grid) return;
  grid.addEventListener('change', (event) => {
    const input = event.target.closest('input.codes__check');
    if (!input) return;
    codesSetTableSelected(state.codes, input.dataset.tableId, input.checked);
    syncCodesSelection();
  });
  const imageError = (event) => {
    if (event.target?.tagName === 'IMG') markCodesImageError(event.target);
  };
  grid.addEventListener('error', imageError, true);
  $('codesPreviewPages').addEventListener('error', imageError, true);
  $('codesSelectAll').addEventListener('click', () => {
    if (state.codes.status !== 'ready') return;
    codesSelectAll(state.codes);
    syncCodesSelection();
  });
  $('codesDeselectAll').addEventListener('click', () => {
    if (state.codes.status !== 'ready') return;
    codesClearSelection(state.codes);
    syncCodesSelection();
  });
  $('codesClearPreview').addEventListener('click', () => {
    if (state.codes.status !== 'ready') return;
    codesClearSelection(state.codes);
    syncCodesSelection();
  });
  $('codesPagePrev').addEventListener('click', () => {
    const pageCount = codesPageCount(state.codes);
    if (!pageCount) return;
    state.codes.page = Math.max(0, state.codes.page - 1);
    syncCodesPager(pageCount);
  });
  $('codesPageNext').addEventListener('click', () => {
    const pageCount = codesPageCount(state.codes);
    if (!pageCount) return;
    state.codes.page = Math.min(pageCount - 1, state.codes.page + 1);
    syncCodesPager(pageCount);
  });
  $('codesPrintBtn').addEventListener('click', () => printCodes('selected'));
  $('codesPrintAllBtn').addEventListener('click', () => printCodes('all'));
}

/* -------------------------------------------------------------- the chime */

/*
 * Sound on/off is a client preference kept in localStorage so it survives a
 * reload without a server round trip. It defaults to off and is enabled only by
 * a tap on the header speaker or the Profile switch. All reads/wraps are
 * try/catch so private mode or a blocked quota never breaks the board.
 */
const SOUND_KEY = 'gara.staffsound';

function soundLoad() {
  try {
    return localStorage.getItem(SOUND_KEY) === '1';
  } catch {
    return false;
  }
}

function soundSave(on) {
  try {
    localStorage.setItem(SOUND_KEY, on ? '1' : '0');
  } catch {
    /* silent: storage unavailable or quota full */
  }
}

/*
 * Synthesised, not loaded: three sine tones climbing a major chord, each with a
 * soft attack and a tail, at full gain. No audio file to fetch.
 */
function unlockAudio() {
  try {
    const Ctor = window.AudioContext ?? window.webkitAudioContext;
    if (!Ctor) return null;
    if (!state.audio) state.audio = new Ctor();
    if (state.audio.state === 'suspended') state.audio.resume();
    return state.audio;
  } catch {
    return null;
  }
}

function chime(index = 0) {
  const ctx = state.audio;
  if (!ctx) return;
  const at = ctx.currentTime + index * 0.35;
  for (const freq of [523.25, 784, 1046.5]) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const t = at;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(1, t + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.85);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.95);
  }
}

function soundBanner() {
  const banner = $('soundBanner');
  const note = $('soundBannerNote');
  const enable = $('soundEnable');
  if (!state.soundOn) {
    banner.hidden = true;
    return;
  }
  unlockAudio();
  const unlocked = state.audio && state.audio.state !== 'suspended';
  if (unlocked) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  note.textContent = state.i18n.t('staff.tapToEnableSound');
  enable.textContent = state.i18n.t('staff.enableSound');
}

function startSoundLoop() {
  if (state.soundTimer) return;
  state.soundTimer = setInterval(() => {
    if (!state.soundOn || state.tab !== 'orders') return;
    const due = state.orders.filter((o) => o.status === 'new' && !state.chimed.has(o.id));
    if (!due.length) return;
    for (const o of due) {
      state.chimed.add(o.id);
      chime();
    }
    if (navigator.vibrate) navigator.vibrate([200]);
  }, CHIME_REPEAT_MS);
}

function stopSoundLoop() {
  if (state.soundTimer) {
    clearInterval(state.soundTimer);
    state.soundTimer = null;
  }
}

/* Wake Lock: keep the screen awake while Orders is open and sound is on. */
async function requestWakeLock() {
  if (!state.soundOn || state.tab !== 'orders') return;
  try {
    if (!state.wakeLock) state.wakeLock = await navigator.wakeLock?.request('screen');
  } catch { /* wake lock not supported or denied */ }
}

async function releaseWakeLock() {
  try { await state.wakeLock?.release(); } catch { /* ignore */ }
  state.wakeLock = null;
}

function updateWakeLock() {
  if (state.soundOn && state.tab === 'orders') requestWakeLock();
  else releaseWakeLock();
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) releaseWakeLock();
  else updateWakeLock();
});

/* ------------------------------------------------------ profile & sign out */

function openProfile() {
  passwordReveal.reset();
  state.profileSection = state.forcedPassword ? 'security' : 'profile';
  $('profileSheet').hidden = false;
  $('profileBack').focus({ preventScroll: true });
  paintSwitches();
  paintProfile();
  soundBanner();
  if (state.staff?.role === 'manager' && !state.forcedPassword) loadStaffList();
}

function closeProfile() {
  passwordReveal.reset();
  $('profileSheet').hidden = true;
  $('profileBtn').focus({ preventScroll: true });
}

/* ------------------------------------------------------- password change */

function paintPasswordMessage(message, tone = 'ok') {
  const el = $('passwordMsg');
  el.textContent = message;
  el.dataset.tone = tone;
  el.hidden = !message;
}

async function changeOwnPassword(event) {
  event.preventDefault();
  const current = $('currentPassword').value;
  const next = $('newPassword').value;
  const again = $('confirmPassword').value;
  const btn = $('passwordBtn');
  if (next !== again) {
    paintPasswordMessage(copyText('staff.passwordMismatch', 'The new passwords do not match.'), 'bad');
    return;
  }
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  btn.textContent = PROFILE_TEXT.updating;
  paintPasswordMessage('');
  try {
    await apiJson('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword: current, newPassword: next })
    });
    $('passwordForm').reset();
    passwordReveal.reset();
    if (state.forcedPassword) {
      /*
       * The server has already issued the replacement session. A reload is the
       * simplest way to leave the restricted view and start the board with the
       * new cookie, and it cannot show the old session again.
       */
      location.reload();
      return;
    }
    paintPasswordMessage(
      copyText('staff.passwordChanged', 'Password changed. Other devices are signed out.'),
      'ok'
    );
  } catch (err) {
    const message = err.code === 'WRONG_PASSWORD'
      ? copyText('staff.currentPasswordWrong', 'Current password is incorrect.')
      : err.code === 'PASSWORD_TOO_SHORT'
        ? copyText('staff.passwordTooShort', 'Use at least 8 characters.')
        : err.message;
    paintPasswordMessage(message, 'bad');
  } finally {
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
    btn.textContent = copyText('staff.updatePassword', 'Update password');
  }
}

/* ------------------------------------------------------- staff controls */

function roleLabel(role) {
  if (!role) return 'No access';
  return ROLE_LABELS[role] ?? String(role);
}

function staffBadges(row, locked) {
  const bits = [];
  if (locked) bits.push(`<span class="badge badge--locked">${escapeHtml(copyText('staff.locked', 'Locked'))}</span>`);
  else bits.push(`<span class="badge badge--active">${escapeHtml(PROFILE_TEXT.active)}</span>`);
  if (row.mustChangePassword) {
    bits.push(`<span class="badge badge--temp">${escapeHtml(copyText('staff.mustChangePassword', 'Must change password'))}</span>`);
  }
  return `<span class="staffrow__badges">${bits.join('')}</span>`;
}

function renderStaffList(rows) {
  const list = $('staffList');
  list.removeAttribute('aria-busy');
  $('staffListErrorBox').hidden = true;
  list.innerHTML = '';
  if (!Array.isArray(rows) || rows.length === 0) {
    list.innerHTML = `<li class="stafflist__empty">${escapeHtml(copyText('staff.noStaff', 'No staff accounts.'))}</li>`;
    return;
  }
  const self = state.staff?.username;
  const unlockLabel = copyText('staff.unlock', 'Unlock');
  for (const row of rows) {
    const locked = row.lockedUntil && Date.parse(row.lockedUntil) > Date.now();
    const manageable = row.role === 'waiter' || row.role === 'kitchen';
    const displayName = row.name || row.username;
    const role = row.role ?? '';
    const roleKey = ROLE_LABELS[role] ? role : 'unknown';
    const extras = [];
    if (row.username === self) extras.push(`<span class="badge badge--you">${escapeHtml(PROFILE_TEXT.you)}</span>`);
    if (role === 'owner') extras.push(`<span class="badge badge--viewonly">${escapeHtml(PROFILE_TEXT.viewOnly)}</span>`);
    const li = document.createElement('li');
    li.className = 'staffrow';
    li.dataset.role = roleKey;
    li.innerHTML = `
      <span class="staffrow__who">
        <span class="staffrow__avatar" aria-hidden="true">${escapeHtml(profileInitial(displayName))}</span>
        <span class="staffrow__nametext">
          <span class="staffrow__name">${escapeHtml(displayName)}</span>
          <span class="staffrow__meta">${escapeHtml(row.username)}</span>
        </span>
      </span>
      <span class="staffrow__rolecell">
        <span class="staffrow__role rolebadge rolebadge--${roleKey}">${escapeHtml(roleLabel(role))}</span>
        ${extras.join('')}
      </span>
      <span class="staffrow__statuscell">${staffBadges(row, locked)}</span>
      <span class="staffrow__actions">${manageable ? `
        <button class="plate staffrow__reset" type="button" data-reset="${escapeHtml(row.username)}"
          aria-label="${escapeHtml(PROFILE_TEXT.resetFor.replace('{name}', displayName))}">${escapeHtml(PROFILE_TEXT.resetPassword)}</button>
        ${locked ? `<button class="plate plate--quiet staffrow__unlock" type="button" data-unlock="${escapeHtml(row.username)}"
          aria-label="${escapeHtml(PROFILE_TEXT.unlockFor.replace('{name}', displayName))}">${escapeHtml(unlockLabel)}</button>` : ''}` : ''}</span>
    `;
    list.append(li);
  }
}

function renderStaffLoading() {
  const list = $('staffList');
  $('staffListErrorBox').hidden = true;
  list.setAttribute('aria-busy', 'true');
  list.innerHTML = `<li class="stafflist__empty stafflist__empty--loading" role="status">${escapeHtml(PROFILE_TEXT.loadingStaff)}</li>`;
}

function renderStaffError() {
  const list = $('staffList');
  list.removeAttribute('aria-busy');
  list.innerHTML = '';
  $('staffListError').textContent = PROFILE_TEXT.loadStaffError;
  $('staffRetry').textContent = PROFILE_TEXT.retry;
  $('staffListErrorBox').hidden = false;
}

async function loadStaffList() {
  renderStaffLoading();
  try {
    const { staff } = await apiJson('/api/staff');
    state.staffRows = staff;
    renderStaffList(staff);
  } catch (err) {
    if (err.status === 401) {
      showLogin();
      return;
    }
    state.staffRows = [];
    renderStaffError();
  }
}

function openTempDialog(name, temporaryPassword, expiresAt) {
  $('tempTitle').textContent = copyText('staff.temporaryPassword', 'Temporary password');
  $('tempNote').textContent = copyText(
    'staff.temporaryPasswordNote',
    'Shown once. Give it to the person now: it works for 7 days and must be changed at first sign-in.'
  );
  $('tempFor').textContent = `${name} · ${copyText('staff.expires', 'Expires')} ${new Date(expiresAt).toLocaleString()}`;
  $('tempValue').textContent = temporaryPassword;
  $('tempCopy').textContent = copyText('staff.copy', 'Copy');
  $('tempClose').textContent = copyText('staff.close', 'Close');
  const dialog = $('tempDialog');
  if (typeof dialog.showModal === 'function') {
    dialog.showModal();
    /*
     * Close is focused, not Copy. The dialog's first control used to take focus,
     * so a stray Enter or Space that dismissed the reset confirmation could
     * activate Copy and leave the button reading "Copied" before anyone had
     * asked to copy anything.
     */
    $('tempClose').focus();
  } else {
    dialog.hidden = false;
  }
}

function closeTempDialog() {
  const dialog = $('tempDialog');
  if (dialog.open && dialog.close) dialog.close();
  else dialog.hidden = true;
  /* Closing is final: the password is not kept anywhere to be shown again. */
  $('tempValue').textContent = '';
  $('tempCopy').textContent = copyText('staff.copy', 'Copy');
}

async function copyTempPassword() {
  const text = $('tempValue').textContent;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    /* Clipboard API needs a secure context. Fall back to a selected textarea. */
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    try { document.execCommand('copy'); } catch { /* the text is still on screen */ }
    area.remove();
  }
  $('tempCopy').textContent = copyText('staff.copied', 'Copied');
}

async function resetStaffPassword(username) {
  const row = (state.staffRows ?? []).find((r) => r.username === username);
  const whom = row?.name ? `${row.name} (${username})` : username;
  const ok = window.confirm(copyText(
    'staff.resetConfirm',
    `Reset the password for ${whom}? Their current password stops working and every session is signed out.`
  ));
  if (!ok) return;
  try {
    const result = await apiJson(`/api/staff/${encodeURIComponent(username)}/reset-password`, { method: 'POST' });
    openTempDialog(result.name || username, result.temporaryPassword, result.expiresAt);
    await loadStaffList();
  } catch (err) {
    toast(err.message, 'bad');
  }
}

async function unlockStaff(username) {
  try {
    await apiJson(`/api/staff/${encodeURIComponent(username)}/unlock`, { method: 'POST' });
    toast(copyText('staff.unlocked', 'Account unlocked.'), 'ok');
    await loadStaffList();
  } catch (err) {
    toast(err.message, 'bad');
  }
}

async function doSignOut() {
  await apiJson('/api/auth/logout', { method: 'POST' }).catch(() => {});
  location.reload();
}

/* ------------------------------------------------------------------ composer */

/*
 * The composer is one sheet, opened from the Orders tab. It reads the same
 * /api/menu/stock list the Menu panel reads, but keeps its own copy and its own
 * cart: marking a dish finished must not disturb a draft somebody is building,
 * and closing the sheet keeps the draft until the next "New order".
 */

const composerLimit = () => {
  const configured = Number(state.config?.service?.noteCharacterLimit);
  return Number.isFinite(configured) && configured > 0 ? configured : 180;
};

function composerTables() {
  return state.config?.locations?.tables ?? [];
}

function composerItemName(item) {
  return state.i18n.pick(item.name);
}

function composerHaystack(item) {
  return `${Object.values(item.name ?? {}).join(' ')} ${String(item.price)} ${state.config?.currency?.symbol ?? ''}`.toLowerCase();
}

function composerItem(id) {
  return state.composer.menu?.items.find((item) => String(item.id) === String(id)) ?? null;
}

function composerFinished(item) {
  /*
   * Finished is the only floor state that blocks an order. Low is a warning the
   * dish is running out, so the waiter can still add it and the kitchen decides.
   * soldOut and available are kept as fallbacks for an older stock payload.
   */
  return item.stockState === 'finished' || !!item.soldOut || item.available === false;
}

function composerTotal() {
  let total = 0;
  for (const [id, quantity] of state.composer.cart) {
    const item = composerItem(id);
    if (item) total += Number(item.price) * quantity;
  }
  return total;
}

function composerTableLabel(table) {
  return table.label
    ?? `${state.i18n.t('guest.tableLabel')} ${table.number ?? table.id}`;
}

function composerPlaceName() {
  const c = state.composer;
  if (c.type === 'takeaway') return COMPOSER_TEXT.takeaway;
  const table = composerTables().find((entry) => String(entry.id) === String(c.table));
  return table ? composerTableLabel(table) : '';
}

function syncComposerPlace() {
  const c = state.composer;
  $('composerTypeTable').setAttribute('aria-pressed', String(c.type === 'table'));
  $('composerTypeTakeaway').setAttribute('aria-pressed', String(c.type === 'takeaway'));
  $('composerTableField').hidden = c.type !== 'table';
  const pick = $('composerTablePick');
  for (const button of pick.querySelectorAll('[data-table-id]')) {
    button.setAttribute('aria-pressed', String(button.dataset.tableId === String(c.table)));
  }
  const place = $('composerSummaryPlace');
  if (place) place.textContent = composerPlaceName();
}

function paintComposerChrome() {
  const tables = composerTables();
  $('composerTitle').textContent = COMPOSER_TEXT.title;
  $('composerClose').textContent = COMPOSER_TEXT.close;
  $('composerWhereTitle').textContent = COMPOSER_TEXT.whereTitle;
  $('composerTypeLabel').textContent = COMPOSER_TEXT.typeLabel;
  $('composerTypeTable').textContent = COMPOSER_TEXT.table;
  $('composerTypeTakeaway').textContent = COMPOSER_TEXT.takeaway;
  $('composerTableLabel').textContent = COMPOSER_TEXT.chooseTable;
  $('composerSearchLabel').textContent = COMPOSER_TEXT.searchLabel;
  $('composerSearch').placeholder = COMPOSER_TEXT.searchPlaceholder;
  $('composerMenuTitle').textContent = COMPOSER_TEXT.menuTitle;
  $('composerCategories').setAttribute('aria-label', COMPOSER_TEXT.categoryLabel);
  $('composerCartTitle').textContent = COMPOSER_TEXT.cartTitle;
  $('composerSummary').setAttribute('aria-label', COMPOSER_TEXT.summaryTitle);
  $('composerCartEmpty').textContent = COMPOSER_TEXT.cartEmpty;
  $('composerNoteLabel').textContent = COMPOSER_TEXT.noteLabel;
  $('composerNote').placeholder = COMPOSER_TEXT.notePlaceholder;
  $('composerReviewTitle').textContent = COMPOSER_TEXT.reviewTitle;
  $('composerReviewClose').textContent = COMPOSER_TEXT.reviewBack;
  $('composerTotalLabel').textContent = COMPOSER_TEXT.total;

  const pick = $('composerTablePick');
  pick.innerHTML = '';
  if (!tables.length) {
    const note = document.createElement('p');
    note.className = 'composer__notables';
    note.textContent = COMPOSER_TEXT.noTables;
    pick.append(note);
    $('composerTypeTable').disabled = true;
    state.composer.type = 'takeaway';
  } else {
    $('composerTypeTable').disabled = false;
    if (!tables.some((table) => String(table.id) === String(state.composer.table))) {
      state.composer.table = String(tables[0].id);
    }
    for (const table of tables) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'composer__table';
      button.dataset.tableId = String(table.id);
      button.textContent = composerTableLabel(table);
      pick.append(button);
    }
  }
  syncComposerPlace();
}

function setComposerReview(open) {
  const c = state.composer;
  if (!c.open) return;
  c.review = !!open;
  $('composer').classList.toggle('composer--review', c.review);
  $('composerReviewScrim').hidden = !c.review;
}

function openComposer() {
  if (!RECEIPT_ROLES.includes(state.staff?.role) || state.forcedPassword) return;
  const tables = composerTables();
  state.composer = {
    open: true,
    type: tables.length ? 'table' : 'takeaway',
    table: tables.length ? String(tables[0].id) : '',
    query: '',
    category: 'all',
    review: false,
    note: '',
    cart: new Map(),
    menu: null,
    loading: true,
    sending: false,
    error: ''
  };
  $('composerSearch').value = '';
  $('composerNote').value = '';
  $('composer').classList.remove('composer--review');
  $('composerReviewScrim').hidden = true;
  $('composer').hidden = false;
  paintComposerChrome();
  renderComposer();
  $('composerClose').focus({ preventScroll: true });
  loadComposerMenu();
}

function closeComposer() {
  if (state.composer.sending) return;
  state.composer.open = false;
  state.composer.review = false;
  $('composer').classList.remove('composer--review');
  $('composerReviewScrim').hidden = true;
  $('composer').hidden = true;
  $('newOrderBtn').focus({ preventScroll: true });
}

function setComposerType(type) {
  if (type === 'table' && !composerTables().length) return;
  state.composer.type = type;
  syncComposerPlace();
  renderComposer();
}

function openComposerReview() {
  const c = state.composer;
  if (!c.open || c.cart.size === 0 || c.sending) return;
  setComposerReview(true);
  $('composerReviewClose').focus({ preventScroll: true });
}

function closeComposerReview() {
  if (!state.composer.review) return;
  setComposerReview(false);
  $('composerReviewBtn').focus({ preventScroll: true });
}

function composerAdd(id, delta = 1) {
  const item = composerItem(id);
  if (!item) return;
  if (delta > 0 && composerFinished(item)) return;
  const key = String(id);
  const next = Math.max(0, Math.min(50, (state.composer.cart.get(key) ?? 0) + delta));
  if (next === 0) state.composer.cart.delete(key);
  else state.composer.cart.set(key, next);
  state.composer.error = '';
  renderComposer();
}

function composerDishHtml(item) {
  const name = composerItemName(item);
  const alt = state.i18n.secondaryOf(item.name);
  const finished = composerFinished(item);
  const low = !finished && item.stockState === 'low';
  const quantity = state.composer.cart.get(String(item.id)) ?? 0;
  const minusLabel = (quantity === 1 ? COMPOSER_TEXT.removeDish : COMPOSER_TEXT.removeOne)
    .replace('{name}', name);
  let action;
  if (finished) {
    action = `<span class="composer__finished">${escapeHtml(COMPOSER_TEXT.finished)}</span>
      <span class="composer__dishoff">${escapeHtml(COMPOSER_TEXT.unavailable)}</span>`;
  } else if (quantity) {
    action = `<span class="composer__dishstep">
      <button class="step" type="button" data-cart-minus="${escapeHtml(item.id)}"
        aria-label="${escapeHtml(minusLabel)}">−</button>
      <span class="count" aria-label="${escapeHtml(COMPOSER_TEXT.quantityLabel.replace('{name}', name))}">${quantity}</span>
      <button class="step" type="button" data-cart-plus="${escapeHtml(item.id)}"
        aria-label="${escapeHtml(COMPOSER_TEXT.addOne.replace('{name}', name))}">+</button>
    </span>`;
  } else {
    action = `<button class="composer__add" type="button" data-cart-plus="${escapeHtml(item.id)}"
      aria-label="${escapeHtml(COMPOSER_TEXT.addOne.replace('{name}', name))}">
      <span aria-hidden="true">+</span> ${escapeHtml(COMPOSER_TEXT.add)}
    </button>`;
  }
  return `<li class="composer__dish ${finished ? 'composer__dish--finished' : ''}${quantity ? ' composer__dish--in' : ''}" data-dish="${escapeHtml(item.id)}">
    <div class="composer__dishinfo">
      <span class="composer__dishname">${escapeHtml(name)}${
        alt ? `<span class="composer__dishalt" lang="${escapeHtml(state.i18n.secondaryLanguage)}">${escapeHtml(alt)}</span>` : ''
      }</span>
      <span class="composer__dishmeta">
        <span class="composer__dishprice">${escapeHtml(state.money(item.price))}</span>
        ${low ? `<span class="composer__low">${escapeHtml(COMPOSER_TEXT.runningLow)}</span>` : ''}
      </span>
    </div>
    <div class="composer__dishaction">${action}</div>
  </li>`;
}

function renderComposer() {
  const c = state.composer;
  if (!c.open) return;

  const query = c.query.trim().toLowerCase();
  let menuHtml;
  let categoriesHtml = '';
  if (c.loading) {
    menuHtml = `<p class="composer__none">${escapeHtml(COMPOSER_TEXT.loading)}</p>`;
  } else if (!c.menu) {
    menuHtml = `<p class="composer__none">${escapeHtml(c.error || COMPOSER_TEXT.errorLoad)}</p>`;
  } else {
    if (c.category !== 'all' && !c.menu.categories.some((cat) => String(cat.id) === String(c.category))) {
      c.category = 'all';
    }
    const chips = [
      { id: 'all', label: COMPOSER_TEXT.categoryAll },
      ...c.menu.categories.map((category) => ({ id: category.id, label: state.i18n.pick(category.name) }))
    ];
    categoriesHtml = chips
      .map((chip) => `<button class="composer__cat" type="button"
        data-composer-category="${escapeHtml(chip.id)}"
        aria-pressed="${String(String(chip.id) === String(c.category))}">${escapeHtml(chip.label)}</button>`)
      .join('');
    const sections = c.menu.categories
      .filter((category) => c.category === 'all' || String(category.id) === String(c.category))
      .map((category) => {
        const rows = c.menu.items.filter(
          (item) => String(item.category) === String(category.id)
            && (!query || composerHaystack(item).includes(query))
        );
        if (!rows.length) return '';
        return `<section class="composer__group">
          <h4 class="composer__groupname">${escapeHtml(state.i18n.pick(category.name))}</h4>
          <ul class="composer__dishes">${rows.map(composerDishHtml).join('')}</ul>
        </section>`;
      })
      .join('');
    menuHtml = sections || `<p class="composer__none">${escapeHtml(COMPOSER_TEXT.emptyMenu)}</p>`;
  }
  const categoryStrip = $('composerCategories');
  const categoryScroll = categoryStrip.scrollLeft;
  categoryStrip.innerHTML = categoriesHtml;
  if (categoryScroll) categoryStrip.scrollLeft = categoryScroll;
  $('composerMenu').innerHTML = menuHtml;

  const place = $('composerSummaryPlace');
  if (place) place.textContent = composerPlaceName();

  const lines = [...c.cart]
    .map(([id, quantity]) => {
      const item = composerItem(id);
      if (!item) return '';
      const name = composerItemName(item);
      const amount = state.money(Number(item.price) * quantity);
      const minusLabel = (quantity === 1 ? COMPOSER_TEXT.removeDish : COMPOSER_TEXT.removeOne)
        .replace('{name}', name);
      return `<li class="composer__line">
        <span class="composer__linename">${escapeHtml(name)}</span>
        <span class="composer__lineprice">${escapeHtml(amount)}</span>
        <span class="composer__steps">
          <button class="step" type="button" data-cart-minus="${escapeHtml(id)}"
            aria-label="${escapeHtml(minusLabel)}">−</button>
          <span class="count" aria-label="${escapeHtml(COMPOSER_TEXT.quantityLabel.replace('{name}', name))}">${quantity}</span>
          <button class="step" type="button" data-cart-plus="${escapeHtml(id)}"
            aria-label="${escapeHtml(COMPOSER_TEXT.addOne.replace('{name}', name))}">+</button>
        </span>
      </li>`;
    })
    .join('');
  $('composerCart').innerHTML = lines;
  $('composerCartEmpty').hidden = c.cart.size > 0;

  const limit = composerLimit();
  const noteLength = c.note.trim().length;
  const count = $('composerNoteCount');
  count.textContent = COMPOSER_TEXT.noteCount
    .replace('{count}', String(noteLength))
    .replace('{limit}', String(limit));
  count.dataset.tone = noteLength > limit ? 'bad' : '';

  const over = noteLength > limit;
  const message = c.error || (over ? COMPOSER_TEXT.noteTooLong.replace('{limit}', String(limit)) : '');
  $('composerError').textContent = message;
  $('composerError').hidden = !message;

  const total = composerTotal();
  $('composerTotal').textContent = state.money(total);
  const send = $('composerSend');
  send.textContent = c.sending ? COMPOSER_TEXT.sending : COMPOSER_TEXT.send;
  send.disabled = c.sending || c.cart.size === 0 || over;

  const itemCount = [...c.cart.values()].reduce((sum, quantity) => sum + quantity, 0);
  const barCount = $('composerBarCount');
  const barMeta = $('composerBarMeta');
  const reviewBtn = $('composerReviewBtn');
  if (itemCount > 0) {
    barCount.textContent = itemCount === 1
      ? COMPOSER_TEXT.itemOne
      : COMPOSER_TEXT.itemMany.replace('{count}', String(itemCount));
    barMeta.textContent = `${composerPlaceName()} · ${state.money(total)}`;
    reviewBtn.textContent = c.sending ? COMPOSER_TEXT.sending : COMPOSER_TEXT.reviewOrder;
    reviewBtn.disabled = c.sending;
  } else {
    barCount.textContent = COMPOSER_TEXT.noItems;
    barMeta.textContent = COMPOSER_TEXT.addToContinue;
    reviewBtn.textContent = COMPOSER_TEXT.addItemsToSend;
    reviewBtn.disabled = true;
  }
}

async function loadComposerMenu() {
  const c = state.composer;
  try {
    const body = await apiJson('/api/menu/stock');
    c.menu = { categories: body.categories, items: body.items };
    c.loading = false;
    if (c.error === COMPOSER_TEXT.errorLoad || c.error === COMPOSER_TEXT.errorStock) c.error = '';
  } catch (err) {
    c.loading = false;
    if (err.status === 401) {
      closeComposer();
      showLogin();
      return;
    }
    c.error = err.status === 403 ? COMPOSER_TEXT.errorStock : COMPOSER_TEXT.errorLoad;
  }
  renderComposer();
}

async function sendComposer() {
  const c = state.composer;
  if (c.sending) return;
  c.error = '';

  const items = [...c.cart].map(([id, quantity]) => ({ id: Number(id), quantity }));
  if (!items.length) {
    c.error = COMPOSER_TEXT.errorEmpty;
    renderComposer();
    return;
  }
  if (c.type === 'table' && !c.table) {
    c.error = COMPOSER_TEXT.errorTable;
    renderComposer();
    return;
  }
  const limit = composerLimit();
  const note = c.note.trim();
  if (note.length > limit) {
    c.error = COMPOSER_TEXT.noteTooLong.replace('{limit}', String(limit));
    renderComposer();
    return;
  }

  c.sending = true;
  renderComposer();
  try {
    const body = { type: c.type, items, note };
    if (c.type === 'table') body.location = c.table;
    const { order } = await apiJson('/api/staff/orders', {
      method: 'POST',
      body: JSON.stringify(body)
    });
    location.href = `/staff/receipt?id=${encodeURIComponent(order.id)}`;
  } catch (err) {
    c.sending = false;
    if (err.status === 401) {
      closeComposer();
      showLogin();
      return;
    }
    c.error = err.message || COMPOSER_TEXT.errorSend;
    renderComposer();
    /*
     * The menu the composer was holding was stale. The server named the dish it
     * refused; now re-read the stock list so that dish is disabled and labelled
     * Finished before the next attempt, rather than being refused twice.
     */
    if (err.code === 'SOLD_OUT' || err.code === 'UNAVAILABLE') loadComposerMenu();
  }
}

/* ---------------------------------------------------------------- wire */

function wire() {
  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('loginError');
    const btn = $('loginBtn');
    err.hidden = true;
    err.textContent = '';
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    btn.textContent = PROFILE_TEXT.signingIn;
    passwordReveal.reset();
    try {
      const { staff, allowedMoves } = await apiJson('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: $('username').value, password: $('password').value })
      });
      $('password').value = '';
      state.first = true;
      state.known.clear();
      enterApp(staff, allowedMoves);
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
   * The composer. One delegated listener handles the dish and cart steppers,
   * because both are rebuilt on every render and per-button listeners would be
   * re-attached dozens of times per keystroke.
   */
  $('newOrderBtn').addEventListener('click', openComposer);
  $('composerClose').addEventListener('click', closeComposer);
  $('composerTypeTable').addEventListener('click', () => setComposerType('table'));
  $('composerTypeTakeaway').addEventListener('click', () => setComposerType('takeaway'));
  $('composerReviewBtn').addEventListener('click', openComposerReview);
  $('composerReviewClose').addEventListener('click', closeComposerReview);
  $('composerReviewScrim').addEventListener('click', closeComposerReview);
  $('composerSearch').addEventListener('input', (e) => {
    state.composer.query = e.target.value;
    renderComposer();
  });
  $('composerNote').addEventListener('input', (e) => {
    state.composer.note = e.target.value;
    renderComposer();
  });
  $('composerSend').addEventListener('click', sendComposer);
  $('composer').addEventListener('click', (e) => {
    if (e.target === $('composer')) return closeComposer();
    const table = e.target.closest('[data-table-id]');
    if (table && table.closest('#composerTablePick')) {
      state.composer.table = table.dataset.tableId;
      syncComposerPlace();
      renderComposer();
      return;
    }
    const category = e.target.closest('[data-composer-category]');
    if (category) {
      state.composer.category = category.dataset.composerCategory;
      renderComposer();
      return;
    }
    const plus = e.target.closest('[data-cart-plus]');
    if (plus) return composerAdd(plus.dataset.cartPlus, 1);
    const minus = e.target.closest('[data-cart-minus]');
    if (minus) return composerAdd(minus.dataset.cartMinus, -1);
  });

  document.addEventListener('click', (e) => {
    const blankNew = e.target.closest('[data-new-order]');
    if (blankNew) return openComposer();
    const photo = e.target.closest('[data-photo]');
    if (photo) return openPhotoEditor(photo.dataset.photo);
    const price = e.target.closest('[data-price]');
    if (price) return openPriceEditor(price.dataset.price);
    const fwd = e.target.closest('[data-next]');
    if (fwd) return move(fwd.dataset.id, fwd.dataset.next);
    const back = e.target.closest('[data-back]');
    if (back) return move(back.dataset.id, back.dataset.back);
    const voidBtn = e.target.closest('[data-void]');
    if (voidBtn) return openVoidDialog(voidBtn.dataset.void);
  });

  $('priceForm').addEventListener('submit', submitPriceEntry);
  $('priceInput').addEventListener('input', updatePricePreview);
  $('priceCancel').addEventListener('click', () => closePriceEditor());
  $('priceBack').addEventListener('click', editPriceAgain);
  $('priceConfirmSave').addEventListener('click', savePrice);
  $('priceDialog').addEventListener('close', () => {
    state.price.open = false;
    state.price.saving = false;
  });
  $('priceDialog').addEventListener('cancel', (e) => {
    if (state.price.saving) e.preventDefault();
  });
  $('priceDialog').addEventListener('click', (e) => {
    if (e.target === $('priceDialog')) closePriceEditor();
  });

  $('photoChoose').addEventListener('click', openPhotoPicker);
  $('photoAnother').addEventListener('click', openPhotoPicker);
  $('photoFile').addEventListener('change', choosePhotoFile);
  $('photoCancel').addEventListener('click', () => closePhotoEditor());
  $('photoSave').addEventListener('click', savePhoto);
  $('photoRemove').addEventListener('click', askRemovePhoto);
  $('photoRemoveKeep').addEventListener('click', cancelRemovePhoto);
  $('photoRemoveConfirmBtn').addEventListener('click', removePhoto);
  $('photoDialog').addEventListener('close', () => {
    const p = state.photo;
    if (!p.open) return;
    p.open = false;
    p.busy = false;
    p.action = null;
    p.confirmRemove = false;
    p.error = '';
    releasePhotoSource();
  });
  $('photoDialog').addEventListener('cancel', (e) => {
    if (state.photo.busy) e.preventDefault();
  });
  $('photoDialog').addEventListener('click', (e) => {
    if (e.target === $('photoDialog')) closePhotoEditor();
  });
  $('photoCurrentImg').addEventListener('error', () => {
    $('photoCurrent').hidden = true;
    if (state.photo.open) $('photoNone').hidden = false;
  });

  /*
   * Availability is a change on the three-state select, not a click on a binary
   * switch. The handler reads the value the browser already moved, and
   * markAvailability() puts it back if the server refuses.
   */
  document.addEventListener('change', (e) => {
    const select = e.target.closest('[data-stock]');
    if (select) return markAvailability(select.dataset.stock, select.value);
  });

  /*
   * Tab navigation: one panel at a time, deep-linkable as #orders #menu #history #codes.
   */
  for (const tab of TABS) {
    $(`tab${tab[0].toUpperCase() + tab.slice(1)}`).addEventListener('click', () => selectTab(tab));
  }

  $('pauseSw').addEventListener('click', () => {
    setSetting('orderingPaused', $('pauseSw').getAttribute('aria-pressed') !== 'true');
  });
  $('resumeBtn').addEventListener('click', () => {
    setSetting('orderingPaused', false);
  });
  $('chimeSw').addEventListener('click', () => {
    toggleSound($('chimeSw').getAttribute('aria-pressed') !== 'true');
  });

  $('sheadSound').addEventListener('click', () => {
    const on = $('sheadSound').getAttribute('aria-pressed') !== 'true';
    $('sheadSound').setAttribute('aria-pressed', String(on));
    toggleSound(on);
  });

  $('profileBtn').addEventListener('click', openProfile);
  $('profileBack').addEventListener('click', closeProfile);
  $('profileSheet').addEventListener('click', (e) => {
    if (e.target === $('profileSheet')) closeProfile();
  });
  $('profileNav').addEventListener('click', (e) => {
    const button = e.target.closest('[data-profile-section]');
    if (!button || button.hidden) return;
    passwordReveal.reset();
    setProfileSection(button.dataset.profileSection);
  });
  $('passwordForm').addEventListener('submit', changeOwnPassword);

  /*
   * Staff controls are one list, so one delegated listener handles both actions.
   * The buttons are only rendered for waiter and kitchen rows, but the server
   * checks the role again - a hand-made request from a manager for the owner is
   * still refused.
   */
  $('staffList').addEventListener('click', (e) => {
    const reset = e.target.closest('[data-reset]');
    if (reset) return resetStaffPassword(reset.dataset.reset);
    const unlock = e.target.closest('[data-unlock]');
    if (unlock) return unlockStaff(unlock.dataset.unlock);
  });
  $('staffRetry').addEventListener('click', loadStaffList);

  $('tempCopy').addEventListener('click', copyTempPassword);
  $('tempClose').addEventListener('click', closeTempDialog);
  $('tempDialog').addEventListener('close', () => {
    $('tempValue').textContent = '';
    $('tempCopy').textContent = copyText('staff.copy', 'Copy');
  });
  $('tempDialog').addEventListener('click', (e) => {
    if (e.target === $('tempDialog')) closeTempDialog();
  });

  $('testSoundBtn').addEventListener('click', () => {
    unlockAudio();
    chime(0);
    soundBanner();
  });
  $('signOutBtn').addEventListener('click', () => {
    passwordReveal.reset();
    const d = $('signoutDialog');
    if (typeof d.showModal === 'function') {
      d.showModal();
      $('signoutStay').focus();
    } else {
      d.hidden = false;
    }
  });
  $('signoutStay').addEventListener('click', () => {
    const d = $('signoutDialog');
    if (d.close) d.close(); else d.hidden = true;
  });
  $('signoutGo').addEventListener('click', doSignOut);

  $('signoutDialog').addEventListener('click', (e) => {
    if (e.target === $('signoutDialog') && $('signoutDialog').open) $('signoutDialog').close();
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

  $('soundEnable').addEventListener('click', () => {
    unlockAudio();
    if (state.soundOn) chime(0);
    soundBanner();
  });

  /*
   * Audio needs a gesture: the first interaction anywhere on the page unlocks
   * it while sound is wanted, so a board where the chime is already on is not
   * silent for the whole service.
   */
  const unlockOnce = () => {
    if (state.soundOn) { unlockAudio(); soundBanner(); }
  };
  window.addEventListener('pointerdown', unlockOnce, { once: false });
  window.addEventListener('keydown', unlockOnce, { once: false });

  $('stockSearch').addEventListener('input', (e) => {
    state.stockQuery = e.target.value;
    renderMenuList();
  });

  $('menuCategory').addEventListener('change', (e) => {
    state.menuCategory = e.target.value || 'all';
    renderMenuList();
  });

  $('menuFilters').addEventListener('click', (e) => {
    const button = e.target.closest('[data-menu-filter]');
    if (!button) return;
    state.menuAvailability = button.dataset.menuFilter;
    renderMenuList();
  });

  $('menuList').addEventListener('click', (e) => {
    if (!e.target.closest('[data-menu-clear]')) return;
    clearMenuFilters();
  });

  $('offlineRetry').addEventListener('click', refresh);

  /* History filters. */
  $('historyFilters').addEventListener('submit', (e) => {
    e.preventDefault();
    loadHistory();
  });
  $('hClearBtn').addEventListener('click', () => {
    $('hDate').value = '';
    $('hRef').value = '';
    $('hPlace').value = '';
    loadHistory();
  });
  /* Selecting a row or its ticket opens the detail panel; links keep working. */
  $('hRows').addEventListener('click', (e) => {
    if (e.target.closest('a')) return;
    const row = e.target.closest('.hist__row');
    if (!row) return;
    const trigger = e.target.closest('[data-detail-id]');
    openHistoryDetail(trigger ? trigger.dataset.detailId : row.dataset.orderId);
  });
  const historyDetail = $('historyDetail');
  if (historyDetail) {
    $('historyDetailClose').addEventListener('click', closeHistoryDetail);
    historyDetail.addEventListener('click', (e) => {
      if (e.target === historyDetail) closeHistoryDetail();
    });
    historyDetail.addEventListener('close', () => {
      state.historySelected = null;
      syncHistorySelection();
    });
  }

  /* Table QR workspace: selection, preview paging and print actions. */
  wireCodesPanel();

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const temp = $('tempDialog');
      if (temp.open) {
        closeTempDialog();
        return;
      }
      if (!$('composer').hidden) {
        if (state.composer.review) closeComposerReview();
        else closeComposer();
        return;
      }
      if (!$('profileSheet').hidden) closeProfile();
      const d = $('signoutDialog');
      if (!d.hidden && d.close) d.close();
    }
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

const passwordReveal = initPasswordReveals();
window.addEventListener('pagehide', () => passwordReveal.reset());

boot();
