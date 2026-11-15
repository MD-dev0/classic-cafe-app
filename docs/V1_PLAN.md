# Classic Café — V1 Plan

Status: **planning only**. No V1 code has been written yet.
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

The existing status value `delivered` is proposed to stay in the database for V1,
but every staff-facing label becomes **Completed**. This avoids rewriting the
history and delivery-time logic that already works. If the owner wants the database
value renamed too, that becomes a separate migration and is a decision below.

---

## 2. Current foundation (what we build on, not replace)

- Login and scrypt password hashing already exist in `src/auth.js`.
- Staff accounts already live in `data/config.json`, but roles are free text and
  every signed-in account can use every staff route.
- Guest ordering already exists: `POST /api/orders` in `src/api.js`.
- Order numbering, price snapshots, statuses, history, and WAL backups already
  exist in `src/db.js`.
- The staff board already has Orders, Menu, History, and Codes tabs.
- The manual backup and restore-check scripts already exist.

We extend these. We do not replace them, and we do not delete the ordering code
when customer ordering is switched off.

---

## 3. Decisions needed before Slice 1

These are proposed defaults. The owner must confirm or change them. Nothing below
is approved merely because it is written here.

### D1. Role matrix

Proposed: canonical roles `waiter`, `kitchen`, `manager`, `owner`, using the matrix
in `AGENTS.md` §4. In short: waiter creates orders and marks Ready → Completed;
kitchen moves New → Preparing → Ready and sets availability; manager does all
operational work; owner reads the summary only.

Legacy `role` strings in the live config need mapping. Proposed: `Head waiter` →
`manager`; `waiter`/`Waiter` → `waiter`; `kitchen`/`Kitchen` → `kitchen`;
`owner`/`Owner` → `owner`; anything unknown → no access. The mapping must be
visible in code and tested.

### D2. Customer-ordering switch

Proposed: add `service.customerOrdering` to the venue config, defaulting to
`false` when absent. Classic Café's live `data/config.json` gets `false`. The guest
menu still loads, but all add/stepper/send controls are replaced by a short
“menu only — please order with staff” note, and `POST /api/orders` returns a clear
refusal. The existing temporary “ordering paused” switch remains for staff use but
cannot re-enable customer ordering.

Alternative: reuse the existing `orderingPaused` setting and leave it permanently
on. This is less clear because staff could accidentally resume customer ordering.

### D3. Completed status

Proposed: keep database status `delivered` and `delivered_at`; change every
staff-facing label to **Completed** and treat `delivered` as the fourth kitchen
status. No new status value in V1. This preserves existing history and timing.

Alternative: migrate the status value to `completed` and add `completed_at`. That
touches old orders, history, tests, and every query, so it is a larger slice.

### D4. Void/edit rules

Proposed:

- Only the manager can void or edit.
- A reason of 3–200 characters is required.
- The actor's username and display name come from the session, never from the
  request body.
- Void an order at any point before it is voided; the row stays and is shown as
  voided in history. It is excluded from the board and from sales.
- Edit is allowed only before Completed and only for place, note, and line
  quantities. Existing line prices stay as they were; newly added lines use the
  current menu price. The before/after values go into the audit entry.
- There is no DELETE route for orders.

Alternative: allow edit after Completed, or allow waiters to request a void. Both
need an approval flow and are larger than V1 needs.

### D5. Sales definition and reports

Proposed:

- “Sales today” means the total of **completed, non-voided** orders whose
  completion time (`delivered_at`) falls inside the venue's local calendar day.
- “Orders today” uses the same set.
- “Top dishes today” and “top dishes this week” are ranked by quantity sold on
  completed, non-voided orders. The week starts Monday local time.
- Expenses are dated `YYYY-MM-DD` local. The summary line is
  **“Sales minus recorded expenses”**. The word “profit” does not appear in UI
  copy, API field names, or comments.
- Owner and manager can see the summary. Only the manager can enter expenses.

### D6. Nightly backup

Proposed: add `scripts/nightly.js` and `npm run nightly`. It takes the existing
consistent backup, then runs the existing restore check against the exact folder
it just wrote, and exits non-zero if either step fails. Scheduling uses Windows
Task Scheduler at 02:00 local time (CMD instructions in the slice). No timer inside
the web server, so a server restart cannot silently skip or double-run the backup.

Alternative: an in-process 02:00 timer in `server.js`. That only works while the
server is running and needs extra state to avoid double runs after a restart.

### D7. Expense corrections

Proposed for V1: expenses are add-only. A wrong expense is corrected by recording a
negative adjustment with a note, not by deleting a row. If the owner prefers
edit-with-reason for expenses, that is a small addition but must be stated before
Slice 5.

---

## 4. Test strategy

- Add `scripts/test-v1.js`, a zero-dependency integration test. It starts the real
  server against a temporary `DATA_DIR` with fake accounts, a fake config, and a
  throwaway database. It never reads or writes the live `data/config.json`.
- Each slice adds a section to that file, and `npm test` runs it.
- Role tests call the API directly with each role. Hiding a tab is never accepted
  as proof.
- Existing `scripts/test-hosting.js` and `scripts/e2e.js` will need fixture updates
  when customer ordering is switched off. Those updates are part of Slice 3, not a
  reason to weaken the tests.
- The final gate is `npm.cmd test` plus `npm.cmd run test:e2e` against a live server
  on port 3125.
- No new runtime dependencies.

---

## 5. Slice 1 — Access, accounts and server-side roles

**Goal:** a real person signs in with their own account, and the server decides
what that role may do.

**Target time:** about 2 hours.

### Steps

1. Add canonical role parsing and a `hasRole` / `requireRole` helper in
   `src/auth.js`. Keep scrypt hashing and the existing session cookie.
2. Add `scripts/add-staff.js` so a manager/owner can create one fake per-person
   account with a hashed password and a canonical role. Update
   `data/config.example.json` with four fictional role examples (placeholder
   hashes only). Never print the live config.
3. Add a `roles` list to each protected route in `src/api.js`; enforce it in
   `handleApi` before the handler runs. Return `403` with a stable code.
4. Update the staff UI to read `/api/session` and show only permitted tabs and
   controls. Handle `403` cleanly. The owner sees a summary placeholder until
   Slice 5.
5. Add the role section to `scripts/test-v1.js` and to `npm test`.

### Files expected

`src/auth.js`, `src/api.js`, `public/staff.html`,
`public/assets/js/staff.js`, `public/history.html`,
`public/assets/js/history.js`, `public/print.html`, `public/assets/js/print.js`,
`data/config.example.json`, `scripts/add-staff.js`, `scripts/test-v1.js`,
`package.json`.

### Test that proves it

`npm.cmd test` runs a temporary server with four fake accounts and asserts:

- anonymous requests get `401`;
- each role can sign in and `/api/session` returns the canonical role;
- waiter can read the board and create orders later, but cannot change settings or
  availability;
- kitchen can move statuses and change availability, but cannot create orders or
  record expenses;
- manager can use all operational routes;
- owner gets `403` on every write route and on the board/history/QR routes;
- an unknown role is denied, not treated as manager;
- `add-staff.js` writes a scrypt hash, not a plaintext password.

### Manual phone check

On a phone, sign in as each of the four fake accounts. Confirm the owner cannot
reach Orders/Menu/History/Codes, the kitchen sees the board and stock controls, a
waiter sees the board and create-order entry, and the manager sees everything.
The automated test is what proves the server refuses a hand-made request; the
phone check proves the UI is honest.

### Commit

`v1 slice 1: add per-person roles and server-side permissions`

---

## 6. Slice 2 — Staff order entry and receipt

**Goal:** a waiter or manager can create a table or takeaway order, and the receipt
shows the order number, items, total, and the staff member's name.

**Target time:** about 2 hours.

### Steps

1. Add migrations in `src/db.js` for `order_type` (`table` / `room` / `takeaway`),
   `created_by` (username snapshot), and `created_by_name` (display-name
   snapshot). Backfill existing rows from configured locations. Guest orders keep
   no staff stamp.
2. Add `POST /api/staff/orders`, allowed for waiter and manager. It reuses
   `nextOrderId`, validates the location or takeaway, rejects finished dishes,
   copies current menu prices onto the lines, and takes the staff identity from
   the session. The request body cannot choose the staff name.
3. Add `GET /api/orders/:id` (staff only, permitted roles) for receipt reprint.
4. Add a compact “New order” composer to the Orders tab: table/takeaway choice,
   dish search, quantities, note, total, send. Add a receipt view with a print
   action and large, readable totals.
5. Add the section to `scripts/test-v1.js`.

### Files expected

`src/db.js`, `src/api.js`, `public/staff.html`,
`public/assets/js/staff.js`, `public/assets/css/staff.css`,
`public/assets/js/i18n.js`, `scripts/test-v1.js`.

### Test that proves it

`npm.cmd test` asserts:

- a waiter creates a table order and a takeaway order;
- the response and database row carry the waiter's username and display name;
- the total is the sum of saved line prices, not a value sent by the browser;
- the receipt payload contains order number, items, total, staff name, and place;
- kitchen and owner get `403` when they try to create an order;
- an unknown table, empty cart, or finished dish is refused with a stable code;
- the order appears on the board as New.

### Manual phone check

As a waiter, create one table order and one takeaway order. Open the receipt on
the phone: it must show the order number, every item, the total, and your own name.
Print or save it once. Confirm the order appears on the board with the right place.

### Commit

`v1 slice 2: staff order entry and receipt`

---

## 7. Slice 3 — Customer ordering off, kitchen flow, availability

**Goal:** the guest sees a menu but cannot order; staff work New → Preparing →
Ready → Completed; each dish is available, low, or finished.

**Target time:** about 2 hours 15 minutes, split into 3A/3B/3C.

### Step 3A — customer ordering off (~45 min)

1. Add `service.customerOrdering` to config handling, default `false` when absent.
   Set Classic Café's live config to `false` through a small script, without
   printing the file.
2. Refuse `POST /api/orders` with `403 CUSTOMER_ORDERING_OFF` when the setting is
   false. Keep the handler and all ordering code in place.
3. In `guest.js`, hide the add buttons, steppers, order bar, and send flow when
   the flag is off; show a short “menu only — please order with staff” note.
4. Update `scripts/e2e.js` and `scripts/test-hosting.js` fixtures to create orders
   through the staff endpoint, or to enable the flag only inside a test that is
   explicitly testing legacy guest ordering. Add one test that proves the live
   default refuses guest orders.

### Step 3B — kitchen flow (~30 min)

1. Keep database values as they are; change staff-facing copy and labels so the
   fourth status is **Completed**.
2. Enforce status permissions: kitchen and manager can move New → Preparing and
   Preparing → Ready; waiter, kitchen, and manager can move Ready → Completed.
   Owner cannot move anything.
3. Keep the existing back-step for correcting a mis-tap, but require the same
   role rules.

### Step 3C — item availability (~1 hour)

1. Add a single floor-state column `stock_state` with values `available`, `low`,
   `finished`; migrate `sold_out = 1` to `finished`. The menu file's `available`
   flag remains the venue-list flag.
2. Add an availability endpoint for kitchen/manager and return the three states to
   staff and guests. Keep the old sold-out endpoint as a compatibility wrapper
   mapping true → finished, false → available.
3. Replace the binary sold-out switch with a three-state control in the Menu tab.
   Finished blocks a staff order; low warns but allows it.
4. Show clear badges on the guest menu: Low and Finished. No ordering controls
   exist while customer ordering is off.

### Files expected

`src/config.js`, `src/db.js`, `src/api.js`, `public/assets/js/guest.js`,
`public/index.html`, `public/assets/css/guest.css`,
`public/assets/js/staff.js`, `public/staff.html`,
`public/assets/css/staff.css`, `public/assets/js/i18n.js`,
`scripts/e2e.js`, `scripts/test-hosting.js`, `scripts/test-v1.js`.

### Test that proves it

`npm.cmd test` asserts:

- guest `POST /api/orders` returns `403 CUSTOMER_ORDERING_OFF` with the setting
  false, and the guest page contains no send path in that mode;
- waiter cannot move New → Preparing; kitchen can; waiter can move Ready →
  Completed; owner cannot move anything;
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

**Goal:** a manager can correct an order without deleting history, and every
correction is attributable.

**Target time:** about 2 hours.

### Steps

1. Add `voided_at`, `voided_by`, `voided_by_name`, and `void_reason` to `ORDERS`.
   Add an append-only `AUDIT_LOG` table with time, actor username, actor display
   name, action, entity, entity id, reason, and JSON details.
2. Add database triggers that refuse UPDATE and DELETE on `AUDIT_LOG`, so
   append-only is a database rule, not only an API convention.
3. Add `POST /api/orders/:id/void` and `PATCH /api/orders/:id`, manager only. Both
   require a reason. The actor name comes from the session. There is no DELETE
   route.
4. Hide voided orders from the board and sales; show them in history with the
   void marker, name, and reason. Add a manager-only audit list to the History tab.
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
- missing/blank reason returns `400`; waiter, kitchen, and owner get `403`;
- edit writes before/after details to the audit log and preserves existing line
  prices;
- direct UPDATE/DELETE on `AUDIT_LOG` fails at the database level;
- `DELETE /api/orders/:id` is not a route (404);
- voided orders disappear from the board and from sales totals but remain in
  history.

### Manual phone check

As manager, void an order with a reason. Confirm it is still in History, marked
voided, with your name and the reason. Open the audit list and see the same entry.
Confirm there is no delete button anywhere. As a waiter, confirm void/edit actions
are absent.

### Commit

`v1 slice 4: add void/edit reasons and append-only audit log`

---

## 9. Slice 5 — Owner summary, expenses, nightly backup

**Goal:** the owner gets a read-only daily picture, the manager records expenses,
and a backup is taken and proved every night.

**Target time:** about 2 hours, split into 5A/5B.

### Step 5A — summary and expenses (~1 hour 15 min)

1. Add an `EXPENSES` table: local date, amount in minor units, note, creator
   username/name, created time. Add-only in V1; corrections are negative
   adjustments with a note.
2. Add `GET /api/summary` for owner and manager: orders today, sales today, top
   dishes today, top dishes this week, expenses today, and sales minus recorded
   expenses. Use local calendar boundaries, completed non-voided orders, and
   quantity ranking.
3. Add a Summary tab visible to owner and manager. Owner sees it read-only. Manager
   also gets the expense entry form and today's expense list. The line is labelled
   **“Sales minus recorded expenses”** everywhere.
4. Add the section to `scripts/test-v1.js`.

### Step 5B — nightly backup and restore check (~45 min)

1. Add `scripts/nightly.js`: run the existing `scripts/backup.js` with the label
   `nightly`, then run `scripts/restore-check.js` against that exact new folder.
   Exit non-zero if either step fails.
2. Add `npm run nightly`. Document the Windows Task Scheduler command at 02:00
   local time in `README.md`. No in-server timer.
3. Add a test that runs `nightly.js` against a temporary `DATA_DIR` and
   `BACKUP_ROOT`, then confirms the backup opens and restore-check passes.

### Files expected

`src/db.js`, `src/api.js`, `public/staff.html`,
`public/assets/js/staff.js`, `public/assets/css/staff.css`,
`public/assets/js/i18n.js`, `scripts/nightly.js`, `scripts/backup.js`,
`scripts/restore-check.js`, `package.json`, `README.md`,
`scripts/test-v1.js`.

### Test that proves it

`npm.cmd test` asserts:

- owner and manager read the summary; waiter and kitchen get `403`;
- owner cannot POST an expense; manager can;
- a completed order today counts once; a voided order counts zero; a low/finished
  dish can still have sold quantities from before it was marked;
- the summary line uses “Sales minus recorded expenses” and the UI/API never uses
  “profit”;
- top dishes today/week rank by quantity and respect the local week boundary;
- `npm run nightly` writes a `data-backup-*` folder and the restore check exits 0
  against it;
- a deliberately corrupt backup makes the restore check fail non-zero.

### Manual phone check

As owner, open the Summary tab on a phone: orders today, sales today, top dishes
today and this week, and sales minus recorded expenses must be visible with no
edit controls. As manager, add today's expense and confirm the line updates. Next
morning, confirm a new `data-backup-*` folder exists and `npm run restore-check`
says it opens and reads.

### Commit

`v1 slice 5: add owner summary, expenses and nightly backup check`

---

## 10. Out of scope for V1

- Customer accounts, customer names/phones/emails, loyalty, marketing.
- Online payments, card integration, delivery, tips.
- Ingredient-level stock counts, supplier orders, purchase orders.
- Multi-venue, multi-currency, franchise reporting.
- Hardware receipt printers; V1 prints through the browser.
- Real deployment, remote access, HTTPS setup, or hosting changes.
- Renaming every internal database column for cosmetics.
