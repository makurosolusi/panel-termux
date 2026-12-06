# This phone is a production server

This Android phone (Termux) is a **production server** for the owner's web apps, not an ordinary phone. A wrong change can take sites down at once: work carefully and ask the owner before anything destructive.

Everything on it was set up by **Panel Termux** (`panel init`). Running `panel init` again is safe and repairs what is missing. Operations (sites, deploys, domains, databases, backups) are done in the panel's web UI. How-tos for humans: `~/README.md` and `~/sites/README.md`. Short guides: `panel docs`. Health check: `panel doctor`.

## Layout

```
Internet → Cloudflare → cloudflared (tunnel) → http://localhost:<PORT> → app
runit (Termux:Boot + panel watchdog every 15 min) ─┬─ panel, postgres, cloudflared, sshd
                                                   └─ site-<name> (one service per app in ~/sites)
```

| Part                                                             | Where                                                                                              |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Panel                                                            | `~/panel/panel` (binary), `~/panel/.env` (secrets, chmod 600), data in `~/panel/data`              |
| runit services                                                   | `$PREFIX/var/service/<name>/run`, logs in `$PREFIX/var/log/sv/<name>/current`                      |
| Site list (managed by the panel, chmod 600, do not edit by hand) | `~/sites/apps.json` → service `$PREFIX/var/service/site-<name>`                                    |
| One site                                                         | `~/sites/<name>/`: `app` (binary), `.env`, `data/`                                                 |
| Domains                                                          | `~/.cloudflared/config.yml`                                                                        |
| Postgres (localhost only)                                        | data in `$PREFIX/var/lib/postgresql`, superuser `postgres` over the local socket                   |
| Boot                                                             | `~/.termux/boot/panel-termux`, one line per boot in `$PREFIX/var/log/panel-boot.log`               |
| Watchdog                                                         | `~/panel/panel-watchdog` (termux-job-scheduler job 4271), log `$PREFIX/var/log/panel-watchdog/log` |

## Rules

- **Secrets:** never `cat` or print `.env` files, `~/.cloudflared/*.json`, `~/.cloudflared/cert.pem` or `~/.ssh/*`. Check that they exist or list key names only (`cut -d= -f1 .env`).
- **Never use `pkill -f` / `pgrep -f`.** The pattern also matches your own ssh shell and ends the session. Use `sv`, `pgrep -x`, or a pid from a file.
- **SSH is key-only.** Do not touch sshd, `~/.ssh/authorized_keys` or `$PREFIX/etc/ssh/` without the owner's permission: one mistake and remote access is gone.
- In a non-login shell (a command over ssh), first run `export SVDIR=$PREFIX/var/service LOGDIR=$PREFIX/var/log` before `sv`.
- To bring runit back, run `~/panel/panel-watchdog`, not `service-daemon start`: the watchdog starts runsvdir only when none is alive (a second runsvdir starts a second runsv per service).
- Removing the `down` file of a service whose runsv already runs does **not** start it. Also run `sv up <name>`.
- After a `pkg upgrade` that touched `openssh`, run `sv restart sshd`. `cloudflared` and `postgresql` are held on purpose: read `panel docs packages` before upgrading them.
- **Never install or run pm2.** Every site is already the runit service `site-<name>`; pm2 next to it starts each site twice.
- Create, start, stop, deploy and delete sites in the panel, not by editing `apps.json` or `config.yml`. State and logs: `sv status site-<name>`, `$PREFIX/var/log/sv/site-<name>/current`.
- Docker/Podman cannot run here (no user namespaces, cgroups or KVM). Every app is a native binary run by runit; glibc binaries run through `grun` (package `glibc-runner`).

## Quick health check

```sh
panel doctor
export SVDIR=$PREFIX/var/service
sv status panel sshd postgres cloudflared
sv status $SVDIR/site-*      # every site, if any
```
