English | [Bahasa Indonesia](README.id.md)

# Sites on this phone

Every website is **one folder** in `~/sites/` and **one entry** in `~/sites/apps.json`, and runs as its own **runit service** `site-<name>`. Sites are created and managed in **Panel Termux**.

```
Internet → Cloudflare → cloudflared (on the phone) → http://localhost:<PORT> → app
runit (Termux:Boot) ─┬─ panel, postgres, cloudflared, sshd
                     └─ site-<name> ── one service per app in ~/sites
```

## Site list

| Site         | Domain | Port | Database |
| ------------ | ------ | ---- | -------- |
| _(none yet)_ |        |      |          |

> Optional: keep this table up to date for whoever works on the phone next. The panel's Sites page is the source of truth.

## What is inside a site folder

```
~/sites/<site>/
├── app     the application binary (Bun single binary)
├── .env    configuration + secrets (chmod 600, do NOT cat or share it)
└── data/   the app's own data
```

| What           | Where                                                                         |
| -------------- | ----------------------------------------------------------------------------- |
| Site list      | `~/sites/apps.json` (chmod 600, managed by the panel: do not edit it by hand) |
| Site logs      | `$PREFIX/var/log/sv/site-<name>/current`                                      |
| Site service   | `$PREFIX/var/service/site-<name>/`                                            |
| Domain routing | `~/.cloudflared/config.yml`                                                   |
| Postgres data  | `$PREFIX/var/lib/postgresql`                                                  |

## Adding a site

In the panel: **Sites → Create site**. Give a name, one or more domains, a port (suggested) and, if needed, a database. The panel makes the folder, the database and `.env`, the `apps.json` entry and service, the domain route and its DNS record.

Then build the app on your computer (`bun build --compile --target=bun-linux-arm64-android`, or `--target=bun-linux-arm64` for a glibc binary) and upload it in the panel: open the site → **Deploy**.

A glibc binary runs through `grun`, which needs the `glibc-runner` package once per phone:

```sh
pkg install glibc-repo && apt update && pkg install glibc-runner
```

## Updating an app

Open the site in the panel → **Deploy** → upload the new binary. The panel keeps the previous one as `app.prev` and rolls back by itself when the new one does not become healthy.

## Everyday commands

```sh
panel service status site-<name>                            # state of one site
panel service restart site-<name>                            # restart (for example after changing .env)
panel service logs site-<name>                # logs
```

Start, stop and delete sites in the panel, so `apps.json`, the service and the domain stay in step.

## Database backup

Backups are set up in the panel (Settings → Backup). A quick manual dump:

```sh
mkdir -p ~/backups
pg_dump -U postgres -Fc <db> > ~/backups/<db>-$(date +%F).dump
# restore: pg_restore -U postgres -d <db> --clean ~/backups/<file>.dump
```

> A backup that only lives on the phone is lost with the phone. Copy it elsewhere.

## Troubleshooting

| Symptom                                           | Check                                                                                                                         |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Domain shows 502/1033                             | `panel service status`, then `panel service logs site-<name>` and `panel service logs cloudflared`                            |
| App keeps restarting                              | `panel service logs site-<name>` (`EADDRINUSE` = port conflict)                                                               |
| `panel service status` says nothing is supervised | runit is not running: `~/panel/panel-watchdog`, or wait for the watchdog (`$PREFIX/var/log/panel-watchdog/log`)               |
| Not running after a reboot                        | Unlock the screen once, look for a `boot:` line in `$PREFIX/var/log/panel-boot.log`, then check the settings in `~/README.md` |
| Anything else                                     | `panel doctor`, then `panel init` (safe to rerun)                                                                             |
