# Classic Café V1 — café trial runbook

Status: **persistent café trial, not the live V1 install.** Written on 2026-11-23
against commit `6105c49`; updated on 2026-12-26 for commit `3d23161`.
Updates: 2026-11-24 boot output/data-folder count, real-username warning, section
13 refused sign-in and section 4.1 table list; 2026-11-25 nightly backup,
retention, USB copy, exit codes, empty-backup rule and restore-copy rehearsal;
2026-11-26 `--qr-base`, 20 table cards, exact public card URL, six cards per A4,
café hours and hidden footer demo line; 2026-12-26 integrated guest menu at `/`
with the old page at `/classic-guest`, the pack's 20-table layout and
`https://classic.synctect.com` QR base, three-state availability, manager
price/photo screens, and backup/restore preserving `menu-photos` and
`menu-versions`. Nothing is deployed.

This runbook is for a fresh Windows café PC that will run the Classic Café trial
on the café's private staff network. It covers setup, the daily backup, adding a
person, password recovery, unlocking, safe updates, and the paper fallback.

It is deliberately based on what this repository actually contains. Where a step
could not be tested here, it says **unverified**. No command in this file is a
made-up application command.

---

## 1. What the trial is, and what it is not

The trial is a **separate, persistent data folder** outside the application
folder. It holds:

- `config.json` and `menu.json` copied from `demo/classic-cafe/`;
- `orders.db`, which holds orders, the audit log and the staff accounts;
- optional `menu-photos/` and `menu-versions/` created by manager photo editing
  through the staff Menu tab;
- `.session-secret`, created by the server;
- `.classic-cafe-trial.json`, the marker written by `scripts/trial-setup.js`.

`scripts/trial-setup.js` installs the Classic Café demo pack: **20 tables**
(`T1`–`T20`, labels `Table 1`–`Table 20`) by default, no rooms, English only,
birr, ticket prefix `CC`, `qr.baseUrl` `https://classic.synctect.com`, and
`service.customerOrdering: false`. The pack's `menu.json` has **116 dishes in 17
sections**; the guest menu supplies photos for **107** of them, and the staff
Menu tab maps those through the guest menu-data while **9** dishes without a
guest photo stay on a neutral placeholder. Customers can read the integrated
guest menu at `/` but cannot send an order; only signed-in staff create table or
takeaway orders. `--tables`, `--tables-file` and `--qr-base` can override the
table list or QR address for a **new** folder only.

Every table card carries `BASE/?t=ID`, for example
`https://classic.synctect.com/?t=T6`. The café hours are
**7:00 AM - 10:00 PM** in `brand.hours` in all four language slots.
`demo/classic-cafe/menu-source.txt` is a raw copy of the old page and still says
8:00 AM; the app never reads it, and it is not edited. The trial pack leaves
`copy.guest.demoNote` empty, so the guest footer does not show the DEMO line.
That is separate from `DEMO_MODE=1`, which controls the header and confirmation
warning.

The trial is **not**:

- a deployment to the internet;
- the finished V1. The three-state availability (Slice 3C) and manager
  price/photo screens are built and tested; Slice 4 (void/edit and the manager
  audit-list UI) and the Slice 5 owner summary and expenses are **not built**.
  The Slice 5 nightly backup command **is** built, and backup/restore preserves
  `menu-photos` and `menu-versions`; see section 9. No "Sales minus recorded
  expenses" report exists yet;
- encrypted. V1 has no HTTPS, so passwords cross the local network as plain HTTP.
  That is why the server must stay on the private staff Wi-Fi, never the
  customer Wi-Fi and never the internet;
- a place for customer names, phone numbers, emails or addresses. V1 collects no
  customer personal data.

Do not point `DATA_DIR` at the application folder, at `data/`, or at a real
venue's database. `scripts/trial-setup.js` refuses a folder inside the checkout
for exactly that reason.

---

## 2. Set up the Windows PC

### 2.1 Install Node.js

1. Read `.node-version` in the application folder. It contains **24.21.0**.
2. Install Node.js **24.21.0** for Windows from the official Node.js download
   page. The minimum this build supports is **22.5.0** (`package.json` engines).
3. Open a new CMD window and check:

   ```cmd
   node --version
   npm.cmd --version
   ```

   `node --version` must print `v24.21.0`. If it prints another version, the
   command is finding a different Node install; fix the PATH before continuing.
   **Unverified:** the installer screens and the exact download page on the café
   PC.

### 2.2 Put the app on the PC

1. Unzip the application to `C:\classic-cafe-app`. Use File Explorer
   (right-click the zip, **Extract All**) or PowerShell `Expand-Archive`. The
   archive name and its top-level folder depend on how the build was delivered.
   **Unverified:** the archive layout and the extraction UI.
2. Confirm these files exist in `C:\classic-cafe-app`:

   ```cmd
   dir C:\classic-cafe-app\server.js
   dir C:\classic-cafe-app\package.json
   dir C:\classic-cafe-app\.node-version
   ```

3. No `npm install` is needed to run the server or the tests. The application has
   no runtime dependencies. The dev-only QR cross-check is skipped when `qrcode`
   is absent; `sharp` is used only by the photo-import script, which is not part
   of the server or the tests. This was verified by running `npm.cmd test` with
   no `node_modules` folder.

### 2.3 Give the PC a stable LAN address

A phone must keep reaching the same address. Ask the router to reserve one IPv4
address for the café PC (DHCP reservation), or set a fixed address outside the
router's pool. Find the current address with:

```cmd
ipconfig
```

Use the **IPv4 Address** of the staff Wi-Fi adapter. **Unverified:** the router's
reservation screen and the address on the café network.

### 2.4 Set the Windows network profile to Private

On the staff Wi-Fi, open **Settings → Network & internet → Wi-Fi → [staff
network] → Network profile type** and choose **Private**. The firewall rule in
section 5 only applies to Private networks. **Unverified:** the exact Windows
screens on the café PC.

---

## 3. Create the people file outside the repository

Create a plain text file outside `C:\classic-cafe-app`, for example:

```text
C:\Users\<you>\Desktop\trial-staff.txt
```

One line per person:

```text
username,Display Name,role
```

Rules enforced by `scripts/trial-setup.js`:

- `username` is 1–64 characters, lowercase `a-z`, digits, dots, underscores or
  hyphens. No spaces, no capital letters.
- Placeholders such as `USERNAME`, `FULL NAME`, `username` and `name` are
  refused.
- `Display Name` is 1–80 characters and must not contain a comma.
- `role` is `waiter`, `kitchen`, `manager` or `owner`.
- Blank lines and lines starting with `#` are ignored.
- A username may appear only once in the file.

Example with **fake** names. Replace them with your own trial people; these are
not real staff:

```text
# username,Display Name,role
abdi,Abdi Bekele,waiter
hana,Hana Kitchen,kitchen
makeda,Makeda Manager,manager
omar,Omar Owner,owner
```

The file stays outside the repository. It contains names and roles, never
passwords. Keep it private.

---

## 4. Create the trial folder

Open a CMD window at the application folder:

```cmd
cd /d C:\classic-cafe-app
set DATA_DIR=C:\ClassicCafeTrial
node scripts\trial-setup.js C:\Users\<you>\Desktop\trial-staff.txt --tables 20 --qr-base https://classic.synctect.com
```

If `DATA_DIR` is already set to something else in that window, clear it first:

```cmd
set DATA_DIR=
```

Then set the trial path and run the command again.

The command above installs 20 tables, no rooms, and the public QR base. The pack
already ships those exact values (20 tables `T1`–`T20`, `qr.baseUrl`
`https://classic.synctect.com`), so the table and QR options are only needed to
choose different values for a **new** folder. `--qr-base` is an `https` site
address with **no trailing slash, path, query or fragment**; the example above
writes exactly `https://classic.synctect.com` into `qr.baseUrl`. Section 4.1 has
the rules.

What the script does:

1. Refuses an unset `DATA_DIR`, a path inside the repository, a path that is a
   file, and a non-empty folder that does not carry its marker.
2. Writes `.classic-cafe-trial.json` to the folder. This is the marker that lets
   a later run recognise the folder as a trial.
3. Copies `demo/classic-cafe/config.json` and `menu.json` only if those files are
   missing. It never overwrites them. With `--tables`, `--tables-file` or
   `--qr-base` on a new folder, it writes the new config with those values and
   no rooms.
4. Creates every account in the people file that does not exist yet. Existing
   accounts are left exactly as they are: same password hash, same name, same
   role.
5. Prints one **sign-in card** per new account:

   ```text
   Sign in with username abdi. Screen name: Abdi Bekele. Role: waiter. Temporary password: <one-time password> (shown once; expires in 7 days or when the person sets their own)
   ```

6. Refuses to reset or change an existing account. Running it again with the
   same file only adds people who are missing.

Read each card once, hand it over privately, and tell the person to sign in and
choose their own password. The temporary password is stored only as a scrypt
hash. It stops working after 7 days or when the person sets their own password.

### 4.1 Choosing the tables and QR address (new folder only)

By default a new trial folder gets the pack's 20 tables (`T1`–`T20`) and its
`https://classic.synctect.com` QR base. To choose a different table list, add
exactly one of these options to the setup command:

```cmd
node scripts\trial-setup.js C:\Users\<you>\Desktop\trial-staff.txt --tables 20
```

`--tables 20` writes Table 1 to Table 20. Or keep one table name per line in a
plain text file outside the repository:

```text
Table 1
Table 2
Bar counter
```

```cmd
node scripts\trial-setup.js C:\Users\<you>\Desktop\trial-staff.txt --tables-file C:\Users\<you>\Desktop\trial-tables.txt
```

Set the public QR address in the same run with `--qr-base`. It can be combined
with either table option:

```cmd
node scripts\trial-setup.js C:\Users\<you>\Desktop\trial-staff.txt --tables 20 --qr-base https://classic.synctect.com
```

Rules:

- `--tables` takes a whole number from 1 to 500.
- A tables-file line is the table's name. Leading and trailing spaces are
  trimmed. Empty names and duplicate names are refused; duplicates are compared
  ignoring capital letters.
- The name becomes the table's label, the id is `T1`, `T2`, ... in file order,
  and the number is the name with a leading `Table ` removed (`Table 7` becomes
  `7`; `Bar counter` stays `Bar counter`).
- `--qr-base` takes an `https` site address only: no trailing slash, no path, no
  query and no fragment. The value is written to `qr.baseUrl`. Every table card
  encodes exactly `BASE/?t=ID`; for example, T6 carries
  `https://classic.synctect.com/?t=T6`. That address must be the
  published site guests will reach. A new card does not carry the staff server's
  `/t/T6` route; the server keeps that route only as a redirect for old cards.
- Rooms are always empty.
- The table list and QR address are written only when this run creates
  `config.json`. On a folder that already has `config.json`, using any of these
  options is refused and **nothing** is written: no account and no file. Run
  again without the options to add people, or use a new `DATA_DIR`.
- The tables file must stay outside the repository. Every line in it must be a
  name; it has no comment syntax.
- Bad numbers, empty names, duplicate names, an unsafe `--qr-base` and a missing
  or in-repo tables file are refused before the folder, marker or database is
  written.
- The options never change `demo/classic-cafe/` or `data/`.

### 4.2 If the setup refuses

The guard refusals in this table happen before the folder or database is
written. Fix the cause; do not delete a folder to get past the message.

| Message contains | What to do |
|---|---|
| `DATA_DIR is not set` | `set DATA_DIR=C:\ClassicCafeTrial` in the same window. |
| `inside the repository` | Choose a folder outside `C:\classic-cafe-app`, for example `C:\ClassicCafeTrial`. |
| `no trial marker` | The folder is not empty and was not created by this script. Use an empty folder or the existing trial folder. Do not point it at a venue database. |
| `marker this script did not write` | The marker exists but is not the trial marker. Choose another folder. |
| `file, not a folder` | `DATA_DIR` points at a file. Point it at a folder. |
| `people file is inside the repository` | Move the people file outside the checkout and pass its new path. |
| `No people file there` | Check the path passed on the command line. |
| `expected username,Display Name,role` | Fix that line; a Display Name must not contain a comma. |
| `placeholder` | Use the person's lowercase sign-in name, not `USERNAME` or `FULL NAME`. |
| `not safe as a username` | Use lowercase letters, digits, dots, underscores or hyphens only. |
| `not a role` | Use `waiter`, `kitchen`, `manager` or `owner`. |
| `listed twice` | Keep one line per person, and one unique name per line in a tables file. |
| `needs a whole number` or `between 1 and 500` | Fix the `--tables` number. |
| `tables file is inside the repository` | Move the tables file outside the checkout and pass its new path. |
| `No tables file there` | Check the tables file path; it must be a plain text file, not a folder. |
| `table name is empty` or `has no table names` | Every line in the tables file must be a table name. |
| `only one of --tables and --tables-file` | Pass one table option, once. |
| `--qr-base needs an https address` | Add the address, for example `--qr-base https://classic.synctect.com`. |
| `--qr-base must use https` | Replace `http://` with `https://`. |
| `--qr-base must not end with a slash` | Remove the final `/`. |
| `--qr-base must be only the site address` | Remove the path, query or fragment; pass only the site origin. |
| `--qr-base is not a valid URL` | Check the spelling, including `https://`. |
| `Use only one --qr-base` | Pass the QR base once. |
| `already has config.json` | The table and QR options are for a new folder only. Run without them to add people, or use a new `DATA_DIR`. |

If the script reports a mismatch warning such as “Tell the person to sign in
with abdi, not dereje”, the account was still created. The warning names the
real username first: tell the person the username in the warning, not their
display name.

---

## 5. Start the server on the café LAN

In a CMD window at the application folder:

```cmd
cd /d C:\classic-cafe-app
set DATA_DIR=C:\ClassicCafeTrial
set HOST=0.0.0.0
set PORT=3125
npm.cmd start
```

Leave that window open. The server prints:

- `Listening on 0.0.0.0`;
- the data folder it opened and the number of staff accounts it loaded, for
  example `Data folder C:\ClassicCafeTrial` and `Staff accounts loaded: 4`;
- the guest address, for example `http://192.168.1.20:3125/?t=T7`;
- the staff address, `http://localhost:3125/staff`;
- the QR base it will stamp into printed cards, for example
  `QR base  https://classic.synctect.com   (data/config.json)`;
- one line per LAN address, for phones.

On a staff phone connected to the **private staff Wi-Fi**, open:

```text
http://<LAN-IP>:3125/staff
```

For example, `http://192.168.1.20:3125/staff`.

- `HOST=0.0.0.0` accepts connections from the local network. Use it only on the
  private staff Wi-Fi.
- With `HOST` unset, the server listens on `127.0.0.1` only and phones cannot
  connect. That is the safe setting for a desk test.
- `Ctrl+C` in the server window stops the server.
- Customer ordering is off. The integrated guest menu at `/` (served from
  `public/guest-site/`) shows the menu and the menu-only note to order with
  staff; there is no cart and no send button. The old guest page remains at
  `/classic-guest` as a rollback route. Staff routes are `/staff`,
  `/staff/history`, `/staff/receipt?id=<order>` and `/print`.

The server code and tests prove the binding rules. **Unverified:** reachability
from a phone on the café's actual network. Check `/healthz` from the phone
before the trial starts:

```text
http://<LAN-IP>:3125/healthz
```

It returns `{"ok":true}` when the phone can reach the server.

### 5.1 Print the 20 table cards

A card is scanned on the **published public site**, not on the staff server that
draws the sheet. The address inside it comes from `qr.baseUrl`, which
`--qr-base` writes.

1. On the café PC, sign in at `http://localhost:3125/staff` as the manager.
2. Open the **Codes** tab. The page shows the configured tables and the address
   every code carries. It must read `https://classic.synctect.com`; if it does
   not, stop and check `config.json` before printing. The separate `/print` page
   shows the same cards and the same address. The Codes workspace lets the
   manager select tables, preview the A4 pages and use **Print selected** or
   **Print all tables**.
3. Print the 20 cards. The print styles use A4 portrait, two columns by three
   rows, so six cards fit on a page: 20 cards print on four pages (6 + 6 + 6 +
   2). The app header, tab bar, print button and sign-in screen are hidden on
   paper.
4. Each card has the table name in large type and a crisp SVG code with a quiet
   zone of at least four modules. Cut the cards and stand one on each table.
5. Scan T1 and T6 with a phone. They must open:

   ```text
   https://classic.synctect.com/?t=T1
   https://classic.synctect.com/?t=T6
   ```

   If those addresses do not answer, fix the public site, DNS or HTTPS before
   cutting the sheet. A card pointing at a dead address cannot be repaired after
   it is on a table.
6. Old cards that carry `/t/T1` still work: the server redirects `/t/T1` to
   `/?t=T1`. That redirect is only for old cards; a new card carries the exact
   public query URL and needs no staff-server route.

The café trial must not be exposed to the internet while it has demo accounts or
while `service.customerOrdering` is on. If the public site is not ready, keep
`HOST` unset and do not print cards yet.

---

## 6. Windows Firewall — Private only

Do not open the port on Public. Do not forward the port on the router. The app
must not be reachable from the internet.

1. Open **Windows Security → Firewall & network protection → Allow an app
   through firewall → Change settings**.
2. Find **Node.js** in the list, or choose **Allow another app → Browse** and
   select `C:\Program Files\nodejs\node.exe`.
3. Tick **Private** only. Clear **Public** and **Domain**.
4. Save the change.
5. If Node.js is not listed even after the server starts, add a port rule for
   **TCP 3125** on **Private** only. Do not add a Public rule.

Then test from the staff phone:

```text
http://<LAN-IP>:3125/healthz
```

If it fails, check in this order: the phone is on the staff Wi-Fi, the PC's
network profile is Private, the rule is enabled for Private, and the server
window is still running. **Unverified:** the firewall UI and the exact rule
names on the café PC.

---

## 7. Staff Wi-Fi must be separate from customers

The server uses plain HTTP. A password typed into the staff page crosses the
local network unencrypted. Therefore:

- Staff phones and the café PC use the **private staff Wi-Fi**.
- Customers use the **customer Wi-Fi**.
- The two networks must be separate SSIDs, and preferably separate VLANs.
- The server must not be reachable from the customer network or the internet.
- There is no HTTPS in V1. Do not treat a private Wi-Fi as encryption; it is
  only a smaller network.

**Unverified:** the café router's SSID, VLAN and isolation configuration. If the
café cannot separate the staff network from the customer network, do not run the
trial on the LAN; leave `HOST` unset and use the café PC only.

---

## 8. Start automatically after a power cut

Two separate things must happen: the PC must power on, and the server must
start.

### 8.1 Let the PC power on by itself

In the PC's BIOS/UEFI, set the option usually called **Restore on AC Power Loss**
to **Power On**. Without it, the PC stays off after the power returns and no
Windows task can help. **Unverified:** the café PC's BIOS/UEFI screen.

### 8.2 Start the server with Task Scheduler

The app does not ship a Windows service or an auto-start script. Create a small
wrapper outside the repository, so an app update cannot overwrite it. Put it in
the trial folder:

```text
C:\ClassicCafeTrial\start-cafe.cmd
```

Contents (plain text, no secrets):

```cmd
@echo off
set DATA_DIR=C:\ClassicCafeTrial
set HOST=0.0.0.0
set PORT=3125
cd /d C:\classic-cafe-app
npm.cmd start
```

The wrapper keeps the trial variables out of other CMD windows. Do not use a
machine-wide `setx /M` for `DATA_DIR`: it would also point `npm.cmd test` and
other scripts at the trial database. If `npm.cmd` is not on the task account's
PATH, replace `npm.cmd` in the wrapper with the full path to it, for example
`"C:\Program Files\nodejs\npm.cmd" start`.

Then create the scheduled task:

1. Open **Task Scheduler** (`taskschd.msc`).
2. **Create Task** (not Create Basic Task). Name it `Classic Cafe trial server`.
3. **General:** choose **Run whether user is logged on or not**. This stores the
   Windows account password; if that password changes, update the task.
4. **Triggers → New → At startup**, and set **Delay task for 1 minute** so the
   network and disks are ready.
5. **Actions → New → Start a program**:
   - Program/script: `C:\Windows\System32\cmd.exe`
   - Add arguments: `/c "C:\ClassicCafeTrial\start-cafe.cmd"`
   - Start in: `C:\ClassicCafeTrial`
6. **Conditions:** clear **Start the task only if the computer is on AC power**
   if the PC is a desktop.
7. **Settings:** tick **If the task fails, restart every 1 minute**, up to 3
   times. Clear **Stop the task if it runs longer than**, because the server is
   meant to keep running.
8. Save, then reboot the PC and test `http://<LAN-IP>:3125/healthz` from a staff
   phone. Check **Last Run Result** in Task Scheduler.

**Unverified:** Task Scheduler on the café PC, the startup trigger, the stored
account password, and the full power-cut recovery. If the task does not start
the server, start it by hand with section 5 and record the failure. Test the
reboot before the café relies on it.

---

## 9. Nightly backup, restore check and restore rehearsal

### 9.1 What `npm run nightly` does

`npm run nightly` is the daily command. It:

1. refuses a `BACKUP_ROOT` that is a drive root, the repository or application
   folder, or `DATA_DIR` (or a folder inside either);
2. takes a consistent copy with the existing `scripts/backup.js` mechanism
   (`VACUUM INTO`), not a plain file copy of a live SQLite file;
3. writes `orders.db`, `config.json`, `menu.json`, and the entire
   `DATA_DIR\menu-photos` and `DATA_DIR\menu-versions` folders when present
   (including nested files), plus `backup-manifest.json` with each file's size
   and SHA-256, into `BACKUP_ROOT\data-backup-<timestamp>-nightly\`; it never
   copies `.session-secret`; missing optional folders are skipped safely;
4. runs `npm run restore-check` against that exact new folder, including
   manifest checksum, optional-tree and `menu.json` photo-reference checks;
5. only if that passes, keeps the newest 14 **marked nightly** folders and
   deletes older ones;
6. optionally copies the new folder to `BACKUP_COPY_DIR`, the USB drive.

The backup contains staff password hashes and the venue config. Treat every
backup and the USB drive as private. Never email a backup, upload it to shared
storage, or put it on a cloud drive.

Retention deletes only direct children of `BACKUP_ROOT` whose name matches
`data-backup-*-nightly` and which carry the `.nightly-backup.json` marker the
nightly script writes. It never deletes the newest backup, a manual
`npm run backup` folder, an unmarked folder, or a nested folder. If the new
backup fails its restore check, nothing is deleted.

### 9.2 Exit codes and output

- `0` = PASS.
- `1` = FAIL: backup, restore check or retention failed.
- `2` = WARN: local backup PASS, USB copy failed. The local backup is still valid.

The local result and USB result are separate lines:

```text
Local: PASS - C:\ClassicCafeBackups\data-backup-20261125-233000-nightly
Restore check: PASS; retention kept 14, removed 0.
USB: copied to E:\ClassicCafeBackupCopy\data-backup-20261125-233000-nightly
```

USB states are exactly `USB: not set`, `USB: copied to <folder>` or
`USB: FAILED - <reason>`. If the USB is unplugged or unwritable, the command
prints `WARN` and exits 2; do not ignore it, but the local backup is still
usable.

### 9.3 Run it by hand

```cmd
cd /d C:\classic-cafe-app
set DATA_DIR=C:\ClassicCafeTrial
set BACKUP_ROOT=C:\ClassicCafeBackups
set BACKUP_COPY_DIR=E:\ClassicCafeBackupCopy
npm.cmd run nightly
```

`BACKUP_ROOT` is required: `npm run nightly` refuses the application folder as a
backup root. Use a folder outside the repository and outside `DATA_DIR`.

### 9.4 Schedule it with Task Scheduler

**Unverified:** these Task Scheduler steps have not been run on the café PC. The
commands and settings are exact; the Windows screens and the stored account may
differ.

Create a wrapper outside the repository, at `C:\ClassicCafeTrial\run-nightly.cmd`:

```cmd
@echo off
if not exist "C:\ClassicCafeBackups" mkdir "C:\ClassicCafeBackups"
set DATA_DIR=C:\ClassicCafeTrial
set BACKUP_ROOT=C:\ClassicCafeBackups
set BACKUP_COPY_DIR=E:\ClassicCafeBackupCopy
cd /d C:\classic-cafe-app
npm.cmd run nightly >> "C:\ClassicCafeBackups\nightly.log" 2>&1
exit /b %ERRORLEVEL%
```

Then:

1. Open Task Scheduler (`taskschd.msc`) and choose **Create Task** (not Create
   Basic Task). Name it `Classic Cafe nightly backup`.
2. **General:** choose **Run whether user is logged on or not**. This stores the
   Windows account password; update the task if that password changes.
3. **Triggers → New → Daily**, start **23:30** — a time the PC is on. Change it
   to the café's closing time if 23:30 is not suitable.
4. **Actions → New → Start a program**:
   - Program/script: `C:\Windows\System32\cmd.exe`
   - Add arguments: `/c "C:\ClassicCafeTrial\run-nightly.cmd"`
   - Start in: `C:\ClassicCafeTrial`
5. **Conditions:** clear **Start the task only if the computer is on AC power**
   if the PC is a desktop. Tick **Wake the computer to run this task** only if
   you want the PC to wake for it.
6. **Settings:** tick **Run task as soon as possible after a scheduled start is
   missed**. Tick **If the task fails, restart every 5 minutes**, up to 3 times.
   Clear **Stop the task if it runs longer than**, or set it to 1 hour.
7. Save. The exact command line Task Scheduler runs is:

   ```text
   C:\Windows\System32\cmd.exe /c "C:\ClassicCafeTrial\run-nightly.cmd"
   ```

8. Check the next morning: open Task Scheduler, select the task, and read
   **Last Run Result**. `0x0` is PASS, `0x1` is FAIL, `0x2` is WARN (USB
   failed). Open `C:\ClassicCafeBackups\nightly.log` for the printed lines.
9. To inspect the task from CMD:

   ```cmd
   schtasks /Query /TN "Classic Cafe nightly backup" /V /FO LIST
   ```

If the PC was off at 23:30, the missed-run setting starts the task as soon as
the PC is back on.

### 9.5 Restore rehearsal with `restore-copy`

`restore-check` proves a backup opens. `restore-copy` also writes a separate copy
so you can open it and compare the counts. It never writes into live data.

Choose a new, empty folder outside the repository and outside `DATA_DIR`:

```cmd
cd /d C:\classic-cafe-app
set DATA_DIR=C:\ClassicCafeTrial
set BACKUP_ROOT=C:\ClassicCafeBackups
npm.cmd run restore-copy -- "C:\ClassicCafeBackups\data-backup-20261125-233000-nightly" "C:\ClassicCafeRestoreRehearsal-20261125"
```

The command refuses:

- a target that is not empty;
- a target that is a file;
- the live `DATA_DIR`, or any folder inside it;
- any folder inside the repository;
- a backup path that does not exist.

It validates the backup checksums and photo references before creating the
target, then copies `orders.db`, `config.json`, `menu.json`, and the complete
`menu-photos` and `menu-versions` folders including nested files, never
`.session-secret`. It verifies every copied file's checksum and that the
restored menu photo references resolve, runs `PRAGMA integrity_check`, and
prints the order and account counts. A good result ends with `The restored copy
opens and reads.` The live folder is not touched.

To restore the venue onto a restored folder, stop the server first, run
`restore-copy` into a **new empty folder outside the repository and outside
`DATA_DIR`**, confirm the output ends with `The restored copy opens and reads.`,
then set `DATA_DIR` to that restored folder and start the server. The restored
folder contains the database, config, menu, photos and version snapshots; the
server creates a new `.session-secret` there. Never restore over the live data
folder. Missing optional `menu-photos` or `menu-versions` folders are fine and
stay absent.

To open the rehearsal on another port:

```cmd
cd /d C:\classic-cafe-app
set DATA_DIR=C:\ClassicCafeRestoreRehearsal-20261125
set PORT=3126
npm.cmd start
```

Then open `http://localhost:3126/staff` and sign in with a known account. The
server creates a new `.session-secret`; the restored staff table and their hashes
are the ones from the backup. Do not point the live server at this folder. Stop
it with `Ctrl+C` when the check is done.

**Unverified:** a restore rehearsal with real café data on the café PC. The
refusal rules and the copy comparison are covered by `npm.cmd test`.

### 9.6 The empty-backup rule

Before 2026-11-25, `restore-check` treated **any** backup with zero orders as a
failure.

Now:

- an empty backup **fails** when the live database in `DATA_DIR` has orders;
- an empty backup **passes with a printed note** when the live database is
  readable and has no orders (a new trial folder);
- an empty backup **fails** with `No live database found in DATA_DIR - wrong
  folder?` when there is no live database at all, because that usually means
  `DATA_DIR` points at the wrong folder.

`npm run backup` and `npm run restore-check` still work by hand. `restore-check`
now looks under `BACKUP_ROOT` when it is set and accepts an absolute Windows
path. Manual backup folders are never pruned by `npm run nightly`.

---

## 10. Add a person later

Use the same people file, add one line, and run the setup again:

```cmd
cd /d C:\classic-cafe-app
set DATA_DIR=C:\ClassicCafeTrial
node scripts\trial-setup.js C:\Users\<you>\Desktop\trial-staff.txt
```

Only missing accounts are created. Existing people are left unchanged: their
password, display name and role are not reset. The new person's temporary
password is printed once as a sign-in card.

For one person, without editing the file:

```cmd
cd /d C:\classic-cafe-app
set DATA_DIR=C:\ClassicCafeTrial
node scripts\add-staff.js dereje "Dereje Bekele" waiter
```

The username must be lowercase, with no spaces or capital letters. The script
prints the same sign-in card and warns if the username is not the lowercase first
word of the display name. No server restart is needed; the server reads the
`STAFF` table on every request.

`trial-setup.js` does not change an existing person's role or display name. There
is no supported role-change command in this trial. Do not edit the database by
hand; ask the owner first.

---

## 11. A person has forgotten their password

### 11.1 A waiter or kitchen account: manager reset in the browser

1. Sign in as the manager at `http://<LAN-IP>:3125/staff`.
2. Open **Profile → Staff accounts**.
3. Tap **Reset** on that waiter or kitchen row. A manager cannot reset another
   manager or the owner.
4. Read the **Temporary password** dialog once. Use **Copy** or write it down,
   hand it over privately, then close it. It cannot be shown again.
5. The person signs in with the temporary password and is forced to choose their
   own password before the board appears.

The temporary password expires after 7 days or when the person sets their own
password. The reset ends older sessions and clears a lock.

### 11.2 A manager, the owner, or any account on the café PC

`scripts/set-password.js` writes a new password directly. Exact usage:

```text
node scripts/set-password.js <username>
```

The password is read from `STAFF_PASSWORD`. The argument form also works:

```text
node scripts/set-password.js <username> "<new-password>"
```

On the café PC:

```cmd
cd /d C:\classic-cafe-app
set DATA_DIR=C:\ClassicCafeTrial
set STAFF_PASSWORD=<new password, 8 or more characters>
node scripts/set-password.js <username>
set STAFF_PASSWORD=
```

The script:

- stores only a scrypt hash and verifies it by reading it back;
- clears any lock;
- ends every older session for that account;
- does not force a password change: the new password works immediately;
- does not need a server restart.

Never paste the password into this file, a chat, an issue or a commit. Clear the
variable from the window when you are done. The sign-in error stays generic: it
never says whether a username exists.

---

## 12. Unlock a locked account

Five failed sign-ins for one username within fifteen minutes lock that username
for fifteen minutes. The error stays generic. The lock also clears by itself.

- **Waiter or kitchen:** sign in as manager, open **Profile → Staff accounts**,
  tap **Unlock** on the row with the **Locked** badge. The password is unchanged
  and the person can sign in immediately.
- **Manager or owner:** use `scripts/set-password.js` as in section 11.2. It
  clears the lock while setting the password. There is no Unlock button for a
  manager or the owner.

No password is revealed by unlocking.

---

## 13. Sign-in refused — work through this in order

The sign-in error is deliberately generic: it never says whether the username
exists, the password is wrong or the account is locked. Work through these four
checks in order and stop when one explains the refusal. Do not keep retrying:
five failures in fifteen minutes lock the username for fifteen minutes.

### 13.1 Check the printed data folder

At boot the server prints the folder it opened and how many accounts it can see,
for example:

```text
  Data folder C:\ClassicCafeTrial
  Staff accounts loaded: 4
```

- The folder must be the one the account was created in (sections 4 and 10). If
  it is `C:\classic-cafe-app\data`, the server window is missing
  `set DATA_DIR=C:\ClassicCafeTrial`; stop the server (`Ctrl+C`), set the
  variable, and start it again (section 5).
- `Staff accounts loaded: 0` means this folder holds no accounts. The account was
  probably created against a different folder. Fix `DATA_DIR` first; do not
  create the person a second time in the wrong folder.
- The count is a number only. The server never prints a username, a password or a
  hash, so this line proves which folder is open, not which person can sign in.

**Unverified:** the exact values on the café PC. The two lines themselves are
covered by the automated suite (section 16).

### 13.2 Check the username on the card

Read the sign-in card, not the display name. The card says
`Sign in with username <name>`; type that exact lowercase name. For username
`testmanager` and display name “Test Manager”, the card also warns:

```text
  Warning: Tell the person to sign in with testmanager, not test.
```

A person who types the display name, or its first word, is refused even though
the account exists. The username also appears under the display name in the
manager's **Profile → Staff accounts** list as `<username> · <role>`. The scripts
create and reset accounts; they do not print a list of accounts.

### 13.3 Reset the password with set-password.js

If the folder and the username are right, reset the password on the café PC as in
section 11.2, with the same `DATA_DIR`:

```cmd
cd /d C:\classic-cafe-app
set DATA_DIR=C:\ClassicCafeTrial
set STAFF_PASSWORD=<new password, 8 or more characters>
node scripts\set-password.js <username>
set STAFF_PASSWORD=
```

The new password works immediately, clears any lock and ends older sessions. Sign
in once with it, typing the username from the card.

### 13.4 Wait out the lockout

If the first three checks pass and sign-in still fails, the username is probably
locked. Five failed attempts within fifteen minutes lock it for fifteen minutes,
and another attempt during the lock can extend it. Wait the full fifteen minutes,
then try once with the correct username and password. A waiter or kitchen account
can be unlocked sooner by a manager (section 12); a manager or owner account
clears a lock with `scripts/set-password.js` (section 11.2). Unlocking never
reveals a password.

**Unverified:** a real fifteen-minute wait and the manager's Unlock button on the
café PC. The lock rules are covered by the automated suite, not by a real wait.

---

## 14. Update the app safely

The trial data is outside the application folder, so replacing the app does not
touch orders or accounts. Do the backup first anyway.

1. **Back up and prove the backup** using section 9. Do not continue unless the
   restore check says `The backup opens and reads.` A backup of a trial folder
   with no orders yet passes with a printed note; one test order still proves
   more, so create one if the trial is otherwise empty.
2. **Stop the server** with `Ctrl+C` in its window. If Task Scheduler started it,
   stop the task or the process.
3. **Unzip the new build into a new folder**, for example
   `C:\classic-cafe-app-new`. Do not unzip over the trial folder.
4. **Run the tests in the new folder** with `DATA_DIR` unset, so the suite uses
   its own temporary folders and does not touch the trial:

   ```cmd
   cd /d C:\classic-cafe-app-new
   set DATA_DIR=
   npm.cmd test
   ```

   The suite uses temporary data folders and does not need `node_modules`.
5. If the tests pass, rename the old application folder to
   `C:\classic-cafe-app-old-<date>` and rename the new folder to
   `C:\classic-cafe-app`. Renaming is not deleting; the old folder stays as the
   rollback. Do not delete it.
6. Start the server with section 5. Sign in, create one test order, then take a
   backup and run the restore check again.
7. If anything fails, rename the old folder back to `C:\classic-cafe-app` and
   start it. The trial data was never touched.

Do not change `DATA_DIR` during an update. Do not copy the trial folder into the
new application folder. Keep the people file outside the repository.

---

## 15. Paper fallback

The app has no offline mode, no local queue and no backdated orders. If the PC,
the server or the staff network is down, the kitchen runs on paper.

Use a paper pad with these columns:

```text
Time | Table or Takeaway | Items and quantities | Kitchen note | Staff initials
```

Rules:

- Record only the table number or **Takeaway**. Do not write customer names,
  phone numbers, emails or addresses. V1 collects no customer personal data.
- Write the time the order was taken. The app records the time an order is
  entered, not the time it was written on paper.
- Keep every paper ticket until the manager has checked it. Do not throw paper
  away because the system is back.
- The app can create a new order after recovery, but it cannot backdate it. If a
  paper order is entered later, its sales land on the later day. For the trial,
  keep the paper as the record for that period and let the manager decide
  whether to enter it. There is no automatic paper-to-app import.
- Never let a customer send an order themselves, on paper or otherwise. Staff
  write the paper ticket, as they write the app order.

After recovery: start the server, check `/healthz`, sign in, create one test
order, then take a backup and run the restore check (section 9). If the server
does not come back, keep using paper and call the person who supports the PC.

---

## 16. What was verified, and what was not

### Verified in this repository on 2026-12-26

- `npm.cmd test` passes **29 hosting tests and 108 V1 tests**, plus the static
  `test-board`, `test-composer`, `test-menu`, `test-qr-workspace` and
  `test-profile` suites. A live `npm.cmd run test:e2e` against a throwaway
  Classic Café preview on port 3125 passed **all 497 checks**.
- The Classic Café demo pack (`demo/classic-cafe/`) ships **20 tables** (`T1`–`T20`),
  **0 rooms**, `qr.baseUrl` `https://classic.synctect.com`, 116 menu items in 17
  sections, and English-only menu item names. `src/menu-images.js` maps 107
  guest-menu photos and reports 9 unmatched items, which stay on a neutral
  placeholder.
- The integrated guest menu is served at `/` from `public/guest-site/` with
  `GET /api/public/menu`; it validates `?t`/`?table`/`?room` against configured
  locations (unknown/unverifiable codes show the unknown-code screen), shows the
  menu-only note with no cart or send control, and renders Running low / Finished
  today stock badges. The old guest page remains served at `/classic-guest`.
- Three-state availability (`available` / `low` / `finished`) is stored in
  `MENU_ITEMS.stock_state`; kitchen/manager can set it, finished is refused by
  the server with `409 SOLD_OUT`, low remains orderable, and every change is
  audited with old and new state. Manager price and photo editing APIs and
  Menu-tab screens are tested (photo upload 480×360 + 1024×768 WebP, ≤120 KB
  each, preview and remove; uploaded photo wins over guest mapping).
- `scripts/add-staff.js` prints the sign-in card, rejects placeholder and unsafe
  usernames, and warns when the username is not the lowercase first word of the
  display name. The warning names the real username first, for example
  “sign in with testmanager, not test”.
- `scripts/trial-setup.js` refuses an unset `DATA_DIR`, a path inside the
  repository, a non-empty folder without its marker, a foreign marker, a
  `DATA_DIR` that is a file, a missing people file, a people file inside the
  repository, malformed lines, bad roles, unsafe usernames and duplicates.
- `scripts/trial-setup.js` installs the Classic Café pack, writes the marker,
  creates accounts, prints one card per new account, and on a second run adds
  only missing accounts without overwriting config, menu, marker or existing
  accounts.
- `scripts/trial-setup.js --tables N` and `--tables-file PATH` write the chosen
  table list into a new folder's config only, with no rooms. Bad counts, empty
  and duplicate names, a missing or in-repo tables file and an existing
  `config.json` are refused before anything is written. `demo/classic-cafe/`
  and `data/` stay unchanged.
- `scripts/trial-setup.js --qr-base URL` writes `qr.baseUrl` into a new folder's
  config only. It requires `https`, refuses a trailing slash, path, query,
  fragment, credentials, spaces, a repeated option and an existing
  `config.json`, and it can be combined with either table option. A new folder
  with 20 tables and an override such as `https://classic.synctect.com` builds
  every card as exactly `BASE/?t=T1` through `BASE/?t=T20`.
- `scripts/verify-qr.js` decodes every table card from the finished symbol and
  compares it to the exact public URL, for all 20 tables. It also keeps the old
  `/t/T1` and `/room/101` forms in its round-trip set.
- The server still redirects `/t/:id` to `/?t=:id` and `/room/:id` to
  `/?room=:id`; a test calls both routes and checks the 302 and the location.
- The Classic Café pack publishes the hours **7:00 AM - 10:00 PM** in all four
  language slots, a generated trial config keeps them, and the generated menu
  carries no old 8:00 AM or 10:00 PM hours line. `menu-source.txt` is the raw old
  page and was not edited.
- The trial pack leaves `copy.guest.demoNote` empty, so the guest footer omits
  the DEMO line; a new trial folder installs the same empty value. The lint rule
  that refuses empty copy strings now allows exactly this one optional key and
  still refuses every other empty string.
- The QR sheets build cards through one shared helper, draw SVG with
  `shape-rendering="crispEdges"` and a quiet zone of at least four modules, and
  use A4 print styles with two columns and three rows, six cards per page, with
  the app chrome hidden.
- `npm run backup` reads `DATA_DIR` and writes to `BACKUP_ROOT`; it copies
  `orders.db`, `config.json`, `menu.json` (falling back to the shipped menu when
  `DATA_DIR` has none), the complete `menu-photos` and `menu-versions` folders
  when present including nested files, and `backup-manifest.json` with sizes and
  SHA-256 checksums. It never copies `.session-secret`; missing optional folders
  are skipped safely.
- `npm run restore-check` looks under `BACKUP_ROOT` when it is set, accepts an
  absolute Windows path, opens the copy read-only and runs
  `PRAGMA integrity_check`. It verifies manifest checksums, the optional
  `menu-photos`/`menu-versions` trees, and that `menu.json` photo references
  resolve inside the backup; incomplete or invalid backups fail non-zero.
- The empty-backup rule is tested in both directions: an empty copy fails when
  the live database has orders, passes with a note when the live database is
  readable and empty, and fails with `No live database found in DATA_DIR - wrong
  folder?` when there is no live database.
- `npm run nightly` takes a backup, passes the restore check, keeps the newest
  14 marked nightly folders, leaves manual and unmarked folders alone, copies to
  a temp USB folder, and returns `0` for PASS and `2` for local PASS with a USB
  failure. A restore-check failure deletes nothing.
- `npm run nightly` refuses a drive root, the live `DATA_DIR`, the application
  folder/repository, and a folder inside the repository before it starts a
  backup.
- `npm run restore-copy` restores an identical separate copy: the order rows,
  account rows, `config.json`, `menu.json`, and all nested `menu-photos` and
  `menu-versions` files match the backup, restored menu photo references resolve,
  and the live database is not touched. It rejects incomplete, checksum-mismatched
  or path-traversal backups before creating the target. Every refusal (non-empty
  target, live `DATA_DIR`, a folder inside or containing it, the repository, a
  file, a missing backup, missing arguments) is tested.
- The server binds `127.0.0.1` without `HOST`, and the code prints the LAN
  addresses when `HOST=0.0.0.0`. The automated hosting suite covers the default
  loopback bind.
- The server prints the full data folder it opened and a staff-account count, with
  no username or hash in that output; the hosting suite starts a real server and
  checks both lines.
- `scripts/set-password.js` writes a new hash, clears a lock, ends older sessions
  and never prints the password.

### Not verified here — check on the café PC

- The Node.js installer screens and the exact Node download page.
- The data folder and staff-account count printed on the café PC, and a real
  refused sign-in walked through section 13.
- The app archive's folder layout and the extraction steps.
- The exact Windows Security and firewall screens on the café PC.
- That the staff Wi-Fi is really separate from the customer Wi-Fi, and that the
  router blocks traffic between them.
- The DHCP reservation and the café PC's LAN address.
- The Windows network profile being Private.
- Task Scheduler creating and starting the task at boot.
- The BIOS/UEFI **Restore on AC Power Loss** setting.
- A full power-cut and recovery test.
- Reachability from a real staff phone on the café network.
- The Task Scheduler nightly task: creating it, the 23:30 trigger, the stored
  Windows account, and the **Run task as soon as possible after a scheduled
  start is missed** setting.
- The real USB drive letter and a USB copy to the café's own drive.
- A restore rehearsal with real café data on the café PC. The refusal rules and
  the matching-copy comparison are tested here, but no café data has been
  restored on the café PC.
- A real A4 print of the 20 cards and a phone scan of every card on the café's
  published address. The layout, vector margin, exact `BASE/?t=ID` payloads and
  the old `/t/:id` redirects are tested here, but no physical printer, public
  DNS or HTTPS endpoint was used.
- A real-phone check of the six visual phases: responsive board, composer, menu
  management (manager price/photo dialogs), history, Codes/QR workspace and
  profile/staff-account sheets.
- A real-phone check of the integrated guest menu at `/?t=<id>`: configured
  table banner, menu-only note, no cart or send button, Running low / Finished
  today badges and unknown-code screen.
- The café's internet exposure. The trial must not be exposed; if unsure, keep
  `HOST` unset and keep the router's port forwarding closed.

If an unverified step fails, stop and fix it. Do not disable the firewall, put
the server on the customer Wi-Fi, or forward a port to make the trial work.

---

## 17. First-day checklist

- [ ] Node prints `v24.21.0`.
- [ ] `C:\classic-cafe-app` contains the app and no `node_modules` is required.
- [ ] The people file is outside the repository and has one line per person.
- [ ] `trial-setup.js` created `C:\ClassicCafeTrial` and printed one card per
      new person.
- [ ] The new folder has the intended tables and no rooms (the pack's 20 tables
      `T1`–`T20` by default, or `--tables` / `--tables-file`).
- [ ] The config has the published site address in `qr.baseUrl` (the pack's
      default is `https://classic.synctect.com`, or the `--qr-base` override),
      with no trailing slash, path or query.
- [ ] The QR cards show the same address and each card opens
      `https://<site>/?t=T1` through `.../?t=T20`; T1 and T6 were scanned.
- [ ] The printout fits six cards on A4 (four pages for 20 cards) and shows no
      staff header, tabs or print button.
- [ ] The guest footer shows the hours **7:00 AM - 10:00 PM** and no DEMO line.
- [ ] Each person has signed in once and chosen their own password.
- [ ] The server runs with `HOST=0.0.0.0` on port 3125.
- [ ] A staff phone on the private staff Wi-Fi opens `/healthz` and `/staff`.
- [ ] The firewall allows Node on Private only; Public is closed.
- [ ] Staff Wi-Fi and customer Wi-Fi are separate.
- [ ] A reboot starts the server automatically.
- [ ] One test order was created, backed up, and the restore check passed.
- [ ] `npm run nightly` prints `Local: PASS` and `USB: copied` when the USB is
      connected; the USB drive and all backups stay private.
- [ ] Task Scheduler runs the nightly task at 23:30, with **Run task as soon as
      possible after a scheduled start is missed** ticked.
- [ ] A `restore-copy` rehearsal into a new folder prints matching order and
      account counts.
- [ ] The integrated guest menu at `/` shows the menu with the menu-only note and
      no cart or send button; a configured `?t=` code shows the table banner and
      a bad code shows the unknown-code screen.
