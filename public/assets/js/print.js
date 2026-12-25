/* Builds the printable QR sheet.
 *
 * One card per location in config.locations, each carrying the link that the
 * guest's phone will open. The table number travels inside that link, which is
 * why a guest never types it in.
 *
 * Every link is built from config.qr.baseUrl, never from the host serving this
 * page. That is the whole difference between a sheet of working cards and a
 * stack of cards that each open "localhost:3000" on a guest's phone, and it is
 * why the sheet draws nothing at all when the address is missing.
 */

import { applyTheme, renderLogo, escapeHtml } from './theme.js';
import { makeI18n } from './i18n.js';
import { cardTarget } from './qr-links.js';
import { initPasswordReveals } from './password-reveal.js';

const $ = (id) => document.getElementById(id);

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

const state = { config: null, i18n: null };

/* Phase 6 sign-in loading label, one English-only block. */
const SIGNIN_TEXT = Object.freeze({
  signingIn: 'Signing in…'
});

/* Only the manager may read /qr.svg (AGENTS.md §4). The page checks the role to
   choose its screen; the server remains the authority that refuses the image. */
const PRINT_ROLES = ['manager'];

/* The type word for the second line on a printed card, read from the same copy
   the guest header and the board filter already use (guest.tableLabel /
   guest.roomLabel) rather than from a second table kept in step by hand here.
   A printed card outlives whatever the board happened to be showing, so the
   language is pinned by copy.cardLabelLanguage and this reads that one key
   directly - going through i18n.t() would follow the board instead. */
const locationWord = (config, kind, lang) => {
  const map = kind === 'room' ? config.copy?.guest?.roomLabel : config.copy?.guest?.tableLabel;
  return (typeof map === 'string' ? map : map?.[lang]) ?? '';
};

/**
 * The address codes carry, or '' when there is not one worth printing.
 *
 * Two things disqualify a base URL: nothing at all, and a loopback or private
 * address. The second is the quiet one - a sheet generated on a laptop and
 * printed correctly would still hand every guest a dead link, and the venue has
 * no way to tell from the card itself.
 */
function qrBase(config) {
  const raw = String(config.qr?.baseUrl ?? '').trim();
  if (!raw) return '';
  let url;
  try {
    url = new URL(raw);
  } catch {
    return '';
  }
  if (!/^https?:$/.test(url.protocol)) return '';
  /*
   * `new URL('http://[::1]:3000').hostname` is "[::1]" - the brackets are part of
   * the value - so they are stripped before comparing rather than being listed
   * twice in the tests below.
   */
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const unusable = host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
    host === '::1' || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  return unusable ? '' : url.origin;
}

async function boot() {
  const config = await api('/api/config').catch(() => null);
  if (!config) {
    $('main').innerHTML = '<p style="padding:40px;font-family:system-ui">Could not reach the server.</p>';
    return;
  }
  state.config = config;
  applyTheme(config);
  // A staff artefact: follows the language chosen on the service board, and
  // never guesses from the browser.
  state.i18n = makeI18n(config, { storageKey: 'gara.stafflang', detect: false });

  $('mark').innerHTML = renderLogo(config, { size: 24, tone: 'brassLight' });
  $('signinMark').innerHTML = renderLogo(config, { size: 38, tone: 'brassLight' });
  $('signinTitle').textContent = config.brand.name.en;
  $('signinSub').textContent = state.i18n.t('staff.loginTitle');
  $('venue').textContent = config.brand.name.en;
  $('sub').textContent = config.brand.address?.en ?? '';
  $('printBtn').textContent = state.i18n.t('staff.printButton');
  $('signinText').textContent = state.i18n.t('staff.printSignInHint');
  $('signinUserLabel').textContent = state.i18n.t('staff.username');
  $('signinPassLabel').textContent = state.i18n.t('staff.password');
  $('user').placeholder = state.i18n.t('staff.username');
  $('pw').placeholder = state.i18n.t('staff.password');
  $('go').textContent = state.i18n.t('staff.signIn');

  const { staff } = await api('/api/session').catch(() => ({ staff: null }));
  if (!staff) $('signin').hidden = false;
  else if (!PRINT_ROLES.includes(staff.role)) showDenied(staff);
  else showSheet();

  wire();
}

/*
 * A signed-in role that may not print the sheet gets a reason and a way back,
 * not a page of broken QR images. The `bar` (with its Print button) is hidden
 * too: offering Print on a forbidden sheet is a dead end.
 */
function showDenied(staff) {
  $('signin').hidden = true;
  $('sheet').hidden = true;
  $('bar').hidden = true;
  $('denied').hidden = false;
  $('deniedText').textContent = `${staff.name} cannot print QR codes. The QR sheet is for managers.`;
  $('deniedBack').textContent = 'Back to the service board';
}

function showSheet() {
  const { config, i18n } = state;
  $('signin').hidden = true;
  $('sheet').hidden = false;
  $('bar').hidden = false;

  $('sheetTitle').textContent = i18n.t('staff.printSheetTitle');

  const tables = config.locations?.tables ?? [];
  const rooms = config.locations?.rooms ?? [];
  $('sheetNote').textContent = config.brand.address?.en ?? '';
  /* The count is read off the two lists, never typed in: ten of each today is a
     decision the venue makes in config.json, and this line follows it. */
  $('sheetCount').textContent = i18n
    .t('staff.sheetCount')
    .replace('{tables}', String(tables.length))
    .replace('{rooms}', String(rooms.length));

  const base = qrBase(config);
  $('sheetBase').textContent = base || '';

  const groups = [
    { title: i18n.t('guest.tablesLabel'), kind: 'table', list: tables },
    { title: i18n.t('guest.roomsLabel'), kind: 'room', list: rooms }
  ];

  const usable = groups.filter((g) => g.list.length);
  if (!base) {
    $('sheetWarn').textContent = i18n.t('staff.noBaseUrl');
    $('sheetWarn').hidden = false;
  }

  $('grid').innerHTML = !base
    ? ''
    : usable
      .map(
        (g) => `
      <div class="pv__group" style="grid-column:1/-1;margin-top:6px;font-family:var(--font-display);font-weight:700;font-size:.8125rem;color:var(--ink-soft);border-bottom:1px solid var(--line);padding-bottom:5px">${escapeHtml(g.title)}</div>
      ${g.list.map((l) => cardHtml(l, g.kind, i18n, base)).join('')}`
      )
      .join('');
}

function cardHtml(loc, kind, i18n, base) {
  /*
   * The link the code carries. It is the public site's own query form -
   * BASE/?t=T6 - not the staff server's /t/T6 redirect, because the card must
   * work with no staff server involved. qr-links.js is the one place that
   * builds it, and scripts/verify-qr.js decodes the same form.
   */
  const target = cardTarget(base, { id: loc.id, kind });
  const qr = `/qr.svg?target=${encodeURIComponent(target)}&label=${encodeURIComponent(loc.label ?? loc.id)}`;

  const meta = loc.seats
    ? i18n.pick({ en: `${loc.seats} seats`, am: `${loc.seats} ወከቶች`, af: `${loc.seats} kutaa`, so: `${loc.seats} kursi` })
    : loc.floor ?? '';

  /*
   * A printed card outlives whatever language the staff board happened to be in,
   * so the second line is pinned rather than derived: the venue chooses one
   * script for its printed cards and it stays put. It is skipped when it would
   * just repeat the name.
   */
  const altLang = state.config.copy?.cardLabelLanguage ?? 'am';
  const word = locationWord(state.config, kind, altLang);
  const altText = word ? `${word} ${loc.number ?? loc.id}` : '';
  const alt = !altText || altText === (loc.label ?? loc.id) ? '' : altText;

  return `<article class="qcard">
    <p class="qcard__name">${escapeHtml(loc.label ?? loc.id)}</p>
    ${alt ? `<span class="qcard__alt" lang="${altLang}">${escapeHtml(alt)}</span>` : ''}
    <p class="qcard__meta">${escapeHtml([meta, loc.zone ?? ''].filter(Boolean).join(', '))}</p>
    <!-- Lazy loading is deliberately not used here. This page exists to be
         printed, and a code that never scrolled into view comes out of the
         printer as an empty square. -->
    <img class="qcard__qr" src="${qr}" alt="" width="148" height="148" decoding="sync">
    <p class="qcard__url">${escapeHtml(target.replace(/^https?:\/\//, ''))}</p>
    <p class="qcard__venue">${escapeHtml(state.config.brand.name.en)}</p>
  </article>`;
}

/* Printing is the one action on this page. Wait for every code image to settle
   first, or the browser can send a sheet with the last cards still blank. */
const whenImageSettles = (img) => new Promise((resolve) => {
  if (img.complete) return resolve();
  img.addEventListener('load', resolve, { once: true });
  img.addEventListener('error', resolve, { once: true });
});

async function printWhenReady() {
  const images = [...document.querySelectorAll('#grid img')];
  await Promise.all(images.map(whenImageSettles));
  window.print();
}

function wire() {
  $('printBtn').addEventListener('click', printWhenReady);

  /*
   * Whichever account the venue has on file. The sheet used to post one
   * hardcoded demo username with no field for it, so it only worked for this
   * project's staff list - a second venue could render the sheet and never sign
   * in to it. The credential is now whatever is typed, exactly as on the board,
   * and the server answers the same message for a wrong username as for a wrong
   * password so this form cannot be used to find account names.
   */
  $('signinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('err');
    const btn = $('go');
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
        body: JSON.stringify({ username: $('user').value.trim(), password: $('pw').value })
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? 'That username and password do not match.');
      }
      $('pw').value = '';
      /*
       * Read the session the sign-in just created. A waiter or kitchen account
       * can sign in here, but it still may not print the sheet; say so instead
       * of loading a sheet whose images the server will refuse.
       */
      const body = await res.json().catch(() => ({}));
      const staff = body.staff ?? null;
      if (staff && !PRINT_ROLES.includes(staff.role)) showDenied(staff);
      else showSheet();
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
}

const passwordReveal = initPasswordReveals();
window.addEventListener('pagehide', () => passwordReveal.reset());

boot();
