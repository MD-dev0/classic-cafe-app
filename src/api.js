import { readFileSync } from 'node:fs';
import {
  readMenu, db, nextOrderId, nowIso, readOrders, readOrder, readHistory, STATUSES, readSettings, writeSettings,
  setStockState, STOCK_STATES, readStock, audit
} from './db.js';
import { config, qrBaseUrl, demoMode, customerOrdering, DATA_DIR, ROOT, dataFile, reload } from './config.js';
import { qrToSVG } from './qr.js';
import {
  dataDirEditProblem, saveMenuFile, restoreMenuFile, PRICE_MIN, PRICE_MAX
} from './menu-store.js';
import { isSafeMenuPhotoName, savePhotoPair, validatePhotoPayload } from './menu-photos.js';
import { withGuestMenuImages } from './menu-images.js';
import {
  verifyPassword, createSession, destroySession, staffFromRequest, sessionCookie, SESSION_COOKIE,
  normalizeRole, hasRole, findStaff, listStaff, hashPassword, generateTemporaryPassword,
  PASSWORD_MIN_LENGTH, TEMP_PASSWORD_TTL_MS, isAccountLocked, temporaryPasswordExpired,
  clearLoginFailures, recordLoginFailure, applyOwnPassword, applyTemporaryPassword,
  unlockStaffAccount, destroySessionsFor
} from './auth.js';
import {
  clientIp, orderLimiter, OPEN_ORDER_LIMIT, publicMenuLimiter, PUBLIC_MENU_WINDOW_MS
} from './limits.js';

const json = (res, status, body, headers = {}) => {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers
  });
  res.end(payload);
};

async function readBody(req, limit = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('payload too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('invalid JSON');
  }
}

/*
 * Two 120 KB WebP files become roughly 320 KB of base64, plus JSON. The cap is
 * close enough to refuse a flood and high enough for the documented contract;
 * each photograph is checked against its own 120 KB ceiling after decoding.
 */
const MENU_EDIT_BODY_LIMIT = 512 * 1024;

const defaultLang = () => config().copy?.defaultLanguage ?? 'en';

/**
 * Everything the guest app needs to render itself: branding, copy in every
 * language, the currency, and the service settings. No secrets, no staff list.
 */
function publicConfig() {
  const c = config();
  return {
    brand: c.brand,
    colours: c.colours,
    type: c.type,
    currency: c.currency,
    copy: c.copy,
    service: {
      waitMinutes: c.service?.waitMinutes,
      noteCharacterLimit: c.service?.noteCharacterLimit,
      ticketPrefix: c.service?.ticketPrefix,
      /*
       * Whether the board has paused ordering. A guest can still read the whole
       * menu while this is on - they are not turned away, they just cannot send -
       * so the page needs to know, and the only honest place for it is here rather
       * than in a variable the guest page invented.
       */
      orderingPaused: readSettings().orderingPaused,
      /*
       * Slice 3A: whether the guest page may offer a cart at all. It is the
       * server's answer, not a value the page invents, so the page and the
       * endpoint cannot disagree. Only the literal true in config turns it on.
       */
      customerOrdering: customerOrdering(c)
    },
    locations: { tables: c.locations?.tables ?? [], rooms: c.locations?.rooms ?? [] },
    /*
     * The address the printed codes carry. It is sent to the print sheet so the
     * sheet can stamp the venue's real address into every code rather than
     * whatever host happened to be serving the browser - see public/assets/js/
     * print.js, which refuses to draw codes without it.
     *
     * qrBaseUrl() rather than c.qr.baseUrl, so PUBLIC_BASE_URL (or the legacy
     * QR_BASE_URL) reaches the sheet on this boot. The sheet still validates it:
     * an override that is not a public address draws nothing, exactly as a bad
     * value in the file does.
     */
    qr: { baseUrl: qrBaseUrl(c) },
    demo: { allowUnscannedDemo: !!c.demo?.allowUnscannedDemo },
    demoMode: demoMode()
  };
}

/** Pick one display string from a language map, using the venue's default. */
function publicMenuText(value, lang = defaultLang()) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const picked = value[lang] ?? value.en ?? Object.values(value).find(
      (entry) => typeof entry === 'string' && entry.trim()
    );
    return picked == null ? '' : String(picked);
  }
  return value == null ? '' : String(value);
}

/** The public menu slug rule, matching the built guest menu's slugs. */
function publicMenuSlug(name) {
  return String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Only manager-uploaded photographs are exposed here.
 *
 * Shipped /assets/photos/ paths and any other value stay private to the app and
 * come out as null. A server-generated /menu-photo/ card name yields its paired
 * -lg.webp large name; the guest site uses them when present and falls back to
 * its own built image otherwise.
 */
function publicMenuPhotos(imageUrl) {
  if (typeof imageUrl !== 'string' || !imageUrl.startsWith('/menu-photo/')) {
    return { cardPhotoUrl: null, largePhotoUrl: null };
  }
  const cardName = imageUrl.slice('/menu-photo/'.length);
  if (!isSafeMenuPhotoName(cardName) || cardName.endsWith('-lg.webp')) {
    return { cardPhotoUrl: null, largePhotoUrl: null };
  }
  return {
    cardPhotoUrl: `/menu-photo/${cardName}`,
    largePhotoUrl: `/menu-photo/${cardName.replace(/\.webp$/, '-lg.webp')}`
  };
}

/** The exact public guest-menu payload: venue brand, categories and dishes only. */
function publicMenuView() {
  const c = config();
  const brand = c.brand ?? {};
  const openHours = brand.openHours && typeof brand.openHours === 'object' ? brand.openHours : {};
  const socialSource = brand.social && typeof brand.social === 'object' ? brand.social : {};
  const social = {};
  for (const network of ['instagram', 'facebook', 'tiktok', 'telegram']) {
    const handle = socialSource[network];
    social[network] = typeof handle === 'string' ? handle.trim() : '';
  }
  const configuredZone = brand.timezone ?? c.timezone;
  const menu = readMenu();
  return {
    brand: {
      name: publicMenuText(brand.name),
      hours: {
        open: typeof openHours.open === 'string' ? openHours.open.trim() : '',
        close: typeof openHours.close === 'string' ? openHours.close.trim() : ''
      },
      timezone: typeof configuredZone === 'string' && configuredZone.trim()
        ? configuredZone.trim()
        : 'Africa/Addis_Ababa',
      social,
      creditUrl: typeof brand.creditUrl === 'string' ? brand.creditUrl.trim() : ''
    },
    categories: menu.categories.map((cat) => ({
      id: String(cat.id),
      name: publicMenuText(cat.name)
    })),
    items: menu.items.map((item) => ({
      id: item.id,
      slug: publicMenuSlug(publicMenuText(item.name, 'en')),
      categoryId: item.category,
      name: publicMenuText(item.name),
      price: item.price,
      ...publicMenuPhotos(item.image_url),
      stock: item.available ? item.stockState : 'finished'
    })),
    updatedAt: nowIso()
  };
}

/** Resolve a table/room id from the QR link against the configured locations. */
function resolveLocation(raw) {
  if (!raw) return null;
  const wanted = String(raw).trim().toLowerCase();
  const all = [
    ...(config().locations?.tables ?? []).map((t) => ({ ...t, kind: 'table' })),
    ...(config().locations?.rooms ?? []).map((r) => ({ ...r, kind: 'room' }))
  ];
  return all.find((l) => String(l.id).toLowerCase() === wanted) ?? null;
}

/** A staff order's place is a configured table; rooms are legacy/hotel only. */
function resolveTable(raw) {
  const location = resolveLocation(raw);
  return location?.kind === 'table' ? location : null;
}

/** The human place on a receipt: "Table 4", "Takeaway", or a legacy room. */
function placeLabel(order) {
  const type = order.order_type ?? 'table';
  if (type === 'takeaway') return 'Takeaway';
  const group = type === 'room' ? config().locations?.rooms : config().locations?.tables;
  const place = (group ?? []).find(
    (entry) => String(entry.id).toLowerCase() === String(order.table_or_room).toLowerCase()
  );
  return String(place?.label ?? order.table_or_room ?? '');
}

/** What a receipt needs, and nothing else: no status, note or guest fields. */
function receiptView(order) {
  const c = config();
  return {
    id: order.id,
    type: order.order_type ?? 'table',
    place: placeLabel(order),
    created_at: order.created_at,
    items: order.items.map((line) => ({
      menu_item_id: line.menu_item_id,
      quantity: line.quantity,
      name: line.name,
      price: line.price,
      line_total: line.line_total
    })),
    total: order.total,
    currency: c.currency ?? null,
    brand: c.brand?.name ?? null,
    created_by: order.created_by ?? null,
    created_by_name: order.created_by_name ?? null,
    voided_at: order.voided_at ?? null,
    voided_by: order.voided_by ?? null,
    voided_by_name: order.voided_by_name ?? null,
    void_reason: order.void_reason ?? null
  };
}

/**
 * Apply one availability change and audit it in the same transaction.
 *
 * Both availability routes end here, so the old binary route cannot skip the
 * audit row and the two routes cannot disagree about what "finished" means. A
 * request for an id that is not on the menu rolls back and returns 404: a silent
 * success would leave the board showing a state the database never accepted.
 */
function applyAvailability(res, ctx, id, state) {
  if (!STOCK_STATES.includes(state)) {
    return json(res, 400, {
      error: 'state must be available, low or finished',
      code: 'BAD_STOCK_STATE'
    });
  }

  let result;
  db.exec('BEGIN IMMEDIATE');
  try {
    result = setStockState(id, state);
    if (!result) {
      db.exec('ROLLBACK');
      return json(res, 404, { error: 'no such menu item', code: 'NO_SUCH_ITEM' });
    }
    if (result.previous !== state) {
      audit({
        actor: ctx.staff.username,
        actorName: ctx.staff.name,
        role: ctx.staff.role,
        action: 'menu.availability_changed',
        subject: String(id),
        before: { state: result.previous },
        after: { state, name: result.name }
      });
    }
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }

  return json(res, 200, {
    menu_item_id: result.menu_item_id,
    stockState: result.stock_state,
    sold_out: result.sold_out,
    available: result.available
  });
}

/* ------------------------------------------------------------- handlers */

const routes = [
  {
    method: 'GET',
    path: /^\/api\/config$/,
    handle: (req, res) => json(res, 200, publicConfig())
  },

  {
    /*
     * The guest site's menu feed. Read-only, no login and no private fields:
     * the payload is built from the brand whitelist above and menu rows, never
     * from STAFF, ORDERS or venue settings. It is cached by the browser for 30
     * seconds, and each address has its own request window so a hand-made flood
     * cannot hammer the database.
     */
    method: 'GET',
    path: /^\/api\/public\/menu$/,
    handle: (req, res) => {
      const ip = clientIp(req);
      if (publicMenuLimiter.isLimited(ip)) {
        return json(
          res,
          429,
          { error: 'too many menu requests from this address', code: 'RATE_LIMITED' },
          { 'retry-after': String(Math.max(1, Math.ceil(PUBLIC_MENU_WINDOW_MS / 1000))) }
        );
      }
      publicMenuLimiter.record(ip);
      json(res, 200, publicMenuView(), { 'cache-control': 'public, max-age=30' });
    }
  },

  {
    method: 'GET',
    path: /^\/api\/menu$/,
    /*
     * photo_note is the venue's private shoot list. It stays in the database and
     * in data/menu.json, but it is stripped here so it never reaches a guest's
     * browser - not even in the network tab. Anything internal to the venue is
     * removed at this boundary rather than left for each screen to remember.
     */
    handle: (req, res) => {
      const menu = readMenu();
      json(res, 200, {
        categories: menu.categories,
        items: menu.items.map(({ photoNote, ...item }) => item)
      });
    }
  },

  {
    method: 'POST',
    path: /^\/api\/orders$/,
    handle: async (req, res) => {
      /*
       * Slice 3A: customer ordering is off and fails closed. This is the first
       * thing the route does, before the body is read or a location resolved, so
       * a hand-made request gets the same refusal as the page and nothing about
       * the venue leaks through a different error. The legacy handler below stays
       * in place for the recorded exception in AGENTS.md rule 17; it is
       * unreachable while this returns.
       */
      if (!customerOrdering()) {
        return json(res, 403, {
          error: 'customer ordering is off; please order with staff',
          code: 'CUSTOMER_ORDERING_OFF'
        });
      }

      const body = await readBody(req);
      const location = resolveLocation(body.location);
      if (!location) {
        return json(res, 400, { error: 'unknown table or room', code: 'BAD_LOCATION' });
      }

      /*
       * Ordering paused from the board. This is checked here and not only in the
       * page, because a guest who loaded the menu before the pause is still
       * holding a Send button, and a switch that only hides a button is a switch
       * that a stale page walks straight past.
       */
      if (readSettings().orderingPaused) {
        return json(res, 503, { error: 'the kitchen is not taking orders just now', code: 'ORDERING_PAUSED' });
      }

      /*
       * Five accepted orders per address in ten minutes. This is checked before
       * any work is written, so a refused request leaves no trace in the kitchen.
       * The guest app has the same message in its own language; the English here
       * is for anyone calling the API directly.
       */
      const ip = clientIp(req);
      if (demoMode() && orderLimiter.isLimited(ip)) {
        return json(res, 429, {
          error: 'too many orders from this address - please wait a few minutes',
          code: 'RATE_LIMITED'
        });
      }

      const lines = Array.isArray(body.items) ? body.items : [];
      const cleaned = [];
      for (const line of lines) {
        const id = Number(line.menu_item_id);
        const qty = Math.max(0, Math.min(50, Math.floor(Number(line.quantity) || 0)));
        if (!Number.isInteger(id) || qty < 1) continue;
        /*
         * The venue flag and the floor state, because "available" is what the
         * file says and `stock_state` is what the floor said: a dish is
         * orderable only when the file lists it and the floor has not marked it
         * finished. Low is a warning, not a refusal. The check is per line and
         * returns on the first refusal, so an order containing a finished dish
         * is never half-written.
         */
        const item = db
          .prepare('SELECT id, name, price, available, stock_state FROM MENU_ITEMS WHERE id = ?')
          .get(id);
        if (!item) continue;
        if (!item.available || item.stock_state === 'finished') {
          return json(res, 409, { error: `${item.name} is finished today`, code: 'SOLD_OUT', menu_item_id: id });
        }
        /*
         * The price is read once, here, and carried onto the line. It is the
         * price this order is being placed at, so it is what the line is charged
         * and what every total is later computed from - a later edit to the menu
         * file must not be able to restate an order that has already been sent.
         */
        const existing = cleaned.find((c) => c.menu_item_id === id);
        if (existing) existing.quantity = Math.min(50, existing.quantity + qty);
        else cleaned.push({ menu_item_id: id, quantity: qty, unit_price: item.price });
      }
      if (!cleaned.length) {
        return json(res, 400, { error: 'empty order', code: 'EMPTY' });
      }

      /*
       * Forty open orders is the other ceiling. "Open" means not delivered:
       * new, preparing and ready are all still the kitchen's work. The count is
       * read from the database, so it survives a restart and is shared by every
       * guest on every address.
       */
      const openOrders = db
        .prepare("SELECT COUNT(*) AS n FROM ORDERS WHERE status IN ('new','preparing','ready') AND voided_at IS NULL")
        .get().n;
      if (demoMode() && openOrders >= OPEN_ORDER_LIMIT) {
        return json(res, 503, {
          error: 'the kitchen has a lot of open orders right now - please try again in a few minutes',
          code: 'TOO_MANY_OPEN'
        });
      }

      const c = config();
      const id = nextOrderId(c.service?.ticketPrefix ?? 'GH');
      const stamp = nowIso();
      const lang = String(body.lang ?? defaultLang()).slice(0, 5);
      const note = String(body.note ?? '').trim().slice(0, c.service?.noteCharacterLimit ?? 180);

      // Wait time scales with how much is already in the kitchen, so the number
      // the guest is shown stays honest as the room fills up.
      const open = db
        .prepare("SELECT COUNT(*) AS n FROM ORDERS WHERE status IN ('new','preparing') AND voided_at IS NULL")
        .get().n;
      const wait = estimateWait(open, cleaned.reduce((n, c2) => n + c2.quantity, 0));

      const insertOrder = db.prepare(
        'INSERT INTO ORDERS (id, table_or_room, order_type, status, created_at, updated_at, note, guest_language, wait_minutes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      );
      const insertLine = db.prepare(
        'INSERT INTO ORDER_ITEMS (order_id, menu_item_id, quantity, unit_price) VALUES (?, ?, ?, ?)'
      );

      db.exec('BEGIN');
      try {
        insertOrder.run(id, location.id, location.kind, 'new', stamp, stamp, note, lang, wait);
        for (const line of cleaned) {
          insertLine.run(id, line.menu_item_id, line.quantity, line.unit_price);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      // Only an order that actually reached the kitchen counts against the window.
      orderLimiter.record(ip);

      const order = readOrders({ since: '' }).find((o) => o.id === id);
      json(res, 201, { order, wait_minutes: wait });
    }
  },

  {
    /*
     * Staff order entry. The signed-in person is the creator; the body cannot
     * name them, price a line or choose the total. Table and takeaway only:
     * `room` belongs to legacy guest orders and hotel mode (V4).
     *
     * The number, the order, its lines and the order.created audit entry are one
     * synchronous BEGIN IMMEDIATE transaction, so two staff sending at the same
     * time get two different numbers and neither can leave half an order behind.
     */
    method: 'POST',
    path: /^\/api\/staff\/orders$/,
    staffOnly: true,
    roles: ['waiter', 'manager'],
    handle: async (req, res, ctx) => {
      const body = await readBody(req);
      const input = body && typeof body === 'object' ? body : {};
      const c = config();
      const type = String(input.type ?? '').trim().toLowerCase();
      if (type !== 'table' && type !== 'takeaway') {
        return json(res, 400, { error: 'type must be table or takeaway', code: 'BAD_TYPE' });
      }

      let location = null;
      if (type === 'table') {
        location = resolveTable(input.location);
        if (!location) {
          return json(res, 400, { error: 'unknown table', code: 'BAD_LOCATION' });
        }
      } else if (input.location != null && String(input.location).trim() !== '') {
        return json(res, 400, { error: 'a takeaway order has no table', code: 'BAD_LOCATION' });
      }

      const rawLines = Array.isArray(input.items) ? input.items : [];
      if (!rawLines.length) {
        return json(res, 400, { error: 'empty order', code: 'EMPTY' });
      }

      const getItem = db.prepare(
        'SELECT id, name, price, available, retired, stock_state FROM MENU_ITEMS WHERE id = ?'
      );
      const lines = [];
      for (const line of rawLines) {
        const itemId = Number(line?.id);
        const quantity = Number(line?.quantity);
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
          return json(res, 400, { error: 'quantity must be between 1 and 50', code: 'BAD_QUANTITY' });
        }
        if (!Number.isInteger(itemId)) {
          return json(res, 400, { error: 'unknown dish', code: 'UNKNOWN_ITEM' });
        }
        const item = getItem.get(itemId);
        if (!item) {
          return json(res, 400, { error: 'unknown dish', code: 'UNKNOWN_ITEM', menu_item_id: itemId });
        }
        if (item.retired || !item.available) {
          return json(res, 409, {
            error: `${item.name} is not available`,
            code: 'UNAVAILABLE',
            menu_item_id: itemId
          });
        }
        if (item.stock_state === 'finished') {
          return json(res, 409, {
            error: `${item.name} is finished today`,
            code: 'SOLD_OUT',
            menu_item_id: itemId
          });
        }
        const existing = lines.find((entry) => entry.menu_item_id === itemId);
        if (existing) {
          existing.quantity += quantity;
          if (existing.quantity > 50) {
            return json(res, 400, { error: 'quantity must be between 1 and 50', code: 'BAD_QUANTITY' });
          }
        } else {
          lines.push({ menu_item_id: itemId, quantity, unit_price: item.price });
        }
      }

      const configuredLimit = Number(c.service?.noteCharacterLimit);
      const limit = Number.isFinite(configuredLimit) ? configuredLimit : 180;
      const note = String(input.note ?? '').trim();
      if (note.length > limit) {
        return json(res, 400, {
          error: `the kitchen note is longer than ${limit} characters`,
          code: 'NOTE_TOO_LONG'
        });
      }

      const prefix = String(c.service?.ticketPrefix ?? '').trim();
      if (!prefix) {
        return json(res, 500, {
          error: 'service.ticketPrefix is not configured',
          code: 'NO_TICKET_PREFIX'
        });
      }

      const place = type === 'takeaway' ? '' : location.id;
      const placeForAudit = type === 'takeaway' ? 'Takeaway' : String(location.label ?? location.id);
      const itemCount = lines.reduce((n, line) => n + line.quantity, 0);
      const total = lines.reduce((n, line) => n + line.unit_price * line.quantity, 0);
      const insertOrder = db.prepare(`
        INSERT INTO ORDERS
          (id, table_or_room, order_type, status, created_at, updated_at, note,
           guest_language, wait_minutes, created_by, created_by_name)
        VALUES (?, ?, ?, 'new', ?, ?, ?, '', 0, ?, ?)
      `);
      const insertLine = db.prepare(
        'INSERT INTO ORDER_ITEMS (order_id, menu_item_id, quantity, unit_price) VALUES (?, ?, ?, ?)'
      );

      let id;
      db.exec('BEGIN IMMEDIATE');
      try {
        id = nextOrderId(prefix);
        const stamp = nowIso();
        insertOrder.run(
          id, place, type, stamp, stamp, note, ctx.staff.username, ctx.staff.name
        );
        for (const line of lines) {
          insertLine.run(id, line.menu_item_id, line.quantity, line.unit_price);
        }
        audit({
          actor: ctx.staff.username,
          actorName: ctx.staff.name,
          role: ctx.staff.role,
          action: 'order.created',
          subject: id,
          after: { type, place: placeForAudit, item_count: itemCount, total }
        });
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      json(res, 201, { order: readOrder(id) });
    }
  },

  {
    method: 'GET',
    path: /^\/api\/orders$/,
    staffOnly: true,
    roles: ['waiter', 'kitchen', 'manager'],
    handle: (req, res, ctx) => {
      const since = ctx.url.searchParams.get('since');
      json(res, 200, { orders: readOrders({ since: since || null }) });
    }
  },

  {
    /*
     * The receipt read. Waiter and manager only; kitchen and owner get 403
     * before this runs. An order with no created_by is a guest or legacy order
     * and has no receipt. Opening a receipt writes nothing.
     */
    method: 'GET',
    path: /^\/api\/orders\/([^/]+)$/,
    staffOnly: true,
    roles: ['waiter', 'manager'],
    handle: (req, res, ctx) => {
      const order = readOrder(decodeURIComponent(ctx.match[1]));
      if (!order) return json(res, 404, { error: 'no such order', code: 'NOT_FOUND' });
      if (!order.created_by) {
        return json(res, 409, {
          error: 'this order has no receipt',
          code: 'RECEIPT_NOT_AVAILABLE'
        });
      }
      json(res, 200, { order: receiptView(order) });
    }
  },

  {
    /*
     * Record a print. The count and the audit insert share one BEGIN IMMEDIATE
     * transaction, so two simultaneous first taps cannot both be "first": one
     * writes receipt.printed / 1, the other receipt.reprinted / 2.
     *
     * Opening a receipt does not count; a cancelled print dialog does, because
     * the tap is what this records. Printing from the browser menu is not seen.
     */
    method: 'POST',
    path: /^\/api\/orders\/([^/]+)\/print$/,
    staffOnly: true,
    roles: ['waiter', 'manager'],
    handle: (req, res, ctx) => {
      const id = decodeURIComponent(ctx.match[1]);
      let failure = null;
      let result = null;

      db.exec('BEGIN IMMEDIATE');
      try {
        const order = readOrder(id);
        if (!order) {
          failure = { status: 404, body: { error: 'no such order', code: 'NOT_FOUND' } };
        } else if (order.voided_at) {
          failure = {
            status: 409,
            body: { error: 'a voided order cannot be printed', code: 'ORDER_VOIDED' }
          };
        } else if (!order.created_by) {
          failure = {
            status: 409,
            body: { error: 'this order has no receipt', code: 'RECEIPT_NOT_AVAILABLE' }
          };
        } else {
          const prior = db
            .prepare(`
              SELECT COUNT(*) AS n
                FROM AUDIT_LOG
               WHERE subject = ? AND action IN ('receipt.printed', 'receipt.reprinted')
            `)
            .get(id).n;
          const printNumber = prior + 1;
          audit({
            actor: ctx.staff.username,
            actorName: ctx.staff.name,
            role: ctx.staff.role,
            action: prior === 0 ? 'receipt.printed' : 'receipt.reprinted',
            subject: id,
            after: { print_number: printNumber }
          });
          const at = db
            .prepare('SELECT at FROM AUDIT_LOG WHERE id = last_insert_rowid()')
            .get().at;
          result = { reprint: prior > 0, print_number: printNumber, at };
        }
        db.exec(failure ? 'ROLLBACK' : 'COMMIT');
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
        throw err;
      }

      if (failure) return json(res, failure.status, failure.body);
      json(res, 200, result);
    }
  },

  {
    /*
     * Manager-only void with a mandatory 3-200 character reason. The order row
     * and its lines are kept; only the four void columns are set, once. The
     * actor is taken from the session and never from the request body. The
     * existence/voided check, write and audit entry share one BEGIN IMMEDIATE
     * transaction, so a repeat or a concurrent void cannot overwrite the first
     * actor or reason, and a refused request writes nothing.
     */
    method: 'POST',
    path: /^\/api\/orders\/([^/]+)\/void$/,
    staffOnly: true,
    roles: ['manager'],
    handle: async (req, res, ctx) => {
      const id = decodeURIComponent(ctx.match[1]);
      const body = await readBody(req);
      const rawReason = body?.reason;
      const reason = typeof rawReason === 'string' ? rawReason.trim() : '';
      if (!reason) {
        return json(res, 400, { error: 'a reason is required', code: 'REASON_REQUIRED' });
      }
      if (reason.length < 3) {
        return json(res, 400, {
          error: 'the reason must be at least 3 characters',
          code: 'REASON_TOO_SHORT'
        });
      }
      if (reason.length > 200) {
        return json(res, 400, {
          error: 'the reason must be 200 characters or fewer',
          code: 'REASON_TOO_LONG'
        });
      }

      let failure = null;
      let result = null;
      db.exec('BEGIN IMMEDIATE');
      try {
        const order = db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(id);
        if (!order) {
          failure = { status: 404, body: { error: 'no such order', code: 'NOT_FOUND' } };
        } else if (order.voided_at) {
          failure = {
            status: 409,
            body: { error: 'that order is already voided', code: 'ALREADY_VOIDED' }
          };
        } else {
          const stamp = nowIso();
          const changed = db.prepare(`
            UPDATE ORDERS
               SET voided_at = ?,
                   voided_by = ?,
                   voided_by_name = ?,
                   void_reason = ?
             WHERE id = ? AND voided_at IS NULL
          `).run(stamp, ctx.staff.username, ctx.staff.name, reason, id);
          if (changed.changes !== 1) throw new Error('the order was not voided');
          audit({
            actor: ctx.staff.username,
            actorName: ctx.staff.name,
            role: ctx.staff.role,
            action: 'order.voided',
            subject: id,
            before: {
              status: order.status,
              delivered_at: order.delivered_at ?? null,
              voided_at: null,
              voided_by: null,
              voided_by_name: null,
              void_reason: null
            },
            after: {
              status: order.status,
              delivered_at: order.delivered_at ?? null,
              voided_at: stamp,
              voided_by: ctx.staff.username,
              voided_by_name: ctx.staff.name,
              void_reason: reason,
              reason
            }
          });
          result = readOrder(id);
        }
        db.exec(failure ? 'ROLLBACK' : 'COMMIT');
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
        throw err;
      }

      if (failure) return json(res, failure.status, failure.body);
      json(res, 200, { order: result });
    }
  },

  {
    method: 'POST',
    path: /^\/api\/orders\/([^/]+)\/status$/,
    staffOnly: true,
    roles: ['waiter', 'kitchen', 'manager'],
    handle: async (req, res, ctx) => {
      const id = decodeURIComponent(ctx.match[1]);
      const body = await readBody(req);
      const next = String(body.status ?? '');
      if (!STATUSES.includes(next)) {
        return json(res, 400, {
          error: `status must be one of ${STATUSES.join(', ')}`,
          code: 'INVALID_STATUS'
        });
      }

      /*
       * Every decision uses the row re-read inside BEGIN IMMEDIATE. A void that
       * committed first is seen here and refused with ORDER_VOIDED; a status
       * move that committed first is seen by a later void. Either way the order
       * is never both voided and moved on a stale read, and a refused move
       * writes no audit row.
       */
      let failure = null;
      db.exec('BEGIN IMMEDIATE');
      try {
        const order = db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(id);
        if (!order) {
          failure = { status: 404, body: { error: 'no such order', code: 'NOT_FOUND' } };
        } else if (order.voided_at) {
          failure = {
            status: 409,
            body: { error: 'a voided order cannot change status', code: 'ORDER_VOIDED' }
          };
        } else if (order.status === next) {
          /*
           * Repeating the current status is not a transition. It is refused rather
           * than answered 200, so a stale board cannot quietly claim a move that
           * never happened.
           */
          failure = {
            status: 409,
            body: { error: 'that order is already in that status', code: 'STATUS_UNCHANGED' }
          };
        } else {
          /*
           * The role matrix decides the move, not the button that sent it. A waiter
           * may only finish food that is Ready; the kitchen owns New -> Preparing
           * and Preparing -> Ready and stops there; the manager may do all of those
           * and may step a mis-tap backwards. A pair that is not listed here -
           * including a jump such as New -> Completed invented by hand - is an
           * invalid transition, not a role refusal.
           */
          const from = order.status;
          const allowed = MOVE_ROLES[`${from}>${next}`];
          if (!allowed) {
            failure = {
              status: 409,
              body: { error: 'that is not a valid status transition', code: 'INVALID_TRANSITION' }
            };
          } else if (!allowed.includes(ctx.staff.role)) {
            failure = {
              status: 403,
              body: { error: 'your role cannot make that change', code: 'FORBIDDEN' }
            };
          } else {
            /*
             * The status write and its audit entry are one transaction: a status that
             * moved with no record, or a record with no move, is not a state this
             * server can leave behind. delivered_at stays WRITE-ONCE, so a back-step
             * keeps the first honest delivery time; updated_at keeps its existing
             * meaning, last modification, and moves on every write including a step
             * backwards. Nothing that displays a delivery time may read updated_at.
             */
            const stamp = nowIso();
            const action = isBackward(from, next)
              ? 'order.status.corrected'
              : `order.status.${STATUS_AUDIT_NAMES[next] ?? next}`;
            const changed = db.prepare(`
              UPDATE ORDERS
                 SET status = ?,
                     updated_at = ?,
                     delivered_at = CASE
                       WHEN ? = 'delivered' THEN COALESCE(delivered_at, ?)
                       ELSE delivered_at
                     END
               WHERE id = ? AND voided_at IS NULL
            `).run(next, stamp, next, stamp, id);
            if (changed.changes !== 1) throw new Error('the status was not changed');
            audit({
              actor: ctx.staff.username,
              actorName: ctx.staff.name,
              role: ctx.staff.role,
              action,
              subject: id,
              before: { from },
              after: { to: next }
            });
          }
        }
        db.exec(failure ? 'ROLLBACK' : 'COMMIT');
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
        throw err;
      }

      if (failure) return json(res, failure.status, failure.body);
      json(res, 200, { order: hydrate(id) });
    }
  },

  {
    method: 'GET',
    path: /^\/api\/menu\/stock$/,
    staffOnly: true,
    roles: ['waiter', 'kitchen', 'manager'],
    handle: (req, res) => {
      /*
       * The guest menu with both availability flags spelled out, for the board's
       * per-dish switches. Staff-only, because the two flags apart are the
       * venue's own working state and there is nothing a guest needs of them.
       */
      const flags = readStock();
      const menu = readMenu();
      json(res, 200, {
        categories: menu.categories,
        items: withGuestMenuImages(menu.items.map((item) => {
          const f = flags.get(item.id) ?? { stockState: 'available', available: false };
          return {
            ...item,
            stockState: f.stockState,
            soldOut: f.stockState === 'finished',
            available: f.available && f.stockState !== 'finished'
          };
        }))
      });
    }
  },

  {
    /*
     * Manager menu editing: price and photograph only.
     *
     * Names, descriptions, sections, adding and deleting dishes stay out of
     * this slice, and the request body is never allowed to say which file to
     * write or what a dish is called. The master copy is DATA_DIR/menu.json;
     * MENU_ITEMS is updated in the same save so the board, composer and guest
     * menu see the change on their next fetch, without a restart.
     *
     * The role gate above runs before this handler, so anonymous callers get
     * 401 and waiter, kitchen, owner and unknown roles get 403 before the body
     * is read. The session cookie is the existing HttpOnly, SameSite=Strict one
     * every other staff write uses.
     */
    method: 'PATCH',
    path: /^\/api\/menu\/items\/([^/]+)$/,
    staffOnly: true,
    roles: ['manager'],
    handle: async (req, res, ctx) => {
      const id = Number(ctx.match[1]);
      if (!Number.isInteger(id) || id < 1) {
        return json(res, 400, {
          error: 'menu item id must be a positive whole number',
          code: 'BAD_ITEM_ID'
        });
      }

      /*
       * The default DATA_DIR is inside the repository. The café folder is not,
       * and this editor refuses to write anywhere else: never data/, demo/ or
       * public/. The refusal happens before the body is read or a file named.
       */
      const guard = dataDirEditProblem(DATA_DIR, ROOT);
      if (guard) {
        return json(res, 409, { error: guard, code: 'DATA_DIR_NOT_WRITABLE' });
      }

      const row = db
        .prepare('SELECT id, name, price, image_url, retired FROM MENU_ITEMS WHERE id = ?')
        .get(id);
      if (!row || row.retired) {
        return json(res, 404, { error: 'no such menu item', code: 'NO_SUCH_ITEM' });
      }

      let body;
      try {
        body = await readBody(req, MENU_EDIT_BODY_LIMIT);
      } catch {
        return json(res, 413, {
          error: 'the photo upload is too large',
          code: 'PAYLOAD_TOO_LARGE'
        });
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return json(res, 400, {
          error: 'send a price, a photo, or both',
          code: 'BAD_BODY'
        });
      }

      const hasPrice = Object.prototype.hasOwnProperty.call(body, 'price');
      const hasPhoto = Object.prototype.hasOwnProperty.call(body, 'photo');
      if (!hasPrice && !hasPhoto) {
        return json(res, 400, {
          error: 'send a price, a photo, or both',
          code: 'NOTHING_TO_CHANGE'
        });
      }

      let nextPrice = row.price;
      if (hasPrice) {
        if (
          typeof body.price !== 'number' ||
          !Number.isInteger(body.price) ||
          body.price < PRICE_MIN ||
          body.price > PRICE_MAX
        ) {
          return json(res, 400, {
            error: `price must be a whole number of birr from ${PRICE_MIN} to ${PRICE_MAX}`,
            code: 'BAD_PRICE'
          });
        }
        nextPrice = body.price;
      }

      const currentPhoto = row.image_url ?? null;
      let nextPhoto = currentPhoto;
      let photoBuffers = null;
      if (hasPhoto) {
        if (body.photo === null) {
          nextPhoto = null;
        } else {
          const checked = validatePhotoPayload(body.photo);
          if (checked.error) {
            return json(res, checked.error.status ?? 400, {
              error: checked.error.message,
              code: checked.error.code
            });
          }
          photoBuffers = checked;
        }
      }

      const photoWillChange = hasPhoto && (photoBuffers !== null || currentPhoto !== null);
      if (nextPrice === row.price && !photoWillChange) {
        return json(res, 200, {
          item: { id: row.id, price: row.price, image_url: currentPhoto },
          changed: []
        });
      }

      let oldBytes;
      let menu;
      try {
        oldBytes = readFileSync(dataFile('menu.json'));
        menu = JSON.parse(oldBytes.toString('utf8'));
      } catch {
        return json(res, 500, {
          error: 'the menu file could not be read',
          code: 'MENU_NOT_READABLE'
        });
      }

      const entry = (menu.items ?? []).find((item) => Number(item.id) === id);
      if (!entry) {
        return json(res, 404, { error: 'no such menu item', code: 'NO_SUCH_ITEM' });
      }

      const changed = [];
      if (hasPrice && nextPrice !== row.price) {
        entry.price = nextPrice;
        changed.push('price');
      }

      let photoChanged = false;
      if (hasPhoto) {
        if (photoBuffers) {
          let saved;
          try {
            saved = savePhotoPair({
              dataDir: DATA_DIR,
              id,
              card: photoBuffers.card,
              large: photoBuffers.large
            });
          } catch {
            return json(res, 500, {
              error: 'the photo could not be written',
              code: 'PHOTO_WRITE_FAILED'
            });
          }
          nextPhoto = saved.imageUrl;
          entry.photo = saved.imageUrl;
          delete entry.image_url;
          photoChanged = true;
        } else if (currentPhoto !== null) {
          delete entry.photo;
          delete entry.image_url;
          photoChanged = true;
        }
      }
      if (photoChanged) changed.push('photo');

      try {
        saveMenuFile({ dataDir: DATA_DIR, oldBytes, menu });
      } catch {
        return json(res, 500, {
          error: 'the menu file could not be written; the old menu is untouched',
          code: 'MENU_WRITE_FAILED'
        });
      }

      /*
       * The file is the master. The database is updated only after the file is
       * safely in place, and the audit rows share that transaction. If the
       * database save fails, the old file is put back atomically so the restart
       * seed cannot pick up a half-saved edit.
       */
      try {
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare('UPDATE MENU_ITEMS SET price = ?, image_url = ? WHERE id = ?')
            .run(nextPrice, nextPhoto, id);
          if (changed.includes('price')) {
            audit({
              actor: ctx.staff.username,
              actorName: ctx.staff.name,
              role: ctx.staff.role,
              action: 'menu.price_changed',
              subject: String(id),
              before: { price: row.price },
              after: { price: nextPrice }
            });
          }
          if (changed.includes('photo')) {
            audit({
              actor: ctx.staff.username,
              actorName: ctx.staff.name,
              role: ctx.staff.role,
              action: 'menu.photo_changed',
              subject: String(id),
              before: { photo: currentPhoto },
              after: { photo: nextPhoto }
            });
          }
          db.exec('COMMIT');
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
      } catch {
        try {
          restoreMenuFile({ dataDir: DATA_DIR, bytes: oldBytes });
        } catch {
          /* The snapshot is still on disk; the response names the failure. */
        }
        return json(res, 500, {
          error: 'the menu save failed; the old menu was restored',
          code: 'MENU_SAVE_FAILED'
        });
      }

      // Drop the memoised menu/config so the next read sees the new mtime.
      reload();
      json(res, 200, {
        item: { id, price: nextPrice, image_url: nextPhoto },
        changed
      });
    }
  },

  {
    /*
     * Order history, for the /staff/history page.
     *
     * Staff-only, and the reason is the same as every other staff route here: what
     * a venue served, to which table, with a guest's note attached is its own
     * operating record and a guest has no business reading another table's. The
     * board's own feed is capped at the newest 200 and this is capped separately,
     * so neither can starve the other.
     *
     * Backed directly by ORDERS + ORDER_ITEMS through readHistory() - there is no
     * second store and nothing is copied. Filters are all optional and all narrow,
     * so an unfiltered call is a plain newest-first page of delivered orders.
     *
     * `deliveredAt` is `YYYY-MM-DD` and is matched as a half-open range on the
     * stored ISO timestamps, so a date filter is a real date range rather than a
     * string prefix that would miss the timezone. `ref` is matched against the
     * human ticket prefix, and `place` against the location id, so both work with
     * the venue's own ticket prefix and its own table numbering without either
     * being hardcoded here.
     */
    method: 'GET',
    path: /^\/api\/history$/,
    staffOnly: true,
    roles: ['waiter', 'kitchen', 'manager'],
    handle: (req, res, ctx) => {
      const p = ctx.url.searchParams;
      const limit = Math.min(200, Math.max(1, Number(p.get('limit')) || 50));
      json(res, 200, {
        orders: readHistory({
          date: p.get('date'),
          ref: p.get('ref'),
          place: p.get('place'),
          limit
        })
      });
    }
  },

  {
    method: 'GET',
    path: /^\/api\/settings$/,
    staffOnly: true,
    roles: ['waiter', 'kitchen', 'manager'],
    handle: (req, res) => json(res, 200, readSettings())
  },

  {
    method: 'POST',
    path: /^\/api\/settings$/,
    staffOnly: true,
    roles: ['manager'],
    handle: async (req, res) => {
      const body = await readBody(req);
      /*
       * Only the two known switches are written, and only when the caller sent a
       * boolean for them, so a typo in a request body cannot create a setting
       * that nothing reads back.
       */
      json(res, 200, writeSettings(body));
    }
  },

  {
    /*
     * Slice 3C availability: kitchen and manager choose one of three states.
     *
     * The server validates the state before touching the database, so a typo or
     * a hand-made request cannot write a fourth value. Finished blocks a staff
     * order; low warns but allows it. applyAvailability() writes the change and
     * its audit row in one transaction.
     */
    method: 'POST',
    path: /^\/api\/menu\/items\/([^/]+)\/availability$/,
    staffOnly: true,
    roles: ['kitchen', 'manager'],
    handle: async (req, res, ctx) => {
      const id = Number(decodeURIComponent(ctx.match[1]));
      const body = await readBody(req);
      if (!Number.isInteger(id)) {
        return json(res, 400, { error: 'menu item id must be a number' });
      }
      return applyAvailability(res, ctx, id, body?.state);
    }
  },

  {
    /*
     * The pre-3C binary route, kept as a compatibility wrapper.
     *
     * true still means finished and false still means available, so an older
     * board (or an e2e run written before the third state) keeps working. It
     * cannot express low, deliberately: a caller that can only say "sold out or
     * not" must not be able to leave a dish low by accident.
     */
    method: 'POST',
    path: /^\/api\/menu\/items\/([^/]+)\/sold-out$/,
    staffOnly: true,
    roles: ['kitchen', 'manager'],
    handle: async (req, res, ctx) => {
      const id = Number(decodeURIComponent(ctx.match[1]));
      const body = await readBody(req);
      if (!Number.isInteger(id)) {
        return json(res, 400, { error: 'menu item id must be a number' });
      }
      if (typeof body.soldOut !== 'boolean') {
        return json(res, 400, { error: 'soldOut must be true or false' });
      }
      return applyAvailability(res, ctx, id, body.soldOut ? 'finished' : 'available');
    }
  },

  {
    method: 'POST',
    path: /^\/api\/auth\/login$/,
    handle: async (req, res) => {
      const body = await readBody(req);
      const username = String(body.username ?? '').trim().slice(0, 64);
      const password = String(body.password ?? '');
      /*
       * One message for every refusal. A wrong password, an unknown username, a
       * locked account and an expired temporary password all read exactly the
       * same, so the form cannot be used to find out which usernames exist or
       * which ones are locked.
       */
      const generic = 'That username and password do not match.';
      const account = findStaff(username);

      if (!account) {
        audit({ actor: username || null, action: 'auth.login_failed', subject: username || null });
        return json(res, 401, { error: generic });
      }

      /*
       * A lock refuses even the correct password. It is checked before the
       * password so a locked account cannot be used as an oracle, and it is not
       * refreshed by further attempts: five failures earn one fifteen-minute
       * lock, not an ever-extending one.
       */
      if (isAccountLocked(account)) {
        audit({
          actor: account.username,
          actorName: account.name,
          role: normalizeRole(account.role),
          action: 'auth.login_failed',
          subject: account.username,
          after: { locked: true }
        });
        return json(res, 401, { error: generic });
      }

      /*
       * An expired lock is cleared before the password check so the account
       * starts a fresh window rather than carrying yesterday's failures into
       * today. Re-read the row so recordLoginFailure() sees the cleared values.
       */
      let current = account;
      if (account.locked_until) {
        clearLoginFailures(username);
        current = findStaff(username) ?? account;
      }

      /*
       * A temporary password stops working after seven days whether it was used
       * or not, and a must-change row with no expiry at all fails closed rather
       * than becoming a permanent password.
       */
      const expiredTemp = temporaryPasswordExpired(current);
      if (expiredTemp || !verifyPassword(password, current.password_hash)) {
        const state = recordLoginFailure(current);
        audit({
          actor: current.username,
          actorName: current.name,
          role: normalizeRole(current.role),
          action: 'auth.login_failed',
          subject: current.username,
          after: { attempts: state.attempts, locked: !!state.lockedUntil, expiredTemporaryPassword: expiredTemp }
        });
        return json(res, 401, { error: generic });
      }

      /*
       * Success clears the failure counter and window. The lock is already known
       * to be clear, but clearing it again costs one write and makes the state
       * honest even if a previous crash left a stale timestamp behind.
       */
      clearLoginFailures(current.username);

      /*
       * The role is canonical from this point on. A legacy `Head waiter` becomes
       * manager; an unknown role becomes null, which every protected route
       * refuses rather than treating as the most powerful role.
       */
      const role = normalizeRole(current.role);
      audit({
        actor: current.username,
        actorName: current.name,
        role,
        action: 'auth.login_success',
        subject: current.username
      });
      const token = createSession(current.username);
      json(
        res,
        200,
        {
          staff: {
            username: current.username,
            name: current.name,
            role,
            mustChangePassword: !!current.must_change_password
          },
          allowedMoves: allowedMovesFor(role)
        },
        { 'set-cookie': sessionCookie(token) }
      );
    }
  },

  {
    /*
     * Self-service password change.
     *
     * This is the one write every role may make, including the owner, and it is
     * the only place the owner's role check is deliberately absent. The current
     * password is required, and the account is read from the session - the body
     * cannot name somebody else.
     *
     * allowWhenMustChange is what makes a temporary password usable: a
     * must-change session may reach this route and nothing else. On success all
     * older sessions for the account are revoked and this browser gets a fresh
     * one.
     */
    method: 'POST',
    path: /^\/api\/auth\/change-password$/,
    staffOnly: true,
    allowWhenMustChange: true,
    handle: async (req, res, ctx) => {
      const body = await readBody(req);
      const currentPassword = String(body.currentPassword ?? '');
      const newPassword = String(body.newPassword ?? '');
      if (newPassword.length < PASSWORD_MIN_LENGTH) {
        return json(res, 400, {
          error: `Use at least ${PASSWORD_MIN_LENGTH} characters.`,
          code: 'PASSWORD_TOO_SHORT'
        });
      }

      const account = findStaff(ctx.staff.username);
      if (!account || !verifyPassword(currentPassword, account.password_hash)) {
        audit({
          actor: ctx.staff.username,
          actorName: ctx.staff.name,
          role: ctx.staff.role,
          action: 'auth.password_change_failed',
          subject: ctx.staff.username
        });
        return json(res, 400, {
          error: 'Current password is incorrect.',
          code: 'WRONG_PASSWORD'
        });
      }

      const hash = hashPassword(newPassword);
      if (!verifyPassword(newPassword, hash)) {
        return json(res, 500, { error: 'the new password could not be hashed', code: 'HASH_FAILED' });
      }

      applyOwnPassword(account.username, hash);
      /*
       * The generation bump already revokes every old token. Dropping them from
       * the map as well makes the lost phone stop immediately on this process,
       * and the replacement session is created after the bump so it survives.
       */
      destroySessionsFor(account.username);
      audit({
        actor: account.username,
        actorName: account.name,
        role: ctx.staff.role,
        action: 'auth.password_changed',
        subject: account.username,
        before: { mustChangePassword: !!account.must_change_password },
        after: { mustChangePassword: false, otherSessionsEnded: true }
      });

      const token = createSession(account.username);
      json(
        res,
        200,
        { ok: true, staff: { username: account.username, name: account.name, role: ctx.staff.role, mustChangePassword: false } },
        { 'set-cookie': sessionCookie(token) }
      );
    }
  },

  {
    /*
     * The manager's staff list, for the Profile tab. No hashes, no temporary
     * passwords: a temporary password exists in a response once, at the moment
     * of a reset, and nowhere afterwards.
     */
    method: 'GET',
    path: /^\/api\/staff$/,
    staffOnly: true,
    roles: ['manager'],
    handle: (req, res) => {
      const staff = listStaff().map((row) => ({
        username: row.username,
        name: row.name,
        role: normalizeRole(row.role),
        mustChangePassword: !!row.must_change_password,
        temporaryPasswordExpiresAt: row.temp_password_expires_at ?? null,
        failedAttempts: row.failed_attempts,
        lockedUntil: row.locked_until ?? null,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      }));
      json(res, 200, { staff });
    }
  },

  {
    /*
     * Reset a waiter or kitchen password.
     *
     * The manager never sees the person's password: this replaces it with a new
     * one-time temporary password, returned exactly once. The response is
     * already no-store; pragma is repeated here so an intermediary that ignores
     * cache-control still does not keep it.
     *
     * A manager cannot reset another manager, the owner, or themselves. A
     * manager's own recovery is scripts/set-password.js on the café PC.
     */
    method: 'POST',
    path: /^\/api\/staff\/([^/]+)\/reset-password$/,
    staffOnly: true,
    roles: ['manager'],
    handle: async (req, res, ctx) => {
      const username = decodeURIComponent(ctx.match[1]);
      const target = findStaff(username);
      if (!target) {
        return json(res, 404, { error: 'no such staff account', code: 'NO_SUCH_ACCOUNT' });
      }
      if (target.username === ctx.staff.username) {
        return json(res, 403, {
          error: 'Use scripts/set-password.js on the café PC to reset your own manager account.',
          code: 'FORBIDDEN'
        });
      }
      if (!hasRole(target.role, ['waiter', 'kitchen'])) {
        return json(res, 403, {
          error: 'only a waiter or kitchen account can be reset from the board',
          code: 'FORBIDDEN'
        });
      }

      const temporaryPassword = generateTemporaryPassword();
      const expiresAt = new Date(Date.now() + TEMP_PASSWORD_TTL_MS).toISOString();
      const hash = hashPassword(temporaryPassword);
      if (!verifyPassword(temporaryPassword, hash)) {
        return json(res, 500, { error: 'the temporary password could not be hashed', code: 'HASH_FAILED' });
      }

      applyTemporaryPassword(target.username, hash, expiresAt);
      destroySessionsFor(target.username);
      audit({
        actor: ctx.staff.username,
        actorName: ctx.staff.name,
        role: ctx.staff.role,
        action: 'staff.password_reset',
        subject: target.username,
        before: {
          mustChangePassword: !!target.must_change_password,
          lockedUntil: target.locked_until ?? null
        },
        after: {
          mustChangePassword: true,
          temporaryPasswordExpiresAt: expiresAt,
          lockCleared: !!target.locked_until,
          otherSessionsEnded: true
        }
      });

      json(
        res,
        200,
        {
          username: target.username,
          name: target.name,
          role: normalizeRole(target.role),
          temporaryPassword,
          expiresAt
        },
        { pragma: 'no-cache' }
      );
    }
  },

  {
    /*
     * Clear a live lock. Unlocking does not change the password and does not end
     * existing sessions - it only lets the person sign in again. An account that
     * is not locked returns 409, so a stray tap does not write a misleading
     * "unlocked" entry into the audit log.
     */
    method: 'POST',
    path: /^\/api\/staff\/([^/]+)\/unlock$/,
    staffOnly: true,
    roles: ['manager'],
    handle: (req, res, ctx) => {
      const username = decodeURIComponent(ctx.match[1]);
      const target = findStaff(username);
      if (!target) {
        return json(res, 404, { error: 'no such staff account', code: 'NO_SUCH_ACCOUNT' });
      }
      if (target.username === ctx.staff.username) {
        return json(res, 403, {
          error: 'Use scripts/set-password.js on the café PC to clear your own manager lock.',
          code: 'FORBIDDEN'
        });
      }
      if (!hasRole(target.role, ['waiter', 'kitchen'])) {
        return json(res, 403, {
          error: 'only a waiter or kitchen account can be unlocked from the board',
          code: 'FORBIDDEN'
        });
      }
      if (!isAccountLocked(target)) {
        return json(res, 409, { error: 'that account is not locked', code: 'NOT_LOCKED' });
      }

      unlockStaffAccount(target.username);
      audit({
        actor: ctx.staff.username,
        actorName: ctx.staff.name,
        role: ctx.staff.role,
        action: 'staff.unlocked',
        subject: target.username,
        before: { lockedUntil: target.locked_until, failedAttempts: target.failed_attempts },
        after: { lockedUntil: null, failedAttempts: 0 }
      });
      json(res, 200, {
        username: target.username,
        name: target.name,
        role: normalizeRole(target.role),
        unlocked: true
      });
    }
  },

  {
    method: 'POST',
    path: /^\/api\/auth\/logout$/,
    handle: (req, res, ctx) => {
      const token = ctx.cookies[SESSION_COOKIE];
      if (token) destroySession(token);
      json(res, 200, { ok: true }, { 'set-cookie': sessionCookie('', { clear: true }) });
    }
  },

  {
    method: 'GET',
    path: /^\/api\/session$/,
    handle: (req, res, ctx) => json(res, 200, {
      staff: ctx.staff ?? null,
      allowedMoves: allowedMovesFor(ctx.staff?.role)
    })
  },

  {
    method: 'GET',
    path: /^\/qr\.svg$/,
    staffOnly: true,
    roles: ['manager'],
    handle: (req, res, ctx) => {
      const target = ctx.url.searchParams.get('target');
      if (!target) return json(res, 400, { error: 'target required' });
      const svg = qrToSVG(target, {
        level: 'Q',
        scale: 8,
        margin: 4,
        dark: config().colours?.ink ?? '#000',
        light: '#FFFFFF',
        title: ctx.url.searchParams.get('label') ?? ''
      });
      res.writeHead(200, {
        'content-type': 'image/svg+xml; charset=utf-8',
        'cache-control': 'private, max-age=3600'
      });
      res.end(svg);
    }
  }
];

function hydrate(id) {
  return readOrder(id);
}

/*
 * Which role may make each adjacent move.
 *
 * Forward moves follow the confirmed matrix: the kitchen moves New -> Preparing
 * and Preparing -> Ready and stops there; a waiter or manager completes a Ready
 * order. The backwards correction stays manager-only: it is for a mis-tap, not
 * a second way for the kitchen to undo its own work. Any pair not listed - a
 * jump, or an unknown status - is refused for everybody, so a hand-made request
 * cannot invent a transition.
 */
const MOVE_ROLES = {
  'new>preparing': ['kitchen', 'manager'],
  'preparing>ready': ['kitchen', 'manager'],
  'ready>delivered': ['waiter', 'manager'],
  'preparing>new': ['manager'],
  'ready>preparing': ['manager'],
  'delivered>ready': ['manager']
};

/*
 * The moves a role may make, taken straight from MOVE_ROLES. The board reads
 * this instead of keeping a second copy of the matrix, so the buttons it draws
 * cannot drift from what the status route accepts. An unknown or signed-out
 * role gets an empty list.
 */
function allowedMovesFor(role) {
  if (!role) return [];
  return Object.entries(MOVE_ROLES)
    .filter(([, roles]) => roles.includes(role))
    .map(([pair]) => {
      const [from, to] = pair.split('>');
      return { from, to };
    });
}

/*
 * The staff-facing name for a forward move in an audit action. The stored value
 * stays `delivered`; the action says `completed`, which is what the board and
 * history call the fourth status and what `npm run audit` must show.
 */
const STATUS_AUDIT_NAMES = {
  preparing: 'preparing',
  ready: 'ready',
  delivered: 'completed'
};

function isBackward(from, to) {
  return STATUSES.indexOf(to) < STATUSES.indexOf(from);
}

function estimateWait(openOrders, itemCount) {
  const w = config().service?.waitMinutes ?? { default: 18, preparing: 10, busyFactor: 1.6 };
  const base = w.default ?? 18;
  const load = openOrders > 0 ? Math.min(w.busyFactor ?? 1.6, 1 + (openOrders / 8) * (w.busyFactor ?? 1.6)) : 1;
  const items = Math.max(1, itemCount);
  return Math.max(5, Math.min(60, Math.round(base * load + (items - 1) * 2)));
}

/** Resolve, authenticate and run. Returns false when nothing matched. */
export async function handleApi(req, res, url, cookies) {
  for (const route of routes) {
    const m = route.path.exec(url.pathname);
    if (!m || route.method !== req.method) continue;

    const staff = staffFromRequest(req);
    if (route.staffOnly && !staff) {
      json(res, 401, { error: 'staff sign-in required', code: 'UNAUTHENTICATED' });
      return true;
    }
    /*
     * A temporary password opens a restricted session: change the password or
     * sign out, nothing else. Without this gate the person could keep using the
     * temporary password for seven days and never set their own.
     */
    if (staff?.mustChangePassword && route.staffOnly && !route.allowWhenMustChange) {
      json(res, 403, {
        error: 'set your own password before using the board',
        code: 'PASSWORD_CHANGE_REQUIRED'
      });
      return true;
    }
    /*
     * Role check before the handler runs. Hiding a tab is a convenience; this is
     * the access control. An owner, an unknown role, or a signed-in account with
     * a role the route does not list gets 403 and the handler never executes.
     */
    if (route.roles && !hasRole(staff?.role, route.roles)) {
      json(res, 403, { error: 'your role does not allow this', code: 'FORBIDDEN' });
      return true;
    }

    const ctx = { url, match: m, cookies, staff, req, res };
    try {
      await route.handle(req, res, ctx);
    } catch (err) {
      if (!res.headersSent) json(res, 500, { error: err.message ?? 'server error' });
      else res.end();
    }
    return true;
  }
  return false;
}
