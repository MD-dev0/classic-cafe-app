# Gara House — QR table & room ordering

A guest scans a code on their table and browses the menu. Staff take the order at
the table, watch a live board and move each order along with one tap. That is the
whole product in V1: customers can browse, but they cannot send an order.

It is built as a **reusable white-label product**: the business name, logo,
colours, menu, languages and table list all live in `data/`, so the same build
becomes a different hotel, café or restaurant by replacing its configuration,
data and assets. Staff accounts live in the database, because a password changes
while the server is running. No code changes, no rebuild, no re-skinning CSS,
and no changes to the ordering architecture. The demo venue below is the first
instance, not the product.

```
node server.js
```

Then open the URLs it prints. There is nothing to install — the server, the
database and the QR encoder all use Node's built-in modules.

| | |
|---|---|
| Node | 22.5 or newer (uses the built-in `node:sqlite`). `.node-version` pins the tested release. |
| HTTP server | `node:http` — no Express, no framework |
| Database | `node:sqlite` — no ORM, no driver to install |
| Runtime dependencies | **none** — `node server.js` works on a fresh clone |
| Dev dependencies | `qrcode`, used only to prove the hand-rolled encoder correct |

---

## The demo

| Screen | URL |
|---|---|
| Guest, table 7 | `/t/T7` |
| Guest, room 202 | `/room/202` |
| Staff board | `/staff` — sign in with a staff account created by `scripts/add-staff.js` |
| Printable QR sheet | `/print` — staff sign-in (username and password) |

The table number is read from the link inside the QR code. Nobody types it, and
the guest is never asked which table they are at.

For a pitch on a laptop with no code to scan, `demo.allowUnscannedDemo` in
`data/config.json` puts a table picker on the landing screen. **Turn it off
before this reaches a real guest.**

Phone on the same Wi-Fi? The startup banner prints your LAN address. Point a
phone camera at it and the flow works exactly as it will for a guest.

---

## Hosting a demo

A clone has no `data/config.json`: it is the live version of the venue file, it
holds venue data only, and it stays out of git. On the first start the server
copies the committed `data/config.example.json` into place. The example is
deliberately demo-safe: the unscanned demo picker is on and `qr.baseUrl` is a
neutral public placeholder. Staff accounts are not in the file; they are rows in
the `STAFF` table, created with `scripts/add-staff.js`:

```bash
node server.js
# first start: data/config.json is created from data/config.example.json
```

Set a real staff password before using the board (the password is read from the
environment, so it never appears in shell history as an argument):

```bash
STAFF_PASSWORD='<password>' npm run set-password -- headwaiter
# PowerShell: $env:STAFF_PASSWORD='<password>'; npm.cmd run set-password -- headwaiter
```

The example's `demo.allowUnscannedDemo` is on so a laptop can open the menu
without a code. Turn it off in `data/config.json` before a real service.

### Environment

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `3000` | HTTP port; the server tries the next ports if it is busy |
| `HOST` | `127.0.0.1` | Bind address. The default accepts connections from this computer only; set `0.0.0.0` to allow phones on the private network |
| `DATA_DIR` | `./data` | Where `config.json`, `orders.db` and `.session-secret` live. Relative values resolve from the repository root. `menu.json` falls back to the shipped copy when the volume does not contain one |
| `PUBLIC_BASE_URL` | `config.qr.baseUrl` | The public address stamped into QR codes and the print sheet, e.g. `https://order.example.com`. This is the variable a tunnel or host sets. It wins over `QR_BASE_URL` |
| `QR_BASE_URL` | `config.qr.baseUrl` | Backwards-compatible alias for `PUBLIC_BASE_URL` |
| `STAFF_PASSWORD_HASH` | unset | Replaces every `STAFF` account's password hash for this boot with one shared credential. Do not use it for Classic Café: each person has their own hash in the database |
| `DEMO_MODE` | off | Set to exactly `1` for a demonstration. The menu header and the order confirmation show **Demo: orders aren't real**, and `reset-demo` becomes available |
| `TRUST_PROXY` | off | Set to `1` only behind a reverse proxy you control, so the per-address order limit reads `X-Forwarded-For` instead of the socket address |

`DATA_DIR` is the one to use for a packaged install: keep the application
directory read-only and mount a writable volume for the database, config and
session secret. A missing config is seeded from the committed example; existing
config, orders and passwords are never overwritten.

### Demo mode and limits

With `DEMO_MODE=1` (or PowerShell `$env:DEMO_MODE='1'`), the exact English warning
is **Demo: orders aren't real**. The same sentence is translated into the guest's
language and appears in both the menu header and the confirmation. It is driven by
the server, not by `config.json`, so it cannot be left on or off by accident.

Public ordering has two guards, both enforced by the API as well as explained in
the guest's language:

- **5 accepted orders per address in 10 minutes.** Refused with HTTP 429 and
  code `RATE_LIMITED`.
- **40 open orders** (`new`, `preparing` or `ready`). Refused with HTTP 503 and
  code `TOO_MANY_OPEN`.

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

Three files, no code.

**1. `data/config.json`** — the brand and venue. Name and logo in all four
languages, the palette, the fonts, the currency, every piece of interface copy,
and the list of tables and rooms. Staff accounts are database rows, not config.

**2. `data/menu.json`** — the menu. Currently **161 items across 17 sections**.
Categories, items, prices, availability, and four-language names. Descriptions and
dietary tags are supported by the schema but are not populated today, so every
item currently renders as a name and a price.

**3. `npm run reseed`** — loads the menu into the database. Existing orders are
left alone, because an order is a record of what somebody was served and should
not change when the menu is edited.

Then restart, or just refresh the browser: `data/` is watched for changes, so an
edit to `config.json` shows up without a restart.

### Where the design decisions live

The palette in `config.json` comes from the building rather than a default: the
hand-painted enamel name boards and cast-iron brackets on Dire Dawa's old
station, the brass lamps in the bar, and the chalk-and-limewash the old town is
kept in. Brass is used as a thin rule and for figures, never as a fill.

The stylesheets declare every colour as a `var()` with a neutral fallback, and
`public/assets/js/theme.js` overwrites all of them from `config.json` at load.
That is the entire re-skinning mechanism. Contrast on filled surfaces is derived
from the luminance of whatever colour you supply, so a venue with a pale brand
colour does not end up with pale text on pale.

Type is Archivo (a signage grotesque, for the weight of painted station
lettering) with Karla alongside it, and Noto Sans Ethiopic for Amharic. All
three are named in `config.json`, and the first two are **self-hosted** from
`/fonts` rather than a CDN — `npm run lint:data` fails if any stylesheet names a
remote font, if an unlisted file sits in `fonts/`, or if the SIL OFL licence is
missing. Ethiopic is never covered by Archivo or Karla and always comes from the
system.

---

## Languages

Every dish, category and interface string exists in **English, Amharic, Afaan
Oromo and Somali**. The guest picks with the switcher in the header; the choice
is remembered and can be forced with `?lang=am`.

Oromo and Somali are written and kept but not yet offered to guests — each
language entry carries `visible: false` until you want it. `npm run lint:data`
enforces that the switcher and `copy.itemNameLanguages` agree, so a guest can
never meet a language the menu has no names in. **Any new interface string must
be added to all four languages**, or the lint fails: that is why `copy.guest` and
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

There is no client photography, so there is no stock photography. **A dish is
either shown with a real photograph or as a clean text row** — never an empty box,
never a placeholder, never a hatched gap.

An earlier version of this project drew a small SVG illustration for every dish,
and a later one drew labelled gaps. Both were removed, on purpose: a generic icon
per dish is exactly the template look this design is trying to avoid, and a
labelled gap in front of a paying guest advertises that the venue has not
finished its own menu. The `MENU_ITEM_ART` table and the drawing code are gone
rather than left dormant, so a new item cannot silently acquire an icon.

**The contract, in `data/menu.json`:**

| field | meaning |
|---|---|
| `photo` | path to a real photograph under `public/assets/photos/`, e.g. `"/assets/photos/doro-wat-v1.webp"`. Optional, and a **local path only**. One file per dish, exported 4:3 and no wider than 256 px. |
| `photoNote` | a private shoot brief for the dish: dish identity, intended serving presentation, camera angle, framing, the one feature that must stay obvious at 64 px, surface, light, and what must stay out of frame. **Never sent to a browser** — it is stripped at the `/api/menu` boundary. |

**The path convention.** One rule, for every venue:

```
public/assets/photos/<versioned-filename>.webp
```

so `menu.json` says `"/assets/photos/doro-wat-v1.webp"` and the file sits at
`public/assets/photos/doro-wat-v1.webp`. A white-label client adds its own
photographs by dropping files in that folder and naming them in `data/menu.json`.
There is no code change, no config key and nothing venue-specific anywhere in the
code path — the same three steps apply to the tenth client as to the first.

- **Version the filename.** Everything under `/assets/` is served
  `immutable` for a year (`server.js`), so a re-shoot published under the same name
  would never reach a guest whose browser had already cached it. `-v1`, `-v2`.
- **No external image URLs.** Not a CDN, not a shared drive, not a stock library.
  Every file is self-hosted, so a guest on venue wifi never has the menu call out
  to the internet and a link that later rots cannot take a dish off the menu.
- **One file per dish, sized to the frame: 4:3, and no wider than 256 px.** The
  frame is 64 × 48 CSS px, so a phone at 3× wants 192 × 144 real pixels and
  256 × 192 is the ceiling — both are fine, the exact size is not imposed. The app
  crops with `object-fit: cover`, so the venue still composes the shot rather than
  fitting it to the frame, but anything larger is downloaded whole by a guest's
  phone and then thrown away. `lint:data` reads the WebP header and says so before
  the file is ever seeded.
- **No `srcset`, no derivatives, no second file.** See *Why one correctly sized
  file* below.
- **Only photographs the venue owns, shot on its own premises, or holds a licence
  to use.** No stock, no generated images, no illustrated placeholders.

### Asset preparation — exactly what a file has to be

This is the Slice 4 contract, restated in one place because it is what someone
holding an exported file actually has to satisfy. It is enforced by
`photoDimensionsProblem()` and the other two layers, so it is worth reading
rather than discovering from an error message.

| requirement | value |
|---|---|
| format | **WebP** — nothing else |
| aspect ratio | **4:3** — the shape of the menu frame |
| maximum width | **256 px** |
| practical target | **192 × 144** — what a phone at 3× actually wants for a 64 × 48 frame |
| ceiling | **256 × 192** — the largest accepted file |
| extension | **lowercase `.webp`** |
| filename | **authored**, ASCII, using the existing version convention (`<name>-v1.webp`) |
| files per dish | **one physical file** |
| location | `public/assets/photos/` |
| the `photo` value | `/assets/photos/<same-name>-v1.webp` — the same name, one directory up |

**Never overwrite an existing versioned photograph.** A re-shoot is a **new**
file: `-v2`, `-v3`. `/assets/` is served `immutable` for a year, so overwriting
`-v1` would leave every guest who already loaded the page holding the old bytes
forever, and the change would look like it had worked.

Nothing here introduces `srcset`, `sizes`, `<picture>`, an AVIF fallback, a
derivative set, or any image-processing dependency. One file, checked by reading
thirty bytes of its header.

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
| **no AI generation, illustration, compositing or fabricated food** | a guest ordering this menu is being shown what they will not receive |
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

### The first batch

The first batch is eight current live dishes, chosen to span the visual range a
menu has to cover — a shared platter, a bowl, a flat round, a stacked item, a
whole bird, a drink, a small cake, and a second flat round — so the set is proven
before it is scaled:

| item | intended filename |
|---|---|
| 6 Sudan Full | `sudan-full-v1.webp` |
| 21 Shiro | `shiro-v1.webp` |
| 46 Chef Style Pizza | `chef-style-pizza-v1.webp` |
| 71 Double Burger | `double-burger-v1.webp` |
| 79 1 Whole Chicken Roasted | `whole-chicken-roasted-v1.webp` |
| 109 Orange Juice | `orange-juice-v1.webp` |
| 152 Mini Torta Cake | `mini-torta-cake-v1.webp` |
| 49 Chicken Pizza | `chicken-pizza-v1.webp` |

**These filenames are authored, not derived.** Nothing computes a filename from a
menu name, and nothing should: `whole-chicken-roasted-v1.webp` comes from reading
the dish, not from a slugifier. A slug would also be wrong half the time — the
Amharic name, a rename, or a dish whose served form differs from its printed name
would each break it, and a name that changes silently would invalidate a version
marker. It stays a human content decision, written once when the shoot is planned.

Each of the eight carries a `photoNote` with its own shoot brief. A brief is
**private**: it is stored in `photo_note`, kept out of every API response, and it
is the only record of what was actually asked for. Clear it once the photograph
exists — `lint:data` rejects a dish that has both a `photo` and a `photoNote`.

**None of these files exist yet.** The folder `public/assets/photos/` does not
exist, no item sets `photo`, and the table above is a shoot plan, not an
inventory.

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
| a photograph wider than 256 px | the whole file is downloaded into a 64 px frame and then cropped away |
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
on them: the hero is not cropped into a dish frame and no page renders it yet.

**Leaving `photo` off is always valid.** Most venues will photograph a handful of
dishes and leave the rest, and that is the design rather than an unfinished state:
no key, no problem, and the dish renders as a clean text row.

**The render path is already built**, and unexercised, because no item sets
`photo` today. Setting a `photo` path is the only change needed:

- `MENU_ITEMS.image_url` carries it, seeded from `photo` and returned as
  `image_url` on every item. The schema is unchanged by any of this.
- The guest menu draws `<figure class="dish__figure">` at **64 × 48 px — 4:3** —
  with `loading="lazy"`, `decoding="async"` and `object-fit: cover`, and the review
  sheet draws a 54 × 54 `line__figure` thumbnail.
- `.dish--photo` reserves the image column **only when a photo exists**, so an
  item with no photograph gives its space back and the row stays pure text.
  Photographed and text-only dishes sit side by side in the same list, and neither
  looks like a gap — that mixture is the design, not an edge case.
- A dish that has gone sold out desaturates its photo rather than hiding it.
- Both thumbnails are marked `alt=""` **on purpose**. The dish name and price are
  immediately beside the image as real text in the same row, so naming the
  photograph in `alt` would only make a screen reader say the dish twice. The
  empty attribute says "present, carries nothing extra", which is accurate.

The placeholder system that used to sit under all of this — a hatched frame with a
"REPLACE WITH REAL PHOTO" label in four languages — has been removed, along with
the copy and the test that demanded it. Nothing replaced it. A dish with no
photograph is a clean row of text, and there is no code path that can draw anything
in its place.

`lint:data` now holds the whole contract — local path, contained in the photo
directory, `.webp`, versioned, backed by a file that exists on disk, and that file
a readable 4:3 WebP no wider than 256 px — so neither a reference that would render
a broken frame nor a full-size photograph in a 64 px box can reach the database.

**A photograph that fails to load degrades to the text row, on every page.**
`lint-data` proves a path names a real file, but that is the data at the moment
it is linted. Afterwards the file can be deleted, or a phone can refuse to
decode a `.webp` no desktop ever opened. One delegated `error` listener in the
capture phase (`dropBrokenPhoto()` in `guest.js`) catches that and removes the
figure *and* the class that reserved its column, in the same step, so the row
lands on exactly the DOM a dish with no photograph has — same markup, same
columns, nothing reserved. It is scoped to `.dish__figure` and `.line__figure`,
so the logo survives and one bad file cannot empty the menu, and the review
sheet is covered by the same handler rather than a second one. Nothing is put in
the gap: no placeholder, no icon, no stock or generated picture, no other file.

### Why one correctly sized file, and not `srcset`

The obvious way to stop a large photograph filling a 64 px box is a responsive
`srcset` and a set of derivatives. This product deliberately does not do that, and
the reason is the white-label one. Three files per dish is a filing system every
client has to keep correct by hand forever; each one would need its own existence
check, which is a second validator that can disagree with the first; and a
derivative that goes missing is a broken frame that `photoFileMissing()` cannot
see, because nothing in `menu.json` would reference it. One photograph at 256 × 192
costs a guest's phone one file of a few kilobytes instead, and the rule that keeps
it small is written in `menu.json` where the venue editing it will read it.

So the bytes are made right instead of the naming. **Nothing in the render path
changed:** still one `src`, still `loading="lazy"`, still `object-fit: cover`,
still `alt=""`, and the review sheet's 54 × 54 thumbnail still draws from the same
source. A 4:3 photograph in a square frame is a crop, not a size problem, and
solving it with a second file would be a size problem invented from nothing.

`photoDimensionsProblem()` reads **thirty bytes** — the WebP canvas lives in the
header, so no image library, no decoder and no dependency is involved. It
understands the three forms that occur in practice (`VP8X`, `VP8` for the ordinary
lossy file `cwebp -q` writes, and `VP8L`), and it never throws: a file it cannot
measure comes back as a reason, because a linter that crashes on the venue's data
is a linter nobody runs, and one that quietly returns "fine" is worse. Its tests are
thirty-byte buffers built in memory, so this repository holds no photograph and
needs none to prove the rule.

Known gaps that remain before real photos land, all of them rendering concerns
rather than data concerns: the review-sheet thumbnail is 1:1 while the menu frame
is 4:3, so a dish is composed for one shape and cropped for the other. Note also
that `/assets/` is served `immutable` for a year, so a guest holding cached bytes
does not re-request a file that has since been deleted — which is the reason the
version marker is mandatory, and the reason the fallback can only be a visual one.

The hero is likewise a brief only: `brand.heroPhoto` holds the shot list and
`brand.heroPhotoSrc` is `null`. The current one-page menu has no hero frame at
all, so landing one is a design task, not a data edit.

### The hero, specifically

The landing frame is a tall arch, so it can carry a real sentence. The brief in
`brand.heroPhoto` is:

> the arched front window of the Gara House dining room at first light: the
> limewashed wall, one laid table in the foreground, a brass lamp on it, and the
> old station's ironwork through the arch. Shot from inside, portrait, about eye
> height.

That was chosen over the obvious alternatives — a plated dish, a bar shelf, a
room from the corner — for three reasons: it is the only one that says *hotel*
rather than *restaurant*, the arch in the frame is echoed by the window in the
photograph, and first light through a window is the one shot a real venue can
produce on its own without a food stylist or a props budget.

Set `brand.heroPhotoSrc` to drop a real image in. The brief is kept as a
reference of what was asked for.

---

## Layout

```
.node-version             the Node version this checkout expects
server.js                 HTTP, static files, the /t/:id and /room/:id redirects,
                          the /fonts allow-list, PORT/HOST/DATA_DIR/PUBLIC_BASE_URL
src/
  config.js               DATA_DIR, first-start bootstrap, env overlays, re-read on change
  limits.js               5-per-10-minutes window and the 40-open-order ceiling
  db.js                   schema, migrations, seeding, queries
  api.js                  the API and its guards
  auth.js                 scrypt passwords, cookie sessions
  qr.js                   QR encoder, no dependencies
public/
  index.html              guest app
  staff.html              service board
  print.html              printable QR sheet
  assets/css/             base, guest, staff, print
  assets/js/              theme, i18n, and one file per app
data/
  config.example.json     committed first-start template (no credentials)
  config.json             THE BRAND FILE (created on first start, git-ignored)
  menu.json               THE MENU
  QUESTIONS-for-owner.txt the venue's open decisions (11 numbered questions)
fonts/                    self-hosted woff2, served from /fonts
scripts/
  e2e.js                  the full gate over real HTTP (needs E2E_STAFF_*)
  test-hosting.js         bootstrap, env, demo copy, limits, healthz, reset
  verify-qr.js            proves the QR encoder against a reference
  check-order-ids.js      proves ticket numbering past GH-9999
  backup.js               a consistent copy of the database, server running
  restore-check.js        opens a backup and counts the orders in it
  show-audit.js           the last 20 audit rows, read-only
  reset-demo.js           clears demo orders after a guarded, backed-up reset
  lint-data.js            copy, translations, prices, photos, fonts, hosts
  check-deps.js           proves there are no runtime dependencies
  reseed.js               reload the menu
  set-password.js         staff password hashes
  rebuild-menu.js         regenerates menu.json from a brief table
  review-am.js            lists Amharic names for native review
```

### The data model

The three tables from the brief, unchanged:

```sql
MENU_ITEMS (id, category, name, description, price, image_url, available,
            photo_note, retired, sold_out)
ORDERS     (id, table_or_room, status, created_at, updated_at,
            note, guest_language, wait_minutes, delivered_at)
ORDER_ITEMS(order_id, menu_item_id, quantity)
VENUE_SETTINGS (key, value)
```

`MENU_ITEMS.name` and `.description` hold the default-language text, so the
brief's three tables keep their shape; the additions are `photo_note` (the
private shoot brief), `retired` and `sold_out`.

`sold_out` is deliberately **not** the same column as `available`. The seed
rewrites `available` from `menu.json` on every boot, so a sold-out dish stored
there would quietly return to the menu after a restart — the one thing a
sold-out switch must never do. The guest-facing read folds the pair into a single
`available`; the staff read (`/api/menu/stock`) keeps them apart, because "the
file has no such dish" and "somebody marked it finished" are different problems
with different fixes. `retired` hides a dish the venue has taken off the menu
while keeping its row, so a past order can still say what it actually was.

`VENUE_SETTINGS` is a key/value table for facts about the venue right now rather
than about an order: `ordering_paused` and `chime` today. Translations and
category names live in side tables.

`ORDERS` also carries **`delivered_at`** — nullable, no default, added by
`ALTER TABLE` so an existing database is not rebuilt and every pre-existing row
reads back `NULL` honestly rather than a delivery time invented from
`updated_at`. It is written **once**, on the transition into `delivered`, and
never overwritten or cleared; stepping a delivered order backwards does not
undeliver the food. `updated_at` keeps its own meaning (last modification) and is
re-stamped on every write including a step back, so nothing may display it as a
delivery time. "Completed today" and `/staff/history` both read `delivered_at`,
which is why both can show a duration — and the history list is by event
(`delivered_at IS NOT NULL`), not by current status, so an order that was
completed and then stepped back to `ready` is still in the venue's record.

There is a real migration rather than `CREATE TABLE IF NOT EXISTS` alone, because
that will not add a column to a table that already exists. On first boot after an
upgrade you will see lines like:

```
  migrated MENU_ITEMS: added sold_out
  migrated: dropped MENU_ITEM_ART
```

Order references are read out loud across a room, so they are `GH-0042` rather
than a UUID. The `GH` prefix comes from `service.ticketPrefix` in
`data/config.json`; a venue with a different name gets its own initials with no
code change.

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

The audit log itself is append-only: the database refuses `UPDATE` and `DELETE` on
`AUDIT_LOG`. `AGENTS.md` rule 11 lists every event that must be recorded.

---

## Testing

```
npm test            # the offline gate: zero-dep check + ticket numbering +
                    # QR encoder + data lint + hosting tests + staff-route
                    # check + V1 integration tests (no browser).
                    # Exits non-zero on any failure.
npm run test:qr     # the encoder alone, against a reference implementation
npm run test:order-ids  # the numbering alone, past GH-9999
npm run test:hosting    # bootstrap, env overrides, demo copy, ordering flag, limits, reset
npm run lint:data   # data/ copy, translations, prices, photos, fonts, hosts
npm run check:deps  # proves the app imports nothing outside node:
npm run test:e2e    # the full gate over real HTTP (server must be running,
                    # and E2E_STAFF_USERNAME / E2E_STAFF_PASSWORD set - see below)
npm run backup           # a consistent copy of the database, server running
npm run restore-check    # open a backup, check it and count the orders in it
npm run nightly          # backup, restore check, keep 14, optional USB copy
npm run restore-copy     # restore a backup into a new empty folder
npm run audit            # the last 20 audit rows, read-only, never the detail
npm run reset-demo       # DEMO_MODE=1 and --yes required; backs up first
```

**The structure of the gate.** `npm test` is seven read-only scripts in sequence
and needs no server:

1. `check-deps.js` walks every source file outside `node_modules` and fails on
   any import that is not a `node:` builtin. It allows exactly one specifier,
   `qrcode`, and only in the test path. It currently scans **34 source files**.
2. `check-order-ids.js` proves ticket numbering past the four-digit padding, on a
   throwaway database in the system temp directory. It creates its own `ORDERS`
   table, so it writes no row into the venue's real history and depends on none of
   it.
3. `verify-qr.js` generates every code the venue's own `config.locations`
   describes (currently 10 tables + 10 rooms = 20), then checks the hand-rolled
   encoder two independent ways: module-for-module against the `qrcode`
   reference with the mask pinned, and a full round-trip that de-interleaves the
   blocks, confirms every Reed–Solomon syndrome is zero and parses the payload
   back. It currently reports 125 symbols round-tripped, 69 matched
   module-for-module, 59 skipped as not comparable, **0 failed**.
4. `lint-data.js` walks `config.copy` and `config.brand` demanding every string
   in all four languages, rejects repeated words, stray middle dots, emoji and
   empty interface strings; then checks item names, prices, categories,
   photographs, the four-language language policy, location ids, `qr.baseUrl`
   (rejecting loopback and private ranges), external hosts in any served file,
   the font allow-list and the OFL licence.
5. `test-hosting.js` copies the source tree to a temporary directory without
   `data/config.json`, `orders.db` or `.session-secret`, starts it with
   `node server.js`, and checks the menu, `/healthz`, the demo copy, both order
   limits, the environment overrides, first-start bootstrap and the two
   `reset-demo` guards. Every server it starts gets its own `DATA_DIR`, so the
   live database is never touched. It also proves the committed example turns
   customer ordering off and that a missing or non-boolean flag still refuses a
   guest order; the limiter checks that need the legacy guest path use a separate
   temporary folder with the flag deliberately on.
6. `check-staff-narrow.js` proves every staff-only route stays behind the session
   and role checks.
7. `test-v1.js` starts the real server against a temporary `DATA_DIR` with fake
   accounts and a throwaway database. It covers roles, passwords and locks, the
   staff order and receipt routes, the append-only audit log, the 3A guest
   refusal, and the full role-by-status-transition matrix. It never reads or
   writes the live `data/config.json`.

The current run passes **22 hosting tests and 50 V1 tests (72 in total)**; the
static scripts report their own checks.

**`npm run test:e2e` is the integration gate**, run against a live server over
real HTTP. It is grouped rather than flat: the scanned code, branding and menu,
the 20 locations, guest refusal and staff ordering, self-contained served pages,
the one-page menu contract, staff access, the service board, status transitions
and their audit trail, sold out and pause, the QR codes, and signing out. Many expectations are read from `data/` rather
than written into the test, so the suite follows the venue's own menu instead of
asserting a number that has to be rewritten each time the menu changes.

It points at `http://localhost:3100` by default; set `BASE` for another port.

**`E2E_STAFF_USERNAME` and `E2E_STAFF_PASSWORD` are required and there is no
default.** If either is unset the script prints what to do and exits non-zero
before it touches anything. Use a throwaway per-person account created with
`scripts/add-staff.js`; for a fresh preview account, set
`E2E_STAFF_TEMP_PASSWORD` as well and the run replaces it through the API. The
values are never echoed. The previous hardcoded fallback is gone: it would sign
in against this demo venue's published password without saying so.

On 2026-11-20 the 3B run against a throwaway manager account on port 3125 passed
**all 415 checks.**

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

`npm run nightly` runs the same consistent backup with the `nightly` label,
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

## What is deliberately not here

Table booking, queue management, room service requests, inventory, an assistant,
and payments. Orders are requests; guests pay at the table as normal, and the
confirmation screen says so.

Some of these are deliberate and should stay that way. **There is no
cancellation and no refunds**, because a kitchen board that lets you unsend a
dish is worse than one that does not. The status button steps forward one state
and the small stepper beside it steps back, which is enough to fix a mis-tap and
not enough to delete a record.

Others are simply **not built yet**, and are tracked as unfinished in
`PROJECT_NOTES.md`: real dish photography, per-section availability, login rate
limiting, and guest-side order tracking. Multiple staff roles are also absent —
every `staffOnly` route has the same authority and the `role` field on an account
is decorative today.

**The guest cart is off in V1.** While `service.customerOrdering` is false, the
guest page draws no cart, steppers, add buttons, order bar or send button, and it
does not restore a stored basket; the menu stays readable with one note saying to
order with staff. The legacy cart code remains behind the flag, unreachable unless
a venue deliberately sets the literal boolean `true`. In that case it writes to
`localStorage` under `gara.cart.<location id>` as `{ v: 1, items }` — item ids and
quantities only, no names, prices or the guest's note, so nothing in storage can
go stale or say who placed the order. It is restored after the catalogue is built
(never before, or the prices would come from the wrong menu), an emptied cart is
removed rather than written as an empty array, and a successful order clears the
stored copy inside the same `try` that got the 201 — so a refused order keeps
everything the guest built. A stored cart whose shape or version is not recognised
is discarded rather than guessed at — a guest handed yesterday's basket quoting
yesterday's prices is worse than one who loses it. A dish no longer on the menu is
dropped from it; a dish merely marked sold out is **kept**, because the server
refuses the order naming the dish rather than subtracting it silently, and the
guest removes it themselves. A storage failure is swallowed — private mode or a
full quota must never lose an order the guest can still send.

Staff can mark a dish sold out, pause guest ordering, and filter the board to one
part of the venue. The pause is a guest switch; staff can still take an order
while it is on. Those switches live in a `VENUE_SETTINGS` table rather than on the
orders, because they are facts about the venue right now, not about an order.

Also worth naming: **there is no cancellation and no refunds**, because a kitchen
board that lets you unsend a dish is worse than one that does not. The status
button steps forward one state and the small stepper beside it steps back, which
is enough to fix a mis-tap and not enough to delete a record.
