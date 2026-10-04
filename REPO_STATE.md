# REPO_STATE.md

**Generated:** 2026-10-04 · **Repo:** `C:\Users\user\Downloads\HotelRestaurant QR Ordering (showcase v1)`
**Method:** read-only inspection. **No existing file was modified.** This document is the only file created.
**Version control:** none. Not a git repository; nothing is committed; no history is recoverable.

---

## 1. Test results

### `npm.cmd test` — **PASSED, exit code 0**

Ran three read-only scripts in sequence. No server needed.

| Stage | Script | Result |
|---|---|---|
| 1 | `scripts/check-deps.js` | **PASS** — 20 source files scanned; the application imports **nothing outside `node:`**; 1 dev-only reference (`scripts/verify-qr.js -> qrcode`), reported separately as not in the serving path; **zero runtime dependencies** |
| 2 | `scripts/verify-qr.js` | **PASS** — 20 codes generated from `data/config.json` (10 tables + 10 rooms) at EC level **Q** against `https://qr.garahouse.et`, plus 20 more at level **M** and 20 at level **H**; **125 symbols round-tripped with zero RS syndromes, 69 matched the reference module-for-module, 59 skipped as not comparable, 0 failed** |
| 3 | `scripts/lint-data.js` | **PASS** — languages `en, am, af, so`; 15 served files scanned for external hosts; item names required in `en, am`; descriptions required in `en`; menu **161 items, 17 categories**; photograph contract **0 items reference a photo, 0 files in `public/assets/photos/`**; `data/` reported clean |

Two `skip` lines appear in the QR output and are **expected, not failures** — payloads too long for the pinned version at higher EC levels:
`Q yyy…` (190 bytes, will not fit v10 at Q) and `H xxx…` / `H yyy…`. Each was still round-trip verified at lower levels.

The lint's own photograph verdict, quoted verbatim:

> `no photographs yet, so every dish renders as a clean text row - that is valid, not a gap. Real photographs are still to come.`

### `npm.cmd run test:e2e` — **NOT RUN**

This is a deliberate refusal, not an omission. `PROJECT_NOTES.md:60` states the standing project rule:

> "The user runs `npm.cmd run test:e2e` manually with `STAFF_PASSWORD` set. **Do not run `test:e2e` and do not change any credential**."

To run it yourself:

```powershell
$env:PORT='3100'; node server.js        # in one shell
$env:STAFF_PASSWORD='<the venue password>'; npm.cmd run test:e2e
```

It needs a **live server** (`BASE`, default `http://localhost:3100`) and reads/writes the real `data/orders.db`. Note it falls back to a hardcoded `PASS = 'gara1948'` when `STAFF_PASSWORD` is unset (`scripts/e2e.js:14`).

### Stale test figures found while running

| Claim | Location | Actual |
|---|---|---|
| "19 files scanned" | `PROJECT_NOTES.md:27`, `README.md:501` | **20** source files |
| "Full e2e gate passed: 210 checks, EXIT CODE 0" | `PROJECT_NOTES.md:27` | The only recorded run, `e2e-output.txt`, is **306 passed / 1 failed**, written 2026-10-02 06:32 |

`e2e-output.txt` predates `scripts/e2e.js` (last modified 11:11 the same day) and 17 files changed after it. **There is currently no evidence of a green full-suite run against the present tree.**

---

## 2. File tree summary

```
HotelRestaurant QR Ordering (showcase v1)/
├── server.js                9.7 KB   HTTP server, static serving, routing, boot/seed
├── package.json             1.2 KB   7 scripts; dependencies {} ; devDependencies { qrcode }
├── package-lock.json       11.5 KB
├── .gitignore              91 B      node_modules/, data/*.db*, *.log, .DS_Store, .env
├── README.md               32.5 KB   product documentation incl. Photography section
├── PROJECT_NOTES.md        19.4 KB   working notes; must stay under 60 lines
├── e2e-output.txt          36.8 KB   last recorded e2e run — RED, and stale
├── fonts/
│   ├── archivo-latin-variable.woff2            34.9 KB
│   ├── karla-latin-variable.woff2              32.1 KB
│   ├── karla-latin-variable-italic.woff2       33.0 KB
│   ├── OFL.txt                                 5.0 KB   licence — NOT served
│   └── README.md                               2.2 KB
├── src/                              the server; zero runtime dependencies
│   ├── config.js  2.5 KB   data/ loading, mtime cache, qrBaseUrl()
│   ├── db.js     23.5 KB   schema, migrations, seed, all queries
│   ├── api.js    16.5 KB   14 routes, guards, order logic
│   ├── auth.js    3.5 KB   scrypt, in-memory sessions, cookies
│   └── qr.js     16.8 KB   hand-rolled QR encoder, no dependencies
├── public/                           everything the browser receives
│   ├── index.html    7.8 KB   guest app
│   ├── staff.html    8.0 KB   service board
│   ├── history.html  6.4 KB   order history
│   ├── print.html    2.3 KB   printable QR sheet
│   └── assets/
│       ├── css/  base 17.7 · guest 29.0 · staff 33.8 · history 12.6 · print 5.3 KB
│       └── js/   guest 47.5 · staff 39.6 · history 15.1 · print 8.8 · i18n 9.1 · theme 4.6 KB
├── data/                             THE BRAND FILE + THE MENU + the database
│   ├── config.json       38.6 KB   brand, colours, type, copy ×4 langs, service, qr, locations, staff
│   ├── menu.json         54.2 KB   161 items, 17 categories, 4-language names
│   ├── orders.db        126.9 KB   SQLite (WAL)
│   ├── orders.db-wal      3.3 MB   ⚠ 26× the database — never checkpointed
│   ├── orders.db-shm     32.8 KB
│   ├── .session-secret      64 B   HMAC secret, mode 0600
│   ├── app.db                0 B   ⚠ orphan, nothing references it
│   ├── QUESTIONS-for-owner.txt 6.4 KB   11 open owner questions
│   └── REVIEW-am.txt          5.5 KB   17 Amharic names for native review
├── scripts/
│   ├── check-deps.js   2.7 KB   proves zero runtime dependencies
│   ├── verify-qr.js   12.7 KB   proves the encoder against a reference
│   ├── lint-data.js   51.0 KB   copy, translations, prices, photos, fonts, hosts
│   ├── e2e.js         82.0 KB   the full gate over real HTTP
│   ├── reseed.js       2.1 KB   reload the menu into the database
│   ├── set-password.js 4.0 KB   write a staff password hash
│   ├── rebuild-menu.js 10.5 KB  regenerate menu.json from a brief table
│   └── review-am.js    5.2 KB   list Amharic names for native review
├── node_modules/                  26 packages — devDependency tree of `qrcode` only
└── data-backup-*/ , data-baseline-20261001-1442/    11 pre-change snapshots
```

**Counts:** 20 source files scanned by `check-deps`; 15 served files scanned by `lint-data`; 7 HTML/CSS/JS surfaces; 14 API routes; 7 database tables; 7 npm scripts; 11 snapshots.

---

## 3. Every page

| URL | File | Auth | What it is |
|---|---|---|---|
| `/t/:id` | → 302 → `/?t=:id` | none | QR path for a **table**. `id` matched by `^\/(t\|room)\/([A-Za-z0-9_-]{1,12})\/?$` |
| `/room/:id` | → 302 → `/?room=:id` | none | QR path for a **room**, same regex |
| `/` | `public/index.html` | none | **Guest app.** One continuous scrolling menu, no welcome screen. Resolves `?t=` / `?room=` against `config.locations`; an unknown id swaps the app for `#lost` (brand, venue's own words, ask-for-a-waiter, its own language switcher) |
| `/staff`, `/staff/` | `public/staff.html` | client-side | **Service board.** Sign-in, then header / pause bar / 4 status tabs / All-Tables-Rooms filter / 3 lanes / "Served today" / Menu panel |
| `/staff/history`, `/staff/history/` | `public/history.html` | client-side | **Order history.** Same sign-in, same `.navlink` nav. 3 filters + Clear, 9-column table that reflows to record cards on a phone |
| `/print`, `/print/` | `public/print.html` | client-side | **Printable QR sheet.** Sign-in, then a sheet of 20 labelled cards stamped from `qr.baseUrl` |
| `/healthz` | inline | none | `{"ok":true}` |
| `/fonts/<name>` | `fonts/` | none | **Allow-list of exactly 3 files.** Anything else in `fonts/` — including `OFL.txt` and `README.md` — is 404 by design |
| `/assets/**`, `/*` | `public/` | none | Static. Traversal-guarded; `immutable` (31536000s) for anything under `/assets/` |

⚠️ The three staff pages are **statically served to anyone**. Each grants no data on its own: the page holds no orders, and every API route it needs is `staffOnly`. An anonymous caller gets an empty shell and a 401 from the API. **VERIFIED** (`server.js:106-112`, `api.js:437-441`).

**Headers set on every response** (`server.js:78-79`): `x-content-type-options: nosniff`, `referrer-policy: same-origin`.

---

## 4. Every API route

All JSON responses are `content-type: application/json; charset=utf-8` + `cache-control: no-store`.

| # | Method | Path | Auth | Request | Success | Errors |
|---|---|---|---|---|---|---|
| 1 | GET | `/api/config` | public | — | 200: `brand, colours, type, currency, copy, service{waitMinutes, noteCharacterLimit, ticketPrefix, orderingPaused}, locations, qr.baseUrl, demo.allowUnscannedDemo` — **no secrets, no staff list** | — |
| 2 | GET | `/api/menu` | public | — | 200: `{categories, items}` — **`photoNote` destructured away** so it never reaches a browser | — |
| 3 | POST | `/api/orders` | public | `{location, items:[{menu_item_id, quantity}], lang, note}` | **201**: `{order, wait_minutes}` | 400 `BAD_LOCATION` · **503 `ORDERING_PAUSED`** · **409 `SOLD_OUT`** (names the dish + its id) · 400 `EMPTY` |
| 4 | GET | `/api/orders` | **staff** | `?since=<iso>` | 200: `{orders}` (newest first, capped 200) | 401 |
| 5 | POST | `/api/orders/:id/status` | **staff** | `{status}` | 200: `{order}` | 400 (status not in `STATUSES`) · 404 (no such order) · 401 |
| 6 | GET | `/api/menu/stock` | **staff** | — | 200: `{categories, items}` with **`soldOut` and `available` spelled out separately** | 401 |
| 7 | GET | `/api/history` | **staff** | `?date=&ref=&place=&limit=` | 200: `{orders}` — membership is `delivered_at IS NOT NULL`; `limit` clamped 1-200, default 50 | 401 |
| 8 | GET | `/api/settings` | **staff** | — | 200: settings + `soldOutCount` | 401 |
| 9 | POST | `/api/settings` | **staff** | `{orderingPaused?, chime?}` | 200 | 401 — only the two known switches are written, and only when a boolean was sent |
| 10 | POST | `/api/menu/items/:id/sold-out` | **staff** | `{soldOut: boolean}` | 200 | 400 (id not a number / not boolean) · **404 (no such menu item — never a quiet success)** · 401 |
| 11 | POST | `/api/auth/login` | public | `{username, password}` | 200 `{staff}` + `Set-Cookie` | 401 — **identical message for unknown user and wrong password** |
| 12 | POST | `/api/auth/logout` | public | cookie | 200 `{ok:true}` + clearing cookie | — |
| 13 | GET | `/api/session` | public | cookie | 200 `{staff}` or `{staff: null}` | — |
| 14 | GET | `/qr.svg` | **staff** | `?target=<url>&label=` | 200 `image/svg+xml`, `cache-control: private, max-age=3600`; EC level **Q**, scale 8, ink from config, white light | 400 (no target) · 401 — **not under `/api/`, but routed through the same handler** |

**Any unmatched `/api/*` or `/qr.svg`** → 404 `{"error":"no such endpoint"}`. **Any uncaught handler error** → 500 `{error: err.message}` (`api.js:446-449`).

### Which client calls what

| Client | Calls |
|---|---|
| `theme.js` | `/api/config` |
| `guest.js` | `/api/config` (×2), `/api/menu`, `POST /api/orders` |
| `staff.js` | `/api/config`, `/api/session`, `GET /api/orders`, `POST /api/orders/:id/status`, `/api/settings` (GET+POST), `/api/menu/stock`, `POST /api/menu/items/:id/sold-out`, `/api/auth/login`, `/api/auth/logout` |
| `history.js` | `/api/config`, `/api/session`, `/api/history`, `/api/auth/login`, `/api/auth/logout` |
| `print.js` | `/api/config`, `/api/session`, `/api/auth/login`, `/qr.svg` |

---

## 5. The data model

**Engine:** SQLite via `node:sqlite` `DatabaseSync`. File `data/orders.db`. `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`.

### Tables (`src/db.js:22-88`)

```sql
MENU_ITEMS (
  id          INTEGER PRIMARY KEY,
  category    TEXT    NOT NULL,
  name        TEXT    NOT NULL,          -- default-language text
  description TEXT    NOT NULL DEFAULT '',
  price       INTEGER NOT NULL,          -- whole birr, 0 decimals
  image_url   TEXT,                      -- from menu.json `photo`
  available   INTEGER NOT NULL DEFAULT 1,-- the FILE's truth, reseeded every boot
  photo_note  TEXT    NOT NULL DEFAULT '',-- private shoot brief, never sent to a browser
  retired     INTEGER NOT NULL DEFAULT 0,
  sold_out    INTEGER NOT NULL DEFAULT 0 -- the FLOOR's truth, survives a restart
)

MENU_ITEM_I18N ( menu_item_id → MENU_ITEMS ON DELETE CASCADE,
                 lang, name, description,  PK(menu_item_id, lang) )
CATEGORIES     ( id TEXT PK, sort INTEGER )
CATEGORY_I18N  ( category_id → CATEGORIES ON DELETE CASCADE, lang, name, PK(category_id, lang) )

ORDERS (
  id             TEXT PK,                 -- 'GH-0042', human ticket prefix
  table_or_room  TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'new',   -- new|preparing|ready|delivered
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,           -- last modification ONLY. Never a delivery time.
  note           TEXT NOT NULL DEFAULT '',
  guest_language TEXT NOT NULL DEFAULT 'en',
  wait_minutes   INTEGER NOT NULL DEFAULT 15
  -- + delivered_at TEXT, added by migration: nullable, NO DEFAULT
)

ORDER_ITEMS ( order_id → ORDERS ON DELETE CASCADE,
              menu_item_id → MENU_ITEMS,
              quantity INTEGER NOT NULL CHECK (quantity > 0),
              PK(order_id, menu_item_id) )

VENUE_SETTINGS ( key TEXT PK, value TEXT NOT NULL )   -- ordering_paused, chime
```

**Indexes:** `idx_orders_status(status, created_at)`, `idx_orders_created(created_at)`, `idx_orders_delivered(delivered_at)`.

### Migrations (`db.js:96-186`) — real `ALTER TABLE`, not `CREATE TABLE IF NOT EXISTS` alone

| Migration | Why |
|---|---|
| `MENU_ITEMS + photo_note` | adds the private shoot brief |
| `MENU_ITEMS + retired` | hides a dish off the menu while keeping its row for old orders |
| `MENU_ITEMS + sold_out` | **a column of its own, never `available`** — the boot-time seed rewrites `available` from `menu.json`, so a sold-out dish stored there would return to the menu after a restart |
| `ORDERS + delivered_at` | nullable with **no default**, so SQLite adds it by `ALTER TABLE` without rebuilding; every existing row honestly reads `NULL` and renders `notRecorded` rather than a guess |
| `idx_orders_delivered` | history is read by delivery event |
| `CATEGORIES DROP emoji` | emoji rendered per device; removed from data and schema |
| `DROP TABLE MENU_ITEM_ART` | the per-dish illustration system was deleted, not left dormant |

### Two invariants worth stating

1. **`available` and `sold_out` are never merged in storage.** `readMenu()` folds the pair for guests; `readStock()` keeps them apart for the board; the order guard reads **both** so the button and the server cannot disagree.
2. **`delivered_at` is write-once** (`COALESCE(delivered_at, ?)`), set only on the transition *into* delivered, and **never cleared** by a backwards step. `updated_at` keeps its separate meaning and no display may read it as a delivery time.

### `data/config.json` shape

`brand` (name/descriptor/tagline/heroPhoto/heroPhotoSrc/logo/address/hours/phone, ×4 languages) · `colours` (18 named tokens) · `type` (display + body font stacks) · `currency` (ETB, `Br`, 0 decimals) · `copy` (4 languages; `guest`, `staff`, `print`, `history` maps — **every string must exist in all four or `lint:data` fails**) · `service` (waitMinutes, ticketPrefix `GH`, noteCharacterLimit 180, lowStockThreshold) · `qr.baseUrl` · `locations` (10 tables `T1`–`T10`, 10 rooms) · `demo.allowUnscannedDemo` (`false`) · `staff` (**1 account**: `headwaiter` / Selam Bekele / "Head waiter").

**Live values:** base URL `https://qr.garahouse.et`; languages `en` + `am` **offered**, `af` + `so` **written but `visible: false`**; item names required in `en, am`.

---

## 6. Environment variables

| Variable | Read by | Default | Purpose |
|---|---|---|---|
| `PORT` | `server.js:10` | `3000` | Listen port. Tries `PORT`…`PORT+PORT_ATTEMPTS` on `EADDRINUSE` |
| `PORT_ATTEMPTS` | `server.js:13` | `20` | How many consecutive ports to try before giving up |
| `HOST` | `server.js:199,247` | `::` then `0.0.0.0` | Bind address. IPv6 wildcard tried first (accepts IPv4), IPv4 fallback. `0.0.0.0` for LAN |
| `QR_BASE_URL` | `src/config.js:58`, `server.js:214`, `scripts/e2e.js:125` | unset | **Overrides `qr.baseUrl` for what is *printed* on this boot only.** Empty/whitespace = unset. The scanned link is a path (`/t/T7`) resolved by whichever server answers it, so codes keep working if the domain moves |
| `STAFF_PASSWORD` | `scripts/e2e.js:14`, `scripts/set-password.js:34` | `gara1948` for e2e | Test credential. **`e2e.js` still falls back to the hardcoded demo password** — the one place test tooling assumes this venue |
| `BASE` | `scripts/e2e.js:12` | `http://localhost:3100` | Which live server the e2e gate talks to |

**There is no `.env` loader and no `.env` file** (it is gitignored but never read). Everything is set in the shell:

```powershell
$env:PORT='3100'; $env:HOST='0.0.0.0'; $env:QR_BASE_URL='https://…'; node server.js
```

**Secrets on disk:** `data/.session-secret` (64 hex chars, mode 0600, gitignored via `data/*.db`? — **no: `.gitignore` covers `data/*.db*` but not `.session-secret`**; there is no VCS, so this is moot today but would matter the moment the repo is initialised).

---

## 7. Scripts

### npm scripts (`package.json`)

| Command | Runs | Does |
|---|---|---|
| `npm start` | `node server.js` | Serve. Seeds the menu, sweeps sessions, prints the banner with LAN addresses and the QR base URL |
| `npm run dev` | `node --watch server.js` | Same, restarting on file change |
| `npm run reseed` | `node scripts/reseed.js` | Reload `menu.json` into SQLite. Existing orders untouched |
| `npm run lint:data` | `node scripts/lint-data.js` | The data gate (below) |
| `npm run check:deps` | `node scripts/check-deps.js` | Zero-dependency proof |
| **`npm test`** | `check-deps` → `verify-qr` → `lint-data` | **The offline gate. No server needed. Exits non-zero on any failure** |
| `npm run test:qr` | `node scripts/verify-qr.js` | The encoder alone, against the `qrcode` reference |
| **`npm run test:e2e`** | `node scripts/e2e.js` | The full integration gate. **Requires a live server and `STAFF_PASSWORD`. The user runs it manually** |
| `npm run set-password` | `node scripts/set-password.js` | Write a staff password hash into `config.json` |

### The eight script files

| File | Size | Role |
|---|---|---|
| `check-deps.js` | 2.7 KB | Walks every source file outside `node_modules`, fails on any import that is not a `node:` builtin. **Allows exactly one specifier, `qrcode`, and only in the test path**, reporting it separately as dev-only so it can never be mistaken for a runtime dep |
| `verify-qr.js` | 12.7 KB | Generates all 20 configured codes, then proves the hand-rolled encoder two independent ways: (a) module-for-module against the `qrcode` package with the mask pinned, (b) a full round-trip that de-interleaves the blocks, confirms every Reed-Solomon syndrome is zero and parses the payload back. The encoder is byte-mode only, so cases the reference packs as alphanumeric/numeric are reported `n/c` (not comparable) and left to the round-trip |
| `lint-data.js` | 51.0 KB | The data gate: four-language copy completeness, repeated words, stray separators, emoji, prices, categories, duplicate ids, **the three-layer photo contract** (`photoProblem` syntax → `photoFileMissing` existence → `photoDimensionsProblem` reads a **30-byte** WebP header for 4:3 and ≤256 px), external hosts in any served file, the font allow-list and the OFL licence. Includes **~30 literal self-test values** driven straight into `photoProblem` and **in-memory byte buffers** for the dimension tests, so the repo holds no photograph and needs none to prove the rule |
| `e2e.js` | 82.0 KB | The full gate over real HTTP, grouped into 9 sections. Many expectations are **read from `data/` rather than hardcoded**, so the suite follows the venue's own menu. Opens the database directly to assert `delivered_at` write-once semantics that the API cannot prove from outside |
| `reseed.js` | 2.1 KB | Clears the config cache, re-seeds, prints what was retired |
| `set-password.js` | 4.0 KB | Hashes a password with the same `scrypt` parameters as `auth.js` and writes it into `config.json`. **Never run by an agent** |
| `rebuild-menu.js` | 10.5 KB | Regenerates `menu.json` from a brief table |
| `review-am.js` | 5.2 KB | Lists the Amharic names needing native review |

---

## 8. Security measures that exist in code

Each verified by reading the source. **This is an inventory of what is present, not an endorsement.**

### Authentication & sessions

| Measure | Location | Notes |
|---|---|---|
| `scrypt` password hashing, N=16384, r=8, p=1, keylen=32, 16-byte random salt | `auth.js:6-13` | Format `scrypt$<salt hex>$<key hex>` |
| `timingSafeEqual` comparison, with a length check first | `auth.js:25-27` | Constant-time |
| **Identical 401 for unknown user and wrong password** | `api.js:367-369` | The form cannot be used to enumerate accounts |
| Session token: 24 random bytes, base64url | `auth.js:46` | |
| Session store: in-memory `Map`, **12 h TTL**, swept every 10 min and on read | `auth.js:42-69` | ⚠ **Lost on restart** |
| Cookie: `HttpOnly`, `SameSite=Strict`, `Path=/`, `Max-Age=43200` | `auth.js:95-104` | ⚠ **No `Secure` flag** |
| Persistent HMAC secret at `data/.session-secret`, created 0600 if absent | `auth.js:32-40` | Only consumer is `signPayload()`, which nothing calls |

### Authorisation

| Measure | Location | Notes |
|---|---|---|
| `staffOnly` flag on 7 routes, enforced centrally before the handler runs | `api.js:437-441` | 401 `UNAUTHENTICATED` |
| The session is re-resolved to a **live** `config.staff` account on every request | `auth.js:88-90` | Deleting an account invalidates its sessions immediately |
| Staff pages hold no data; the 401 comes from the API | `server.js:106-112` | Design, not enforcement |

### Input validation

| Measure | Location | Notes |
|---|---|---|
| Request body capped at **64 KB**, `payload too large` beyond | `api.js:21-27` | |
| Quantity clamped to `Math.max(0, Math.min(50, …))` | `api.js:141` | Matches the client-side `CART_MAX_QTY = 50` |
| `Number.isInteger` on item ids; non-integer/zero lines dropped | `api.js:143-144,152` | |
| Location re-resolved server-side; unknown → 400 | `api.js:122-125` | A guest cannot invent a table |
| Status must be in `STATUSES` | `api.js:215-217` | |
| `soldOut` must be a literal boolean; id must be an integer | `api.js:345-350` | An unknown id is a **404, never a quiet success** |
| Only two known settings are written, and only when a boolean was sent | `api.js:329-333` | A typo cannot create a setting nothing reads |
| Guest note trimmed and truncated to `noteCharacterLimit` (180) | `api.js:168` | |
| `lang` truncated to 5 chars | `api.js:167` | |
| QR id constrained by `^\/(t\|room)\/([A-Za-z0-9_-]{1,12})\/?$` | `server.js:54` | |
| `CHECK (quantity > 0)` at the schema level | `db.js:70` | |

### Output & transport

| Measure | Location | Notes |
|---|---|---|
| `x-content-type-options: nosniff` on every response | `server.js:78` | Rules out an unmapped format being sniffed |
| `referrer-policy: same-origin` on every response | `server.js:79` | |
| Static path-traversal guard (`..` rejected after `normalize`) | `server.js:160-165` | Percent-encoded traversal is **not** caught here — see the lint comment at `lint-data.js:287` |
| `/fonts/` served from an **explicit 3-file allow-list**; `OFL.txt` and `README.md` are 404 | `server.js:25-29,134-141` | The licence travels with the files rather than being published at a guessable URL |
| Content-Type from an explicit extension map, `application/octet-stream` fallback | `server.js:31-45,63` | |
| `/qr.svg` cached `private, max-age=3600` | `api.js:412` | |
| `escapeHtml()` on **every** interpolated value in client JS; `theme.js` escapes `brand.logo.src` | `guest.js`, `staff.js`, `history.js`, `theme.js` | |
| **No external host in any served file**, no CDN, no remote font, no analytics — 15 files scanned | `lint-data.js` | Enforced at lint time, not at runtime |
| `photoNote` stripped at the API boundary, not per screen | `api.js:112` | Never reaches a browser, not even in the network tab |

### Data integrity & resilience

| Measure | Location | Notes |
|---|---|---|
| Transactions with `ROLLBACK` on throw | `api.js:182-190`, `db.js:228-286,526-534` | An order is never half-written |
| **A sold-out line refuses the whole order** (409, naming the dish) rather than silently dropping it | `api.js:153-155` | An order that quietly loses a dish is not an order the guest placed |
| Retired rows are **never deleted** — `ORDER_ITEMS` references them | `db.js:255-271` | A past order can still say what was actually served |
| `delivered_at` write-once via `COALESCE`; never cleared by a backwards step | `api.js:242-251` | A corrected mis-tap is not an un-delivery |
| Ordering-paused enforced **server-side**, not only by hiding the button | `api.js:133-135` | A stale page walks past a hidden button; it cannot walk past a 503 |
| Graceful port fallback, IPv6→IPv4, `SIGINT`/`SIGTERM` close | `server.js:226-262` | |
| Zero runtime dependencies, enforced by `check-deps.js` | `check-deps.js:17` | |
| 11 manual snapshots of `data/` on disk | `data-backup-*/` | ⚠ **Manual, unscheduled, unverified** |

### What does NOT exist

| Gap | Evidence |
|---|---|
| **No login rate limiting of any kind** | `scrypt` N=16384 is the only cost |
| **No `Secure` cookie flag** | `auth.js:95-104` |
| **No persistent sessions** — a restart logs everyone out mid-service | `auth.js:43` |
| **No CSRF token** — `signPayload()` is dead scaffolding; protection rests entirely on `SameSite=Strict` | `auth.js:106-108` |
| **No TLS** | Deployment is a bare HTTP port |
| **No automated backup, restore path, or verification** | 11 manual snapshots |
| **No request logging, error reporting, or monitoring** | `api.js:446-449` returns `err.message` to the client |
| **No audit log of who changed what** | |
| **No proof the guest is at the table they claim** | `resolveLocation` validates membership only — acceptable for QR, unproven otherwise |
| **`role` is decorative** — every `staffOnly` route has identical authority | one account exists; `role` is never checked |
| **No validation that the password field is not padded** | username **is** trimmed (`api.js:364`); the password is passed raw |

---

## 9. Observations worth carrying forward

1. **`data/orders.db-wal` is 3.3 MB against a 126.9 KB database** — the write-ahead log has never been checkpointed. **Copying `orders.db` alone would lose recent orders.** Any backup must take `orders.db` + `-wal` + `-shm` together, or checkpoint first.
2. **`nextOrderId()` will collide at 10 000 orders.** `db.js:557-561` takes `ORDER BY id DESC LIMIT 1` on a *string* id. Zero-padded to 4 digits this is safe to `GH-9999`; at `GH-10000` the lexicographic maximum is still `GH-9999`, so the next call returns `GH-10000` again — a duplicate guest-facing ticket.
3. **The e2e gate has no current green run.** See §1.
4. **The linter's photograph message is part of the contract surface**: `no photographs yet … Real photographs are still to come.` Any change to the photography direction has to reconcile that string, not just the docs.
5. **`public/assets/photos/` does not exist** and 0 of 161 items set `photo`; 8 items carry a private `photoNote`. The render path (`image_url` → `itemFigure()` at 64 × 48 → `dropBrokenPhoto()` fallback) is built and unexercised.
6. **`.gitignore` does not cover `data/.session-secret`.** Moot while there is no VCS; a problem the moment one is initialised.
7. **`data/app.db` is a 0-byte orphan** referenced by nothing.