# PROJECT_STATE.md

**Written:** 2026-10-12 · **Branch:** `design-pass-1-guest-menu` · **HEAD:** `093943d`
**Method:** read-only inspection of the working tree plus one run of `npm test`.
**Nothing in the repository was modified.** This file is the only file created.
**`npm run test:e2e` was NOT run**, per instruction and per the standing rule in `PROJECT_NOTES.md:60`.

### How to read this

| Mark | Meaning |
|---|---|
| *(plain)* | Verified by reading the source or by running a command on this tree |
| `[UNVERIFIED]` | Could not be checked in this session. Stated, not assumed |
| `[DOC CONFLICT]` | The docs say one thing, the code/data says another. Both are given |

---

## 1. What exists

### 1.1 Screens / routes

| URL | File | Auth | What it is |
|---|---|---|---|
| `/t/:id` | — | none | 302 → `/?t=<id>` (`server.js:92-100`, `QR_PATH` at `server.js:54`) |
| `/room/:id` | — | none | 302 → `/?room=<id>`, same regex |
| `/` | `public/index.html` | none | **Guest app.** One continuous scrolling menu, no landing screen. Unknown code swaps the app for `#lost` |
| `/staff`, `/staff/` | `public/staff.html` | client-side | **Service board.** Sign-in → header, pause bar, 4 status tabs, All/Tables/Rooms filter, 3 lanes, "Served today", Menu panel |
| `/staff/history`, `/staff/history/` | `public/history.html` | client-side | **Order history.** Same sign-in shell, same `.navlink` nav, 3 filters |
| `/print`, `/print/` | `public/print.html` | client-side | **Printable QR sheet**, one card per configured location |
| `/healthz` | inline | none | `{"ok":true}` |
| `/fonts/<name>` | `fonts/` | none | 3-file allow-list (`server.js:25-29`). Everything else 404 by design |
| `/assets/**`, `/*` | `public/` | none | Static. `..` guard (`server.js:160-165`); `/assets/**` is `immutable` for a year |
| `/api/*`, `/qr.svg` | `src/api.js` | per-route | 14 routes (§1.4) |

Headers on every response: `x-content-type-options: nosniff`, `referrer-policy: same-origin` (`server.js:78-79`).

The three staff pages are **served to anyone**. They hold no data; every route they
need is `staffOnly` and answers 401 (`server.js:106-112`, `api.js:437-441`).

### 1.2 Roles

| Role | Where | Reality |
|---|---|---|
| **Guest** (anonymous) | `/`, `POST /api/orders`, `GET /api/menu`, `GET /api/config` | Full menu read + order submit. No identity, no account |
| **Staff** (authenticated) | `/staff`, `/staff/history`, `/print` and 7 `staffOnly` routes | **One account exists:** `headwaiter` / Selam Bekele / "Head waiter" |

`role` on the account is returned by `/api/session` and by the login response but
is **never checked** (`api.js:438` gates on `staffOnly` alone). Every staff account
has identical authority. Verified.

### 1.3 Flows

**Guest (scan → send)**
1. Scan → `/t/T7` → 302 → `/?t=T7`. Location comes from the link; nobody types it.
2. `GET /api/config` → theme, copy, currency, locations, pause flag, QR base URL.
3. `GET /api/menu` → 17 sections, 161 items. `photoNote` is stripped at the API boundary (`api.js:112`).
4. Cart restored from `localStorage` **after** the catalogue is built (`guest.js:93-103`), then the menu renders.
5. Search filters as you type across all name languages + price; scroll-spy drives the category rail.
6. Review sheet → optional note (180 chars) → **Send**.
7. `POST /api/orders` → 201 → confirmation screen with the reference `GH-0042` and the quoted wait.
8. Guards: unknown location → 400 `BAD_LOCATION`; empty → 400 `EMPTY`; sold-out line → 409 `SOLD_OUT` (names the dish); paused → 503 `ORDERING_PAUSED` (menu still readable).

**Staff (sign in → serve)**
1. `POST /api/auth/login` → `scrypt` check → session cookie.
2. `GET /api/orders` every **4 s** (`staff.js:20,161`). Newest first, capped at 200 rows (`db.js:629`).
3. One tap advances `new → preparing → ready → delivered`; a small stepper steps back.
4. `delivered_at` is stamped once on the transition into `delivered` via `COALESCE` and is never cleared (`api.js:242-251`).
5. Place filter All/Tables/Rooms; tallies count open work only.
6. Menu panel: per-dish **Sold out**, venue-wide **Pause ordering**, **New-order sound** (venue-wide, not per device).
7. `/staff/history`: filter by date / reference / place. Membership is `delivered_at IS NOT NULL`.
8. `/print`: QR SVG sheet stamped from `qr.baseUrl`, never from `location.origin`.

### 1.4 API routes

| # | Method | Path | Auth | Errors |
|---|---|---|---|---|
| 1 | GET | `/api/config` | public | — (never returns `staff`) |
| 2 | GET | `/api/menu` | public | — |
| 3 | POST | `/api/orders` | public | 400 `BAD_LOCATION` · 400 `EMPTY` · 409 `SOLD_OUT` · 503 `ORDERING_PAUSED` |
| 4 | GET | `/api/orders` | staff | 401 |
| 5 | POST | `/api/orders/:id/status` | staff | 400 bad status · 404 no such order · 401 |
| 6 | GET | `/api/menu/stock` | staff | 401 |
| 7 | GET | `/api/history` | staff | 401 (`limit` clamped 1–200, default 50) |
| 8 | GET | `/api/settings` | staff | 401 |
| 9 | POST | `/api/settings` | staff | 401 |
| 10 | POST | `/api/menu/items/:id/sold-out` | staff | 400 · **404** · 401 |
| 11 | POST | `/api/auth/login` | public | 401 (identical message either way) |
| 12 | POST | `/api/auth/logout` | public | — |
| 13 | GET | `/api/session` | public | — |
| 14 | GET | `/qr.svg` | staff | 400 · 401 |

Any uncaught handler error → **500 with `err.message` returned to the client** (`api.js:447`).

### 1.5 Data model — as it is **right now**

`node:sqlite`, file `data/orders.db`, `journal_mode=WAL`, `foreign_keys=ON`.
7 tables + 3 indexes (`idx_orders_status`, `idx_orders_created`, `idx_orders_delivered`).

Live counts read from the database this session:

```
MENU_ITEMS      191 rows  (161 live + 30 retired, ids 201-803)
  image_url set   8      sold_out 0   description<>''  30 (all on retired rows)
MENU_ITEM_I18N  442 rows  ->  en:191  am:191  af:30  so:30
CATEGORIES/CATEGORY_I18N  17
ORDERS           50 rows  all status='delivered', all delivered_at set,
                        1 distinct place, guest_language am:10 / en:40,
                        highest ticket GH-0050
ORDER_ITEMS      80 rows
VENUE_SETTINGS   ordering_paused=0, chime=0
```

> **Note the i18n counts.** `af` and `so` have 30 rows each — exactly the **retired**
> rows. The 161 live items have **en + am only**. See §3.4.

```sql
MENU_ITEMS (id, category, name, description, price, image_url, available,
            photo_note, retired, sold_out)
MENU_ITEM_I18N (menu_item_id→MENU_ITEMS, lang, name, description, PK(menu_item_id,lang))
CATEGORIES (id, sort)   CATEGORY_I18N (category_id→CATEGORIES, lang, name, PK)
ORDERS (id, table_or_room, status, created_at, updated_at, note,
        guest_language, wait_minutes, delivered_at)          -- delivered_at: ALTER TABLE, nullable, no default
ORDER_ITEMS (order_id→ORDERS, menu_item_id→MENU_ITEMS, quantity CHECK(quantity>0), PK(order_id,menu_item_id))
VENUE_SETTINGS (key, value)
```

Two invariants worth keeping:
- `available` (the file's truth, rewritten by the boot seed) and `sold_out` (the floor's truth, survives a restart) are **never merged in storage**. `readMenu()` folds them; `readStock()` keeps them apart; the order guard reads both.
- `delivered_at` is **write-once**. Stepping a delivered order backwards does not undeliver the food.

### 1.6 Config-driven vs hard-coded

**Config-driven — `data/config.json` (the brand file)**

| Key | Shape today |
|---|---|
| `brand` | `id`, `name`/`descriptor` ×4 langs, `tagline`, `address`, `hours`, `phone`, `logo`, `heroPhoto`, `heroPhotoSrc` |
| `colours` | 18 named tokens + 1 `_note`, all read as CSS `var()` by `theme.js` |
| `type` | `display`, `body` font stacks |
| `currency` | `code: ETB`, `symbol: Br`, `decimals: 0` |
| `copy.languages[]` | 4 entries: `code`, `label`, `name`, `dir`, `visible` |
| `copy` policies | `defaultLanguage`, `itemNameLanguages`, `itemDescriptionLanguages`, `secondaryLanguages`, `cardLabelLanguage` |
| `copy.guest` | 53 keys, each a 4-language map |
| `copy.staff` | 77 keys, each a 4-language map (history strings live here too) |
| `service` | `waitMinutes{default,preparing,busyFactor}`, `ticketPrefix: GH`, `noteCharacterLimit: 180`, `lowStockThreshold: 0` |
| `qr.baseUrl` | `https://qr.garahouse.et` — **a domain that does not resolve** |
| `locations` | `tables[10]` (id/label/number/seats/zone) + `rooms[10]` (id/label/number/floor) |
| `demo.allowUnscannedDemo` | `false` |
| `staff[]` | 1 account, `scrypt$N=16384` hash |

`data/menu.json`: `categories[17]` (id, order, `name{en,am}`) + `items[161]`
(id, category, `name{en,am}`, `description{en:""}`, price 20–2300 whole birr,
available, `photo` on 8 items). Re-read on mtime change, no restart needed (`src/config.js:20-33`).

**Hard-coded in code — cannot be changed per client without an edit**

| Value | Where | Why it matters |
|---|---|---|
| `gara_session` cookie name | `auth.js:93` | Carries the demo venue's name |
| `gara.lang`, `gara.stafflang` | `i18n.js:6-7` | ditto |
| `gara.cart.<id>` prefix | `guest.js` | ditto |
| `QR_PATH = /^\/(t\|room)\/([A-Za-z0-9_-]{1,12})\/?$/` | `server.js:54` | The `t` and `room` path segments are fixed |
| `STATUSES = ['new','preparing','ready','delivered']` | `db.js:189` | A client wanting "Served" instead of "Delivered" edits code |
| `ordering_paused`, `chime` (the only writable settings) | `db.js:475,526` | A third switch is a code change |
| `ALLOWED_FONT_FILES` (3 Archivo/Karla files) | `server.js:25` | **Client-specific fonts require editing `server.js` *and* `lint-data.js`** |
| `USER = 'headwaiter'` | `scripts/e2e.js:21` | Any client whose account is not named `headwaiter` cannot run the gate |
| Request body cap 64 KB; quantity clamp 1–50; `CART_MAX_QTY = 50` | `api.js:21,141`; `guest.js` | Fixed |
| Session TTL 12 h; 24-byte token; `scrypt` N=16384 | `auth.js:6,42,46` | Fixed |
| History `limit` clamp 1–200, default 50 | `api.js:304` | Fixed |
| `estimateWait()` formula | `api.js:423-429` | Fixed |
| QR level `Q`, scale `8` | `api.js:404-405` | Fixed |
| `POLL_MS = 4000` | `staff.js:20` | Fixed |
| `readOrders` cap 200 rows | `db.js:629` | **See §3.7 — silent data loss past 200 orders** |
| Amharic units in `elapsed()` | `i18n.js:138` | Inline literals, not in `copy` |
| Boot banner prints `/?t=T7` | `server.js:214` | Still hardcoded |
| Send-button loading label `'…'` | `guest.js:1103` | Inline literal, not in `copy` |
| Photo filename convention `<name>-v1.webp` | `lint-data.js` | Authored by hand per dish — a real per-client cost |

`service.lowStockThreshold` is **read by nothing** (`PROJECT_NOTES.md:44` is correct).

---

## 2. Tests

### 2.1 `npm test` — **PASSED, exit code 0** (run 2026-10-12)

Four read-only scripts in sequence, no server needed.

| Stage | Script | Result this run |
|---|---|---|
| 1 | `check-deps.js` | **23 source files scanned.** App imports nothing outside `node:`. 1 dev-only reference (`scripts/verify-qr.js → qrcode`), reported separately. Zero runtime dependencies |
| 2 | `check-order-ids.js` | **9 checks ok** on a throwaway database in system temp. `GH-9999 → GH-10000 → GH-10001` proven; a `_` in the prefix is matched literally; a malformed row cannot raise the maximum |
| 3 | `verify-qr.js` | 20 printed codes from `config.locations` (10 tables + 10 rooms) at EC levels L, M and H. **125 symbols round-tripped with zero RS syndromes, 69 matched module-for-module, 59 skipped as not comparable, 0 failed.** 2 skips are expected (payloads too long for the pinned version) |
| 4 | `lint-data.js` | Languages `en, am, af, so`. **16 served files scanned for external hosts.** Item names required in `en, am`. **161 items / 17 categories.** Photograph contract: **8 items reference a photo, 8 files in `public/assets/photos/`**, each measured 4:3 and ≤256 px wide. **`data/` is clean** |

### 2.2 `npm run test:e2e` — **NOT RUN**

Refused deliberately, per `PROJECT_NOTES.md:60` and the instruction.

To run it:

```powershell
$env:PORT='3100'; node server.js
$env:STAFF_PASSWORD='<the staff password>'; npm.cmd run test:e2e
```

`STAFF_PASSWORD` is required and has **no default**; the script exits non-zero before
touching anything if it is unset (`scripts/e2e.js:33-45`).

**No current green run can be evidenced.** `[UNVERIFIED]`

| Evidence | Says |
|---|---|
| `e2e-output.txt` (in the tree) | **RED** — 306 passed / 1 failed, written 2026-10-02, predates the current `e2e.js` |
| `README.md:571` / `PROJECT_NOTES.md:27` | 316 checks green on 2026-10-06, after commit `34481eb` |
| Reality | HEAD is `093943d`, **three commits past `34481eb`**, and one of them (`932e995`) added the photography assets. Nobody has run the gate since |

The e2e suite also **writes to the real `data/orders.db`** (it places and walks
several orders, and opens the database read-only to assert `delivered_at` semantics).

### 2.3 What the e2e gate actually covers

Read from `scripts/e2e.js`. It is grouped, and many expectations are **read from `data/`** rather than written in, so the suite follows the venue's menu.

| Group | Covers |
|---|---|
| **1. The scanned code carries the location** | `/t/T7` and `/room/201` redirect with the right query param; a `?lang=` in the link survives |
| **2. Branding and menu come from data** | `/api/config` carries brand name in every language on file, palette, 4 languages, and **never the staff list**; every section and item from `menu.json` present, in file order, with matching ids and prices; no field leaked an object (guards the historical `[object Object]` bug); no emoji; `photoNote` absent from the payload; language policy self-consistent; brand address/hours in all four languages; every location has a display number |
| **2b. Ten tables and ten rooms, driven by data** | Counts read from config; all 20 served in order; ids unique across tables and rooms; **all 20 redirect correctly**; **all 20 accepted as an order location** |
| **3. Ordering and its guards** | Unknown table, empty order, ghost item id, **retired dish refused**, sold-out → 409, a real order accepted with a `GH-\d{4}` reference, correct table/status/language/wait/note/quantities/total/item count, dish names in the guest language |
| **4. Served pages are self-contained** | `/`, `/staff`, `/print` served, **no emoji**, **no external host**; `/api/config` and `/api/menu` emoji-free; demo note and placeholder phone present; **no serving script builds a link from `location.origin`** |
| **5. One-page menu contract** | No landing screen; every required element present (`search`, `rail`, `orderbar`, `nothing`, …); arrow buttons out of tab order; search matches price and all name languages; hidden sections and rows; the exact empty-state wording; anchors + sticky offset; `centreChip()` moves `rail.scrollLeft` and never `scrollIntoView`; wheel/drag/`moved > 6`; **no box-shadow, no gradient** (mask allowed); price column fixed-width; **photo fallback lifted verbatim out of `guest.js` and executed against a stub DOM** — broken photo removes the figure *and* releases the column, neighbours and the logo untouched, review-sheet thumbnail included; **cart-persistence contract read from function bodies** (`restoreCart`/`saveCart`/`clearStoredCart`/`submitOrder`) — version guard, catalogue check, ids+quantities only, no price/name/note written, clear sits inside the success path, restore after the catalogue; fonts declared, `swap`, self-hosted, Latin-only, Ethiopic fallback in the stack; unknown-code page in all four languages; board filter in copy; header nav is one `.navlink` system on both pages; timing helpers never read `updated_at`; history filters and phone reflow; **no venue name / ticket prefix / account / currency hardcoded in the new page**; QR sheet built from `qr.baseUrl`, refuses loopback, counts from file |
| **6. Staff access** | 401 without a session; wrong password; unknown user; **identical error message either way**; correct password sets `gara_session`; `/api/session` resolves |
| **7. Service board** | Board loads and shows the order just placed, newest first; one tap moves new → preparing → ready → delivered; invented status → 400; unknown order → 404 |
| **7b. Sold out and pause** | **Anonymous probes on all three staff writes** (the `anonymous: true` flag is load-bearing); a dish can be marked sold out; the guest menu reflects it; the **server** refuses it, including when it is one line among several; `sold_out` and `available` read as separate columns straight off the table; unknown id → 404; it can be put back; pause → 503 on the server, menu still served, resumable; the guest page has a paused slot and asks first; the 4 s poll **never rebuilds the switches**; every new board string in all four languages |
| **7c. Delivered timestamp and history** | `delivered_at` exists and is nullable; history is 401 without a session and the page embeds no order; new order has no stamp; stepping twice still has none; delivering writes it; `created_at` untouched; the API returns the same value; **write-once** proven by stepping back and re-delivering with `updated_at` moving and `delivered_at` not; **fulfilment is provably `delivered_at − created_at`**, proven by forcing the two columns apart; history membership is by event, so a delivered-then-reverted order is still listed while "Served today" is not; items, quantities, note, total; filters by ref (full and partial), place, date (today finds it, yesterday does not), combined; no match returns empty not error; an unparseable date is ignored |
| **8. QR codes** | 401 without a session; real SVG with a plausible module count, encoding the **config** address not the test server; all 20 render through the endpoint the sheet uses |
| **9. Signing out** | Logout succeeds and the session is gone |

### 2.4 What the e2e gate does **not** cover

| Gap | Note |
|---|---|
| Any real browser | No headless browser ships, by design. Group 5 asserts *source text and lifted function bodies*, not executed DOM |
| Guest interaction | Typing in search, tapping a chip, scrolling, changing a quantity, restoring the stored cart — **not executed anywhere**. The e2e file says so itself (`e2e.js:472-482`) |
| Responsive layout | 390 px / 1366 px were checked by hand per `PROJECT_NOTES.md:19`. No automated visual regression |
| Accessibility | No automated a11y tooling. `:focus-visible`, `aria-pressed`, `aria-current`, 44 px targets are asserted as CSS/markup text |
| Load, concurrency, soak | No test that two clients submitting at once both land; no performance budget |
| TLS, reverse proxy, rate limiting | None exist, so none are tested |
| Backup → restore into a working venue | `restore-check` opens a snapshot and counts. It never restores one and boots against it |
| A real photograph decoding in a browser | Deliberately not done — `photoDimensionsProblem()` reads 30 header bytes and `dropBrokenPhoto()` runs on a stub. A file that is present, correctly sized and undecodable is caught only by a real browser |
| Roles | Only one account exists, so role enforcement cannot be tested |
| Guest order tracking | The feature does not exist |

---

## 3. Gaps vs a production system

### 3.1 Security

| Gap | Evidence | Severity |
|---|---|---|
| **No login rate limiting or lockout of any kind** | `api.js:359-378` — `scrypt` N=16384 is the only cost. Nothing counts attempts, nothing backs off | **High** — it is the only gate on `/staff`, `/print` and `/qr.svg` |
| **Session cookie has no `Secure` flag** | `auth.js:95-104` | High on any non-localhost deployment |
| **Sessions are in-memory only** | `auth.js:43` — a `Map`. A restart logs every staff member out mid-service; a second process shares nothing | High — it is also the hard ceiling on running more than one instance |
| **No TLS, anywhere** | `node:http` (`server.js:1`). No HSTS. Deployment is a bare port | **High** |
| **No CSRF token** | `signPayload()` at `auth.js:106-108` is dead code — nothing calls it. Protection rests entirely on `SameSite=Strict` | Medium |
| **`role` is never checked** | `api.js:438`. One account; every `staffOnly` route has identical authority | Medium — fine at one venue, wrong the moment a client has a manager and a waiter |
| **500 responses leak internals** | `api.js:447` returns `err.message` to the client | Medium |
| **No Content-Security-Policy**, no `Permissions-Policy`, no `Strict-Transport-Security` | Only `nosniff` + `referrer-policy` (`server.js:78-79`) | Medium |
| **Password is not trimmed; username is** | `api.js:364,367` — asymmetric, and `scrypt` on a padded password simply fails | Low |
| **No audit log** | Nothing records *who* marked a dish sold out, paused the room, or stepped an order | Medium — the venue cannot answer "who cancelled that" |
| **No rate limit on `POST /api/orders`** | Anyone on the network can flood the kitchen with real, committed orders | Medium |
| **No password policy, no per-person accounts** | One shared login. A waiter who leaves still knows the password | Medium |
| **`.gitignore` covers `data/.session-secret`** | `.gitignore:9` — **good**. `[DOC CONFLICT]` `REPO_STATE.md:256` says it does not; that document predates the repo | — |
| **`brand.phone` is a placeholder** | `+251 000 000 000` in `config.json`. Intentional per e2e group 4, but it is on the guest page | Low before launch, embarrassing after |
| **No log rotation, no monitoring, no error reporting** | Nothing is written anywhere. The only output is `console.log` at boot | Medium |

### 3.2 Backups

**What is right:** `npm run backup` uses `VACUUM INTO` (correct for WAL — a plain
file copy of `orders.db` mid-service is missing whatever the `-wal` still holds),
lands as one file, and copies `config.json` + `menu.json` alongside. `.session-secret`
is deliberately excluded. `npm run restore-check` runs `PRAGMA integrity_check`,
counts orders and lines, and treats **0 orders as a failure**. WAL is folded into
`orders.db` at boot and on clean `SIGINT`/`SIGTERM`. This is better than most.

**What is missing:**

| Gap | Detail |
|---|---|
| **No schedule** | `npm run backup` is manual. There are **26 `data-backup-*/` directories** in the working tree from manual runs over five days, none scheduled, none verified |
| **Same disk as the database** | Every backup sits next to the thing it backs up. Disk failure loses both. No off-site copy, no 3-2-1, no tested off-site path |
| **No retention** | 26 folders and growing. Nothing prunes |
| **Photography is not backed up** | `backup.js:73` copies `config.json` and `menu.json` and nothing else. `public/assets/photos/` and the logo are **not** in the snapshot |
| **Restore is never proven end-to-end** | `restore-check` opens a file and counts rows. It never restores one into a fresh database and **boots a server against it** |
| **No point-in-time recovery** | One file per backup. A corrupt write at 21:40 and a good backup at 21:00 means losing 40 minutes with no finer option |
| **Single-disk SQLite** | No replication. One disk is the whole business |
| **`data/orders.db-wal` is 745 KB against a 147 KB database** | Checkpointing is in place (`server.js:196-201`, `db.js:610-620`) and works, but the file grows until the server stops cleanly. A hard kill leaves a large `-wal` |

### 3.3 Money handling

There are **no payments** — deliberately (`README.md:626-628`). Guests pay at the table.
That is a sound decision and it is the reason the whole product is small.

The problems are in the **totals**, not the payments:

| Gap | Evidence | Severity |
|---|---|---|
| **Historical totals are not immutable** | `db.js:426` reads `price` from `MENU_ITEMS` every time an order is rendered; `line_total` and `total` are computed at read time (`db.js:437,458`). `ORDER_ITEMS` has **no price column**. Raise a dish from 250 to 300 birr and every past order that contained it silently becomes a bigger order | **High.** This is an accounting defect, not a cosmetic one |
| **Prices are integers, 0 decimals** | `currency.decimals: 0`, prices 20–2300. Correct for birr today, and `makeMoney` handles `decimals > 0` — but the menu schema has no minor-unit field, so introducing fils/halalas is a data migration | Medium |
| **Digit grouping is hard-coded to `en-US`** | `i18n.js:124` — `toLocaleString('en-US')` | Low but visible in the Gulf |
| **No tax, no service charge, no rounding policy** | There is nowhere to put a 15% VAT or a 10% service charge. Gulf venues bill both | Medium |
| **No discounts, no comps, no split bill, no pre-bill** | Nothing | Medium — this is where a hotel actually collects |
| **No daily sales or cash reconciliation** | `/api/history` returns raw delivered orders, capped at 50/200. There is no COH total, no covers, no average ticket, no payment-method reconciliation against what the waiter actually took | **High** — this is the number a venue manager opens the system to see |
| **"Served today" is a list, not a figure** | `staff.js` filters `status === 'delivered'` client-side from the same 200-row feed | Medium |
| **The quoted wait is a formula, not a measurement** | `estimateWait(openOrders, itemCount)` at `api.js:423`. `service.waitMinutes.preparing` is read by nothing. Nothing compares the quote to the outcome | Medium |

### 3.4 Time zones and dates

**All timestamps are stored as `new Date().toISOString()` — UTC** (`db.js:465`).
There is **no venue timezone anywhere in `config.json`**. That single omission
produces three concrete bugs:

| # | Where | Bug |
|---|---|---|
| 1 | `db.js:391-396` vs `i18n.js:220-222` | **The history date filter is a UTC range; the date input is a local date.** The filter builds `[D T00:00:00.000Z, D+1 T00:00:00.000Z)`. `isoDate()` reads the browser's local `getFullYear/getMonth/getDate`. For a venue at UTC+3 (Ethiopia, EAT) or UTC+4 (Gulf, GST), filtering "today" returns everything from 00:00–03:00 (EAT) / 00:00–04:00 (GST) of the **next** local day. A late service at 01:00 is filed under the previous date, and a manager reconciling against a till will not find it |
| 2 | `i18n.js:193-201` | **The code comment says "in the venue's own timezone". The code uses `toLocaleTimeString([])` — the device's timezone.** A general manager checking history from another city sees different times from the person standing in the kitchen, with nothing on screen to say which is right |
| 3 | `i18n.js:213-217` | `deliveredDate()` is `toLocaleDateString()` — device locale *and* device timezone, so the same delivery can show two different dates on two devices |

Related, smaller:

- **No business-day concept.** "Served today" filters on `status`, not on a date (`staff.js`). Overnight service at 01:00 belongs to yesterday's shift by any reasonable definition; nothing here knows that.
- **No timezone for the `/print` sheet, the board clock, or `data-backup-*` names** — all device-local. The board clock (`staff.js:199`) and the history page can disagree.
- `elapsed()` does its arithmetic correctly (absolute ms), so durations are timezone-safe. But the Amharic branch (`i18n.js:138`) has no minutes/hours distinction beyond `ሰዓት` and no plural handling, and it is an inline literal rather than `copy`.
- **No calendar localisation.** Amharic and Somali guests get Gregorian dates in `en-US` grouping. Ge'ez numerals and Ethiopian date formats are not implemented.

### 3.5 Languages and right-to-left

**What is genuinely strong:** every interface string in `copy.guest` (53 keys) and
`copy.staff` (77 keys) exists in **all four languages**, and `lint:data` fails the
build if one is missing. `document.documentElement.lang` is synced on boot and on
every language change (`i18n.js:57-60`). The guest guesses from `navigator.languages`;
the staff board deliberately does **not**, which is the right call.

**What is not there:**

| Gap | Evidence |
|---|---|
| **Afaan Oromo and Somali dish and section names do not exist** | Verified: `menu.json` has **0 of 161** items and **0 of 17** categories with an `af` or `so` name. `MENU_ITEM_I18N` holds `af:30 / so:30` — precisely the 30 retired rows. `[DOC CONFLICT]` `README.md:97-99` says "Every dish, category and interface string exists in English, Amharic, Afaan Oromo and Somali" — **true of the interface strings, false of the dishes.** `lint-data` is consistent with the data: it only requires `itemNameLanguages = [en, am]` |
| **`af` and `so` are `visible: false`** | Half the localisation work is invisible to guests. Flipping the flag today would show a switcher entry for languages with no dish names |
| **Right-to-left is not implemented at all** | `copy.languages[].dir` is `"ltr"` for all four and **is never read** — `i18n.js:58` sets `lang` only, never `dir`. A grep across `public/assets` finds **no `[dir=rtl]` rule and no `dir` attribute anywhere**. The layout leans on left/right: right-aligned prices, a fixed `.dish` grid, prev/next rail chevrons, a left-to-right ordered staff board, a `data-label` record-card reflow. Arabic would need real work, not a flag |
| **No Arabic font is served** | `config.type` lists `'Noto Sans Arabic'` as a fallback, which is harmless, but `fonts/` serves Latin only and no `unicode-range` covers Arabic |
| **No plural framework** | `tableLabel` / `tablesLabel` / `roomsLabel` are hand-authored keys. Arabic and Somali plural rules cannot be expressed this way |
| **All 161 descriptions are empty** | Every item renders as a name and a price in every language. A guest deciding between two kitfo variants has nothing to read |
| **`diet` tags are unsupported and rejected by the linter** | `db.js:362-363` merges them at read time from the JSON file; nothing stores or renders them |
| **`data/REVIEW-am.txt` — 17 Amharic names await native review** | `PROJECT_NOTES.md:44` |
| **`elapsed()`'s Amharic units are code, not copy** | `i18n.js:138` — a client without Amharic cannot remove them |

### 3.6 Weak network

**There is no offline story at all.** No service worker, no web app manifest, no
`navigator.onLine`, no request cache, no retry, no queue.

| Gap | Evidence |
|---|---|
| **`fetch` has no timeout and no `AbortController`** | `guest.js:24`, `staff.js:23`, `history.js:49`, `print.js:19`. A half-open connection leaves Send disabled behind a `…` label **indefinitely** |
| **No retry anywhere** | One failed `POST /api/orders` is a toast. The guest must notice and tap again |
| **No idempotency key** | The dangerous case: the POST is committed server-side but the response never arrives. The guest sees a failure, taps again, and **a second real order is created**. `ORDERS` has no idempotency column and no unique constraint that would catch it. Two identical orders on one table is the single most likely data-integrity failure in a venue with bad wifi |
| **The staff board fails silently** | `staff.js:208-215` — on a non-401 error `refresh()` just `return`s. There is **no disconnected indicator**, no stale marker, no retry backoff. A board that stopped polling at 20:04 looks exactly like a board with no orders after 20:04. The waiter stops trusting it within one service |
| **`/api/menu` is `no-store`** | `api.js:11-18`. Every page load refetches the full 161-item payload over a venue LAN. `/assets/` and `/fonts/` are `immutable` for a year, so the code and fonts do cache — it is the data that does not |
| **No optimistic UI on Send** | The button disables, the guest waits |
| **The only mitigation is the guest cart** | `localStorage`, per location, ids and quantities only, restored after the catalogue is built, cleared only inside the 201 path. That is genuinely good work and it is the only resilience in the product |

Ethiopia and the Gulf are exactly the markets where this matters: congested
restaurant wifi, captive portals, power cuts mid-meal, and mobile data that drops
for seconds at a time.

### 3.7 Other production gaps

| Gap | Evidence |
|---|---|
| **`readOrders` caps at 200 rows** | `db.js:629`. A venue that passes 200 orders loses the oldest from the board **silently**. "Served today" filters client-side from that same list, so its contents are wrong too |
| **No guest order tracking** | After the confirmation screen the guest has no way to see whether their order is still coming. Tracked in `PROJECT_NOTES.md:47` as unfinished |
| **No cancellation, void or reprint** | Deliberate (`README.md:630-634`) and defensible. But there is also **no order edit after send** — a wrong quantity means a waiter walks over |
| **No section-level availability and no bulk action** | Sold-out is per dish only. Turning off a whole section is 12 taps |
| **No table management** | Seats and zone exist in config but nothing reads `seats` or `zone` |
| **History has no true pagination** | 100 rows a page with a "narrow the filters" message. Fine for a demo; wrong once a venue keeps years |
| **30 retired rows (ids 201–803) are demo leftovers in the local database** | Verified. `menu.json` lists 161 items and none of those ids, and `orders.db` is gitignored — **so a fresh clone is clean.** Worth knowing, not worth fixing |
| **`data/app.db` is a 0-byte orphan** | Referenced by nothing (`grep` confirms) |
| **`REPO_STATE.md` is stale and contradicts the tree** | Generated 2026-10-04 and says "Version control: none". The repo has 8 commits. It also says `.session-secret` is ungitignored (now it is not) and that `nextOrderId()` collides at 10000 (fixed in `34481eb`) |
| **`[DOC CONFLICT]` `PROJECT_NOTES.md` is stale on photography** | It says "no photograph exists yet" and "8 items carry a `photoNote`". **Verified today: 8 photographs exist on disk, 8 items set `photo`, and 0 items carry a `photoNote`** — which is exactly what the contract requires once a photograph lands |
| **`[DOC CONFLICT]` `README.md` does not mention `public/assets/css/theme.css`** | All four pages load it; the layout section lists `base, guest, staff, print` only and omits `history.css` too |
| **No deployment of any kind** | Nothing is running anywhere. `qr.baseUrl` points at a domain that does not resolve |

---

## 4. Clone readiness

### 4.1 The blocker

> **`data/config.json` is listed in `.gitignore` (line 13) and is not tracked in git.**
> Verified: `git ls-files data/` returns `QUESTIONS-for-owner.txt`, `REVIEW-am.txt`,
> `menu.json` — and nothing else. `git ls-files --error-unmatch data/config.json`
> fails.

**A fresh clone cannot serve.** `config()` returns `null` (`src/config.js:20-27`
returns the fallback when `statSync` throws), `publicConfig()` then dereferences
`c.brand` (`api.js:44`) and every API route answers **500**. `seed()` returns
immediately on an empty menu, so the failure is silent until a browser hits it.

This directly contradicts the product's central claim — *"three files, no code"*.
That claim holds for *replacing* a brand in an existing working tree. It does not
hold for *obtaining* one.

**The fix is small.** The file must stay untracked (it holds `scrypt` password
hashes), so ship a tracked `data/config.example.json` with placeholder values, a
one-line "copy this to config.json" step, and a startup message naming the file
instead of serving 500s.

### 4.2 What must change per client

**Data only — no code (the promise holds)**

| Step | File | What |
|---|---|---|
| 1 | `data/config.json` | `brand.*` (name, descriptor, tagline, address, hours, phone, logo, hero) — every language the venue offers |
| 2 | `data/config.json` | `colours.*` — the whole palette; `theme.js` writes every `var()` from it and derives contrast from luminance |
| 3 | `data/config.json` | `type.display` / `type.body` — **only within the three faces `server.js` already serves** (see below) |
| 4 | `data/config.json` | `currency.code` / `symbol` / `decimals` |
| 5 | `data/config.json` | `copy.guest` and `copy.staff` — **every key, in every language they offer.** Omitting one fails `lint:data`. This is the largest per-client cost and it is real: 130 keys × N languages |
| 6 | `data/config.json` | `copy.languages[]` — add, remove, set `visible`, set `itemNameLanguages` |
| 7 | `data/config.json` | `service.ticketPrefix` (`GH` → their initials), `waitMinutes`, `noteCharacterLimit` |
| 8 | `data/config.json` | `qr.baseUrl` → a domain that actually resolves |
| 9 | `data/config.json` | `locations.tables[]` / `.rooms[]` — id, label, `number` |
| 10 | `data/config.json` | `staff[]` — usernames and `npm run set-password` hashes. **One account; there is no UI to add one** |
| 11 | `data/config.json` | `demo.allowUnscannedDemo` — confirm `false` before a guest ever sees it |
| 12 | `data/menu.json` | categories (id, order, names) and items (id, category, names, prices, availability) |
| 13 | `public/assets/photos/` | real WebP, 4:3, ≤256 px, lowercase, `-v1`, one file per dish, and **hand-authored filenames** — nothing slugifies a dish name |
| 14 | `public/assets/` | the logo and, optionally, `brand.heroPhotoSrc` — local paths under `/assets/` only |
| 15 | — | `npm run reseed`, then restart or refresh (`data/` is watched) |

**Code edits the promise does *not* cover — know these before you sell it**

| Edit | File:line | Trigger |
|---|---|---|
| `ALLOWED_FONT_FILES` | `server.js:25-29` | **Any brand font other than Archivo + Karla.** Also `scripts/lint-data.js`. This is the most likely one to bite |
| `USER = 'headwaiter'` | `scripts/e2e.js:21` | Any client whose account has another name — **the gate cannot run** |
| `STATUSES` | `db.js:189` | A client wanting different states ("served", "cancelled") |
| `QR_PATH` | `server.js:54` | A client wanting `/table/` or `/room-service/` |
| Settings allow-list | `db.js:475,526` | Any switch beyond pause and chime |
| Amharic units | `i18n.js:138` | Any client without Amharic |

**Operational prerequisites**

| Item | Status |
|---|---|
| Node ≥ 22.5 (needs `node:sqlite`) | Declared in `package.json`; developed on 24 |
| Runtime dependencies | **Zero.** `node server.js` works on a fresh clone with nothing installed |
| Dev dependency | `qrcode`, test-only |
| Windows | `npm.cmd` — plain `npm` is blocked by policy here |
| Database | Created and seeded on first boot; `orders.db` is gitignored |
| Process manager / systemd unit / container | **None.** "Deploy" means `node server.js` on a box |
| Reverse proxy / TLS config | **None** |
| Windows path assumption | None in the code; `PATH`/`sep` handled. Not verified on Linux — `[UNVERIFIED]` |
| Data residency | Everything stays on the box or the venue's own server. Nothing calls out to a third party, enforced by `lint-data` across 16 served files |

---

## 5. Competitors

**Browse status:** the `websearch` tool returned *cancelled* on every attempt, and
most vendor sites returned 404 through the fetch tool. I got through **DuckDuckGo
HTML** and read vendor snippets only. **I have not read a single vendor pricing page
or product page in full.** Every cell below is sourced to a snippet I actually saw.
Anything I could not see is marked `[?]` rather than guessed, and no cell is filled
from general knowledge.

**The feature checklist is mine.** The instruction said "otherwise use my checklist"
but no checklist was attached, so I derived ten decision-relevant features from the
category. Swap in yours and I will re-mark.

### 5.1 The five

| # | Product | Position | Sourced from |
|---|---|---|---|
| 1 | **Toast** (US) | QR guest ordering + KDS + POS hardware | `pos.toasttab.com` KDS page, `support.toasttab.com` QR-code article, `doc.toasttab.com` platform guide |
| 2 | **Square for Restaurants** (Block, US) | QR dine-in ordering + Android KDS | `squareup.com` QR-code-ordering page, Square KDS page, Google Play listing |
| 3 | **Olo** (US, enterprise) | White-label ordering platform, POS-integrated, API-first | `olo.com`, Olo Help Centre "Ordering Platform Overview", NFA partner page |
| 4 | **Mews** (global hotel PMS) | Hotel PMS whose F&B module does tableside **and** in-room dining | `mews.com` ePOS and F&B pages, `help.mews.com` "Room orders" and "Kitchen screen for room orders", Mews Community |
| 5 | **Table-Tap / DigiM class** (India) | Low-cost QR menu + ordering, ₹999/month, delivery-platform aggregation | `table-tap.in`, `digital-menu.in`, `touchqr.in`, `tabology.com` snippets |

Verified core features, product by product:

**Toast** — QR code generation for menus and online ordering; Mobile Order & Pay (guest scans, browses, **orders and pays**, Apple Pay); KDS replaces paper tickets; tickets appear in firing order, oldest left / newest right; staff actions to **bump, reroute and resolve** tickets; configurable prep stations; POS edits flow through to the KDS.

**Square for Restaurants** — QR code ordering: diners scan, **order and pay** from their phone; Square KDS is an **Android** app showing digital tickets in place of printers; **multiple KDS screens split by prep station or by order source** (POS, Square Online, delivery partners); ticket time tracking, order status, item prioritisation.

**Olo** — customisable online ordering; **fully branded white-label website/app**; **API access** (Connect API) for end-to-end e-commerce; **integrations with popular POS systems**; plus a wider suite — payments, delivery, catering, loyalty, marketing, revenue management. Positioning is enterprise chains and virtual brands.

**Mews** — cloud PMS used by 15,000+ properties; **ePOS**: mobile hotel-restaurant POS with **tableside ordering, PMS-integrated room charges and real-time menu updates**; **Flexkeeping in-room dining** — create, track and automate guest dining orders from order creation to delivery, with coordination between room service, kitchen and front office; a **dedicated kitchen screen for room orders**; F&B reporting and automated promotions; guests can now **put an F&B charge to their room** from Digital Ordering.

**Table-Tap / DigiM class** — one QR per table, scan → select table → order; digital menu; **real-time orders**; **Swiggy and Zomato integration**; **UPI payments**; sales analytics; live kitchen KOT; **₹999/month** price point; marketed at restaurants, cafés, hotels and dhabas. A very long tail of near-identical products at this price.

### 5.2 Feature matrix

`✔` seen in a source snippet · `✘` snippet contradicts or the product's own page does not list it · `[?]` **could not verify** · `U` unique to this project

| Feature | This project | Toast | Square | Olo | Mews | Table-Tap class |
|---|:--:|:--:|:--:|:--:|:--:|:--:|
| QR menu at the table | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| Guest submits to kitchen, no waiter entry | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| **In-room / hotel room ordering** | ✔ | `[?]` | `[?]` | `[?]` | **✔** | `[?]` |
| **Staff web board with status lanes** | ✔ | ✔ KDS | ✔ KDS | `[?]` | ✔ | ✔ KOT |
| Per-dish sold-out at runtime | ✔ | `[?]` | `[?]` | `[?]` | `[?]` | `[?]` |
| Venue-wide pause ordering | ✔ | `[?]` | `[?]` | `[?]` | `[?]` | `[?]` |
| **Order history with a real delivery timestamp** | ✔ | `[?]` | ticket times `[?]` | `[?]` | `[?]` | `[?]` |
| Guest-side order status | ✘ | `[?]` | `[?]` | `[?]` | `[?]` | `[?]` |
| **Payments in-app** | ✘ deliberate | ✔ | ✔ | ✔ | ✔ | ✔ UPI |
| POS / hardware tie-in | ✘ | ✔ | ✔ | ✔ integrations | ✔ PMS | `[?]` |
| Delivery-platform aggregation | ✘ | ✔ | ✔ | ✔ | `[?]` | ✔ Swiggy/Zomato |
| Analytics / COH reporting | ✘ | `[?]` | `[?]` | ✔ marketing/BI | ✔ F&B | ✔ sales |
| Loyalty / CRM | ✘ | `[?]` | `[?]` | ✔ | `[?]` | `[?]` |
| **Multi-language menu** | ✔ 2 live / 4 written | `[?]` | `[?]` | `[?]` | `[?]` | `[?]` |
| **RTL / Arabic** | ✘ not implemented | `[?]` | `[?]` | `[?]` | `[?]` | `[?]` |
| **Offline / weak-network resilience** | ✘ | `[?]` | `[?]` | `[?]` | `[?]` | `[?]` |
| **On-premise, self-hosted, no SaaS fee** | **✔ U** | ✘ cloud | ✘ cloud | ✘ cloud | ✘ cloud | ✘ cloud |
| **Zero runtime dependencies, one process** | **✔ U** | ✘ | ✘ | ✘ | ✘ | ✘ |
| **Priced in local currency, not per-seat SaaS** | **✔ U** | ✘ | ✘ | ✘ | ✘ | ✘ |
| **Language completeness enforced by a build gate** | **✔ U** | `[?]` | `[?]` | `[?]` | `[?]` | `[?]` |
| Real dish photography only, no placeholders | ✔ | `[?]` | `[?]` | `[?]` | `[?]` | `[?]` |

**Where the honest reading lands:** every one of the five is cloud, none is
self-hostable, and all five take payments. This project's real position is not
"better KDS" — it is **the only one a venue can run on its own box, on its own
network, for nothing, with its data never leaving the building, in its own
languages, with no per-seat fee and no PCI scope.** It is also the weakest of the
five on everything a Western venue expects: no payments, no reporting, no loyalty,
no delivery aggregation, no analytics, no second language on the dishes.

**[UNVERIFIED] The single biggest gap in this section** is that I could not read a
vendor page in full, so the `[?` cells — including the Arabic/RTL row, which is the
row that matters most for the Gulf — are unverified rather than absent. Before this
goes in front of anyone, those cells need a real pass.

---

## 6. Three unique features worth building

These are **proposals**. None of them exists today. I have kept each one grounded
in what this codebase already has, so none of them is invented from outside.

### U1 — The guest watches their own ticket, on their own phone

A guest-facing status view at `/?t=T7&r=GH-0042`: live status, the dish they
ordered, and a running "since sent" figure that stops when the order is delivered.
Same design language, same languages, no new staff surface.

**Effort: M.** `delivered_at` and `fulfilment()` already exist and already work
(`i18n.js:185-190`). It needs a guest-scoped token on the reference, a public read
route that returns one order and nothing else, a small status screen, and a rule for
when the link stops working.

**Why Ethiopia and the Gulf pay for it.**
- A guest who cannot read the board's status has exactly one way to find out, and
  it is walking to the counter — which in a busy Addis lounge or a Dubai hotel
  restaurant costs a waiter about forty seconds of English or Arabic every single
  time. This removes that trip and the wait with it.
- The confirmation screen currently ends the relationship. The guest closes the
  tab. A live ticket keeps them at the table, which is where the second order
  comes from.
- It is the cheapest possible demonstration of value to a sceptical owner: "look,
  my waiter did not have to come over".

**Risk.**
- **Table-code privacy is the whole problem.** `/t/T7` is printed on the table and
  is not a secret. Anyone who photographs it and replays it with a guessed `r=`
  reads another party's order and their note. The reference must be unguessable
  for this purpose even though it is deliberately readable (`GH-0042` exists so a
  waiter can shout it). **Both cannot be true of the same value** — this needs a
  second, opaque token on the link.
- The next party at table 7 must not see the previous party's order. The link needs
  a real expiry, and "expiry" here is a social event, not a clock.
- It pulls against the project's own rule that orders are requests with no
  cancellation. A guest watching a ticket tick is a guest forming an expectation.
  Scope it to *status only*, never to editing, or the no-cancellation decision
  quietly stops being true.

### U2 — Stop guessing the wait; measure it

Replace `estimateWait()`'s formula with the venue's **own** realised fulfilment
times, per section, from `delivered_at − created_at` — the number already being
written today and never read for anything. Quoted from a rolling median of what
this kitchen actually did this week, with a per-section load indicator so the board
can see which station is behind before the guests do.

**Effort: M.** `delivered_at` is already write-once and already queried by
`readHistory()`. This is a query, an aggregate, a `copy` string per language, and a
cold-start fallback — no schema change.

**Why Ethiopia and the Gulf pay for it.**
- A quoted wait is a promise. This product currently makes one up from a formula
  and never checks whether it was right. In a hotel that is the difference between
  a floor manager who can plan staffing and one who guesses.
- A section-level "main is 24 minutes behind" view is the artefact a general
  manager negotiates with, and the artefact that justifies the licence.
- It is also the honest sales story: *"we measure your kitchen, and here is what it
  did last week."* Nobody else in the shortlist I looked at offers that without an
  analytics module and an integrator.
- The Gulf specifically: hotels already run on service-level targets. A number they
  did not have to ask for is worth paying for.

**Risk.**
- **Cold start is real.** A new venue has no data, and a median of three orders is
  worse than the formula it replaced. It needs a stated minimum sample size and an
  honest fallback, and the UI has to say which one is showing.
- One 90-minute outlier during a power cut should not become the new quoted wait.
  Needs trimming and a floor.
- **Do not surface this to guests as a range.** "22–40 min" is read as "we are slow".
  The guest-facing figure should stay a single honest number.

### U3 — On-premise, zero-dependency, verifiable deployment

Turn "it runs on a box" from an accident into a product: a documented install, a
supervisor unit, a health check that is actually monitored, a connectivity readout
so staff know when the board has stopped talking, a scheduled snapshot with
retention and an off-site copy step, and a **restore drill** that proves a backup
can be booted. Keep `check-deps` as a shipped gate so a client can prove to an
auditor that the running service imports nothing from outside Node's standard
library.

**Effort: M** for the install + monitoring + backup schedule; **L** if a real
off-site/encrypted snapshot path is included.

**Why Ethiopia and the Gulf pay for it.** This is the differentiator against all
five competitors in §5, and it is worth money in both markets:
- **No monthly fee, no per-seat licence.** A three-star hotel in Addis is not going
  to pay a US SaaS per-cover charge for a QR menu, and the price ceiling in the
  shortlist I found is around ₹999/month — which is already the *cheap* end.
- **Data never leaves the country.** Local hosting requirements, and hotel groups
  with their own data-residency rules, are hard blockers for a US cloud vendor and
  are a checkbox for this.
- **No PCI scope**, because there are no payments. That is a genuine audit answer.
- **It keeps working when the internet does not.** Venue wifi, a captive portal, a
  diesel generator cutting over — a LAN deployment keeps taking orders. A cloud KDS
  cannot.
- It is also the only option in this list a client can audit themselves.

**Risk.**
- **Support becomes the product.** No dashboard, no uptime monitoring, no auto
  updates means every version bump is a site visit or a phone call. That is a real
  recurring cost that has to be priced in from day one, not discovered at client ten.
- **The connectivity readout is the critical piece and it is the smallest.** The
  board currently fails silently (`staff.js:214`). A waiter who cannot tell a dead
  board from an empty one will stop trusting the system within a week, and no
  amount of KDS quality recovers that.
- Off-site copies mean this process handles customer data outside the venue. That
  needs encryption and a retention policy decided before the first client, not after.
- Zero dependencies is a real operational advantage *and* a real security-review
  burden: someone has to own "we are still on supported Node".

---

## 7. Phased build plan

Each phase has **one** test that proves it. Tests marked **owner-run** require
`STAFF_PASSWORD` and a live server; everything else is offline and can go into
`npm test`.

**Rule for the whole plan: `npm test` must stay green, and the existing 316-check
e2e gate must be re-run and recorded at the end of every phase.** It has not been
run since commit `34481eb`, three commits ago. **Re-establishing a green baseline is
P0 step one, before anything else is built.**

| Phase | Scope | Test |
|---|---|---|
| **P0 — Clone readiness** *(do this first; the product cannot currently be cloned and run)* | Track `data/config.example.json`; stop gitignoring `config.json`; fail loudly at boot when it is missing instead of serving 500s. `STAFF_USER` env in `e2e.js`. Drive `ALLOWED_FONT_FILES` from `config.json` so a client can change fonts without editing `server.js`. Add `theme.css` and `history.css` to the README layout. Reconcile the stale photography claims in `README.md` / `PROJECT_NOTES.md`. | **`npm run check:clone`** *(new, offline)* — `git archive` HEAD into a temp dir, write `config.json` from the example, run `node server.js`, assert `/api/config` 200 and `/api/menu` returns 161 items. **Also re-run `test:e2e` and record the count.** |
| **P1 — Security baseline** | Login rate limiting with backoff and lockout. `Secure` cookie flag (gated on TLS). Persistent sessions so a restart does not end service. Either wire `signPayload()` as a real CSRF token or delete it. Sanitise 500 bodies. Add CSP and HSTS. Sanitise the staff password (trim). Audit log for sold-out / pause / status changes. Rate limit `POST /api/orders`. | **`npm run test:auth`** *(new, offline)* — assert that N wrong passwords lock the account for M minutes, that the lockout is per-username, that a correct password after expiry succeeds, that the CSRF token round-trips and that a request without it is refused. |
| **P2 — Time correctness** | Venue timezone in `config.json`. Rewrite the history date filter as a **local** day range in that timezone. Format every clock and date from the venue timezone, not the device's — including the board clock. Fix the wrong comment at `i18n.js:193-196`. Introduce a business day so "Served today" is a date question, not a status one. | **`npm run test:tz`** *(new, offline)* — fixed timestamps around UTC midnight under `Africa/Addis_Ababa`, `Asia/Dubai` and a deliberately wrong device zone; assert an order delivered at 01:00 local files under **today** and that every rendered clock equals the venue's wall clock. |
| **P3 — Money correctness** | **Snapshot the price onto `ORDER_ITEMS`** so a past order's total can never change. Daily sales and covers on the board and in history. Add tax / service-charge slots. Make the wait estimate read the measured median (U2), with a cold-start fallback. | **`npm run test:totals`** *(new, offline)* — place an order, raise that dish's price, `reseed`, and assert the stored total and line totals are **byte-identical**. Repeat for a retired dish. |
| **P4 — Backups that are backups** | Scheduled snapshots with retention. Include `public/assets/photos/`, the logo and the fonts. An off-site copy step (encrypted, documented). **A restore drill**: restore a snapshot into a fresh database and boot a server against it. | **`npm run test:restore`** *(new, offline)* — take a snapshot, place a known order, restore it into a temp dir, boot a server on it and assert the order is present, the menu seeds, and the integrity check passes. **Fails on 0 orders, as `restore-check` already does.** |
| **P5 — Weak network and the guest ticket** *(U1 + the silent-failure fix)* | Idempotency key on `POST /api/orders` — the double-tap duplicate. `AbortController` timeout on every `fetch`. A disconnected banner on the board when polling fails. Service worker so the menu opens on a bad connection. Guest status view with an opaque table-scoped token. Raise the `readOrders` cap and paginate properly. | **`npm run test:network`** *(new, offline)* — assert that the same idempotency key submitted twice creates **one** order, that every client `fetch` carries a timeout, and that a poll failure sets a visible stale marker. Then **owner-run** e2e groups 10 (idempotency) and 11 (guest ticket + token cannot read another table's order). |
| **P6 — Language completion and RTL** *(do not start before P2 — dates and RTL are the same class of problem)* | Afaan Oromo and Somali **dish and section names** — today: zero. Fill `description`. Add real plural forms. Implement `dir`: apply `copy.languages[].dir` to `documentElement` and audit every left/right assumption in the CSS. Serve an Arabic face and an `unicode-range` for it. Ethiopic date and numeral formatting. | **`npm run lint:langs`** *(new, offline)* — assert every offered language has a name for **every** live item and category (not just the interface copy), and that flipping a language to `rtl` sets `dir="rtl"` on the document and that no fixed `left`/`right` physical property remains in the rules the audit flags. |
| **P7 — Payments** *(only if a client contract requires it; it changes the whole risk profile)* | Deliberately absent today. Would bring a PCI scope, a provider, a settlement story and an offline-tap failure mode that does not exist yet. | **Out of scope until a signed client asks.** Say so in the pitch rather than implying it is planned. |

---

## 8. Things I could not verify

| Item | Why |
|---|---|
| Any current green e2e run | `test:e2e` was not run, by instruction. The only recorded run in the tree is red and stale |
| Behaviour in a real browser | No browser was launched. Every UI statement here is read from source |
| Responsive layout at 360/390/430/740/800/1280 px | Checked by hand at some point per `PROJECT_NOTES.md`; not re-measured |
| Any accessibility audit | No tooling was run |
| The photograph **decode** path in a browser | The lint reads 30 header bytes; `dropBrokenPhoto()` runs on a stub DOM. A correctly sized but undecodable WebP is only caught by a real browser |
| Linux / macOS operation | Only Windows was exercised |
| Performance under load | No test of any kind exists |
| Competitive `[?]` cells in §5.2 | `websearch` was cancelled every time and most vendor pages returned 404. I read DuckDuckGo snippets only, never a vendor page in full — **the Arabic/RTL row is entirely unverified** |
| Whether `REPO_STATE.md` or `PROJECT_NOTES.md` should be retired | Their content is contradicted in several places; correcting them is a code/doc change and was out of scope |
| Real photograph provenance | The 8 WebP files exist and pass the byte contract. Whether they are genuine photographs of these dishes in this venue, shot under the art direction in `README.md:198-237`, cannot be checked from the file |

---

## Files modified

**None.** `PROJECT_STATE.md` is the only file created, and it is outside every
`.gitignore` rule so it is visible to `git status`.

Commands run: `npm test` (read-only, passed), `git log` / `git status` /
`git ls-files` (read-only), a read-only `node:sqlite` probe against `data/orders.db`,
and two scratch files under `%LOCALAPPDATA%\Temp\opencode`.