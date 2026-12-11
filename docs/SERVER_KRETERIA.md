# Server criteria: what an app must satisfy, what the panel can do

Reference for developers and AI agents. Everything here was checked against the code (paths in
[Sources](#sources)). Items marked **not verified** are not settled by the code or by a run.

## 1. Quick checklist for an app

An app runs on a panel-termux server when all of these hold:

- [ ] It is one Linux ELF 64-bit little-endian executable (no 32-bit, no script, no zip).
- [ ] Its CPU matches the host: aarch64 on Termux; the host's own CPU (aarch64 or x86_64) on Linux and Docker.
- [ ] Its linker is accepted on that platform (section 3). Static binaries work everywhere.
- [ ] It is 300 MB or smaller (`300 * 1000 * 1000` bytes).
- [ ] It reads `PORT` and listens on it. `PORT` lives in `./.env`; the `run` script also exports it into the process environment (see below).
- [ ] It accepts IPv4 connections on `127.0.0.1:$PORT` (the panel probes there).
- [ ] It listens on `0.0.0.0` if the host reaches it through a published Docker port.
- [ ] Loading `./.env` yourself is optional: the `run` script exports every variable of it before starting the app (Bun also loads it, with the same values).
- [ ] If the site has a database: it reads `DATABASE_URL` (PostgreSQL).
- [ ] `GET <health path>` (default `/`) answers with a status below 500 within the time limit (default 60 s).
- [ ] It stays up (no exit after start): the health check also fails on a restart or a pid change.
- [ ] It exits on `SIGTERM` within 10 s; otherwise it gets `SIGKILL`.
- [ ] It logs to stdout or stderr, and does not print secrets.
- [ ] It writes files only inside its own folder (`data/` is the place for state).
- [ ] It does not need arguments: the panel starts it as `./app` with none.

## 2. Supported hosts

|               | Termux (Android)          | Linux                                                  | Docker                                                              |
| ------------- | ------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------- |
| Build         | `panel` (android-arm64)   | `panel-linux-arm64`, `panel-linux-x64`                 | image `ghcr.io/makurosolusi/panel-termux` (amd64, arm64)            |
| OS            | 64-bit Android, arm64     | Debian 12+, Ubuntu 22.04+, with systemd                | Debian 13 (trixie-slim) image                                       |
| User          | the Termux app user       | a normal user with `sudo` (root works, with a warning) | `panel` (uid 1000), `HOME=/data`                                    |
| Supervisor    | runit (`termux-services`) | runit, started by systemd unit `panel-termux.service`  | runit, started by the entrypoint                                    |
| Runit folders | `$PREFIX/var`             | `~/panel/var`                                          | `/data/panel/var`                                                   |
| Install       | `./panel init` in Termux  | `./panel init` as a normal user                        | Compose file `deploy/docker/panel-compose.yml`                      |
| Sites folder  | `~/sites`                 | `~/sites`                                              | `/data/sites` (`HOME=/data`, setting `sites.dir` default `~/sites`) |
| Boot start    | Termux:Boot + watchdog    | systemd                                                | Docker `restart: unless-stopped`                                    |

Sources: `src/shared/platform.ts:1-16`, `docs/cli/linux.md`, `docs/cli/docker.md`, `docs/cli/android.md`,
`deploy/docker/Dockerfile`, `deploy/docker/panel-entrypoint`, `src/cli/cli.host.ts:20-29`.

The platform is fixed when the binary is built (`BUILD_PLATFORM`). Docker is the Linux build plus
`PANEL_CONTAINER=1`.

### What the host needs

| Need                 | Termux                                                         | Linux                        | Docker                           |
| -------------------- | -------------------------------------------------------------- | ---------------------------- | -------------------------------- |
| runit                | `termux-services` (init installs)                              | apt (init installs)          | in the image                     |
| `flock`, `setsid`    | `util-linux` (init installs)                                   | `util-linux` (init installs) | in the image                     |
| PostgreSQL           | local, installed by init (`--skip postgres` leaves it out)     | apt                          | in the image, data under `/data` |
| cloudflared          | installed by init                                              | apt (Cloudflare repo)        | in the image                     |
| `grun`               | only for glibc aarch64 binaries (`pkg_glibc_runner` in doctor) | not used                     | not used                         |
| Google OAuth client  | required                                                       | required                     | required                         |
| Domain on Cloudflare | optional (`--skip tunnel`)                                     | optional                     | optional                         |

- Login is Google only. `APP_BASE_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `SUPER_ADMIN_EMAILS`
  are required; the redirect URI is `<APP_BASE_URL>/api/auth/callback/google` (`README.md` configuration table,
  `deploy/docker/panel-compose.yml:12-16`). Google accepts only public https domains or `localhost` as
  `APP_BASE_URL` (README, `panel docs google`).
- Android 12+: "Disable child process restrictions" must be on. While off, the panel refuses new sites,
  adopting and the first deploy with 409 `child_process_restrictions_required` (`docs/cli/android.md` section 6,
  `src/server/deploy/deploy.checks.ts:51-54`).
- Backups default to Google Drive (S3-compatible storage under Advanced). Setting `backup.target`
  (`src/server/settings.registry.ts:138`).

## 3. App and binary criteria

The panel reads the ELF header of the uploaded file and decides how to run it
(`src/server/deploy/elf.runtime.ts:42-99`).

| Check                      | Rule                                                                                                                                                                                   | Error (`invalid_binary.reason`) |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Magic                      | starts with `\x7fELF`                                                                                                                                                                  | `not_elf`                       |
| Class and endian           | 64-bit, little-endian                                                                                                                                                                  | `not_64le`                      |
| Machine                    | Termux: aarch64 only. Linux/Docker: the host CPU (`x64` host = x86_64, else aarch64)                                                                                                   | `not_aarch64`                   |
| Interpreter (Termux)       | none (static) or `/system/bin/linker64`: run directly (`native`). `/lib/ld-linux-aarch64.so.1` (glibc): run through `grun` (`grun`). Anything else (for example musl dynamic): refused | `interp`                        |
| Interpreter (Linux/Docker) | none (static), glibc `ld-linux-*` or musl `ld-musl-*` for aarch64 / x86-64: run directly. Android linker: refused                                                                      | `interp`                        |
| Size                       | at most 300 MB                                                                                                                                                                         | `too_large` (400)               |
| Truncated headers          | header points past the file                                                                                                                                                            | `truncated`                     |

Further rules:

- The file is stored as `app` with mode 755. The file name you upload does not matter.
- A new upload is probed on its first 1 MiB (`ELF_PROBE_BYTES`).
- An adopted site (hand-written `apps.json` entry) keeps its runtime: a binary that needs the other one is refused
  with 409 `runtime_mismatch` (`src/server/deploy/deploy.checks.ts:33-40`).
- A first deploy is refused with 409 `integration_required` while the Setup checks fail
  (`deploy.checks.ts:57-62`).
- No file other than the single binary is deployed. Assets must be embedded in the binary, fetched at runtime,
  or put in the site folder by other means (ssh). Not verified: a supported way to upload extra files from the panel.

### Build recipes

| Language | Termux (aarch64)                                                                                                                                                                              | Linux / Docker                                                                                           |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Bun      | `bun build --compile --target=bun-linux-arm64-android src/index.ts --outfile app` (native), or `--target=bun-linux-arm64` (glibc, needs `grun`)                                               | `--target=bun-linux-x64` or `--target=bun-linux-arm64`, matching the host                                |
| Rust     | `aarch64-unknown-linux-musl` (static: no interpreter, so `native`), or `aarch64-linux-android` via `cargo-ndk` (Android linker, `native`), or `aarch64-unknown-linux-gnu` (glibc, via `grun`) | `x86_64-unknown-linux-musl` / `aarch64-unknown-linux-musl` (static), or the `gnu` target of the host CPU |
| Go       | `CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -o app` (static)                                                                                                                              | same with `GOARCH=amd64` (x64) or `arm64`                                                                |

Sources for the Bun lines: `README.md` "Deploying binaries", `docs/cli/docker.md` "Sites",
`elf.runtime.ts:67,89`.

The Rust and Go rows follow from the ELF rules above (a static binary has no interpreter, so it is accepted as
`native` on every platform). **Not verified:** no Rust or Go binary has been deployed end to end, on any platform;
neither has a static musl binary been run on a real Termux phone.

Avoid on Termux: dynamic musl (refused), x86_64 (refused), and a glibc binary without `grun` installed.

## 4. Runtime contract

### Start

- runit runs the generated `run` script of the service `site-<name>`. The script ends with `exec ./app "$@"`
  (or `exec $PREFIX/bin/grun ./app "$@"` for glibc on Termux). No arguments are passed
  (`src/server/deploy/run.script.ts:17-20`, `src/server/system/service.script.ts:100-130`).
- Working directory: the site folder `<sites.dir>/<name>`.
- Environment: whatever the supervisor has plus the `env` of the `apps.json` entry (a panel site has none,
  `run.script.ts`). Before `exec`, the `run` script reads `<site folder>/.env` and exports each `KEY=VALUE` as a real
  process variable, without evaluating it (`$`, backticks and quotes stay literal), so Rust, Go or C apps need no
  dotenv library. `.env` wins over a variable of the same name from the supervisor. Sites deployed before this change get
  the new script on their next deploy, rollback or cleanup. In Docker the container's own variables (Google,
  Cloudflare) are not passed to sites (`panel-entrypoint:12`, `env -i`).
- `.env` is read at start only. Saving env in the panel with "Save and restart" restarts the app and rolls the old
  values back when the app does not become healthy (`src/server/sites/site.env.service.ts:86-94`).

### Environment variables

| Variable       | Set by                                                    | Rule                                                                                                              |
| -------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `PORT`         | the panel, always                                         | A port from `sites.port_range`. Reserved: you cannot set it yourself (400 `invalid_env`)                          |
| `DATABASE_URL` | the panel, only if "database" was chosen at site creation | `postgresql://<db>:<password>@127.0.0.1:5432/<db>`; reserved                                                      |
| other keys     | you, in the wizard or site page                           | Key matches `^[A-Za-z_][A-Za-z0-9_]{0,127}$`. Values are written as one `.env` line that Bun reads back unchanged |

Sources: `src/server/sites/site.jobs.ts:109-126`, `src/server/sites/site.service.ts:157-160`,
`src/shared/site.types.ts:24`, `src/server/sites/site.env.service.ts:27-29`.

Env values are secrets: the log pages mask the values of a site's `.env` (README). Do not print them.

### Port

- `sites.port_range` default `3001-3999`. It must be `a-b` with `1024 < a < b <= 65535`
  (`src/server/settings.registry.ts:118-127`).
- A new site gets the first free port of the range (not used by a site, ingress rule, app or the panel, and not
  accepting connections). When none is left: 409 `no_free_port` (`site.checks.ts:67-93`, `site.service.ts:134-138`).
- The panel itself listens on `PORT` (default 3200).
- The panel connects to the app on `127.0.0.1` only (`src/server/system/net.termux.ts:5,36-57`). The app must
  accept IPv4 loopback. The tunnel ingress is written as `http://localhost:<port>`
  (`site.jobs.ts:45`). Not verified: how cloudflared resolves `localhost` (IPv4 or IPv6), so do not bind IPv6 only.
- Bind `0.0.0.0` in Docker when ports are published (`docs/cli/docker.md` "Without Cloudflare").

### Database

- One PostgreSQL role and database per site, named after the site, created with a random password. Optional.
- The database is removed when the site is deleted. Deleting a site that has a database is refused while a backup runs.
- The panel's backup includes each database (`pg_dump -Fc`) and the site folders without binaries (README "Backup").
- Not verified: migrations are the app's own job; the panel runs none.

### Health check

Used after every deploy, rollback and "Save and restart".

| Setting    | Default                        | Range                                               |
| ---------- | ------------------------------ | --------------------------------------------------- |
| Path       | `/`                            | starts with `/`, printable ASCII, at most 200 chars |
| Expect     | `lt500` (any status below 500) | or `2xx3xx` (200-399)                               |
| Time limit | 60 s                           | 10-300 s                                            |

(`src/server/db/schema/site.schema.ts:19-21`, `src/server/sites/site.checks.ts:218-239`,
`src/shared/site.types.ts:26-28`, `src/server/deploy/health.check.ts:35-36`.)

How it passes (`health.check.ts:45-117`): `GET http://127.0.0.1:<port><path>` once per second, with the Host header
set to the site's first domain; redirects are not followed; 5 s per request. Two passes in a row, then the service
must show the same pid and no new restart, then again after 5 s. Otherwise the deploy is rolled back
(`health_timeout`, `app_unstable`, `app_no_pid`). A health path that needs a login or the right Host will fail.

After the deploy, the sampler probes the app every 60 s by default. An app that answered before and then gives no
answer 3 times in a row is restarted once (at most once per 30 minutes per site) and the Overview shows
`site_hung` (`src/server/monitor/monitor.hung.ts:16-20`, README "Monitoring"). Any HTTP answer counts, a 500 too.

### Signals, restarts and crashes

- Panel stop and restart: runit `sv -w 10 force-stop`: `SIGTERM` (then `SIGCONT`), and `SIGKILL` after 10 s
  (`src/server/system/apps.runit.ts:35,103-108`). Handle `SIGTERM`: finish requests, close the database, exit.
- Before each start, a `reap` step ends leftovers of the previous run: `TERM`, up to 5 s, then `KILL`
  (`service.script.ts:165-243`). Child processes in the site folder count as leftovers.
- `panel service stop <name>` uses `sv down` (`SIGTERM`, no kill timer): `src/cli/service.command.ts:23`.
- Crash restart: runit restarts the app after it exits. The `finish` script waits 1, 2, 4, 8, 16, then 30 s between
  crashes; the count resets after a run over 60 s (`service.script.ts:132-159`).
- Crash-loop problem `app_crash_loop`: 3 restarts within 10 minutes; restarts within 2 minutes of an intentional
  restart do not count (`src/server/panel/overview.problems.ts:29-34`). The count lives in memory and starts after
  the panel has been up a few minutes (README "Monitoring").
- A stopped site stays stopped after a reboot.

### Logs

- stdout and stderr go to one file: `<varDir>/log/sv/site-<name>/current`, rotated at 1 MB, 10 old files kept
  (`apps.runit.ts:33-34,199-204`, `apps.runit.state.ts:103`, `service.script.ts:250`). `svlogd -tt` adds timestamps.
- Read it with `panel service logs site-<name> [-f] [-n N]`, or on the site's log page.
- The panel masks known secret values in log views (README). Masking is not perfect: do not log secrets.

### Files and folders

Site folder `<sites.dir>/<name>` (mode 700):

| Path       | What                                               | Mode |
| ---------- | -------------------------------------------------- | ---- |
| `app`      | live binary                                        | 755  |
| `app.prev` | previous binary (hardlink or copy)                 |      |
| `app.new`  | staged upload, temporary                           |      |
| `run`      | generated start script, rewritten on each deploy   | 755  |
| `.env`     | `PORT`, `DATABASE_URL`, your variables             | 600  |
| `data/`    | empty folder made at site creation, for your state | 700  |

(`src/server/sites/site.jobs.ts:75-126`, `src/server/deploy/swap.ts:11-17`, `deploy.steps.ts:45`.)

- The app runs as the same user as the panel, so it can read what the panel can read. Admins can deploy programs
  with that access (README "Sign-in and roles").
- Do not edit `run`. It is overwritten on every deploy (`run.script.ts:23-38`).
- Uploads are sent in 8 MB chunks and checked with SHA-256. An unfinished upload can be resumed within 1 hour. It
  needs free space of the file size + 200 MB in the panel data dir, and 100 MB more when the data dir is on another
  filesystem than the site (`upload.meta.ts:8-10`, `deploy.checks.ts:16-17,65-75`, `shared/deploy.types.ts:5-8`).
- Drag and drop onto the site's Deploy card works for one file (`CHANGELOG.md` 0.9.2).

### Update and rollback

- Deploy: stage `app.new`, detect the runtime, `chmod 755`, swap (`app` becomes `app.prev`), write `run`, restart,
  wait for health. Any failure undoes the earlier steps (`src/server/deploy/deploy.steps.ts`).
- "Restore previous version" swaps `app` and `app.prev`. It does **not** restore `.env`, database contents or
  schema, `data/` or domains (README "Deploying binaries"). Make your migrations backward compatible.
- Only one previous version is kept.
- Deleting a site whose folder is gone: the panel recreates the folder on deploy only for a panel-created site
  without a database (`deploy.checks.ts:80-95`).

## 5. Domains and exposure

| Way                                | When                            | What you do                                                                                                                                |
| ---------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Cloudflare Tunnel (default)        | you have a domain on Cloudflare | The wizard writes the cloudflared ingress rule `hostname -> http://localhost:<port>`, creates the DNS CNAME, and restarts cloudflared once |
| Other (nginx, frp, Tailscale, LAN) | `panel init --skip tunnel`      | You expose `127.0.0.1:<port>` yourself                                                                                                     |

- A site has 1 to 5 domains (`MAX_HOSTNAMES = 5`, `src/server/sites/site.service.ts:45`). A domain must be a lowercase
  hostname such as `app.example.com`, not already routed and not the panel's own address.
- DNS: with a Cloudflare API token (Zone:Read, DNS:Edit) or the phone's cloudflared login. With neither, the panel
  shows the record to create by hand and the site is still created (README "Creating a site").
- With `--skip tunnel`, a marker file `~/panel/.skip-tunnel` is written. `panel doctor` then shows the Cloudflare
  rows (`pkg_cloudflared`, `cf_cert`, `cf_config`, `cf_panel_ingress`, `svc_cloudflared`, `cloudflared_down_file`,
  `cloudflared_run_script`, `tunnel`) as `info` "skipped" instead of errors, unless a tunnel exists anyway
  (`src/cli/tunnel.skip.ts`).
- Not verified: creating a site (the wizard) when no tunnel is set up. The wizard's steps include ingress, DNS and a
  tunnel restart (`site.jobs.ts:127-132`); how they behave with `--skip tunnel` was not run.
- Docker without Cloudflare: compose publishes only 3200. Publish a range (for example
  `127.0.0.1:3001-3010:3001-3010`) and set `sites.port_range` to the same range; the 11th site then fails. Apps must
  listen on `0.0.0.0` (`docs/cli/docker.md`).
- nginx: `proxy_pass http://127.0.0.1:3001;`. Tailscale: `tailscale serve --bg 3001` (`docs/cli/docker.md`).
- Cloudflare limits request bodies to 100 MB; panel uploads use 8 MB chunks for that reason
  (`shared/deploy.types.ts:5`). The limit applies to your app's own requests through the tunnel too.
- Never expose the panel port to the internet without Cloudflare Access (`docs/cli/docker.md` "First run").

## 6. CLI reference

Binary `panel` (`~/panel/panel`; on Linux and Docker also linked into `~/.local/bin`). Every command accepts
`-h`/`--help` and `--lang en|id`. `panel help <cmd>` equals `panel <cmd> --help`. `panel -v` prints the version.
(`src/cli/cli.main.ts:27-102`, `src/cli/cli.help.ts:6`.)

| Command                         | Purpose                                                                                                                                                                | Flags                                                                                                                                                                         |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `panel serve`                   | Run the panel server on `127.0.0.1:$PORT` with the `.env` of the working directory. Exits 1 when another panel already answers. runit runs `./panel` without arguments | none                                                                                                                                                                          |
| `panel init`                    | Install, upgrade or repair the panel (idempotent)                                                                                                                      | `-y/--yes`, `--dry-run`, `--hostname <domain>`, `--admin-email <email>` (repeat), `--skip postgres\|tunnel\|boot` (repeat), `--ssh-key <https-url\|file\|->`, `--skip-verify` |
| `panel doctor`                  | Read-only check of host, packages, services, `.env`, sites, tunnel. Prints the next step for each problem                                                              | `--json` (report schema 1)                                                                                                                                                    |
| `panel docs [topic]`            | Offline guides: `google`, `cloudflare`, `android`, `linux`, `docker`, `packages`, `pm2` (`paket` = alias). No topic lists them                                         | none                                                                                                                                                                          |
| `panel env`                     | Print an empty `.env` template (also `panel --env`). Never reads your `.env`                                                                                           | `--full` (adds optional variables, commented)                                                                                                                                 |
| `panel rollback`                | Swap `~/panel/panel` with `~/panel/panel.prev`, restart the panel. Twice = back                                                                                        | `--db` (restore `panel.db` from newest snapshot), `-y/--yes` (needed without a terminal)                                                                                      |
| `panel move-sites`              | One-time move of sites from pm2 to runit. Plan only without a flag                                                                                                     | `--apply`, `--rollback`                                                                                                                                                       |
| `panel service <action> [name]` | Manage runit services without raw `sv`                                                                                                                                 | see below                                                                                                                                                                     |

`panel service` (`src/cli/service.command.ts`, `service.names.ts`, `cli.help.ts:122-131`):

| Action                    | Does                                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `status [name]`           | State, pid, uptime of each service, and whether `runsvdir` runs. Exit 1 if a service that should run does not |
| `start <name\|all>`       | Start                                                                                                         |
| `stop <name\|all>`        | Stop. Stopping `panel` or `all` asks first; `-y` skips (required without a terminal)                          |
| `restart [name\|all]`     | Restart (default `panel`). Waits up to 60 s until `/api/health` of the panel answers                          |
| `logs [name] [-f] [-n N]` | Last N lines (default `panel`, 50); `-f` follows                                                              |
| `install [options]`       | Same as `panel init`                                                                                          |

Service names: `panel`, `site-<name>`, `cloudflared`, `postgres`, `sshd` (the folders under the runit service dir).
`all` means every `site-*`, `cloudflared` and `postgres`; never `panel` or `sshd`. An unknown name exits 2 and lists
the valid names. Flags: `-y/--yes`, `-f/--follow`, `-n <N>`.

`panel init` steps (`src/cli/init.plan.ts:21-35`, `init.linux.ts:19-30`, `init.container.ts:67-77`):
Termux: `binary`, `packages`, `runit`, `ssh`, `postgres`, `env`, `panel-sv`, `sites`, `docs`, `tunnel`, `boot`,
`watchdog`, `start`. Linux: `binary`, `env`, packages, runit, postgres, `panel-sv`, `sites`, `docs`, `tunnel`, `start`.
Docker: `binary`, `env`, runit, `postgres`, `panel-sv`, `sites`, `docs`, `tunnel`, `start`. `ssh`, `boot` and
`watchdog` are Termux only. Modes: **fresh** (no data yet: every step),
**upgrade** (this binary is newer: binary, panel service, docs, tunnel run-script fix, watchdog only), **repair**
(same version: completes what is missing; packages, PostgreSQL and boot need a terminal). A binary older than the
installed one is refused: use `panel rollback`. It never restarts sites. `--dry-run` prints the plan and changes
nothing. Not verified: the per-mode policy on Linux and Docker (the table in `init.plan.ts` is shared).

Exit codes (`src/cli/init.types.ts:11`, `src/cli/cli.main.ts:29-30`, `cli.help.ts:32`):

| Code | Meaning                                                                           |
| ---- | --------------------------------------------------------------------------------- |
| 0    | done                                                                              |
| 1    | failed (`doctor`: at least one error; warnings alone give 0)                      |
| 2    | wrong usage (unknown command, option or service name)                             |
| 3    | action needed, then run again (for example the Cloudflare login needs a terminal) |
| 4    | cancelled                                                                         |
| 130  | Ctrl-C (`init`)                                                                   |

Docker: the entrypoint runs `panel init --yes $PANEL_INIT_ARGS` on every start. Exit 3 logs "action needed"; the
container keeps running (`panel-entrypoint:30-39`).

Not CLI commands: `panel upgrade` is not available (the CLI says to run the install line again or
`<new binary> init`); `panel backup` does not exist. Backups, sites, deploys and domains are done in the web UI.

## 7. Limits and not supported

From code and docs only.

| Not supported                                                                                      | Source                                                                                                  |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Containers or Docker images run by the panel. Sites are plain processes (apps = one ELF binary)    | no container code in `src/server` beyond the `PANEL_CONTAINER` flag; the panel runs plain ELF processes |
| 32-bit ELF, big-endian, non-ELF files, scripts                                                     | `elf.runtime.ts:54-59`                                                                                  |
| x86_64 binaries on Termux; wrong-CPU binaries on Linux                                             | `elf.runtime.ts:62-70`                                                                                  |
| Android builds on Linux (`Android binary on Linux`)                                                | `elf.runtime.ts:86-90`                                                                                  |
| Dynamic musl on Termux                                                                             | `elf.runtime.ts:94-96`                                                                                  |
| Binaries over 300 MB                                                                               | `shared/deploy.types.ts:8`                                                                              |
| More than 5 domains per site                                                                       | `site.service.ts:45`                                                                                    |
| Sites on ports outside `sites.port_range`, or 1024 and below                                       | `settings.registry.ts:118-127`                                                                          |
| Linux without systemd, LXC, non-Debian distributions (for example proot-distro: use Termux mode)   | `docs/cli/linux.md:14-16`                                                                               |
| Debian below 12, Ubuntu below 22.04                                                                | `docs/cli/linux.md:8`                                                                                   |
| Windows and macOS hosts (there is no such build; macOS and Linux are for development only)         | README "Requirements"                                                                                   |
| Login other than Google                                                                            | README configuration                                                                                    |
| Sites kept by pm2 next to runit: `init` stops before the first write; move with `panel move-sites` | `docs/cli/pm2.md`, README                                                                               |
| Two supervisors: a second `runsvdir` starts a second copy of each service                          | `docs/cli/android.md` section 7                                                                         |
| Extra deploy files beside the binary                                                               | no upload path in `src/server/deploy` (not verified in the UI)                                          |
| Several previous versions: only `app.prev`                                                         | `swap.ts:11-17`                                                                                         |

Other limits: one site job runs at a time (`jobs.assertIdle()`, `site.service.ts:154,180`); the panel restart on upgrade
waits up to 2 minutes for a running site change (README); site names are 2-31 chars `a-z`, `0-9`, `-`, starting with a
letter (`service.script.ts:15`); API JSON bodies are limited to 1 MiB (`http/api.handler.ts:11`).

Cost on a phone: on Termux `app.prev` is a copy (hardlinks are refused), so each deploy writes about the binary's size
to flash (README "Deploying binaries").

## 8. Troubleshooting pointers

Start with `panel doctor` (add `--json` for a parseable report). Each row has a `key`, a `state` (`ok`, `warning`,
`error`, `info`), a label and a hint. Exit 1 means at least one `error`.

| Symptom                                                               | Look at                                                                                                                                                      |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Panel not answering                                                   | `panel service status`, `panel service logs panel -f`, doctor row `panel_health`                                                                             |
| Site not answering                                                    | `panel service status` (state `run`?), `panel service logs site-<name> -n 100`                                                                               |
| Deploy rolled back                                                    | Change history job log; `health_timeout`, `app_unstable` or `app_no_pid`: check that the app listens on `PORT`, answers on the health path and does not exit |
| `invalid_binary` on upload                                            | the `reason` in section 3 and the `--target` hint in the message                                                                                             |
| 409 `child_process_restrictions_required`                             | `panel docs android` section 6                                                                                                                               |
| 409 `unsupervised`, `pm2_present`, `foreign_service`, `tools_missing` | Sites > Setup card; README Troubleshooting                                                                                                                   |
| 409 `no_free_port`                                                    | widen `sites.port_range` (Docker: also the published range)                                                                                                  |
| `runsvdir NOT running`                                                | `panel init`; on Termux `panel docs android` section 7                                                                                                       |
| Cloudflare rows red                                                   | `panel docs cloudflare`; or `panel init --skip tunnel` if you do not use it                                                                                  |
| Login fails (`redirect_uri_mismatch`)                                 | `panel docs google`; the redirect URI must match `APP_BASE_URL`                                                                                              |
| Docker: init failed or "action needed"                                | container console: `panel init`, `panel doctor`                                                                                                              |
| Panel will not start after upgrade                                    | `panel rollback` (`--db` also restores the database)                                                                                                         |

Doctor groups: `termux`, `paket`, `layanan`, `panel`, `situs` (the Setup card rows: `child_process_restrictions`,
`sites_dir`, `apps_json`, `apps_entries_runnable`, `supervisor`, `tunnel`, `cloudflare_token`), `tunnel`, `boot`,
`manual` (`src/cli/doctor.command.ts:35-57`, `src/shared/site.types.ts:235-242`). The group ids are a JSON contract.

## Sources

- Platforms: `src/shared/platform.ts`, `src/cli/cli.host.ts`, `docs/cli/{linux,docker,android,cloudflare}.md`,
  `deploy/docker/{Dockerfile,panel-compose.yml,panel-entrypoint}`.
- Binary and deploy: `src/server/deploy/{elf.runtime,run.script,deploy.steps,deploy.checks,deploy.restart,health.check,swap,upload.meta}.ts`,
  `src/shared/deploy.types.ts`.
- Sites: `src/server/sites/{site.jobs,site.service,site.checks,site.env.service}.ts`,
  `src/server/settings.registry.ts`, `src/shared/site.types.ts`, `src/server/db/schema/site.schema.ts`.
- Supervision: `src/server/system/{service.script,apps.runit,apps.runit.state,net.termux}.ts`,
  `src/server/monitor/monitor.hung.ts`, `src/server/panel/overview.problems.ts`.
- CLI: `src/cli/{cli.main,cli.help,init.types,init.plan,service.command,service.names,doctor.command,tunnel.skip,docs.command}.ts`.
- Narrative and defaults: `README.md`, `CHANGELOG.md` (0.9.2, 0.10.0, 0.11.0).
