# Classic Café — Feature Inventory

**Baseline:** commit `f2af62d` (tag `baseline-2026-12-13`), branch `v1-staff-ops`.
**Method:** read `AGENTS.md`, `docs/V1_PLAN.md`, `PROGRESS.md`, the server/API/database code, the staff and guest screens, and the test source. No files were changed except this one. Tests were not run during this read-only pass.

“Exists” means the feature is present in the product and enforced by the server, not merely planned in a document.

| # | Item | Exists | Short answer |
|---|---|---|---|
| 1 | Item availability: available / low / finished, and refusal of finished items | **partly** | Available and finished exist as a binary switch; there is no low state. Finished dishes are refused by the server. |
| 2 | Payment method on orders and paid / unpaid | **no** | No order payment fields, routes, or controls. A separate local `payment-check` prototype has a method and status, but it is not linked to these orders. |
| 3 | Shift close with counted cash and difference | **no** | No shift table, route, screen, or test. |
| 4 | Void, cancel and edit with a reason, append-only | **no** | None of the three operations exists. The audit log itself is append-only. |
| 5 | Adding items to an open order | **no** | Orders can only be created; there is no add-line or edit-order route. |
| 6 | Owner summary and expenses, view-only owner | **partly** | The owner is read-only, but the summary is a placeholder and expenses do not exist. |
| 7 | Manager price editing: API and screen | **partly** | API exists and is tested; there is no manager screen for it. |
| 8 | Manager photo replacement: API and screen | **partly** | API exists and is tested; there is no manager screen for it. |
| 9 | Guest menu table banner from `?t=` | **yes** | The guest welcome header shows the configured table/room from the query string. |
| 10 | Finished-today and running-low labels on the guest menu | **partly** | “Finished today” is shown; “running low” does not exist. |
| 11 | Exact commands for nightly backup and restore-copy | **yes** | Both commands are implemented and documented. |

---

## 1. Item availability — available / low / finished, and refusal of finished items

**Exists: partly.**

What is there:

- `src/db.js` stores `MENU_ITEMS.available` and `MENU_ITEMS.sold_out` as two booleans. There is no `stock_state` column and no `low` value.
- `src/api.js` exposes `GET /api/menu/stock` and `POST /api/menu/items/:id/sold-out`. The old sold-out route is still the only availability write.
- The staff Menu tab in `public/assets/js/staff.js` (`menuRow`, `markSoldOut`) draws one binary sold-out switch per dish. It has no low/finished choice.
- The guest menu in `public/assets/js/guest.js` renders the `guest.soldOut` tag when a dish is unavailable; the English copy is “Finished today” in `data/config.example.json`.
- A staff order containing a finished dish is refused by the server with `409 SOLD_OUT` in `src/api.js`.

Tests that prove the parts that exist:

- `scripts/test-v1.js` — **“an unknown, retired or unavailable dish is refused, and a finished dish is SOLD_OUT”**.
- `scripts/test-v1.js` — **“a waiter may read stock but only kitchen and manager may change it”**.
- `scripts/e2e.js` — **“the guest menu shows it unavailable, so no Add button is drawn for it”** and **“the server refuses a staff order containing it, not only the button”**.

What is missing:

- The `low` state entirely: no database value, API value, copy, staff control, guest badge, or audit action.
- The three-state control described in Slice 3C.
- A direct automated test of the guest “Finished today” badge itself.

---

## 2. Payment method on orders and paid / unpaid

**Exists: no.**

What is there: nothing in the staff app.

- `src/db.js`’s `ORDERS` table has no payment-method, paid, unpaid, or paid-at column.
- `src/api.js` has no payment, mark-paid, or payment-method route.
- `public/staff.html` and `public/assets/js/staff.js` have no payment-method selector and no paid/unpaid badge.
- The receipt view in `src/api.js` (`receiptView`) carries no payment status.

Tests: none.

What is missing: the whole feature — payment method list, order-level paid/unpaid state, who marked it paid and when, server routes, UI, receipt line, sales handling, and audit entries.

Note: the separate prototype under `classic-cafe/payment-check` has a staff “method” dropdown and payment result statuses, but it is a stand-alone local app with its own `payment.db`. It does not read or update the staff app’s `orders.db`, so it does not satisfy “payment method on orders”.

---

## 3. Shift close with counted cash and difference

**Exists: no.**

What is there: nothing.

- No `SHIFTS` or `SHIFT_CLOSE` table in `src/db.js`.
- No shift route in `src/api.js`.
- No shift screen or control in `public/staff.html` or `public/assets/js/staff.js`.
- The history day summary counts completed orders and average fulfilment time only; it has no cash figures.

Tests: none.

What is missing: opening/closing a shift, opening float, cash sales total, counted cash entry, expected-versus-counted difference, manager/owner sign-off, time stamps, audit entry, and a printable or on-screen close report.

---

## 4. Void, cancel and edit with a reason, append-only

**Exists: no.**

What is there:

- The append-only foundation does exist: `AUDIT_LOG` and its UPDATE/DELETE-blocking triggers in `src/db.js`.
- `scripts/test-v1.js` — **“the audit table refuses updates and deletes at the database level”** proves that foundation.
- There is no order void/cancel/edit route. `src/api.js` has `GET /api/orders/:id`, `POST /api/orders/:id/print`, and `POST /api/orders/:id/status` only. There is no `DELETE` or order `PATCH`.
- `ORDERS` has no `voided_at`, `voided_by`, `voided_by_name`, or `void_reason` columns.
- `public/assets/js/staff.js` has no void, cancel, or edit control, and no reason dialog.
- The reason rules (3–200 characters, before/after audit values, actor from the session) are only in `docs/V1_PLAN.md` §8; they are not implemented.

Tests: only the append-only audit test. No void/cancel/edit test exists.

What is missing: manager-only void and edit routes, required reason, session-derived actor, before/after audit detail, voided history rows, exclusion from the board and sales, and the related screens.

---

## 5. Adding items to an open order

**Exists: no.**

What is there:

- `POST /api/staff/orders` always creates a **new** order through `src/api.js`; the composer in `public/assets/js/staff.js` builds a new cart and sends it.
- No route appends lines to, or changes quantities on, an existing order. `PATCH /api/menu/items/:id` is menu editing, not order editing.
- No screen action opens an existing order for adding dishes.

Tests: none.

What is missing: an edit/add-lines endpoint for an open order, the rule that existing line prices stay as saved while new lines use the current menu price, before/after audit, and a staff screen to add dishes to an open table.

---

## 6. Owner summary and expenses, view-only owner

**Exists: partly.**

The view-only owner part exists:

- `src/api.js` enforces roles on every protected route; the owner is denied writes.
- `public/assets/js/staff.js` gives the owner no tabs and paints the “Owner summary” placeholder; `public/staff.html` has `#panel-summary`.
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

**Exists: partly.**

API — yes:

- `src/api.js` — `PATCH /api/menu/items/:id`, manager-only, validates a whole-birr price from 1 to 100000, writes `DATA_DIR/menu.json`, updates `MENU_ITEMS` in the same save, and audits `menu.price_changed` with before/after values.
- Historical orders keep their saved `ORDER_ITEMS.unit_price`, so a later menu price change does not rewrite old totals.

Tests:

- `scripts/test-v1.js` — **“menu editing is manager-only and refuses every other role”**.
- `scripts/test-v1.js` — **“menu price editing is whole birr from 1 to 100000 and old orders keep their saved price”**.
- `scripts/test-v1.js` — **“price and photo survive a restart, and a hand-restored version returns the old price”**.

Screen — no:

- `public/staff.html` and `public/assets/js/staff.js` show the Menu tab with search and sold-out switches only. There is no price field, save button, or manager editor.
- No screen test exists.

What is missing: the manager-facing price editor; the API is currently unreachable from the UI.

---

## 8. Manager photo replacement: API and screen

**Exists: partly.**

API — yes:

- The same `PATCH /api/menu/items/:id` route accepts a photo payload, validates the card and large WebP sizes in `src/menu-photos.js`, writes the pair under `DATA_DIR`, serves them from `/menu-photo/...`, and audits `menu.photo_changed` with before/after paths.
- Passing `photo: null` removes the photo.

Tests:

- `scripts/test-v1.js` — **“menu photo editing validates both sizes, ignores client names and serves safely”**.
- `scripts/test-v1.js` — **“price and photo survive a restart, and a hand-restored version returns the old price”**.
- `scripts/test-v1.js` — **“menu editing refuses a DATA_DIR that is unset or inside the repository”**.

Screen — no:

- There is no upload, replace, preview, or remove control in `public/staff.html` or `public/assets/js/staff.js`.
- No screen test exists.

What is missing: the manager photo screen; the API is currently unreachable from the UI.

---

## 9. Guest menu table banner from `?t=`

**Exists: yes.**

What is there:

- `server.js` keeps `/t/:id` and `/room/:id` as redirects to `/?t=<id>` / `/?room=<id>`.
- `public/assets/js/guest.js` (`parseLocation`) reads `t`, `room`, or `table`, matches it against `data/config.json` locations, and `paintChrome()` writes `whereLabel` and `whereName`.
- `public/index.html` has the welcome header spans `#whereLabel` and `#whereName`.
- `public/assets/js/qr-links.js` builds the public card URL as `BASE/?t=ID`.

Tests:

- `scripts/test-v1.js` — **“a printed card encodes the public query form, not the staff /t/ route”**.
- `scripts/e2e.js` — **“GET /t/T7 redirects”** and **“every one of the 20 scans: /t/<id> and /room/<id> redirect correctly”**.
- `scripts/e2e.js` — **“with a place for the table or room”**, **“the header label is built as the type word then the display number”**, and **“so no guest ever reads ‘Table T7’”**.

What is missing: a real-browser DOM test of the banner. The current e2e suite checks the markup, source logic, and redirects, but does not execute the guest page in a browser.

---

## 10. Finished-today and running-low labels on the guest menu

**Exists: partly.**

Finished today — yes:

- `data/config.example.json` defines `copy.guest.soldOut` with English “Finished today”.
- `public/assets/js/guest.js` renders a `tag--out` badge with `i18n.t('guest.soldOut')` when a dish is unavailable.
- The staff sold-out switch is the only way to set it.

Running low — no:

- There is no `low` state in `MENU_ITEMS`, no low API flag, no “Running low” copy key, and no guest badge.

Tests:

- `scripts/test-v1.js` — **“an unknown, retired or unavailable dish is refused, and a finished dish is SOLD_OUT”** proves the server side.
- `scripts/e2e.js` — **“the guest menu shows it unavailable, so no Add button is drawn for it”** proves the guest API result.
- `scripts/e2e.js` — **“a dish that goes sold out is marked on the order sheet, not quietly dropped”** covers the order sheet, not the menu card badge.

What is missing: the low/running-low state and label, the three-state staff control, and a direct automated test of the guest finished/low badges.

---

## 11. Exact commands for nightly backup and restore-copy

**Exists: yes.**

Implemented in `scripts/nightly.js` and `scripts/restore-copy.js`, wired in `package.json` as `nightly` and `restore-copy`.

### Nightly backup

From CMD on the café PC, as documented in `docs/TRIAL.md` §9.3:

```cmd
cd /d C:\classic-cafe-app
set DATA_DIR=C:\ClassicCafeTrial
set BACKUP_ROOT=C:\ClassicCafeBackups
set BACKUP_COPY_DIR=E:\ClassicCafeBackupCopy
npm.cmd run nightly
```

`BACKUP_ROOT` is required and must be outside the repository and outside `DATA_DIR`. `BACKUP_COPY_DIR` is optional; without it the result is `USB: not set`.

### Restore-copy rehearsal

From `docs/TRIAL.md` §9.5:

```cmd
cd /d C:\classic-cafe-app
set DATA_DIR=C:\ClassicCafeTrial
set BACKUP_ROOT=C:\ClassicCafeBackups
npm.cmd run restore-copy -- "C:\ClassicCafeBackups\data-backup-20261125-233000-nightly" "C:\ClassicCafeRestoreRehearsal-20261125"
```

Replace the backup folder and the new empty rehearsal folder with the real names. The target must be new/empty, outside the repository and outside `DATA_DIR`.

Tests:

- `scripts/test-v1.js` — **“nightly takes a backup, passes the restore check and copies it to USB”**.
- `scripts/test-v1.js` — **“restore-copy restores an identical separate copy and prints the counts”**.
- `scripts/test-v1.js` — **“restore-copy refuses every unsafe target and never touches live data”**.

What is missing: the café-PC Task Scheduler run and a real-data restore rehearsal are documented as **unverified** in `docs/TRIAL.md`; that is an operational check, not missing code.

---

## What the café asked for that is still missing

1. **Payment method on orders and paid/unpaid state** — not in the staff app; the separate `payment-check` prototype is not integrated with `orders.db`.
2. **Shift close with counted cash and difference** — no table, route, screen, or test.
3. **Void, cancel and edit with a required reason** — Slice 4 is not implemented; only the append-only audit foundation exists.
4. **Adding items to an open order** — no add-line/edit-order path or screen.
5. **Owner summary and expenses** — Slice 5 is not implemented; the owner only has a placeholder and read-only enforcement.
6. **Low / running-low availability** — Slice 3C is not implemented; availability is still a binary sold-out switch.
7. **Manager screens for price and photo editing** — the APIs exist, but there is no UI to use them.
8. **Automated browser coverage for the table banner and guest availability badges** — the features exist, but the e2e suite checks source/markup rather than a live browser DOM.
