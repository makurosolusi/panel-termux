# R&D 10 — Cloudflare tunnel setup with an API token (no browser login)

Written by `wkr-rnd-tunnel-api`, 2026-11-29, branch `docs/plan-tunnel-api-token` (from `main` @ `17cc5b8`, v0.6.1).
Sources: repo code (paths below), the official Cloudflare docs and API reference read on 2026-11-29 (§6, with each
page's "Last updated" date where it shows one), and the cloudflared source on GitHub `master` (the Termux package
builds the 2026.11.2 tag, the latest release). No POCO access, no Docker, no Cloudflare account calls.

Owner request (2026-11-29): `panel init` should set up the Cloudflare tunnel with a Cloudflare API token instead of
`cloudflared tunnel login` (browser → `cert.pem`), so a fresh install can run unattended, also with `--yes`. The
browser login stays as the fallback. Target 0.7.0. Plan: `PLAN/09-tunnel-api-token.md`.

## 1. Summary

- **It works without `cert.pem`.** The API creates a locally managed tunnel (`POST /accounts/{account_id}/cfd_tunnel`
  with `config_src: "local"` and a `tunnel_secret` we generate). We write `~/.cloudflared/<id>.json` ourselves in the
  same format cloudflared writes (`AccountTag`, `TunnelSecret`, `TunnelID`, `Endpoint`). `cloudflared tunnel run
  <UUID>` with `credentials-file` in `config.yml` reads only that file. It never loads `cert.pem` (source, §2.3).
- **Only the management commands need `cert.pem`**: `tunnel login/create/list/delete/route dns/token`. Init uses three
  of them today (`list`, `create`, `route dns`). Each one maps to one or two API calls (§2.4). `ingress validate` and
  `run` stay as they are.
- **Token permissions:** Account → Cloudflare Tunnel → Edit, plus Zone → DNS → Edit and Zone → Zone → Read for the
  panel's zone. That is Cloudflare's own list for "Create a tunnel (API)" plus Zone Read, which the panel's DNS code
  already needs to find the zone (§3). The account id comes from the zone (`zone.account.id`), so the token needs no
  account-level read permission.
- **The panel already has this token.** `cloudflare.api_token` (+ `cloudflare.account_id`) is an encrypted runtime
  setting in `panel.db`. It is write-only in the UI and is used for site DNS records (`src/server/cloudflare/`). Today
  it needs Zone Read + DNS Edit. With one more permission (Tunnel Edit) the same token can do init's tunnel step, so
  there is **one token in one place**, not a second copy in `.env`.
- **The scope compares well with what we store now.** Cloudflare says `cert.pem` "allows users to create, delete, and
  manage all tunnels for the account" and is valid for at least 10 years. A token limited to Tunnel Edit + DNS Edit on
  one zone is at most that, it can expire, and it can be revoked without touching the tunnel.
- **Remotely managed tunnels (`--token`) are rejected.** The panel edits a local `config.yml` ingress for every site
  (validate, `.bak`, rollback; L2 picked "our run script + credentials JSON"). A remote tunnel ignores that file, and
  every site change would then depend on a Cloudflare API call (§4, option C).
- **Recommendation:** option B (§4). Init creates or reuses the tunnel and the panel DNS record through the API when it
  has a token, writes the credentials file itself, and saves the token into the existing `cloudflare.api_token`
  setting once the panel database exists. The browser login stays for installs without a token.

## 2. Findings

### 2.1 What init does today (code)

`src/cli/init.tunnel.ts` (step 8), `init.tunnel.login.ts`, `init.tunnel.config.ts`, `init.tunnel.service.ts`:

| Step                   | Today                                                                                    | Needs `cert.pem` |
| ---------------------- | ---------------------------------------------------------------------------------------- | ---------------- |
| Login                  | `cloudflared tunnel login` (TTY only, else exit 3), opens the URL with `termux-open-url` | creates it       |
| Find tunnel by name    | `cloudflared tunnel list -n <name> -o json`                                              | yes              |
| Create tunnel          | `cloudflared tunnel create <name>` (without `-o`: D4, `-o json` prints the tunnel token) | yes              |
| DNS for the panel host | `system.cloudflared.routeDns(id, host[, overwrite])` → `cloudflared tunnel route dns`    | yes              |
| `config.yml` + ingress | `writeConfig` + `ingressStep` (`cloudflared tunnel --config … ingress validate`)         | no               |
| Service                | runit run script `exec cloudflared tunnel --no-autoupdate run <UUID>` ("run by UUID")    | no               |

Server side: `site.steps.ts` `routeWithCert` uses `cloudflared tunnel route dns` only when `cert.pem` is next to
`config.yml` **and** no token is set. `integration.service.ts` sets `dnsMode` to `token` / `cloudflared` / `manual`
the same way. So an install with neither `cert.pem` nor a saved token has `dnsMode = manual`: new sites need a hand-made
DNS record. **If init drops `cert.pem` it must leave a saved token, or site DNS gets worse.** That is the main reason
the plan saves the token into the panel setting.

Doctor (`doctor.checks.panel.ts`): `cf_cert` is an **error** when `cert.pem` is missing. A token install would fail
that check even though the tunnel runs, so the check has to change (plan §7).

### 2.2 Creating a locally managed tunnel through the API

`POST /accounts/{account_id}/cfd_tunnel`, body `{ name, config_src: "local" | "cloudflare", tunnel_secret }`.
`tunnel_secret`: "Sets the password required to run a locally-managed tunnel. Must be at least 32 bytes and encoded as
a base64 string." It accepts "Cloudflare One Connectors Write", "Cloudflare One Connector: cloudflared Write" or
"Cloudflare Tunnel Write" (at least one). The result holds `id` (UUID), `account_tag`, `name`, `status`, `created_at`.
[API: create]

The "Create a tunnel (API)" guide (last updated 2026-04-17) shows a response with a `credentials_file` object and a
`token`. That example is a remotely managed tunnel. The reference does not promise those fields, so **we do not rely
on them**: we generate the secret ourselves and already know every field of the credentials file. [Guide: API]

cloudflared does the same thing in `tunnel create` (`cmd/cloudflared/tunnel/subcommand_context.go`, `create`):

- the secret is 32 random bytes (`generateTunnelSecret`), or a base64 secret of at least 32 bytes when given;
- `client.CreateTunnel(name, tunnelSecret)`, then it writes `connection.Credentials{AccountTag, TunnelSecret,
  TunnelID, Endpoint}` as JSON with mode **0400** (`writeTunnelCredentials`) and refuses to overwrite an existing file;
- when the write fails, it **deletes the tunnel it just created** ("the tunnel can't be run without the credentials
  file").

`connection.Credentials` (`connection/connection.go`): `AccountTag string`, `TunnelSecret []byte` (Go's
`encoding/json` writes `[]byte` as standard base64), `TunnelID uuid.UUID`, `Endpoint string` (empty for normal
accounts, set only for special regions). So our file is:

```json
{
  "AccountTag": "<32 hex account id>",
  "TunnelSecret": "<base64 of the 32 bytes>",
  "TunnelID": "<uuid>",
  "Endpoint": ""
}
```

### 2.3 Running without `cert.pem` (source check)

`runCommand` (`subcommands.go`): with no `--token`/`--token-file` it takes the tunnel ref from the argument or from
`tunnel:` in the config and calls `runNamedTunnel`. `findID` returns at once when the ref parses as a UUID; only a
**name** that is not in the credentials file falls back to "querying Tunnelstore", which needs the account login.
`findCredentials` → `credentialFinder`: with `credentials-file` set it reads exactly that path (`staticPath`).
Without it, it looks next to `--origincert` and in the default folders for `<UUID>.json` (`searchByID`). Then
`runWithCredentials` connects with `AccountTag` + `TunnelSecret`.

Our run script passes the UUID and `config.yml` names `credentials-file`, so **`tunnel run` never opens `cert.pem`**.
The Cloudflare permissions page says the same thing in its table: the credentials file is "Needed to: Run a tunnel" and
`cert.pem` is "Needed to: Manage tunnels (for example, create, route, delete and list tunnels)". It also says the
credentials file "Does not expire". [Docs: tunnel permissions, last updated 2026-04-17]

Lab T1 (plan §10) confirms this on the phone before any code depends on it.

### 2.4 Replacing each `cert.pem` command

| Today (cloudflared + `cert.pem`)     | API (token)                                                                                                          | Permission accepted (docs)                                  |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `tunnel login`                       | none: the token is the login                                                                                         | —                                                           |
| (zone + account of the host)         | `GET /zones?per_page=50&page=n` (already in `dns.provider.ts`), longest suffix match; `zone.account.id` = account    | Zone Read                                                   |
| `tunnel list -n <name> -o json`      | `GET /accounts/{acct}/cfd_tunnel?name=<name>&is_deleted=false`                                                       | Tunnel Read or Edit (or the Cloudflare One connector perms) |
| `tunnel create <name>`               | `POST /accounts/{acct}/cfd_tunnel` `{name, config_src:"local", tunnel_secret}` + write `<id>.json` (0400)            | Tunnel Edit                                                 |
| `tunnel route dns [--overwrite-dns]` | `GET /zones/{zone}/dns_records?name.exact=<host>` → `POST` CNAME `<id>.cfargotunnel.com` proxied, or `PATCH` on move | DNS Write (dashboard label: DNS Edit)                       |
| `tunnel token` (not used today)      | `GET /accounts/{acct}/cfd_tunnel/{id}/token` → base64 JSON `{a, s, t, e?}`                                           | Tunnel Edit                                                 |
| `tunnel delete` (not used by init)   | `DELETE /accounts/{acct}/cfd_tunnel/{id}`                                                                            | Tunnel Edit                                                 |

Notes:

- The DNS record body matches the guide: `{"type":"CNAME","proxied":true,"name":"app.example.com","content":
  "<id>.cfargotunnel.com"}`. The panel's own `ensureTunnelCname` already sends the same body plus `ttl: 1` and the
  comment `managed by panel-termux`. [API: DNS create] [Guide: API]
- **The API can read the old target.** With `cert.pem`, init prints "its target cannot be read with cert.pem" before
  the DNS move question (C19). With the API we read the existing record's `type` + `content`, so the question can name
  the real old target (`abcd1234….cfargotunnel.com`, or `A 203.0.113.7`).
- **Tunnel token = credentials.** `connection.TunnelToken` is `{a: AccountTag, s: TunnelSecret, t: TunnelID, e:
  Endpoint}` and `Credentials()` maps it 1:1 to a credentials file (`connection.go`). `cloudflared tunnel token
  --cred-file <path> <tunnel>` does exactly that. So with a Tunnel Edit token, **the credentials of an existing tunnel
  can be recovered** (repair). They are as secret as the credentials file.
- **List filters:** `name`, `is_deleted`, `uuid`, `status`, `per_page` ≤ 1000. `status` is `inactive` (never run),
  `degraded`, `healthy` or `down` (no connections). It tells us whether a tunnel is running somewhere else right now.
  [API: list]

### 2.5 Token types, discovery and verification

- **User tokens** vs **account API tokens**. Account tokens are "service principals with their own specific set of
  permissions", fit "durable integrations", use the scannable `cfat_` prefix, and the compatibility matrix marks
  **Tunnels ✅** and **DNS ✅** (last updated 2026-10-23). [Docs: account tokens] Both formats pass the existing
  validator `CF_TOKEN_RE` (20–200 of `A-Z a-z 0-9 _ -`).
- **Verify:** `GET /user/tokens/verify` for user tokens, `GET /accounts/{account_id}/tokens/verify` for account tokens.
  Both return `status: active | disabled | expired`. `dns.provider.ts` `verifyToken` already picks between them by
  whether `cloudflare.account_id` is set. [API: user verify] [API: account verify]
- **Discovery without extra permissions:** `GET /zones` (Zone Read) lists only the zones the token can see, and every
  zone carries `account: { id, name }`. [API: zones list] The longest-suffix match the panel already uses gives
  `zone.id` (for DNS) and `zone.account.id` (for `cfd_tunnel`) in one call. `GET /accounts` is not needed. A token
  that sees no matching zone gets the existing `DnsZoneNotFoundError` message, which also covers "Zone Read missing"
  (the zones list is then empty).
- **Permission names moved.** The reference now lists "Cloudflare Tunnel Edit" next to newer "Cloudflare One
  Connectors Edit" and "Cloudflare One Connector: cloudflared Edit" (permissions page, last updated 2026-11-26). Each
  tunnel endpoint accepts any of them. Our docs should name the one in Cloudflare's own tunnel guide (**Account →
  Cloudflare Tunnel → Edit**) and say that the "Cloudflare One Connector: cloudflared → Edit" label works too.
  [Docs: permissions]
- The tunnel permissions page still lists "Cloudflare Access" + "DNS" under account roles. That table is about
  **member roles** (people), not token permissions. Token scopes come from the API guide.

### 2.6 Idempotency, reuse, repair, delete

- **Resume is safe because the secret is ours.** We generate the secret before `POST`. If the reply is lost (mobile
  network) and the shared client retries, the second `POST` fails because the name is taken. A fresh `GET
  …?name=<name>` then finds the id, and `GET …/{id}/token` proves it is ours: its `s` equals our secret. Then we write
  the file and continue. A name that already existed **before** our create is handled as today (C19): reuse when
  `<id>.json` is here, else another name or exit 3.
- **Repair with lost credentials (new).** Today a tunnel that exists without credentials here forces a new name. With
  the token, init can fetch the token and rebuild `<id>.json`. That takes over a tunnel which may be **running on
  another machine** (two connectors split traffic; the owner's account also has other tunnels: memory notes
  `makuro-studio`, `wibudev`). The plan only offers it on a TTY, only when the tunnel's `status` is `inactive` or
  `down`, and only after an explicit yes. `--yes` never answers it.
- **Deleting / rotating:** init never deletes a tunnel or a DNS record (same as today). A locally managed tunnel's
  secret cannot be rotated in place; the way out is a new tunnel. Cloudflare's "Refresh token" flow is for remotely
  managed tunnels (docs last updated 2026-06-23). Rotating the **API token** = make a new one in the dashboard and save
  it in Settings → Cloudflare (already exists) or `panel init --cf-token -`; the old one is revoked in the dashboard.
  The tunnel keeps running because it uses the credentials file, not the token.

## 3. Minimal token permissions

| Type    | Item                                                         | Level | Why                                                  | Also used later by the panel |
| ------- | ------------------------------------------------------------ | ----- | ---------------------------------------------------- | ---------------------------- |
| Account | Cloudflare Tunnel (or Cloudflare One Connector: cloudflared) | Edit  | list/create the tunnel, recover credentials (repair) | no                           |
| Zone    | Zone                                                         | Read  | find the zone + account of the host (`GET /zones`)   | yes (site DNS)               |
| Zone    | DNS                                                          | Edit  | panel host CNAME; later site CNAMEs                  | yes (site DNS)               |

Zone resources: "Specific zone → <the panel's domain>" (or all zones of the account if sites use several domains).
Account resources: the one account. Optional: client IP filtering and a TTL. Neither fits a phone on mobile data well,
so the docs should mention them without recommending them.

The panel keeps the Tunnel Edit permission after init even though its runtime only needs Zone Read + DNS Edit. That
is less than `cert.pem`, which the cert route leaves on the phone today (account-wide tunnel management, ≥ 10 years).
A second, narrower token is possible, but it would double the setup work for little gain (plan Q8).

## 4. Options compared

| Option                                                                                              | Unattended | Panel config.yml ingress                                          | Secrets on the phone                                     | Work   | Verdict                                                |
| --------------------------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------- | -------------------------------------------------------- | ------ | ------------------------------------------------------ |
| A. Token only for init, never stored                                                                | yes        | unchanged                                                         | `<id>.json` only (no cert, no token)                     | small  | no: site DNS falls to manual (§2.1)                    |
| **B. Token → API for tunnel + panel DNS, `<id>.json` written by us, token saved in panel settings** | **yes**    | **unchanged**                                                     | `<id>.json` + encrypted token (narrower than `cert.pem`) | medium | **recommended**                                        |
| C. Remotely managed tunnel (`config_src: "cloudflare"`, `cloudflared tunnel run --token-file`)      | yes        | **replaced** by API `PUT …/configurations`; local ingress ignored | tunnel token + API token                                 | large  | no                                                     |
| D. Keep browser login, only print a better hint                                                     | no         | unchanged                                                         | `cert.pem`                                               | none   | no: does not meet the request                          |
| E. Token "fakes" `cert.pem` (write a cert.pem with the API token inside)                            | yes        | unchanged                                                         | as B                                                     | small  | no: undocumented format, breaks on cloudflared changes |

Why not C in more detail: `PLAN/03` and `PLAN/07` §4.4 built site creation on editing `config.yml` (insert rule,
`ingress validate`, `.bak`, rollback, restart only when the text changed). L2 chose our run script with the
credentials JSON over the package's `--token-file` template, partly because that template turns autoupdate on. A
remote tunnel would move ingress into a Cloudflare API call for every site and disable rollback by file. It would also
add a tunnel token that "allows to run it" from anywhere. Moving existing installs over would be a migration of its
own. All of that is outside "init without a browser".

## 5. Risks

| Risk                                                                                 | Mitigation (plan)                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Token scope too broad (user picks "Edit all zones" / a Global API Key)               | Docs give the exact 3-line template. Init lists the zones it can see (a count only, no names in logs) and warns when the token sees more than the panel's zone. A Global API Key does not work: the client sends only `Authorization: Bearer`, so Cloudflare rejects it and init shows the "token rejected" message. |
| Token on the command line (`--cf-token abc…` → `/proc/<pid>/cmdline`, shell history) | The flag only takes `-` (stdin) or a file path. A value that is neither is exit 2 with "never put the token on the command line". Inside Termux every app process shares one uid, so this is about history and other Termux processes, not other Android apps.                                                       |
| Token in env (`PANEL_CF_TOKEN` inherited by children: cloudflared, pkg, npm)         | Read once at CLI start, then `delete process.env.PANEL_CF_TOKEN` before any child runs (same idea as the K11b scrub). `childEnv` also strips it. Init never runs cloudflared management commands on the token path, so no child needs it.                                                                            |
| Token echoed in output / logs / errors                                               | `CloudflareApiError` never carries the token. Every message is passed through `replaceAll(token, "[redacted]")` as `verifyToken` already does. Only the length is printed (`(saved, 53 characters)`, Rule 7). Nothing token-related goes to the init log.                                                            |
| Credentials file written with loose mode, or lost                                    | Written with `writeAtomic` at 0400 (cloudflared's own mode), parent `~/.cloudflared` 700. Backups already skip `<id>.json` (`backup.items.ts`). Doctor gains a `cf_credentials` check.                                                                                                                               |
| POST lost on a slow network → duplicate or orphan tunnel                             | Secret generated first; resume finds the tunnel by name and proves ownership through the token endpoint (§2.6). A local write failure deletes the just-created tunnel (like cloudflared).                                                                                                                            |
| Offline / Cloudflare 5xx                                                             | Existing client: per-attempt timeout, one retry on 429/5xx/network. Init raises the timeout to 30 s (`API_TIMEOUT_MS`, slow mobile). Exit 1 with "check the internet, then `<resume>`". Nothing local is written before the tunnel exists, so a rerun continues.                                                     |
| Taking over a tunnel that runs elsewhere (repair path)                               | TTY only, only `inactive`/`down`, explicit `[y/N]`, `--yes` never answers.                                                                                                                                                                                                                                           |
| Token expires or is revoked later                                                    | The tunnel keeps running (credentials file). Site DNS reports the existing `api_error`, and Settings → Cloudflare → Test token shows `inactive`/`api_error`.                                                                                                                                                         |
| Multi-level host (`a.b.example.com`) has no Universal SSL                            | Unchanged from today. The guide notes it needs an Advanced Certificate. Init prints a warning line when the host is more than one label below the zone.                                                                                                                                                              |
| Android: Bun `fetch` to `api.cloudflare.com` from Termux                             | Already used in production by the panel's DNS provider on POCO. Lab T1 repeats it from the CLI binary.                                                                                                                                                                                                               |
| Permission names keep moving (Tunnel vs Cloudflare One Connector)                    | Error copy names both. Lab T2 records the exact dashboard labels on the day of the lab.                                                                                                                                                                                                                              |

## 6. Sources (read 2026-11-29)

- [API: create] Create a Cloudflare Tunnel — `POST /accounts/{account_id}/cfd_tunnel`.
  https://developers.cloudflare.com/api/resources/zero_trust/subresources/tunnels/subresources/cloudflared/methods/create/
- [API: list] List Cloudflare Tunnels — `GET /accounts/{account_id}/cfd_tunnel`.
  https://developers.cloudflare.com/api/resources/zero_trust/subresources/tunnels/subresources/cloudflared/methods/list/
- [API: delete] https://developers.cloudflare.com/api/resources/zero_trust/subresources/tunnels/subresources/cloudflared/methods/delete/
- [API: token] Get a Cloudflare Tunnel token — "Treat the token as a secret."
  https://developers.cloudflare.com/api/resources/zero_trust/subresources/tunnels/subresources/cloudflared/subresources/token/methods/get/
- [API: DNS create] https://developers.cloudflare.com/api/resources/dns/subresources/records/methods/create/ (DNS Write)
- [API: DNS list] https://developers.cloudflare.com/api/resources/dns/subresources/records/methods/list/ (DNS Read or Write)
- [API: zones list] https://developers.cloudflare.com/api/resources/zones/methods/list/ (Zone Read; `account` on each zone)
- [API: user verify] https://developers.cloudflare.com/api/resources/user/subresources/tokens/methods/verify/
- [API: account verify] https://developers.cloudflare.com/api/resources/accounts/subresources/tokens/methods/verify/
- [Guide: API] Create a tunnel (API), last updated 2026-04-17 — token template "Account / Cloudflare Tunnel / Edit,
  Zone / DNS / Edit".
  https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel-api/
- [Guide: local] Create a locally-managed tunnel, last updated 2026-10-13.
  https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/create-local-tunnel/
- [Docs: tunnel permissions] Tunnel permissions (cert.pem vs credentials file), last updated 2026-04-17.
  https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/tunnel-permissions/
- [Docs: permissions] API token permissions, last updated 2026-11-26.
  https://developers.cloudflare.com/fundamentals/api/reference/permissions/
- [Docs: account tokens] Account API tokens, last updated 2026-10-23.
  https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/
- [Docs: create token] https://developers.cloudflare.com/fundamentals/api/get-started/create-token/ (last updated
  2026-11-06; the link the panel's Settings already shows)
- [Docs: run parameters] `--token` / `TUNNEL_TOKEN`, `--token-file` / `TUNNEL_TOKEN_FILE`, last updated 2026-04-17.
  https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/run-parameters/
- [Docs: remote tunnel permissions] Token refresh/rotation (remotely managed), last updated 2026-06-23.
  https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/remote-tunnel-permissions/
- cloudflared source (`master`, release notes head 2026.11.2 of 2026-11-23):
  `cmd/cloudflared/tunnel/subcommand_context.go` (`create`, `findID`, `findCredentials`, `credentialFinder`),
  `cmd/cloudflared/tunnel/subcommands.go` (`runCommand`, `generateTunnelSecret`, `writeTunnelCredentials`, `token`),
  `cmd/cloudflared/tunnel/credential_finder.go`, `connection/connection.go` (`Credentials`, `TunnelToken`).
  https://github.com/cloudflare/cloudflared
- Termux package: `packages/cloudflared/build.sh`, `TERMUX_PKG_VERSION="2026.11.2"`.
  https://github.com/termux/termux-packages/blob/master/packages/cloudflared/build.sh

## 7. Addendum 2026-11-29: prefilled token link and OAuth

Trigger: in a real user test the owner did not know which token permissions to choose; other users will not either.

- **Prefilled create-token links exist** (Cloudflare docs "account-owned-token-template", modified 2026-09-21,
  https://developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-template/). User token:
  `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=<urlencoded JSON [{"key":..,"type":..}]>&accountId=*&zoneId=all&name=<name>`.
  Account token: `https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=<...>&name=<name>`; there
  `accountId`/`zoneId` are not used, and a permission group **ID** may replace the key (`{"key":"<id>","type":"edit"}`,
  `type` ignored; IDs work only in the account form). No TTL parameter. Unmatched keys are silently dropped, so a wrong
  key shows as a missing permission, not as an error.
- **Verified keys** (documented): `dns` (`edit`), `zone` (`read`), also `account_settings`, `workers_scripts`,
  `access`, and others. No tunnel key is listed on that page.
- **Tunnel key: not documented.** The permissions reference
  (https://developers.cloudflare.com/fundamentals/api/reference/permissions/) lists "Cloudflare Tunnel Read" and
  "Cloudflare Tunnel Write" (dashboard: "Edit", scope account) without IDs; it points to the List permission groups
  endpoint for IDs. Candidate keys `argotunnel`, `cloudflare_tunnel`, `tunnel` are **guesses** (the group was formerly
  "Argo Tunnel Write"). Candidate ID: `c07321b023e944ff818fec44d8203567` = "Cloudflare Tunnel Write", reported by a
  third-party repo that checked it against a datamine of the permission-group listing and notes 20+ public projects use
  it (https://github.com/monoventech/coresmith/pull/149); it also says the group "has no short key". Not confirmed by
  Cloudflare docs. Another repo reports the narrower "Cloudflare One Connector: cloudflared Write" replacing it (ID
  starts `037b9e34`, full ID not published there; https://github.com/fjcloudaiconsulting/cloud-infra/pull/164). The
  tunnel-token docs accept any of "Cloudflare One Connectors Write", "Cloudflare One Connector: cloudflared Write" or
  "Cloudflare Tunnel Write" (https://developers.cloudflare.com/tunnel/reference/tunnel-tokens/). A live-account check
  (https://github.com/kid/home-ops/pull/421) found only the Tunnel Read/Write groups matching "tunnel" among 407.
  PLAN 09 lab TL0 settles it by opening the candidate links (scratch file `cf-token-links.html`, not committed).
- **Self-managed OAuth clients** (PKCE, since 2026-06-03) could replace tokens entirely but need a project-owned client
  registration and a redirect story on a phone. Out of scope for 0.7.0; separate R&D item (PLAN 09 Q11).

## 8. Addendum 2026-11-29: tunnel permission key for the prefilled link

Settles the open tunnel key of §7 (PLAN 09 lab TL0, resolved here).

- **Key: `{"key":"argotunnel","type":"edit"}`**, dashboard label "Cloudflare Tunnel · Edit" (`argotunnel_write`
  internally). Not in Cloudflare's docs. Evidence, all third party:
  - Coolify `app/Models/IntegrationToken.php` uses this entry in its prefilled user-token link
    (https://github.com/coollabsio/coolify/blob/main/app/Models/IntegrationToken.php).
  - STRRL/cloudflare-tunnel-ingress-controller README (token permissions for tunnels).
  - sciguy14/Remote-Wake-Sleep-On-LAN-Server `wizard.py`: "dashboard accepted it" (November 2026).
  - Melvynx/code-os: reports that `cloudflare_tunnel` is "silently dropped", so that candidate is wrong and §7's
    silent-drop behaviour applies.
  - KanterLabs/helm: account form.
  - Key derivation: Cloudflare-Mining/Cloudflare-Datamining `data/account/token_permission_groups_dash.json`.
  - Cloudflare's own `cloudflare/mcp` `src/auth/derived-oauth-scopes.json` maps `argotunnel.write` to
    "Cloudflare Tunnel Write".
- **Permission group ID `c07321b023e944ff818fec44d8203567`** = Cloudflare Tunnel Write, from several independent
  sources (none Cloudflare-owned). Kept as a fallback only; the key form is the one the link uses.
- **Chosen link** (user-token form, as Coolify):
  `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22argotunnel%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22dns%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22zone%22%2C%22type%22%3A%22read%22%7D%5D&accountId=%2A&zoneId=all&name=panel-termux`
  It becomes `CF_TOKEN_CREATE_URL` (PLAN 09 N15).
- **Guard:** a dropped key is silent, so the panel must verify the token's real permissions after paste and name the
  missing one (PLAN 09 N16). That is what protects users if Cloudflare changes the key.
- **Still to confirm:** the real dashboard form must show three rows (Cloudflare Tunnel Edit, DNS Edit, Zone Read).
  This happens in PLAN 09 lab TL1, not here.
