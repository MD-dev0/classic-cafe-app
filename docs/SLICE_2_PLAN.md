# Slice 2 plan: staff order entry, receipt and reprint audit

Status: approved plan, decisions final. Written so a new session with no memory can build it.

Start every session by reading AGENTS.md, docs/V1_PLAN.md, PROGRESS.md, docs/PASSWORDS.md and this file. Confirm the folder (classic-cafe-app), the branch (v1-staff-ops), a clean working tree, and that Slice 1 is marked done in PROGRESS.md. If any of that is untrue, stop and say so.

Source: OpenCode's own Slice 2 plan and its 12 conflicts, with the owner's decisions applied. The decisions below win wherever anything else disagrees. Function, table and file names come from OpenCode's earlier reading of the code. Before editing, re-read the code and report any name that does not match. Do not guess.

Working rules for this slice: plain text replies, no question pop-ups; stop after each part and report what changed, which files, the test result and the commit; stage files by name only (never `git add -A` or `git add .`); one commit per part; update PROGRESS.md in each commit; never push; never change remotes; never print secrets.

## Final decisions

1. Staff order types: Table and Takeaway only. No room picker. Place choices come from config; the composer offers only configured tables. The Classic Café config will list tables and no rooms (set at go-live); until then the demo config still lists rooms. The staff endpoint rejects type "room". The database may still hold "room" for legacy guest orders and hotel mode (V4).
2. Availability stays two-state in Slice 2 (available / sold out; staff label "Finished"). No stock_state column, no low warning, no Menu-tab change: that is Slice 3 (3C). The staff order route refuses a finished dish on the server with SOLD_OUT. Waiters may read the stock list (the composer needs it) but cannot change availability.
3. Receipts: only waiter and manager can read or print one (kitchen and owner get 403). Only staff-created orders have receipts; an order with no created_by returns RECEIPT_NOT_AVAILABLE. "Staff: not recorded" never appears.
4. Print and reprint: the receipt page's Print button calls POST /api/orders/:id/print. The count and the audit insert happen in one transaction, so two simultaneous first taps cannot both be "first". First tap logs receipt.printed; later taps log receipt.reprinted with print_number. The browser print dialog opens only after the server confirms the record; if recording fails, show an error and do not print. Opening a receipt does not count; a cancelled print dialog still counts. A reprint prints a REPRINT banner and the reprint time.
5. Receipt text: "Order receipt, not a tax invoice" exactly, order number, place (Table n or Takeaway), order time, items, quantities, line totals, total in the configured currency, and "Taken by <staff name>" (not "Served by"). No status, no tax number, no customer fields. Order-number prefix and brand come from config, never a hard-coded GH-. 80 mm roll by default, A4 selectable.
6. Languages: new receipt and composer labels are English only in V1, as a documented exception. Keep every new English string in one clearly named constants block so translating later is one edit. Do not add partial keys to data/config.example.json and do not invent translations. Add explicit, narrow exceptions to the English-literal e2e checks rather than weakening them.
7. "Completed" wording stays in Slice 3B. The receipt prints no status. Board and history keep saying Delivered until 3B.
8. Audit: receipt.printed and receipt.reprinted join the required event list in AGENTS.md rule 11. Guest orders stay unaudited in Slice 2: the guest endpoint is switched off in 3A and nothing is deployed before then. This is a recorded exception, and guest ordering must get an order.created audit before it is ever enabled for any venue.
9. Guest endpoint: the only allowed change is writing order_type from the resolved location. All existing guest e2e tests must pass unchanged.
10. e2e keeps using the manager test account. Slice 2 role checks live in scripts/test-v1.js.
11. Three commits, one per part, each updating PROGRESS.md (2A done, 2B done, 2C code complete awaiting owner checks). Slice 2 is ticked only after the owner reports the phone check passed.

## Part 2A: data, server, audit and tests (no UI)

Goal: the server can accept a staff order, stamp it with the signed-in person, refuse a finished dish, and return everything a receipt needs.

### Changes

1. src/db.js
   - Add ORDERS.order_type (`table`, `room`, `takeaway`; default `table`). Backfill existing rows from the configured locations: a configured room becomes `room`, everything else `table`.
   - Add ORDERS.created_by (username snapshot) and ORDERS.created_by_name (display-name snapshot), both nullable. Guest orders keep both null. No foreign key: the order keeps the name even if the account is later removed.
   - Add readOrder(id) so a receipt reads one order directly instead of the newest-200 board query.
   - Add order_type, created_by and created_by_name to the shared orderWithLines() result.
   - Add an index on AUDIT_LOG for receipt-print lookup (subject and action; use the real column names).
   - No stock_state column and no change to sold_out.

2. src/api.js: POST /api/staff/orders (roles: waiter, manager)
   - Anonymous gets 401. Kitchen, owner and unknown role get 403 before the handler runs.
   - Body: { type, location, items: [{ id, quantity }], note }. The client cannot choose the staff name, price, total or creator; such fields are ignored.
   - type must be `table` or `takeaway`. `room` and anything else is rejected with a stable code. A table must be a configured table. Takeaway has no location, and a location sent with takeaway is rejected.
   - Reject: empty cart, quantity below 1 or above 50, unknown, retired or unavailable dish, a finished dish (409 SOLD_OUT), a note over service.noteCharacterLimit (refuse, never truncate).
   - Copy the current menu price onto every line and compute the total from those saved lines.
   - Allocate the order number, insert the order and its lines, and write the `order.created` audit entry in one synchronous BEGIN IMMEDIATE transaction. No await between allocation and commit. If anything fails, nothing is written.
   - The order-number prefix comes from config. Find the key; do not hard-code a prefix.
   - Store no quoted wait and no guest language for a staff order. History shows "not recorded".
   - Ignore and store nothing from customer_name, phone, email or address.
   - The audit row records username, name, role, order id, type, place, item count and total. No secrets.

3. src/api.js: receipt read and print (roles: waiter, manager)
   - GET /api/orders/:id returns what a receipt needs: order number, type, place, order time, lines (quantity, unit price, line total), total, currency, brand, created_by_name. 404 for an unknown order. RECEIPT_NOT_AVAILABLE when the order has no created_by. A read writes no audit row.
   - POST /api/orders/:id/print runs in one BEGIN IMMEDIATE transaction: count the earlier receipt.printed and receipt.reprinted rows for the order. If none, insert receipt.printed with print_number 1. Otherwise insert receipt.reprinted with the next print_number. Return { reprint, print_number, at }. The audit row names the signed-in person, role, order and time. Same RECEIPT_NOT_AVAILABLE and 404 rules.
   - Opening a receipt does not count. A cancelled print dialog still counts. Printing from the browser menu is not recorded; the page's Print button is the supported path.

4. Roles for the stock list
   - A waiter may read the stock list (GET /api/menu/stock or its real name). Availability writes stay kitchen and manager only. Owner gets 403 on both.

5. Guest endpoint (POST /api/orders)
   - Only change: write order_type from the resolved location. Nothing else. Guest orders keep no staff stamp and are never receipted.

Files touched: src/db.js, src/api.js, scripts/test-v1.js, PROGRESS.md. Do not touch anything under public/ (that is 2B).

### Tests (add to scripts/test-v1.js)

1. Anonymous 401; kitchen, owner and unknown role 403 on staff order creation, receipt read and print; no row written.
2. A waiter creates a table order: the response and database row carry the waiter's username and name, type `table`, the place, status `new`, and a server-computed total.
3. A waiter creates a takeaway order: no table, no customer fields.
4. Client-sent unit_price, total and created_by are ignored.
5. An unknown, retired or unavailable dish is refused; a finished dish is refused with SOLD_OUT; the order count is unchanged (no half-written order).
6. Type `room` is rejected. A table not in config, a takeaway with a table, an empty cart, quantity 0 and 51, and an over-long note are refused with stable codes.
7. Two logged-in staff create orders at the same time: both are saved, the numbers differ, each row has the correct creator, both appear on the board, and two order.created audit rows exist.
8. Receipt read returns number, items, quantities, line totals, total, staff name, place and time. An unknown id gives 404. Kitchen and owner get 403.
9. The first print records receipt.printed (print_number 1). A read adds nothing. The second print records receipt.reprinted (print_number 2). Both audit rows carry the actor name and time.
10. Two simultaneous first print taps on the same order produce exactly one receipt.printed and one receipt.reprinted.
11. A guest order still works, keeps no staff stamp, and returns RECEIPT_NOT_AVAILABLE on read and print.
12. A waiter can read the stock list but cannot change availability. Kitchen and manager can change it. Owner can do neither.
13. AUDIT_LOG still refuses UPDATE and DELETE, and no secret-shaped key appears in the new rows.
14. All existing guest e2e checks are untouched and still pass.

### Verification

The whole `npm.cmd test` chain must pass (check-deps, check-order-ids, verify-qr, lint-data, test-hosting, check-staff-narrow, test-v1).

Stop after 2A and report. Do not start 2B.

Commit: `v1 slice 2a: add staff order creation, receipt data and print audit`

## Part 2B: composer, printable receipt, board and history

Goal: a waiter or manager can build an order on a phone, send it, and print or reprint the receipt.

### Changes

1. Order composer in the Orders tab
   - A "New order" button, visible only to waiter and manager.
   - A sheet with Table / Takeaway, a table picker from config (tables only, no room picker), dish search, plus and minus quantity steppers, a running total, a kitchen note and Send.
   - Finished dishes are disabled and labelled "Finished".
   - If the menu was stale, show the server refusal by dish name and refresh the stock list.
   - No customer name, phone or address field anywhere. A takeaway order is identified by its order number only.
   - The note is for the kitchen and is not printed on the customer receipt. The limit comes from service.noteCharacterLimit; over-limit is refused, never truncated.
   - After Send, go to the receipt page. The receipt page has "New order" and "Back to board" buttons.

2. Receipt page /staff/receipt?id=...
   - New files: public/receipt.html, public/assets/js/receipt.js, public/assets/css/receipt.css, and a route in server.js.
   - Shows the brand (from config), the exact line "Order receipt, not a tax invoice", order number (prefix from config), place (Table n or Takeaway), order time, items, quantities, line totals, total in the configured currency, and "Taken by <name>". No status, no tax number, no customer fields.
   - 80 mm roll by default and an A4 toggle. The print stylesheet sets the matching @page size and width.
   - The Print button calls POST /api/orders/:id/print first. The browser print dialog opens only after the server confirms. If recording fails, show an error and do not print. Printing happens only on a button tap, never automatically.
   - A reprint adds a REPRINT banner and the reprint time (the server's `at`) to the printed page.
   - Refusal states: signed out, wrong role, unknown order, guest order (RECEIPT_NOT_AVAILABLE), forced password change. The page shell contains no order data.

3. Board and history
   - A Takeaway label and place filter. A takeaway order never appears under Tables.
   - A small "by <name>" line on staff-created cards.
   - A "Receipt" link on open cards and history rows, for waiter and manager only, so an order can be reprinted before it is completed.
   - Lane and history labels still say Delivered until 3B.

4. Strings
   - Every new English label lives in one clearly named constants block. No partial keys in data/config.example.json. No invented translations.
   - e2e English-literal checks get narrow exceptions for the exact disclaimer and "REPRINT". No other weakening.

Files touched: server.js, public/staff.html, public/assets/js/staff.js, public/assets/css/staff.css, public/receipt.html, public/assets/js/receipt.js, public/assets/css/receipt.css, public/history.html, public/assets/js/history.js, public/assets/css/history.css, scripts/e2e.js, scripts/lint-data.js, PROGRESS.md.

### Tests

- e2e static checks: the receipt page is served; the exact disclaimer is present; REPRINT is present; the New order control is present; no customer name or phone field in the composer.
- lint-data.js scans the new receipt files.
- `npm.cmd test` stays green.
- No live phone check in 2B.

Stop after 2B and report.

Commit: `v1 slice 2b: add staff order composer and printable receipt`

## Part 2C: docs, live verification and phone check

1. Update docs/V1_PLAN.md section 6, README.md (receipt printing), PROGRESS.md (Slice 2 "code complete, awaiting owner checks", not ticked), and AGENTS.md only if a rule changed.
2. Add live e2e checks as the manager test account against a throwaway DATA_DIR: staff order creation, receipt read, first print, reprint, and the audit rows. The existing guest-order e2e checks stay untouched.
3. Report exact test results and give the phone check below. Do not tick Slice 2. The owner ticks it after the check passes.

Files touched: docs/V1_PLAN.md, README.md, PROGRESS.md, scripts/e2e.js, and AGENTS.md only if a rule changed.

Commit: `v1 slice 2c: document and verify staff order entry`

## Receipt layout (example with fake data)

```text
CLASSIC CAFÉ                     (brand from config)
Order receipt, not a tax invoice

Order    <prefix><number>
Table 4                          (or: Takeaway)
Ordered  14:32

2 x Item A                120.00
1 x Item B                650.00
--------------------------------
Total                     770.00

Taken by Winta
```

On a reprint, "REPRINT" and the reprint time appear above the order number. Amounts come from the saved line prices, never today's menu. No tax number, no invoice wording, no customer data, no status, no kitchen note. 80 mm roll and A4 through the browser only; no hardware integration.

## Phone check (owner, after 2C)

Use a throwaway DATA_DIR from scripts/preview-setup.js. For a phone, use your own home Wi-Fi only, never the café network, following the optional section in docs/PASSWORDS.md, and stop the server afterwards.

1. Sign in as a waiter. New order is visible. Kitchen and owner do not see it.
2. Create a table order: pick a table, search a dish, add two, type a note, check the total, Send. The receipt opens.
3. The receipt shows the order number, table, items, quantities, total, your name, the order time and the exact disclaimer. The kitchen note is not printed.
4. Print or save as PDF at 80 mm. Switch to A4 and print again. The second print says REPRINT.
5. Back on the board the order is New, with the right table and your name.
6. Create a takeaway order. There is no table picker and no customer field. The receipt says Takeaway.
7. As kitchen or manager, mark a dish Finished. The waiter's composer disables it. A forced request is refused (the automated test covers this).
8. The owner has no Orders tab, no New order button and no receipt access.

There is no room option anywhere and no "low" state until 3C.

## Open items and known gaps

- Guest orders are unaudited until 3A (recorded exception in AGENTS.md rule 11).
- Printing from the browser's own menu is not recorded.
- Void, edit and VOID receipts are Slice 4.
- Find the config key for the order-number prefix and the brand; do not hard-code them.
- Old guest orders have no receipt (RECEIPT_NOT_AVAILABLE).
- Ask the café manager (not blocking): do they issue tax receipts from a fiscal machine, what printer and paper do they have, and how many tables are there and what are they called.
