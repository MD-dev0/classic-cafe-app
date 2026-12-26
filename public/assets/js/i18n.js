/* Four-language plumbing. Every string the guest or staff sees comes from
 * data/config.json; this module only knows how to pick the right one and how to
 * remember the choice.
 */

const GUEST_KEY = 'gara.lang';
const STAFF_KEY = 'gara.stafflang';

/**
 * @param {object} config
 * @param {object} [options]
 * @param {string} [options.storageKey]  separate key per app, so a guest
 *   choosing Amharic on the table does not silently reconfigure the staff board
 * @param {boolean} [options.detect]     guess from the phone's language list.
 *   On for the guest app, off for the staff board: a waiter opening the board on
 *   a guest's phone should see the venue's own language, not the browser's guess
 */
export function makeI18n(config, { storageKey = GUEST_KEY, detect = true } = {}) {
  const all = config.copy?.languages ?? [{ code: 'en', label: 'EN', name: 'English' }];
  /*
   * A language can be fully written in the data and still not be offered. Oromo
   * and Somali copy is complete and kept; it is simply not shown to guests yet.
   * `languages` is what a screen offers, `allLanguages` is everything on file.
   */
  const languages = all.filter((l) => l.visible !== false);
  const fallback = config.copy?.defaultLanguage ?? languages[0].code;

  function resolve() {
    const fromUrl = new URLSearchParams(location.search).get('lang');
    if (fromUrl && languages.some((l) => l.code === fromUrl)) return fromUrl;
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved && languages.some((l) => l.code === saved)) return saved;
    } catch { /* private mode */ }
    if (!detect) return fallback;
    const nav = (navigator.languages ?? []).map((t) => t.slice(0, 2));
    const guess = nav.find((t) => languages.some((l) => l.code === t));
    return guess ?? fallback;
  }

  let current = resolve();
  const listeners = new Set();

  /*
   * The document language follows the chosen one.
   *
   * The markup ships lang="en" and nothing else ever changed it, so an Amharic
   * board or menu was announced by a screen reader in an English voice: right
   * words, wrong pronunciation, and no help from the browser's own translation
   * or hyphenation. One line here fixes both apps, because both build their
   * language from this module.
   *
   * It is deliberately not the thing that sizes Ethiopic: [lang='am'] in
   * base.css is scoped away from :root for that reason, so this attribute
   * cannot rescale every rem on the page.
   */
  const syncDocumentLang = () => {
    document.documentElement.lang = current;
  };
  syncDocumentLang();

  /** t('guest.sendOrder') — walks the copy tree. */
  function t(path) {
    const value = path.split('.').reduce((node, key) => (node == null ? undefined : node[key]), config.copy);
    if (value == null) return path;
    if (typeof value === 'string') return value;
    return value[current] ?? value[fallback] ?? Object.values(value)[0] ?? '';
  }

  /** name({ en: 'Buna', am: 'ቡና' }) — a menu item or category name. */
  function pick(map) {
    if (!map) return '';
    if (typeof map === 'string') return map;
    /*
     * An empty string is a missing translation, not a translation into silence.
     * Amharic descriptions are allowed to be unwritten (itemDescriptionLanguages
     * asks only for the languages the venue has real copy in), and `??` treated
     * `""` as present, so an Amharic guest got a blank line where the English
     * description should have fallen back. Whitespace is treated the same way.
     */
    const order = [current, fallback, ...Object.keys(map)];
    for (const code of order) {
      const value = map[code];
      if (typeof value === 'string' && value.trim()) return value;
    }
    return '';
  }

  const api = {
    languages,
    allLanguages: all,
    get current() { return current; },
    get code() { return current; },
    t,
    pick,
    /**
     * The second language to show under a name, as a preference order.
     *
     * Always resolves to a language other than the one on screen, so a guest
     * reading in Amharic is offered English rather than a second line repeating
     * what they can already read.
     */
    get secondaryLanguage() {
      const order = config.copy?.secondaryLanguages ?? ['en'];
      return order.find((code) => code !== current && languages.some((l) => l.code === code)) ?? '';
    },
    /** The secondary-language text for a name map, or '' when there is none. */
    secondaryOf(map) {
      const code = api.secondaryLanguage;
      if (!code || !map || typeof map === 'string') return '';
      return map[code] ?? '';
    },
    onChange(fn) { listeners.add(fn); },
    set(code) {
      if (!languages.some((l) => l.code === code) || code === current) return;
      current = code;
      syncDocumentLang();
      try { localStorage.setItem(storageKey, code); } catch { /* ignore */ }
      const url = new URL(location.href);
      url.searchParams.set('lang', code);
      history.replaceState(null, '', url);
      for (const fn of listeners) fn(code);
    }
  };
  return api;
}

/* ------------------------------------------------------------ formatting */

export function makeMoney(config) {
  const { symbol = '', decimals = 0 } = config.currency ?? {};
  return (amount) => {
    const n = Number(amount) || 0;
    const body = decimals > 0
      ? n.toFixed(decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
      : Math.round(n).toLocaleString('en-US');
    return symbol ? `${symbol} ${body}` : body;
  };
}

/** "4 min" / "1 hr 12" - short enough for a card corner. */
export function elapsed(fromIso, lang = 'en', fixedMs = null) {
  /*
   * fixedMs is the fulfilment case: elapsed(order.created_at) with no argument
   * would measure to NOW, which for a delivered order is a number that climbs all
   * evening. Passing the stored span freezes it at the recorded difference instead.
   */
  const ms = fixedMs ?? (Date.now() - new Date(fromIso).getTime());
  const mins = Math.max(0, Math.floor(ms / 60000));
  if (mins < 60) {
    if (lang === 'am') return `${mins} ደቂቃ`;
    return `${mins} min`;
  }
  if (lang === 'am') return 'ከ 1 ሰዓት በላይ';
  return 'over 1 hr';
}

/* ================================================================== timing */

/*
 * Everything below is shared by the board and the history page, and it exists as
 * one module precisely so those two cannot disagree.
 *
 * The bug it replaces: a delivered order was rendered with elapsed(created_at),
 * re-evaluated on every four-second poll, so a row that had been served forty
 * minutes ago read "40 min" and carried on climbing. It was measuring time since
 * the guest pressed Send on an order that was already finished.
 *
 * Two different questions, two different functions:
 *
 *   sinceSent()   - open work. created_at to NOW. Live, by definition.
 *   fulfilment()  - finished work. delivered_at minus created_at. Frozen.
 *
 * Neither ever reads updated_at. That column is re-stamped on every status write
 * including a step backwards, so it records when somebody last touched the order
 * rather than when the food arrived, and any display built on it is wrong the
 * moment a waiter corrects a mis-tap.
 *
 * Everything takes an i18n so that every user-facing word comes from the copy tree,
 * and so that a missing key returns the key rather than an English word invented
 * here.
 */

/** An order that is still open: how long since the guest pressed Send. */
export function sinceSent(createdAt, i18n) {
  if (!createdAt) return i18n.t('staff.notRecorded');
  return elapsed(createdAt, i18n.code);
}

/**
 * Actual fulfilment time for a delivered order: delivered_at - created_at.
 *
 * Returns null when either stamp is missing rather than substituting updated_at or
 * "now". An order delivered before this product recorded delivery times has no
 * honest duration, and the caller shows notRecorded for it. A duration computed
 * from a column that means something else is a plausible number that is wrong,
 * which is the exact failure this replaces.
 */
export function fulfilment(order, i18n) {
  if (!order?.delivered_at || !order?.created_at) return null;
  const ms = new Date(order.delivered_at).getTime() - new Date(order.created_at).getTime();
  if (!Number.isFinite(ms)) return null;
  return elapsed(order.created_at, i18n.code, ms);
}

/**
 * Exact delivery time as a member of staff reads a clock, in the venue's own
 * timezone. Second precision, because "when did this actually go out" is the whole
 * question the history page answers.
 */
export function deliveredClock(order, i18n) {
  if (!order?.delivered_at) return i18n.t('staff.notRecorded');
  return new Date(order.delivered_at).toLocaleTimeString([], {
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
}

/** Exact void time, same clock format as deliveredClock(). */
export function voidedClock(order, i18n) {
  if (!order?.voided_at) return i18n.t('staff.notRecorded');
  return new Date(order.voided_at).toLocaleTimeString([], {
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
}

/** Exact creation time, same convention as deliveredClock(). */
export function createdClock(order, i18n) {
  if (!order?.created_at) return i18n.t('staff.notRecorded');
  return new Date(order.created_at).toLocaleTimeString([], {
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
}

/** The calendar date a delivery happened on, for grouping and for the date filter. */
export function deliveredDate(order) {
  if (!order?.delivered_at) return '';
  const d = new Date(order.delivered_at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString();
}

/**
 * History event timestamp, matching readHistory()'s COALESCE(delivered_at,
 * voided_at): a completed order keeps its delivery time even after a void,
 * while a never-delivered voided order is dated and ordered by its void time.
 */
export function historyEventAt(order) {
  return order?.delivered_at || order?.voided_at || null;
}

/** Calendar date of the history event, using the same timestamp as the server. */
export function historyEventDate(order) {
  const at = historyEventAt(order);
  if (!at) return '';
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString();
}

/** Exact time of the history event, same format as deliveredClock(). */
export function historyEventClock(order, i18n) {
  const at = historyEventAt(order);
  if (!at) return i18n.t('staff.notRecorded');
  return new Date(at).toLocaleTimeString([], {
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
}

/** YYYY-MM-DD in local time, which is what an <input type="date"> produces. */
export function isoDate(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
