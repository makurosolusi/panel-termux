English | [Bahasa Indonesia](README.id.md)

# This Android phone is a server

This phone (Termux) works as a 24-hour **server**. Its websites are reachable from the internet through Cloudflare Tunnel, so the phone needs no public IP. It was set up by **Panel Termux** (`panel init`); the sites are managed in the panel's web UI.

## Where to read what

| File                            | For       | Contents                                                 |
| ------------------------------- | --------- | -------------------------------------------------------- |
| `~/README.md` (this file)       | People    | Overview, keeping the phone alive, access                |
| `~/sites/README.md`             | People    | Sites, deploys, databases, backups, troubleshooting      |
| `~/CLAUDE.md` (= `~/AGENTS.md`) | AI agents | Rules and technical traps when working on this phone     |
| `panel docs`                    | Everyone  | Short guides: android, cloudflare, google, packages, pm2 |

## How it works

```
Internet → Cloudflare → cloudflared (on the phone) → apps in ~/sites/*
```

When the phone starts, **Termux:Boot** starts every service: the panel, ssh, the postgres database, cloudflared and every website (one runit service `site-<name>` each). A service that dies is started again. As a backup, the panel watchdog checks every 15 minutes and starts runit again if Android killed it.

If something is broken, run `panel doctor` to see what, and `panel init` to repair it. Both are safe: existing data and configuration are not overwritten.

## Keeping the phone alive as a server

- Keep the phone on a **charger** and a stable **Wi-Fi**.
- **Do not uninstall or force-stop** Termux, Termux:Boot or Termux:API (or Tailscale, if you use it for ssh).

These settings are required. Check them again after a system update or a phone reset (details: `panel docs android`):

1. Settings → About phone → tap **OS version** (or Build number) 7 times to open Developer options.
2. Developer options → **"Disable child process restrictions"** ON. Without it, Android kills the server's processes.
3. For Termux, Termux:Boot and Termux:API: **Autostart** ON and **Battery: No restrictions**.
4. Open the **Termux:Boot** app at least once.

**After a restart:** unlock the screen once; the boot script only runs after the first unlock. Within about a minute every service and site is up again.

## Access from a computer

- The panel: the address you gave `panel init` (for example `https://panel.example.com`), signed in with Google.
- ssh (only when set up with `panel init --ssh-key`): `ssh -p 8022 <user>@<phone IP>`, key-only.

## Important

- **Data lives only on this phone** until a backup copies it elsewhere. Set up backups in the panel (Settings → Backup) and check the Backups page now and then.
- `.env` files and the contents of `~/.cloudflared/` are secrets. Do not show or share them.
- Upgrade packages with `pkg upgrade`, but read `panel docs packages` first: `cloudflared` and `postgresql` are held on purpose.
