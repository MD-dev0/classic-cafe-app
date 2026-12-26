# Classic Café — Feature Inventory

**Baseline:** commit `3d23161` ("integrated guest menu and E2E remediation"), branch `v1-staff-ops`.
**Method:** read `AGENTS.md`, `docs/V1_PLAN.md`, `PROGRESS.md`, the server/API/database code, the staff, receipt, history, print and guest screens, the built `public/guest-site/` menu, and the test source. Verification run during this alignment pass on 2026-12-26: `npm.cmd test` passes **29 hosting tests and 108 V1 tests**, plus the static `test-board`, `test-composer`, `test-menu`, `test-qr-workspace` and `test-profile` suites; a live `npm.cmd run test:e2e` against a throwaway Classic Café preview on port 3125 passes **all 497 checks**. No production deployment was made.

“Exists” means the feature is present in the product and enforced by the server, not merely planned in a document.

**Current Classic Café configuration facts (verified in this repository):**

- `demo/classic-cafe/config.json` has **20 tables** (`T1`–`T20`, labels `Table 1`–`Table 20`), **0 rooms**, ticket prefix `CC`, English-only menu languages (`am`, `af`, `so` hidden), and `qr.baseUrl` `https://classic.synctect.com`.
- `demo/classic-cafe/menu.json` has **116 menu items in 17 sections**.
- The built guest menu `public/guest-site/menu-data.js` has photos for **107 of the 116** Classic Café items. `src/menu-images.js` maps those into the staff menu (`image_url`) and reports **9 unmatched** items: Noodles Combo, Ambo Mineral Water, Novida Schweppes, Peanut Tea, Pizza Box, Burger Box, Medium Box, Hot Cup, Juice Cup. All nine remain on the neutral placeholder.
- The shipped `data/menu.json` currently has **22 items in 6 categories**, with 22 referenced photographs (44 WebP files: card + large pair per dish).

| # | Item | Exists | Short answer |
|---|---|---|---|
| 1 | Item availability: available / low / finished, and refusal of finished items | **yes** | `MENU_ITEMS.stock_state` stores `available`, `low` or `finished`. Low is a warning and remains orderable; finished is refused by the server with `SOLD_OUT`. Staff have a three-state control and guests see Running low / Finished today badges. |
| 2 | Payment method on orders and paid / unpaid | **no — outside V1** | No order payment fields, routes or controls. Payment work is a draft V1.5 proposal only; the separate local `payment-check` prototype is not connected to `orders.db`. |
| 3 | Shift close with counted cash and difference | **no — outside V1** | No shift table, route, screen or test. Shift close is not part of approved V1 scope or the V1.5 draft. |
| 4 | Void, cancel and edit with a reason, append-only | **no** | Slice 4 is not implemented: no void/edit route, columns, controls or reason dialog. The append-only `AUDIT_LOG` foundation and other audit events exist. |
| 5 | Adding items to an open order | **no** | Orders can only be created; there is no add-line or edit-order route. New lines at current prices are part of the unimplemented Slice 4 edit scope. |
| 6 | Owner summary and expenses, view-only owner | **partly** | The owner is read-only and server-enforced, but the summary is still the "arrives in Slice 5" placeholder and expenses do not exist. |
| 7 | Manager price editing: API and screen | **yes** | Manager-only API and manager Menu-tab price dialog both exist and are tested. |
| 8 | Manager photo replacement: API and screen | **yes** | Manager-only API and manager Menu-tab photo dialog (center-crop, WebP pair under 120 KB, preview, replace, remove) both exist and are tested. |
| 9 | Guest menu table banner from `?t=` | **yes** | The integrated guest menu at `/` validates `?t`/`?table`/`?room` against configured locations and shows the configured table/room label; unknown or unverifiable codes show the unknown-code screen. |
| 10 | Finished-today and running-low labels on the guest menu | **yes** | The integrated guest menu at `/` renders Running low and Finished today stock badges from `/api/public/menu`; the legacy `/classic-guest` page carries the same three states. |
| 11 | Exact commands for nightly backup and restore-copy | **yes** | Both commands are implemented, documented and tested, including complete `menu-photos` and `menu-versions` preservation and manifest checksums. |

---

## 1. Item availability — available / low / finished, and refusal of finished items

**Exists: yes.**

What is there:

- `src/db.js` stores `MENU_ITEMS.stock_state` with a `CHECK` constraint allowing only `available`, `low`, `finished`. The migration adds the column and maps existing `sold_out = 1` rows to `finished`; older rows marked low keep their state. `sold_out` is kept in sync only as a compatibility mirror (1 for finished, 0 for available/low) and is no longer the authority.
- `src/api.js` exposes `POST /api/menu/items/:id/availability` for kitchen and manager with `{ state: 'available' | 'low' | 'finished' }`. The old `POST /api/menu/items/:id/sold-out` route remains as a compatibility wrapper mapping `true → finished`, `false → available`. Every actual change writes `menu.availability_changed` with actor, role, time, and old/new state in the same transaction.
- `GET /api/menu/stock` returns `stockState`, plus the compatibility flags. `GET /api/public/menu` returns `stock` (`available` / `low` / `finished`) to the integrated guest menu.
- The staff Menu tab in `public/assets/js/staff.js` renders a three-state `<select>` per dish (`Available`, `Running low`, `Finished`) and availability filters/counts. Kitchen and manager may change state; waiter may read stock but not change it; owner is refused.
- `public/guest-site/app.js` (served at `/`) renders `.stock-badge.stock-low` "Running low" and `.stock-badge.stock-finished` "Finished today" from the public menu feed. The legacy `public/assets/js/guest.js` (`/classic-guest`) also renders both labels.
- A staff order containing a finished dish is refused by the server with `409 SOLD_OUT`; a low dish remains orderable.

Tests that prove the parts that exist:

- `scripts/test-v1.js` — **“a dish is available, low or finished; low is orderable and finished is refused”**.
- `scripts/test-v1.js` — **“every availability change is audited with who, when, old and new state”**.
- `scripts/test-v1.js` — **“the staff and guest screens carry the three states and the running-low label”**.
- `scripts/test-v1.js` — **“an older MENU_ITEMS table gains stock_state and keeps sold-out and low rows”**.
- `scripts/test-v1.js` — **“a waiter may read stock but only kitchen and manager may change it”**.
- `scripts/e2e.js` — the live availability checks including **“stock states render the Running low and Finished today badges”**, the integrated feed state checks, and **“a dish can be marked running low”**.

What is missing:

- A real-browser DOM check on a phone remains an outstanding manual/real-device check; the automated suites use lifted functions, markup and live HTTP, not a browser DOM. No V1 feature gap remains in the three-state model.

---

## 2. Payment method on orders and paid / unpaid — outside V1

**Exists: no — outside V1.**

What is there: nothing in the staff app.

- `src/db.js`’s `ORDERS` table has no payment-method, paid, unpaid, or paid-at column.
- `src/api.js` has no payment, mark-paid, or payment-method route.
- `public/staff.html` and `public/assets/js/staff.js` have no payment-method selector and no paid/unpaid badge.
- The receipt view in `src/api.js` (`receiptView`) carries no payment status.

Tests: none.

What is missing: the whole feature — payment method list, order-level paid/unpaid state, who marked it paid and when, server routes, UI, receipt line, sales handling, and audit entries.

Scope note: **payment method and paid/unpaid state are not part of approved V1 scope.** `docs/V1_PLAN.md` §10 lists payments as out of scope for V1. `docs/V1_5_PLAN.md` is a draft Payment Desk proposal waiting for owner answers; no V1.5 code has been written. The separate prototype under `classic-cafe/payment-check` has a staff method dropdown and payment result statuses, but it is a stand-alone local app with its own `payment.db`; it does not read or update this app’s `orders.db`.

---

## 3. Shift close with counted cash and difference — outside V1

**Exists: no — outside V1.**

What is there: nothing.

- No `SHIFTS` or `SHIFT_CLOSE` table in `src/db.js`.
- No shift route in `src/api.js`.
- No shift screen or control in `public/staff.html` or `public/assets/js/staff.js`.
- The history day summary counts completed orders and average fulfilment time only; it has no cash figures.

Tests: none.

What is missing: opening/closing a shift, opening float, cash sales total, counted cash entry, expected-versus-counted difference, manager/owner sign-off, time stamps, audit entry, and a printable or on-screen close report.

Scope note: **shift close with counted cash and difference is outside V1.** It is not in the approved V1 scope, `docs/V1_PLAN.md` §10, or the V1.5 Payment Desk draft.

---

## 4. Void, cancel and edit with a reason, append-only

**Exists: no.**

What is there:

- The append-only foundation does exist: `AUDIT_LOG` and its UPDATE/DELETE-blocking triggers in `src/db.js`.
- `scripts/test-v1.js` — **“the audit table refuses updates and deletes at the database level”** proves that foundation.
- Existing audit events already recorded include login success/failure, password changes/resets/unlocks, staff order created, receipt printed/reprinted, status transitions, availability changes, price changes and photo changes.
- There is no order void/cancel/edit route. Relative to orders, `src/api.js` has `GET /api/orders/:id`, `POST /api/orders/:id/print`, `POST /api/orders/:id/status`, and `POST /api/staff/orders`; there is no order `DELETE` or order `PATCH`.
- `ORDERS` has no `voided_at`, `voided_by`, `voided_by_name`, or `void_reason` columns.
- `public/assets/js/staff.js` has no void, cancel, or edit control, and no reason dialog.
- The reason rules (3–200 characters, before/after audit values, actor from the session) are only in `docs/V1_PLAN.md` D4/§8; they are not implemented.

Tests: only the append-only audit and existing event checks. No void/cancel/edit test exists.

What is missing: manager-only void and edit routes, required reason, session-derived actor, before/after audit detail, voided history rows, exclusion from the board and sales, the related screens, and adding items to an open order during an edit.

---

## 5. Adding items to an open order

**Exists: no.**

What is there:

- `POST /api/staff/orders` always creates a **new** order through `src/api.js`; the composer in `public/assets/js/staff.js` builds a new cart and sends it.
- No route appends lines to, or changes quantities on, an existing order. `PATCH /api/menu/items/:id` is menu editing, not order editing.
- No screen action opens an existing order for adding dishes.

Tests: none.

What is missing: an edit/add-lines endpoint for an open order, the rule that existing line prices stay as saved while new lines use the current menu price, before/after audit, and a staff screen to add dishes to an open table. This belongs to the unimplemented Slice 4.

---

## 6. Owner summary and expenses, view-only owner

**Exists: partly.**

The view-only owner part exists:

- `src/api.js` enforces roles on every protected route; the owner is denied writes.
- `public/assets/js/staff.js` gives the owner no tabs and paints the “Owner summary” placeholder (`paintSummary`); `public/staff.html` has `#panel-summary`.
- `scripts/test-v1.js` — **“the owner may change their own password and nothing else”**.
- `scripts/test-v1.js` — **“the owner cannot read the board, history or QR routes either”**.

The summary and expenses do not exist:

- There is no `EXPENSES` table in `src/db.js`.
- There is no `GET /api/summary` or expense route in `src/api.js`.
- There is no Summary tab with orders today, sales today, “N orders still open”, top dishes today/week, expenses today, or “Sales minus recorded expenses”.
- The owner placeholder explicitly says those figures “arrive in Slice 5”.

Tests: the owner write refusals are tested; no summary or expense test exists.

What is missing: the summary API and UI, the add-only expense table and form, manager stamping of expenses, expense audit rows, and the “Sales minus recorded expenses” line.

---

## 7. Manager price editing: API and screen

**Exists: yes.**

API — yes:

- `src/api.js` — `PATCH /api/menu/items/:id`, manager-only, validates a whole-birr price from 1 to 100000, writes `DATA_DIR/menu.json`, updates `MENU_ITEMS` in the same save, snapshots the old menu under `DATA_DIR/menu-versions`, and audits `menu.price_changed` with before/after values.
- Historical orders keep their saved `ORDER_ITEMS.unit_price`, so a later menu price change does not rewrite old totals.

Screen — yes:

- `public/staff.html` and `public/assets/js/staff.js` show the Menu tab with a manager-only **Change price** action per dish (`PRICE_TEXT`, `canEditPrices`, `priceDialog`). The dialog is grouped by category, shows whole birr without thousands commas, validates 1–100000, shows old/new price and a confirm step, and saves through the existing PATCH route.
- Kitchen, waiter and owner get no price controls; the screen gate is manager-only and the server independently enforces the same role rule.

Tests:

- `scripts/test-v1.js` — **“menu editing is manager-only and refuses every other role”**.
- `scripts/test-v1.js` — **“menu price editing is whole birr from 1 to 100000 and old orders keep their saved price”**.
- `scripts/test-v1.js` — **“price and photo survive a restart, and a hand-restored version returns the old price”**.
- `scripts/test-v1.js` — **“the manager price screen is manager-only, grouped by category and shows whole birr without commas”**.
- `scripts/test-menu.js` — fresh Classic Café preview checks manager price save and role refusals.

What is missing: no V1 feature gap. A real-phone check of the manager screen remains on the Before-go-live checklist.

---

## 8. Manager photo replacement: API and screen

**Exists: yes.**

API — yes:

- The same manager-only `PATCH /api/menu/items/:id` route accepts a photo payload of a 480×360 card WebP and a 1024×768 large WebP, each at most 120 KB, validated in `src/menu-photos.js`. It writes the pair under `DATA_DIR/menu-photos` with server-generated versioned names (`menu-<id>-v<...>.webp` and `...-lg.webp`), serves them from `/menu-photo/<name>`, snapshots the old menu under `DATA_DIR/menu-versions`, and audits `menu.photo_changed` with before/after paths. Passing `photo: null` removes the photo. Client filenames are ignored.

Screen — yes:

- `public/assets/js/menu-photo.js` center-crops to 4:3, encodes the exact 480×360 and 1024×768 WebP canvases, lowers quality to stay under 120 KB, and sends strict base64.
- The manager Menu tab has **Change photo** / **Add photo** per dish (`PHOTO_TEXT`, `canEditPhotos`, `photoDialog`); the dialog previews the exact center crop, saves or replaces the photo, and offers a confirmed **Remove photo**. After removal the item refreshes through `GET /api/menu/stock`, so a mapped guest photograph or neutral placeholder returns.
- Kitchen, waiter and owner get no photo controls; the server enforces manager-only separately.

Tests:

- `scripts/test-v1.js` — **“menu photo editing validates both sizes, ignores client names and serves safely”**.
- `scripts/test-v1.js` — **“price and photo survive a restart, and a hand-restored version returns the old price”**.
- `scripts/test-v1.js` — **“menu editing refuses a DATA_DIR that is unset or inside the repository”**.
- `scripts/test-v1.js` — **“the photo encoder center-crops 4:3, fits the 120 KB ceiling and matches the server contract”**.
- `scripts/test-v1.js` — **“the photo encoder lowers quality under the ceiling and refuses wrong type, size or oversized frames”**.
- `scripts/test-v1.js` — **“the manager photo screen is manager-only, previews the exact center crop and sends strict WebP”**.
- `scripts/test-menu.js` — **“manager can upload a WebP photo pair under DATA_DIR”**, **“a manager-uploaded photo wins over the guest photo mapping”**, **“manager can remove a photo and the demo mapping returns as the guest fallback”**, and the photo-removal refresh checks.

What is missing: no V1 feature gap. Uploaded photos and menu versions are included in backups since Phase 7B; a real-phone check of the manager photo workflow remains on the Before-go-live checklist.

---

## 9. Guest menu table banner from `?t=`

**Exists: yes.**

What is there:

- `server.js` serves the integrated built guest menu from `public/guest-site/` at `/` (and `/index.html`); the old guest page stays reachable at `/classic-guest`.
- `server.js` keeps `/t/:id` and `/room/:id` as redirects to `/?t=<id>` / `/?room=<id>` for old cards.
- `public/guest-site/app.js` reads `?t`, `?table` or `?room`, fetches `/api/config`, and matches the code case-insensitively against the configured tables/rooms. A valid code shows `You are at <label>` in `#tableBanner`; a missing code leaves the menu normal with no banner; an unknown code or unavailable config shows the hidden `#unknownCode` screen instead of inventing a banner.
- `public/assets/js/qr-links.js` builds the public card URL as `BASE/?t=ID`. The demo pack uses `https://classic.synctect.com`, so e.g. T6 prints `https://classic.synctect.com/?t=T6`.
- The legacy `/classic-guest` page uses `public/assets/js/guest.js` (`parseLocation`/`paintChrome`) for its own table/room banner.
- `public/assets/js/staff.js` Phase 5B adds the manager-only Codes tab workspace for selecting/paginating/printing the 20 table cards (6 cards per A4 page, 4 pages).

Tests:

- `scripts/test-v1.js` — **“a printed card encodes the public query form, not the staff /t/ route”**.
- `scripts/test-v1.js` — **“both QR sheets build the same public URL and print six cards on A4”**.
- `scripts/test-v1.js` — **“old /t/:id and /room/:id cards still redirect to the guest query form”**.
- `scripts/test-v1.js` — **“verify-qr decodes every table card to the exact public URL”**.
- `scripts/test-qr-workspace.js` — 20-table selection, four A4 pages (6+6+6+2), exact destinations and `/qr.svg` checks.
- `scripts/e2e.js` — **“the integrated guest menu validates codes against /api/config locations”**, **“an unknown table code T999 is rejected”**, **“an unknown room code is rejected”**, the malformed/unknown-code screen checks, **“GET /t/T7 redirects”**, and **“every one of the 20 configured locations: /t/<id> and /room/<id> redirect correctly”**.
- Legacy page checks remain for the `?t=` banner and header wording.

What is missing: a real-browser DOM test of the banner/unknown-code screen on a phone (the current e2e suite lifts functions into a VM and checks markup plus live HTTP, not a real browser).

---

## 10. Finished-today and running-low labels on the guest menu

**Exists: yes.**

What is there:

- `src/api.js` `GET /api/public/menu` returns each item’s `stock` as `available`, `low` or `finished` from `MENU_ITEMS.stock_state` (and the file `available` flag).
- `public/guest-site/app.js` renders `.stock-badge.stock-low` with “Running low” and `.stock-badge.stock-finished` with “Finished today”; CSS styles both badges and dims finished dishes.
- `public/assets/js/guest.js` (`/classic-guest`) renders `stockBadge(item)` with the “Finished today” copy from the venue language tree and the English-only `Running low` label.
- The staff Menu tab three-state select is the way to set both states; kitchen and manager only.

Tests:

- `scripts/test-v1.js` — **“a dish is available, low or finished; low is orderable and finished is refused”** proves the server side.
- `scripts/test-v1.js` — **“the staff and guest screens carry the three states and the running-low label”**.
- `scripts/e2e.js` — **“stock states render the Running low and Finished today badges”** and the CSS presence checks.
- `scripts/e2e.js` — **“a dish can be marked running low”**, **“the integrated guest feed exposes the low stock state”**, and **“the integrated guest feed marks it finished today”**.
- `scripts/e2e.js` — the legacy guest API/order-sheet checks remain.

What is missing: a direct automated real-browser DOM test of the badges on the guest page; this is recorded as an outstanding real-device check. No V1 feature gap remains.

---

## 11. Exact commands for nightly backup and restore-copy

**Exists: yes.**

Implemented in `scripts/nightly.js`, `scripts/backup.js`, `scripts/backup-data.js`, `scripts/restore-check.js` and `scripts/restore-copy.js`, wired in `package.json` as `backup`, `restore-check`, `nightly` and `restore-copy`.

### Nightly backup

From CMD on the café PC, as documented in `docs/TRIAL.md` §9.3:

```cmd
cd /d C:\classic-cafe-app
set DATA_DIR=C:\ClassicCafeTrial
set BACKUP_ROOT=C:\ClassicCafeBackups
set BACKUP_COPY_DIR=E:\ClassicCafeBackupCopy
npm.cmd run nightly
```

`BACKUP_ROOT` is required and must be outside the repository and outside `DATA_DIR`. `BACKUP_COPY_DIR` is optional; without it the result is `USB: not set`. The backup contains `orders.db`, `config.json`, `menu.json`, `backup-manifest.json` (sizes and SHA-256), and the complete `menu-photos` and `menu-versions` folders when present (nested files included); `.session-secret` is never copied. `restore-check` runs against the exact new folder, verifying manifest checksums, optional trees and `menu.json` photo references; only after it passes does retention keep the newest 14 marked nightly folders. Exit codes: `0` PASS, `1` FAIL, `2` local PASS with USB failure.

### Restore-copy rehearsal

From `docs/TRIAL.md` §9.5:

```cmd
cd /d C:\classic-cafe-app
set DATA_DIR=C:\ClassicCafeTrial
set BACKUP_ROOT=C:\ClassicCafeBackups
npm.cmd run restore-copy -- "C:\ClassicCafeBackups\data-backup-20261125-233000-nightly" "C:\ClassicCafeRestoreRehearsal-20261125"
```

Replace the backup folder and the new empty rehearsal folder with the real names. The target must be new/empty, outside the repository and outside `DATA_DIR`. The command validates manifest checksums and photo references before creating the target, copies the complete dataset including nested photo and version trees, never `.session-secret`, verifies copied checksums and photo references, runs `PRAGMA integrity_check`, and prints order and account counts.

Tests:

- `scripts/test-v1.js` — **“nightly takes a backup, passes the restore check and copies it to USB”**.
- `scripts/test-v1.js` — **“restore-copy restores an identical separate copy and prints the counts”**.
- `scripts/test-v1.js` — **“restore-copy refuses every unsafe target and never touches live data”**.
- `scripts/test-v1.js` — **“backup preserves database, config, menu, menu photos and menu versions with checksums”**.
- `scripts/test-v1.js` — **“restore-copy restores the complete dataset and menu photo references resolve”**.
- `scripts/test-v1.js` — **“backup and restore tolerate missing optional photo and version directories”**.
- `scripts/test-v1.js` — **“backup refuses a BACKUP_ROOT inside the live DATA_DIR”**.
- `scripts/test-v1.js` — **“nightly preserves menu photos and menu versions in local and USB copies”**.
- `scripts/test-v1.js` — **“restore-check and restore-copy reject incomplete or invalid backups”**.

What is missing: the café-PC Task Scheduler run and a real-data restore rehearsal are documented as **unverified** in `docs/TRIAL.md`; that is an operational check, not missing code.

---

## Implemented and verified

- Per-person staff accounts with `waiter` / `kitchen` / `manager` / `owner` roles, server-enforced on every protected route; owner read-only; password change, manager reset, unlock, 7-day temporary passwords and 5-attempt 15-minute lockout.
- Customer ordering off and fail-closed: `service.customerOrdering` is on only for literal `true`; `POST /api/orders` returns `403 CUSTOMER_ORDERING_OFF`; the integrated guest menu at `/` (and legacy `/classic-guest`) has no cart/send control and shows the menu-only note.
- Staff table/takeaway order composer, server price snapshots, receipt page with recorded print/reprint audit, `order.created` audit, staff stamps and role checks.
- Strict kitchen flow New → Preparing → Ready → Completed with role-based transitions, allowedMoves from the server, manager-only audited back-step, and Completed wording.
- Three-state item availability (`available` / `low` / `finished`), staff three-state control, server refusal of finished dishes, guest badges, and audit with before/after state.
- Manager price and photo editing APIs and manager Menu-tab screens (price dialog; center-crop WebP pair, preview, upload, remove; audit and menu versions).
- Six completed visual phases: shared visual foundation, responsive role-based board, responsive composer, menu management with guest photo mapping, responsive history, 20-table QR management/A4 printing, and profile/settings/staff accounts/sign-in (Phase 5 split 5A/5B).
- Actual Classic Café pack: 20 tables (`T1`–`T20`), 0 rooms, `qr.baseUrl` `https://classic.synctect.com`; 116 menu items in 17 sections; 107 mapped guest photos and 9 unmatched.
- Integrated guest menu at `/` via `public/guest-site/` and `/api/public/menu`; configured `?t=`/`?room=` validation, unknown-code screen, and legacy `/classic-guest` with `/t/:id`/`/room/:id` redirects.
- Backup, nightly backup, restore-check and restore-copy including complete `menu-photos` and `menu-versions`, manifest SHA-256, retention and optional USB copy; read-only `npm run audit` CLI for the last 20 audit rows.
- Automated gates: `npm.cmd test` passes 29 hosting tests + 108 V1 tests plus static suites; live `npm.cmd run test:e2e` passes 497 checks against a throwaway Classic Café preview on port 3125. No production deployment.

## Still missing or incomplete in V1

1. **Void, cancel and edit with a required reason** — Slice 4 is not implemented; no order void/edit route, columns, controls, reason dialog or before/after audit entries for void/edit. Only the append-only audit foundation and other events exist.
2. **Manager audit-list UI** — Slice 4's manager-only audit list in the History tab is not implemented; only the read-only `npm run audit` CLI exists.
3. **Adding items to an open order** — no add-line/edit-order path or screen (part of Slice 4 edit scope).
4. **Owner summary** — Slice 5 is not implemented; the owner only has the read-only placeholder and role enforcement. No orders today, sales today, open count, top dishes today/week, or sales-minus-expenses figures.
5. **Manager daily expenses** — no `EXPENSES` table, route, form, audit rows or “Sales minus recorded expenses” line.
6. **Real-browser automated coverage** for the guest banner, unknown-code screen and guest availability badges — suites currently use lifted functions, markup and live HTTP; real-phone checks are outstanding.
7. **Café PC operational/production checks** — real phone checks, Task Scheduler install/run, real-data restore rehearsal, physical A4 print/scan and production deployment remain unverified; nothing is deployed.

## Outside V1

- **Payment method on orders and paid/unpaid state** — outside approved V1 scope; V1.5 Payment Desk is a draft only, and the separate `payment-check` prototype is not integrated with `orders.db`.
- **Shift close with counted cash and difference** — outside V1 scope and not part of the V1.5 draft.
- Online payments, card integration, refunds, delivery, tips, loyalty, supplier purchasing, stock counts, multi-venue and hardware printers remain out of V1 scope as recorded in `docs/V1_PLAN.md` §10.
