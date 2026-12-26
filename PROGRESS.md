# PROGRESS — Classic Café V1

Branch: `v1-staff-ops`
Started: 2026-11-15
Rule: a slice is ticked only when its automated test passes **and** the owner has
done the manual phone check. Update this file and commit at the end of every slice.

## The five slices

- [x] **Slice 1 — Access, accounts and server-side roles** — done 2026-11-19; tests and owner checks passed
  Per-person accounts with `waiter` / `kitchen` / `manager` / `owner` roles, and
  server checks on every protected route. Owner is read-only.

- [ ] **Slice 2 — Staff order entry and receipt**
  Staff can create table or takeaway orders. Each order is stamped with the staff
  member's username and name. A receipt shows order number, items, total, staff
  name, and place. Code complete 2026-11-20 (2A, 2B and 2C committed); awaiting
  the owner's phone check before the slice is ticked.

- [ ] **Slice 3 — Customer ordering off, kitchen flow, item availability**
  Customers can browse but cannot send orders. Staff move orders
  New → Preparing → Ready → Completed. Dishes are available / low / finished.
  3A and 3B are done (2026-11-20); 3C item availability is code complete and
  tested (2026-12-18). Slice 3 stays unticked until the owner's phone check is
  done.

- [ ] **Slice 4 — Void/edit with reason, and audit log**
  Manager can void or edit with a required reason; the order row is never deleted.
  Every void/edit writes an append-only audit entry with the actor's name.

- [ ] **Slice 5 — Owner summary, expenses, nightly backup**
  Owner reads orders today, sales today, top dishes today/this week. Manager
  records daily expenses and sees “sales minus recorded expenses”. Nightly backup
  is followed by an automatic restore check.

## Slice 1 progress

- [x] 1A — roles, server-side route permissions, append-only audit foundation
- [x] 1B — accounts in the database
- [x] 1C — passwords, resets and unlock
- [x] 1D — tests and cleanup

## Slice 2 progress

- [x] 2A — data, server, audit and tests (no UI)
- [x] 2B — composer, printable receipt, board and history
- [x] 2C — docs, live e2e and owner checklist

2A adds staff table/takeaway order creation stamped with the signed-in account,
server-side pricing and stock refusal, receipt read, and the transactional
receipt.printed / receipt.reprinted audit. Guest ordering gains only an
`order_type` value and stays unaudited and receiptless. No `public/` file changed.

2B adds the waiter/manager order composer (table or takeaway, configured tables
only, search, steppers, running total, kitchen note, request refusal by dish name
and stock refresh, no customer fields), the printable receipt at
`/staff/receipt?id=...` with an 80 mm/A4 toggle and server-recorded print and
reprint, and Takeaway plus Receipt labels on the board and history. New English
labels live in one constants block per page, per the V1 exception.

2C records the receipt and its print/reprint audit in `README.md` and
`docs/V1_PLAN.md` §6, and adds the live e2e checks as the manager account: staff
order creation, receipt read, first print, reprint, and the audit rows each one
leaves behind. The existing guest-order checks are unchanged. Slice 2 is code
complete and stays unticked until the owner's phone check passes.

## Slice 3 progress

- [x] 3A — customer ordering off (2026-11-20)
- [x] 3B — kitchen flow (2026-11-20)
- [x] 3B follow-up — role buttons follow the server's allowed moves (2026-11-21)
- [x] 3C — item availability (code and tests complete; Slice 3 remains unticked
  pending the owner's phone check)

3A sets `service.customerOrdering` to `false` in the committed example and in the
live config, and turns it on only for the literal boolean `true`. `POST /api/orders`
now returns `403 CUSTOMER_ORDERING_OFF` before reading the body, so a valid cart,
an empty one, an unknown table and a room are all refused the same way. The guest
page is a menu with no cart, steppers, add buttons, order bar or send button; one
English-only note tells the guest to order with staff. The legacy handler and cart
code stay in place behind the flag, unreachable in V1.

Order fixtures in `test-v1.js` and `e2e.js` now create staff orders through
`POST /api/staff/orders`. `test-hosting.js` keeps the limiter checks on the legacy
guest path, in a throwaway data folder whose config deliberately sets the flag to
`true`, so those ceilings stay proven without making the path reachable for a
venue. The live e2e location check now proves all 10 tables are accepted as staff
order locations and all 10 rooms are refused, because rooms are legacy/hotel-only
in V1.

3B makes the kitchen flow strict. The database value and key names stay
`delivered`; every staff-facing label says **Completed**, including the board
lane, the advance button, the history filter, the day summary and the history
wording. Amharic, Afaan Oromo and Somali wording for Completed is pending the
owner's approval; until then the English word fills every slot. The server now
refuses a jump (`409 INVALID_TRANSITION`), a repeat
(`409 STATUS_UNCHANGED`), an unknown status (`400 INVALID_STATUS`) and a move the
role does not own (`403 FORBIDDEN`). The kitchen stops at Ready; only a waiter or
manager may complete an order. The manager-only back-step stays, and the status
write and its audit row are one transaction. Audit actions are
`order.status.preparing`, `order.status.ready`, `order.status.completed` and
`order.status.corrected`, each with the actor, display name, role, time and the
from/to statuses in the detail. A refused move changes nothing and writes no
audit row.

The full role-by-transition matrix is in `scripts/test-v1.js`. The live e2e run
stays manager-only: it walks a fresh order New → Preparing → Ready → Completed,
checks a skip and a repeat are refused, checks the back-step is audited as a
correction, and reads the actor, role, action and time back from `AUDIT_LOG`.

`npm.cmd test` passes **72 tests** (22 hosting, 50 V1), and the live e2e run
against a throwaway manager account on port 3125 passes **all 415 checks**. Slice
3 stays unticked until 3C and the owner's phone check are done.

3B follow-up (2026-11-21): `GET /api/session` and the login response now carry
`allowedMoves`, built from the same `MOVE_ROLES` table the status route enforces.
The board draws a forward or back button only for a move on that list: kitchen
gets New → Preparing and Preparing → Ready only, waiter gets Ready → Completed
only, manager gets all forward moves plus the back-step, and owner gets none. A
card with no allowed move shows no status button. The board still reloads on 409.
One V1 test compares each role's session list with the shared four-role matrix,
and the e2e static checks pin that `staff.js` reads the list instead of
hard-coded role names. `npm.cmd test` passes **73 tests** (22 hosting, 51 V1),
and the live e2e run on port 3125 passes **all 418 checks**. 3C remains.

3C (implemented 2026-12-18, commit `ae1361f`): `MENU_ITEMS` now stores
`stock_state` as `available`, `low` or `finished`, with a migration that maps
existing `sold_out = 1` rows to `finished`. `sold_out` is kept only as a
compatibility mirror (1 for finished, 0 otherwise) and is no longer the authority.
`POST /api/menu/items/:id/availability` is kitchen/manager-only; the old
`/api/menu/items/:id/sold-out` wrapper maps true → finished and false → available
and cannot set low. Every actual change writes `menu.availability_changed` with
old and new state in the same transaction. The staff stock read exposes
`stockState`; finished refuses a staff order with `409 SOLD_OUT`, while low
warns and remains orderable. The staff Menu tab uses a three-state select; the
guest menus show `Running low` and `Finished today` badges. No slice is ticked:
Slice 3 still awaits the owner's phone check.

R1, R2 and the R2 fix are recorded here on 2026-11-22. They were committed on
2026-11-21 but not noted at the time: `ef71e27` R1 brand foundation (tokens,
logo, name, titles, favicon, theme-color), `f4a45df` R2 screen polish, and
`7d392b3` R2 fix: history place label without English literal. They are board
and brand work, and no slice is ticked for them.

R2b (2026-11-22) makes the approved design in `docs/ui-design-v1.html` visibly
apply, in two commits, CSS only. Commit 1 adds the component layer to
`public/assets/css/brand.css` — buttons, fields, cards, pills, tabs, sheets,
dialogs, focus rings, the 16/14/12 type steps and tabular figures — and with it
the guest menu, the staff sign-in and the forced password-change sheet. Commit 2
finishes the receipt on screen (print untouched), both history screens, the
board and composer, and the manager staff/reset/unlock sheets. No markup,
script, API, database or config file changed, and every rule is inside
`@media screen` so the receipt's 80 mm/A4 print layout and wording are
untouched. `npm.cmd test` passes 75 tests (22 hosting, 53 V1), and the live e2e
run on port 3125 against a fresh preview folder passes all 418 checks. No slice
is ticked.

## Demo venue pack

2026-11-22: `demo/classic-cafe/` holds a throwaway preview pack for Classic
Café. `config.json` is the example config with the café's brand name, address,
hours and phone, birr, the CC ticket prefix, Tables 1 to 10, no rooms, and
English only. `menu.json` has 17 sections and 116 dishes copied from
`menu-source.txt`, with the owner-approved spelling fixes and no invented
descriptions or photographs. `menu-source.txt` is committed beside them as the
source of truth.

`scripts/preview-setup.js --venue classic-cafe` copies the pack into a
throwaway `DATA_DIR` only. The default run still copies the example config and
the shipped menu, and `data/` is never read or written. `scripts/lint-data.js
--pack` skips only the unreferenced-photo sweep when linting a pack. No slice is
ticked.

Known preview gap, left unchanged outside this plan: the demo table picker at
`/` draws an empty "Rooms" heading for a no-rooms pack, because
`showDemoPicker()` renders both groups unconditionally. Opening `/t/T1` shows
the menu without the picker.

## Café trial setup

2026-11-23: a persistent café trial, separate from the throwaway preview, in
three commits.

- `72b3e63` — `scripts/add-staff.js` now prints a sign-in card naming the
  username, screen name, role and one-time temporary password, and warns when
  the username is not the lowercase first word of the display name. It refuses
  placeholder and unsafe usernames (capitals, spaces, `USERNAME`, `FULL NAME`)
  before writing. The generic sign-in error is unchanged.
- `6105c49` — `scripts/trial-setup.js` creates or extends a trial folder at
  `DATA_DIR`. It refuses an unset `DATA_DIR`, a path inside the repository, a
  `DATA_DIR` that is a file, and a non-empty folder without its own
  `.classic-cafe-trial.json` marker. It installs `demo/classic-cafe/config.json`
  and `menu.json`, creates accounts from a people file outside the repository,
  prints each temporary password once as a sign-in card, and on a second run
  only adds missing accounts. It never deletes or overwrites a file and never
  resets an existing account.
- This commit adds `docs/TRIAL.md`, the numbered café-PC runbook, and records
  the backup findings below.

`npm.cmd test` passes **81 tests** (22 hosting, 59 V1). No slice is ticked.

### Trial sign-in fixes (2026-11-24)

- `server.js` prints `Data folder <full path>` and `Staff accounts loaded: <n>`
  at boot. The count is a number only; no username, password or hash is printed.
- `scripts/add-staff.js` and `scripts/trial-setup.js` now name the real username
  first in the display-name warning: for username `testmanager` and display name
  “Test Manager” the card says “sign in with testmanager, not test”. Before, it
  named the display name's first word first, which sent the person to a username
  that does not exist.
- `docs/TRIAL.md` gains section 13, “Sign-in refused”, covering the printed data
  folder, the username on the card, `scripts/set-password.js`, and the 15-minute
  lockout wait. Café-PC-only steps are marked **unverified**. Later sections
  renumber to 14–17.
- New tests: a hosting test starts a real server and checks both boot lines name
  the right folder, count one account and print no name or hash; a V1 test checks
  the exact “testmanager, not test” warning from both scripts.
- `npm.cmd test` passes **83 tests** (23 hosting, 60 V1).

Changed existing check: the warning assertion in `scripts/test-v1.js` expected
`sign in with dereje, not abdi` (display name first) for username `abdi`; it now
expects `sign in with abdi, not dereje` (the real username first). The assertion
still checks the warning text and that the card appears once, and it is now the
correct username. No check was removed or weakened.

Changed existing check: the `add-staff.js` username rule was
`/^[A-Za-z0-9._-]{1,64}$/` (capitals accepted) and is now
`/^[a-z0-9._-]{1,64}$/` plus a placeholder-name list. This is stricter, not
weaker, and no check was removed.

Verified for the runbook, against a throwaway trial folder on 2026-11-23:
`npm run backup` reads `DATA_DIR` for `orders.db`, `config.json` and `menu.json`,
and writes under `BACKUP_ROOT` (default the application folder), not into
`DATA_DIR`. At that time `npm run restore-check` did **not** honour `DATA_DIR` or
`BACKUP_ROOT`, did not accept an absolute Windows path, and treated every empty
backup as a failure; `npm run nightly` did not exist. Those three gaps are
superseded by 5a-backup below.

### Trial table list option (2026-11-24)

`scripts/trial-setup.js` now accepts `--tables N` and `--tables-file PATH` for a
**new** trial folder's `config.json` only. `--tables 20` writes Table 1 to
Table 20; the file option reads one name per line from a file outside the
repository. Rooms stay empty, and `demo/classic-cafe/`, `data/` and an existing
trial folder's config are never changed. Bad numbers (outside 1 to 500), empty
names, duplicate names (ignoring case), a missing or in-repo tables file, and
using the option on an existing config are refused before anything is written.

New tests cover both modes, every refusal, and the existing-config refusal with
an account, config and database assertion. `npm.cmd test` passes **86 tests**
(23 hosting, 63 V1). No existing check was changed, removed or weakened. No
slice is ticked.

## Trial QR cards (2026-11-26)

Six commits, one per item:

- `96f070d` — `scripts/trial-setup.js` gains `--qr-base URL` for a **new** trial
  folder's `config.json`. It requires `https`, refuses a trailing slash, path,
  query, fragment, credentials, spaces, a repeated option and an existing
  config. `scripts/test-v1.js` covers both success paths and every refusal.
- `635cc18` — the approved design change: `public/assets/js/qr-links.js` builds
  the exact card URL, and both `public/assets/js/print.js` and the staff Codes
  tab in `public/assets/js/staff.js` now encode `BASE/?t=ID` (for T6,
  `https://classic-cafe-menu.synctect.com/?t=T6`). The server keeps `/t/ID` and
  `/room/ID` as redirects for old cards, with a test. `src/qr.js` clamps the
  quiet zone to at least four modules; `/qr.svg` passes the margin explicitly.
  Both sheets print six cards on A4 (2 columns by 3 rows), with the app chrome
  hidden and the table name at 1.5rem.
- `8d44915` — `scripts/verify-qr.js` decodes every card from its finished
  symbol and compares it to the exact public URL for all 20 tables; the old
  `/t/` and `/room/` forms stay in the round-trip set. `scripts/test-v1.js` runs
  it against a 20-table trial folder with the new base.
- `1a7042f` — a regression test proves the generated trial config keeps
  `brand.hours` at **7:00 AM - 10:00 PM** in all four language slots and that
  the generated menu carries no old hours line.
- `cf05408` — the Classic Café trial pack sets `copy.guest.demoNote` to an empty
  string, so the guest footer omits the DEMO line. `data/config.example.json`
  is unchanged. The lint rule that refuses empty copy strings now permits
  exactly this optional key, and still refuses every other empty string.
- this docs commit — `docs/TRIAL.md` and `PROGRESS.md`.

`npm.cmd test` passes **111 tests** (23 hosting, 88 V1). No slice is ticked.
`data/config.json` and `demo/classic-cafe/menu-source.txt` were not edited.

Changed checks, before and after:

- **`scripts/lint-data.js` empty-string rule** — before: any empty string
  outside a `description` path was a problem. After: exactly
  `copy.guest.demoNote` may also be empty, because an empty string is the
  documented way to hide the footer DEMO line; every other empty string still
  fails, and the repeated-word and middle-dot checks are unchanged. This is a
  narrow allowance, not a removed check.
- **`scripts/verify-qr.js` card coverage** — before: the location fixtures were
  the old `/t/ID` and `/room/ID` URLs round-tripped through the encoder; no
  finished card was decoded. After: every card is decoded from its finished
  symbol and compared to the exact `BASE/?t=ID` (or `BASE/?room=ID`) form, and
  the old forms are still round-tripped as well. No check was removed.
- **Print layout** — before: `/print` used three columns and a 40 mm code;
  the staff Codes tab had no 6-up print rule and printed the app header. After:
  both use A4, two columns by three rows, a 38 mm code, a 1.5rem table name and
  hidden app chrome. New CSS checks were added; no check was weakened.
- **Card URL design** — before: the sheets encoded `BASE/t/ID` and depended on
  the staff server's redirect. After, by the owner's approval: they encode
  `BASE/?t=ID` directly; `server.js` keeps the redirect and a test covers it.

## Slice 5 progress

- [x] 5a-backup — nightly backup, restore check and restore rehearsal (2026-11-25)
- [ ] Owner summary and expenses — not started

2026-11-25, two commits:

- `6506a6c` — code and tests: `scripts/backup-paths.js`, `scripts/nightly.js`,
  `scripts/restore-copy.js`, `scripts/backup.js`, `scripts/restore-check.js`,
  `scripts/test-v1.js`, `package.json`.
- this docs commit — `docs/TRIAL.md`, `README.md`, `PROGRESS.md`.

`npm run nightly` takes the existing `VACUUM INTO` backup with the `nightly`
label, checks `orders.db`, `config.json` and `menu.json`, runs `restore-check`
on the exact new folder, and only then keeps the newest 14 marked
`data-backup-*-nightly` folders. Retention deletes only direct children of
`BACKUP_ROOT` with that name and the `.nightly-backup.json` marker; it never
deletes the newest folder, a manual backup, an unmarked folder or a nested
folder, and it does nothing when the new backup fails its restore check. It
refuses a drive root, the live `DATA_DIR`, the application folder/repository,
and a folder inside either. `BACKUP_COPY_DIR` optionally receives the new
folder. Exit codes are `0` PASS, `1` FAIL and `2` local PASS with a USB failure;
the local and USB lines print separately.

`npm run restore-copy` writes a chosen backup into a new empty folder outside the
repository and outside `DATA_DIR`, copies `orders.db`, `config.json` and
`menu.json` (never `.session-secret`), runs `PRAGMA integrity_check`, and prints
the order and account counts. It refuses a non-empty target, a file, the live
`DATA_DIR` or anything inside it, and any folder inside the repository. It never
overwrites live data.

Changed checks and behaviour, before and after:

- **Newest backup lookup** — before: `restore-check` scanned only the
  application folder. After: it scans `BACKUP_ROOT` when set, else the
  application folder.
- **Explicit backup path** — before: a path was joined onto the application
  folder, so an absolute Windows path failed. After: an absolute path is used as
  given; a relative path is still resolved from the application folder.
- **Empty backup** — before: any 0-order copy failed. After: it fails only when
  the live `DATA_DIR` database has orders; it passes with a note when the live
  database is readable and empty; an absent live database fails with
  `No live database found in DATA_DIR - wrong folder?`; an unreadable live
  database also fails.
- **`backup.js` menu source (behaviour change)** — before: `menu.json` was
  copied only if it existed in `DATA_DIR`, otherwise it was skipped. After:
  `dataFile('menu.json')` is used, so the shipped menu is copied when the data
  folder has none. The database copy is unchanged (`VACUUM INTO`).
- **Retention** — before: no pruning; old backups were kept forever. After:
  after a passed restore check, the newest 14 marked nightly folders are kept and
  older marked ones are deleted. This is the owner-approved exception to the
  no-delete rule, limited to folders nightly itself created.
- **Nightly exit codes** — before: no command. After: `0` PASS, `1` FAIL,
  `2` WARN when the local backup passed but the USB copy failed.

New tests cover `BACKUP_ROOT` and absolute-path lookup, all three empty-backup
cases, nightly PASS, nightly FAIL with no pruning, every retention guard, the
14-folder limit with manual/unmarked/nested folders, USB WARN, restore-copy
matching counts, and every restore-copy refusal. `npm.cmd test` passes **96
tests** (23 hosting, 73 V1). No existing check was removed or weakened. No slice
is ticked: Slice 5 still needs the owner summary, expenses and the owner's phone
check.

## Slice 6 progress

- [x] 6a — menu price and photo editing: API and manager screens complete

2026-11-25, commit `9d3dd65` adds manager-only menu price and photo editing on
the server. `PATCH /api/menu/items/:id` accepts a price, a photo, or both, and
refuses every role except manager. A price is whole birr from 1 to 100000. A
photo is a card image (480×360 WebP) and a large image (1024×768 WebP), each at
most 120 KB, validated from the WebP header with no new dependency; `photo: null`
removes the photo. Saved photos are written under `DATA_DIR/menu-photos` with
server-generated names and served from `/menu-photo/<name>`; client filenames
are ignored. An edit updates `DATA_DIR/menu.json` and `MENU_ITEMS` in one save,
snapshots the old menu under `DATA_DIR/menu-versions`, and restores the old file
if the database save fails. Audit rows `menu.price_changed` and
`menu.photo_changed` store before and after values. Historical orders keep
their saved `ORDER_ITEMS.unit_price`, and price and photo survive a restart.
Editing refuses a `DATA_DIR` that is unset or inside the repository.

Completed after the API: commit `ae1361f` added the manager price screen in the
staff Menu tab (grouped by category, whole birr without commas, edit/confirm
steps); commit `da3b490` added the manager photo screen (`public/assets/js/menu-photo.js`
center-crops 4:3, encodes the 480×360 and 1024×768 WebP pair under the 120 KB
ceiling, previews the exact crop, uploads, and removes); and Phase 4 integrated
both screens into the responsive Menu management table. Server tests and screen
tests cover the manager-only gate, price/photo persistence, audit, client-crop
and upload contracts. Remaining real-phone check is listed under Before go-live.

## Visual implementation phases (2026-12-24 – 2026-12-25)

Six visual phases are complete and committed; they changed presentation, shell
and tests, not the V1 scope:

- [x] **Phase 1 — shared visual foundation and shell** (`0f7ec8a`, 2026-12-24):
  the brand token/theme layer, shared shell and components across the staff,
  history and print pages. No API or database change.
- [x] **Phase 2 — responsive role-based service board** (`309150e`, 2026-12-24):
  board hierarchy, role view, status tabs and single-column phone lanes three
  columns on desktop, plus `scripts/test-board.js` and its `npm test` entry.
- [x] **Phase 3 — responsive new-order composer** (`a3b53ec`, 2026-12-25):
  two-pane desktop composer, review sheet and sticky bar on phones, table grid
  driven by configured tables, plus `scripts/test-composer.js`.
- [x] **Phase 4 — menu management and guest photo mapping** (`e820220`,
  2026-12-25): responsive menu table/cards, availability filters and counts,
  4:3 thumbnails mapped from the built guest menu (`src/menu-images.js`:
  116 demo items, 107 mapped photos, 9 unmatched), manager price/photo actions
  integrated, plus `scripts/test-menu.js`. Supporting commits: `ae1361f` (low
  availability + manager price screen), `da3b490` (manager photo screen),
  `dd45f63` (password reveal and staff menu thumbnails).
- [x] **Phase 5 — history and QR workspace** (two subphases): **5A responsive
  order history** (`5edb340`, 2026-12-25) reflows the history table into record
  cards on phones; **5B twenty-table QR management and A4 printing**
  (`7797ab2`, 2026-12-25) adds the manager Codes workspace (table selection,
  pagination, print selected/all), updates `demo/classic-cafe/config.json` to
  20 tables T1–T20, no rooms, `qr.baseUrl` `https://classic.synctect.com`, and
  adds `scripts/test-qr-workspace.js`.
- [x] **Phase 6 — profile settings, staff accounts and sign-in** (`6861cc6`,
  2026-12-25): profile sheet sections (Profile, Preferences, Security, Staff,
  Access), manager-only staff account reset/unlock rows, labelled sign-in
  fields and shared password reveal, plus `scripts/test-profile.js`.

## Phase 7 progress (2026-12-26)

- [x] **7A — integration audit**: a read-only audit of the combined app against
  `AGENTS.md` and `docs/V1_PLAN.md` confirmed the six visual phases, server-side
  roles, three-state availability, manager price/photo screens and the
  integrated guest site; it identified documentation drift, the backup
  photo/version gap closed in 7B, and the guest-menu/E2E alignment closed in 7C.
- [x] **7B — backup/restore completion** (`e24b756`, 2026-12-26):
  `scripts/backup-data.js` and the backup/restore scripts now include the
  complete `DATA_DIR/menu-photos` and `DATA_DIR/menu-versions` trees (including
  nested files) with `backup-manifest.json` sizes and SHA-256 checksums;
  `restore-check` verifies the manifest, optional trees and `menu.json` photo
  references; `restore-copy` validates checksums/references and restores the
  full set (`orders.db`, `config.json`, `menu.json`, photos, versions, never
  `.session-secret`); `nightly` preserves the optional folders in local and USB
  copies. Tests cover preservation, missing optional folders, refusal of
  checksum-mismatched/incomplete/traversal backups, and refusal of
  `BACKUP_ROOT` inside `DATA_DIR`. `README.md`, `docs/TRIAL.md` and
  `docs/DEPLOY_LINUX.md` updated in the same commit.
- [x] **7C — integrated guest menu and E2E suites** (`3d23161`, 2026-12-26):
  the built guest menu from `public/guest-site/` is served at `/` with
  `GET /api/public/menu`; it validates `?t`/`?table`/`?room` against the
  configured locations from `/api/config`, shows the table/room banner for a
  configured code, shows the unknown-code screen for an unknown or unverifiable
  code, and shows the menu-only note with no cart or send control. The legacy
  guest page stays at `/classic-guest`; `/t/:id` and `/room/:id` remain
  redirects. `scripts/e2e.js` was aligned for the integrated guest site, the
  Classic Café 20-table/116-item fixture and current routes.
- [x] **7D-1 — manager order voiding** (2026-12-26): adds the additive,
  nullable void columns on `ORDERS` (`voided_at`, `voided_by`, `voided_by_name`,
  `void_reason`) with a fresh-schema and existing-order migration check; the
  manager-only `POST /api/orders/:id/void` route requires a trimmed 3–200
  character reason, takes the actor from the session, preserves the order row,
  lines and prices, and writes the void and its `order.voided` audit entry in
  one `BEGIN IMMEDIATE` transaction. Repeated voids and status changes on a
  voided order are refused; voided orders leave the board, stay in history
  marked VOID with the manager name, reason and time, and cannot be printed
  through the receipt Print path. The manager void dialog is available on the
  board and history screens. Broader Slice 4 work remains incomplete.
- **Phase 7A–7C verification on 2026-12-26:** `npm.cmd test` passes **29
  hosting tests and 108 V1 tests** plus the static `test-board`,
  `test-composer`, `test-menu`, `test-qr-workspace` and `test-profile` suites. A
  live `npm.cmd run test:e2e` against a throwaway Classic Café preview on port
  3125 passes **all 497 checks**. No production deployment was made.
- **7D-1 verification on 2026-12-26:** `npm.cmd test` passes with exit code 0
  (**V1 126/126**, **hosting 30/30**). Live E2E passes **Example 512/512** and
  **Classic Café 518/518**. The owner's manual visual verification was completed
  successfully. No production deployment was made.

### Still incomplete after Phase 7

- [ ] **Slice 4 — manager void/edit with required reason and audit-list UI**
  remains incomplete. The append-only `AUDIT_LOG` and many audit events exist,
  and `npm run audit` is a read-only CLI for the last 20 rows. Phase 7D-1
  implemented manager order voiding, voided-order history display and the
  `order.voided` audit entry; order editing, adding items to an open order, and
  the manager audit-list UI (Audit History) are still not implemented.
- [ ] **Slice 5 — owner summary and manager expenses** not implemented. The
  owner remains read-only with the "arrives in Slice 5" placeholder; there is
  no summary route/tab, no `EXPENSES` table/route/form and no "Sales minus
  recorded expenses" figure.
- [ ] Adding items to an open order is not implemented (part of Slice 4 edit
  scope).
- Outstanding real-phone checks and production/deployment checks remain; see
  **Before go-live** below. Nothing is deployed.

## Before go-live

The owner checklist before the café uses this app. Every line must be true.

- [ ] Remove the imported showcase/demo staff accounts from `STAFF`.
- [ ] Create real per-person accounts with `scripts/add-staff.js`.
- [ ] Remove the demo hint from the login screen (1B removed it; confirm it is gone).
- [ ] Set the venue config to tables only — no rooms.
- [ ] Confirm `service.customerOrdering` is `false`.
- [ ] Approve the Amharic, Afaan Oromo and Somali wording for **Completed**. Until
      then all four language slots carry the English word in `staff.delivered`,
      `staff.markDelivered`, `staff.deliveredAt`,
      `staff.historyFilterDelivered`, `staff.summaryDelivered` and the history
      wording.
- [ ] Confirm the app is not reachable from the internet or the café network while
      it has demo or showcase accounts, or while `service.customerOrdering` is on.
- [ ] Confirm staff devices use the private staff Wi-Fi, never the customer Wi-Fi
      (passwords cross plain HTTP on the local network).
- [ ] Confirm any free or foreign server holds fake data only, until the owner
      decides otherwise.
- [ ] Confirm the app stays portable: every server and venue setting comes from
      environment variables or config (`PORT`, `HOST`, `DATA_DIR`), with no code
      that only works on one host. The café start script sets `HOST=0.0.0.0`
      explicitly.
- [ ] Confirm the restore test has passed.
- [ ] Confirm `npm run nightly` prints `Local: PASS` and `USB: copied`, and that
      the Task Scheduler missed-run setting is on.
- [ ] Confirm a `restore-copy` rehearsal prints matching order and account
      counts.
- [ ] Confirm backups and the USB drive stay private: password hashes and venue
      config are inside, so they are never emailed or put on shared storage.
- [ ] Disable demo mode and reset features on the café install (reset-demo requires DEMO_MODE=1 and --yes, no reset HTTP endpoint; off by default).
- [ ] Owner real-phone check of Slice 2 (composer, receipt) and Slice 3 (kitchen
      flow, three-state availability on staff and guest menus).
- [ ] Real-phone check of the six visual phases: board, composer, menu
      management (manager price/photo screens), history, Codes/QR workspace and
      profile/staff-account sheets.
- [ ] Real-phone check of the integrated guest menu at `/?t=<id>`: configured
      table banner, menu-only note with no cart or send button, Running low /
      Finished today badges, and the unknown-code screen for a bad code.
- [ ] Real A4 print and phone scan check of the 20 table cards against the
      published site address.
- [ ] Confirm no production deployment has occurred and the app is not exposed
      until the Before-go-live conditions, the real-phone checks and the
      deployment decision are satisfied.

## Notes

- Slice 1 approved by the owner on 2026-11-15; 1A and 1B are committed.
- 1B moved accounts into the `STAFF` table. An existing `config.json` staff list
  is imported once on boot, count only, and the file is never rewritten. The
  committed example now carries venue data only and includes the four previously
  missing `copy.staff` keys.
- Login reads the database on every request, so a deleted account loses its
  session on the next click and a role change applies without a restart.
- `data/config.json`, `data/orders.db*` and `data/.session-secret` were checked
  against `.gitignore` and `git ls-files`; none is tracked.
- Open decisions are listed in `docs/V1_PLAN.md` §3 and must be confirmed before
  Slice 1.
- Do not mark a slice complete because code compiles. The test and the phone check
  are both required.
- 1C (committed on 2026-11-16): per-account `temp_password_expires_at`,
  `failed_window_start` and `session_generation` columns on `STAFF`; CSPRNG
  12-character temporary passwords (no look-alikes, 7-day expiry, fail closed);
  5 failures in 15 minutes lock the account for 15 minutes; password change or
  reset ends every other session via session generation; manager reset/unlock is
  server-restricted to waiter and kitchen accounts; owner may only change their
  own password; every change/reset/unlock is audited with no secrets. add-staff
  and set-password.js store only hashes and never print secrets.
- Slice 1 marked done on 2026-11-19: `npm.cmd test` passed, the preview e2e
  passed, and the owner finished the manual hand checks. Slice 2 started the same
  day; 2A is committed and Slice 2 stays unticked until its phone check passes.
- 2C also adds `npm run audit` (`scripts/show-audit.js`): read-only, the last 20
  `AUDIT_LOG` rows with time, actor name, role, action and subject. It never
  selects or prints the before/after detail and writes no row or file content
  (SQLite may refresh its own `-shm` memory map of a running WAL database).
- The demo pack adds one recorded change to a check: `lint-data.js --pack`
  skips the unreferenced-photo sweep for a demo pack only. `npm test`'s own lint
  run still uses the default and is unchanged; `scripts/test-v1.js` proves that
  default run still reports the same pack's unreferenced files.
