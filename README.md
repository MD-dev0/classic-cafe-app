# Classic Café V1 — QR menu and staff ordering

A guest scans a code on their table and browses the menu. In V1 customer ordering
is **off**: the guest menu has no cart and no send button, and the server refuses
every guest order request. Only signed-in staff create table or takeaway orders
through the role-based staff board, move them New → Preparing → Ready →
Completed, manage dish availability, prices and photographs, and print receipts
and QR sheets.

It is built as a **reusable white-label product**: the business name, logo,
colours, menu, languages and table list live in config and data, so the same
build becomes a different hotel, café or restaurant by replacing its venue data
and assets. Staff accounts live in the `STAFF` table in `orders.db`, because a
password changes while the server is running. The Classic Café pack is the
current venue instance, not the product.

```
node server.js
```

Then open the URLs it prints. There is nothing to install — the server, the
database and the QR encoder all use Node's built-in modules.

| | |
|---|---|
| Node | 22.5 or newer (uses the built-in `node:sqlite`). `.node-version` pins the tested release (24.21.0). |
| HTTP server | `node:http` — no Express, no framework |
| Database | `node:sqlite` — no ORM, no driver to install |
| Runtime dependencies | **none** — `node server.js` works on a fresh clone |
| Dev dependencies | `qrcode` (only the QR cross-check) and `sharp` (only `scripts/import-photos.js`); neither is needed by the server or the tests |

---

## The routes and demo

| Screen | URL |
|---|---|
| Integrated guest menu | `/` — validated `?t=T7` (or `?table=` / `?room=`) shows the configured location banner; unknown/unverifiable codes show the unknown-code screen; menu-only note with no cart or send control |
| Legacy guest page | `/classic-guest` — old guest shell kept as rollback |
| Old QR links | `/t/:id` and `/room/:id` — 302 redirect to `/?t=<id>` / `/?room=<id>` |
| Staff board | `/staff` — sign in with a per-person account created by `scripts/add-staff.js` |
| Order history | `/staff/history` — waiter, kitchen, manager |
| Printable receipt | `/staff/receipt?id=<order number>` — waiter or manager |
| Printable QR sheet | `/print` — manager sign-in |
| Health check | `/healthz` — returns `{"ok":true}` |
| Manager dish photos | `/menu-photo/<name>` — server-generated files under `DATA_DIR/menu-photos` |
| Guest menu feed | `/api/public/menu` — public read-only menu feed used by `/` |
| QR image | `/qr.svg?target=<url>&label=<text>` — manager only |

The table number is read from the link inside the QR code. Nobody types it, and
the guest is never asked which table they are at. The Classic Café pack ships
**20 tables (`T1`–`T20`), no rooms**, and the public QR base
`https://classic.synctect.com`; every printed card encodes
`BASE/?t=ID` for example `https://classic.synctect.com/?t=T6`.

For a pitch on a laptop with no code to scan, the legacy page at `/classic-guest`
honours `demo.allowUnscannedDemo` in `data/config.json` with a table picker. The
integrated guest menu at `/` is validated against configured locations; without
a code it shows the menu with no banner. **Turn `allowUnscannedDemo` off before
this reaches a real guest.**

Phone on the same Wi-Fi? The startup banner prints your LAN address. Point a
phone camera at it and the flow works exactly as it will for a guest.

---

## Hosting a demo

A clone has no `data/config.json`: it is the live version of the venue file, it
holds venue data only, and it stays out of git. On the first start the server
copies the committed `data/config.example.json` into place. The example is
deliberately demo-safe: the unscanned legacy demo picker is on and `qr.baseUrl`
is a neutral public placeholder. Staff accounts are not in the file; they are
rows in the `STAFF` table, created per person with `scripts/add-staff.js`:

```bash
node server.js
# first start: data/config.json is created from data/config.example.json
node scripts/add-staff.js manager1 "Test Manager" manager
# prints a one-time temporary password card; the person chooses their own password at first sign-in
```

`scripts/preview-setup.js --venue classic-cafe` creates a throwaway preview with
four fake accounts (waiter, kitchen, manager, owner). There is no shared venue
password and `STAFF_PASSWORD_HASH` is not an account mechanism. A manager can
reset waiter/kitchen accounts from **Profile → Staff accounts**; a manager's own
reset uses `scripts/set-password.js` on the café PC, reading the new password
from an environment variable or argument (never pasted into chat, a file or a
commit):

```bash
STAFF_PASSWORD='<password>' npm run set-password -- <username>
# PowerShell: $env:STAFF_PASSWORD='<password>'; npm.cmd run set-password -- <username>
```

The example's `demo.allowUnscannedDemo` is on so the legacy page can open the
menu without a code. Turn it off in `data/config.json` before a real service.

### Environment

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `3000` | HTTP port; the server tries the next ports if it is busy |
| `HOST` | `127.0.0.1` | Bind address. The default accepts connections from this computer only; set `0.0.0.0` to allow phones on the private network |
| `DATA_DIR` | `./data` | Where `config.json`, `orders.db`, `.session-secret`, and manager-created `menu-photos/` and `menu-versions/` live. Relative values resolve from the repository root. `menu.json` falls back to the shipped copy when the volume does not contain one |
| `PUBLIC_BASE_URL` | `config.qr.baseUrl` | The public address stamped into QR codes and the print sheet, e.g. `https://order.example.com`. This is the variable a tunnel or host sets. It wins over `QR_BASE_URL` |
| `QR_BASE_URL` | `config.qr.baseUrl` | Backwards-compatible alias for `PUBLIC_BASE_URL` |
| `BACKUP_ROOT` | repository root for `npm run backup`; required for `npm run nightly` | Backup folder outside the repository and outside `DATA_DIR`; nightly refuses a drive root, the app folder/repo or `DATA_DIR` |
| `BACKUP_COPY_DIR` | unset | Optional second copy destination (for example a USB drive) used by `npm run nightly`; failures are reported with exit code 2 |
| `STAFF_PASSWORD_HASH` | unset | Do not set. It is not an account mechanism in this app; every person has their own scrypt hash in `STAFF` |
| `DEMO_MODE` | off | Set to exactly `1` for a demonstration. The header (and legacy confirmation) shows **Demo: orders aren't real**, `reset-demo` becomes available, and the legacy guest order limits are active |
| `TRUST_PROXY` | off | Set to `1` only behind a reverse proxy you control, so per-address limits read `X-Forwarded-For` instead of the socket address |

`DATA_DIR` is the one to use for a packaged install: keep the application
directory read-only and mount a writable volume for the database, config and
session secret. A missing config is seeded from the committed example; existing
config, orders and passwords are never overwritten.

### Demo mode and limits

With `DEMO_MODE=1` (or PowerShell `$env:DEMO_MODE='1'`), the exact English warning
is **Demo: orders aren't real**. The same sentence is translated into the guest's
language and appears in the menu header (and the legacy confirmation if the
legacy guest path is deliberately enabled). It is driven by the server, not by
`config.json`, so it cannot be left on or off by accident.

Customer ordering is off by default and fails closed: `POST /api/orders` returns
`403 CUSTOMER_ORDERING_OFF` before reading the body unless
`service.customerOrdering` is the literal boolean `true`. The legacy guest order
path, when deliberately enabled with `DEMO_MODE=1`, keeps two guards enforced by
the API as well as explained in the guest's language:

- **5 accepted orders per address in 10 minutes** (defaults; tunable with
  `ORDER_LIMIT_MAX` / `ORDER_LIMIT_WINDOW_MIN`). Refused with HTTP 429 and code
  `RATE_LIMITED`.
- **40 open orders** (`new`, `preparing` or `ready`). Refused with HTTP 503 and
  code `TOO_MANY_OPEN`.
- The public menu feed `/api/public/menu` has its own per-address limit
  (`PUBLIC_MENU_LIMIT_MAX`, default 120 per minute; window tunable with
  `PUBLIC_MENU_LIMIT_WINDOW_MIN`) and a 30-second cache.

After a pitch, clear the demonstration orders. The script refuses to run unless
`DEMO_MODE=1` and `--yes` are both present, takes a normal backup first, and
deletes only `ORDER_ITEMS` and `ORDERS`:

```bash
DEMO_MODE=1 npm run reset-demo -- --yes
# PowerShell: $env:DEMO_MODE='1'; npm.cmd run reset-demo -- --yes
```

The menu, venue settings, `config.json` and staff password hashes are untouched.
A backup root can be moved with `BACKUP_ROOT`; unset, `npm run backup` stays
beside the repository as before. `npm run nightly` requires an explicit
`BACKUP_ROOT` outside the application folder.

`GET /healthz` returns `{"ok":true}` without touching the database, for a host or
uptime check.

---

## Re-skinning it for another business

Venue data, not code.

**1. `data/config.json`** — the brand and venue. Name and logo, the palette, the
fonts, the currency, interface copy, the list of tables and rooms, and `qr.baseUrl`.
Staff accounts are database rows, not config.

**2. `data/menu.json`** — the menu. The shipped menu currently has **22 items in
6 categories**, with 22 referenced photographs (44 WebP files: a card and a large
file per dish). The Classic Café demo pack `demo/classic-cafe/menu.json` has
**116 dishes in 17 sections**; its photos come from the built guest menu
`public/guest-site/menu-data.js`, mapped onto the staff menu by
`src/menu-images.js` (107 matched, 9 unmatched — those keep a neutral placeholder).
Categories, items, prices, availability and the language map live in the schema.
`scripts/sync-guest-site.js` copies the built guest menu site into
`public/guest-site/` while keeping API mode and the restricted service worker.

**3. `npm run reseed`** — loads the menu into the database. Existing orders keep
their saved line prices (`ORDER_ITEMS.unit_price`), because an order is a record
of what somebody was served and should not change when the menu is edited.

Then restart, or just refresh the browser: config/menu reads use the live files
for the API endpoints, so an edit to `config.json` shows up without a restart.
The built guest menu's `menu-data.js` is a snapshot fallback; refresh it with
`node scripts/sync-guest-site.js` when its source site changes.

### Where the design decisions live

The palette in `config.json` comes from the building rather than a default: the
hand-painted enamel name boards and cast-iron brackets on Dire Dawa's old
station, the brass lamps in the bar, and the chalk-and-limewash the old town is
kept in. Brass is used as a thin rule and for figures, never as a fill.

The staff pages and the legacy guest page declare colours as `var()` tokens with
neutral fallbacks, and `public/assets/js/theme.js` overwrites them from
`config.json` at load; contrast on filled surfaces is derived from the luminance
of the supplied colour. The integrated guest menu at `/` is the built
`public/guest-site/` snapshot with its own `styles.css` palette and dark/light
theme (`cc-theme`), and reads venue name, hours, phone, social links and the
menu from `/api/config` and `/api/public/menu` when its API mode is active.

Type is Archivo (a signage grotesque, for the weight of painted station
lettering) with Karla alongside it, and Noto Sans Ethiopic for Amharic. All
three are named in `config.json`, and the first two are **self-hosted** from
`/fonts` rather than a CDN — `npm run lint:data` fails if any stylesheet names a
remote font, if an unlisted file sits in `fonts/`, or if the SIL OFL licence is
missing. Ethiopic is never covered by Archivo or Karla and always comes from the
system.

---

## Languages

The schema and `lint:data` support **English, Amharic, Afaan Oromo and Somali**;
the shipped `data/config.example.json` and `data/menu.json` carry four language
slots. The Classic Café demo pack is **English-only**: its menu item names are
English and the Amharic/Oromo/Somali language entries carry `visible: false`, so
no translation is invented. A guest picks an offered language with the switcher;
the choice is remembered and can be forced with `?lang=am`.

`npm run lint:data` enforces that the switcher and `copy.itemNameLanguages`
agree, so a guest can never meet a language the menu has no names in. **Any new
interface string must be added to all four languages** (and the Classic Café pack
must pass its pack lint), or the lint fails: that is why `copy.guest` and
`copy.staff` are complete language maps rather than a mix of strings and maps.

Under each dish name sits a second line in another script, resolved from
`copy.secondaryLanguages`. It always picks a language *other* than the one on
screen, so a guest reading in Amharic is offered English rather than a second
line repeating what they can already read.

The staff board and the QR sheet do **not** guess from the phone's language — a
waiter opening the board on a guest's phone should see the venue's language. They
have their own switcher and their own stored preference.

---

## Photography

The app supports real dish photographs in three places:

1. **Shipped venue photos** under `public/assets/photos/` referenced by `data/menu.json`. The shipped menu currently has **22 items in 6 categories**, and every item references a photograph — **44 WebP files**, a card and a large file per dish. Photos are self-hosted, local paths only, versioned filenames, and served under `/assets/` as immutable for a year.
2. **Guest-menu photos for the Classic Café pack** from `public/guest-site/menu-data.js` (`images/photos/`, `images/ai/`, `images/categories/`). `src/menu-images.js` maps them to staff menu items by exact slug, exact name, or the seven owner-approved spelling aliases (`frrf`, `tbs-frrf`, `quanta-frrf`, `spreec-juice`, `water-1-litter`, `ambo-mineral-mater`, `mozzarell-cheese`). It matches **107 of 116** demo items and leaves **9** unmatched (they render as a neutral frame, not an invented photo). Explicit built-in or manager-uploaded photos always win over the mapping.
3. **Manager uploads and replacements** in the staff Menu tab (manager only): choose a photo, see the exact 4:3 center crop preview, save/replace, or remove. `public/assets/js/menu-photo.js` crops and encodes a **480×360 card WebP** and a **1024×768 large WebP**, each at most **120 KB**, lowering quality until both fit. The server validates both headers/sizes in `src/menu-photos.js`, writes server-named versioned files under `DATA_DIR/menu-photos`, serves them at `/menu-photo/<name>`, snapshots the previous menu under `DATA_DIR/menu-versions`, and audits `menu.photo_changed`. Removing a photo restores the mapped guest photo (or neutral placeholder) on refresh. Photos and versions are included in backups.

**The contract, in `data/menu.json`:**

| field | meaning |
|---|---|
| `photo` | Optional local path to a photograph under `public/assets/photos/`, e.g. `"/assets/photos/shiro-v3.webp"`. Must be versioned (`-v2`, etc.), `.webp`, 4:3, and paired with its `-lg.webp` large derivative. Card is **480×360**, large is **1024×768**, each ≤ **120 KB**. |
| `photoNote` | Private shoot brief for a dish without a photo yet. **Never sent to a browser** — stripped at the `/api/menu` boundary and in `publicMenuView()`. |

**The path convention.** One rule, for every venue:

```
public/assets/photos/<versioned-filename>.webp
public/assets/photos/<versioned-filename>-lg.webp
```

so `menu.json` says `"/assets/photos/shiro-v3.webp"` and both
`shiro-v3.webp` and `shiro-v3-lg.webp` sit in `public/assets/photos/`. A
white-label client adds its own photographs by dropping files in that folder and
naming them in `data/menu.json` or through the manager photo screen.

- **Version the filename.** Everything under `/assets/` with a version token is
  served `immutable` for a year, so a re-shoot is a new version (`-v2`, `-v3`).
- **No external image URLs in `menu.json`.** Photographs are self-hosted, so a
  guest on venue Wi-Fi never calls out to the internet and a rotted link cannot
  take a dish off the menu.
- **Pair the sizes.** The card photo (480×360) is what dish cards show; the
  large photo (1024×768) fills the wide dish sheet/presentation. Both are 4:3
  within a small tolerance and each has its own 120 KB ceiling. `lint:data` reads
  the 30-byte WebP header and checks both files before they are seeded.
- **No `srcset` ladder.** Two explicit files per dish are the deliberate
  contract; there are no responsive derivatives beyond the `-lg` pair.
- **The demo guest-site snapshot** (`public/guest-site/images/`) is inherited
  from the Classic Café site build and includes its existing photo/`ai` image
  set. Venue `menu.json` photographs and manager uploads follow the self-hosted
  contract above; do not add stock or fabricated photos to `data/menu.json`.

### Asset preparation — exactly what a file has to be

Enforced by `photoProblem()`, `photoFileMissing()`, `photoDimensionsProblem()`
and the `-lg` pair check in `scripts/lint-data.js`.

| requirement | value |
|---|---|
| format | **WebP** — nothing else |
| aspect ratio | **4:3** (small tolerance for export rounding) |
| card size | **480 × 360** |
| large size | **1024 × 768**, derived as the card name with `-lg` before `.webp` |
| size ceiling | **120 KB** each (120 × 1024 bytes) |
| extension | **lowercase `.webp`** |
| filename | **authored**, ASCII, versioned (`<name>-v1.webp`) |
| files per dish | **two physical files** — card and `-lg` large |
| location | `public/assets/photos/` |
| the `photo` value | `/assets/photos/<name>-v1.webp`; the large path is `/assets/photos/<name>-v1-lg.webp` |

**Never overwrite an existing versioned photograph.** A re-shoot is a **new**
file: `-v2`, `-v3`. `/assets/` versioned files are served `immutable` for a
year, so overwriting `-v1` would leave cached guests with the old bytes and the
change would look like it had worked.

Nothing here introduces `srcset`, `sizes`, `<picture>`, an AVIF fallback, a
browser derivative set, or an image-processing dependency. Headers are checked
from thirty bytes; the manager photo encoder uses browser canvases and WebP.

### Art direction — the rules every dish photograph follows

The bytes contract above says a file is *valid*. This section says what it should
*look like*, and it is deliberately written as one reusable visual language rather
than a house style, so a second venue inherits the same set by reading this
section. It is guidance for a person holding a camera, not something any script
can check: `lint:data` can measure a file and cannot judge a photograph.

**One set, one look.** The whole batch is shot together, on the same day, on the
same surface, with the same light in the same position.

| rule | because |
|---|---|
| photograph the **real dish, in the real venue**, from that kitchen | the point is that this is what the guest is about to be served |
| natural-looking, premium hospitality photography | the row must read as food, not as a listing photo |
| one consistent neutral background or surface across the whole set | eight different backgrounds turn one menu into eight venues |
| soft, controlled light with readable food texture | hard or flat light kills texture, and texture is what reads at 64 px |
| no artificial-looking lighting effects | no glow, no rim halos, no painted steam, no dramatic spot |
| no excessive props | one dish plus what it is served with is the ceiling |
| no distracting branding, unless it is naturally part of the served dish | a label the guest will actually eat is honest; a sticker added for the camera is not |
| the dish is the unmistakable subject | nothing else may compete for the eye |
| consistent camera distance and subject scale across the set | a pizza and a juice glass must feel like one menu |
| consistent overall white balance | eight plates shot at four colour temperatures look like four menus |
| avoid extreme top-down or extreme close-up **unless the dish requires it** | a flat lay loses height; a macro loses the dish |
| compose for the final 4:3 crop | the render path crops with `object-fit: cover`; anything composed for another shape is composed for nothing |
| keep important food features away from the crop edges | a 64 × 48 crop of a 64 × 48 crop is unforgiving |
| no text, labels, watermarks, promotional graphics or UI elements inside the photograph | none of it can survive 64 px, and all of it dates the photograph |
| **no AI generation, illustration, compositing or fabricated food** for new venue `data/menu.json` photographs | a guest ordering this menu is being shown what they will not receive; the inherited Classic Café guest-site snapshot has its own existing image set |
| photograph the dish **as actually served** | not a styled version, not a special build, not a photo day portion |
| do not alter ingredients to make the dish look different | same rule, aimed at the kitchen rather than the camera |
| do not use another restaurant's food | it is not this venue's dish and it is not this venue's licence |
| do not use a competitor's photograph | the reason the licence rule above exists |

**Remember the frame.** The guest menu draws the dish at **64 × 48 CSS px**, and
the review sheet at 54 × 54. That is very small. The test for any candidate frame
is: *shrink it to 64 px wide — can a guest still tell which dish this is?* If the
answer is only "because the name is next to it", the shot is wrong. Silhouette,
proportion and the single strongest colour are what survive; garnish, glaze
detail and texture do not.

### Shipped photographs

`public/assets/photos/` currently contains **44 WebP files** for the 22 items in
`data/menu.json`, two per dish (card + `-lg`). Filenames are authored and
versioned (`shiro-v3.webp`, `whole-chicken-roasted-v3.webp`, etc.), never
derived from a slugifier. A re-shoot is a new version; never overwrite an
existing versioned file.

`photoNote` is a **private** shoot brief held in `photo_note` and stripped from
API responses. `lint:data` rejects an item that carries both a `photo` and a
`photoNote`. The Classic Café demo pack has 116 menu items with no `photo` keys
in `demo/classic-cafe/menu.json`; its staff thumbnails come from the mapped guest
menu photos described above, and its 9 unmatched dishes have no photo.

### What the contract rejects, and who rejects it

`npm run lint:data` enforces all of this against `data/menu.json` before anything
reaches the database. A bad `photo` is a **data failure, not a runtime surprise**,
so it is found while the venue is editing the file rather than from a guest's
phone. The rules live together as three layers in `scripts/lint-data.js` —
`photoProblem()` for what the value is, `photoFileMissing()` for whether the file is
behind it, `photoDimensionsProblem()` for whether the file is the right shape:

| rejected | why |
|---|---|
| `http://…`, `https://…`, `//cdn.example/…` | not self-hosted; the same "no external hosts" rule the fifteen served files already obey |
| `data:…` | never touches disk, so it bypasses the server, the cache and the year-long versioning |
| `javascript:…`, `file:///…`, `C:\…` | not a path this product serves |
| `/assets/photos/../css/base.css` | the `/assets/photos/` prefix alone does not stop traversal, so it is checked separately |
| `/assets/photos/%2e%2e/…` | percent-encoded traversal, which the runtime guard in `server.js` does not catch |
| `/assets/css/base.css`, `/etc/passwd` | outside the photo directory |
| `doro-wat.jpg`, `.png`, `.webp.txt` | the documented format is `.webp` |
| `doro-wat.webp` with no version marker | cached for a year; a re-shoot needs a new name |
| a path with no file behind it | would render a broken frame — the one outcome the design rules forbid |
| a photo whose large `-lg.webp` pair is missing or unreferenced | the render and backup contracts expect the card + large pair |
| a photograph whose card is not 480×360 or large is not 1024×768 | each frame has its own exact 4:3 shape |
| a file over the 120 KB ceiling | a guest's data allowance should not pay for oversized bytes |
| a photograph that is not 4:3 | it is cropped to the frame anyway, so the venue composed a shot nobody ever sees |
| a file whose WebP header cannot be read | a broken image is a **finding, not a pass** — only a browser would otherwise discover it, in front of a guest |
| a number, an object, `""` | not a path |

Two rules are deliberately not enforced, because no screen depends on them and
over-strict naming is a nuisance in a file a client edits by hand: the *characters*
allowed in a filename beyond excluding spaces and `%`, and whether the version
marker reads `-v1`, `-1`, `_v2` or `.2`. All four pass.

`brand.heroPhotoSrc` and `brand.logo.src` are held to the weaker half of the same
rule — local, under `/assets/`, no traversal — because the external-host scan
reads served files and cannot see `config.json`. No filename convention is imposed
on them. No screen currently uses `brand.heroPhotoSrc`; the integrated guest
site at `/` has its own built header/hero markup, while the legacy page has no
hero frame.

**Leaving `photo` off is always valid** for `data/menu.json` items that have no
photograph; those items render as text rows/neutral placeholders. The shipped
`data/menu.json` currently references photos for all 22 of its items, while the
Classic Café demo pack relies on guest-menu mapping (107 mapped, 9 unmatched).

**The render path is built and in use:**

- `MENU_ITEMS.image_url` carries the explicit `photo` path, seeded from
  `menu.json` and returned as `image_url` on every staff stock item; the staff
  menu ticket falls back to the guest-menu mapping when `image_url` is null.
- The integrated guest menu at `/` renders dish cards with `object-fit: cover`
  and its guest-site image set, and reads `stock` badges from `/api/public/menu`.
  The legacy `/classic-guest` page uses `<figure class="dish__figure">` and the
  review sheet `line__figure` with `loading="lazy"`, `decoding="async"` and
  `object-fit: cover`.
- Photographed and text-only dishes sit side by side cleanly; a finished dish
  desaturates/opacity-dims its photo rather than hiding it, and thumbnails/images
  use `alt=""` because the dish name and price are beside them as text.
- A manager upload (`/menu-photo/...`) wins over the guest mapping; removing it
  refreshes the item through `/api/menu/stock` so the mapped guest photo returns
  or the dish shows the neutral placeholder.

**A photograph that fails to load degrades cleanly.** In `guest.js` a delegated
capture-phase `error` listener (`dropBrokenPhoto()`) removes the figure and the
class reserving its column; the integrated guest-site snapshot removes its
failed media wrapper too. Nothing is left in the gap: no placeholder icon, no
stock or generated replacement file.

### Why two fixed sizes, and not `srcset`

The menu uses two explicit 4:3 WebP files per dish — a 480×360 card photograph
and a 1024×768 large photograph derived with `-lg` — rather than a responsive
`srcset` ladder. Each has its own 120 KB ceiling and its own existence check in
`lint:data`, and the pair is copied with the menu and included in backups. The
manager photo editor produces exactly this pair from a browser center-crop, so
an uploaded photo follows the same contract as a shipped one.

`photoDimensionsProblem()` and `src/menu-photos.js` read the **thirty-byte WebP
header** to validate dimensions without an image library or runtime dependency
(`VP8X`, `VP8`, `VP8L`); a file that cannot be measured comes back as a reason,
not a crash.

---

## Layout

```
.node-version             the Node version this checkout expects (24.21.0)
server.js                 HTTP, static files, guest-site at `/`, staff/history/receipt/print
                          routes, /t/:id + /room/:id redirects, /healthz, /fonts allow-list,
                          /menu-photo/ serving, PORT/HOST/DATA_DIR/PUBLIC_BASE_URL
src/
  config.js               DATA_DIR, first-start bootstrap, env overlays, re-read on change
  limits.js               demo order/menu window limits and TRUST_PROXY handling
  db.js                   schema, migrations, seeding, queries, stock_state, STAFF, AUDIT_LOG
  api.js                  the API and its route role guards
  auth.js                 scrypt passwords, cookie sessions, temporary passwords, lockout
  menu-store.js           manager menu edits, atomic save, version snapshots
  menu-photos.js          WebP pair validation, server-generated names, safe paths
  menu-images.js          guest-menu photo mapping for staff thumbnails (107/116 demo)
  qr.js                   QR encoder, no dependencies
public/
  index.html              legacy guest page (served at /classic-guest)
  guest-site/             built integrated guest menu served at / (index.html, app.js,
                          styles.css, menu-data.js, sw.js, images/, logos)
  staff.html              role-based service board, menu, history, Codes, profile, composer,
                          manager price/photo dialogs, owner placeholder
  history.html            order history page
  receipt.html            printable 80mm/A4 staff receipt
  print.html              printable QR sheet
  assets/css/             base, brand, guest, staff, history, print, receipt, theme
  assets/js/              theme, i18n, guest, staff, menu-photo, password-reveal,
                          history, print, receipt, qr-links
  assets/photos/          shipped card + -lg WebP pairs for the 22 data/menu.json items
data/
  config.example.json     committed first-start template (no credentials)
  config.json             venue brand/config (created on first start, git-ignored)
  menu.json               shipped menu (22 items, 6 categories)
demo/classic-cafe/        Classic Café pack: config.json (20 tables, no rooms), menu.json
                          (116 items, 17 sections), menu-source.txt
fonts/                    self-hosted woff2, served from /fonts allow-list
scripts/
  e2e.js                  full gate over real HTTP (needs E2E_STAFF_*)
  test-hosting.js         bootstrap, env, guest site, public menu, demo copy, limits, reset
  test-v1.js              roles, accounts, orders, receipts, audit, availability, editing, backup
  test-board.js           Phase 2 board checks
  test-composer.js        Phase 3 composer checks
  test-menu.js            Phase 4 menu/photo mapping/API checks
  test-qr-workspace.js    Phase 5B 20-table QR workspace checks
  test-profile.js         Phase 6 profile/staff-account/sign-in checks
  verify-qr.js            proves the QR encoder against a reference
  check-order-ids.js      proves ticket numbering past GH-9999
  backup.js + backup-data.js   consistent backup, manifest, optional photo/version trees
  restore-check.js        verifies a backup's manifest, photos, integrity and counts
  restore-copy.js         restores a complete backup into a new empty folder
  nightly.js              backup + restore check + retention (14) + optional USB copy
  show-audit.js           last 20 audit rows, read-only (CLI only; no audit UI yet)
  reset-demo.js           clears demo orders after a guarded, backed-up reset
  lint-data.js            copy, translations, prices, photos (480/1024 WebP pair), fonts, hosts
  check-deps.js           proves there are no runtime dependencies
  reseed.js               reload the menu
  add-staff.js            create a per-person account with a one-time password
  set-password.js         reset an account's password hash on the café PC
  trial-setup.js / preview-setup.js   persistent trial / throwaway preview folders
  sync-guest-site.js      copy the built guest site into public/guest-site/
  check-staff-narrow.js   proves staff-only routes stay behind session and role checks
  import-photos.js        sharp-based photo import (dev only; not used by server/tests)
  rebuild-menu.js         regenerates menu.json from a brief table
  review-am.js            lists Amharic names for native review
```

### The data model

```sql
MENU_ITEMS (id, category, name, description, price, image_url, available,
            photo_note, retired, sold_out, stock_state)
ORDERS     (id, table_or_room, order_type, status, created_at, updated_at,
            note, guest_language, wait_minutes, delivered_at,
            created_by, created_by_name)
ORDER_ITEMS(order_id, menu_item_id, quantity, unit_price)
VENUE_SETTINGS (key, value)
STAFF      (username, name, role, password_hash, must_change_password, ...)
AUDIT_LOG  (id, at, actor, actor_name, role, action, subject, before_json, after_json)
```

`MENU_ITEMS.name` and `.description` hold the default-language text; the
additions are `photo_note` (private shoot brief), `retired`, `sold_out` and
`stock_state`.

**`stock_state` is the authoritative floor availability** — `available`, `low`
or `finished` (`CHECK` constraint in the schema). `available` is the venue
file's flag and is rewritten from `menu.json` on every boot; `stock_state`
survives the reseed so a cook marking a dish low or finished is not undone by a
restart. `sold_out` is kept only as a compatibility mirror (1 for finished, 0
otherwise) for older readers. Low is a warning and remains orderable; finished
is refused by the order APIs with `409 SOLD_OUT`. `GET /api/menu/stock` exposes
`stockState` plus the compatibility flags; `GET /api/public/menu` exposes
`stock` to the guest menu. The migration maps old `sold_out = 1` rows to
`finished`. `retired` hides a dish the venue has taken off the menu while
keeping its row so past orders still name it.

`VENUE_SETTINGS` is a key/value table for facts about the venue right now rather
than about an order: `ordering_paused` and `chime` today. Translations and
category names live in side tables.

`ORDERS` carries **`order_type`** (`table`, `takeaway`, and legacy `room` for
old guest orders/hotel mode — staff endpoints accept table/takeaway only),
**`created_by` / `created_by_name`** staff stamps, and **`delivered_at`**
(nullable, no default; written once on the transition into `delivered` and
never overwritten or cleared). `updated_at` keeps its own meaning (last
modification) and is re-stamped on every write including a manager back-step,
so nothing displays it as a delivery time. "Completed today" and `/staff/history`
read `delivered_at`; history membership is by event (`delivered_at IS NOT NULL`),
so an order completed then stepped back to `ready` stays in the venue record.

`ORDER_ITEMS.unit_price` saves the price actually charged on each line, copied
from the menu at order creation; later menu edits and historical photographs do
not rewrite old totals. `STAFF` holds per-person scrypt hashes, canonical role,
temporary-password expiry, failed-login window and lock state. `AUDIT_LOG` is
append-only (database triggers refuse UPDATE and DELETE). There is **no
`EXPENSES` table** and no void columns yet: manager void/edit and owner summary
expenses are the unfinished Slice 4/5 work.

There is a real migration rather than `CREATE TABLE IF NOT EXISTS` alone, because
that will not add a column to a table that already exists. On first boot after an
upgrade you will see lines like:

```
  migrated MENU_ITEMS: added stock_state, N sold-out item(s) marked finished
  migrated ORDER_ITEMS: added unit_price, backfilled N existing line(s)
```

Order references are read out loud across a room, so they are `GH-0042` or
`CC-0042` rather than a UUID. The prefix comes from `service.ticketPrefix` in
`config.json` (`GH` in the example, `CC` in the Classic Café pack); a venue with
a different name gets its own initials with no code change.

The next reference is chosen from the **highest number already used, compared as
a number** — not by sorting the ids as text. Padded ids stop sorting correctly
the moment the number outgrows the padding: as strings, `GH-9999` still sorts
above `GH-10000` because `'9' > '1'`, so a text-ordered query hands back
`GH-9999` at ticket 10000 and the venue reissues a reference it has already
used. `scripts/check-order-ids.js` pins the sequence past that boundary
(`GH-9999 → GH-10000 → GH-10001`) on a throwaway database, so it costs the
venue nothing to run.

---

## Receipts and the audit trail

Staff take orders on `/staff` with **New order**: table or takeaway only, no room
picker and no customer field. The order is stamped with the signed-in person's
username and name, and every price is copied from the menu on the server, so a
browser cannot choose a total.

A receipt is opened from the board card or the history row by a waiter or manager.
Kitchen and owner get no access to one (`403`). The page is:

```text
http://localhost:3125/staff/receipt?id=<order number>
```

It shows the brand, the exact line **Order receipt, not a tax invoice**, the order
number (prefix from `service.ticketPrefix`), the place (Table 4 or Takeaway), the
order time, every line with its quantity and line total, the total in the
configured currency, and **Taken by <staff name>**. It prints no status, no
kitchen note, no tax number and no customer data.

**Printing is recorded.** The page's **Print** button calls
`POST /api/orders/:id/print` before the browser dialog opens:

- the first print writes `receipt.printed` with print number 1;
- every later print writes `receipt.reprinted` with the next print number, and
  the page adds a **REPRINT** banner with the reprint time;
- opening a receipt records nothing; a cancelled dialog still counts, because the
  tap is the recorded event;
- printing from the browser's own menu is not recorded. Use the page's button.

80 mm roll is the default and **A4** is selectable on the page. Both go through the
browser's own print dialog; there is no printer driver or hardware integration.
Receipt and composer labels are **English only** in V1, kept in one constants block
per page (`AGENTS.md` rule 27).

The last 20 audit rows can be read without a browser:

```cmd
npm.cmd run audit
```

It reads `DATA_DIR\orders.db` (or the default `data\orders.db`), prints the time,
actor name, role, action and subject, and never prints the stored before/after
detail. It opens the database read-only and writes no data, so it is safe to run
beside a live server. SQLite may refresh its own `-shm` memory map; no row, table
or file content changes.

The audit log is append-only: the database refuses `UPDATE` and `DELETE` on
`AUDIT_LOG`. Existing audit actions include `auth.login_success`,
`auth.login_failed`, `auth.password_changed`, `auth.password_change_failed`,
`staff.password_reset`, `staff.unlocked`, `order.created`, `order.status.*`,
`receipt.printed`, `receipt.reprinted`, `menu.availability_changed`,
`menu.price_changed` and `menu.photo_changed`. **Manager void/edit, voided-order
history, expense entries and the manager audit-list UI are not implemented yet**
(Slice 4/5); `npm run audit` is the only audit-list view and reads the last 20
rows from the CLI. `AGENTS.md` rule 11 lists the required events for V1.

---

## Testing

```
npm test            # offline gate: zero-dep check + ticket numbering + QR
                    # encoder + data lint + hosting tests + staff-route check
                    # + board/composer/menu/QR-workspace/profile checks + V1
                    # integration tests (no browser). Exits non-zero on failure.
npm run test:menu       # Phase 4 menu management, photo mapping, API checks
npm run test:qr         # the encoder alone, against a reference implementation
npm run test:order-ids  # the numbering alone, past GH-9999
npm run test:hosting    # bootstrap, env overrides, guest site, public menu, demo copy, limits, reset
npm run lint:data   # data/ copy, translations, prices, photos, fonts, hosts
npm run check:deps  # proves the app imports nothing outside node:
npm run test:e2e    # integration gate over real HTTP (server must be running,
                    # and E2E_STAFF_USERNAME / E2E_STAFF_PASSWORD set - see below)
npm run backup           # a consistent copy of the database, server running
npm run restore-check    # open a backup, check manifest/photos/counts/integrity
npm run nightly          # backup, restore check, keep 14, optional USB copy
npm run restore-copy     # restore a backup into a new empty folder
npm run audit            # the last 20 audit rows, read-only, never the detail
npm run reset-demo       # DEMO_MODE=1 and --yes required; backs up first
```

**The structure of the gate.** `npm test` runs twelve read-only scripts in
sequence and needs no server:

1. `check-deps.js` walks every source file outside `node_modules` and fails on
   any import that is not a `node:` builtin. It allows two dev-only specifiers,
   `qrcode` (verify-qr cross-check) and `sharp` (import-photos), neither in the
   serving path. It currently scans **54 source files** and reports zero runtime
   dependencies.
2. `check-order-ids.js` proves ticket numbering past the four-digit padding, on a
   throwaway database in the system temp directory. It creates its own `ORDERS`
   table, so it writes no row into the venue's real history and depends on none of
   it.
3. `verify-qr.js` generates every code the venue's own `config.locations`
   describes, then checks the hand-rolled encoder two independent ways:
   module-for-module against the `qrcode` reference when installed, and a full
   round-trip that de-interleaves the blocks, confirms every Reed–Solomon
   syndrome is zero and parses the payload back. Without `node_modules` it runs
   the round-trip check only and reports **0 failed**. The 20-table Classic Café
   card decoding is covered in `test-v1.js` / `test-qr-workspace.js`.
4. `lint-data.js` walks `config.copy` and `config.brand` demanding every string
   in all four languages, rejects repeated words, stray middle dots, emoji and
   empty interface strings; then checks item names, prices, categories,
   photographs (480×360 card + 1024×768 `-lg` pair, ≤120 KB each, versioned,
   local, referenced files all checked, no orphans), the language policy,
   location ids, `qr.baseUrl` (rejecting loopback and private ranges), external
   hosts in any served file, the font allow-list and the OFL licence. `--pack`
   lints a demo pack such as `demo/classic-cafe/` and skips only the
   unreferenced-photo sweep.
5. `test-hosting.js` (29 tests) copies the source tree to a temporary directory
   without `data/config.json`, `orders.db` or `.session-secret`, starts it with
   `node server.js`, and checks the menu, `/healthz`, demo copy, order limits,
   environment overrides, first-start bootstrap, `reset-demo` guards, the guest
   site served at `/`, `/classic-guest`, `/api/public/menu`, sync-guest-site,
   and the service worker boundaries. Every server gets its own `DATA_DIR`, so
   the live database is never touched.
6. `check-staff-narrow.js` proves every staff-only route stays behind the session
   and role checks.
7. `test-board.js` checks the Phase 2 board markup, board role views/actions,
   hierarchy and responsive stylesheet contracts.
8. `test-composer.js` checks the Phase 3 composer markup, tables/search,
   availability in the composer, cart/quantity/note flows, role gates, errors
   and responsive styles.
9. `test-menu.js` checks the Phase 4 photo mapping (116 Classic Café dishes,
   107 mapped, 9 unmatched, 7 aliases), menu table/cards, manager price/photo
   controls, removal refresh, and a fresh server against a temporary Classic
   Café preview for API permissions, images, price/photo saves and audit.
10. `test-qr-workspace.js` checks the Phase 5B 20-table Codes workspace,
    selection, preview pagination, print selected/all, base-URL refusals,
    6+6+6+2 A4 pages, `/qr.svg`, and the tracked 20-table demo config.
11. `test-profile.js` checks the Phase 6 profile sections, staff-account rows
    (manager reset/unlock, self/manager/owner restrictions), password reveal
    controls, sign-in surfaces and responsive styles.
12. `test-v1.js` starts the real server against a temporary `DATA_DIR` with fake
    accounts and a throwaway database. It covers roles, accounts/passwords/locks,
    staff orders and receipts, audit append-only and event actions, 3A guest
    refusal, kitchen flow, three-state availability, legacy migrations,
    manager-only price/photo editing, backup/restore/retention/restore-copy and
    trial/preview setups. It never reads or writes the live `data/config.json`.

The current run passes **29 hosting tests and 108 V1 tests (137 in total)**; the
static suites `test-board`, `test-composer`, `test-menu`, `test-qr-workspace`
and `test-profile` pass and report their own checks.

**`npm run test:e2e` is the integration gate**, run against a live server over
real HTTP. It is grouped rather than flat: the scanned code and redirects,
branding/menu/API feed, the Classic Café 20-table/116-item fixture, integrated
guest menu at `/` (menu-only note, no cart/send, location validation, unknown
code, low/finished badges), legacy `/classic-guest`, guest refusal and staff
ordering, self-contained served pages, staff access, the service board, status
transitions and audit trail, sold out/low/pause, the QR codes, receipts and
signing out. Many expectations are read from the venue config/menu instead of
hard-coded, so the suite follows the fixture it runs against.

It points at `http://localhost:3100` by default; set `BASE` for another port.

**`E2E_STAFF_USERNAME` and `E2E_STAFF_PASSWORD` are required and there is no
default.** If either is unset the script prints what to do and exits non-zero
before it touches anything. Use a throwaway per-person account created with
`scripts/add-staff.js`; for a fresh preview account, set
`E2E_STAFF_TEMP_PASSWORD` as well and the run replaces it through the API. The
values are never echoed.

On 2026-12-26, against a throwaway Classic Café preview (`preview-setup.js
--venue classic-cafe`) and manager account on port 3125, the live e2e run passed
**all 497 checks.**

### Backups

`npm run backup` writes a consistent copy of the database into a new
`data-backup-<timestamp>/` while the server keeps running, using `VACUUM INTO`.
That matters because the database is in WAL mode: a plain file copy of
`orders.db` taken mid-service is missing whatever the `-wal` still holds, which
is to say the most recent orders. `VACUUM INTO` reads the database consistently
itself and lands as a single file, so no `-wal` has to come along for the copy to
be complete. `config.json` and `menu.json` are copied with it, along with the
entire `DATA_DIR/menu-photos` and `DATA_DIR/menu-versions` folders (including
nested files) when they exist; a venue with no uploaded photos or saved versions
is backed up normally without those folders. `backup-manifest.json` records the
size and SHA-256 of every copied file. The snapshot is staged in a hidden sibling
folder and renamed to its final `data-backup-<timestamp>` name only after every
copy succeeds, so a partial backup is never left looking complete. The live
`data/.session-secret` deliberately is not copied.

`npm run restore-check` opens the most recent backup under `BACKUP_ROOT` (or one
you name; an absolute path is used as given), runs `PRAGMA integrity_check`, and
counts the orders and lines in it. It also verifies the manifest sizes and
checksums when present, the optional `menu-photos` and `menu-versions` trees, and
that every `/menu-photo/...` reference in `menu.json` resolves to a photo inside
the backup. It only ever reads. A backup nobody has opened is a belief, not a
backup. An empty copy fails when the live `DATA_DIR` database has orders, passes
with a printed note when the live database is readable and empty, and fails with
`No live database found in DATA_DIR - wrong folder?` when there is no live
database at all.

`npm run nightly` requires an explicit `BACKUP_ROOT` outside the repository and
`DATA_DIR`, runs the same consistent backup with the `nightly` label,
checks that exact new folder, and only after it passes keeps the newest 14 marked
`data-backup-*-nightly` folders. Retention deletes only direct children of
`BACKUP_ROOT` that match that name and carry the `.nightly-backup.json` marker;
the newest folder, manual backups, unmarked folders and nested folders are never
deleted. If `BACKUP_COPY_DIR` is set, the new folder is copied there. Exit codes
are `0` PASS, `1` FAIL and `2` local PASS with a USB copy failure; the local and
USB results are printed on separate lines.

Backups contain staff password hashes and the venue config. Keep the backup
folder and the USB drive private: never email a backup, upload it to shared
storage, or put it on a cloud drive.

`npm run restore-copy` writes a chosen backup into a new empty folder outside the
repository and outside `DATA_DIR`. It refuses a non-empty target, a file, the
live data folder or anything inside or containing it, and any folder inside the
repository. It validates the backup and its checksums before creating the target,
copies `orders.db`, `config.json`, `menu.json`, and the complete `menu-photos`
and `menu-versions` folders including nested files, never `.session-secret`,
verifies each copied file against its checksum and that menu photo references
resolve, then runs `PRAGMA integrity_check` and prints the order and account
counts. To restore, stop the service, restore into a new empty folder, verify the
output ends with `The restored copy opens and reads.`, then point `DATA_DIR` at
that folder and start the service; never overwrite the live data folder.

The server also folds the write-ahead log back into `orders.db` at boot and on a
clean `SIGINT`/`SIGTERM`, after in-flight requests have finished, so an orderly
stop leaves `orders.db` standing alone rather than split across three files.

### About the QR encoder

`src/qr.js` is hand-rolled so the project has no runtime dependencies — a venue
can clone it and run `node server.js` with nothing installed. That is only
defensible if the encoder is *proven*, so `verify-qr.js` does two independent
things:

1. **Cross-check** against the `qrcode` package. The two encoders may pick
   different mask patterns, so the mask is pinned to the reference's choice and
   then every module is compared. If the bitstream, the Reed–Solomon
   correction, the block interleaving, the zigzag placement, the function
   patterns and the format and version bits are all right, the grids must match
   exactly.
2. **Round-trip** with an independent reader: pull the bits back out, undo the
   mask, de-interleave the blocks, confirm every RS syndrome is zero, then parse
   the payload.

This found two real bugs while it was being written, both invisible to casual
use: the version-information modules were never reserved, so from version 7 up
the data walk wrote payload bits underneath them and the version writer then
overwrote the payload; and the round-trip reader initially read the bitstream
without de-interleaving, which only looks correct when there is a single block.

The one deliberate difference from the reference: this encoder is byte-mode
only. When the reference packs a payload into alphanumeric or numeric segments it
gets a shorter symbol. Both decode to the same text; the reference is just more
compact. Those cases are reported and left to the round-trip check.

---

## Roles and what is deliberately not here

**Roles are server-enforced, not decorative.** Canonical roles are `waiter`,
`kitchen`, `manager` and `owner`; every protected API route lists its allowed
roles in `src/api.js` and checks the signed-in account from `STAFF` on every
request. Owner is read-only (every write `403`, no board/history/QR access).
Waiter creates orders, completes Ready orders and reads history; kitchen moves
New → Preparing → Ready and sets availability; manager does all operational
work including menu price/photo edits, resetting waiter/kitchen accounts and
unlocking them; manager's own reset uses `scripts/set-password.js` on the café
PC. Unknown roles get no access. The UI hides disallowed tabs/controls only as
convenience; the server refuses them anyway.

**Outside V1 or deliberately absent:** customer ordering, customer accounts and
personal data, payment method/paid-unpaid state and shift close (V1.5 draft
Payment Desk only), online payments/cards/refunds, delivery, tips, table booking,
queue management, room-service requests, inventory/stock counts, supplier
purchasing, loyalty, multi-venue/multi-currency, hardware receipt printers (V1
prints through the browser), and real deployment/remote access/HTTPS setup.

**Not built yet in V1 (do not treat as done):** Slice 4 manager void/edit with a
required reason, voided-order history display, and the manager-only audit-list UI
in the History tab; Slice 5 owner summary (orders today, sales today, open count,
top dishes today/week) and manager daily expenses with the **“Sales minus
recorded expenses”** line; adding items to an open order. These are tracked in
`PROGRESS.md` and `docs/FEATURE_INVENTORY.md`. The shipped photographs,
three-state availability (`available` / `low` / `finished`), manager price/photo
screens and the six visual phases are built and tested.

**There is no order DELETE route and no cancellation/refund workflow.** The
manager-only audited back-step corrects a mis-tap without deleting a record;
manager void/edit is the unimplemented Slice 4 work above.

**The guest cart is off in V1.** The integrated guest menu at `/` draws no cart,
steppers, add buttons, order bar or send button and shows the menu-only note.
The legacy `/classic-guest` page and `public/assets/js/guest.js` retain the old
cart code behind `service.customerOrdering`; it is unreachable unless a venue
deliberately sets the literal boolean `true` (and `POST /api/orders` returns
`403 CUSTOMER_ORDERING_OFF` otherwise). In the legacy path storage uses
`localStorage` under `gara.cart.<location id>` as `{ v: 1, items }` — item ids
and quantities only, no names, prices or note — restored after the catalogue is
built, cleared on a 201, with unknown shapes discarded and a sold-out dish kept
so the server refusal names it. A storage failure is swallowed.

Staff can set a dish `available`, `low` or `finished` (low warns but remains
orderable; finished is refused by the server), pause guest ordering, and filter
the board to one part of the venue. Those switches live in `VENUE_SETTINGS`
rather than on the orders, because they are facts about the venue right now.
The pause is a guest switch; staff can still take an order while it is on.
