# AGENTS.md — Classic Café V1

This file is the working agreement for every session that touches this repository.
Read it, `PROGRESS.md`, and `docs/V1_PLAN.md` before changing code.

## 1. What this repository actually is

This folder is a copy of the QR ordering showcase, prepared for **Classic Café**.

- It is **not Next.js**. There is no React/Next dependency. `server.js` is a plain
  Node `http` server; the UI is static HTML/CSS/JS under `public/`; the JSON API
  lives in `src/api.js`; SQLite is accessed through Node's built-in `node:sqlite`.
- Runtime is Node 22.5 or newer. There are no runtime npm dependencies.
- The database is `data/orders.db` (WAL mode). It holds orders, the audit log and
  **staff accounts**, because passwords change while the server is running. Venue
  data (brand, currency, languages, locations, the customer-ordering switch) is in
  `data/config.json`, and the menu in `data/menu.json`. `data/config.json` is
  gitignored and is never printed.
- The server defaults to port 3000. For this client, run it on **3125**.
- Current branch: `v1-staff-ops`. Stay on it.

## 2. Non-negotiable rules

1. **Stay on `v1-staff-ops`.** Do not create, switch, or rename branches unless the
   owner explicitly asks.
2. **Never push, never change git remotes, never deploy.** Local commits are
   allowed. A commit is not a release.
3. **Never delete files.** This binds the agent: never run a delete command, and
   never remove backups, old data, screenshots, or “unused” code. The owner may
   delete a throwaway preview folder outside the repository by hand; the agent
   never runs delete commands. If something looks disposable, ask first.
4. **Never print, echo, paste, or commit secrets.** That includes `.env` values,
   the contents of `data/config.json`, `data/.session-secret`, and password
   hashes. Scripts may read them; chat output and commits must not contain them.
5. **No customer personal data in V1.** No customer names, phone numbers, emails,
   addresses, payment data, or customer accounts. A free-text kitchen note is not
   a customer profile and must not become one.
6. **Fake data only.** Use clearly fictional staff names, test orders, and test
   expenses. Do not import a real venue's data into this copy.
   A demo venue pack may use a client's public menu, address, hours and phone,
   never staff or customer data.
7. **Hash passwords.** Use the existing scrypt implementation in `src/auth.js`.
   Never store or log a plaintext password. There is **no shared venue password**:
   every account has its own hash in the `STAFF` table, and each person sets their
   own password at first sign-in. Do not use `STAFF_PASSWORD_HASH` for Classic
   Café; it replaces every account's hash with one shared credential.
8. **Check permissions on the server.** Hiding a tab in the browser is not access
   control. Every protected route must check the signed-in role in `src/api.js`
   (or a helper it calls) before doing work.
9. **Venue details stay in config.** Brand, currency, languages, locations and the
   customer-ordering switch belong in `data/config.json` (or its committed
   example), not hard-coded in pages. Staff accounts are the exception: they live
   in the database, because a password changes while the server is running.
10. **Never delete an order.** Void and edit are additive: keep the row, record a
    reason, and record who did it.
11. **The audit log is append-only.** No update or delete of audit entries. It
    must cover: order created, every status change, void, edit, availability
    change, receipt printed (`receipt.printed`), receipt reprinted
    (`receipt.reprinted`, with the print number), expense added, and login success
    and failure. Printing from the browser's own menu is not recorded; the receipt
    page's Print button is the supported path. Edits store before and after values,
    not just “edited”. Never record a password or password hash in the audit log.
    Guest orders are a recorded exception only until 3A: the guest endpoint is
    switched off in 3A, nothing is deployed before then, and guest ordering must
    write an `order.created` audit entry before it is ever enabled for any venue.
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
17. **Customers can never place an order.** From Slice 3A on,
    `service.customerOrdering` is on only for the literal value `true`; missing,
    false, or anything else means off. While it is off the server refuses the
    guest order endpoint, even for a hand-made request, and the guest page shows
    no cart and no send button. Only a signed-in staff account whose role allows
    it can create an order. Until 3A the guest endpoint exists for development and
    tests only: nothing is exposed or deployed (rules 21 to 26). The old
    guest-ordering code stays, unreachable while the flag is off.
18. **Password recovery never reveals a password.** Anyone signed in may change
    their own password by entering the current one. A manager may reset a waiter or
    kitchen account and may unlock a locked account; the one-time temporary
    password is shown once, stored only as a hash, and never written to a log. The
    person chooses a new password at their next sign-in. A manager's own reset is
    done on the café PC with `scripts/set-password.js`. Every reset and unlock is
    audited: who did it, for whom, and when.
19. **Passwords are simple and never expire.** A password is at least 8
    characters. There are no complexity rules, no forced rotation and no expiry.
    The minimum is checked on the server, not only in the form.
20. **Temporary passwords expire.** A temporary password from
    `scripts/add-staff.js` or from a manager reset stops working as soon as the
    person sets their own password, and also expires after 7 days whether it has
    been used or not. It is shown once, stored only as a scrypt hash, and never
    written to a log, the audit log, or a commit.
21. **Nothing goes live before the Slice 3A flip.** The app must not be exposed
    to the café network, deployed, or shown to the café or the company until 3A
    is done and checked: `service.customerOrdering` is `false`, the guest order
    endpoint refuses every caller, and the guest page has no cart and no send
    button. Until then this copy runs on a development machine only. The flip
    stays in 3A for exactly this reason.
22. **Stage files by name.** When committing, stage only the specific files you
    changed, by name (for example `git add src/api.js PROGRESS.md`). Never use
    `git add -A` or `git add .`; untracked files at the repo root must not be
    swept into a commit.
23. **Never expose demo data or live customer ordering.** The app must never be
    reachable from the internet or from the café network if it has demo or
    showcase accounts, or while `service.customerOrdering` is on. Either
    condition blocks exposure.
24. **Staff devices use the private staff Wi-Fi, never the customer Wi-Fi.** On
    the café PC, staff phones and the PC connect over the private staff network,
    because passwords cross plain HTTP on the local network. There is no HTTPS
    in V1.
25. **A free or foreign server holds fake data only.** Until the owner decides
    otherwise, a free host, a shared host, or any server outside the café may
    hold only fake data: no real staff accounts, no real orders, no real
    expenses.
26. **Stay portable.** Every server and venue setting comes from environment
    variables or config (`PORT`, `HOST`, `DATA_DIR`, and the venue config), never
    from code that only works on one host. With no `HOST`, the server listens on
    `127.0.0.1` only; the café start script sets `HOST=0.0.0.0` explicitly.
27. **New Slice 2 receipt and composer labels are English only.** This is a
    recorded exception for V1. Keep every new English string in one clearly named
    constants block so translating later is one edit. Do not add partial keys to
    `data/config.example.json`, and do not invent translations.

## 3. V1 scope — nothing more

V1 is exactly:

- Per-person staff accounts with roles: **waiter, kitchen, manager, owner
  (view-only)**. Accounts are created by a script, not an in-app screen. Each
  person sets their own password at first sign-in; there is no shared password.
  Repeated failed logins lock the account, and a manager can unlock it.
- Password recovery without email or phone: change your own password with the
  current one; a manager resets waiters and kitchen and hands over a one-time
  temporary password; a manager's own reset uses a script on the café PC.
- Customer ordering is **off** and **fails closed**: missing or anything other
  than `true` counts as off. The server rejects guest submissions however they are
  sent, and the guest page has no cart and no send button.
- Staff create orders of type **table or takeaway only**, stamped with the staff
  member's username and display name. The staff endpoint rejects `room`; the
  database may still hold `room` for legacy guest orders and hotel mode (V4).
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

Status mapping: the database keeps `delivered` and `delivered_at`. Every
staff-facing label, receipt line, and history wording becomes **Completed** in
Slice 3B, not before. Until 3B the board and history say **Delivered**, and the
receipt prints no status.

Out of scope for V1: customer ordering, customer accounts, customer data,
payments, delivery, loyalty, stock counts, supplier purchasing, multi-venue,
printing hardware integration, real deployment.

## 4. Roles (confirmed)

Roles are canonical lowercase keys, not display strings. Confirmed matrix:

| Action | Waiter | Kitchen | Manager | Owner |
|---|---|---|---|---|
| Sign in | yes | yes | yes | yes |
| Change own password | yes | yes | yes | yes |
| View all active orders | yes | yes | yes | no |
| View sales totals | no | no | yes | yes |
| Create table/takeaway order | yes | no | yes | no |
| Open and print a receipt | yes | no | yes | no |
| Move New → Preparing | no | yes | yes | no |
| Move Preparing → Ready | no | yes | yes | no |
| Move Ready → Completed | yes | no | yes | no |
| Set item availability | no | yes | yes | no |
| View order history | yes | yes | yes | no |
| Void or edit an order | no | no | yes | no |
| Record daily expenses | no | no | yes | no |
| View owner summary | no | no | yes | yes |
| View audit log | no | no | yes | no |
| Change venue settings | no | no | yes | no |
| Print QR sheet | no | no | yes | no |
| Reset a waiter/kitchen password | no | no | yes | no |
| Unlock a locked account | no | no | yes | no |
| Reset a manager password | no | no | script on the café PC | no |

Any waiter may mark **any** Ready order Completed, not only one they created.
Waiters cannot edit or void any order. Sales totals are visible only to the
manager and owner. The owner must never receive a write permission. The server
must reject owner writes even if a request is sent by hand. Legacy free-text roles
such as `Head waiter` need a documented mapping; unknown roles get no access.

A manager may reset only waiter and kitchen accounts. A manager account is reset
with `scripts/set-password.js` on the café PC, which also clears a lock. The owner
has no account-management permission at all. No one can read another person's
password: a reset replaces it with a one-time temporary password.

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

- `server.js` — static routing, the `/staff/receipt` page route, QR redirects,
  boot, port selection, WAL checkpoint.
- `src/api.js` — every JSON route and the current staff-only gate.
- `src/auth.js` — scrypt hashing, sessions, cookies, signed-in staff lookup from
  the `STAFF` table.
- `src/db.js` — schema, migrations, menu seed, orders, staff accounts, audit log,
  settings, stock.
- `src/config.js` — reads config/menu from `data/`, env overrides.
- `public/staff.html`, `public/assets/js/staff.js` — staff board, order composer,
  menu, history, codes, profile.
- `public/history.html`, `public/assets/js/history.js` — standalone history page.
- `public/print.html`, `public/assets/js/print.js` — printable QR sheet.
- `public/receipt.html`, `public/assets/js/receipt.js`,
  `public/assets/css/receipt.css` — printable staff order receipt, 80 mm roll or
  A4 through the browser.
- `public/index.html`, `public/assets/js/guest.js` — guest menu/ordering.
- `data/config.json` — venue data only (brand, currency, languages, locations,
  `service.customerOrdering`); never printed.
- `scripts/add-staff.js`, `scripts/set-password.js` — create an account with a
  one-time temporary password; reset a password and clear a lock on the café PC.
- `scripts/backup.js`, `scripts/restore-check.js`, `scripts/nightly.js`,
  `scripts/install-nightly-backup.js` — backup, restore proof, scheduled wrapper,
  and the Task Scheduler installer.
- `scripts/e2e.js`, `scripts/test-hosting.js`, `scripts/lint-data.js`,
  `scripts/test-v1.js` — tests and data lint.

## 7. Definition of done for V1

V1 is done only when all five slices in `PROGRESS.md` are ticked, `npm.cmd test`
passes, the live end-to-end suite passes, the audit log covers every required
event, and the owner has done each slice's manual phone check. No slice is “done”
because the code looks right.

Before any app update on the café PC, back up `orders.db` and run the restore
check first.

## 8. Decisions and next step

The owner confirmed the planning defaults on 2026-11-15, and approved the Slice 1
plan the same day with the additions recorded in `docs/V1_PLAN.md` §3 (simple
passwords, 7-day temporary passwords, the 3A go-live rule). Slice 1 is done
(2026-11-19) and Slice 2 is in progress; `PROGRESS.md` records the current
sub-step.
