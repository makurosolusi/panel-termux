# Docker / Portainer

The panel runs in one container (Debian, with runit, PostgreSQL and cloudflared inside).
Image: `ghcr.io/makurosolusi/panel-termux` (amd64, arm64). Compose: `deploy/docker/panel-compose.yml`.

## Install with Portainer

1. Stacks > Add stack > Web editor. Name it `panel`.
2. Paste the contents of `deploy/docker/panel-compose.yml`.
3. Under Environment variables, add the variables below.
4. Deploy the stack. The first start takes a few minutes (init sets up PostgreSQL and the panel).

Docker CLI: put the variables in a `.env` file next to the compose file, then `docker compose up -d`.

## Variables

Required:

- APP_BASE_URL: the address people open, e.g. https://panel.example.com
- SUPER_ADMIN_EMAILS: comma-separated emails of the super admins
- GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET: the Google OAuth client (`panel docs google`);
  redirect URI `<APP_BASE_URL>/api/auth/callback/google`

Optional:

- PANEL_VERSION: image tag (default `latest`)
- PANEL_LANG: `en` or `id` (default `en`)
- PANEL_INIT_ARGS: extra `panel init` arguments, e.g. `--skip tunnel`
- PANEL_BIND: host address of the port (default `127.0.0.1`; `0.0.0.0` = LAN)
- PANEL_PORT: host port (default `3200`)

## First run

- With a Cloudflare domain: the container logs "action needed". Open the container in Portainer
  (Containers > panel > Console > Connect), run `panel init`, and open the Cloudflare login link it
  prints. Pick your domain; init then creates the tunnel (`panel docs cloudflare`).
- Without a domain: set `PANEL_INIT_ARGS=--skip tunnel`, and `PANEL_BIND=0.0.0.0` to reach
  `http://<host>:3200` on your network (then `APP_BASE_URL` must be that address). Never expose
  the port to the internet without Cloudflare Access.

## Without Cloudflare (nginx, frp, Tailscale, LAN)

With `--skip tunnel`, doctor lists the Cloudflare checks as skipped. The create wizard has no
domain field: pick a port in `sites.port_range` (default 3001-3999); cards show `127.0.0.1:<port>`.
Compose publishes only 3200: publish a small range, e.g. `127.0.0.1:3001-3010:3001-3010` (0.0.0.0
= LAN), and set `sites.port_range` to match; the 11th site then fails. To grow, widen both and
redeploy. Apps must listen on `0.0.0.0`. Route yourself: nginx `proxy_pass http://127.0.0.1:3001;`
in `location /`, or `tailscale serve --bg 3001`. Later `cloudflared tunnel login` + `panel init`
keep sites; "Add domain" adds a hostname.

## Upgrade and rollback

Change `PANEL_VERSION` to the new tag (or re-pull `latest`) and update the stack: the data
volume stays and init repairs what changed. Rollback: set the previous tag again.

## Logs and health

Portainer Logs show only the entrypoint and init messages. For the panel and site logs, open the
console and run `panel service logs -f` (or `panel doctor`, `panel service status`).

## Backups

Everything is in the volume `panel-data` (mounted at `/data`): database, sites, `.env`, the
Cloudflare login. Back it up with your usual volume backup, or use the panel's own backup
(Administration). **Removing the volume deletes everything.** Portainer: Delete stack keeps the
volume `<stack>_panel-data` (delete it under Volumes to wipe data); Stop and Start keep data.

## Sites

Deploy Linux binaries: `bun build --compile --target=bun-linux-x64` (`bun-linux-arm64` on arm64).
