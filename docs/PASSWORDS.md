# Passwords — Classic Café V1

This guide covers what is built after Slice 1A–1D. It contains no real password.
Temporary passwords are shown once on screen; never paste one into this file, a
chat, an issue or a commit.

There are two CMD windows:

- **Server window** — the window running `npm.cmd start`.
- **Scripts window** — a second window at the repository root, used for
  `scripts/add-staff.js` and `scripts/set-password.js`.

The browser steps use `http://localhost:3125/staff` on the café PC. With no
`HOST` set, the server accepts connections from this computer only. Phones can
reach it only when the server was started with `HOST=0.0.0.0`; the café PC's
start script sets that. Then replace `localhost` with the LAN address the server
prints, for example `http://192.168.1.20:3125/staff`. Staff phones use the
private staff Wi-Fi, never the customer Wi-Fi.

On the **real café PC**, do not set `DATA_DIR`. The scripts use the live
`data\config.json`, `data\orders.db` and `data\.session-secret`.

For **testing**, use a throwaway folder and set `DATA_DIR` in both windows. The
commands below copy only the committed example config and the menu. They never
copy the real `data\config.json`, `orders.db` or `.session-secret`.

## Throwaway test folder

1. CMD window: Scripts — test folder.

   ```cmd
   if not exist "C:\Users\user\AppData\Local\Temp\opencode\classic-cafe-data" mkdir "C:\Users\user\AppData\Local\Temp\opencode\classic-cafe-data"
   ```

2. CMD window: Scripts — test folder.

   ```cmd
   copy /Y data\config.example.json "C:\Users\user\AppData\Local\Temp\opencode\classic-cafe-data\config.json"
   ```

3. CMD window: Scripts — test folder.

   ```cmd
   copy /Y data\menu.json "C:\Users\user\AppData\Local\Temp\opencode\classic-cafe-data\menu.json"
   ```

   The copy is optional: `menu.json` ships with the application, and both the
   server and `scripts/e2e.js` fall back to the repository's `data\menu.json`
   when the test folder has none. Copy it anyway when the test is about menu
   edits, so the test folder is self-contained and the repository file is never
   touched.

4. CMD window: Scripts — test folder.

   ```cmd
   set DATA_DIR=C:\Users\user\AppData\Local\Temp\opencode\classic-cafe-data
   ```

5. CMD window: Server — test folder.

   ```cmd
   set DATA_DIR=C:\Users\user\AppData\Local\Temp\opencode\classic-cafe-data
   ```

6. CMD window: Server — test folder. Leave `HOST` unset: the test server stays on
   loopback and only this PC can connect. For a phone, use the optional home-Wi-Fi
   section below, never the café network or the customer Wi-Fi.

   ```cmd
   set PORT=3125
   ```

7. CMD window: Server — test folder.

   ```cmd
   npm.cmd start
   ```

The server creates `orders.db` and `.session-secret` in that folder on first
use. Those two files are test data and must never be copied back over the café's
files.

## One-step preview folder

`scripts/preview-setup.js` builds a throwaway folder in one command, without
touching `data\`:

- it copies `data\config.example.json` to `config.json` and `data\menu.json` to
  `menu.json`;
- it creates four fake accounts: `preview-waiter`, `preview-kitchen`,
  `preview-manager` and `preview-owner`;
- it prints one temporary password per account, once.

It refuses to run unless `DATA_DIR` is set to a folder outside the checkout, and
it refuses a folder that already holds accounts it did not create.

1. Scripts window — create the throwaway preview folder outside the repo.

   ```cmd
   set DATA_DIR=C:\Users\user\AppData\Local\Temp\opencode\classic-cafe-preview
   node scripts/preview-setup.js
   ```

   Read the four temporary passwords once. They expire after 7 days and stop
   working when each person chooses their own password. Note the manager's
   temporary password — you need it in step 3.

2. Server window — start the server on port 3125 against that folder. Leave
   `HOST` unset: the preview then stays on loopback and only this computer can
   connect.

   ```cmd
   set DATA_DIR=C:\Users\user\AppData\Local\Temp\opencode\classic-cafe-preview
   set PORT=3125
   npm.cmd start
   ```

3. Scripts window — run e2e with the manager's temporary password.

   ```cmd
   set BASE=http://127.0.0.1:3125
   set E2E_STAFF_USERNAME=preview-manager
   set E2E_STAFF_TEMP_PASSWORD=<the manager's temporary password from step 1>
   set E2E_STAFF_PASSWORD=<a new password, 8 characters or more>
   set E2E_STAFF_ROLE=manager
   node scripts/e2e.js
   ```

   The suite signs in with the temporary password, replaces it through the API,
   then runs all checks as manager; all checks should pass. Afterwards that
   account has `E2E_STAFF_PASSWORD`.

4. Clean up.

   - Press Ctrl+C in the server window to stop the server.
   - Optionally delete the throwaway folder:

     ```cmd
     rd /s /q "%DATA_DIR%"
     ```

   - Clear the variable from the window:

     ```cmd
     set DATA_DIR=
     ```

   The preview folder is fake data only. Never copy it over `data\`, and never
   point `DATA_DIR` at the café's folder.

## Phone check on my own home Wi-Fi only (never the café network)

Optional. Skip it for a preview on the café PC. Never do this on the café network
or on the customer Wi-Fi: passwords cross plain HTTP on the local network.

1. Server window — press Ctrl+C to stop the loopback server, then start it again
   so a phone can connect. `DATA_DIR` and `PORT` stay as they are.

   ```cmd
   set HOST=0.0.0.0
   npm.cmd start
   ```

2. Phone — connect to your own private home Wi-Fi, open the LAN address the
   server prints (for example `http://192.168.1.20:3125/staff`) and do the same
   steps as on the café PC.

3. Server window — when the check is done, press Ctrl+C to stop the server, and
   clear the variable so the next start stays on loopback.

   ```cmd
   set HOST=
   ```

Do not leave a server started with `HOST=0.0.0.0` running after the check.

## 1. Create a new person's account

1. CMD window: Scripts — café PC or test folder. Go to the repository.

   ```cmd
   cd C:\Users\user\Synctect-Clients\classic-cafe-app
   ```

2. CMD window: Scripts — test folder only. Set the throwaway folder.

   ```cmd
   set DATA_DIR=C:\Users\user\AppData\Local\Temp\opencode\classic-cafe-data
   ```

3. CMD window: Scripts — café PC only. Make sure no test folder is set.

   ```cmd
   set DATA_DIR=
   ```

4. CMD window: Scripts — same data folder as the server. Create the account.
   Replace the example username, display name and role; role is `waiter`,
   `kitchen`, `manager` or `owner`.

   ```cmd
   node scripts/add-staff.js newperson "New Person" waiter
   ```

5. CMD window: Scripts — read the temporary password printed once. Hand it to
   the person privately. It expires after 7 days and stops working as soon as
   they choose their own password.

6. Browser — café PC (use `localhost`) or phone (use the server's printed LAN
   address). Open the staff board and sign in.

   ```text
   http://localhost:3125/staff
   ```

7. Browser — the person's first sign-in opens the Profile sheet automatically.
   Only **Change password** and **Sign out** are available. Enter the temporary
   password as the current password, choose a new password of at least 8
   characters, confirm it, and submit.

8. Browser — the page reloads with the tabs for that person's role. The
   temporary password no longer works.

## 2. A person changing their own password

1. Browser — café PC (use `localhost`) or phone (use the server's printed LAN
   address). Open the staff board.

   ```text
   http://localhost:3125/staff
   ```

2. Browser — sign in with the person's own username and current password.

3. Browser — tap **Profile** in the header.

4. Browser — in **Change password**, enter the current password, the new password
   and the new password again. Submit.

5. Browser — the message **Password changed. Other devices are signed out.**
   confirms it. Every other session for that account is now invalid.

If this is a first sign-in with a temporary password, the Profile sheet opens by
itself and the tabs stay hidden until the password is changed. No CMD command is
needed for this section.

## 3. A manager resetting a waiter's or kitchen password

1. Browser — café PC (use `localhost`) or phone (use the server's printed LAN
   address). Open the staff board and sign in as the manager.

   ```text
   http://localhost:3125/staff
   ```

2. Browser — tap **Profile**, then find the person under **Staff accounts**.

3. Browser — tap **Reset** on that waiter or kitchen row. The reset is refused for
   another manager, the owner, or the manager's own account.

4. Browser — confirm the reset. A **Temporary password** dialog appears. It is
   shown once only. Use **Copy** or write it down, hand it over privately, then
   close the dialog. Reopening cannot show it again.

5. Browser — the person signs in with the temporary password. They are forced to
   choose their own password before any board data appears.

A reset clears the account's lock, ends every older session and expires after 7
days. A manager cannot read the person's old or new password. No CMD command is
needed for this section.

## 4. Unlocking a locked account

Five failed sign-ins for one username within fifteen minutes lock that username
for fifteen minutes. The error stays generic so it does not reveal whether the
username exists. The lock clears by itself when it expires.

1. Browser — café PC (use `localhost`) or phone (use the server's printed LAN
   address). Open the staff board and sign in as the manager.

   ```text
   http://localhost:3125/staff
   ```

2. Browser — tap **Profile**, then **Staff accounts**.

3. Browser — a locked waiter or kitchen row shows a **Locked** badge and an
   **Unlock** button. Tap **Unlock**.

4. Browser — the message **Account unlocked.** appears. The person's password is
   unchanged and they can sign in immediately.

If the locked account is a manager or the owner, there is no Unlock button for
it. Use section 5 on the café PC instead; `scripts/set-password.js` also clears
the lock. No CMD command is needed for a waiter or kitchen unlock.

## 5. Recovering a manager or owner password with `scripts/set-password.js`

Exact usage:

```text
node scripts/set-password.js <username>
```

The password is read from `STAFF_PASSWORD`. The argument form also works:

```text
node scripts/set-password.js <username> "<new-password>"
```

1. CMD window: Scripts — café PC or test folder. Go to the repository.

   ```cmd
   cd C:\Users\user\Synctect-Clients\classic-cafe-app
   ```

2. CMD window: Scripts — test folder only. Set the throwaway folder.

   ```cmd
   set DATA_DIR=C:\Users\user\AppData\Local\Temp\opencode\classic-cafe-data
   ```

3. CMD window: Scripts — café PC only. Make sure no test folder is set.

   ```cmd
   set DATA_DIR=
   ```

4. CMD window: Scripts — same data folder as the server. Put the new password in
   the environment, not in the command line. Replace the placeholder; never
   paste the real password into this file or a chat.

   ```cmd
   set STAFF_PASSWORD=<new-password>
   ```

5. CMD window: Scripts — run the exact command. Replace `<username>` with the
   manager or owner username.

   ```cmd
   node scripts/set-password.js <username>
   ```

6. CMD window: Scripts — clear the variable from the window.

   ```cmd
   set STAFF_PASSWORD=
   ```

7. Browser — sign in once with the new password to prove it works. The script
   stores only a scrypt hash, clears any lock, cancels any temporary-password
   state and signs out every older session. No server restart is needed.
