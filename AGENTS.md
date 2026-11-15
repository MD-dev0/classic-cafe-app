# AGENTS.md — Classic Café V1

This file is the working agreement for every session that touches this repository.
Read it, `PROGRESS.md`, and `docs/V1_PLAN.md` before changing code.

## 1. What this repository actually is

This folder is a copy of the QR ordering showcase, prepared for **Classic Café**.

- It is **not Next.js**. There is no React/Next dependency. `server.js` is a plain
  Node `http` server; the UI is static HTML/CSS/JS under `public/`; the JSON API
  lives in `src/api.js`; SQLite is accessed through Node's built-in `node:sqlite`.
- Runtime is Node 22.5 or newer. There are no runtime npm dependencies.
- The database is `data/orders.db` (WAL mode). Venue data is in `data/config.json`
  and `data/menu.json`. `data/config.json` is gitignored and contains staff
  password hashes.
- The server defaults to port 3000. For this client, run it on **3125**.
- Current branch: `v1-staff-ops`. Stay on it.

## 2. Non-negotiable rules

1. **Stay on `v1-staff-ops`.** Do not create, switch, or rename branches unless the
   owner explicitly asks.
2. **Never push, never change git remotes, never deploy.** Local commits are
   allowed. A commit is not a release.
3. **Never delete files.** This includes backups, old data, screenshots, and
   “unused” code. If something looks disposable, ask first.
4. **Never print, echo, paste, or commit secrets.** That includes `.env` values,
   the contents of `data/config.json`, `data/.session-secret`, and password
   hashes. Scripts may read them; chat output and commits must not contain them.
5. **No customer personal data in V1.** No customer names, phone numbers, emails,
   addresses, payment data, or customer accounts. A free-text kitchen note is not
   a customer profile and must not become one.
6. **Fake data only.** Use clearly fictional staff names, test orders, and test
   expenses. Do not import a real venue's data into this copy.
7. **Hash passwords.** Use the existing scrypt implementation in `src/auth.js`.
   Never store or log a plaintext password. There is **no shared venue password**:
   every account has its own hash, and each person sets their own password at
   first login. Do not use `STAFF_PASSWORD_HASH` for Classic Café; it replaces
   every account's hash with one shared credential.
8. **Check permissions on the server.** Hiding a tab in the browser is not access
   control. Every protected route must check the signed-in role in `src/api.js`
   (or a helper it calls) before doing work.
9. **Venue details stay in config.** Brand, currency, languages, locations, staff
   accounts, and the customer-ordering switch belong in `data/config.json` (or its
   committed example), not hard-coded in pages.
10. **Never delete an order.** Void and edit are additive: keep the row, record a
    reason, and record who did it.
11. **The audit log is append-only.** No update or delete of audit entries. It
    must cover: order created, every status change, void, edit, availability
    change, expense added, and login success and failure. Edits store before and
    after values, not just “edited”. Never record a password or password hash in
    the audit log.
12. **Call it “sales minus recorded expenses”, never profit.** This includes UI
    copy, API field names, tests, and comments.
13. **Run tests after every change.** At minimum `npm.cmd test`. Run
    `npm.cmd run test:e2e` against a live server before calling a slice done.
14. **One change at a time.** Show the plan before changing code. Edit only the
    lines needed. Never rewrite a whole existing file.
15. **Update `PROGRESS.md` and commit at the end of each slice.** Do not tick a
    slice until its test passes and the manual phone check is done.
16. **Ask before any decision not already written down.** Proposed defaults live
    in `docs/V1_PLAN.md`; they are not approved until the owner says so.

## 3. V1 scope — nothing more

V1 is exactly:

- Per-person staff accounts with roles: **waiter, kitchen, manager, owner
  (view-only)**. Accounts are created by a script, not an in-app screen. Each
  person sets their own password at first login; there is no shared password.
  Repeated failed logins lock the account temporarily.
- Customer ordering is **off** through `service.customerOrdering: false`; the
  server must reject guest order submissions even if the cart UI is bypassed.
- Staff create orders, table or takeaway, stamped with the staff member's name.
- A receipt showing order number, items, total, and staff name.
- Kitchen statuses: **New → Preparing → Ready → Completed**.
- Item availability: **available / low / finished**.
- Void or edit only with a reason and a name; never delete.
- An audit log covering every event listed in rule 11.
- Owner view-only summary: orders today, sales today, top dishes today and this
  week, and **N orders still open** next to sales.
- Manager daily expenses, shown as **sales minus recorded expenses**; every row
  is stamped with the manager's name and time.
- Nightly backup plus a restore check that runs right after each backup. Time,
  backup folder, and USB copy folder are configurable; a missed run can be
  documented to start as soon as possible.

Status mapping: the database keeps `delivered` and `delivered_at`; every
staff-facing label, receipt line, and history wording says **Completed**.

Out of scope for V1: customer ordering, customer accounts, customer data,
payments, delivery, loyalty, stock counts, supplier purchasing, multi-venue,
printing hardware integration, real deployment.

## 4. Roles (confirmed)

Roles are canonical lowercase keys, not display strings. Confirmed matrix:

| Action | Waiter | Kitchen | Manager | Owner |
|---|---|---|---|---|
| Sign in | yes | yes | yes | yes |
| View all active orders | yes | yes | yes | no |
| View sales totals | no | no | yes | yes |
| Create table/takeaway order | yes | no | yes | no |
| Move New → Preparing | no | yes | yes | no |
| Move Preparing → Ready | no | yes | yes | no |
| Move Ready → Completed | yes | yes | yes | no |
| Set item availability | no | yes | yes | no |
| View order history | yes | yes | yes | no |
| Void or edit an order | no | no | yes | no |
| Record daily expenses | no | no | yes | no |
| View owner summary | no | no | yes | yes |
| View audit log | no | no | yes | no |
| Change venue settings | no | no | yes | no |
| Print QR sheet | no | no | yes | no |

Any waiter may mark **any** Ready order Completed, not only one they created.
Waiters cannot edit or void any order. Sales totals are visible only to the
manager and owner. The owner must never receive a write permission. The server
must reject owner writes even if a request is sent by hand. Legacy free-text roles
such as `Head waiter` need a documented mapping; unknown roles get no access.

## 5. Commands (Windows CMD)

```cmd
cd C:\Users\user\Synctect-Clients\classic-cafe-app
set PORT=3125
npm.cmd start
```

```cmd
npm.cmd test
npm.cmd run test:hosting
npm.cmd run test:e2e
```

`test:e2e` defaults to `http://localhost:3100`; set `BASE=http://localhost:3125`
when the server is on 3125. It needs `STAFF_PASSWORD` set locally. Never paste the
value into chat, a file, or a commit.

## 6. Where things live

- `server.js` — static routing, QR redirects, boot, port selection, WAL checkpoint.
- `src/api.js` — every JSON route and the current staff-only gate.
- `src/auth.js` — scrypt hashing, sessions, cookies, signed-in staff lookup.
- `src/db.js` — schema, migrations, menu seed, orders, settings, stock.
- `src/config.js` — reads config/menu from `data/`, env overrides.
- `public/staff.html`, `public/assets/js/staff.js` — staff board, menu, history,
  codes, profile.
- `public/history.html`, `public/assets/js/history.js` — standalone history page.
- `public/print.html`, `public/assets/js/print.js` — printable QR sheet.
- `public/index.html`, `public/assets/js/guest.js` — guest menu/ordering.
- `data/config.json`, `scripts/add-staff.js` — per-person accounts created by
  script; the live config is never printed.
- `scripts/backup.js`, `scripts/restore-check.js`, `scripts/nightly.js`,
  `scripts/install-nightly-backup.js` — backup, restore proof, scheduled wrapper,
  and the Task Scheduler installer.
- `scripts/e2e.js`, `scripts/test-hosting.js`, `scripts/test-v1.js` — tests.

## 7. Definition of done for V1

V1 is done only when all five slices in `PROGRESS.md` are ticked, `npm.cmd test`
passes, the live end-to-end suite passes, the audit log covers every required
event, and the owner has done each slice's manual phone check. No slice is “done”
because the code looks right.

## 8. Decisions and next step

The owner confirmed the planning defaults on 2026-11-15 with the changes recorded
in `docs/V1_PLAN.md` §3. Slice 1 code has not started. The owner must approve the
Slice 1 plan before any code changes.
