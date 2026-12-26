# Classic Café — Linux deployment guide

For the hosting partner. This describes the app in this repository as it is
today: a plain Node HTTP server with a static browser UI, SQLite through Node's
built-in `node:sqlite`, and **no runtime npm dependencies**. It is not Next.js.
There is nothing to build and no `npm install` is needed to run the server or
the test suite.

This guide covers one Linux host, one public subdomain, and one writable data
folder outside the repository. It does not approve a go-live: read the safety
rules first and do not expose the app while any of them is unmet.

## Read first — non-negotiable operating rules

- **Customer ordering is off and must stay off in V1.** The setting is
  `service.customerOrdering` in the venue config. Only the literal JSON boolean
  `true` turns it on; missing, `false`, `"true"` or anything else is off. While
  it is off, `POST /api/orders` returns `403 CUSTOMER_ORDERING_OFF` for every
  request, and the guest page shows the menu with no cart and no send button.
  Only signed-in staff create orders. Never set that flag to `true`.
- **Never expose demo or showcase accounts, and never expose the app while
  `DEMO_MODE` is on or any demo/showcase account exists.** Use real per-person
  staff accounts only, with customer ordering off.
- **Do not expose a free, foreign, or shared host with real data.** Until the
  owner decides otherwise, a free host, shared host, or any server outside the
  café may hold only fake data: no real staff accounts, no real orders and no
  real expenses.
- **No customer personal data.** V1 stores no customer names, phone numbers,
  emails, addresses, payment data or customer accounts. Do not add any.
- **Staff devices use the private staff Wi-Fi, never the customer Wi-Fi.**
  The app itself speaks plain HTTP. HTTPS is terminated at the reverse proxy
  described below, and the origin port must remain reachable only from the
  proxy on loopback. Do not open the app port to the network or internet.
- **Never set a shared venue password and never use `STAFF_PASSWORD_HASH`.**
  Every staff account has its own row and its own scrypt hash in the `STAFF`
  table. Passwords are created and reset with the repository scripts described
  below; they are never stored in `config.json`.
- **Never print, paste, email, commit or log secrets.** That includes
  temporary passwords, real passwords, scrypt hashes, `STAFF_PASSWORD`,
  `data/.session-secret`, environment file values, and the contents of the live
  `config.json`. Backups contain staff password hashes and venue config: keep
  every backup folder and backup drive private (`0700`/`0600`, owned by the
  service user), never email a backup, upload it to shared storage, or place it
  on a cloud drive.
- **Never delete an order, and never update or delete the audit log.** Both are
  append-only in the application and database.
- Call the figure **“sales minus recorded expenses”**, never “profit”.

---

## 1. What is required

| Item | Requirement |
|---|---|
| Node.js | **24.21.0** is what `.node-version` pins and what the repository is tested on. The minimum is **22.5.0** (`package.json` `engines.node`); the app uses built-in `node:sqlite`, so older Node will not start. |
| npm | Ships with Node. Used only as a command runner; there are no runtime packages to install. |
| Runtime dependencies | **None.** `node server.js` works on a fresh clone with no `node_modules`. The dev-only `qrcode` and `sharp` packages are not needed by the server or `npm test`. |
| OS user | A dedicated unprivileged account, for example `classic-cafe`. Do not run the server as root. |
| Process manager | `systemd` (example below) or equivalent that restarts after a crash and starts at boot. |
| Reverse proxy | nginx or equivalent terminating HTTPS for **one subdomain** and proxying to loopback. |
| Scheduler | `cron` or equivalent for the nightly backup and monthly restore rehearsal. |
| Clock | Correct system clock/timezone; backups and daily reporting use local time. |

Verify Node before continuing:

```bash
node --version    # must print v24.21.0 (or at least 22.5.0)
npm --version
```

Install Node 24.21.0 from the official Node.js distribution (or your normal
package channel) and make sure the service's `ExecStart` uses that binary. If
`command -v node` is not `/usr/bin/node`, adjust the paths in the examples.

### Suggested layout

Keep application releases, writable data, backups and logs separate:

```text
/opt/classic-cafe/releases/<release>   immutable application checkout (root-owned, read-only to service)
/opt/classic-cafe/current              symlink to the active release
/var/lib/classic-cafe                  DATA_DIR: writable venue data (outside the repo)
/var/backups/classic-cafe              BACKUP_ROOT: private backups (outside DATA_DIR and the repo)
/var/log/classic-cafe                  backup logs (private)
/etc/classic-cafe/classic-cafe.env     non-secret environment file (root-owned, not in repo)
/usr/local/sbin/classic-cafe-*.sh      small root-owned wrappers for cron
```

Create the service account and directories (choose a fixed UID/GID by your
normal process; `useradd --system` is fine):

```bash
sudo useradd --system --home-dir /var/lib/classic-cafe --shell /usr/sbin/nologin classic-cafe
sudo install -d -o root           -g root           -m 755 /opt/classic-cafe /opt/classic-cafe/releases
sudo install -d -o root           -g root           -m 755 /etc/classic-cafe
sudo install -d -o classic-cafe   -g classic-cafe   -m 700 /var/lib/classic-cafe
sudo install -d -o classic-cafe   -g classic-cafe   -m 700 /var/backups/classic-cafe
sudo install -d -o classic-cafe   -g classic-cafe   -m 750 /var/log/classic-cafe
```

Do not use a `DATA_DIR` inside the application directory, the repository, or
`data/`. The app's menu-editing code refuses an in-repository data folder, and
keeping data outside the release directory is what makes updates and rollback
safe.

---

## 2. Clone and start

Check out the approved commit/tag on branch `v1-staff-ops` into a new release
directory. Do not develop or store data in this checkout.

```bash
cd /opt/classic-cafe/releases
sudo git clone --branch v1-staff-ops <repository-url> release-YYYYMMDD
cd release-YYYYMMDD
git rev-parse HEAD          # record the exact commit being deployed
```

The release directory is read-only to the service user. The server only reads
code and static assets from it; all writable state goes to `DATA_DIR`.

Before the first production start, set the environment (see section 3), then
start once to create the first-run data folder and inspect the boot output:

```bash
cd /opt/classic-cafe/current
sudo -u classic-cafe env \
  DATA_DIR=/var/lib/classic-cafe \
  HOST=127.0.0.1 \
  PORT=3125 \
  PUBLIC_BASE_URL=https://<subdomain> \
  TRUST_PROXY=1 \
  node server.js
```

Stop it after checking the startup lines (`Ctrl+C` triggers a clean shutdown
and WAL checkpoint). For normal operation use the systemd service in section 6.

**Port note.** The server defaults to port 3000; **Classic Café uses 3125**.
If the chosen port is busy, the server tries the following ports rather than
exiting immediately. Make sure 3125 is free on the host and configure the
reverse proxy to the port the server actually binds. The boot output prints
the bound port.

### Environment variables

Use environment variables for host-specific settings. Never put secrets in
code, the repository, or a committed file.

| Variable | Production setting / meaning |
|---|---|
| `DATA_DIR` | Absolute path to the writable data folder **outside the repository**, e.g. `/var/lib/classic-cafe`. Holds `config.json`, `orders.db` (plus `-wal`/`-shm` while running), `.session-secret`, optional `menu.json`, and manager-uploaded menu photos/version snapshots. If unset, defaults to `./data` inside the repository — do not use that in production. A relative value resolves from the repository root. |
| `HOST` | Bind address. **Leave unset or set `127.0.0.1`** when behind the reverse proxy. The default with no `HOST` is loopback only. Set `0.0.0.0` only for deliberate direct access on a private staff LAN, never on a public host. |
| `PORT` | HTTP port. Default `3000`; for this client use **`3125`**. |
| `PUBLIC_BASE_URL` | The public HTTPS origin stamped into QR codes and the print sheet, e.g. `https://<subdomain>` with no trailing slash. It wins over `QR_BASE_URL` and over `qr.baseUrl` in the venue config. Set it to the exact published subdomain. Empty/whitespace counts as unset. |
| `QR_BASE_URL` | Backwards-compatible alias for `PUBLIC_BASE_URL`. Prefer `PUBLIC_BASE_URL`; do not set conflicting values. |
| `DEMO_MODE` | Leave **unset** in production. Only the exact string `1` enables demo mode (demo warning, demo limits, `reset-demo`). Off is the default. Never set it for the café service. |
| `TRUST_PROXY` | Set to **`1` only** when the app is behind a reverse proxy you control and the proxy overwrites `X-Forwarded-For` with the real client address. The per-address demo limit then reads the forwarded address instead of the proxy's loopback address. Guest ordering is off regardless. |
| `STAFF_PASSWORD_HASH` | **Do not set.** It is not an account mechanism for this app; each person has their own hash in `STAFF`. |
| `STAFF_PASSWORD` | Read only by `scripts/set-password.js` when invoked. **Never** put it in the service environment, a committed file, script arguments, or chat. |
| `BACKUP_ROOT` | Folder where `backup.js`, `nightly.js`, `restore-check.js` and `restore-copy.js` expect backups. Must be outside the repository and outside `DATA_DIR`, and not a filesystem root. Example: `/var/backups/classic-cafe`. |
| `BACKUP_COPY_DIR` | Optional second copy destination (USB drive or other private backup volume), used by `npm run nightly`. Never point it at cloud/shared storage. |

No passwords, tokens, keys or session secrets belong in the server's
environment. `config.json` has venue data only; staff accounts live in the
database.

---

## 3. First-run behaviour

On first import/boot with an empty or missing `DATA_DIR`, the server:

1. Creates `DATA_DIR` if needed.
2. Copies the committed `data/config.example.json` to
   `DATA_DIR/config.json` **only if that file does not exist**. An existing
   config, orders database and passwords are never overwritten.
3. Opens or creates `DATA_DIR/orders.db` in WAL mode, applies schema migrations
   and seeds the menu. It uses `DATA_DIR/menu.json` when present; otherwise the
   shipped `data/menu.json` is the fallback.
4. Creates `DATA_DIR/.session-secret` with mode `0600` if it does not exist.
   This file is a live credential and is never included in backups.
5. Starts with **zero staff accounts** on a fresh clone. Accounts are created
   explicitly with `scripts/add-staff.js`.
6. Prints the brand, the exact data folder it opened, `Staff accounts loaded:
   <n>` (a number only, never a username/hash/password), the bound port, the
   `QR base <url>` and whether it came from `PUBLIC_BASE_URL` or the config
   file.

The committed example is **demo-safe**, not production-ready: it sets
`service.customerOrdering: false` (keep it false), turns the unscanned demo
table picker on (`demo.allowUnscannedDemo: true`), and has a placeholder QR
base (`https://example.com`). After first start, edit the live
`/var/lib/classic-cafe/config.json` privately on the host:

- set `demo.allowUnscannedDemo` to `false` before real service;
- keep `service.customerOrdering` `false`;
- set the venue's brand, hours, tables, language and currency data as approved;
- set the QR base either as `qr.baseUrl` in the file or with
  `PUBLIC_BASE_URL` in the service environment (the environment value wins).
  It must be the exact public `https://<subdomain>` address that guests will
  reach.

Never print, paste or commit the contents of the live `config.json`. Restart
the service after editing it (config changes are also picked up on refresh,
but a restart is unambiguous). Use `data/config.example.json` as the reference
for structure; do not copy live venue data into the repository.

Check the first start before exposing anything:

```bash
curl -fsS http://127.0.0.1:3125/healthz
# {"ok":true}
```

---

## 4. Creating and operating staff accounts

There is no in-app account-creation screen and no shared venue password. Run
the scripts on the server against the same `DATA_DIR`, using the service
account so file ownership stays correct.

Create one person at a time:

```bash
cd /opt/classic-cafe/current
sudo -u classic-cafe env DATA_DIR=/var/lib/classic-cafe \
  node scripts/add-staff.js <username> "<Display Name>" <role>
```

- Username: 1–64 lowercase letters, digits, dots, underscores or hyphens; no
  spaces or capitals; placeholders such as `username` or `FULL NAME` are
  refused.
- Display name: 1–80 characters, no comma required here (this is the
  single-account script).
- Role: one of `waiter`, `kitchen`, `manager`, `owner`.
- The script creates the account with a **one-time temporary password**, stores
  only its scrypt hash in the `STAFF` table, and writes an audit entry
  (`staff.created`) without any password or hash. The password is printed
  **once** as a sign-in card. Hand it to that person privately; do not put it in
  chat, files, tickets, logs or commits. The temporary password expires after
  **7 days** or as soon as the person chooses their own password at first
  sign-in. Until then they can only change password or sign out.
- Running the script for an existing username is refused; use the reset paths
  below instead.
- Keep any roster/people list outside the repository and private. Never put
  passwords in it.

Password reset and unlock:

- A manager signed in at `/staff` can reset a `waiter` or `kitchen` account
  and unlock a locked waiter/kitchen account under **Profile → Staff
  accounts**. The temporary password is shown once and never again.
- A manager account, the owner account, or any account that needs recovery on
  the host is reset with `scripts/set-password.js`. Read the new password into
  `STAFF_PASSWORD` without putting it in shell history or a file:

  ```bash
  cd /opt/classic-cafe/current
  read -rs STAFF_PASSWORD        # type privately; not echoed
  export STAFF_PASSWORD
  sudo -u classic-cafe --preserve-env=STAFF_PASSWORD \
    env DATA_DIR=/var/lib/classic-cafe \
    node scripts/set-password.js <username>
  unset STAFF_PASSWORD
  ```

  The password must be at least 8 characters, with no leading/trailing
  whitespace. The script verifies the hash before committing, clears any lock,
  ends older sessions, never prints the password, and audits
  `staff.password_reset`. A manager's own reset is done with this script on the
  server/café PC; the owner cannot reset others. Five failed sign-ins for one
  username in fifteen minutes lock it for fifteen minutes; a manager unlock or
  password reset clears it.

Never log, screenshot or paste temporary passwords. The server's own output
never prints usernames, hashes or passwords.

---

## 5. Run as a service (restart after crash or reboot)

Create a non-secret environment file owned by root (systemd reads it as root
before dropping privileges; the service user does not need to write it):

```bash
sudo tee /etc/classic-cafe/classic-cafe.env >/dev/null <<'EOF'
DATA_DIR=/var/lib/classic-cafe
HOST=127.0.0.1
PORT=3125
PUBLIC_BASE_URL=https://<subdomain>
TRUST_PROXY=1
EOF
sudo chown root:root /etc/classic-cafe/classic-cafe.env
sudo chmod 600 /etc/classic-cafe/classic-cafe.env
```

Replace `<subdomain>` with the real public hostname in that file. Do **not**
add `DEMO_MODE` (leave it off), `STAFF_PASSWORD_HASH`, or any password. If you
set `qr.baseUrl` in `config.json` instead, `PUBLIC_BASE_URL` still takes
priority; keep both consistent.

Create `/etc/systemd/system/classic-cafe.service`:

```ini
[Unit]
Description=Classic Cafe V1 staff ordering server
Documentation=file:/opt/classic-cafe/current/docs/DEPLOY_LINUX.md
After=network-online.target local-fs.target
Wants=network-online.target

[Service]
Type=simple
User=classic-cafe
Group=classic-cafe
WorkingDirectory=/opt/classic-cafe/current
EnvironmentFile=/etc/classic-cafe/classic-cafe.env
ExecStart=/usr/bin/node /opt/classic-cafe/current/server.js
Restart=always
RestartSec=3
KillSignal=SIGTERM
TimeoutStopSec=15
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/classic-cafe
StandardOutput=journal
StandardError=journal
SyslogIdentifier=classic-cafe

[Install]
WantedBy=multi-user.target
```

Notes:

- `SIGTERM` gives the server up to 5 seconds to finish in-flight requests and
  checkpoint its WAL; `TimeoutStopSec=15` gives it room to exit cleanly.
- `ProtectSystem=strict` leaves only `DATA_DIR` writable (via
  `ReadWritePaths`). Do not add the repository or backup folder to the app's
  writable paths; backups run from their own cron wrappers.
- `Restart=always` plus `WantedBy=multi-user.target` restarts the process after
  a crash and starts it automatically after a reboot. The application also
  checkpoints its WAL at boot, so a crash does not lose committed orders.
- If Node is not at `/usr/bin/node`, update `ExecStart` to the exact binary
  path.

Enable and start, then verify the restart behaviour deliberately:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now classic-cafe
systemctl status classic-cafe --no-pager
journalctl -u classic-cafe -n 50 --no-pager

# Simulate a crash: the service must come back by itself.
sudo systemctl kill -s SIGKILL classic-cafe
sleep 5
systemctl is-active classic-cafe          # active
curl -fsS http://127.0.0.1:3125/healthz    # {"ok":true}
```

Also reboot the host once and confirm `systemctl is-active classic-cafe` and
`/healthz` again. The service journal prints only startup facts (data folder
path, staff account count, ports, QR base); it must never print passwords or
hashes.

---

## 6. Reverse proxy with HTTPS for one subdomain

Point one DNS record (A/AAAA) for `<subdomain>` at this host. Open only
**80/tcp and 443/tcp** from the internet (80 for certificate issuance/redirect,
443 for HTTPS). Do **not** open 3125 in the host firewall or router. The Node
server stays bound to `127.0.0.1:3125`.

Obtain a certificate for `<subdomain>` with your standard ACME client (for
example Certbot) and keep private keys under `/etc/letsencrypt/` or your normal
root-only location — never in the repository, chat or a backup folder shared
with others. Example nginx server blocks:

```nginx
# /etc/nginx/sites-available/classic-cafe
server {
    listen 80;
    listen [::]:80;
    server_name <subdomain>;

    location /.well-known/acme-challenge/ {
        root /var/www/certbot;
    }

    location / {
        return 301 https://$host$request_uri;
    }
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name <subdomain>;

    ssl_certificate     /etc/letsencrypt/live/<subdomain>/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/<subdomain>/privkey.pem;
    # Use modern TLS protocols/ciphers per your hosting standard.

    client_max_body_size 1m;

    location / {
        proxy_pass http://127.0.0.1:3125;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        # Overwrite (do not append untrusted client values) so the app's
        # TRUST_PROXY=1 setting reads the real client address.
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 30s;
    }
}
```

Enable the site, test and reload:

```bash
sudo ln -s /etc/nginx/sites-available/classic-cafe /etc/nginx/sites-enabled/classic-cafe
sudo nginx -t
sudo systemctl reload nginx
```

Only one subdomain is required. Serve the whole app (guest menu, `/staff`,
`/staff/history`, `/staff/receipt`, `/print` and `/api/*`) on the same origin
as `PUBLIC_BASE_URL`; QR cards encode `BASE/?t=<ID>`. Do not expose a second
hostname or the backend port.

### The health check

`GET /healthz` returns HTTP `200` and `{"ok":true}` without touching the
database. Use it for the process/proxy check:

```bash
curl -fsS http://127.0.0.1:3125/healthz
curl -fsS https://<subdomain>/healthz
```

It proves only that the HTTP process answers. It is not a backup proof and
does not exercise the database; use the restore check below for backups.

Also verify the public menu and staff pages over HTTPS:

- `https://<subdomain>/` shows the menu. Confirm there is **no cart and no
  send button**, and no DEMO banner (`DEMO_MODE` is off).
- `https://<subdomain>/staff` shows staff sign-in and works with a real
  per-person account.
- The boot journal shows the expected `Data folder /var/lib/classic-cafe`,
  `Staff accounts loaded: <n>` (matching the real accounts only), and
  `QR base https://<subdomain>   <- PUBLIC_BASE_URL` (or the config source).

---

## 7. Nightly backup and monthly restore rehearsal

Backups contain staff password hashes and the venue config. Keep
`BACKUP_ROOT`, any USB copy and rehearsal folders private (`0700` directories,
`0600` files, owned by `classic-cafe`). Never email, upload, or sync them to
shared/cloud storage.

What each command protects and does:

- `npm run backup` — takes a consistent snapshot of the SQLite database with
  `VACUUM INTO` while the server is running, copies `config.json`, copies
  `menu.json` (or the shipped menu when the data folder has none), and copies
  the **entire** `DATA_DIR/menu-photos` and `DATA_DIR/menu-versions` folders
  including nested files when they exist. A venue that has never uploaded a
  photo or saved a menu version simply has no optional folder; that is skipped,
  not a failure. It never copies `.session-secret` or a `-wal`/`-shm` file.
  Every copied file's size and SHA-256 is written to `backup-manifest.json` in
  the backup folder. The backup is assembled in a hidden staging folder and
  renamed to `BACKUP_ROOT/data-backup-<timestamp>/` only after every copy and
  checksum succeeds, so a failed run leaves no folder that looks complete.
- `npm run restore-check -- <backup folder or orders.db>` — opens the copy
  read-only, runs `PRAGMA integrity_check`, counts orders, order lines and
  related rows, and applies the empty-backup rule. It also verifies
  `backup-manifest.json` sizes and SHA-256 checksums when present, checks the
  optional `menu-photos` and `menu-versions` trees, and confirms every
  `/menu-photo/...` reference in `menu.json` resolves to a photo inside the
  backup. It prints `The backup opens and reads.` on success and exits non-zero
  on any failure. No backup is trusted until this has passed. Without an
  explicit path it checks the newest backup under `BACKUP_ROOT`; `DATA_DIR` must
  be set so it can compare with the live database.
- `npm run nightly` — requires `BACKUP_ROOT`. It refuses a filesystem root,
  the repository/application folder, `DATA_DIR`, or any folder inside those. It
  writes a `data-backup-*-nightly` folder containing the complete backup set
  above, runs `restore-check` against that exact folder, and **only if that
  passes** keeps the newest 14 marked nightly folders and deletes older ones
  (retention touches only direct children matching `data-backup-*-nightly` that
  carry `.nightly-backup.json`; manual, unmarked and nested folders are
  untouched). If `BACKUP_COPY_DIR` is set it copies the new folder there (for
  example a USB drive).
- Exit codes for `nightly`: `0` = PASS; `1` = FAIL (backup, restore check or
  retention failed — nothing pruned); `2` = WARN, local backup and restore
  check passed but USB copy failed. Local output and USB output print on
  separate lines. Do not ignore exit 2, but the local backup remains valid.

If the host was off at the scheduled time, cron does not catch up by itself:
run `npm run nightly` by hand as soon as possible after boot and record the
missed run. (A systemd timer with `Persistent=true` is an acceptable
alternative if your standard; the cron example below is the required minimum.)

### Cron wrappers (outside the repository)

Create root-owned scripts so cron has a stable environment and no secrets:

```bash
sudo tee /usr/local/sbin/classic-cafe-nightly.sh >/dev/null <<'EOF'
#!/bin/sh
set -eu
umask 077
cd /opt/classic-cafe/current
export DATA_DIR=/var/lib/classic-cafe
export BACKUP_ROOT=/var/backups/classic-cafe
# Optional private USB/second copy destination:
# export BACKUP_COPY_DIR=/mnt/usb-backup
exec /usr/bin/node scripts/nightly.js
EOF

sudo tee /usr/local/sbin/classic-cafe-restore-rehearsal.sh >/dev/null <<'EOF'
#!/bin/sh
set -eu
umask 077
cd /opt/classic-cafe/current
export DATA_DIR=/var/lib/classic-cafe
export BACKUP_ROOT=/var/backups/classic-cafe
backup="$(ls -dt /var/backups/classic-cafe/data-backup-*-nightly | head -n 1)"
target="/var/tmp/classic-cafe-restore-$(date +%Y-%m)"
exec /usr/bin/node scripts/restore-copy.js "$backup" "$target"
EOF

sudo chown root:root /usr/local/sbin/classic-cafe-nightly.sh /usr/local/sbin/classic-cafe-restore-rehearsal.sh
sudo chmod 755 /usr/local/sbin/classic-cafe-nightly.sh /usr/local/sbin/classic-cafe-restore-rehearsal.sh
```

Run both once by hand as `classic-cafe` and check the output before scheduling
them. Adjust `/usr/bin/node` if Node lives elsewhere. The backup log contains
only paths/counts; keep `/var/log/classic-cafe` restricted anyway.

Install a crontab for the service user (`sudo crontab -u classic-cafe -e`):

```cron
# Nightly consistent backup + restore check, 23:30 local time
30 23 * * * /usr/local/sbin/classic-cafe-nightly.sh >> /var/log/classic-cafe/nightly.log 2>&1

# Monthly restore rehearsal on the 1st at 03:15 local time
15 3 1 * * /usr/local/sbin/classic-cafe-restore-rehearsal.sh >> /var/log/classic-cafe/restore-rehearsal.log 2>&1
```

Expected successful nightly output includes:

```text
Local: PASS - /var/backups/classic-cafe/data-backup-<timestamp>-nightly
Restore check: PASS; retention kept 14, removed 0.
USB: copied to <private copy path>     # or: USB: not set
PASS
```

### Monthly restore rehearsal (manual check)

The cron job produces a read-only evidence copy in a new folder
`/var/tmp/classic-cafe-restore-YYYY-MM` outside the repository and outside
`DATA_DIR`. Each month, read the log and confirm it printed:

- `integrity_check: ok`
- order and account counts consistent with the live venue
- `The restored copy opens and reads.`
- `live data       : not touched`

Then, optionally and for the full rehearsal, start a **throwaway** server on a
different loopback port against that restored folder, sign in with a known
account, and stop it when done:

```bash
cd /opt/classic-cafe/current
sudo -u classic-cafe env \
  DATA_DIR=/var/tmp/classic-cafe-restore-YYYY-MM \
  HOST=127.0.0.1 \
  PORT=3126 \
  node server.js
```

Open it via an SSH tunnel or on the host's loopback only (`http://127.0.0.1:3126/staff`);
never expose port 3126. Do not point the live service at the rehearsal folder.
`restore-copy` refuses a non-empty target, the live `DATA_DIR`, any folder
inside it or containing it, and any folder inside the repository. It copies
`orders.db`, `config.json`, `menu.json`, and the complete `menu-photos` and
`menu-versions` folders including nested files. It validates the manifest
checksums and menu photo references before creating the target, checks every
copied file's SHA-256, verifies the restored photo references resolve, and never
copies `.session-secret`, so the rehearsal server creates its own session
secret. Missing optional folders are reported and left absent. If you need a
new rehearsal folder, choose a new empty path; keep rehearsal copies private
because they contain staff hashes. Remove old rehearsal folders only according
to your approved retention policy.

### Restoring a full data folder

Never restore directly over the live `DATA_DIR` and never point the live service
at a rehearsal folder. Stop the service, then use `restore-copy` to put a
verified backup into a **new empty folder outside the repository and outside
`DATA_DIR`**. Confirm the output prints `integrity_check: ok`,
`The restored copy opens and reads.`, and the photo/version counts match the
backup. The restored folder now holds the complete venue data: `orders.db`,
`config.json`, `menu.json`, `menu-photos/` and `menu-versions/`. To switch to it,
update `DATA_DIR` in the service environment to the restored folder, start the
service, and check `/healthz`, sign-in, menu photos and order history. The
server creates a fresh `.session-secret` there. Keep the failed or old data
folder privately for investigation; do not delete it as part of the restore.

---

## 8. Update procedure — backup first, tag, restart at night, rollback

Updates happen in a closed-period maintenance window at night, never during
service. The writable data stays in `DATA_DIR`, so replacing the release
directory does not touch orders, accounts or config.

### Before the update

1. **Take and prove a backup first.** Do not proceed unless the restore check
   passes:

   ```bash
   sudo -u classic-cafe env \
     DATA_DIR=/var/lib/classic-cafe \
     BACKUP_ROOT=/var/backups/classic-cafe \
     /usr/bin/node /opt/classic-cafe/current/scripts/nightly.js
   ```

   Require `Local: PASS` and `Restore check: PASS`. If `BACKUP_COPY_DIR` is
   configured, resolve any USB warning before continuing. Keep the pre-update
   backup until the update is verified.

2. **Tag the current release and record what is running.** Tags are local
   planning markers; do not push or rewrite remotes as part of deployment.

   ```bash
   cd /opt/classic-cafe/current
   git rev-parse HEAD
   git tag "pre-update-$(date +%Y%m%d-%H%M%S)"    # local tag for rollback reference
   readlink -f /opt/classic-cafe/current            # record the current release path
   ```

3. **Prepare the new release in a new directory** and run the offline test gate
   there with no live data variables set:

   ```bash
   cd /opt/classic-cafe/releases
   sudo git clone --branch v1-staff-ops <repository-url> release-YYYYMMDD
   cd release-YYYYMMDD
   git rev-parse HEAD
   env -u DATA_DIR -u BACKUP_ROOT -u DEMO_MODE npm test
   ```

   Do not continue if tests fail. Do not copy or modify `DATA_DIR`, and do not
   overwrite the old release directory. Never put data/backups/config inside a
   release directory. Keep the old release directory for rollback.

4. **Tag the new release locally** once it has passed validation, for example
   `git tag "deploy-$(date +%Y%m%d)"`. Record the commit hash in your change
   record.

### At night — switch and restart

5. Announce/stop service orders (café closed). Switch the symlink and restart
   during the window:

   ```bash
   sudo systemctl stop classic-cafe
   # confirm it stopped cleanly (SIGTERM checkpoints the WAL)
   systemctl is-active classic-cafe || true
   sudo ln -sfn /opt/classic-cafe/releases/release-YYYYMMDD /opt/classic-cafe/current
   sudo systemctl start classic-cafe
   systemctl status classic-cafe --no-pager
   ```

   For a stricter atomic symlink swap, create the new link as a temporary
   symlink and rename it over `current`. Do not delete the old release.

6. **Verify after restart:**

   ```bash
   curl -fsS http://127.0.0.1:3125/healthz
   curl -fsS https://<subdomain>/healthz
   journalctl -u classic-cafe -n 50 --no-pager
   ```

   Check the journal shows the correct `Data folder /var/lib/classic-cafe`,
   `Staff accounts loaded` count, port 3125 and the correct QR base. Sign in
   at `/staff` with a known account, confirm existing orders and history are
   present, confirm the guest page has no cart/send button, and run one manual
   `npm run backup` + `npm run restore-check` after the update succeeds.

### Rollback

If the new release fails health checks, sign-in, ordering or display during
the window:

1. Stop the service so no writes occur:
   `sudo systemctl stop classic-cafe`.
2. Point `/opt/classic-cafe/current` back to the previous release path/tag
   recorded in step 2, then start:
   `sudo ln -sfn /opt/classic-cafe/releases/<previous-release> /opt/classic-cafe/current && sudo systemctl start classic-cafe`.
3. Check `/healthz`, `journalctl -u classic-cafe`, and sign in. The old release
   stays available; do not delete the failed release either — keep both for
   investigation.
4. If the database/schema itself was changed by the failed update and the old
   code cannot read it, stop the service and restore the pre-update backup into
   a **new empty folder outside the repository and outside `DATA_DIR`** using
   `restore-copy`, verify it (`The restored copy opens and reads.`), then point
   `DATA_DIR` in `/etc/classic-cafe/classic-cafe.env` at that restored folder
   and start the old release. Only orders written after the pre-update backup
   are lost in that case; the maintenance window is why the update is done at
   night. Preserve the failed data folder privately for investigation; do not
   delete it. Treat restored folders as private because they contain staff
   hashes.

Never overwrite live data with a restore, never delete an old release or a
failed data folder, and never push/force-update resets as part of rollback.

---

## 9. What must never be committed

Before committing, check `git status --short` and stage only the specific files
changed, by name. Never use `git add -A` or `git add .`, and never commit:

- `.env` files, environment files, `STAFF_PASSWORD`, real passwords, one-time
  temporary passwords, scrypt hashes, API tokens or keys;
- `data/config.json` (live venue config; gitignored) or its contents in chat,
  logs, issue text or commits — only `data/config.example.json` is tracked;
- `data/.session-secret` (created at runtime);
- `data/orders.db` and its `-wal`, `-shm` and journal files;
- backup folders (`data-backup*/`, `data-baseline*/`) or USB/backup copies;
- rehearsal/restored data folders;
- logs, `e2e-output.txt`, `node_modules/`;
- TLS private keys, certificates/ACME account keys, systemd env files, or any
  host-specific secret;
- real staff rosters/people files (keep them outside the repository and
  private), real customer data (V1 must not collect any), and real staff
  expenses or orders in this repository copy;
- `data/menu-photos` or `menu-versions` (they live under `DATA_DIR` at runtime,
  outside the repo).

`.gitignore` covers many of these paths, but do not rely on it alone: a file
forced into git or placed at the repository root can still leak. If a secret
is ever committed by accident, stop, rotate/reset the affected credential by
the proper procedure, and tell the owner, do not just delete the commit.

---

## 10. One-page checklist

Copy this into the handover record and tick every line before announcing the
service:

- [ ] Node is **24.21.0** (`node --version`), at least 22.5.0; no runtime
      `npm install` required.
- [ ] App checkout is on branch `v1-staff-ops` at the approved commit/tag;
      release directory is read-only to the `classic-cafe` service user.
- [ ] Dedicated unprivileged `classic-cafe` user exists; `DATA_DIR` is
      `/var/lib/classic-cafe` or another path **outside the repository** with
      `0700` ownership; `BACKUP_ROOT` is outside both the repository and
      `DATA_DIR`.
- [ ] First start created `DATA_DIR/config.json` and `orders.db`; the live
      config has `service.customerOrdering: false`,
      `demo.allowUnscannedDemo: false`, venue details verified, and the QR
      base set to `https://<subdomain>` (`PUBLIC_BASE_URL` or config).
- [ ] `DEMO_MODE` is unset/off; no shared venue password; `STAFF_PASSWORD_HASH`
      is not set; no demo/showcase accounts remain.
- [ ] Every real staff member has their own account created with
      `scripts/add-staff.js`; each has signed in once and chosen their own
      password; temporary passwords were handed over privately and never
      written to files/chat/commits.
- [ ] `npm test` passed on this release with `DATA_DIR` unset and no live data
      variables.
- [ ] systemd service is enabled and active; `Restart=always`; verified it
      restarts after a `SIGKILL` crash and after a full host reboot.
- [ ] `/healthz` returns `{"ok":true}` on `http://127.0.0.1:3125/healthz` and
      `https://<subdomain>/healthz`.
- [ ] Reverse proxy serves only the one subdomain over HTTPS; port 3125 is bound
      to loopback and closed in the host/router firewall; TLS certificate is
      valid and auto-renews; private keys are root-only and outside the repo.
- [ ] `TRUST_PROXY=1` is set only because the proxy overwrites
      `X-Forwarded-For`; guest page shows menu with no cart and no send button;
      `POST /api/orders` refuses guests (`403 CUSTOMER_ORDERING_OFF`).
- [ ] Staff devices use the **private staff Wi-Fi**, never the customer Wi-Fi.
- [ ] Backup folders and any USB copy are private (`0700`/`0600`); backups
      contain staff hashes/config and are never emailed, uploaded or put on
      cloud/shared storage.
- [ ] Nightly cron ran manually and printed `Local: PASS` and
      `Restore check: PASS`; if `BACKUP_COPY_DIR` is configured, USB copy
      succeeded (or its warning is resolved). The backup contains `orders.db`,
      `config.json`, `menu.json`, `backup-manifest.json`, and any existing
      `menu-photos`/`menu-versions` folders.
- [ ] Cron entries are installed for 23:30 nightly and the 1st at 03:15 monthly
      restore rehearsal; missed runs after host downtime are run by hand.
- [ ] Monthly restore rehearsal printed `The restored copy opens and reads.`
      with matching order/account counts; the throwaway rehearsal boot (if
      used) ran only on loopback and never touched live data.
- [ ] Update runbook rehearsed/agreed: backup and restore check pass first,
      current release tagged locally, update applied in a new release directory
      at night, `/healthz` and sign-in verified, old release kept for rollback.
- [ ] `git status --short` is clean of secrets, `data/config.json`, database
      files, backups, logs, `.env`, environment files and TLS keys; only
      approved source changes are committed by name.
- [ ] No customer personal data is present anywhere; no customer ordering; no
      live customer ordering enabled.
