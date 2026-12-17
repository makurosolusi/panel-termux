# Changelog

## [Unreleased]

## [0.14.1] - 2026-12-17

### Added

- Create site: paste a whole `.env` instead of typing variables one by one. Use the new "Paste .env" button, or paste several lines (or `KEY=VALUE`) into any variable field. JSON objects, `KEY: value` and `docker -e` lines work too. `PORT` and `DATABASE_URL` are skipped, a summary shows what was added, replaced or skipped, and "Undo" reverts it. The site page's env editor gets the same smart paste.

## [0.14.0] - 2026-12-16

### Added

- Docker: with the tunnel skipped (`--skip tunnel`), you can now create sites on local ports (`sites.port_range`) with no domain. Publish the ports on the container (for example `127.0.0.1:3001-3010:3001-3010`) and route to them yourself. After `cloudflared tunnel login` and `panel init`, existing sites stay and "Add domain" adds a hostname. See `docs/cli/docker.md`.

### Fixed

- Docker: when `panel init` rewrites `.env` from the container environment (for example a changed `APP_BASE_URL`) while the panel is already running from a saved volume, init now restarts the panel so it uses the new values. Before, Google sign-in kept failing with "Invalid origin" until you ran `panel service restart panel`.

## [0.13.0] - 2026-12-14

### Added

- Backups keep Google Drive from filling up. The Drive card forecasts where backups level off, or how many days until Drive reaches 90%. The Overview warns early, when usage passes 70% or 90% is less than 30 days away, and says whether the space is used by backups or by other Google data.
- Backups of deleted sites (their last database dumps) now expire after `backup.orphan_days` (default 90; 0 keeps them forever). The Backups page shows "Source deleted, kept until <date>".

### Fixed

- When your phone cannot look up a domain name (DNS) but the app on it answers, the panel no longer says "the problem is in the tunnel". It shows a warning that the phone's DNS failed, that visitors may not be affected, and suggests Private DNS `one.one.one.one`.

### Changed

- When an upload would push Drive past 90%, the panel first deletes older runs (still keeping `backup.keep_min_runs` runs and the newest good copy of every item) and retries once; it skips the item only when that frees nothing. The "Drive almost full" error stays visible until the skipped item uploads.

## [0.12.0] - 2026-12-11

### Added

- `docs/SERVER_KRETERIA.md`: one reference for what an app needs to run on a panel server (binary, env, ports, database, health, signals, logs), the supported hosts, every `panel` command and the limits.
- Docker guide: how to reach sites without Cloudflare (nginx, frp, Tailscale, LAN) by publishing a port range that matches `sites.port_range`; the compose file carries a commented example.

### Changed

- Sites now get their `.env` (`PORT`, `DATABASE_URL` and your variables) as real environment variables, so Rust, Go and other non-Bun binaries work without a dotenv library. Existing sites pick this up on their next deploy, rollback or cleanup.
- `panel doctor` lists the Cloudflare checks as skipped after `panel init --skip tunnel` instead of reporting errors.

### Removed

- Everything left from pm2: `panel move-sites`, `panel docs pm2`, and the `pm2_present` refusal (API code, Setup row, doctor row, init guard). **Breaking:** a phone that still runs its sites with pm2 is no longer blocked and could run each site twice; move it with 0.11.0 or earlier before upgrading.

## [0.11.0] - 2026-12-08

### Added

- Docker mode: a multi-arch image (amd64 and arm64) at `ghcr.io/makurosolusi/panel-termux`, published with every release. The container runs the panel, your sites, PostgreSQL and cloudflared under runit, keeps everything in one `/data` volume, and runs `panel init` on every start so a restart or recreate picks up where it left off. Settings come from the container environment.
- `deploy/docker/panel-compose.yml`: a ready stack for the Portainer web editor or `docker compose`. Fill `APP_BASE_URL`, `SUPER_ADMIN_EMAILS`, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`; deploy refuses to start while one is empty. Use `PANEL_INIT_ARGS=--skip tunnel` and `PANEL_BIND=0.0.0.0` without a Cloudflare domain. Guide: `panel docs docker`.

## [0.10.1] - 2026-12-08

### Added

- `panel service status|start|stop|restart|logs|install`: one command to manage the panel, sites, cloudflared and PostgreSQL on Termux and Linux, without raw `sv` commands or service folders. `restart panel` waits until the panel is healthy, `stop panel` and `stop all` ask first (`-y` skips), and `logs` shows or follows a service log. When runit is missing, every subcommand explains that runit is required and offers to install it with `panel init`.

### Changed

- Hints printed by `panel doctor`, `panel init`, `panel rollback`, the web UI and the guides now point to `panel service ...` instead of raw `sv` commands.
- `panel serve` warns when runit is missing on a real Termux or Linux host and the panel falls back to simulated services.

### Fixed

- `panel doctor` on Linux no longer reports the systemd unit as missing when `systemctl` cannot reach the system bus; it explains how to install dbus instead.

## [0.10.0] - 2026-12-07

### Added

- Plain Linux mode for Debian 12+ and Ubuntu 22.04+ (arm64 and x64, systemd). Download `panel-linux-arm64` or `panel-linux-x64` from the release and run `./panel init` as a normal user with sudo. Init installs runit, util-linux, PostgreSQL and cloudflared (from the Cloudflare apt repository) with apt, and starts the systemd unit `panel-termux.service`. The unit supervises the panel, your sites and the tunnel with runit, and keeps the runit folders under `~/panel/var`. Containers and hosts without systemd are not supported. Guide: `panel docs linux`.
- Releases include both Linux binaries in `SHA256SUMS`.
- `panel doctor` checks the Linux packages and the systemd unit, and warns when run as root.
- `panel init` on Linux stops with a clear message when sudo is missing or needs a password. Running it as root works, with a warning.

### Changed

- Site deploys on Linux accept native glibc, musl and static binaries for the host architecture. Android builds and binaries for the wrong architecture are rejected, with the right `--target` hint.
- Android-only parts (battery, phantom process setting) are hidden on Linux.

## [0.9.2] - 2026-12-07

### Added

- Drag and drop a binary onto a site's Deploy card, for the first deploy and for updates. It goes through the same checks, resume prompt and upload as the file picker. Several files or a folder are refused with a message, and a file dropped just outside the card no longer opens in the browser tab.

## [0.9.1] - 2026-12-06

### Fixed

- `panel init --yes` in a terminal (`ssh -tt`) no longer hangs on "Restart cloudflared so the tunnel changes apply?": `--yes` now restarts cloudflared through runit, and `--yes` never waits for an answer anywhere in `init` (DNS moves and package replacements stop with the exact command instead, `pkg upgrade` is skipped in favour of the guarded install, `.env` values and the tunnel name are not asked).
- An upgrade now turns on tunnel metrics itself: it rewrites the cloudflared run script that an older `panel init` wrote (only that exact file) and restarts cloudflared, instead of asking for a second run in a terminal.
- Ctrl-C sent as a signal (`kill -INT`) during an `init` question now stops it instead of being ignored.
- Battery power showed "charging" while the phone was draining on phones that report a positive current while discharging (POCO). The direction now comes from the charging status and plug, the size from the current (µA or mA), and `current` is preferred over `current_average`.

## [0.9.0] - 2026-12-06

### Added

- Overview has a **Phone right now** block that updates every 10 seconds: processor activity per core, system load, how long the phone has been on, battery current and health, internet traffic through the Cloudflare tunnel, and the sites and services using the most processor and memory. Processor activity is an estimate (how fast the cores run compared with their top speed, because Android hides real usage); an (i) button says so in plain words.
- **Trends** charts for battery temperature, processor activity, load, battery current, tunnel requests and errors, and database size and connections. Hover, tap, or use the arrow keys on a chart to read the value at that time.
- Each site page has a **Usage** section with processor and memory over 24 hours or 7 days and the response time of its domains (usual and slowest, with a "Slow" mark).
- **Services** shows processor and memory per service; **Databases** shows the total size, connections out of the limit, and queries running too long (without the query text).
- Settings → Monitoring: **Battery hot from (°C)**, **Battery critical from (°C)** and **Slow site from (ms)**.
- Anything the phone cannot read says "Not available on this phone" instead of showing 0.

## [0.8.2] - 2026-12-06

### Fixed

- **SSH keys**: the key flagged as shipped by server-termux is often the owner's own and only key, and the panel let you remove it, which could lock you out of SSH. The last-key guard now counts it like any other key, and the flag is a neutral note ("shipped by server-termux 0.2.2 and earlier, remove it only if it is not yours") with a **This is my key** button that hides it (recorded in the audit log).
>
## [0.8.1] - 2026-12-06

### Added

- **SSH keys** in Settings → Security (super admin): see which keys can sign in to the phone over SSH (type, fingerprint, name), add a key by pasting it or from an https address such as `https://github.com/<account>.keys`, and remove a key by typing `remove`. The panel never removes the last key while SSH accepts keys only, keeps a copy of the old file before each change, and marks the old server-termux maintainer key as "Not yours". Changes need a fresh sign-in and appear in the audit log with the key fingerprint.

## [0.8.0] - 2026-12-06

Notable: new installs back up to Google Drive by default (free, no credit card). S3-compatible storage (R2, Backblaze B2) moves under **Advanced**, and existing S3 setups keep working and stay on S3.

### Added

- Public **/privacy** and **/terms** pages (no sign-in, English and Indonesian, contact = the first Super Admin email), linked from the landing footer. Google needs both links before it lets you publish the app.
- The Drive card's "Publish your Google app" step first lists the Branding values (app name, home page, privacy and terms links, authorized domain) with a copy button each.
- When Google connects the wrong account (`email_does_not_match`) or refuses, the Drive card now says why and how to fix it; after a successful connect it shows a "connected" banner.
- Back up to your own Google Drive: free, no credit card, no bucket. **Settings → Backup** has a Google Drive card with the two one-time Google Cloud steps as ready-made links (turn on the Drive API, publish the app), a **Connect Google Drive** button, **Test**, **Open folder in Drive**, **Back up now**, **Disconnect**, and the storage used (for example 3.1 GB of 15 GB). Each failure (API off, app still in Testing, access removed, Drive almost full) names the missing step with one fix button.
- The Backups page says where backups go (the Drive account and storage, or the S3 bucket), shows where to download a Drive item for a manual restore, and shows a Google Drive problem as a banner with a link to the card.
- **Restore panel.db** on a backup run (super admin, fresh session, type the panel address): the panel checks the file, keeps a copy of the current database, restarts by itself and reloads the page. It warns first when the backup was made with a different data key, and after the restore it says which settings must be entered again and whether Google Drive needs to be connected again.
- New setting `backup.target` (`gdrive` or `s3`), changed with the buttons in the Backup card.
- While a Google Drive problem needs you (API off, app still in Testing, access removed), the daily backup is paused, and the Drive card and the Backups page say so.
- Hung sites: when a site's app is online but gives no answer to 3 checks in a row, the Overview shows "Site <name> stopped answering" (problem `site_hung`) and the panel restarts the app once, at most once per 30 minutes per site and never during a site change or right after your own restart. Any HTTP answer, a 500 too, counts as answering.
- `panel init` writes a Termux:Boot script that logs one line per boot to `$PREFIX/var/log/panel-boot.log` (kept small) and then starts runit and the watchdog, each with a time limit. Existing phones get the new script the next time `panel init` runs. `panel doctor` has a new check, "The last boot ran the boot script", and warns when Termux:Boot left no line.
- `panel init` writes guides on the phone for people and AI agents: `~/README.md`, `~/CLAUDE.md` (with `~/AGENTS.md` linked to it), `~/sites/README.md`, and Indonesian copies of the two READMEs. A guide you edited is never overwritten; an unedited copy left by server-termux is replaced by the current one.
- `panel doctor` row `pkg_glibc_runner`: a warning when a site runs through `grun` but `glibc-runner` is missing, with the install line.

### Changed

- Backups default to Google Drive for new installs. S3-compatible storage (R2, Backblaze B2) moved under **Advanced** in Settings → Backup, collapsed unless S3 is in use. Existing S3 installs keep working and stay on S3.
- The Google sign-in guide (`panel docs google`, README) now says to press **Publish app** under Audience instead of listing Test users, and mentions that Drive backups stop after 7 days while the app is in Testing.
- Setup card, landing page and README describe Google Drive as the default backup place.
- The Termux:Boot step of `panel docs android` now describes the boot log and what a missing line means.
- `panel init` is now the only installer, with the phone guides. A phone set up with server-termux needs nothing undone: run `panel init`.
- The boot script removes sshd's `down` file (an openssh upgrade puts it back) when `panel init --ssh-key` set up key-only login, so ssh still starts after a reboot.

### Removed

- The separate server-termux repo and installer are retired. Use `panel init`.

## [0.7.0] - 2026-12-06

### Added

- "Disable child process restrictions" (Android Developer options) is now mandatory. Without it Android kills sshd, your sites and runit and the server loses all supervision. While it is off, super admins see a banner on Overview and Sites with a step-by-step guide and a "Check again" button (it disappears by itself once the setting is on), Sites → Setup has a required row, Overview lists a danger problem (also sent to Telegram), `panel doctor` reports an error and `panel init` warns.
- While it is off, creating a site, adopting a site and the first deploy of a site are refused with `child_process_restrictions_required` (409) and the buttons are disabled with the reason. Start, stop, restart, redeploy of a running site, rollback, env edits, backup, delete and login are never blocked, and neither is a phone that cannot be asked.
- On Android 12 and 13, where the adb `device_config` route does not show in the property, a super admin can confirm by hand. The confirmation is tied to the Android build and lapses after an OS update.
- New endpoints: `GET /api/panel/android/child-process` (admins, read-only state that drives every button and the banner), and for super admins `POST /api/dev/android/child-process/check` and `.../confirm` (audited as `android.child_process_confirm`).
- Only a managed site that never ran counts as a first deploy; adopted sites and any site with a binary or deploy history are never refused. A refusal always re-reads the phone first, so a fixed phone is never refused by a cached answer, and a brief read failure keeps the last known state for 10 minutes instead of flapping.
- `panel move-sites [--apply | --rollback]`: the one-off move of the sites from pm2 to runit. Without a flag it only prints the plan. `--apply` checks the phone first, stops the panel service, backs up, converts `ecosystem.config.js` strictly (only name, cwd, script, args, env and `interpreter: "none"`; anything else stops it and names the key, never a value), stops pm2 through its runit service, proves its processes, sockets, ports and folders are gone, writes `apps.json` (600), starts and verifies every site, and brings the panel back. Any failure rolls back by itself; `--rollback` does it by hand. pm2 is never called, so a hung pm2 does not matter. Guide: `panel docs pm2`.
- A watchdog (`~/panel/panel-watchdog`, installed by `panel init`) starts runit again when Android kills it. It never signals, stops or removes anything. It runs every 15 minutes from `termux-job-scheduler` (job 4271, persisted, no battery or network condition) and replaces a job that also starts runit (`ensure-services`).
- `panel doctor` rows `pm2_present`, `sites_supervised` and `pkg_util_linux`.
- On an existing install `panel init` adds the panel service's `finish` (back-off when a copy of the panel still holds the port) and its own `log/run`, also for a cloudflared service whose run script is ours.

### Changed

- **Breaking:** sites run as runit services instead of pm2. pm2 and Node.js are no longer installed. A phone that still runs its sites on pm2 must run `panel move-sites --apply` once: `panel init` stops (exit 3) and the panel starts no site until then.
- **Breaking:** "Disable child process restrictions" is required. Creating, adopting and first-deploying a site are refused until it is on (see Added).
- **Breaking:** `ecosystem.config.js`, the `deploy/pm2` templates and pm2 settings are no longer read. Sites are defined in `apps.json`.
- Each site is its own runit service (`site-<name>`, generated from `apps.json`). A site stopped in the panel stays stopped after a reboot. A site whose service was installed but never started (the panel was killed in between) is started at the next boot.
- `panel init` stops before changing anything (exit 3) while the `pm2` service still runs, and the panel starts no site then. `util-linux` (flock, setsid) replaces Node.js and pm2 in the packages `panel init` installs, and `panel init` makes `~/sites` and an empty `apps.json` instead of an ecosystem file.
- The CLI runs `sv` from the home folder, so `panel init` and `panel rollback` work from `/`.
- Sites now run as their own runit service, so the web panel no longer talks about pm2. The Sites → Setup card has a **supervisor** row instead of the pm2 and ecosystem rows, and the "Manual steps", "Restart pm2 now" and "Start pm2" buttons are gone.
- A refused site change (start, stop, restart, deploy, rollback, delete) now says why in plain words with the one fix: the supervisor is not running (`unsupervised`), the old pm2 service is still running (`pm2_present`, stop it with `sv down pm2`), a runit service named `site-<name>` was not made by the panel (`foreign_service`), or `flock`/`setsid` is missing (`tools_missing`, `pkg install util-linux`). The same text shows in the toast, the job step, the deploy blocker and the Setup row.
- Each app has one combined log. The stdout/stderr switch is gone from the log page, and the app log on a failed job shows the last 50 lines of that log.
- The Setup card only lists what the panel can still fix itself (create the sites folder, rebuild a broken `apps.json`, from `apps.json.bak` when it is readable). Adopted sites keep their entry. The Apps page has no "modules" section.
- Env variables set in an adopted site's `apps.json` entry are marked "Set in apps.json" (was "Set by pm2").
- Landing page, Indonesian and English copy, `docs/content-guide.md` and the README no longer describe pm2.

### Removed

- pm2 and Node.js (no longer installed by `panel init`), `ecosystem.config.js` handling, the `deploy/pm2` templates and the `node` and `pm2` rows of `panel doctor`. No cluster, cron or watch mode; the stop signal is TERM; logs are under `$PREFIX/var/log/sv/site-*`.
- The "Start pm2" button and the checked "Restart pm2 now", with the undo-and-restart flow and the ecosystem file fixes behind them.

## [0.6.3] - 2026-11-29

### Fixed

- A service whose runit supervisor (runsv) was killed no longer shows as running. Android's child process limit can kill runsvdir and a service's runsv while the service itself keeps running; its leftover status file still said "run", so `panel doctor` and the panel showed it green. The panel now checks that a runsv is really there, the way `sv` does.
- `panel doctor` shows an error "Services run without runit" naming those services, with the safe fix: turn on Developer options → Disable child process restrictions, set Termux, Termux:Boot and Termux:API to Unrestricted battery with Autostart, avoid new Termux sessions and interactive ssh logins, then reboot the phone. It no longer suggests reopening Termux in that state, because every login shell starts a new runsvdir, which makes those services restart forever.
- `panel init` stops before changing anything while services run without runit (exit 3), instead of starting runit over them, and tells you what to do and how to continue after the reboot. `panel init --dry-run` exits with code 3 in the same case.
- The panel does not show those services as running. Start, Stop and Restart are hidden for them, and any action sent for them is refused with `not_supervised` (409).
- A phone where runit has simply not started yet is no longer blamed on Android. `panel doctor` reports "<name> is not running" with the runit hint instead.
- A process id reused by another process is no longer mistaken for a running service or an orphan after a stale runit `supervise` file is left behind.
- `panel docs android` has a new section, "Services running without runit".

## [0.6.2] - 2026-11-29

### Fixed

- Settings → Cloudflare → **Test token** no longer rejects a valid token created under My Profile → API Tokens when the account ID is filled in. The check now follows the token type (account tokens starting with `cfat_` and user tokens use different Cloudflare endpoints) and retries the other one when the first refuses it.
- The Cloudflare account ID is optional: it is only used for account tokens, and the panel finds it from your zones when left empty. The error message no longer blames the account ID.

## [0.6.1] - 2026-11-28

### Fixed

- `panel init --ssh-key` now makes SSH start when the phone boots in every case. Before, an sshd started by hand (or already under runit) kept the package's `down` file, so after a reboot nobody could ssh in, and a second run still called SSH complete. Init removes the file, and an sshd started by hand is left running with the exact `kill` and `sv up sshd` to move it under runit.
- `panel doctor` has a new check, "sshd starts automatically when the phone boots". It warns when sshd is in use but has a `down` file or runs outside runit, and says how to fix it.
- When two sshd processes run by hand, init names the one on the configured port (8022 unless `sshd_config` says otherwise) instead of the first one it found.
- Without `--ssh-key`, `panel init` now says when SSH will not start at boot and how to turn it on.
- Ctrl-C during `panel init` prints a one-line summary and the command to continue, and the next run resumes the install ("Resuming an install that did not finish") instead of treating it as a repair. The Cloudflare login now gives up after 10 minutes with the same hint. An interrupted first install resumes where it stopped (it leaves the marker `$PREFIX/tmp/panel-init.unfinished`, which only counts for the same release).
- `panel init` output: the Cloudflare login address is printed once, the panel service step shows a result line, and the "Changed" list no longer names the downloaded file that was deleted.

## [0.6.0] - 2026-11-28

### Added

- Indonesian is now a language option next to English. Signed-in users choose under **Profile → Language** (English, Bahasa Indonesia, or Use device language); the choice is saved to the account, so other devices follow it. The login page and the bottom of the landing page have a link to the other language, and `?lang=id` / `?lang=en` works on any page. Without a choice, the panel follows the browser language and falls back to English.
- CLI language: `panel init` asks **Language / Bahasa** once and saves the answer as `PANEL_LANG` in `~/panel/.env`. Every command accepts `--lang en|id`, and `PANEL_LANG` in the environment or in `~/panel/.env` sets it for all commands. `panel docs` has its guides in both languages.
- **Telegram language** setting under Settings → Telegram alerts (`alerts.language`, English or Bahasa Indonesia). Panels that already had Telegram alerts set up before 0.6.0 are switched to Indonesian automatically during the upgrade, so their alerts keep the language they had.

### Changed

- **English is the default language** for the web panel, the landing page, the CLI (help, `panel doctor`, `panel init`, `panel rollback`), Telegram alerts, and the offline guides. If you want to keep the CLI in Indonesian after upgrading, set `PANEL_LANG=id` in `~/panel/.env` (or answer Bahasa Indonesia when `panel init` asks).
- The ecosystem block that the panel adds to `ecosystem.config.js` is now `panel-termux:apps v2`, with English comments and log messages. Its code is the same as v1. Setup reports a v1 block as an older version, and **Setup → Fix** updates it with the usual preview, backup, and undo.
- `panel docs paket` is now `panel docs packages`. The old name still works.
- Page anchors are English: Sites `#setup`, `#overview`, `#not-managed`; Administration `#setup`, `#data-key`; Settings `#backup`, `#alerts`, `#sites`, `#monitor`, `#security`; landing `#install`, `#features`, `#how-it-works`, `#limits`, `#screens`. The old Indonesian anchors (`#persiapan`, `#kunci-data`, `#cadangan`, `#pasang`, …) still land on the same place for 0.6.x.
- After deleting your account, the landing page is opened with `?account=deleted` (the old `?akun=dihapus` is still accepted).
- Device names in sessions and the audit log are language-neutral, e.g. "Chrome · Android". Older audit rows ("Chrome di Android") are shown the same way.
- The downloaded data key file is now `panel-termux-data-key-<date>.txt`, and its instructions are in English.
- The data key reset asks you to type `delete` to confirm. The old word `hapus` is still accepted.
- `.env.example` and `panel env` are in English.
- The release `install.sh` shim and the release tarball stay through 0.6.x and are removed in 0.7.0 (0.5.1 said it would go in 0.6.0). New installs should download `panel` and run `panel init`.
- The panel's JavaScript bundle is slightly smaller than in 0.5.1. Indonesian text is loaded only when Indonesian is chosen.

### Fixed

- Links with an anchor (for example `/panel/sites#not-managed`) land on that section even when the page above it is still loading.

### Breaking

- The audit CSV export header is English: `time,actor,actor_email,action,target,ip_masked,request_id` (was `waktu,aktor,email_aktor,aksi,target,ip_tersamar,request_id`). Update scripts that read the CSV by column name.
- The CLI prints English by default. Scripts that match Indonesian CLI output need `PANEL_LANG=id` or `--lang id`.

## [0.5.1] - 2026-11-27

### Added

- `panel init`: one command to install the panel on a new phone, upgrade it, and repair it. Install with one line from the README: `cd && curl -fL --retry 3 -o panel-termux https://github.com/makurosolusi/panel-termux/releases/latest/download/panel && chmod +x panel-termux && ./panel-termux init`. Init installs the binary, packages, runit, PostgreSQL, `.env`, the panel service, pm2, the cloudflared tunnel, Termux:Boot, then starts the panel, after printing its plan and asking for approval.
- The mode is chosen from the phone's state: new phone (all steps), upgrade (run the same line again: only the binary is swapped and the panel restarted), or repair (only completes what is missing). A binary older than the installed one is refused with a `panel rollback` hint.
- Init only asks for what is still empty: panel address, admin email, Google Client ID and secret (with the redirect URI printed), and a one-click Cloudflare login. `.env` values are never printed.
- Options `--yes`, `--dry-run` (plan only, changes nothing), `--hostname`, `--admin-email`, `--skip postgres|tunnel|boot`, `--ssh-key <https-url|file|->` (key-only SSH), and `--skip-verify`.
- Self-check: before installing, init matches its binary against its release's `SHA256SUMS`. The release's origin is still proven with `gh attestation verify panel --repo makurosolusi/panel-termux` on a computer.
- Tunnel: a tunnel whose credentials already exist is reused; DNS records pointing to another tunnel are only moved after confirmation in the terminal.
- Releases now include a `panel` asset (raw binary). Tags `v<version>-rc.<n>` are released as prereleases.
- If problems remain at the end, `panel init` exits with code 1 and prints the list of problems with hints, instead of reporting success.

### Changed

- Install, upgrade, and repair now go through `panel init`. Init never runs `pkg upgrade` when PostgreSQL data exists, holds `cloudflared` and `postgresql`, does not touch a hand-written `ecosystem.config.js` (use **Situs → Persiapan → Perbaiki**, Sites → Setup → Fix), never restarts pm2, and only restarts the panel on upgrade.
- The release `install.sh` is now a shim for one release: it downloads `panel`, checks `SHA256SUMS`, then runs `panel init`. The shim is removed in 0.6.0.
- Hints in `panel doctor`, `panel docs`, the CLI help, and the landing page now point to `panel init`.
- Builds without a release tag (local builds) are only installed by `panel init` when `PANEL_DEV_INSTALL=1` is set, because they cannot be checked against `SHA256SUMS`. The bun runtime is never installed.
- Tunnel questions (Cloudflare login, cloudflared restart) are asked before DNS or `config.yml` is changed. Without a terminal, the tunnel is skipped with no changes, the other steps still run, and init exits with code 3.
- New README with feature screenshots, problem solving, and troubleshooting.

### Removed

- `scripts/install-phone.sh`. To test your own build: `rsync --partial dist/panel-android-arm64 poco: && ssh poco 'PANEL_DEV_INSTALL=1 ./panel-android-arm64 init --yes'`.

## [0.5.0] - 2026-11-27

### Added

- Terminal commands in the panel binary (run from `~/panel`): `panel -h`/`--help`/`--h` for help (also `panel <command> --help`) and `panel -v`/`--version`/`--v`, which prints the version, e.g. `panel-termux 0.5.0 (android-arm64, bun 1.x)`.
- `panel doctor [--json]`: checks the phone without changing anything (packages and holds, Termux:Boot/API, runit, `.env`, duplicate panels, the cloudflared `down` file, PostgreSQL version, and the Setup card checks with the same messages). Exit code 1 only on errors; warnings stay 0. `--json` prints the full report to stdout.
- `panel env [--full]`: prints an empty `.env` template to stdout. `panel env > .env.new` is recommended; appending to a `.env` that already has content (`>>`) is refused. `--full` adds the optional variables, commented out with their defaults.
- `panel docs [google|cloudflare|android|paket]`: offline guides. The `paket` topic explains why `cloudflared` and `postgresql` are held from `pkg upgrade` (a cloudflared upgrade can kill the tunnel; a new PostgreSQL major version cannot use old data without a dump and restore) and how to upgrade them safely.
- `panel rollback [--db] [--yes]`: goes back to the previous binary (`panel.prev`) and restarts the panel service. The swap never makes `~/panel/panel` disappear, even if the phone dies midway. If the database has already been migrated by the new version, rollback warns about it; `--db` restores the latest snapshot after saving the current database as `panel.db.before-rollback.<time>` (not removed by snapshot rotation).

### Changed

- `panel` without arguments in a terminal now prints help instead of starting the server. To run the server manually, use `panel serve`. The runit service is unchanged and still starts the server.
- `.env.example` is now generated from the same variable list as `panel env --full`: `APP_BASE_URL` and `SUPER_ADMIN_EMAILS` are empty (not sample values), `PORT` and `PANEL_DATA_DIR` are commented out.
- The installer only replaces `panel.prev` if the installed panel is healthy (or `panel.prev` does not exist yet), so the last healthy version stays available for rollback. The installer's rollback hint is now `panel rollback [--db]`.
- Build and CI now test the same Bun runtime that ships in the binary (1.4.5); the build checks the embedded runtime version and fails if it differs.
- The installer and `panel doctor` count old sample values from `.env.example` (e.g. `https://panel.example.com`) as empty.

### Fixed

- A second panel started while another panel already answers on the same port now exits with code 1 before touching the data key or database.
- Programs run by CLI commands no longer receive secret values from the panel's `.env`.

## [0.4.0] - 2026-11-27

### Added

- **Perbaiki** (Fix) and **Perbaiki semua** (Fix all) buttons on the Setup card (Sites): the panel adjusts `ecosystem.config.js` and the pm2 run script itself, without opening Termux. Before applying, the panel explains what it means in plain language (hand-written apps stay, panel sites are added) with a diff you can open, then validates the result with `node`. If validation fails, the old file stays in use.
- In `ecosystem.config.js` the panel only adds a block marked `panel-termux:apps v1` at the end of the file. Hand-written apps are not changed or restarted; the `pm2-guard` keeper is only added when there are no hand-written apps.
- Per-file **Batalkan perubahan** (Undo changes) after a fix. Copies of files before the fix are kept in `<PANEL_DATA_DIR>/fix-backups/` (the last 10 per file, only on the phone, not included in R2/S3 backups).
- **Mulai ulang pm2 sekarang** (Restart pm2 now) (optional), which checks that all apps are running again, and offers **Kembalikan file ecosystem dan mulai ulang pm2** (Restore the ecosystem file and restart pm2) if any do not come back.
- If a pm2 restart would stop apps not listed in `ecosystem.config.js`, the panel warns by naming those apps and asks you to type `pm2` to continue.
- The **Jalankan pm2** (Start pm2) button is also available inside the pm2 restart dialog.
- **Jalankan pm2** (Start pm2) and **Jalankan postgres** (Start postgres) buttons everywhere that reports those services as down: Setup, the site list and details, Change history, Overview, the Apps and Databases pages. The services also start again after the phone restarts.
- **Jalankan lagi** (Start again) for sites missing from pm2, including adopted sites (loaded from `ecosystem.config.js`).
- Site folders that do not exist yet can be created from the Setup card.
- **Perbaiki** (Fix) can also rebuild a broken `apps.json` from the panel's site list, and create a missing `ecosystem.config.js` from the template. Both can be undone with **Batalkan perubahan** (Undo changes).
- After a fix that only takes effect at the next pm2 start, the Setup card immediately offers **Mulai ulang pm2 sekarang** (Restart pm2 now).
- Domain routes written manually in the cloudflared config can now be removed from the site details by typing the domain name, without ssh.
- Deploying to a panel-created site without a database whose folder is missing recreates that folder. Sites with a database or adopted sites get clear guidance with **Hapus situs** (Delete site) and **Buka Cadangan** (Open Backups) buttons.
- DNS for new sites is created through the phone's cloudflared login (`cert.pem`) when the Cloudflare API token is not set. Deleting that record later still needs a token.
- A ready-to-copy DNS record card (type, name, content, proxy) with **Periksa lagi** (Check again) when the panel cannot create the DNS itself.
- Manual steps for technical users are now in an expandable **Cara manual (untuk pengguna teknis)** (Manual steps, for technical users) section, not in the main message.
- Demo data: `scripts/demo-seed.ts --integration <scenario>` (`ready`, `poco`, `old_spread`, `exotic`, `broken`) to try the Setup card.

### Changed

- The Setup card shows one row per problem, with a clear reason when the panel cannot fix it itself.
- If cloudflared creates the DNS record in another zone, the DNS step is skipped and the site is still created; the panel names the record to delete in the Cloudflare dashboard.
- The `--no-auto-exit` added by the panel takes effect at the next pm2 start; pm2 is not restarted without your approval.
- The Create site wizard summary states the DNS method actually used: API token, the phone's cloudflared login, or a ready-to-copy record card.
- Focus moves to the Setup card after a fix, undo, or restart, so the result can be read right away.
- Notifications (toasts) are loaded lazily, making panel pages about 9 KB lighter on first load.

### Fixed

- `apps.json`, site `.env`, and `config.yml` are written with fsync (file and folder) before rename, so they are not empty if the phone dies right after saving.
- Setup on phones with a hand-written `ecosystem.config.js` that does not mention `apps.json` now shows the actual problem, not irrelevant rows.
- Setup detects an ecosystem that forgot to spread `...panelApps`, also while `apps.json` is still empty.
- Pressing **Mulai ulang pm2 sekarang** (Restart pm2 now) repeatedly (or a request resent by the browser) now waits for the restart in progress instead of returning an "already running" error. The HTTP connection idle limit is raised to 120 seconds.
- The check after a pm2 restart covers all apps that should be running, not only those running before the restart.
- **Batalkan perubahan** (Undo changes) on a file that was changed outside the panel immediately offers **Tetap kembalikan** (Restore anyway).
- **Kembalikan file ecosystem dan mulai ulang pm2** (Restore the ecosystem file and restart pm2) is still offered after a pm2 restart fails repeatedly.
- Restarting a site whose folder is missing fails immediately with a clear message instead of waiting.
- The count of remaining problems on the Setup card stays accurate after **Perbaiki semua** (Fix all).
- Copy buttons and links on phones now have a 44 px touch area.
- The DNS record card is readable at every screen width.

## [0.3.0] - 2026-11-27

### Added

- Install and upgrade from GitHub releases with one command in Termux (`curl -fsSLo install.sh …/releases/latest/download/install.sh && sh install.sh`). The installer checks the phone, free space, and the download's SHA-256 before installing; releases come with a build provenance attestation. On phones without pm2, the pm2 template is installed too.
- An overview that shows problems first (or "Semua sehat", All healthy), with recent activity as sentences, 24-hour/7-day battery and memory charts, the last 30 checks per domain, a Problem history page, and a problem count badge in the menu.
- Background monitoring: the panel periodically checks the phone, services, apps, domains, and backups, and reports when the phone has just rebooted or the panel stopped unexpectedly.
- Telegram notifications: messages when a problem appears, gets worse, is still open after 24 hours, and recovers, with a cooldown so they do not repeat. "Cari chat" (Find chat) and "Kirim pesan uji" (Send test message) buttons in Settings.
- Sites: a Setup page that checks the pm2 integration, adoption of pm2 apps that are already running, a wizard with several domains at once and live checks, an environment variable editor with `.env` paste, "Simpan dan mulai ulang" (Save and restart), which restores the old values if the app fails, a restart button, and per-site health check settings.
- Resumable deploys: an interrupted upload or reloaded page can be continued with "Lanjutkan unggahan" (Resume upload) for 1 hour. Files that are not a supported binary are rejected before being fully uploaded.
- A rollback dialog that names the source and target versions and what is not restored; per-site deploy history.
- Change history shows each step with its duration and log. Changes interrupted by a panel restart show as "Terputus" (Interrupted) and can be recovered.
- Full backups: Postgres roles, every database, site folders (without binaries), tunnel configuration, `panel.db`, and optionally the secret keys, along with `SHA256SUMS` and `manifest.json`. The Backups page shows the last valid backup of each item, the history, and a restore command per item.
- "Pulihkan ke database baru" (Restore to a new database) to test a backup without touching the original database, and a "Restore to a new phone" guide in the README.
- Data key: match/mismatch status, download a copy of the key, and "Hapus pengaturan rahasia lama" (Delete old secret settings) when the key is lost. The panel never deletes secret settings by itself.
- Automatic `panel.db` snapshot before database migrations on upgrade (the last 3 kept in `data/snapshots/`), and rollback instructions in the installer.
- System health with an overall verdict, background process status, the last error, and a 7-step setup guide for the super admin.
- Users: search, role filter, last active, revoke other users' sessions, and "Keluarkan semua pengguna" (Sign out all users). Audit as readable sentences, with action/actor/date filters and CSV export.
- Profile: a list of active sessions that can be revoked, theme choice, and deleting your own account for the `user` role.
- Phone navigation: a top bar with the page title and a bottom bar with a More menu. All buttons and controls are at least 44 px on touch screens.
- An introduction page with a full install guide, limitations, FAQ, real panel screenshots (light and dark), a link preview image (OG) and an iOS home screen icon; `robots.txt` and `sitemap.xml`.
- Optional env variables `PANEL_CONNECTIVITY_URL` (internet check address) and `PANEL_SKIP_SNAPSHOT` (migrate without a snapshot when storage is full).
- MIT license.

### Changed

- The super admin now lands on `/panel`; Administration is in the side menu.
- Settings are split into six groups (Cloudflare, Backups, Telegram notifications, Sites, Monitoring, Security), saved per group, with Cloudflare, S3, and Telegram connection tests. The Cloudflare token can be tested before saving.
- A new `ecosystem.config.js` snippet (`panelApps`) that is safe if `apps.json` is missing or broken and skips entries whose binary does not exist yet. The old `...require("./apps.json")` snippet is flagged as an error in Setup; replace it with the new one (README "pm2 integration"). `apps.json` is created by the panel at start.
- A deploy is only considered healthy if the port answers and pm2 shows the same process with no new restart; the health check time limit can be set per site (10-300 seconds, default 60).
- Backup retention always keeps the latest successful runs (`backup.keep_min_runs`) and the last valid backup of each item. Storage tokens without delete permission are supported; retention is then handed over to the bucket's lifecycle rule.
- Sensitive actions (downloading or resetting the data key, downloading the secrets item, changing the backup target) ask for "Masuk ulang" (Sign in again) if the sign-in is older than 15 minutes. Sessions last at most 30 days.
- The audit log records the actor, masked IP, and device for every change, including new accounts, sign-outs, and session revocations (with the target's name). Entries older than `audit.retention_days` (default 365 days) are deleted automatically.
- The `panel` and `cloudflared` services cannot be stopped from the panel; other core services only by typing their name. Restarting the panel is refused while a site change or backup is running.
- `sv restart panel` waits up to 2 minutes for a running site change before the panel stops.
- Relative times without seconds ("3 mnt lalu", "dalam 5 mnt"), device labels in Indonesian, and log pages that mask known secret values.
- The Cloudflare Access recipe no longer protects `/profile`.
- The `pm2-guard` keeper app is hidden from the Apps list. Do not remove it from `ecosystem.config.js` (README "pm2 integration").
- Fake mode becomes a healthy, fully offline demo phone, with demo files in `<PANEL_DATA_DIR>/fake-home`; `scripts/demo-seed.ts` fills a demo data dir for QA and screenshots.

### Fixed

- The Domains card in the Overview also counts domains held back by other problems.
- Panel sites are now linked to their domain and port in the Apps list, also after "Cek ulang" (Check again).
- Focus returns to the trigger button after the confirmation, adoption, and `.env` paste dialogs close.
- Options in menus and dropdowns are at least 44 px tall on touch screens.
- The add domain dialog cleans up addresses pasted with `https://` or a path.
- "Deploy terakhir" (Last deploy) in the site list and details marks unsuccessful deploys, and the failure reason on the change page is no longer shown twice.
- Pages keep showing the last data without reloading from scratch when a refresh fails.
- Pages that fail to load their parts while the server is unreachable now show "Server panel tidak terjangkau" (Panel server unreachable) inside the app instead of a blank page.
- A battery temperature that cannot be read shows "tidak ada data" (no data), not 0 °C.
- Deleting a site that has a database is refused while a backup is running, and unfinished deploy uploads are deleted along with the site.
- Backups and restores interrupted by a panel restart are marked interrupted instead of running forever.
- Sites recorded in the panel but missing from pm2 are marked "Tidak berjalan di pm2" (Not running in pm2).
- The panel no longer starts a second pm2 daemon while the pm2 service is down; pages show "pm2 tidak berjalan" (pm2 is not running).
- Restore tests finish without reloading the page, and the domain table fits on desktop screens.
- Deleting an account explains that audit records are kept, then returns to the home page with a notice.
- The site list and settings no longer run one database query per item.

### Breaking (admin API)

Only affects scripts that call the panel API directly:

- `PUT /api/dev/settings/:key` is removed; use `PATCH /api/dev/settings` per group.
- Service/app logs are returned as `LogChunk` (`{ lines: [{ at, text, stream? }], cursor, reset, truncated, redacted }`), replacing `LogLines`.
- `Problem.message` is removed; problem text is built from `code` and `params`.

## [0.2.2] - 2026-11-26

### Security

- Requests that change data (starting/stopping services, creating/deleting sites, deploys, changing users and settings, etc.) are now only accepted from the panel's own pages. Other pages, including sites hosted on the same subdomain, can no longer trigger actions on your behalf while you are signed in.

## [0.2.1] - 2026-11-26

### Fixed

- A panel behind Cloudflare Access immediately shows the Access login when there is no session or it has expired, instead of a network error.

## [0.2.0] - 2026-11-26

### Added

- A public introduction page at `/` that can be opened without signing in: why a spare phone, features, install steps, a tunnel diagram, and FAQ. Its button is "Masuk dengan Google" (Sign in with Google) for visitors or "Buka panel" (Open panel) to the role's home page when signed in. After Google sign-in you still go straight to your role's home page, and unknown addresses now show the introduction page.

### Fixed

- `scripts/install-phone.sh` now runs `sv restart panel` successfully when called over ssh (previously `sv` could not find the service because `SVDIR` was not set).

## [0.1.0] - 2026-11-26

### Added

- Google sign-in for all Google accounts with three roles: `user` (/profile), `admin` (/panel) and `super_admin` (/dev). New accounts start as `user`; the super admin makes them `admin` under /dev → Users. Super admins come from `SUPER_ADMIN_EMAILS` and are re-synced on every sign-in and every panel start.
- Opening the panel through another address redirects to `APP_BASE_URL` automatically, so Google sign-in always runs on the registered address.
- Dev console (/dev): panel health, user and role management, audit log, panel log, and runtime settings (Cloudflare, site folder and ports, protected services, backup). Secret values are stored encrypted and never shown again.
- Panel (/panel): device overview (battery, temperature, memory, storage, load), runit services and pm2 apps with start/stop/restart buttons and their logs, a list of tunnel domains with health checks, and a list of Postgres databases.
- Sites: create a new site (folder, optional Postgres database, `.env`, pm2 entry in `apps.json`, cloudflared ingress, Cloudflare DNS CNAME) as a staged job that rolls back automatically on failure; adopt hand-written existing sites; add/remove hostnames; edit `.env`; delete sites.
- Browser binary deploys for sites with chunked uploads (safe behind Cloudflare's 100 MB limit), automatic detection of Android (runs directly) or glibc (through `grun`) binaries, a health check after restart, automatic rollback on failure, and a button to go back to the previous version.
- Daily backups to S3/Cloudflare R2: a dump of every Postgres database and `panel.db`, automatic retention, manual runs, temporary download links, and restore instructions per item.
- A single binary for Termux (`dist/panel-android-arm64`) that runs directly without `grun`, plus a runit run script and `scripts/install-phone.sh` to install/upgrade on the phone.
