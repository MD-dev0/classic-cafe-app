# Classic Café V1 — café trial runbook

Status: **persistent café trial, not the live V1 install.** Written on 2026-11-23
against the build at commit `6105c49` plus this document. Updated on 2026-11-24:
the server boot output now names its data folder and staff-account count, the
sign-in warning names the real username first, section 13 covers a refused
sign-in, and section 4.1 adds the table list for a new trial folder.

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
- `.session-secret`, created by the server;
- `.classic-cafe-trial.json`, the marker written by `scripts/trial-setup.js`.

`scripts/trial-setup.js` installs the Classic Café demo pack: 10 tables by
default (or the list you choose with `--tables` / `--tables-file`), no rooms,
English only, birr, ticket prefix `CC`, and
`service.customerOrdering: false`. Customers can read the menu but cannot send an
order. Only signed-in staff create table or takeaway orders.

The trial is **not**:

- a deployment to the internet;
- the finished V1. Slice 3C (three-state item availability), Slice 4
  (void/edit and the audit screens) and Slice 5 (owner summary, expenses and the
  nightly backup command) are not built yet;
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
node scripts\trial-setup.js C:\Users\<you>\Desktop\trial-staff.txt
```

If `DATA_DIR` is already set to something else in that window, clear it first:

```cmd
set DATA_DIR=
```

Then set the trial path and run the command again.

The pack installs 10 tables and no rooms. To choose a different table list for
this **new** folder, add `--tables 20` or `--tables-file PATH` to the same
command. Section 4.1 has the rules.

What the script does:

1. Refuses an unset `DATA_DIR`, a path inside the repository, a path that is a
   file, and a non-empty folder that does not carry its marker.
2. Writes `.classic-cafe-trial.json` to the folder. This is the marker that lets
   a later run recognise the folder as a trial.
3. Copies `demo/classic-cafe/config.json` and `menu.json` only if those files are
   missing. It never overwrites them. With `--tables` or `--tables-file` on a new
   folder, it writes the new config with that table list and no rooms.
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

### 4.1 Choosing the tables (new folder only)

By default a new trial folder gets the pack's 10 tables. To choose a different
list, add exactly one of these options to the setup command:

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

Rules:

- `--tables` takes a whole number from 1 to 500.
- A tables-file line is the table's name. Leading and trailing spaces are
  trimmed. Empty names and duplicate names are refused; duplicates are compared
  ignoring capital letters.
- The name becomes the table's label, the id is `T1`, `T2`, ... in file order,
  and the number is the name with a leading `Table ` removed (`Table 7` becomes
  `7`; `Bar counter` stays `Bar counter`).
- Rooms are always empty.
- The list is written only when this run creates `config.json`. On a folder that
  already has `config.json`, using either option is refused and **nothing** is
  written: no account and no file. Run again without the option to add people,
  or use a new `DATA_DIR`.
- The tables file must stay outside the repository. Every line in it must be a
  name; it has no comment syntax.
- Bad numbers, empty names, duplicate names and a missing or in-repo tables file
  are refused before the folder, marker or database is written.
- The option never changes `demo/classic-cafe/` or `data/`.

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
| `already has config.json` | The table option is for a new folder only. Run without it to add people, or use a new `DATA_DIR`. |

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
- Customer ordering is off. The guest page shows the menu and a note to order
  with staff; there is no cart and no send button.

The server code and tests prove the binding rules. **Unverified:** reachability
from a phone on the café's actual network. Check `/healthz` from the phone
before the trial starts:

```text
http://<LAN-IP>:3125/healthz
```

It returns `{"ok":true}` when the phone can reach the server.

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

## 9. Daily backup and restore check

### 9.1 What these two commands really do

Verified on 2026-11-23 by running them against a throwaway trial folder:

- **`npm run backup` honours `DATA_DIR` for reading.** It reads `orders.db`,
  `config.json` and `menu.json` from `DATA_DIR`, and writes a new
  `data-backup-<timestamp>/` folder under `BACKUP_ROOT`. `BACKUP_ROOT` defaults
  to the application folder, not `DATA_DIR`. It deliberately does not copy
  `.session-secret`.
- **`npm run restore-check` does not honour `DATA_DIR` or `BACKUP_ROOT` when it
  looks for the newest backup.** With no argument it scans the **application
  folder** for `data-backup-*`. A path given as an argument is resolved from the
  application folder; an absolute Windows path such as `C:\...` is joined onto
  the application folder and fails. Use a path relative to the application
  folder, for example `..\ClassicCafeBackups\data-backup-...`.

Keep `BACKUP_ROOT` on the same drive as the application folder so the relative
path works. If backups are inside the application folder, `npm run restore-check`
with no argument finds the newest one, but an app-folder rename during an update
leaves them behind in the old folder.

The backup contains staff password hashes. Keep the backup folder private.

### 9.2 The daily commands

After service, or at least once a day:

```cmd
cd /d C:\classic-cafe-app
set DATA_DIR=C:\ClassicCafeTrial
set BACKUP_ROOT=C:\ClassicCafeBackups
npm.cmd run backup
```

The output names the exact folder it wrote, for example:

```text
Wrote C:\ClassicCafeBackups\data-backup-20261123-143012
  orders.db        100.0 KiB, 12 order(s), 24 line(s)
```

Read the folder name. Then run the restore check against **that** folder:

```cmd
npm.cmd run restore-check -- "..\ClassicCafeBackups\data-backup-20261123-143012"
```

A good result ends with:

```text
The backup opens and reads.
```

and exits 0. A failure exits non-zero. Do not update the app, and do not trust
that backup, until this passes.

Important: `restore-check` reports a backup with **zero orders** as a problem.
That is deliberate: an empty snapshot is what a failed backup looks like from
the outside. Before the trial has its first order, take one test order first, or
expect the check to report `The copy contains no orders`. After real orders
exist, a zero-order result is a warning, not a clean result.

There is **no combined nightly command in this build**. `npm run nightly` does
not exist yet (Slice 5 is not done). Run the two commands by hand, or schedule
only the backup and still run the restore check by hand against the new folder.
The backup script has no automatic pruning; keep old backups and watch disk
space. Do not delete backups without the owner's decision.

There is also **no restore command** in this build. `restore-check` only reads and
proves the copy opens. Copying a backup back over a live database is not covered
here; ask before doing it. The backup does not include `.session-secret` or the
trial marker, so a restore is not a one-step folder copy.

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
   restore check says `The backup opens and reads.` If the trial has no orders
   yet, create one test order first; the restore check reports an empty snapshot
   as a problem by design.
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

### Verified in this repository on 2026-11-24

- `npm.cmd test` passes **86 tests**: 23 hosting and 63 V1.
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
- `npm run backup` reads `DATA_DIR` and writes to `BACKUP_ROOT`; it copies
  `orders.db`, `config.json` and `menu.json`, not `.session-secret`.
- `npm run restore-check` opens a named backup, runs `PRAGMA integrity_check`,
  counts orders and exits non-zero when the copy has no orders.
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
- An actual restore from a backup. Only the restore **check** was run; no restore
  command exists in this build.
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
- [ ] The new folder has the intended tables and no rooms (`--tables` or
      `--tables-file`), or the pack's 10 tables by default.
- [ ] Each person has signed in once and chosen their own password.
- [ ] The server runs with `HOST=0.0.0.0` on port 3125.
- [ ] A staff phone on the private staff Wi-Fi opens `/healthz` and `/staff`.
- [ ] The firewall allows Node on Private only; Public is closed.
- [ ] Staff Wi-Fi and customer Wi-Fi are separate.
- [ ] A reboot starts the server automatically.
- [ ] One test order was created, backed up, and the restore check passed.
- [ ] The guest page shows a menu but no cart and no send button.
