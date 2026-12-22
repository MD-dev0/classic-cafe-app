/*
 * The two doors on public ordering.
 *
 * A venue's kitchen is a shared resource, and a guest's phone on venue wifi is
 * not an identity. These limits are intentionally simple and in-memory: a
 * per-address order cap in a sliding window, and a ceiling on how many orders
 * may be open at once.
 *
 * Both doors only run while the server is a demonstration (DEMO_MODE=1). A
 * live venue is not rate-limited by them. The per-address cap and its window
 * come from ORDER_LIMIT_MAX and ORDER_LIMIT_WINDOW_MIN; the open-order ceiling
 * is fixed at forty unless the operator tunes it. A restart clears the
 * per-address window, which is acceptable for a single-process venue server;
 * the open-order count is read from the database and therefore survives a
 * restart.
 */

export const ORDER_LIMIT = Number(process.env.ORDER_LIMIT_MAX ?? 5);
export const ORDER_WINDOW_MS = Number(process.env.ORDER_LIMIT_WINDOW_MIN ?? 10) * 60 * 1000;
export const OPEN_ORDER_LIMIT = 40;

/*
 * The public guest menu is readable without a sign-in, so it gets its own
 * per-address ceiling. Unlike the ordering limits this one is always on: it is
 * the only public JSON endpoint the new guest page calls. The env names follow
 * ORDER_LIMIT_MAX / ORDER_LIMIT_WINDOW_MIN so a host can tune both the same way.
 */
export const PUBLIC_MENU_LIMIT = Number(process.env.PUBLIC_MENU_LIMIT_MAX ?? 120);
export const PUBLIC_MENU_WINDOW_MS = Number(process.env.PUBLIC_MENU_LIMIT_WINDOW_MIN ?? 1) * 60 * 1000;

/** Whether the public ordering limits are enforced this boot: only a demo. */
export function limitsEnabled() {
  return String(process.env.DEMO_MODE ?? '').trim() === '1';
}

/**
 * The address an order is charged to.
 *
 * X-Forwarded-For is only read when TRUST_PROXY=1, because otherwise any caller
 * could choose a new address on every request and the limit would mean nothing.
 */
export function clientIp(req) {
  const forwarded = process.env.TRUST_PROXY === '1' ? req.headers['x-forwarded-for'] : null;
  const first = Array.isArray(forwarded) ? forwarded[0] : String(forwarded ?? '').split(',')[0];
  const raw = first.trim() || req.socket?.remoteAddress || 'unknown';
  return raw.replace(/^::ffff:/i, '');
}

/** A sliding window of accepted orders, keyed by address. */
export class OrderLimiter {
  constructor({ limit = ORDER_LIMIT, windowMs = ORDER_WINDOW_MS, now = Date.now } = {}) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.hits = new Map();
  }

  prune(ip, at) {
    const cutoff = at - this.windowMs;
    const list = (this.hits.get(ip) ?? []).filter((stamp) => stamp > cutoff);
    if (list.length) this.hits.set(ip, list);
    else this.hits.delete(ip);
    return list;
  }

  isLimited(ip, at = this.now()) {
    return this.prune(ip, at).length >= this.limit;
  }

  record(ip, at = this.now()) {
    const list = this.prune(ip, at);
    list.push(at);
    this.hits.set(ip, list);
  }

  clear() {
    this.hits.clear();
  }
}

export const orderLimiter = new OrderLimiter({ limit: ORDER_LIMIT, windowMs: ORDER_WINDOW_MS });
export const publicMenuLimiter = new OrderLimiter({
  limit: PUBLIC_MENU_LIMIT,
  windowMs: PUBLIC_MENU_WINDOW_MS
});
