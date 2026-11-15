import {
  readMenu, db, nextOrderId, nowIso, readOrders, readHistory, STATUSES, readSettings, writeSettings,
  setSoldOut, readStock, audit
} from './db.js';
import { config, qrBaseUrl, demoMode } from './config.js';
import { qrToSVG } from './qr.js';
import {
  verifyPassword, createSession, destroySession, staffFromRequest, sessionCookie, SESSION_COOKIE,
  normalizeRole, hasRole, findStaff
} from './auth.js';
import { clientIp, orderLimiter, OPEN_ORDER_LIMIT } from './limits.js';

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
      orderingPaused: readSettings().orderingPaused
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

/* ------------------------------------------------------------- handlers */

const routes = [
  {
    method: 'GET',
    path: /^\/api\/config$/,
    handle: (req, res) => json(res, 200, publicConfig())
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
         * Both columns, because "available" is what the file says and "sold_out"
         * is what the floor said: a dish is orderable only when neither says no.
         * The check is per line and returns on the first refusal, so an order
         * containing a sold-out dish is never half-written.
         */
        const item = db
          .prepare('SELECT id, name, price, available, sold_out FROM MENU_ITEMS WHERE id = ?')
          .get(id);
        if (!item) continue;
        if (!item.available || item.sold_out) {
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
        .prepare("SELECT COUNT(*) AS n FROM ORDERS WHERE status IN ('new','preparing','ready')")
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
        .prepare("SELECT COUNT(*) AS n FROM ORDERS WHERE status IN ('new','preparing')")
        .get().n;
      const wait = estimateWait(open, cleaned.reduce((n, c2) => n + c2.quantity, 0));

      const insertOrder = db.prepare(
        'INSERT INTO ORDERS (id, table_or_room, status, created_at, updated_at, note, guest_language, wait_minutes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      );
      const insertLine = db.prepare(
        'INSERT INTO ORDER_ITEMS (order_id, menu_item_id, quantity, unit_price) VALUES (?, ?, ?, ?)'
      );

      db.exec('BEGIN');
      try {
        insertOrder.run(id, location.id, 'new', stamp, stamp, note, lang, wait);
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
    method: 'POST',
    path: /^\/api\/orders\/([^/]+)\/status$/,
    staffOnly: true,
    roles: ['waiter', 'kitchen', 'manager'],
    handle: async (req, res, ctx) => {
      const id = decodeURIComponent(ctx.match[1]);
      const body = await readBody(req);
      const next = String(body.status ?? '');
      if (!STATUSES.includes(next)) {
        return json(res, 400, { error: `status must be one of ${STATUSES.join(', ')}` });
      }
      const order = db.prepare('SELECT * FROM ORDERS WHERE id = ?').get(id);
      if (!order) return json(res, 404, { error: 'no such order' });
      if (order.status === next) return json(res, 200, { order: hydrate(id) });

      /*
       * The role matrix decides the move, not the button that sent it. A waiter
       * may only finish food that is Ready; the kitchen owns New -> Preparing
       * and Preparing -> Ready and stops there; the manager may do all of those
       * and may step a mis-tap backwards. A pair that is not listed here -
       * including a jump such as New -> Delivered invented by hand - is refused.
       */
      if (!canMove(ctx.staff.role, order.status, next)) {
        return json(res, 403, {
          error: 'your role cannot make that change',
          code: 'FORBIDDEN'
        });
      }

      /*
       * The status write, and the delivery stamp beside it.
       *
       * delivered_at is WRITE-ONCE. It is set only on the transition INTO
       * delivered, and only while it is still NULL - hence COALESCE rather than a
       * plain assignment: re-delivering an order that already carries a stamp
       * leaves the FIRST delivery time alone.
       *
       * Stepping a delivered order backwards deliberately does NOT clear it. A
       * waiter correcting a mis-tap has not un-delivered the food, and the column
       * answers "when did this reach the table", which is a historical fact. The
       * status says where the order sits now; delivered_at says what happened, and
       * the two are allowed to disagree. Clearing it would make the record depend
       * on whether somebody noticed their own mistake, and would delete the only
       * honest fulfilment time the venue has.
       *
       * updated_at keeps its existing meaning - last modification - and is still
       * re-stamped on every write, including a step backwards. Nothing that
       * displays a delivery time may read it.
       */
      db.prepare(`
        UPDATE ORDERS
           SET status = ?,
               updated_at = ?,
               delivered_at = CASE
                 WHEN ? = 'delivered' THEN COALESCE(delivered_at, ?)
                 ELSE delivered_at
               END
         WHERE id = ?
      `).run(next, nowIso(), next, nowIso(), id);
      json(res, 200, { order: hydrate(id) });
    }
  },

  {
    method: 'GET',
    path: /^\/api\/menu\/stock$/,
    staffOnly: true,
    roles: ['kitchen', 'manager'],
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
        items: menu.items.map((item) => {
          const f = flags.get(item.id) ?? { soldOut: false, available: false };
          return { ...item, soldOut: f.soldOut, available: f.available && !f.soldOut };
        })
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
      const result = setSoldOut(id, body.soldOut);
      // An id that is not on the menu is a 404, not a quiet success: the board
      // has to be able to tell that its tap did not land.
      if (!result) return json(res, 404, { error: 'no such menu item' });
      json(res, 200, result);
    }
  },

  {
    method: 'POST',
    path: /^\/api\/auth\/login$/,
    handle: async (req, res) => {
      const body = await readBody(req);
      const username = String(body.username ?? '').trim().slice(0, 64);
      /* Accounts live in STAFF, not config.json. Same message either way, so the
         form cannot be used to enumerate accounts. */
      const account = findStaff(username);
      // Same message either way, so the form cannot be used to enumerate accounts.
      if (!account || !verifyPassword(String(body.password ?? ''), account.password_hash)) {
        /*
         * A failure is audited with the attempted username and nothing else: no
         * password, no hash, and no hint about whether the account exists. The
         * audit table is append-only, so this record cannot be tidied away.
         */
        audit({ actor: username || null, action: 'auth.login_failed', subject: username || null });
        return json(res, 401, { error: 'That username and password do not match.' });
      }
      /*
       * The role is canonical from this point on. A legacy `Head waiter` becomes
       * manager; an unknown role becomes null, which every protected route
       * refuses rather than treating as the most powerful role.
       */
      const role = normalizeRole(account.role);
      audit({
        actor: account.username,
        actorName: account.name,
        role,
        action: 'auth.login_success',
        subject: account.username
      });
      const token = createSession(account.username);
      json(
        res,
        200,
        { staff: { username: account.username, name: account.name, role } },
        { 'set-cookie': sessionCookie(token) }
      );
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
    handle: (req, res, ctx) => json(res, 200, { staff: ctx.staff ?? null })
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
  return readOrders({ since: '' }).find((o) => o.id === id) ?? null;
}

/*
 * Which role may make each adjacent move.
 *
 * Forward moves follow the confirmed matrix: the kitchen moves New -> Preparing
 * and Preparing -> Ready and stops there; a waiter or manager completes a Ready
 * order. A backwards correction is manager-only until Slice 3B gives the kitchen
 * its own back-step rule. Any pair not listed - a jump, or an unknown status -
 * is refused for everybody, so a hand-made request cannot invent a transition.
 */
const MOVE_ROLES = {
  'new>preparing': ['kitchen', 'manager'],
  'preparing>ready': ['kitchen', 'manager'],
  'ready>delivered': ['waiter', 'manager'],
  'preparing>new': ['manager'],
  'ready>preparing': ['manager'],
  'delivered>ready': ['manager']
};

function canMove(role, from, to) {
  return (MOVE_ROLES[`${from}>${to}`] ?? []).includes(role);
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
