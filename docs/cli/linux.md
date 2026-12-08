# Plain Linux (Debian / Ubuntu)

The panel also runs on a normal Linux server, next to the Termux mode.
Same panel, same `panel init`.

## Requirements

- Debian 12+ or Ubuntu 22.04+, arm64 or x64, with systemd.
- A normal user (not root) that can use `sudo`. `panel init` asks sudo only for apt, systemd and
  PostgreSQL.
- A Google OAuth client and a domain for Cloudflare Tunnel: `panel docs google`,
  `panel docs cloudflare`.

Not supported: LXC, distributions that are not Debian-based, and systems without systemd (for
example proot-distro on a phone: use the Termux mode there). Docker has its own guide:
`panel docs docker`.

## Install

Pick `arm64` or `x64` (`uname -m`: `aarch64` = arm64, `x86_64` = x64):

    cd && curl -fLo panel \
      https://github.com/makurosolusi/panel-termux/releases/latest/download/panel-linux-<arch> \
      && chmod +x panel && ./panel init

Try `./panel init --dry-run` first to see the plan without changing anything.

## What init does

1. Installs the binary to ~/panel/panel.
2. Installs with apt: runit, util-linux, postgresql and cloudflared.
3. Creates ~/panel/.env and asks for what is empty (address, admin email, Google client).
4. Sets up runit under ~/panel/var (services panel and cloudflared, one per site).
5. Installs the systemd unit panel-termux.service (starts runit at boot) and starts the panel.

Run it again any time: it upgrades or repairs and never overwrites what exists.

## Restart

Everything (runit and all services):

    sudo systemctl restart panel-termux

Only the panel (this replaces raw `sv` commands and works the same on Termux):

    panel service restart

Status: `panel service status`, `panel doctor` or `systemctl status panel-termux`.
Logs: `panel service logs [name] [-f]`. Also `panel service start|stop <name>`; `panel service --help`.

## Uninstall

    sudo systemctl disable --now panel-termux
    sudo rm /etc/systemd/system/panel-termux.service

Your data stays in ~/panel and in PostgreSQL; remove them yourself when you no longer need them.
