# Classic Café — V1 Plan

Status: **Slice 1 done; Slice 2 code complete and awaiting the owner's phone
check; Slice 3A/3B/3C code complete and tested, Slice 3 awaiting the owner's
phone check; Slice 4 not implemented; Slice 5 nightly backup implemented,
owner summary and expenses not implemented.** Visual phases 1–6, manager
price/photo screens, and Phase 7 alignment are recorded in `PROGRESS.md`.
Nothing is deployed.
Branch: `v1-staff-ops`.
Companion files: `AGENTS.md` (rules) and `PROGRESS.md` (checklist).

V1 is deliberately split into five slices. Each slice is target-sized at about two
hours and is split into smaller steps where needed. A slice is done only when its
test passes and the owner has completed the manual phone check.

---

## 1. Why this order

The existing app lets a **guest** create an order through the QR menu. Classic Café
must not allow that. But the safest order is:

1. Give staff their own accounts and permissions.
2. Give staff a way to create orders and print a receipt.
3. Only then switch customer ordering off.

If customer ordering were switched off first, there would be no working way to
create an order while the rest of V1 is built, and the end-to-end tests would have
no order fixtures. For that reason the live customer-ordering switch lands in
Slice 3, together with the kitchen and availability work. The final V1 state has
customer ordering off. Nothing is deployed before V1 is done.

The existing status value `delivered` will stay in the database for V1, but every
staff-facing label becomes **Completed** in Slice 3B. Until then the board and
history say Delivered and the receipt prints no status. This avoids rewriting the
history and delivery-time logic that already works. If the owner later wants the
database value renamed, that is a separate migration.

---

## 2. Current foundation (what we build on, not replace)

- Login and scrypt password hashing already exist in `src/auth.js`.
- Staff accounts live in `data/config.json` today, but roles are free text and
  every signed-in account can use every staff route. Slice 1 moves them into the
  database (see D10), because passwords now change while the server is running.
- Guest ordering already exists: `POST /api/orders` in `src/api.js`.
- Order numbering, price snapshots, statuses, history, and WAL backups already
  exist in `src/db.js`.
- The staff board already has Orders, Menu, History, and Codes tabs.
- The manual backup and restore-check scripts already exist.

We extend these. We do not replace them, and we do not delete the ordering code
when customer ordering is switched off.

---

## 3. Decisions needed before Slice 1

These defaults were **confirmed by the owner on 2026-11-15**, with the changes
recorded below. They are the baseline for the slices.

### D1. Role matrix (confirmed)

Canonical roles `waiter`, `kitchen`, `manager`, `owner`, using the matrix in
`AGENTS.md` §4. A waiter sees **all active orders** and may mark **any** Ready
order Completed, not only one they created. Waiters cannot edit or void any order.
Kitchen moves New → Preparing → Ready and sets availability; manager does all
operational work; owner reads the summary only. Only manager and owner see sales
totals. The kitchen stops at Ready: it may not complete an order. Ready →
Completed belongs to a waiter or the manager, and an order waits if neither is
signed in.

Legacy `role` strings in the live config need mapping: `Head waiter` → `manager`;
`waiter`/`Waiter` → `waiter`; `kitchen`/`Kitchen` → `kitchen`;
`owner`/`Owner` → `owner`; anything unknown → no access. The mapping must be
visible in code and tested.

### D2. Customer-ordering switch (confirmed, fails closed)

`service.customerOrdering` is on only for the literal JSON value `true`. Missing,
`false`, `"true"`, `1`, or any other value means **off**. Classic Café's live
`data/config.json` gets `false`.

While it is off, `POST /api/orders` returns `403 CUSTOMER_ORDERING_OFF` for every
caller — the guest page, a saved link, a printed QR code, or a script with no
browser — and the guest page renders the menu with no cart, no steppers, no order
bar, and no send button. A test must call the API directly and prove the refusal.

The guest-ordering handler and its validation stay in the code, unreachable while
the flag is off. Only a signed-in staff account whose role allows it can create an
order, through the staff endpoint. The temporary “ordering paused” switch remains
for staff use and cannot re-enable customer ordering.

Until this flip is done and checked, the app is not exposed to the café network,
not deployed, and not shown to the café or the company (`AGENTS.md` rule 21).

### D3. Completed status (confirmed)

Keep database status `delivered` and `delivered_at`; treat `delivered` as the
fourth kitchen status. Rename **every** staff-facing label, receipt line, and
history wording to **Completed**. No new status value in V1. The mapping is
recorded in `AGENTS.md` so a future session does not “fix” the database name.

### D4. Void/edit rules (confirmed)

- Only the manager can void or edit.
- A reason of 3–200 characters is required.
- The actor's username and display name come from the session, never from the
  request body.
- Void any non-voided order, including a **Completed** order. The row stays and
  is shown as voided in history. It is excluded from the board and from sales.
- Edit is allowed only before Completed and only for place, note, and line
  quantities. Existing line prices stay as they were; newly added lines use the
  current menu price. The audit entry stores the **before and after values**, not
  just “edited”.
- There is no DELETE route for orders.

### D5. Sales definition and reports (confirmed)

- “Sales today” means the total of **completed, non-voided** orders whose
  **creation time** falls inside the venue's local calendar day.
- “Orders today” uses the same set.
- Show **“N orders still open”** next to sales. Open means non-voided orders
  created today with status `new`, `preparing`, or `ready`.
- “Top dishes today” and “top dishes this week” are ranked by quantity sold on
  completed, non-voided orders, using the same local creation-time window. The
  week starts Monday local time.
- Expenses are dated `YYYY-MM-DD` local. The summary line is
  **“Sales minus recorded expenses”**. The word “profit” does not appear in UI
  copy, API field names, or comments.
- Owner and manager can see the summary. Only the manager can enter expenses.

### D6. Nightly backup (confirmed)

Add `scripts/nightly.js` and `npm run nightly`. It takes the existing consistent
backup, runs the existing restore check against the exact folder it just wrote,
and then copies the backup to the configured USB folder. It exits non-zero if any
step fails. The local backup is still valid if the USB copy fails, but the failure
must be visible.

Scheduling is set at the hosting step, not on Windows. The run time, local
backup folder, and USB copy folder come from config, not hard-coded values. No
timer inside the web server.

### D7. Expense corrections (confirmed)

Expenses are add-only. A wrong expense is corrected by recording a negative
adjustment with a note, not by deleting a row. Only the manager can add an
expense. Every row is stamped with the manager's username, display name, and
creation time.

### D8. Passwords: self-change, first login and resets (confirmed)

Anyone signed in can change their own password by entering the current one. There
is no email or phone recovery, because V1 collects no personal data.

The password rule is simple: **at least 8 characters**, no complexity rules, no
forced rotation and no expiry. The server enforces the minimum, not only the form.

Accounts are created by `scripts/add-staff.js`; there is no add-account screen in
V1. The script creates the account with a one-time temporary password stored only
as a scrypt hash and `mustChangePassword: true`. The first sign-in with it opens a
restricted session that can only change the password or sign out. The person sets
their own password, the flag clears, and the temporary password stops working.

A manager may reset a waiter or kitchen account. The server generates a temporary
password, shows it **once** on screen, stores only its hash, and sets
`mustChangePassword: true`. The manager never sees the person's real password, and
the temporary password is never written to a log, the audit log, or a commit. The
same mechanism serves first login and resets; there is no second code path.

A temporary password — from `scripts/add-staff.js` or from a manager reset — stops
working when the person sets their own password, and **expires after 7 days**
whether it was used or not. Expiry is checked on the server.

A manager's own account is reset with `scripts/set-password.js` on the café PC,
which writes a new hash and clears any lock. There is no shared venue password.

### D9. Failed-login lockout and manager unlock (confirmed)

Approved by the owner on 2026-11-15 exactly as written below.

Five failed attempts for one username within fifteen minutes locks that username
for fifteen minutes, whatever address they come from. The error message stays
generic so it cannot be used to discover valid usernames. Every success and failure
is audited without recording the password.

The trade-off: someone who knows a username can lock it for fifteen minutes on
purpose. That is a denial of service, not a break-in, and a manager can clear it at
once. Tracking the address as well would need a second table; this is smaller and
survives a server restart.

A manager can unlock an account from the board; the unlock clears the lock and is
audited (who, for whom, when). A reset also clears the lock, so the temporary
password works straight away. A manager whose own account is locked is unlocked by
`scripts/set-password.js` on the café PC. The exact threshold is restated in the
Slice 1 plan for approval.

### D10. Where account data lives (decided)

Staff accounts move from `data/config.json` into a `STAFF` table in
`data/orders.db` in Slice 1. Passwords are still scrypt hashes; nothing is stored
in plain text.

Why the database, not `config.json`:

- Passwords now change while the server is running: first login, self-change,
  manager reset, unlock. `config.json` is read through an in-memory cache and is
  meant to be hand-edited. Writing it on every change means stale caches,
  concurrent writers, and half-written files.
- SQLite gives one writer, atomic transactions, and immediate reads on the
  connection the server already uses. No restart, no cache to invalidate.
- The account row, `must_change_password`, and the lock state change together. One
  transaction keeps them consistent, and the audit entry can be written in the
  same transaction.
- The nightly backup already copies `orders.db` and proves it restores, so account
  state is backed up too. `config.json` is copied as well, but it is no longer the
  source of truth for accounts.
- `config.json` goes back to being venue data only, which is what rule 9 wants.

Migration: on the first boot after Slice 1, if `STAFF` is empty and the config
still lists `staff`, those accounts are imported once — username, display name,
mapped role, existing hash, `mustChangePassword: false` — without printing the
file. After that the config list is ignored. `scripts/set-password.js` is updated
to write the database instead of the file.

---

## 4. Test strategy

- Add `scripts/test-v1.js`, a zero-dependency integration test. It starts the real
  server against a temporary `DATA_DIR` with fake accounts, a fake config, and a
  throwaway database. It never reads or writes the live `data/config.json`.
- Each slice adds a section to that file, and `npm test` runs it.
- Role tests call the API directly with each role. Hiding a tab is never accepted
  as proof.
- Audit tests check the required events, the actor name, and before/after values.
  They also prove the audit table cannot be updated or deleted.
- Existing `scripts/test-hosting.js` and `scripts/e2e.js` will need fixture updates
  when customer ordering is switched off. Those updates are part of Slice 3, not a
  reason to weaken the tests.
- The final gate is `npm.cmd test` plus `npm.cmd run test:e2e` against a live server
  on port 3125.
- No new runtime dependencies.

---

## 5. Slice 1 — Access, accounts and server-side roles

**Goal:** a real person signs in with their own account, sets their own password,
and the server decides what that role may do. Accounts move into the database,
passwords become recoverable without email, and the audit foundation lands.

**Target time:** about 3 hours 30 minutes, split into 1A–1D. If any part grows past
about an hour, stop and report before continuing.

### Step 1A — roles, permissions and audit foundation (~1 hour)

1. Add canonical role parsing and a `hasRole` / `requireRole` helper in
   `src/auth.js`. Keep scrypt hashing and the existing session cookie.
2. Add a `roles` list to each protected route in `src/api.js`; enforce it in
   `handleApi` before the handler runs. Return `403` with a stable code.
3. Add the append-only `AUDIT_LOG` table and its UPDATE/DELETE-blocking triggers
   in `src/db.js`. Add a small `audit()` helper. Log login success and failure
   now; later slices add order, status, availability, void/edit, and expense
   events. Never put a password or hash in an audit entry.
4. Update the staff UI to read `/api/session` and show only permitted tabs and
   controls. Handle `403` cleanly. The owner sees a summary placeholder until
   Slice 5. A waiter sees all active orders and may complete any Ready order; no
   waiter sees edit/void controls or sales totals.
5. Keep the customer-ordering invariant while the switch is still to come: no
   route added here accepts an anonymous caller, and no staff route creates a
   guest-style order. The guest endpoint itself is closed in 3A.

### Step 1B — accounts in the database (~45 minutes)

1. Add a `STAFF` table: username, display name, canonical role, password hash,
   `must_change_password`, failed-attempt count, locked-until time, and created /
   updated times. This is D10. Do not put account rows back into `config.json`.
2. Import the existing `staff` list from `data/config.json` once, on the first
   boot with an empty `STAFF` table: mapped role, existing hash,
   `mustChangePassword: false`. Never print the file. After that the config list
   is ignored.
3. Point the sign-in lookup and `staffFromRequest` at the table instead of the
   config cache.
4. Remove the shared `STAFF_PASSWORD_HASH` override from `src/config.js`; each
   account uses its own row. Update the hosting test that asserts the override.
5. Trim `data/config.example.json` to venue data and a note that accounts now live
   in the database. No placeholder hashes remain.

### Step 1C — passwords, resets and unlock (~1 hour)

1. Add `scripts/add-staff.js`: create one account with a canonical role and a
   generated one-time temporary password, store only its scrypt hash, set
   `mustChangePassword: true`, and print the temporary password on this machine
   once. There is no add-account screen in V1.
2. Add `/api/auth/change-password` (self-service, current password required). A
   `mustChangePassword` session may only change the password or sign out; every
   other protected route returns `403` until then. Clear the flag on success.
3. Add `/api/staff/:username/reset-password` and `/api/staff/:username/unlock`,
   manager only and only for `waiter` and `kitchen` accounts. A reset generates a
   temporary password, returns it once, stores only the hash, and sets
   `mustChangePassword: true`. The response is never cached or logged. Unlock
   clears the lock.
4. Add failed-login lockout (proposed, awaiting approval): five failures for one
   username within fifteen minutes, locked for fifteen minutes, generic error,
   with the counter and lock time on the account row so they survive a restart.
   Every success and failure is audited.
5. Extend `scripts/set-password.js` to write the `STAFF` table, accept a manager
   username, and clear that account's lock. This is the manager's own recovery
   path on the café PC.
6. Add manager-only Staff controls to the Profile tab: list accounts with Reset
   and Unlock. The temporary password appears once in a dismissible panel with a
   copy action; closing it cannot bring it back.

### Step 1D — tests and cleanup (~45 minutes)

1. Add the role, owner-read-only, account, password, lockout, and audit sections
   to `scripts/test-v1.js`, and add that file to `npm test`.
2. Update the role-aware login pages (`staff`, `history`, `print`) so a
   first-login session lands on the password-change screen.
3. Run `npm.cmd test` and the live e2e suite.

### Files expected

`src/auth.js`, `src/api.js`, `src/db.js`, `src/config.js`,
`public/staff.html`, `public/assets/js/staff.js`, `public/assets/css/staff.css`,
`public/history.html`, `public/assets/js/history.js`, `public/print.html`,
`public/assets/js/print.js`, `data/config.example.json`,
`scripts/add-staff.js`, `scripts/set-password.js`, `scripts/test-v1.js`,
`scripts/test-hosting.js`, `package.json`.

### Test that proves it

`npm.cmd test` runs a temporary server with fake accounts and asserts:

- anonymous requests get `401`;
- each role can sign in and `/api/session` returns the canonical role;
- waiter sees all active orders and can complete any Ready order, but cannot
  change settings, availability, or void/edit anything;
- kitchen can move statuses and change availability, but cannot create orders or
  record expenses;
- manager can use all operational routes;
- **owner cannot change anything**: every write route returns `403`, and the
  board/history/QR routes are denied too;
- an unknown role is denied, not treated as manager;
- `STAFF` holds a scrypt hash and no plaintext password, and a runtime password
  change does not touch `data/config.json`;
- a new account signs in with its temporary password, is forced to change it, can
  use only change-password/logout until then, and the temporary password stops
  working afterwards;
- changing your own password needs the current one; the wrong current password is
  refused, and the new password works at the next sign-in;
- a manager can reset a waiter and a kitchen account; the response carries a
  temporary password once, the database stores only its hash, the old password
  stops working, and the reset forces a change;
- a manager cannot reset another manager or the owner, and cannot reset through a
  guessed username with a non-waiter/kitchen role (`403`);
- waiter, kitchen, and owner cannot reset or unlock anyone (`403`);
- five failed logins lock that username, a successful login before the threshold
  still works, and the lock expires;
- a manager reset clears a live lock, and a manager unlock clears one before it
  expires;
- `scripts/set-password.js` resets a manager account and clears its lock;
- login success, login failure, password change, password reset, and unlock each
  appear in `AUDIT_LOG` with the actor and the subject, and direct UPDATE/DELETE
  on `AUDIT_LOG` fails;
- no temporary password or hash appears in `AUDIT_LOG` or the captured server
  output.

### Manual phone check — 1A to 1D only

Run this against a throwaway `DATA_DIR`, not the café data. There is **no order
creation yet**: Slice 2 adds it. A new throwaway database therefore shows empty
lanes, which is expected. On the phone, use the LAN address printed by the
server, not `localhost`.

1. Create a test account with `scripts/add-staff.js`, open `/staff` on the phone
   and sign in with the temporary password. The Profile sheet opens by itself.
   There are no tabs and no board data; only **Change password** and **Sign out**
   are available. Change the password, confirm the page reloads, and confirm the
   temporary password no longer works.
2. Waiter: the tabs are **Orders** and **History**. The header shows the language
   chooser, **Profile** and the sound button; there is no print link. **Orders**
   shows the New / Preparing / Ready / Delivered lanes, the place filter when the
   venue has both tables and rooms, order cards with one forward status button
   and one back arrow, and **Served today**. There is no Menu tab, no Codes tab,
   no create-order control, no edit/void control and no sales total. **History**
   opens the order history. The direct `/print` URL shows the refusal screen.
3. Kitchen: the tabs are **Orders**, **Menu** and **History**. The header shows
   the language chooser, **Profile** and the sound button; there is no print
   link. **Orders** and **History** are the same board and history the waiter
   sees. **Menu** shows the pause-ordering switch, the dish search and one
   sold-out switch per dish. The pause switch is visible but the server refuses
   kitchen changes to venue settings; the sold-out switches work. There is no
   Codes tab, no create-order control, no receipt and no expense control.
4. Manager: the tabs are **Orders**, **Menu**, **History** and **Codes**. The
   header shows the language chooser, **Profile**, the sound button and the print
   link. **Orders**, **Menu** and **History** are as above, and the manager's
   pause switch and sold-out switches both work. **Codes** shows the QR sheet and
   its print button. In **Profile**, **Staff accounts** lists every account,
   with **Reset** on waiter and kitchen rows and **Unlock** only while that row
   is locked. There is no create-order control, no receipt, no void/edit control,
   no owner summary and no expense form yet.
5. Owner: there are no tabs and no tab bar. The screen is the read-only **Owner
   summary** placeholder, which says the figures arrive in Slice 5. The header
   shows the language chooser and **Profile**; there is no sound button and no
   print link. **Profile** allows the owner to change their own password and sign
   out, but shows no Staff accounts. The direct `/print` and `/staff/history`
   URLs show the refusal screen.
6. Unknown role: sign in with an account whose stored role is not one of the four.
   There are no tabs and no board. The placeholder says **No access**, and every
   protected API route refuses the session.
7. Manager password controls: in **Profile → Staff accounts**, reset a test
   waiter. Read the temporary password once, close the dialog, and confirm it
   cannot be shown again. Sign in as that waiter with the temporary password,
   confirm the forced password change, then sign in with the new password.
8. Lockout: try five wrong passwords on a test waiter. Confirm the generic lock
   message, then sign in as manager, open **Profile → Staff accounts**, confirm
   the **Locked** badge, tap **Unlock** and confirm the waiter can sign in with
   the unchanged password. A manager cannot reset or unlock another manager or
   the owner; that recovery is `scripts/set-password.js` on the café PC.

### Commit

`v1 slice 1: add accounts, password recovery, lockout and server-side roles`

---

## 6. Slice 2 — Staff order entry and receipt

**Goal:** a waiter or manager can create a table or takeaway order, and the receipt
shows the order number, items, total, and the staff member's name.

**Target time:** about 2 hours.

**Status (2C, 2026-11-20):** code complete and committed in three parts —
`45dbbfb` (2A: data, server, audit, tests), `6fe6f71` (2B: composer, receipt,
board and history) and 2C (docs and live e2e). Slice 2 is **not ticked**: the
owner's phone check below is still outstanding.

**Detailed source:** `docs/SLICE_2_PLAN.md` is the detailed, approved plan for
this slice; where this section is shorter, that file wins.

### Steps

1. Add migrations in `src/db.js` for `order_type` (`table` / `room` / `takeaway`;
   staff orders are **table or takeaway only**, the staff endpoint rejects `room`,
   and `room` remains only for legacy guest orders and hotel mode in V4),
   `created_by` (username snapshot), and `created_by_name` (display-name
   snapshot). Backfill existing rows from configured locations. Guest orders keep
   no staff stamp.
2. Add `POST /api/staff/orders`, allowed for waiter and manager. It reuses
   `nextOrderId`, validates the location or takeaway, rejects finished dishes on
   the server, copies current menu prices onto the lines, and takes the staff
   identity from the session. The request body cannot choose the staff name.
   Every created order writes an `order.created` audit entry with before = none
   and after = the saved order summary.
3. Add `GET /api/orders/:id` (staff only, permitted roles) for receipt reprint.
   Add `POST /api/orders/:id/print` to record `receipt.printed` on the first
   print and `receipt.reprinted` with the print number on later prints. The count
   and the audit insert happen in one transaction, so two simultaneous first taps
   cannot both be first.
4. Add a compact “New order” composer to the Orders tab: table/takeaway choice,
   dish search, quantities, note, total, send. Add a separate receipt page at
   `/staff/receipt?id=...` with a print action and large, readable totals. The
   receipt prints no status. Board lane and history labels still say **Delivered**
   until 3B; that wording change stays in 3B.
   The page's Print button is the only recorded print path: it calls
   `POST /api/orders/:id/print` before the browser dialog opens, so opening a
   receipt records nothing while a cancelled dialog still counts. Printing from
   the browser's own menu is not recorded (`AGENTS.md` rule 11). The receipt is
   80 mm roll by default with A4 selectable, through the browser only.
   New receipt and composer labels are **English only** in V1, in one constants
   block per page (`AGENTS.md` rule 27).
5. Add the section to `scripts/test-v1.js`.
6. 2C adds the live e2e checks as the manager account: staff order creation,
   receipt read, first print, reprint, and the audit rows. The existing
   guest-order checks stay untouched. 2C also documents receipt printing in
   `README.md`, and adds `scripts/show-audit.js` with `npm run audit` to read the
   last 20 audit rows read-only.

### Files expected

`src/db.js`, `src/api.js`, `server.js`, `public/staff.html`,
`public/assets/js/staff.js`, `public/assets/css/staff.css`,
`public/receipt.html`, `public/assets/js/receipt.js`,
`public/assets/css/receipt.css`, `public/history.html`,
`public/assets/js/history.js`, `public/assets/css/history.css`,
`scripts/e2e.js`, `scripts/lint-data.js`, `scripts/test-v1.js`,
`scripts/show-audit.js`, `package.json`, `README.md`.

### Test that proves it

`npm.cmd test` asserts:

- a waiter creates a table order and a takeaway order;
- the response and database row carry the waiter's username and display name;
- the total is the sum of saved line prices, not a value sent by the browser;
- the receipt payload contains order number, items, total, staff name, and place;
- the first print writes `receipt.printed` with print number 1, a receipt read
  writes nothing, and the second print writes `receipt.reprinted` with print
  number 2;
- two simultaneous first print taps produce exactly one `receipt.printed` and one
  `receipt.reprinted`;
- kitchen and owner get `403` when they try to create an order;
- an unknown table, empty cart, or finished dish is refused with a stable code;
  the finished check is on the server, not only in the composer;
- two logged-in staff create orders **at the same time**; both are saved, both
  have different order numbers, and each row carries the correct creator;
- the order appears on the board as New, and an `order.created` audit entry
  exists for each order.

2C adds the live e2e checks against a throwaway `DATA_DIR`, run as the manager
account:

- a staff table order is created over HTTP and stamped with the signed-in
  account, and the total is recomputed from the saved line prices;
- the receipt reads back with the order number, place, staff name and total, and
  writing no audit row;
- the first print answers `receipt.printed` with print number 1, the second
  `receipt.reprinted` with print number 2;
- `AUDIT_LOG` holds exactly one `order.created`, one `receipt.printed` and one
  `receipt.reprinted` for that order, each with the actor name and role;
- `npm run audit` prints the last 20 rows read-only and never the before/after
  detail.

### Manual phone check

As a waiter, create one table order and one takeaway order. Open the receipt on
the phone: it must show the order number, every item, the total, and your own name.
Print or save it once. Confirm the order appears on the board with the right place.
The receipt and composer labels are English in this slice (recorded exception,
`AGENTS.md` rule 27); the 80 mm and A4 layouts must both fit the roll and the
sheet without a second page.

### Commit

Three commits, one per part:

- `v1 slice 2a: add staff order creation, receipt data and print audit`
- `v1 slice 2b: add staff order composer and printable receipt`
- `v1 slice 2c: document and verify staff order entry`

---

## 7. Slice 3 — Customer ordering off, kitchen flow, availability

**Goal:** the guest sees a menu but cannot order; staff work New → Preparing →
Ready → Completed; each dish is available, low, or finished.

**Target time:** about 2 hours 15 minutes, split into 3A/3B/3C.

### Step 3A — customer ordering off (~45 min)

1. Add `service.customerOrdering` to config handling: on **only** for the literal
   `true`. Missing, false, `"true"`, `1`, or any other value is off. Set Classic
   Café's live config to `false` through a small script, without printing the file.
2. Refuse `POST /api/orders` with `403 CUSTOMER_ORDERING_OFF` whenever the flag is
   not literally `true`, before the body is read. Keep the handler and all ordering
   code in place, unreachable. Add explicit tests that call the API directly with
   no browser, with an unknown table, and with a valid cart.
3. In `guest.js`, render no cart, no steppers, no add buttons, no order bar, and no
   send button when the flag is off; show a short “menu only — please order with
   staff” note. The menu stays readable.
4. Update `scripts/e2e.js` and `scripts/test-hosting.js` fixtures to create orders
   through the staff endpoint. One test may exercise the legacy guest path only in
   a temporary data folder whose config sets the flag to `true`, to prove the old
   code still works when deliberately enabled. Add one test that proves the live
   default refuses guest orders, and one that proves a missing flag refuses them.

**Status (3A, 2026-11-20):** done and committed. The committed example and the live
config carry `service.customerOrdering: false`; the flag is on only for the literal
boolean `true`. `POST /api/orders` returns `403 CUSTOMER_ORDERING_OFF` before it
reads the body, and the guest page draws the menu with one English-only note and no
cart, steppers, add buttons, order bar or send button. The legacy handler and cart
code stay in place behind the flag, unreachable in V1. `npm.cmd test` passes 70
tests (22 hosting, 48 V1), and the live e2e run on port 3125 passes all 392 checks.
3B and 3C were implemented later (see below and `PROGRESS.md`).

### Step 3B — kitchen flow (~30 min)

1. Keep database values as they are; change staff-facing copy and labels so the
   fourth status is **Completed**.
2. Enforce status permissions: kitchen and manager can move New → Preparing and
   Preparing → Ready; waiter and manager can move Ready → Completed; the kitchen
   may not complete an order. Owner cannot move anything. A jump, a repeat, and a
   move the role does not own are refused without changing the order. Every
   accepted status change writes an audit entry with the previous and new status,
   the actor, the display name, the role and the time.
3. Keep the existing back-step for correcting a mis-tap: manager only, audited as
   `order.status.corrected`, and subject to the same refusal rules. A refused move
   writes no audit row.

**Status (3B, 2026-11-20):** done and committed. The stored value and key names
stay `delivered`; the board lane, advance button, history filter, day summary and
history wording say **Completed** in all four language slots. Amharic, Afaan
Oromo and Somali wording for Completed is pending the owner's approval, so the
English word is used in every slot until then. The server refuses a jump with
`409 INVALID_TRANSITION`, a repeat with `409 STATUS_UNCHANGED`, an unknown status
with `400 INVALID_STATUS` and a move the role does not own with `403 FORBIDDEN`;
the kitchen stops at Ready. Every accepted move writes its status and one audit
row in the same transaction: `order.status.preparing`, `order.status.ready`,
`order.status.completed`, or `order.status.corrected` for the manager-only
back-step, with the actor, display name, role, time and from/to detail. The full
role-by-transition matrix is in `scripts/test-v1.js`; the live e2e run stays
manager-only. `npm.cmd test` passes 72 tests (22 hosting, 50 V1), and the live e2e
run on port 3125 passes all 415 checks. 3C was implemented later (see below).

### Step 3C — item availability (~1 hour)

1. Add a single floor-state column `stock_state` with values `available`, `low`,
   `finished`; migrate `sold_out = 1` to `finished`. The menu file's `available`
   flag remains the venue-list flag.
2. Add an availability endpoint for kitchen/manager and return the three states to
   staff and guests. Keep the old sold-out endpoint as a compatibility wrapper
   mapping true → finished, false → available. Every change writes an audit entry
   with the old and new state.
3. Replace the binary sold-out switch with a three-state control in the Menu tab.
   Finished blocks a staff order; low warns but allows it.
4. Show clear badges on the guest menu: Low and Finished. No ordering controls
   exist while customer ordering is off.

**Status (3C, implemented 2026-12-18 in `ae1361f`):** code complete and tested;
Slice 3 remains unticked pending the owner's phone check. `MENU_ITEMS.stock_state`
holds `available`, `low` or `finished` with a CHECK constraint; the migration
maps `sold_out = 1` to `finished` and keeps low rows. `POST
/api/menu/items/:id/availability` is kitchen/manager-only and writes the change
plus `menu.availability_changed` (old and new state) in one transaction. The old
`/sold-out` route is a compatibility wrapper (`true` → finished, `false` →
available; it cannot set low). Finished refuses a staff order with `409
SOLD_OUT`; low warns and remains orderable. The staff Menu tab has a three-state
select, the integrated guest menu at `/` shows Running low / Finished today
badges from `/api/public/menu`, and the legacy guest page carries both states.
No ordering controls are shown while customer ordering is off. Tests are in
`scripts/test-v1.js`, `scripts/test-menu.js` and `scripts/e2e.js`.

### Files expected

`src/config.js`, `src/db.js`, `src/api.js`, `public/assets/js/guest.js`,
`public/index.html`, `public/assets/css/guest.css`,
`public/assets/js/staff.js`, `public/staff.html`,
`public/assets/css/staff.css`, `public/assets/js/i18n.js`,
`scripts/e2e.js`, `scripts/test-hosting.js`, `scripts/test-v1.js`.

### Test that proves it

`npm.cmd test` asserts:

- guest `POST /api/orders` returns `403 CUSTOMER_ORDERING_OFF` when the setting is
  missing, `false`, or `"true"`, including a direct request with a valid cart and
  table, and the guest page contains no cart or send path in that mode;
- only a signed-in waiter or manager can create an order, through the staff
  endpoint; an anonymous request is refused;
- waiter cannot move New → Preparing; kitchen can; kitchen cannot move Ready →
  Completed; waiter and manager can; owner cannot move anything;
- a skipped step and a repeated status are refused with their stable codes, and a
  refused move changes neither the order nor the audit log;
- every accepted move writes one audit row naming the actor, role, action, time
  and the from/to statuses; a manager back-step is `order.status.corrected`, while
  forward moves are `order.status.preparing`, `order.status.ready` and
  `order.status.completed`;
- the staff UI uses “Completed”, not “Delivered”, for the fourth lane;
- kitchen sets a dish to low and to finished; finished is refused by the staff
  order API; low is accepted;
- the guest menu reports low/finished states without exposing ordering controls.

### Manual phone check

Open the guest link on a phone: the menu must load, with no add buttons or send
bar, and low/finished badges must be visible where set. On a staff phone, move one
order through New → Preparing → Ready → Completed. Mark one dish low, then
finished, and confirm a staff order for the finished dish is refused.

### Commit

`v1 slice 3: disable customer ordering, complete kitchen flow and availability`

---

## 8. Slice 4 — Void/edit with reason, and audit log

**Status:** **not implemented.** The append-only `AUDIT_LOG` foundation, its
UPDATE/DELETE-blocking triggers, existing audit events (`auth.*`, `staff.*`,
`order.created`, `receipt.printed`/`receipt.reprinted`, `order.status.*`,
`menu.availability_changed`, `menu.price_changed`, `menu.photo_changed`) and the
read-only `npm run audit` CLI exist. There is no order void/edit route, voided
marker, reason dialog or manager audit list UI yet.

**Goal:** a manager can correct an order without deleting history, and every
correction is attributable.

**Target time:** about 2 hours.

### Steps

1. Add `voided_at`, `voided_by`, `voided_by_name`, and `void_reason` to `ORDERS`.
   Reuse the append-only `AUDIT_LOG` created in Slice 1.
2. Add `POST /api/orders/:id/void` and `PATCH /api/orders/:id`, manager only. Both
   require a reason of 3–200 characters. The actor's username and display name
   come from the session, never the request body. Void is allowed on any
   non-voided order, including a Completed order. Edit is allowed only before
   Completed and only for place, kitchen note and line quantities (including
   newly added lines). There is no DELETE route.
3. For an edit, write the full before and after order values to the audit entry,
   not just “edited”. Preserve existing line prices; price only newly added lines
   at the current menu price. Void and edit exclude the order from the board and
   sales as recorded in D4/D5.
4. Hide voided orders from the board and sales; show them in history with the
   void marker, name, and reason. Add a manager-only audit list to the History tab
   and prove the audit trail covers login, order created, status, availability,
   receipt printed/reprinted, void, and edit.
5. Add the section to `scripts/test-v1.js`.

### Files expected

`src/db.js`, `src/api.js`, `public/staff.html`,
`public/assets/js/staff.js`, `public/assets/css/staff.css`,
`public/assets/js/history.js`, `public/history.html`,
`public/assets/js/i18n.js`, `scripts/test-v1.js`.

### Test that proves it

`npm.cmd test` asserts:

- manager voids with a reason; the `ORDERS` row count is unchanged and the row is
  marked voided with the manager's username and name;
- manager can void an order that is already Completed;
- missing/blank reason returns `400`; waiter, kitchen, and owner get `403`;
- edit writes the full before and after values to the audit log and preserves
  existing line prices;
- direct UPDATE/DELETE on `AUDIT_LOG` fails at the database level;
- `DELETE /api/orders/:id` is not a route (404);
- voided orders disappear from the board and from sales totals but remain in
  history;
- one audit query shows entries for login success, login failure, order created,
  status change, availability change, receipt printed/reprinted, void, and edit,
  each with the actor name.

### Manual phone check

As manager, void an order with a reason, then void a second order that is already
Completed. Confirm both are still in History, marked voided, with your name and
the reason. Open the audit list and see the entries. Confirm there is no delete
button anywhere. As a waiter, confirm void/edit actions are absent.

### Commit

`v1 slice 4: add void/edit reasons and append-only audit log`

---

## 9. Slice 5 — Owner summary, expenses, nightly backup

**Goal:** the owner gets a read-only daily picture, the manager records expenses,
and a backup is taken and proved every night.

**Status:** **5A (summary and expenses) is not implemented.** The owner is
read-only with the "arrives in Slice 5" placeholder; there is no `EXPENSES`
table, summary route, Summary tab, expense form or "Sales minus recorded
expenses" figure. **5B (nightly backup and restore check) is implemented and
tested** (initially `6506a6c`, extended in Phase 7B `e24b756`): see the status
note under Step 5B and `PROGRESS.md`.

**Target time:** about 2 hours, split into 5A/5B.

### Step 5A — summary and expenses (~1 hour 15 min)

1. Add an `EXPENSES` table: local date (`YYYY-MM-DD`), amount in minor units,
   note, creator username, creator display name, created time. Add-only in V1;
   corrections are negative adjustments with a note, never row deletion. Each row
   is stamped with the manager's username, display name and creation time.
2. Add `GET /api/summary` for owner and manager: orders today, sales today,
   **N orders still open**, top dishes today, top dishes this week, expenses today,
   and **“Sales minus recorded expenses”**. Only the manager can POST an expense.
3. Count **completed, non-voided** orders by the order's **creation time** in the
   venue's local calendar day. The week starts Monday local. Top dishes rank by
   quantity from the same completed, non-voided set. Open means `new`,
   `preparing`, or `ready`, created today, not voided.
4. Add a Summary tab visible to owner and manager. Owner sees it read-only. Manager
   also gets the expense entry form and today's expense list. The line is labelled
   **“Sales minus recorded expenses”** everywhere; the word “profit” is never used.
   Every expense add writes an audit entry. Owner and manager can see the summary;
   waiter and kitchen get `403`.
5. Add the section to `scripts/test-v1.js`, including a seeded test day with known
   orders whose sales and count match a hand-calculated total.

### Step 5B — nightly backup and restore check (~45 min)

**Status (implemented, `6506a6c`; photo/version completion `e24b756`):**
`npm run nightly`, `backup`, `restore-check` and `restore-copy` exist and are
tested. `BACKUP_ROOT` is required and refused inside the repository or
`DATA_DIR`; `BACKUP_COPY_DIR` is optional. The backup is a consistent `VACUUM
INTO` copy of `orders.db` plus `config.json`, `menu.json`, `backup-manifest.json`
(size and SHA-256 of every file), and the complete `menu-photos` and
`menu-versions` folders when present (nested files included); `.session-secret`
is never copied. `restore-check` runs against the exact new folder, verifies the
manifest, optional photo/version trees and `menu.json` photo references, and
fails non-zero on a missing/corrupt backup. Only after a passing restore check
does retention keep the newest 14 marked `nightly` folders; manual, unmarked and
nested folders are never deleted. Exit codes are `0` PASS, `1` FAIL and `2`
local PASS with USB failure. Scheduling (run time) is set at the hosting step;
there is no in-server timer.

1. Implemented: `scripts/nightly.js` runs the existing `scripts/backup.js` with
   the label `nightly`, runs `scripts/restore-check.js` against that exact new
   folder, then optionally copies the verified backup to `BACKUP_COPY_DIR`. The
   local backup remains valid if only the USB copy fails, which is reported with
   exit code 2.
2. Implemented: folders come from `DATA_DIR`, `BACKUP_ROOT` and optional
   `BACKUP_COPY_DIR`; no hard-coded paths and no in-server timer. Scheduling is
   set at the hosting step, not on Windows.
3. Implemented: `npm run nightly`. Tests cover a temporary `DATA_DIR`,
   `BACKUP_ROOT` and USB folder, photo/version preservation, missing optional
   folders, retention, and unsafe-target/checksum refusals.

### Files expected

`src/db.js`, `src/api.js`, `public/staff.html`,
`public/assets/js/staff.js`, `public/assets/css/staff.css`,
`public/assets/js/i18n.js`, `scripts/nightly.js`, `scripts/backup.js`,
`scripts/backup-data.js`, `scripts/restore-check.js`, `scripts/restore-copy.js`,
`package.json`, `README.md`, `scripts/test-v1.js`.

### Test that proves it

`npm.cmd test` asserts:

- owner and manager read the summary; waiter and kitchen get `403`;
- owner cannot POST an expense; manager can, and the expense row carries the
  manager's username, name, and creation time;
- adding an expense writes an audit entry with the actor and before = none,
  after = the saved expense;
- a completed order created today counts once; a voided order counts zero; a
  low/finished dish can still have sold quantities from before it was marked;
- the seeded test day's sales and order count match a hand-calculated total;
- **N orders still open** counts only non-voided `new`/`preparing`/`ready` orders
  created today;
- the summary line uses “Sales minus recorded expenses” and the UI/API never uses
  “profit”;
- top dishes today/week rank by quantity and respect the local creation-time week
  boundary;
- `npm run nightly` writes a configurable `data-backup-*` folder, passes the
  restore check, and copies the verified backup to the configured USB folder;
- a deliberately corrupt backup makes the restore check fail non-zero;
- a missing USB folder produces a visible non-zero failure while the local backup
  remains readable;
- backup and nightly preserve the complete `menu-photos` and `menu-versions`
  folders when present, with manifest sizes/SHA-256, and tolerate missing
  optional folders;
- restore-check and restore-copy reject incomplete, checksum-mismatched or
  path-traversal backups; restore-copy restores the complete set and resolves
  photo references without touching live data.

### Manual phone check

As owner, open the Summary tab on a phone: orders today, sales today, **N orders
still open**, top dishes today and this week, and sales minus recorded expenses
must be visible with no edit controls. As manager, add today's expense and confirm
the line updates and the row shows your name and the time. On the PC, run
`npm run nightly` once and confirm the backup, restore check, and USB copy.
Scheduling is confirmed at the hosting step, not on Windows.

### Commit

`v1 slice 5: add owner summary, expenses and nightly backup check`

---

## 10. Out of scope for V1

- Customer accounts, customer names/phones/emails, loyalty, marketing.
- Online payments, card integration, delivery, tips.
- Payment method on orders and paid/unpaid state (future V1.5 draft only; no
  approved code) and shift close with counted cash and difference.
- Ingredient-level stock counts, supplier orders, purchase orders.
- Multi-venue, multi-currency, franchise reporting.
- Hardware receipt printers; V1 prints through the browser.
- Real deployment, remote access, HTTPS setup, or hosting changes.
- Renaming every internal database column for cosmetics.
