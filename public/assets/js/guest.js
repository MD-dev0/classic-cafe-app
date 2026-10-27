/* =============================================================================
   guest.js — one page: the menu is the landing page.

   A guest scans a code and is already looking at the menu. There is no welcome
   screen and no "open the menu" button, because a screen that has to be
   dismissed before the menu appears is a screen that can be lost, and a guest
   holding a phone in a restaurant will assume it is broken.

   The table or room number is never typed. It arrives in the link the QR code
   carries and is read here, once, at boot.

   What this file has to get right, in order of how often a guest touches it:
   scrolling, finding a dish, and changing a quantity. Everything else is
   secondary, which is why the search filters as you type rather than waiting
   for a submit, and why a quantity change re-renders one row instead of the
   whole menu.
   ========================================================================== */

import { applyTheme, renderLogo, escapeHtml } from './theme.js';
import { makeI18n, makeMoney } from './i18n.js';

const $ = (id) => document.getElementById(id);

/*
 * How long the back-to-top control stays after the last upward scroll. Long
 * enough to reach for after the thumb stops, short enough that it is gone before
 * it can cover a dish the guest has stopped to read.
 */
const TO_TOP_IDLE_MS = 2000;

/*
 * The last scroll direction. The control is shown only while the guest is moving
 * up, then withdrawn on the first downward movement or after the idle window.
 * Kept at module scope because renderOrderBar() and resize both need to re-check
 * it against a layout that has just changed.
 */
let topUp = false;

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

const state = {
  config: null,
  i18n: null,
  money: null,
  menu: null,
  location: null,
  unknown: null,      // 'table' or 'room' when a code matched nothing
  items: new Map(),      // menu_item_id -> qty
  catalogue: new Map(),  // menu_item_id -> item
  rows: new Map(),       // menu_item_id -> <li>
  hero: null,            // the featured item, or null when the menu has none to show
  query: '',
  section: null,         // the section the spy is currently on
  spy: false,            // whether the spy is listening
  /*
   * Whether the board has paused ordering. Held from the config the page booted
   * with, and re-read when the guest opens their order, because the pause is
   * turned on while they are reading the menu and the server refusing the order
   * is a poor way to find out.
   */
  orderingPaused: false
};

/* ------------------------------------------------------------------ boot */

const FETCH_TIMEOUT_MS = 10 * 1000;
/*
 * Backoff after a failed boot fetch: 2, 4, 8, 16, 30 seconds, then every 30
 * seconds until the server answers. The Retry button short-circuits the wait.
 */
const RETRY_BACKOFF_S = [2, 4, 8, 16, 30];
const RETRY_STEADY_S = 30;

/*
 * Fetch one path with a hard 10 second timeout. A timeout aborts the request
 * so a slow or dead server does not leave the boot hanging forever.
 */
async function fetchWithTimeout(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await api(path, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/*
 * The boot overlay shown while the server is not reachable. It carries the
 * "Waking up, one moment..." message and a Retry button that tries immediately
 * instead of waiting for the backoff. The strings are logged for review in
 * data/REVIEW-am.txt with an English fallback.
 */
let retryOverlay = null;
let retryGate = null;

function retryNow() {
  const gate = retryGate;
  if (gate) {
    retryGate = null;
    gate();
  }
}

function hideRetryOverlay() {
  if (retryOverlay) {
    retryOverlay.remove();
    retryOverlay = null;
  }
}

function showRetryOverlay() {
  if (retryOverlay) return;
  const wrap = document.createElement('div');
  wrap.className = 'retry';
  wrap.style = 'padding:40px 20px;text-align:center;font-family:system-ui';
  wrap.innerHTML =
    '<p id="retryMessage" style="margin:0 0 16px">Waking up, one moment…</p>' +
    '<button type="button" id="retryBtn">Retry</button>';
  wrap.querySelector('#retryBtn').addEventListener('click', retryNow);
  document.body.appendChild(wrap);
  retryOverlay = wrap;
}

/*
 * Fetch `path`, retrying on failure with an expanding backoff that settles at
 * every 30 seconds, and only returning when the server answers. A page reload
 * is never required: once the fetch succeeds, booting continues straight on.
 */
async function fetchWithRetry(path) {
  const backoff = [...RETRY_BACKOFF_S];
  let attempt = 0;
  for (;;) {
    try {
      const body = await fetchWithTimeout(path);
      hideRetryOverlay();
      return body;
    } catch {
      showRetryOverlay();
      const delayMs = (attempt < backoff.length ? backoff[attempt] : RETRY_STEADY_S) * 1000;
      attempt += 1;
      await new Promise((resolve) => {
        retryGate = resolve;
        setTimeout(() => {
          if (retryGate === resolve) {
            retryGate = null;
            resolve();
          }
        }, delayMs);
      });
    }
  }
}

async function boot() {
  state.config = await fetchWithRetry('/api/config');
  const config = state.config;
  applyTheme(config);
  state.i18n = makeI18n(config);
  state.money = makeMoney(config);
  state.orderingPaused = !!config.service?.orderingPaused;

  resolveLocationFromUrl();
  /*
   * A code that resolved to nothing stops here, before the menu is fetched.
   * Nothing below this line can put a table on the header, so building it would
   * only be thrown away.
   */
  if (state.unknown) {
    showUnknownLocation();
    return;
  }
  renderChrome();
  paintChrome();

  state.menu = await fetchWithRetry('/api/menu');
  state.catalogue = new Map(state.menu.items.map((i) => [i.id, i]));

  /*
   * The stored cart is read HERE and not one line earlier, and that position is
   * load-bearing. cartLines() resolves every id through state.catalogue, which
   * does not exist until the line above; restoring before it would silently drop
   * every line. It is also before renderMenu() so the restored quantities are in
   * place when the rows are first drawn, which means the order bar and the
   * steppers come up already correct and nothing has to be re-rendered twice.
   */
  restoreCart();

  renderMenu();
  renderRail();
  renderTiles();
  wire();
  measureTools();
  startSpy();
  renderOrderBar();
}

/**
 * Work out where this guest is sitting, from the link the code carried.
 *
 * Three outcomes, and they are genuinely different:
 *   - a code, and it matches a location  -> that location
 *   - no code at all                     -> the demo picker, if the venue allows one
 *   - a code, and it matches nothing      -> state.unknown
 *
 * The third one used to fall through to the same branch as the second, which
 * left a guest holding a menu they could never order from: the header had no
 * table, and every "send" came back refused. It now has its own page.
 */
function resolveLocationFromUrl() {
  const params = new URLSearchParams(location.search);
  // The server rewrites /t/T7 to /?t=T7, so both spellings are accepted.
  const raw = params.get('t') || params.get('room') || params.get('table');
  if (!raw) {
    state.location = config_demoPick();
    return;
  }
  const wanted = raw.toLowerCase();
  const all = [
    ...config_locations().tables.map((t) => ({ ...t, kind: 'table' })),
    ...config_locations().rooms.map((r) => ({ ...r, kind: 'room' }))
  ];
  state.location = all.find((l) => String(l.id).toLowerCase() === wanted) ?? null;
  if (state.location) state.location.kind = state.location.kind ?? (params.get('room') ? 'room' : 'table');
  // A code is a statement that a guest is somewhere specific. If it resolves to
  // nothing, it is a stale or foreign card, and the kind of place it claimed
  // decides which word the page uses.
  else state.unknown = params.get('room') ? 'room' : 'table';
}

/**
 * The page for a code that matches nothing.
 *
 * It renders the brand and the venue's address, in the guest's language, and
 * asks for a waiter. Deliberately not the menu: a menu whose order button is
 * guaranteed to fail is a worse experience than being told plainly that the
 * code is not ours.
 */
function showUnknownLocation() {
  const { config, i18n } = state;
  const room = state.unknown === 'room';

  $('app').hidden = true;
  $('lostMark').innerHTML = renderLogo(config, { size: 40, tone: 'brassLight' });
  $('lostTitle').textContent = i18n.t(room ? 'guest.locationUnknownRoomTitle' : 'guest.locationUnknownTitle');
  $('lostBody').textContent = i18n.t('guest.locationUnknownBody');
  $('lostAddress').textContent = [config.brand.address?.[i18n.code] ?? config.brand.address?.en, config.brand.phone]
    .filter(Boolean)
    .join(' | ');

  /*
   * The language switcher still works here. It is the one control on the page,
   * and a guest who cannot read the message is the guest most likely to be
   * holding a card printed before the venue changed its mind.
   */
  const bar = $('lostLangbar');
  bar.className = 'langbar lost__langs';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', i18n.t('staff.title')); // a stable, non-empty name for the group
  bar.innerHTML = '';
  for (const lang of i18n.languages) {
    const b = document.createElement('button');
    b.type = 'button';
    b.lang = lang.code;
    b.textContent = lang.label;
    b.title = lang.name;
    b.setAttribute('aria-pressed', String(lang.code === i18n.current));
    b.addEventListener('click', () => i18n.set(lang.code));
    bar.append(b);
  }

  const repaint = () => {
    $('lostTitle').textContent = i18n.t(room ? 'guest.locationUnknownRoomTitle' : 'guest.locationUnknownTitle');
    $('lostBody').textContent = i18n.t('guest.locationUnknownBody');
    $('lostAddress').textContent = [
      config.brand.address?.[i18n.code] ?? config.brand.address?.en,
      config.brand.phone
    ].filter(Boolean).join(' | ');
    for (const b of bar.children) b.setAttribute('aria-pressed', String(b.lang === i18n.current));
  };
  i18n.onChange(repaint);
  repaint();

  $('lost').hidden = false;
}

const config_locations = () => state.config?.locations ?? { tables: [], rooms: [] };

/* Pitching on a laptop, with no QR code in your hand: config.demo allows a
   picker. Turn it off before this goes near a real guest. */
function config_demoPick() {
  if (!state.config?.demo?.allowUnscannedDemo) return null;
  return { id: null, kind: 'table', label: '', isDemo: true };
}

/* ---------------------------------------------------------------- chrome */

/**
 * "Table 7", composed from the language-aware type word and the display number.
 *
 * The `id` is the internal key the QR link carries (T7, 201) and is deliberately
 * ugly; `number` is what a guest should read. Never show the id.
 */
function locationLabel(loc) {
  if (!loc || loc.isDemo) return '';
  const key = loc.kind === 'room' ? 'guest.roomLabel' : 'guest.tableLabel';
  return `${state.i18n.t(key)} ${loc.number ?? loc.id}`;
}

function renderChrome() {
  const { config, i18n } = state;
  $('brandMark').innerHTML = renderLogo(config, { size: 22 });
  $('brandName').textContent = config.brand.name.en;

  const bar = $('langbar');
  bar.innerHTML = '';
  for (const lang of i18n.languages) {
    const b = document.createElement('button');
    b.type = 'button';
    b.lang = lang.code;
    b.textContent = lang.label;
    b.title = lang.name;
    b.setAttribute('aria-pressed', String(lang.code === i18n.current));
    b.addEventListener('click', () => i18n.set(lang.code));
    bar.append(b);
  }

  i18n.onChange(() => {
    for (const b of bar.children) b.setAttribute('aria-pressed', String(b.lang === i18n.current));
    paintChrome();
    // The rail and every dish name carry the chosen language, so all of it is
    // rebuilt. The search query stays: a guest who typed "kitfo" and switched to
    // Amharic should not lose their search.
    renderRail();
    renderTiles();
    renderMenu();
    applySearch();
    if (!$('review').hidden) renderReview();
    // And an open dish sheet, which is holding one dish's words in the language
    // the guest has just changed away from. Rebuilding the menu underneath it is
    // harmless: the sheet is drawn from the catalogue, which a language change
    // does not touch.
    const open = dishSheetItem();
    if (open) renderDishSheet(open);
    updateToTop();
  });
}

function paintChrome() {
  const { i18n, config } = state;
  const loc = state.location;

  /*
   * The demonstration warning, in the menu header. It is driven by the server's
   * DEMO_MODE=1 rather than by the file, so a venue cannot leave the warning on
   * by accident after the demo credential is removed, and a demonstration host
   * cannot forget it. Exactly the same sentence is repeated on the confirmation.
   */
  $('demoNote').hidden = !config.demoMode;
  $('demoNote').textContent = config.demoMode ? i18n.t('guest.demoOrderNote') : '';

  $('searchLabel').textContent = i18n.t('guest.search');
  $('search').placeholder = i18n.t('guest.search');
  $('searchClear').setAttribute('aria-label', i18n.t('guest.clearSearch'));
  $('railPrev').setAttribute('aria-label', i18n.t('guest.prevSection'));
  $('railNext').setAttribute('aria-label', i18n.t('guest.nextSection'));
  $('railAll').textContent = i18n.t('guest.allSections');
  $('sectionsTitle').textContent = i18n.t('guest.allSections');
  $('sectionsBackLabel').textContent = i18n.t('guest.backToMenu');
  // The dish sheet's X closes onto the menu, which is the same place the other
  // two sheets' back controls go, so it takes the same name rather than
  // inventing a fourth string for a control that already has one.
  $('dishCloseLabel').textContent = i18n.t('guest.backToMenu');
  $('nothing').textContent = i18n.t('guest.nothingFound');

  const showWhere = loc && !loc.isDemo;
  $('whereLabel').textContent = showWhere ? i18n.t('guest.whereLabel') : '';
  $('whereName').textContent = showWhere ? locationLabel(loc) : '';

  if (!showWhere) {
    const demo = showDemoPicker();
    if (demo) $('welcome').append(demo);
  }
}

/* For a pitch, and only when config.demo.allowUnscannedDemo is on. */
function showDemoPicker() {
  const wrap = document.createElement('div');
  wrap.className = 'demo';
  const { tables, rooms } = config_locations();
  const group = (title, list, kind) => `
    <p class="demo__group">${escapeHtml(title)}</p>
    <div class="demo__list">
      ${list.map((l) => `<button type="button" class="add" data-demo="${escapeHtml(l.id)}" data-kind="${kind}">${escapeHtml(l.label)}</button>`).join('')}
    </div>`;

  /*
   * The two headings come from config rather than being written here. They were
   * inline literals, so the Amharic was one edit away from degrading into "?"
   * characters and nothing would have noticed: a data file is where these words
   * belong, and lint-data.js checks all four languages of them.
   */
  wrap.innerHTML =
    `<p class="demo__note">${escapeHtml(state.i18n.t('guest.pickOne'))}</p>` +
    group(state.i18n.t('guest.tablesLabel'), tables, 'table') +
    group(state.i18n.t('guest.roomsLabel'), rooms, 'room');

  wrap.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-demo]');
    if (!btn) return;
    const url = new URL(location.href);
    if (btn.dataset.kind === 'room') {
      url.searchParams.set('room', btn.dataset.demo);
      url.searchParams.delete('t');
    } else {
      url.searchParams.set('t', btn.dataset.demo);
      url.searchParams.delete('room');
    }
    location.href = url.toString();
  });

  return wrap;
}

/* ================================================================== menu */

/*
 * Every section, in order, in one document. Not one section at a time: a guest
 * scrolling a printed menu can see the whole thing, and hiding fifteen of the
 * seventeen sections behind tabs means a dish they want is only findable if they
 * happen to guess which tab it is under.
 */
function renderMenu() {
  const { menu, i18n } = state;
  const altLang = i18n.secondaryLanguage;

  $('menu').innerHTML = renderHeroHtml() + menu.categories
    .map((cat) => {
      const items = menu.items.filter((i) => i.category === cat.id);
      if (!items.length) return '';
      const alt = i18n.secondaryOf(cat.name);
      return `<section class="section" id="sec-${escapeHtml(cat.id)}" data-section="${escapeHtml(cat.id)}">
        <div class="section__head">
          <h2 class="section__name">${escapeHtml(i18n.pick(cat.name))}</h2>
          ${alt ? `<span class="section__alt" lang="${altLang}">${escapeHtml(alt)}</span>` : ''}
          <span class="section__tally" data-tally></span>
        </div>
        <ul class="dishes">${items.map((item, n) => dishRow(item, items.length % 2 === 1 && n === items.length - 1)).join('')}</ul>
      </section>`;
    })
    .join('') + menuFootHtml();

  renderSectionsList();

  state.rows.clear();
  for (const li of $('menu').querySelectorAll('li.dish')) {
    state.rows.set(Number(li.dataset.item), li);
  }

  // Once, here, so the whole menu is laid out before it is ever seen. After a
  // search it is layoutSection() that does it again, one section at a time.
  for (const section of $('menu').querySelectorAll('.section')) layoutSection(section);
}

/**
 * Make the last card of a section span both columns whenever the section would
 * otherwise end in a hole.
 *
 * The grid is two columns at every width - that is the one layout rule this page
 * does not bend - so an odd number of dishes leaves the second cell of the last
 * row empty. An empty cell is not a neutral thing at the end of a list: it reads
 * as a dish that failed to arrive. So the last card takes both columns and turns
 * sideways, photograph left and words right, which is also the shape a card wants
 * when its name is long enough to need the room.
 *
 * It is decided from the cards that are VISIBLE, not from the cards that exist,
 * and that is why this is a function and not a class written once at build time.
 * A search that turns five dishes into three has just moved the odd one out, and
 * a card that was laid out at boot has no way of knowing that - so applySearch()
 * calls this again for every section it touches. A section with no results is
 * hidden outright and is never left with a wide card standing alone.
 */
function layoutSection(section) {
  const shown = [...section.querySelectorAll('li.dish')].filter((li) => !li.hidden);
  const last = shown[shown.length - 1];
  for (const li of shown) li.classList.toggle('dish--wide', li === last && shown.length % 2 === 1);
}

/* ---------------------------------------------------------- featured hero */

/*
 * The one dish the kitchen has marked to be promoted, as a full-width card above
 * everything else on the page.
 *
 * Two conditions, and both have to hold before anything is drawn.
 *
 * There has to be a featured dish. A menu that marks none is a perfectly good
 * menu: `featured` is optional, false by default, and the field being on no item
 * at all is not a gap in the page, it is the normal case.
 *
 * And that dish has to have a photograph. This card IS a photograph - a big one,
 * with the name and the price under it. There is nothing to promote it with if
 * the photograph is missing, and drawing it anyway would mean a full-width panel
 * of the page's tint with a dish name in it. The placeholder panel below is for
 * the grid, where it is one card among many and all of them are the same size;
 * it is not a thing to build a hero out of.
 *
 * So featuredItem() answers null for either reason and the hero is simply not in
 * the document. Nothing is reserved, nothing collapses, and a venue that does not
 * use the field pays for it with zero pixels.
 */
function featuredItem() {
  const items = state.menu?.items ?? [];
  const hero = items.find((i) => i.featured === true);
  return hero && hero.image_url ? hero : null;
}

/*
 * The large photograph for the hero and the dish sheet, derived from the card
 * photograph the API returns. Both files sit beside each other under /assets/
 * and are immutable for a year: shiro-v3.webp (the card, 480x360) and
 * shiro-v3-lg.webp (the hero / sheet, 1024x768) share the version marker, so the
 * large URL is the card URL with "-lg" inserted before ".webp".
 *
 * The large file is optional: when it is missing - an older deploy, or a dish
 * whose only photograph is the card size - the card photograph is the fallback,
 * so a hero or sheet never leaves a hole where a picture should be.
 */
function largeImageUrl(item) {
  const small = item.image_url;
  if (!small) return null;
  return small.replace(/\.webp$/, '-lg.webp');
}

function renderHeroHtml() {
  const item = featuredItem();
  state.hero = item;
  if (!item) return '';

  const { i18n } = state;
  const altLang = i18n.secondaryLanguage;
  const alt = i18n.secondaryOf(item.name);
  const desc = i18n.pick(item.description);

  return `<article class="hero" id="hero" data-item="${item.id}">
    <div class="hero__frame">
      ${heroFigure(item)}
      <div class="hero__action">${heroActionHtml(item)}</div>
    </div>
    <div class="hero__body">
      <h2 class="hero__name">${openableName(item)}</h2>
      ${alt ? `<span class="hero__alt" lang="${altLang}">${escapeHtml(alt)}</span>` : ''}
      ${desc ? `<p class="hero__desc">${escapeHtml(desc)}</p>` : ''}
    </div>
    <span class="price hero__price">${priceLabel(item.price)}</span>
  </article>`;
}

/*
 * The hero's photograph: the large file first, with the card photograph as the
 * fallback when the large file is missing. Markup mirrors itemFigure() - which
 * scripts/e2e.js lifts verbatim - but targets .hero__figure and names the card
 * photograph in data-fallback so onBadImage() can fall back instead of hiding
 * the hero outright.
 */
function heroFigure(item) {
  const small = item.image_url;
  const large = largeImageUrl(item);
  if (!large && !small) return '';
  const src = large ?? small;
  const fb = large ? ` data-fallback="${escapeHtml(small)}"` : '';
  return `<figure class="hero__figure">
    <img src="${escapeHtml(src)}" alt="" loading="lazy" decoding="async"${fb}>
  </figure>`;
}

/**
 * The hero's control.
 *
 * The same control the card grid draws for the same dish, so a guest who taps
 * "+" on the hero and then finds the dish again in its own section sees the
 * stepper it just became rather than a second, disagreeing number.
 */
function heroActionHtml(item, i18n = state.i18n) {
  return item.available
    ? actionHtml(item, i18n)
    : `<span class="tag tag--out">${escapeHtml(i18n.t('guest.soldOut'))}</span>`;
}

/**
 * The phone number to print in the footer, or '' when there is not one.
 *
 * Two ways there is not one, and the second is the one that mattered.
 *
 * An empty brand.phone is obvious: a venue with no number has no number. The
 * placeholder is not. data/config.json ships "+251 000 000 000" so the field is
 * filled and a linter can check its shape, and the footer printed it - so a guest
 * scanning a code at a real venue was invited to ring a number made of zeroes.
 *
 * Printing a placeholder is worse than printing nothing. A missing number is an
 * absence a guest reads as "they did not publish one"; a made-up one is a claim,
 * and it is the claim a guest acts on when they want to check an order.
 *
 * The value is compared, not pattern-matched, so this cannot quietly start
 * swallowing a real number: only that exact placeholder is dropped, and a venue
 * that has replaced it prints its own.
 *
 * The DEMO note is NOT affected by any of this. It is the line that says this is
 * not a live venue, it comes from copy, and it stays whatever the phone says.
 */
const PHONE_PLACEHOLDERS = new Set(['+251 000 000 000']);

function printablePhone(phone) {
  const value = String(phone ?? '').trim();
  return !value || PHONE_PLACEHOLDERS.has(value) ? '' : value;
}

function menuFootHtml() {
  const { i18n, config } = state;
  const address = i18n.pick(config.brand.address);
  const hours = i18n.pick(config.brand.hours);
  const phone = printablePhone(config.brand.phone);
  const demo = i18n.t('guest.demoNote');
  return `<footer class="menufoot">
    <hr class="rule--marked">
    <p class="menufoot__name">${escapeHtml(config.brand.name.en)}</p>
    ${address ? `<p class="menufoot__line">${escapeHtml(address)}</p>` : ''}
    ${hours ? `<p class="menufoot__line">${escapeHtml(hours)}</p>` : ''}
    ${phone ? `<p class="menufoot__line">${escapeHtml(phone)}</p>` : ''}
    ${demo ? `<p class="menufoot__demo">${escapeHtml(demo)}</p>` : ''}
  </footer>`;
}

/*
 * A dish image is either a real photograph or it is not there, and the
 * placeholder panel that stands in for the photograph is NOT one of those
 * cases - it is a deliberate part of the card's frame, drawn by every dish and
 * shown only when there is no photograph inside it. See dishFrame() below.
 *
 * itemFigure() itself is unchanged and must stay so: dropBrokenPhoto() and this
 * function are a pair, and scripts/e2e.js lifts both verbatim out of the served
 * file and runs them against a stub DOM. The photograph either is in the card or
 * is not; what fills the frame without one is the card's business.
 */
function itemFigure(item) {
  if (!item.image_url) return '';
  return `<figure class="dish__figure">
    <img src="${escapeHtml(item.image_url)}" alt="" loading="lazy" decoding="async">
  </figure>`;
}

/*
 * A fork and a knife, drawn rather than typed.
 *
 * For the same reason the search glass and the rail chevrons are drawn: a
 * character like U+1F374 renders differently on every device, and this is one
 * element and no request. Decorative and hidden from assistive tech, because the
 * dish name is right underneath it.
 *
 * It is never a stand-in for a photograph of this venue's food. It is the quiet
 * mark on an empty frame that says "no photograph here", and it is the same size
 * on every such card - which is the whole point of the frame being a fixed 4:3
 * box rather than however much space the text below happened to need.
 */
const NO_PHOTO_MARK = `<svg class="dish__nophoto" viewBox="0 0 24 24" width="34" height="34" fill="none"
     stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"
     aria-hidden="true" focusable="false">
  <path d="M4.8 3v6.2"></path>
  <path d="M7.6 3v6.2"></path>
  <path d="M10.4 3v6.2"></path>
  <path d="M4.8 9.2a2.8 2.8 0 0 0 5.6 0"></path>
  <path d="M7.6 12v9"></path>
  <path d="M14.4 21v-6.4"></path>
  <path d="M14.4 14.6c0-5.2 1.6-9.2 5.2-11.6v11.6z"></path>
</svg>`;

/**
 * The photograph frame every card has, whether or not this dish has a photograph.
 *
 * The frame is unconditional and 4:3 on every card at every width, so a row of
 * cards is one row of boxes and a guest scrolling down never sees the layout
 * jump. Inside it there is either the venue's own photograph - itemFigure()'s
 * job - or the fork-and-knife mark. Those are the only two things that ever go
 * there.
 *
 * The two are kept apart rather than merged on purpose. A photograph that fails
 * at runtime is handled by dropBrokenPhoto(), which takes the figure out and
 * takes `dish--photo` off the card with it; .dish--photo is what hides the mark,
 * so the same event that removes a broken photograph puts the mark back. One
 * delegated error listener therefore covers all three cases - no photograph, a
 * photograph that fails, and a card whose photograph loaded - without any of
 * them being a special case in the markup.
 */
function dishFrame(item, action) {
  return `<div class="dish__frame">
    ${NO_PHOTO_MARK}
    ${itemFigure(item)}
    <div class="dish__action">${action}</div>
  </div>`;
}

/*
 * A photograph that will not load, undone rather than papered over.
 *
 * lint-data refuses a photo path with no file behind it, but that is a check on
 * the data at the moment it is linted. Afterwards the file can be deleted, a
 * cache can already hold a year of the wrong bytes, a phone can refuse to decode
 * a webp no desktop ever opened - and then a card is carrying a frame with
 * nothing in it.
 *
 * So the failed figure is taken out, and the class that said "this card has a
 * photograph" is taken out with it. That second half is what keeps the two
 * functions a pair: dropBrokenPhoto() removes `dish--photo`, and `dish--photo`
 * is what hides the fork-and-knife mark in .dishFrame(). So the same event that
 * takes out a broken photograph puts the placeholder panel back, and the card
 * lands on exactly the DOM a dish with no photograph has - same markup, same
 * frame, same 4:3 box, nothing reserved and nothing shifted.
 *
 * The frame itself is never touched. It is a property of the card, not of the
 * photograph, which is what is why a broken file costs one picture and not one
 * row of the grid.
 *
 * Nothing is put in the figure's place. Not a stock or generated picture, not a
 * different file - a venue's menu shows that venue's own photographs or it shows
 * the quiet empty frame.
 *
 * Scoped by closest() to this one figure and this one photo, so a single bad file
 * cannot empty the rest of the menu, and the logo - which is an img too - is left
 * alone. The dish sheet's photograph is named here too, so a broken file in the
 * sheet is dealt with by this one function rather than by a second handler that
 * would have to remember to stay in step with this one.
 *
 * The body below is deliberately untouched by the card redesign, because
 * scripts/e2e.js lifts this function and itemFigure() verbatim out of the served
 * file and runs them against a stub DOM. Only the description of what "the same
 * columns" means changed.
 */
function dropBrokenPhoto(img) {
  if (img?.tagName !== 'IMG') return;
  const figure = img.closest('.dish__figure, .line__figure, .bsheet__figure');
  if (!figure) return;
  figure.closest('.dish, .line')?.classList.remove('dish--photo', 'line--photo');
  figure.remove();
}

/*
 * What search matches against: every name the menu carries, in every language,
 * plus the price both bare and formatted. A guest typing "250", "br 250" or
 * "ቡና" should all find something.
 */
function haystack(item) {
  const names = Object.values(item.name ?? {}).join('  ');
  const digits = String(item.price);
  const money = `${state.money(item.price)} ${priceLabel(item.price)}`;
  return `${names} ${digits} ${money} ${digits.split('').join('')}`.toLowerCase();
}

/*
 * The dish name, as the control that opens the dish sheet.
 *
 * The name itself is the control, not a hidden one somewhere else on the card:
 * a guest aiming at a card aims at its name, and a card that can only be opened
 * by tapping has no name for a screen reader to read and no way in for a
 * keyboard. So the visible text is inside the button and the button's ::after is
 * the hit area, stretched over the card by CSS - which is why the visible
 * markup of a card is unchanged and only where the name sits in it.
 *
 * The + is a sibling of this, absolutely positioned over the photograph corner
 * with a higher z-index, so "tap the card" and "tap the +" never collide.
 */
function openableName(item) {
  return `<button type="button" class="dish__open" data-open="${item.id}">${escapeHtml(state.i18n.pick(item.name))}</button>`;
}

/*
 * One card, in the order the card is read: the frame, then the name, then the
 * other language under it, then the description, then the price.
 *
 * The frame is not conditional. dishFrame() is called for every dish and the
 * class that says "this card has a photograph" is the only difference between a
 * card that shows a photograph and a card that shows the fork-and-knife mark -
 * so `dish--photo` decides that and nothing else does, which is what lets
 * dropBrokenPhoto() remove it and have the mark come back.
 *
 * `wide` is the odd-one-out card. Two columns want an even number of cards, and
 * a section with three or five dishes would otherwise end in a hole; see
 * layoutSection() for where that decision is made and why it is made again after
 * a search rather than only at build time.
 */
function dishRow(item, wide = false) {
  const { i18n } = state;
  const altLang = i18n.secondaryLanguage;
  const alt = i18n.secondaryOf(item.name);
  const desc = i18n.pick(item.description);
  const photo = itemFigure(item);
  // An unwritten description is not printed. A blank gap under every dish would
  // read as a bug rather than as an absence.
  const descHtml = desc ? `<p class="dish__desc">${escapeHtml(desc)}</p>` : '';

  const action = item.available
    ? actionHtml(item, i18n)
    : `<span class="tag tag--out">${escapeHtml(i18n.t('guest.soldOut'))}</span>`;

  return `<li class="dish ${item.available ? '' : 'dish--out'} ${photo ? 'dish--photo' : ''} ${wide ? 'dish--wide' : ''}"
      data-item="${item.id}" data-hay="${escapeHtml(haystack(item))}">
    ${dishFrame(item, action)}
    <div class="dish__body">
      <h3 class="dish__name">${openableName(item)}</h3>
      ${alt ? `<span class="dish__alt" lang="${altLang}">${escapeHtml(alt)}</span>` : ''}
      ${descHtml}
    </div>
    <span class="price dish__price">${priceLabel(item.price)}</span>
  </li>`;
}

/**
 * The one control a dish has, wherever it is drawn: on its card, or on the hero.
 *
 * A single "+" until the dish is in the order, and a "- n +" stepper after that -
 * the same object in the same place either way, so a guest who taps it once does
 * not have to find a different shape of control the second time. It carries the
 * same data-act and data-id the one delegated click handler has always read, so
 * nothing about how a quantity changes moved.
 *
 * The "+" is a glyph and needs a name. It was the word "Add" before, which named
 * itself; on a photograph corner there is no room for a word, so the label moves
 * to aria-label - which is where a screen reader was already reading it from.
 */
function actionHtml(item, i18n = state.i18n) {
  const qty = state.items.get(item.id) ?? 0;
  if (qty > 0) {
    return `<span class="stepper">
      <button class="step" type="button" data-act="dec" data-id="${item.id}"
        aria-label="${escapeHtml(i18n.t('guest.decrease'))}">&minus;</button>
      <span class="count">${qty}</span>
      <button class="step" type="button" data-act="inc" data-id="${item.id}"
        aria-label="${escapeHtml(i18n.t('guest.increase'))}">+</button>
    </span>`;
  }
  return `<button class="add" type="button" data-act="inc" data-id="${item.id}"
    aria-label="${escapeHtml(i18n.t('guest.add'))}">+</button>`;
}

/* ================================================================ search */

/*
 * Filters as the guest types. A section with nothing in it is removed entirely
 * rather than left as a bare heading: an empty "Pizza" above nothing is worse
 * than no "Pizza" at all.
 */
function applySearch() {
  const { i18n } = state;
  const q = state.query.trim().toLowerCase();
  const terms = q ? q.split(/\s+/).filter(Boolean) : [];

  let shown = 0;
  for (const section of $('menu').querySelectorAll('.section')) {
    let inSection = 0;
    for (const li of section.querySelectorAll('li.dish')) {
      // Every term must appear somewhere in the row, so "bur 500" narrows
      // rather than widening.
      const hit = terms.every((t) => li.dataset.hay.includes(t));
      li.hidden = !hit;
      if (hit) inSection++;
    }
    section.hidden = inSection === 0;
    /*
     * After the hiding, never before it: which card is the last visible one is a
     * fact about what is on screen, and the wide card that avoids an empty cell
     * has to be whichever card that turned out to be. See layoutSection().
     */
    layoutSection(section);
    const tally = section.querySelector('[data-tally]');
    if (tally) tally.textContent = '';
    if (inSection) shown += inSection;
  }

  const count = $('resultCount');
  const clear = $('searchClear');
  clear.hidden = !q;
  count.hidden = !q;
  count.textContent = q
    ? `${shown} ${i18n.t(shown === 1 ? 'guest.result' : 'guest.results')}`
    : '';

  $('nothing').hidden = shown !== 0;
  $('menu').hidden = shown === 0;

  /*
   * The hero goes while a search is running.
   *
   * It is above the grid, so it is not one of the rows the search filters, and a
   * guest who has just typed "mango juice" would otherwise be looking at a
   * full-width photograph of a pizza they did not ask for, pinned above the four
   * things they did. The hero comes straight back when the box is cleared,
   * because it is redrawn by renderHeroHtml() rather than hidden by a rule that
   * has to remember to undo itself.
   */
  if (state.hero) $('hero').hidden = Boolean(q);

  // With most of the page hidden, the section being spied is no longer on
  // screen, so the spy has nothing to say until the guest scrolls again.
  if (q) stopSpy();
  else startSpy();

  /*
   * ...but the rebuild itself moves every heading, and can put the footer on
   * screen by shortening the menu. Re-measure the bar (the result count changes
   * its height) and recompute the chip after every search, whether it narrowed
   * the menu or cleared it. Without this, a search that ends at the footer leaves
   * the chip on whatever section was lit before the guest typed.
   */
  measureTools();
  spyUpdate();
}

function onSearchInput(e) {
  state.query = e.target.value;
  applySearch();
}

function clearSearch() {
  state.query = '';
  $('search').value = '';
  applySearch();
  $('search').focus();
}

/* =========================================================== section rail */

function renderRail() {
  const { menu, i18n } = state;
  const rail = $('rail');
  rail.innerHTML = '';
  for (const cat of menu.categories) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'rail__chip';
    // Text only. Emoji were removed: they render per device, and a flag is two
    // letters on Windows.
    b.textContent = i18n.pick(cat.name);
    b.dataset.cat = cat.id;
    b.setAttribute('aria-current', 'false');
    b.addEventListener('click', () => scrollToSection(cat.id));
    rail.append(b);
  }
  state.section = null;
  updateRailState();
}

/**
 * The offset the sticky bar occupies, published so each section can use it as
 * scroll-margin-top. Measured rather than guessed: the bar is two rows on a
 * phone and one on a laptop, and it grows when the result count appears.
 */
function measureTools() {
  const h = Math.ceil($('tools').getBoundingClientRect().height);
  document.documentElement.style.setProperty('--tools-h', `${h}px`);
}

function scrollToSection(id) {
  const section = $(`sec-${id}`);
  if (!section || section.hidden) return;
  // scroll-margin-top does the work: the heading lands just under the bar.
  section.scrollIntoView({ behavior: 'smooth', block: 'start' });
  setCurrent(id);
}

function setCurrent(id) {
  if (state.section === id) return;
  state.section = id;
  updateRailState();
}

function updateRailState() {
  const rail = $('rail');
  for (const chip of rail.children) {
    chip.setAttribute('aria-current', String(chip.dataset.cat === state.section));
  }
  centreChip(state.section);
  updateArrowState();
}

/**
 * Keep the active chip on screen.
 *
 * scrollIntoView is deliberately not used: it can also move the page, which
 * would fight the scroll-spy that just fired. The rail's own scrollLeft is moved
 * instead, so only the bar scrolls.
 */
/**
 * Keep the active chip on screen.
 *
 * scrollIntoView is deliberately not used: it can also move the page, which
 * would fight the scroll-spy that just fired. The rail's own scrollLeft is moved
 * instead, so only the bar scrolls.
 *
 * The two boxes are measured, not subtracted. This used to be
 * `chip.offsetLeft - rail.clientWidth / 2 + chip.offsetWidth / 2`, which is wrong
 * in a way that only shows up sideways: offsetLeft is measured from the nearest
 * POSITIONED ancestor, and the rail is not one - the sticky .tools bar is. So the
 * figure it returned included everything to the left of the rail (the page
 * gutter, and the chevron on a pointer device) and the bar was scrolled that much
 * too far, which pushed the lit chip off the visible end of its own row. A guest
 * then saw a chip that was not the marked one and concluded the spy was a section
 * out, which is exactly what it looked like from the table.
 *
 * Comparing the two rectangles instead cannot be off by the page's own furniture,
 * because the page's furniture is in both numbers.
 *
 * And it is the minimum move, not always the centre: a chip that is already
 * comfortably inside the row is left exactly where it is. Re-centring on every
 * scroll tick slid the bar around under a thumb that was trying to read it.
 */
function centreChip(id) {
  if (!id) return;
  const rail = $('rail');
  const chip = rail.querySelector(`[data-cat="${CSS.escape(id)}"]`);
  if (!chip) return;

  const railBox = rail.getBoundingClientRect();
  const chipBox = chip.getBoundingClientRect();
  const max = Math.max(0, rail.scrollWidth - rail.clientWidth);
  /*
   * The fade is 20px of mask at each edge, so the edge of the rail box is not
   * the edge of the readable area. Measure it rather than writing 20 here: the
   * token is the same one the mask uses, and a chip at 2px from the edge is a
   * chip the guest sees through a fade.
   */
  const fade = Number.parseFloat(getComputedStyle(rail).getPropertyValue('--rail-fade')) || 0;
  const safeLeft = railBox.left + fade;
  const safeRight = railBox.right - fade;

  let left = rail.scrollLeft;
  if (chipBox.left < safeLeft) left -= safeLeft - chipBox.left;
  else if (chipBox.right > safeRight) left += chipBox.right - safeRight;

  const target = Math.min(max, Math.max(0, left));
  if (Math.abs(target - rail.scrollLeft) < 1) return;
  rail.scrollTo({ left: target, behavior: railScroll() });
}

/**
 * Smooth unless the guest has asked us not to animate.
 *
 * Every scroll of the rail goes through here rather than naming a behaviour at
 * each call site, so the reduced-motion answer is in one place and cannot be
 * forgotten on the next one. Matched, not cached: the setting can be changed
 * while the page is open, and reading it costs nothing.
 */
const calmMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const railScroll = () => (calmMotion() ? 'auto' : 'smooth');

/**
 * Which chevrons to offer, and which edges to fade.
 *
 * One side at a time, and hidden rather than greyed: a disabled-looking control
 * that cannot do anything still occupies 44px of a phone and still reads as a
 * thing that is broken. So each side appears only while there is genuinely
 * somewhere to go that way, and the edge fade says the same thing about the
 * names underneath it.
 *
 * One thing takes the controls away entirely, and it is a coarse pointer: on a
 * phone the buttons cost more width than they earn, and the rule is the pointer
 * rather than the width, so a touchscreen laptop keeps them and a narrow desktop
 * window keeps them too.
 *
 * The FADE is not part of that. It used to be, which meant the one thing that
 * told a phone guest there were more sections past the end of the row - the chip
 * under the right edge going soft instead of being sliced off - was switched off
 * at exactly the width where the row is most likely to be overflowing and there
 * is no chevron to say so. A clipped chip is not a neutral crop: half a word is
 * read as the whole word, and the guest never learns the section exists.
 *
 * So the chevrons still follow the pointer and the fades follow the scroll: on a
 * phone the row fades at whichever edge has more behind it and nothing else
 * changes, and the two answers can never disagree because both are computed from
 * the same scrollWidth every time.
 *
 * The bar no longer has a "show everything" state to opt out of. It used to
 * unwrap into wrapped chips, which made the sticky bar as tall as the whole
 * section list and then took the chips away from scrolling; every section is
 * behind the "All sections" sheet now, and the bar is always the bar.
 */
function updateArrowState() {
  const rail = $('rail');
  const coarse = window.matchMedia('(pointer: coarse)').matches;
  const max = rail.scrollWidth - rail.clientWidth;
  const canLeft = max > 1 && rail.scrollLeft > 1;
  const canRight = max > 1 && rail.scrollLeft < max - 1;

  $('railPrev').hidden = !canLeft || coarse;
  $('railNext').hidden = !canRight || coarse;
  rail.toggleAttribute('data-fade-l', canLeft);
  rail.toggleAttribute('data-fade-r', canRight);
}

/**
 * About 70% of the bar per press.
 *
 * Enough that a second press usually lands on the next section, and little
 * enough that the guest can see where they are going before they get there -
 * and that the chip they are aiming at is not the one that just slid under
 * their thumb.
 */
function scrollRailBy(direction) {
  const rail = $('rail');
  const step = Math.max(160, Math.round(rail.clientWidth * 0.7));
  rail.scrollBy({ left: step * direction, behavior: railScroll() });
}

/**
 * The wheel, sideways.
 *
 * A vertical wheel over the bar moves the bar, but only while the bar still has
 * somewhere to go. Once it reaches an end the event is left alone so the page
 * keeps scrolling underneath - a rail that steals the wheel at its end traps
 * the guest on a phone-sized bar.
 */
function onRailWheel(e) {
  const rail = $('rail');
  if (rail.hasAttribute('data-all')) return;
  if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;

  const max = rail.scrollWidth - rail.clientWidth;
  const atStart = rail.scrollLeft <= 0;
  const atEnd = rail.scrollLeft >= max - 1;
  if ((e.deltaY < 0 && atStart) || (e.deltaY > 0 && atEnd)) return;

  e.preventDefault();
  rail.scrollLeft += e.deltaY;
}

/** Click and drag, because a laptop has no swipe. */
function wireRailDrag() {
  const rail = $('rail');
  let dragging = false;
  let startX = 0;
  let startLeft = 0;
  let moved = 0;

  rail.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') return; // the browser already swipes
    if (e.target.closest('.rail__chip')) return; // let a click on a chip be a click
    dragging = true;
    moved = 0;
    startX = e.clientX;
    startLeft = rail.scrollLeft;
    rail.setAttribute('data-dragging', '');
    rail.setPointerCapture(e.pointerId);
  });

  rail.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    moved = Math.abs(dx);
    rail.scrollLeft = startLeft - dx;
  });

  const end = (e) => {
    if (!dragging) return;
    dragging = false;
    rail.removeAttribute('data-dragging');
    try { rail.releasePointerCapture(e.pointerId); } catch { /* already released */ }
  };
  rail.addEventListener('pointerup', end);
  rail.addEventListener('pointercancel', end);
  rail.addEventListener('click', (e) => {
    // A drag that ended over a chip must not also activate that chip.
    if (moved > 6) { e.preventDefault(); e.stopPropagation(); }
    moved = 0;
  }, true);
}

function onRailKey(e) {
  const rail = $('rail');
  if (e.key === 'ArrowRight') { e.preventDefault(); scrollRailBy(1); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); scrollRailBy(-1); }
  else if (e.key === 'Home') { e.preventDefault(); rail.scrollTo({ left: 0, behavior: railScroll() }); }
  else if (e.key === 'End') { e.preventDefault(); rail.scrollTo({ left: rail.scrollWidth, behavior: railScroll() }); }
}

/* ------------------------------------------------- section tiles ------------------------------------------------ */

/*
 * One tile per section, under the search field and above the hero: a 96x96
 * rounded photograph with the section name (English and Amharic) on a dark
 * strip. A section with no photograph is a quiet tinted tile instead. Tapping
 * a tile scrolls to its section. The compact chips stay in the sticky bar
 * above; this row is the picture shortcut beside them.
 */
function renderTiles() {
  const { menu, i18n } = state;
  const tiles = $('tiles');
  if (!tiles) return;
  tiles.innerHTML = '';
  for (const cat of menu.categories ?? []) {
    const dish = (menu.items ?? []).find((i) => i.category === cat.id && i.image_url);
    const photo = dish ? dish.image_url : null;
    const en = i18n.pick(cat.name);
    const am = i18n.secondaryOf(cat.name);
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'tile' + (photo ? '' : ' tile--tinted');
    tile.dataset.cat = cat.id;
    tile.setAttribute('aria-label', en + (am ? ' ' + am : ''));
    tile.innerHTML = photo
      ? `<img src="${escapeHtml(photo)}" alt="" loading="lazy" decoding="async">`
      : '';
    if (!photo) {
      tile.style.color = 'var(--ink-mute)';
    }
    tile.innerHTML +=
      `<div class="tile__strip">
        <span class="tile__en">${escapeHtml(en)}</span>
        ${am ? `<span class="tile__am">${escapeHtml(am)}</span>` : ''}
      </div>`;
    tile.addEventListener('click', () => scrollToSection(cat.id));
    tiles.append(tile);
  }
  tiles.hidden = !(menu.categories ?? []).length;
}

/* ------------------------------------------------- all sections, as a sheet */

/**
 * Every section, one per row, in a sheet over the menu.
 *
 * This used to unwrap the category bar into wrapped chips. That was the wrong
 * shape twice over: seventeen chips wrapping inside a STICKY bar made the bar as
 * tall as the whole section list, so it stood in front of a screenful of dishes,
 * and once unwrapped there was nothing left to scroll, so the bar stopped being
 * a bar. Neither half of that survives a guest closing the thing and scrolling
 * back up.
 *
 * A list in its own sheet is the same information in a form that does not resize
 * anything behind it, and it is the shape a phone actually wants for seventeen
 * destinations: one 56px row each, the whole list visible at once, one tap.
 *
 * The sheet is built on open rather than kept in the document, for the same
 * reason the staff board builds its switches on open: a search that hid every
 * section would otherwise leave the sheet offering taps to headings that are not
 * there.
 */
function renderSectionsList() {
  const { i18n } = state;
  const list = $('sectionsList');
  if (!list) return;
  list.innerHTML = '';
  for (const cat of state.menu?.categories ?? []) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'seclist__item';
    b.dataset.cat = cat.id;
    b.textContent = i18n.pick(cat.name);
    b.addEventListener('click', () => {
      closeSections();
      scrollToSection(cat.id);
    });
    li.append(b);
    list.append(li);
  }
}

function openSections() {
  renderSectionsList();
  $('sections').hidden = false;
  document.body.style.overflow = 'hidden';
  $('sectionsBack').focus({ preventScroll: true });
}

function closeSections() {
  const sheet = $('sections');
  if (sheet.hidden) return;
  sheet.hidden = true;
  // Only another open sheet owns the scroll lock after this point. Ordering the
  // two the other way round would let closing this sheet unlock a review sheet
  // that is still open.
  if ($('review').hidden && $('dish').hidden) document.body.style.overflow = '';
}

/* ============================================================== dish sheet */

/*
 * One dish, opened from its card or from the hero.
 *
 * A card is a summary: the name is clamped to two lines and the description to
 * two more, because a grid of equal cards cannot grow for the one with a long
 * name in it. Nothing on that card is a lie, but nothing on it is the whole dish
 * either, and a guest deciding between two pizzas is deciding on four lines.
 * This is the whole dish, at the size it is read at.
 *
 * Nothing new is fetched and nothing new is stored. The dish comes out of the
 * catalogue that is already in memory, and the two controls carry the same
 * data-act and data-id the cards already carry, so they are handled by the same
 * delegated click handler and write through the same setQty(). A second path to
 * the cart would be a second place for a quantity to disagree.
 *
 * Built on open rather than kept in the document, for the reason the sections
 * list is: a search that has hidden the dish must not leave the sheet offering a
 * photograph and a description for something that is no longer on the menu.
 */
function dishSheetItem() {
  const sheet = $('dish');
  if (!sheet || sheet.hidden) return null;
  return state.catalogue.get(Number(sheet.dataset.item)) ?? null;
}

function openDishSheet(id) {
  const item = state.catalogue.get(Number(id));
  if (!item) return;
  const sheet = $('dish');
  sheet.dataset.item = String(item.id);
  renderDishSheet(item);
  sheet.hidden = false;
  document.body.style.overflow = 'hidden';
  // The close control, not the Add button. A sheet that grabs focus for the
  // thing it is offering puts a guest with a screen reader one keystroke from
  // ordering something they have not read yet.
  $('dishClose').focus({ preventScroll: true });
}

function closeDishSheet() {
  const sheet = $('dish');
  if (!sheet || sheet.hidden) return;
  sheet.hidden = true;
  delete sheet.dataset.item;
  if ($('review').hidden && $('sections').hidden) document.body.style.overflow = '';
}

/**
 * Fill the sheet from one dish, every time it is opened and every time its
 * quantity changes.
 *
 * The photograph is written through the same delegated error handler as every
 * other photograph on the page, by giving its figure the same class the cards
 * and the review rows use - dropBrokenPhoto() finds it, and onBadImage() then
 * takes the wrapper away rather than leaving a 4:3 hole of page tint where the
 * dish's plate should be.
 */
function renderDishSheet(item) {
  const { i18n } = state;
  const altLang = i18n.secondaryLanguage;

  const photo = $('dishPhoto');
  const small = item.image_url;
  const large = largeImageUrl(item);
  if (large || small) {
    const src = large ?? small;
    const fb = large ? ` data-fallback="${escapeHtml(small)}"` : '';
    photo.innerHTML = `<figure class="bsheet__figure"><img src="${escapeHtml(src)}" alt="" decoding="async"${fb}></figure>`;
  } else {
    photo.innerHTML = '';
  }
  photo.hidden = !item.image_url;

  $('dishTitle').textContent = i18n.pick(item.name);

  const alt = $('dishAlt');
  alt.textContent = i18n.secondaryOf(item.name);
  alt.hidden = !alt.textContent;
  if (alt.textContent) alt.lang = altLang;

  const desc = $('dishDesc');
  desc.textContent = i18n.pick(item.description);
  desc.hidden = !desc.textContent;

  $('dishPrice').textContent = priceLabel(item.price);

  const out = $('dishOut');
  out.hidden = item.available;
  if (!item.available) out.textContent = i18n.t('guest.soldOut');
  $('dishBuy').hidden = !item.available;

  const qty = state.items.get(item.id) ?? 0;
  $('dishQty').innerHTML = `
    <button class="step" type="button" data-act="dec" data-id="${item.id}" ${qty ? '' : 'disabled'}
      aria-label="${escapeHtml(i18n.t('guest.decrease'))}">&minus;</button>
    <span class="count">${qty}</span>
    <button class="step" type="button" data-act="inc" data-id="${item.id}"
      aria-label="${escapeHtml(i18n.t('guest.increase'))}">+</button>`;

  const add = $('dishAdd');
  add.dataset.act = 'inc';
  add.dataset.id = String(item.id);
  add.textContent = `${i18n.t('guest.add')} • ${priceLabel(item.price)}`;
}

/**
 * Put the keyboard back where the guest left it.
 *
 * A quantity change in the sheet redraws the sheet, so the button that was just
 * pressed is a new element and focus would fall to the body - which on a modal
 * sheet is nowhere, and on a phone means the keyboard state of whatever is behind
 * it comes back. The same button is found again by what it does, not by a
 * reference to the old node, and it is not focused when it is disabled: at zero
 * there is no "minus" left to press, and focusing a disabled control is worse
 * than not focusing anything.
 */
function refocusDishAct(act) {
  const sheet = $('dish');
  if (!sheet || sheet.hidden || !act) return;
  const next = sheet.querySelector(`.step[data-act="${act}"]`);
  if (next && !next.disabled) next.focus({ preventScroll: true });
}

/**
 * Tab stays inside an open sheet.
 *
 * There is nothing behind a modal sheet a guest can usefully reach, and there is
 * a great deal of it: the whole menu, the order bar, the search field. Without
 * this, tabbing out of the sheet lands the guest somewhere they did not choose
 * with no way back to the thing they were doing, and on a phone it can pull the
 * keyboard up over the sheet.
 *
 * A cycle rather than a wall: Shift+Tab off the first control goes to the last
 * and Tab off the last goes to the first, which is what a keyboard user expects
 * of a dialog and is the only arrangement that does not strand somebody on a
 * control that does nothing.
 */
function trapSheetFocus(sheet, e) {
  if (e.key !== 'Tab') return;
  const focusable = [...sheet.querySelectorAll('button, [href], input, textarea, select')]
    .filter((el) => el.getClientRects().length);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

/* ============================================================== scroll-spy */

/*
 * Which section is the guest looking at.
 *
 * A scroll handler rather than an IntersectionObserver. The observer was the
 * tidier answer and it was wrong: with a top margin that excluded the lower
 * half of the viewport it left the previous chip marked as current after a long
 * jump, because a fast scroll can cross a whole section between two observer
 * callbacks and leave no intersecting entry behind. Measuring the bar's offset
 * directly cannot drift, and it is the same number the tap handler already
 * uses for scroll-margin-top, so the two can never disagree.
 *
 * Throttled to one measurement per frame, and it does no work unless the page
 * has actually moved.
 */
let spyQueued = false;

function onScroll() {
  if (spyQueued) return;
  spyQueued = true;
  requestAnimationFrame(() => {
    spyQueued = false;
    spyUpdate();
  });
}

/*
 * A scroll event is the normal signal and is what a real browser sends. The
 * wheel, touch and key listeners are insurance: if scroll events are ever
 * coalesced, throttled or - as in an offscreen headless page - not dispatched
 * at all, the spy still tracks a guest who is scrolling by any of these.
 * They only ever ask for the same update, so firing twice is harmless.
 */
const SPY_SIGNALS = ['scroll', 'wheel', 'touchstart', 'touchmove', 'keydown', 'pointerdown'];

function startSpy() {
  for (const type of SPY_SIGNALS) {
    window.removeEventListener(type, onScroll);
    window.addEventListener(type, onScroll, { passive: true });
  }
  state.spy = true;
  spyUpdate();
}

function stopSpy() {
  for (const type of SPY_SIGNALS) window.removeEventListener(type, onScroll);
  state.spy = false;
}

/*
 * How far past the bar's bottom edge a heading may sit and still be the section
 * the guest has arrived at. Small on purpose: the heading is the signal, and the
 * gap only absorbs sub-pixel layout while a scroll settles.
 */
const SPY_HEADING_GAP = 8;

/*
 * How close the footer has to be before the last section is treated as reached.
 *
 * This is not a scroll threshold; it is slack around the footer's own rectangle.
 * On Android the visible viewport and window.innerHeight disagree while the URL
 * bar is moving, and a footer that is plainly on screen can miss a strict
 * comparison by a few pixels. 24px absorbs that without turning the rule into
 * "the last section lights before the footer arrives".
 */
const SPY_FOOTER_SLACK = 24;

/**
 * Which section the guest has reached, from the geometry at this moment.
 *
 * Two rules, in this order:
 *
 * 1. If any part of the menu footer is in the viewport, the guest is at the end
 *    of the menu and the last section is current. The footer is the end of the
 *    document, so this is true at the bottom even when the last heading is still
 *    well below the bar - which is exactly the case a heading-only rule gets
 *    wrong.
 * 2. Otherwise the current section is the last one whose heading is at or above
 *    the sticky bar's bottom edge plus 8px. Everything above that line is behind
 *    the bar and unreadable; everything below it is the section being read.
 *
 * The footer test uses its bounding rectangle rather than comparing scrollTop
 * with scrollHeight. Those two are equal only at one instant, and on a phone the
 * scroller's height changes under the guest while the URL bar moves; a rectangle
 * does not have to guess where the bottom is.
 *
 * `footerBox` may be null when the footer is not in the document, in which case
 * the heading rule answers alone.
 */
function pickSpySection(sections, footerBox, viewportHeight, barBottom) {
  if (!sections.length) return null;

  const footerInView = Boolean(footerBox) &&
    footerBox.bottom >= -SPY_FOOTER_SLACK &&
    footerBox.top <= viewportHeight + SPY_FOOTER_SLACK;
  if (footerInView) return sections[sections.length - 1];

  const line = barBottom + SPY_HEADING_GAP;
  let current = sections[0];
  for (const section of sections) {
    if (section.getBoundingClientRect().top <= line) current = section;
    else break;
  }
  return current;
}

/**
 * Measure the page and light the chip for the section the guest has reached.
 *
 * Call this whenever something other than a scroll can move a heading: after a
 * search rebuilds the list, when the fonts arrive and change the bar's height,
 * when images finish loading above or inside the menu, and on resize. A scroll
 * listener cannot see any of those, and the footer bug was a page that had
 * reached the bottom while the chip still named Drinks.
 */
function spyUpdate() {
  const sections = [...$('menu').querySelectorAll('.section')].filter((s) => !s.hidden);
  if (!sections.length) return;

  const footer = $('menu').querySelector('.menufoot');
  const scroller = document.scrollingElement ?? document.documentElement;
  const current = pickSpySection(
    sections,
    footer ? footer.getBoundingClientRect() : null,
    scroller.clientHeight,
    $('tools').getBoundingClientRect().bottom
  );
  if (current) setCurrent(current.dataset.section);
}


/* ================================================================= storage */

/*
 * The guest's cart, kept across a refresh.
 *
 * A guest holding a phone in a restaurant taps Back, or the browser reclaims the
 * page, and an order they had already built is gone. The cart is an id and a
 * count per line, so keeping it costs almost nothing and loses almost nothing.
 *
 * Three rules this deliberately obeys.
 *
 * Keyed by location. One device can be handed round a room, and Table 9 must not
 * inherit the basket somebody built at Table 7. The location id is already in the
 * link the guest arrived on, so nothing has to be typed or guessed.
 *
 * Ids and quantities only. Prices, names and availability are read from the menu
 * on this load and never from storage, so a kept cart cannot quote a stale price
 * or offer a dish the kitchen has since finished.
 *
 * Nothing else about the guest. No kitchen note, no name, no table hint. There is
 * nothing personal here to keep, and the less that outlives the tab the better.
 *
 * The live cart is still the Map in `state`. This is persistence, not a second
 * implementation: every read goes through cartLines(), and the only writer is
 * still setQty().
 */

const CART_VERSION = 1;
const CART_PREFIX = 'gara.cart.';

/* The same 50 the order endpoint enforces, so a stored quantity can never be one
   the server would refuse. */
const CART_MAX_QTY = 50;

/** Storage key for one location, or null when there is no location to key by.
 *  The laptop demo picker carries id null, so keying on it would give every demo
 *  guest the same basket. */
function cartKey(location = state.location) {
  const id = location?.id;
  if (id === null || id === undefined || id === '') return null;
  return `${CART_PREFIX}${id}`;
}

/** Write the cart out. Called wherever the map changes. A storage failure is
 *  never a reason to lose the cart, so every failure here is swallowed: private
 *  mode and a full quota both leave the guest ordering exactly as they were. */
function saveCart() {
  const key = cartKey();
  if (!key) return;
  try {
    const items = [...state.items].map(([id, qty]) => [id, qty]);
    // An emptied cart is removed rather than written as an empty array, so a
    // later load has nothing to read instead of something to reject.
    if (!items.length) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify({ v: CART_VERSION, items }));
  } catch { /* private mode or no quota left; the cart still works */ }
}

/** Forget the stored cart for this location. Called in exactly one place: after
 *  the server has accepted the order. A refused order keeps everything the
 *  guest built, which is the whole point of keeping it. */
function clearStoredCart() {
  const key = cartKey();
  if (!key) return;
  try {
    localStorage.removeItem(key);
  } catch { /* nothing to do, and nothing depends on it */ }
}

/**
 * Put a stored cart back, keeping only what the menu on this load can still honour.
 *
 * Unrecognised storage is discarded rather than guessed at: a shape from an older
 * build, a hand-edited entry, a write cut off part way. A guest who loses a basket
 * to a version change is let down for one visit. A guest handed yesterday's basket,
 * quoting yesterday's prices, is worse.
 *
 * Two different fates for a line that is no longer orderable, and the difference
 * matters:
 *
 *   - The dish is gone from the menu (retired, or the id was never one). There is
 *     nothing to render, so the line is dropped.
 *   - The dish is on the menu but finished today. The line is KEPT: the review
 *     sheet already marks it struck through, and the server refuses the order
 *     naming the dish rather than dropping it quietly. The guest removes it
 *     themselves. A cart that silently loses a dish is not a cart they placed.
 *
 * Returns how many lines came back, so the caller can tell an empty menu from an
 * empty basket.
 */
function restoreCart() {
  const key = cartKey();
  if (!key) return 0;

  let raw = null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    return 0;
  }
  if (!raw) return 0;

  let stored = null;
  try {
    stored = JSON.parse(raw);
  } catch {
    stored = null;
  }
  // Shape and version are checked together, because a version this build does not
  // know is exactly a shape it cannot read.
  if (!stored || typeof stored !== 'object' || stored.v !== CART_VERSION || !Array.isArray(stored.items)) {
    clearStoredCart();
    return 0;
  }

  let kept = 0;
  // The slice is a ceiling on a corrupt or hand-edited value, not a product rule:
  // no cart reaches this many lines through the UI.
  for (const line of stored.items.slice(0, 500)) {
    if (!Array.isArray(line) || line.length !== 2) continue;
    const [id, qty] = line;
    if (!Number.isInteger(id) || !Number.isInteger(qty)) continue;
    if (qty < 1) continue;
    if (!state.catalogue.has(id)) continue; // gone from the menu
    state.items.set(id, Math.min(CART_MAX_QTY, qty));
    kept++;
  }

  /*
   * Written straight back, so a cart that lost a line to any of the rules above
   * is not re-examined on every later load, and so a partly-invalid entry cannot
   * sit in storage indefinitely waiting for the menu to change again.
   */
  saveCart();
  return kept;
}

/* =================================================================== cart */

const cartLines = () =>
  [...state.items.entries()]
    .map(([id, qty]) => ({ item: state.catalogue.get(id), qty }))
    .filter((l) => l.item);

const cartCount = () => cartLines().reduce((n, l) => n + l.qty, 0);
const cartTotal = () => cartLines().reduce((n, l) => n + l.qty * l.item.price, 0);

function setQty(id, qty) {
  if (qty <= 0) state.items.delete(id);
  else state.items.set(id, Math.min(CART_MAX_QTY, qty));

  // Persist alongside the change, not at the end of service: this is the only
  // writer of the cart, so putting it here means there is exactly one place that
  // can make storage and the map disagree, and it is the place that made the map.
  saveCart();

  // One card, not the whole menu. Re-rendering 22 cards on every tap would drop
  // the scroll position and make the stepper feel like the page blinked.
  const row = state.rows.get(id);
  const item = state.catalogue.get(id);
  if (row && item) {
    row.querySelector('.dish__action').innerHTML = actionHtml(item);
  }
  /*
   * And the hero, when it is the same dish. The featured card is a second place
   * the same control is drawn, so a tap that changed one and not the other would
   * show the guest two different quantities for one dish until the page was
   * reloaded - the one bug a promotion must never have.
   */
  const hero = $('hero');
  if (item && hero && Number(hero.dataset.item) === id) {
    hero.querySelector('.hero__action').innerHTML = heroActionHtml(item);
  }

  /*
   * And the dish sheet, when it is open on this dish. Same rule as the two
   * above and the same reason: one dish has one quantity, and three places that
   * draw it is two places too many to keep in step.
   */
  if (item && ! $('dish').hidden) renderDishSheet(item);

  renderOrderBar();
  if (!$('review').hidden) renderReview();
}

/**
 * One amount, in the currency the venue trades in, spelled the way a printed
 * menu spells it: the figure first and the unit after it - "650 Br", "1,990 Br".
 *
 * This is the ONLY way a guest-facing figure is written on this page. Cards, the
 * hero, the dish sheet, the order bar, the review lines, the total and the
 * confirmation all call it, so a guest can never be quoted "650" on a card and
 * "650 Br" in the basket: one function, one shape, one answer.
 *
 * The number itself still comes from money(), the product's formatter, so the
 * grouping and the decimals stay its business and not this file's. The symbol is
 * only taken off the front and put on the back, which is the whole difference:
 * "Br 650" is a currency sign in front of a number, "650 Br" is a price.
 *
 * The code comes from config.currency, never from a literal here, because a
 * hard-coded ETB or Br in this file is exactly the venue-specific string this
 * product does not have.
 *
 * And it is a whole number. currency.decimals is 0 for birr, so money() already
 * prints no fraction, but a venue that does turn a currency on to two decimals
 * would otherwise be quoted "1,990.00 Br" for an amount that is exactly 1,990 -
 * so the trailing .00 is dropped and a real fraction is not. A figure padded
 * with zeros a guest does not owe reads as a figure they might owe.
 */
function priceLabel(amount) {
  const { symbol = '' } = state.config?.currency ?? {};
  const whole = state.money(amount).replace(symbol, '').trim().replace(/\.00$/, '');
  return symbol ? `${whole} ${symbol}` : whole;
}

/**
 * The order bar's own height, published so anything that floats over the page can
 * sit clear of it - today that is the back-to-top control, which must never cover
 * the one thing that opens the order.
 *
 * Measured rather than guessed, for the same reason measureTools() measures the
 * sticky bar: the bar's height is its padding plus a 56px pill plus whatever the
 * browser adds for a home indicator, and a constant written here would be right
 * on exactly one device.
 */
function measureOrderBar() {
  const h = Math.ceil($('orderbar').getBoundingClientRect().height);
  if (h > 0) document.documentElement.style.setProperty('--orderbar-h', `${h}px`);
}

function renderOrderBar() {
  const { i18n } = state;
  const bar = $('orderbar');
  const count = cartCount();
  if (count === 0) {
    bar.hidden = true;
    // The control's bottom edge changes with the bar, so it has to be re-checked
    // against the dish prices underneath it as well as moved by the stylesheet.
    updateToTop();
    return;
  }
  bar.hidden = false;
  const noun = i18n.t(count === 1 ? 'guest.item' : 'guest.items');
  $('orderbarCount').textContent = `${count} ${noun}`;
  $('orderbarTotal').textContent = priceLabel(cartTotal());
  $('orderbarMore').textContent = i18n.t('guest.viewOrderShort');
  // After the text is in it, not before: the bar is one line whatever the
  // translation says, but measuring an empty one would publish a height for a
  // layout the guest is not looking at.
  measureOrderBar();
  updateToTop();
}

function openReview() {
  $('review').hidden = false;
  document.body.style.overflow = 'hidden';
  renderReview();
  $('reviewBack').focus({ preventScroll: true });
  // Re-read the service settings now, not only at boot: this is the last moment
  // before the guest commits, and it is the moment a pause matters.
  refreshService();
}

/**
 * Ask the server whether ordering is paused right now.
 *
 * Only the settings, and only when the guest is about to send: the menu page
 * polls nothing, because a guest browsing a menu is not waiting for a number to
 * change and a phone on a venue's wi-fi is not worth a request every few seconds.
 */
async function refreshService() {
  try {
    const config = await api('/api/config');
    state.orderingPaused = !!config.service?.orderingPaused;
    paintSend();
  } catch {
    /* The send itself is still guarded by the server, so a failed check here
       costs a guest nothing but a clear message. */
  }
}

function closeReview() {
  $('review').hidden = true;
  // Any other sheet still open owns the scroll lock from here.
  if ($('dish').hidden && $('sections').hidden) document.body.style.overflow = '';
}

function renderReview() {
  const { i18n } = state;
  const altLang = i18n.secondaryLanguage;
  $('reviewTitle').textContent = i18n.t('guest.viewOrder');
  // The label goes in its own span: the button also carries the chevron, and a
  // textContent write on the button would take the mark with it.
  $('reviewBackLabel').textContent = i18n.t('guest.backToMenu');
  $('noteLabel').textContent = i18n.t('guest.noteLabel');
  $('note').placeholder = i18n.t('guest.notePlaceholder');
  $('note').maxLength = state.config.service?.noteCharacterLimit ?? 180;
  $('totalLabel').textContent = i18n.t('guest.total');
  $('totalValue').textContent = priceLabel(cartTotal());
  $('sendBtn').textContent = i18n.t('guest.sendOrder');
  $('reviewFine').textContent = i18n.t('guest.landingHint');

  const lines = cartLines();
  $('reviewLines').innerHTML = lines.length
    ? lines.map(({ item, qty }) => {
        // No photograph means no thumbnail, and the row gives up the column
        // rather than reserving space for something empty.
        const photo = item.image_url
          ? `<figure class="line__figure"><img src="${escapeHtml(item.image_url)}" alt="" loading="lazy"></figure>`
          : '';
        /*
         * A dish that went sold out after it was added. The server refuses the
         * whole order rather than quietly dropping the line, so the guest is told
         * which line is the problem and can take it out. It is never removed for
         * them: an order that silently loses a dish is not an order they placed.
         */
        const out = item.available
          ? ''
          : `<span class="tag tag--out">${escapeHtml(i18n.t('guest.soldOut'))}</span>`;
        return `<div class="line ${photo ? 'line--photo' : ''} ${item.available ? '' : 'line--out'}">
        ${photo}
        <div>
          <span class="line__name">${escapeHtml(i18n.pick(item.name))}</span>
          ${out}
          ${i18n.secondaryOf(item.name) ? `<span class="line__alt" lang="${altLang}">${escapeHtml(i18n.secondaryOf(item.name))}</span>` : ''}
        </div>
        <div class="line__qty">
          <button class="step" type="button" data-act="dec" data-id="${item.id}" aria-label="${escapeHtml(i18n.t('guest.decrease'))}">&minus;</button>
          <span class="count">${qty}</span>
          <button class="step" type="button" data-act="inc" data-id="${item.id}" aria-label="${escapeHtml(i18n.t('guest.increase'))}">+</button>
        </div>
        <span class="line__total">${priceLabel(qty * item.price)}</span>
      </div>`;
      }).join('')
    : `<p style="padding:26px 0;color:var(--ink-faint);font-size:.875rem">${escapeHtml(i18n.t('guest.emptyOrder'))}</p>`;

  paintSend();
}

/**
 * Send, or the reason there is nothing to send.
 *
 * The message takes the button's place rather than appearing above it: a guest
 * holding a phone should not have a live-looking control that will be refused.
 * The server refuses the order either way - this is the courtesy, not the guard.
 */
function paintSend() {
  const paused = state.orderingPaused;
  $('pausedNote').hidden = !paused;
  $('pausedNote').textContent = state.i18n.t('guest.orderingPaused');
  $('sendBtn').hidden = paused;
  $('sendBtn').disabled = paused || cartCount() === 0;
}

/* ============================================================= submitting */

async function submitOrder() {
  const { i18n } = state;
  const lines = cartLines();
  if (!lines.length) return;

  const btn = $('sendBtn');
  btn.disabled = true;
  btn.textContent = '…';

  try {
    const { order, wait_minutes } = await api('/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        location: state.location.id,
        items: lines.map((l) => ({ menu_item_id: l.item.id, quantity: l.qty })),
        note: $('note').value,
        lang: i18n.current
      })
    });
    /*
     * The one place the cart is emptied, and the only place the stored copy is
     * dropped. It sits inside the try, after the server has answered 201, so a
     * refused order - paused, sold out, offline - keeps everything the guest
     * built. Clearing the map first and the storage second also means a storage
     * failure can never show an empty order bar over a full cart: worst case the
     * guest refreshes and finds their basket again, which is the correct outcome.
     */
    state.items.clear();
    clearStoredCart();
    closeReview();
    showDone(order, wait_minutes);
  } catch (err) {
    /*
     * The two refusals a guest can do nothing about are answered in the guest's
     * own language rather than by the server's English, because the server does
     * not know which of four languages to write in, and the dish name it echoes
     * back is the default language, which may not be the one on screen.
     */
    const code = err.body?.code;
    if (code === 'ORDERING_PAUSED') {
      state.orderingPaused = true;
      toast(i18n.t('guest.orderingPaused'), 'bad');
    } else if (code === 'SOLD_OUT') {
      // The dish is named on the line in the review sheet, so say that rather
      // than only saying that something is finished.
      toast(i18n.t('guest.soldOut'), 'bad');
      renderReview();
    } else if (code === 'RATE_LIMITED') {
      toast(i18n.t('guest.rateLimited'), 'bad');
    } else if (code === 'TOO_MANY_OPEN') {
      toast(i18n.t('guest.tooManyOpen'), 'bad');
    } else {
      toast(err.message, 'bad');
    }
    btn.textContent = i18n.t('guest.sendOrder');
    paintSend();
  }
}

function showDone(order, waitMinutes) {
  const { i18n } = state;
  $('app').hidden = true;
  $('done').hidden = false;
  document.body.style.overflow = '';

  $('doneTitle').textContent = i18n.t('guest.confirmTitle');
  $('doneBody').textContent = i18n.t('guest.confirmBody');
  $('doneDemo').hidden = !state.config.demoMode;
  $('doneDemo').textContent = state.config.demoMode ? i18n.t('guest.demoOrderNote') : '';
  $('refLabel').textContent = i18n.t('guest.reference');
  $('refValue').textContent = order.id;
  $('waitLabel').textContent = i18n.t('guest.waitLabel');
  $('waitValue').textContent = waitMinutes ?? order.wait_minutes;
  $('waitUnit').textContent = i18n.t('guest.minutes');
  $('againBtn').textContent = i18n.t('guest.backToMenu');
  /*
   * Where the food is going. The sentence is copy, in every language, with a
   * {location} placeholder rather than four template literals here - this was
   * inline and so was the only guest sentence that could not be reworded by the
   * venue without a code change. The placeholder is the header's own label, built
   * in the guest's language already, so it is substituted whole.
   */
  $('doneWhere').textContent = state.location?.isDemo
    ? i18n.t('guest.callStaff')
    : i18n.t('guest.willBring').replace('{location}', locationLabel(state.location));

  $('doneLines').innerHTML = order.items
    .map((l) => `<li><span><span class="qty">${l.quantity}</span>&nbsp; ${escapeHtml(i18n.pick(l.name))}</span><span>${priceLabel(l.line_total)}</span></li>`)
    .join('');

  $('orderbar').hidden = true;
  window.scrollTo(0, 0);
}

/* =================================================================== misc */

let toastTimer;
function toast(message, tone = 'ok') {
  const el = $('toast');
  el.textContent = message;
  el.dataset.tone = tone;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3600);
}

function wire() {
  $('search').addEventListener('input', onSearchInput);
  $('searchClear').addEventListener('click', clearSearch);
  $('railPrev').addEventListener('click', () => scrollRailBy(-1));
  $('railNext').addEventListener('click', () => scrollRailBy(1));
  $('railAll').addEventListener('click', openSections);
  $('sectionsBack').addEventListener('click', closeSections);
  $('rail').addEventListener('wheel', onRailWheel, { passive: false });
  $('rail').addEventListener('keydown', onRailKey);
  $('rail').addEventListener('scroll', updateArrowState, { passive: true });
  wireRailDrag();

  window.addEventListener('resize', () => {
    measureTools();
    measureOrderBar();
    // A resize is not an upward scroll, and the order bar's height has changed
    // under the control, so it is re-measured and withdrawn rather than left at
    // a position that belonged to the old width.
    topUp = false;
    updateToTop();
    startSpy();
    // How much of the bar is showing is a fact about the width, so a narrower
    // window can bring a chevron back or take it away. Recomputed here rather
    // than trusted from the last scroll, which may have been at another size.
    updateArrowState();
  });

  /*
   * A heading can move without a scroll: a late font changes the bar's height,
   * an image finishes above the menu, or the page's last lazy image arrives while
   * the guest is already at the footer. Each of those has to recompute the chip,
   * or the page can be at the bottom with an earlier section still lit.
   *
   * Fonts also change the sticky bar itself, so they re-measure it as well as
   * updating the spy. Images inside the menu sit in fixed 4:3 frames and move
   * nothing, but the hero is above the menu and the delegated load listener
   * covers it without knowing which image it was.
   */
  const refreshSpy = () => {
    measureTools();
    spyUpdate();
  };
  if (document.fonts?.ready) document.fonts.ready.then(refreshSpy).catch(() => {});
  window.addEventListener('load', refreshSpy);
  document.addEventListener('load', (e) => {
    if (e.target?.tagName === 'IMG') spyUpdate();
  }, true);

  $('orderbarBtn').addEventListener('click', openReview);
  $('reviewBack').addEventListener('click', closeReview);
  $('sendBtn').addEventListener('click', submitOrder);
  $('againBtn').addEventListener('click', () => {
    $('done').hidden = true;
    $('app').hidden = false;
    $('note').value = '';
    window.scrollTo(0, 0);
    startSpy();
  });

  /*
   * One delegated handler for every quantity control, in the menu, in the dish
   * sheet and in the review rows. The sheet's controls carry the same data-act
   * and data-id the cards carry, so they are not a second mechanism: one handler,
   * one setQty, one place a quantity can be wrong.
   *
   * The sheet is the one place a re-render can take the button out from under
   * the guest's finger, so the act is remembered here and the replacement
   * control is given the focus back afterwards. See refocusDishAct().
   */
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    const current = state.items.get(id) ?? 0;
    const act = btn.dataset.act === 'inc' ? 'inc' : 'dec';
    const inSheet = $('dish').contains(btn);
    setQty(id, act === 'inc' ? current + 1 : current - 1);
    if (inSheet) refocusDishAct(act);
  });

  /*
   * Opening a dish. Delegated on the menu so it survives every rebuild of it,
   * and keyed on the name's own control rather than on the card: the control is
   * a button whose ::after covers the whole card, so a tap anywhere on the card
   * is a tap on it, and the "+" - which is a sibling, above it in the stacking
   * order - can never reach this handler. That is the whole of "tapping the card
   * but not the +": there is no coordinate arithmetic anywhere.
   */
  $('menu').addEventListener('click', (e) => {
    const open = e.target.closest('[data-open]');
    if (open) openDishSheet(open.dataset.open);
  });

  /*
   * The sheet: three ways out, because a guest holding a phone will try all
   * three. The X, the backdrop, and Escape. The backdrop is the element itself
   * and not the panel inside it, so a tap that started on the panel and ended on
   * the page tint - the usual outcome of a short drag - is not read as a dismiss.
   */
  $('dishClose').addEventListener('click', closeDishSheet);
  $('dish').addEventListener('click', (e) => {
    if (e.target === $('dish')) closeDishSheet();
  });
  $('dish').addEventListener('keydown', (e) => trapSheetFocus($('dish'), e));

  // Back to the top: its own listener, its own frame budget, and deliberately
  // not part of the spy. The spy is switched off while a search is running,
  // because a filtered menu has no position - but a guest scrolling through
  // results is exactly the guest who has most scrolled and most wants this.
  $('toTop').addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: calmMotion() ? 'auto' : 'smooth' });
  });
  let topQueued = false;
  let lastTopY = window.scrollY;
  let topIdle = 0;
  window.addEventListener('scroll', () => {
    if (topQueued) return;
    topQueued = true;
    requestAnimationFrame(() => {
      topQueued = false;
      const y = window.scrollY;
      topUp = y < lastTopY;
      lastTopY = y;
      updateToTop();
      clearTimeout(topIdle);
      /*
       * Only an upward scroll arms the idle window. Scrolling down has already
       * taken the control away, so re-arming there would leave a hidden timer
       * running for the whole of a downward read.
       */
      if (topUp) {
        topIdle = setTimeout(() => {
          topUp = false;
          updateToTop();
        }, TO_TOP_IDLE_MS);
      }
    });
  }, { passive: true });

  /*
   * The same trick for a photograph that fails: one capture-phase listener on
   * the document, covering the menu and the review sheet and every row they are
   * rebuilt into. An error event does not bubble, so capturing is the only way
   * to hear one from an element the menu replaced, and listening on the document
   * rather than on a container is what makes it survive every re-render without
   * being rewired. Registered here, beside the click delegation, because wire()
   * is where this page puts the handlers that outlive the markup.
   *
   * onBadImage() rather than dropBrokenPhoto() inline, so the second case the
   * card layout introduces - a hero whose own photograph has just failed - can be
   * handled without lengthening the listener registration.
   */
  document.addEventListener('error', (e) => onBadImage(e.target), true);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      // Topmost sheet first. The dish sheet is the one most likely to be open,
      // because it is the one a guest opens from the middle of scrolling.
      if (!$('dish').hidden) closeDishSheet();
      else if (!$('sections').hidden) closeSections();
      else if (!$('review').hidden) closeReview();
      else if (state.query) clearSearch();
    }
  });

  updateToTop();
}

/**
 * Does the control's own footprint sit over a dish price?
 *
 * The control floats over the menu, so there is always a card under it; the one
 * thing it must never do is cover the figure a guest is comparing. CSS cannot
 * know what the menu is doing under a fixed control, so this asks the document
 * for the elements at five points across the button - four corners and the
 * centre - and treats any `.dish__price` among them as a collision. The caller
 * hides rather than moving the control: a moved control is a second position
 * nobody designed, and a hidden one costs the guest only a scroll.
 *
 * Points rather than a full rectangle sweep because `elementsFromPoint` already
 * does the hit-testing, and because a price is a line of text in a box: one of
 * five points inside the button lands on it whenever the two really overlap.
 */
function toTopCoversPrice(rect) {
  const points = [
    [rect.left + 2, rect.top + 2],
    [rect.right - 2, rect.top + 2],
    [rect.left + 2, rect.bottom - 2],
    [rect.right - 2, rect.bottom - 2],
    [rect.left + rect.width / 2, rect.top + rect.height / 2]
  ];
  return points.some(([x, y]) =>
    document.elementsFromPoint(x, y).some((el) => el.closest?.('.dish__price'))
  );
}

/**
 * Show the back-to-top control while the guest is scrolling up, past the hero.
 *
 * Three conditions, and all three must hold:
 *
 *   past the hero, so there is something above to go back to;
 *   moving up, so the control follows an intention rather than sitting on screen
 *   through a downward read;
 *   not over a price, so it never hides the one figure a guest is deciding with.
 *
 * The direction and the idle clock live in the scroll listener. It is a separate
 * frame budget from the spy on purpose: the spy measures sections and is
 * switched off while a search is running, while "is the guest moving up" is
 * answerable at every moment, including through search results.
 */
function updateToTop() {
  const btn = $('toTop');
  if (!btn) return;
  const anchor = $('hero') && !$('hero').hidden ? $('hero') : $('tools');
  const past = anchor.getBoundingClientRect().bottom <= 0;
  if (!past || !topUp) {
    btn.hidden = true;
    return;
  }
  /*
   * Unhide before measuring: display:none has no rect, and the button's final
   * bottom depends on whether the order bar is showing. The write and the read
   * happen in one frame, so the guest never sees the intermediate position.
   */
  btn.hidden = false;
  btn.hidden = toTopCoversPrice(btn.getBoundingClientRect());
}

/**
 * An image that would not load, dealt with once.
 *
 * Three cards on this page can be left holding nothing by a broken photograph,
 * and they are fixed in three different ways.
 *
 * A grid card takes the placeholder panel back. dropBrokenPhoto() removes the
 * figure and the `dish--photo` class, and the class is what hides the mark, so
 * the card lands on exactly the DOM a dish with no photograph has.
 *
 * The hero cannot do that. It is only ever drawn BECAUSE it has a photograph, it
 * is a full-width photograph, and a full-width panel of the page tint at the top
 * of the menu is worse than no hero at all - so it goes, and takes its own space
 * with it rather than leaving a hole where it was.
 *
 * The dish sheet is a sheet over a menu that is still there, so neither applies:
 * only the photograph goes, and the sheet closes over it.
 */
function onBadImage(img) {
  const fallback = img?.getAttribute?.('data-fallback');
  if (fallback && !img.dataset.fallbackTried) {
    img.dataset.fallbackTried = '1';
    img.src = fallback;
    return;
  }
  const wasHero = !!img?.closest?.('.hero__frame');
  const inSheet = !!img?.closest?.('.bsheet__photo');
  dropBrokenPhoto(img);
  if (wasHero) $('hero').hidden = true;
  // The wrapper goes rather than just the figure, so the sheet is not left
  // holding a 4:3 block of page tint where the plate was.
  if (inSheet) document.getElementById('dishPhoto').hidden = true;
}

boot();
