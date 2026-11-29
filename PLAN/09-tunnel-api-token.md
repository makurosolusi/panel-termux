# PLAN 09 — `panel init` tunnel with a Cloudflare API token (0.7.0)

Written by `wkr-rnd-tunnel-api`, 2026-11-29, branch `docs/plan-tunnel-api-token` (from `main` @ `17cc5b8`, v0.6.1).
Research: `R&D/10-tunnel-api-token.md` ("R&D §n" below). Binding inputs: owner request 2026-11-29 (tunnel without the
browser login, unattended also with `--yes`, browser login stays as fallback, release 0.7.0), `PLAN/07-cli-bootstrap.md`
§4.4 (tunnel step), `PLAN/DECISIONS.md` C19 (tunnel reuse, DNS move only after a TTY yes), C22 (cloudflared restart
needs a TTY), C26 (`--ssh-key -`), C27 (YAGNI flags), and the global rules (Rule 7 secrets, Rule 15 no hardcoded
values, Rule 24 English).

**Revision 2, 2026-11-29** (this file): owner feedback from a real user test changes how the token is obtained (§0.1,
N15–N18, §3.3, §8, lab TL0, Q10–Q11). Everything not mentioned there is unchanged from revision 1.

Status: **plan, not built.** Nothing in this document changes code. The owner answered Q1–Q11 on 2026-11-29 (all recommendations accepted; see §14 and `PLAN/DECISIONS.md` §F; F12 adds one token per phone and the dashboard labels).

## 0. Summary

With a token, step 8 of `panel init` stops calling `cloudflared tunnel login/list/create/route dns`. It calls the
Cloudflare API with the token instead:

1. find the zone and account of the panel host (`GET /zones`);
2. find or create the tunnel by name (`GET/POST /accounts/{acct}/cfd_tunnel`, `config_src: "local"`, our own 32-byte
   secret) and write `~/.cloudflared/<id>.json` (0400) ourselves;
3. create or move the panel host's CNAME (`/zones/{zone}/dns_records`);
4. write `config.yml`, the ingress rule and the cloudflared service exactly as today (no `cert.pem` needed to run).

After the panel is up, init saves the token into the panel's existing encrypted setting `cloudflare.api_token` (+
`cloudflare.account_id`). Site DNS then keeps working without `cert.pem`. Without a token, everything stays as it is
today (browser login on a TTY, exit 3 without one).

### 0.1 Revision 2: the token path is one prefilled link

Owner feedback (real case): a user who had to choose Cloudflare token permissions by hand did not know which ones to
pick. Choosing permissions manually is a dead end for users, so nowhere in the panel, the CLI or the docs is a user
asked to pick permissions. Cloudflare supports prefilled create-token links (docs "account-owned-token-template",
R&D §10) that open the create form with the permissions already selected.

- **Default path (unchanged): browser login.** Improved: the printed login link can be opened on any device (laptop or
  another phone, it only has to be signed in to the right Cloudflare account); the init output says so. Init is
  resumable after an interruption (already shipped in 0.6.1). No QR code in 0.7.0 (Q10).
- **Token path: ONE prefilled link.** `panel init` (TTY prompt) and Settings → Cloudflare show one link. The user opens
  it, presses Create, pastes the token. The panel then checks the token (verify endpoint + a permission probe, N16)
  and names exactly the missing permission with a fix link (the same link, so the user never picks anything).
- **OAuth** (Cloudflare self-managed OAuth clients with PKCE, available since 2026-06-03) is a separate future R&D
  item, not part of 0.7.0 (R&D §10 notes).

## 1. Goals and non-goals

Goals

- G1. A fresh install with a token and a pre-filled `~/panel/.env` finishes `panel init --yes` without any terminal
  question and without a browser (see N12 about `.env`).
- G2. The token is never printed, logged, put in argv, passed to a child process, or written outside the panel's
  encrypted settings.
- G3. Reruns and resumes are idempotent: no duplicate tunnel, no orphan tunnel, no lost credentials after a dropped
  network reply.
- G4. Existing installs (`cert.pem` route) behave exactly as before unless a token is given.
- G5. After init, the panel can create site DNS records (`dnsMode = token`) with no `cert.pem` on the phone.

Non-goals

- Remotely managed tunnels / `--token` run scripts (R&D §4 option C).
- Deleting tunnels or DNS records from init, rotating the tunnel secret, multi-account setups.
- Creating the API token for the user (that needs a token with token-create rights: a bigger secret than we want).
- Flags for the Google OAuth client id/secret (PLAN/07 §4.3 keeps them without flags; see N12).

## 2. Decisions of this plan

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N1  | Option B of R&D §4: locally managed tunnel through the API, credentials file written by init, `config.yml` ingress unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| N2  | One token in one place: the existing panel setting `cloudflare.api_token` (encrypted with the data key, write-only in the UI). **No new `.env` variable.** `cloudflare.account_id` is saved too (account tokens verify on the account endpoint).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| N3  | Token sources, first match wins: `--cf-token <-\|path>` → env `PANEL_CF_TOKEN` → saved setting (repair/rerun, when `panel.db` + data key exist) → TTY prompt (no echo) → browser login (TTY) → exit 3.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| N4  | `--cf-token` takes only `-` (stdin, or the terminal without echo when stdin is a TTY) or a file path (mode must not be group/world readable). Any other value → exit 2 "never put the token on the command line". `--cf-token -` together with `--ssh-key -` → exit 2.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| N5  | `PANEL_CF_TOKEN` is read once at CLI start and deleted from `process.env` before any child runs; `childEnv` strips it too. `CLOUDFLARE_API_TOKEN` is **not** read: a developer shell may hold a broader wrangler/terraform token.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| N6  | Given a token, step 8 uses the API even when `cert.pem` exists; the cert route is only used without a token.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| N7  | Tunnel name rule unchanged (Q7 default `panel-<domain>`, prompt on TTY). Exists + `<id>.json` here → reuse (C19). Exists without credentials → TTY: another name **or** "recover credentials" (N8); no TTY → exit 3.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| N8  | Credentials recovery (`GET …/{id}/token` → `<id>.json`) only on a TTY, only when the tunnel's `status` is `inactive` or `down`, default No. `--yes` never answers it (new `RiskyAction` `tunnel-takeover`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| N9  | DNS: absent → create proxied CNAME `<id>.cfargotunnel.com` (comment `managed by panel-termux`); same target → ok; other target → print the real old target, then `confirmRisky("dns-overwrite")` → `PATCH` (C19 unchanged: TTY only, `--yes` does not answer).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| N10 | Resume after a lost `POST` reply: the secret is generated before the call; on "name exists" right after our own create, the token endpoint's `s` must equal our secret, then the file is written. Local write fails → `DELETE` the tunnel we just created.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| N11 | The token is saved to settings by a new step after "start" (the panel has migrated `panel.db`). A different saved token is replaced only after a TTY yes (default No); without a TTY the saved one stays and a note says so. Failure to save = warning, never a failed install.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| N12 | "Unattended" = `~/panel/.env` written before init (init only fills empty variables, PLAN/07 §4.3) + `--cf-token -` + `--yes` + `--hostname`/`--admin-email`. The docs show this recipe. No new OAuth flags.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| N13 | Doctor: `cf_cert` (error) is removed; new `cf_credentials` (error) = the `credentials-file` named by `config.yml` exists. "No way to make DNS records" is already reported by the site group (`cloudflare_token` check + `dnsMode`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| N14 | `--dry-run` may make read-only API calls (`GET` zones, tunnels, DNS records) so the plan lines are exact; never `POST/PATCH/DELETE`, never writes the credentials file or the setting.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| N15 | The panel never asks the user to choose permissions. `src/server/cloudflare/cloudflare.token-link.ts` (new, builder + test, Rule 15) has one constant `CF_TOKEN_CREATE_BASE_URL`, the prefilled user-token link without a name (same form as Coolify, R&D §8): `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22argotunnel%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22dns%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22zone%22%2C%22type%22%3A%22read%22%7D%5D&accountId=%2A&zoneId=all`, i.e. `[{"key":"argotunnel","type":"edit"},{"key":"dns","type":"edit"},{"key":"zone","type":"read"}]`. A builder `cfTokenCreateUrl(tunnelName)` appends `&name=<encodeURIComponent(tokenName)>`. `tokenName` = the tunnel name (N7 default or the TTY answer), lowercased, each run of characters outside `[a-z0-9]` → `-`, trimmed of `-`; empty → `panel-termux`. Examples: tunnel `panel-termux-poco` → `panel-termux-poco`; default tunnel `panel-example-com` → `panel-example-com`. **One token per phone (F12):** each phone has its own tunnel and token, so a lost phone's token is revoked alone. The three rows are shown on screen as Cloudflare Tunnel Write (account policy), DNS Write and Zone Read (zone policy). The tunnel key `argotunnel` is not in Cloudflare's docs; the owner's real-dashboard screenshot (TL0, 2026-11-29) confirmed the rows. A dropped key is silent, so N16 is the guard: if Cloudflare changes the key, the probe names the missing permission. |
| N16 | After the token is read (init, Settings), the panel runs a **verify + probe** before using it: `GET /accounts/{acct}/tokens/verify` (or the user form), then read-only probes: `GET /zones` (Zone Read), `GET /accounts/{acct}/cfd_tunnel?per_page=1` (Tunnel), and a DNS list on the zone (DNS). A 403 on one probe names that permission only (`Missing: Cloudflare Tunnel Write`) plus the prefilled link. Probes never write.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| N17 | No manual permission picking in any doc, prompt or error text: they say "open this link and press Create". The permission names appear only as the one-line explanation of what the link grants. `panel docs cloudflare` gets screenshots of the prefilled form later (docs worker, not code).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| N18 | Browser login stays the default for a user who does not want a token; the init text says the login link works on any device. QR code: not in 0.7.0 (Q10).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

## 3. UX

### 3.1 Flags and environment

| Input                    | Meaning                                                                                      |
| ------------------------ | -------------------------------------------------------------------------------------------- |
| `--cf-token -`           | Read the token from stdin (one line, trimmed). If stdin is a terminal: ask without echo.     |
| `--cf-token <path>`      | Read the token from a file (first line). Refused when the file mode allows group/other read. |
| `PANEL_CF_TOKEN=<token>` | Same as above for scripts. Removed from the environment right after it is read.              |
| `--skip tunnel`          | Unchanged: no tunnel, no token use, no token saved.                                          |

`panel init --help` gains one line:
`--cf-token <-|file>  Cloudflare API token for the tunnel instead of the browser login (panel docs cloudflare)`.

### 3.2 Unattended recipe (docs)

```sh
# 1. ~/panel/.env with APP_BASE_URL, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, SUPER_ADMIN_EMAILS (chmod 600)
# 2. the token in a file only you can read
chmod 600 ~/cf-token
./panel-termux init --yes --cf-token ~/cf-token && rm ~/cf-token
```

### 3.3 TTY prompt (no token given, no `cert.pem`)

```text
Cloudflare: the tunnel can be set up with an API token (no browser login needed).
  Open this link (any device), press "Create Token", then paste the token here:
    https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=…&accountId=*&zoneId=all&name=panel-termux-poco
  The link already selects the three permissions and names the token after this phone's tunnel. Use one token per
  phone; this token is for this phone only. Guide: panel docs cloudflare
Paste the token, or press Enter to log in with the browser instead (that link also works on any device):
Cloudflare API token:
(token read, 53 characters; checked: Zone Read ok, DNS Write ok, Cloudflare Tunnel Write ok)
```

A token that fails the N16 probe is not used and not saved. The message names the one missing permission and repeats
the link, e.g. `Missing: Cloudflare Tunnel Write. Open this link, press Create, paste the new token: <link>`.

The question comes in step 8's apply before its first write, like the login today. A rejected token
(401/403/inactive) is asked again on the TTY (max 3 tries), then exit 1.

### 3.4 Plan lines (step 8)

| Situation                                   | Line                                                                                                                                                                                          |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| token, no `config.yml`                      | `Creating a tunnel through the Cloudflare API (token), connecting panel.example.com`                                                                                                          |
| token, `--dry-run`, tunnel name exists here | `Reusing tunnel panel-example-com (credentials on this phone), connecting panel.example.com`                                                                                                  |
| no token, TTY, no cert                      | `Cloudflare: API token or browser login, creating a tunnel, connecting panel.example.com`                                                                                                     |
| no token, no TTY, no cert                   | warning: `Cloudflare needs an API token or a browser login; the tunnel is skipped, the other steps still run` → hint `give the token: <resume> --cf-token -  (or run <resume> in a terminal)` |
| token given, cert also present              | the token line (N6)                                                                                                                                                                           |

Step "save token" (after start): `Saving the Cloudflare token in the panel settings (used for site DNS records)`.

### 3.5 Output while running

```text
Cloudflare: token accepted, zone example.com
Tunnel panel-example-com created (a1b2c3d4); credentials: ~/.cloudflared/a1b2c3d4-….json
panel.example.com → tunnel panel-example-com (DNS record created)
```

Only the zone name, tunnel name and the first 8 characters of the id are printed. The token, the secret and the
credentials content never are.

## 4. Step flow

### 4.1 Token resolution (`init.tunnel.token.ts`, before the plan)

1. `--cf-token` / `PANEL_CF_TOKEN` (N3, N4, N5). Validate with `SETTINGS["cloudflare.api_token"].validate` (same
   regex as the UI). Bad format → exit 2 `The Cloudflare token has the wrong format (20–200 letters, digits, _ or -).`
2. Else, when `~/panel/data/panel.db` and `~/panel/data/secret` exist: `getSetting(…, "cloudflare.api_token")`.
   `KeyMismatchError` → treated as "no saved token" with a note.
3. Else null. The TTY prompt happens in apply (§3.3).

The value lives only in memory (`InitContext.cfToken`, never in `ctx.state`, never in error objects).

### 4.2 Step 8 apply with a token (`init.tunnel.api.ts`)

```text
zone   = longest suffix match of host in GET /zones            (no match → exit 1 "zone not visible to the token")
acct   = zone.account.id
name   = Q7 default / TTY prompt (unchanged)
loop:
  t = GET /accounts/{acct}/cfd_tunnel?name=<name>&is_deleted=false
  none        → secret = randomBytes(32); POST {name, config_src:"local", tunnel_secret: b64(secret)}
                 POST fails with "name exists" → re-list; token.s == secret ? ours : treat as "exists, no creds"
                 writeAtomic(<cfDir>/<id>.json, credentials, 0o400)  (fail → DELETE tunnel, exit 1)
  exists + <id>.json here   → reuse
  exists, no creds, TTY     → choose: other name (askName) | recover (N8, status inactive/down only)
  exists, no creds, no TTY  → exit 3 (two exact choices, as today, plus "or --cf-token on a TTY to recover")
DNS (only when the ingress changes, same order as today: DNS before config.yml):
  r = GET /zones/{zone}/dns_records?name.exact=<host>
  none → POST CNAME proxied ttl 1 comment MANAGED_COMMENT
  one CNAME = <id>.cfargotunnel.com → ok
  else → print "<host>: <type> <content> → tunnel <name> (<id8>)"; confirmRisky("dns-overwrite") → PATCH / exit 4 / exit 3
writeConfig / addIngress / applyService: unchanged
```

`ensureTunnel` / `routeDns` (cert route) stay for the no-token case. `detect()` adds `token: boolean` and the plan
uses it. `restartNeedsTerminal` and the "every question before the first write" rule are unchanged.

### 4.3 Save step (`init.cftoken.save.ts`, after `startStep`)

- Runs only when the token came from flag/env/prompt (not from the setting itself) and the tunnel step ran.
- Opens `panel.db` with `openDb`, reads the data key with the existing loader (never creates one), and calls
  `setSettings({ "cloudflare.api_token": token, "cloudflare.account_id": acct }, null)`. That needs one small server
  change: `actorId: string | null`. `setting.updated_by` is already nullable, and `recordAudit` already writes
  `actorKind: "system"` for a null actor. The audit row is `settings.update` with `meta { reset: false }` (never the
  value) as today.
- A different token is already saved → N11. Same token → nothing to do.
- Upgrade mode: report only (C23).

## 5. Error messages (English; Indonesian through `tr()`)

| Case                                                                | Exit        | Message → hint                                                                                                                                                         |
| ------------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--cf-token abc…` (not `-`, not a file)                             | 2           | `--cf-token takes - (stdin) or a file path; never put the token on the command line.` → `see: panel init --help`                                                       |
| file readable by others                                             | 2           | `<path> can be read by other users; run chmod 600 <path> first.`                                                                                                       |
| `--cf-token -` with `--ssh-key -`                                   | 2           | `--cf-token - and --ssh-key - both read stdin; give one of them as a file.`                                                                                            |
| token rejected (401/403 on the first call, e.g. expired or revoked) | 1           | `Cloudflare rejected the token (<code>).` → `check the token and its permissions (panel docs cloudflare), then <resume> --cf-token -`                                  |
| no zone matches the host                                            | 1           | `The token cannot see a Cloudflare zone for panel.example.com (needs Zone Read on that domain).` → same hint                                                           |
| tunnel list/create forbidden                                        | 1           | `The token may not manage tunnels (needs Cloudflare Tunnel Write, or Cloudflare One Connector: cloudflared Write).` → same hint                                        |
| DNS write forbidden                                                 | 1           | `The token may not change DNS of example.com (needs DNS Write).` → same hint; the tunnel and credentials stay, so the rerun continues at DNS                           |
| network / timeout / 5xx after the retry                             | 1           | `Could not reach the Cloudflare API (<operation>).` → `check the internet, then <resume>`                                                                              |
| credentials file cannot be written                                  | 1           | `Could not write <path> (<errno>); the new tunnel was deleted again.`                                                                                                  |
| tunnel exists, no credentials, no TTY                               | 3           | `Tunnel <name> already exists in the Cloudflare account, but its credentials are not on this phone.` → `choose another name or recover it: run <resume> in a terminal` |
| recover refused (tunnel healthy/degraded)                           | —           | (TTY line) `Tunnel <name> is running somewhere else right now; recovering it here would split its traffic. Choose another name.`                                       |
| DNS move without TTY                                                | 3           | as today, with the real old target in the mapping line, and the manual step `in the Cloudflare dashboard: DNS → <host> → set target <id>.cfargotunnel.com`             |
| token not saved to settings (DB/key problem)                        | 0 + warning | `The tunnel is ready, but the token was not saved in the panel (<reason>).` → `save it in Administration → Settings → Cloudflare so new sites get DNS records`         |

Every message built from an API error goes through `redact(msg, token)`. `CloudflareApiError` already leaves the token
out.

## 6. Security checklist (Rule 7)

- No token in argv, logs, `ctx.state.changed`, error text, the init log, or `--json` output; the length only.
- `PANEL_CF_TOKEN` deleted after read; `childEnv` strips it (test).
- Token file mode checked; `<id>.json` written 0400 in a 700 `~/.cloudflared`; never backed up (`backup.items.ts`
  already skips it).
- `--yes` answers neither `dns-overwrite` nor `tunnel-takeover`.
- `docs/cli/cloudflare.md` "Secrets" section: the token is a key like `cert.pem`. Revoke it in the dashboard if it
  leaks; the tunnel keeps running.

## 7. Doctor

| Key              | Change                                                                                                                                                                                                      |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cf_cert`        | **removed** (a token install has no `cert.pem` and is healthy). CHANGELOG notes the `--json` key change.                                                                                                    |
| `cf_credentials` | **new, error**: `credentials-file` of `config.yml` exists and is a file → `Tunnel credentials (~/.cloudflared/<id>.json)`; missing → `The tunnel cannot start: <path> is missing` + `panel docs cloudflare` |
| site group       | unchanged: `cloudflare_token` warning and `dnsMode` already say when new sites need manual DNS.                                                                                                             |

## 8. Web UI touchpoints

- Settings → Cloudflare → token help (`en.settings.ts` / `id.settings.ts`): one button/link "Create the token in
  Cloudflare" (the N15 prefilled link, name filled with this phone's tunnel, opens in a new tab) and, after saving, the N16 check result: ok, or the one
  missing permission with the fix link. No list of permissions to pick, no other new controls.
- **Guide (`panel docs cloudflare`, README, `docs/cli/cloudflare.md`):** one token per phone, created from the N15 link.
  Use the labels the dashboard shows: open the link; check that **Account policy** is `Cloudflare Tunnel Write` and
  **Zone policy** is `DNS Write` and `Zone Read` (all preselected; do not change them). Optional hardening: set an
  expiration (7 days for a lab, otherwise the user's choice; after expiry the panel cannot change DNS until a new
  token is saved, and the tunnel keeps running), and click the pencil icon on the Zone policy to restrict it to the
  panel's zone. Press Create, paste the token. To revoke: delete that one token; other phones keep theirs.
  The guide text is English (Rule 24) and ships with the docs change, not with this plan.
- Audit list: `settings.update` with a system actor already renders. Check the label ("System") in a test.
- Nothing else. The Setup `cloudflare_token` check already turns ok once init saved the token.

## 9. Code plan (files, owners)

| File                                                                     | Change                                                                                                                      | Size after |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `src/server/cloudflare/cloudflare.zones.ts`                              | **new**: `listZones(cf)` + `zoneFor(zones, host)` moved out of `dns.provider.ts` (zone now carries `accountId`)             | ~60        |
| `src/server/cloudflare/dns.provider.ts`                                  | uses `cloudflare.zones.ts` (no behaviour change)                                                                            | ~160       |
| `src/server/cloudflare/tunnel.api.ts`                                    | **new**: `findTunnel`, `createLocalTunnel`, `tunnelToken`, `deleteTunnel`, `credentialsJson(acct, id, secret)`              | ~120       |
| `src/server/settings.service.ts`                                         | `setSettings`/`setSetting` accept `actorId: string \| null`                                                                 | +3         |
| `src/cli/init.tunnel.token.ts`                                           | **new**: token sources N3–N5, file-mode check, prompt, `redact`                                                             | ~120       |
| `src/cli/init.tunnel.api.ts`                                             | **new**: §4.2 (tunnel + DNS through the API)                                                                                | ~200       |
| `src/cli/init.tunnel.ts`                                                 | detect `token`, plan lines, apply branches to `init.tunnel.api.ts`                                                          | ~250       |
| `src/cli/init.cftoken.save.ts`                                           | **new**: §4.3 step                                                                                                          | ~80        |
| `src/cli/init.command.ts`, `init.types.ts`, `cli.help.ts`, `cli.host.ts` | `--cf-token` flag, `RiskyAction "tunnel-takeover"`, `INIT_STEPS` + save step, help line, `childEnv` strips `PANEL_CF_TOKEN` | small      |
| `src/cli/doctor.checks.panel.ts`, `doctor.probe.ts`                      | N13                                                                                                                         | small      |
| `src/cli/cli.host.fake*.ts`                                              | fake scenario `fresh-token`: the fake host points the CF base URL at an in-process fake API                                 | small      |

The CF API base URL stays `CF_API_BASE`. Tests inject `baseUrl` (existing `CfClientOptions`). The fake CLI scenario
sets it only under `PANEL_CLI_FAKE`, never from a production env variable (Rule 15, like C12's fake gate).

## 10. Tests

All with `bun test`, no Docker (C16), no real Cloudflare.

- **Fake Cloudflare API** `tests/cloudflare.fake-api.ts` (test-only, `Bun.serve` on port 0, pattern of
  `tests/cloudflare.dns.test.ts`): in-memory zones (with `account.id`), tunnels (name, id, secret, status), DNS
  records. Switches: reject token (401 code 1000), forbid tunnel/DNS (403), drop the first `POST` reply after
  storing it, 5xx once, name conflict.
- `tests/cloudflare.tunnel.api.test.ts`: create body (`config_src: "local"`, secret decodes to 32 bytes), Bearer
  header, list filter `is_deleted=false`, token decode → credentials, error mapping.
- `tests/cli.init.tunnel.token.test.ts`:
  - source precedence (flag > env > setting > prompt > browser), env deleted + absent from `childEnv`;
  - `--cf-token abc` exit 2, world-readable file exit 2, `-` + `--ssh-key -` exit 2;
  - fresh: credentials JSON shape and mode 0400, `config.yml`, ingress, run script by UUID, **no** `cloudflared
    tunnel login/list/create/route` call in the fake host's exec log;
  - reuse with local credentials; exists without credentials: no-TTY exit 3, TTY other name, TTY recover on
    `inactive`, recover refused on `healthy`, `--yes` does not answer;
  - DNS: absent → created; same target → no write; other target: TTY yes → PATCH, no → exit 4, no TTY → exit 3 with
    the real old target in the output;
  - lost `POST` reply → rerun writes credentials, one tunnel in the fake; write failure → tunnel deleted;
  - `--dry-run`: only `GET` requests reach the fake, nothing written;
  - the token string never appears in stdout/stderr/`ctx.state` (scan every captured buffer).
- `tests/cli.init.cftoken.save.test.ts`: temp `panel.db` migrated, value stored encrypted, audit `settings.update`
  with system actor and no value, different saved token kept without a TTY, `KeyMismatchError` → warning, exit 0.
- Doctor tests: `cf_credentials` ok/missing; no `cf_cert` key.
- `scripts/cli.test.sh`: compiled binary, `PANEL_CLI_FAKE=fresh-token`, `printf … | panel init --yes --cf-token -`
  exits 0. A second run is a no-op (idempotent).
- Existing guards: `tests/cli.no-indonesian.test.ts` covers the new English strings; `bun run typecheck`, lint.

## 11. Lab on POCO (experimental phone, owner 2026-11-27: safe to test/wipe)

The owner creates the lab tokens in the dashboard (TL1's from the TL0 link, the permission-matrix tokens of TL2 by hand because they are deliberately wrong) and puts each in a file on the phone (`~/lab/cf-token-*`, chmod
600). Workers never see the values. Lab tunnels are named `lab-tl*`. Hostnames are `lab-tl*.<zone>`. Never touch the
tunnels `poco`, `makuro-studio`, `wibudev`.

| Lab | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Pass                                                                                                                            |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| TL0 | **Confirmed in the real dashboard, 2026-11-29 (owner screenshot).** The N15 link pre-fills Account policy: Include All accounts, Cloudflare Tunnel Write; Zone policy: Include All zones, DNS Write and Zone Read. The dashboard uses "Policies" and "Write" (not "Edit"); user-facing text uses these labels. Not in the screenshot, checked in TL1: the `name` pre-fill.                                                                                                                                                                                                                                   | screenshot confirmed; N15 pinned (base URL + name builder); `name` pre-fill checked in TL1                                      |
| TL1 | Before any code, **with a token created from the N15 link** (this also tests the user experience: no manual choice needed). Owner checks the real form: the three rows Cloudflare Tunnel Write, DNS Write and Zone Read preselected, and the name field filled with this phone's tunnel name (`lab-tl1` → `lab-tl1`). In an empty `HOME=~/lab/tl1` (no `cert.pem`), create a local tunnel with `curl` (secret from `head -c 32 /dev/urandom \| base64`), write `<id>.json`, `config.yml` with `hostname: lab-tl1.<zone>` → `service: hello_world`, CNAME via API, `cloudflared tunnel --config … run <uuid>` | form shows the three preselected rows and the name; `curl https://lab-tl1.<zone>` 200; cloudflared log has no origin-cert error |
| TL2 | Permission matrix with `--dry-run` + a real run: full token; no Cloudflare Tunnel Write; no DNS Write; no Zone Read; account token (`cfat_`); expired token                                                                                                                                                                                                                                                                                                                                                                                                                                                  | each case gives the §5 message, nothing written on failure                                                                      |
| TL3 | Wiped POCO, unattended recipe §3.2 over `ssh poco` without `-t`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | exit 0, doctor all ok, `panel_public` ok, Settings shows the token set                                                          |
| TL4 | Airplane mode toggled right after the create call (or kill init during it), then rerun                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | one tunnel in the account, credentials match, rerun exit 0                                                                      |
| TL5 | Delete `<id>.json` with cloudflared stopped → rerun on a TTY → recover; repeat with cloudflared running elsewhere (status healthy)                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | recover offered only when inactive/down                                                                                         |
| TL6 | Reboot the phone                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | tunnel up without `cert.pem` within ~1 min of unlock                                                                            |
| TL7 | Create a site in the panel                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `dnsMode = token`, record created with the managed comment                                                                      |

Cleanup after each lab: delete the lab DNS records and tunnels (dashboard or API), remove `~/lab`. The owner revokes
the lab tokens at the end.

## 12. Rollout

- Branch `feature/init-tunnel-token` from main. Release **0.7.0** (new feature, minor). The browser route keeps working
  unchanged, so nothing breaks. The doctor `--json` key change (`cf_cert` → `cf_credentials`) is listed under Changed.
- Waves (orchestrator mode, unique worker names, exclusive files):
  - **W1 (parallel):** `wkr-cf-api-01` (`cloudflare.zones.ts`, `tunnel.api.ts`, `dns.provider.ts`, fake API,
    their tests); `wkr-cf-token-02` (`init.tunnel.token.ts`, `init.command.ts`, `cli.help.ts`, `cli.host.ts`
    `childEnv`, token tests); `wkr-cf-doctor-03` (doctor files + tests).
  - **W2:** `wkr-cf-init-04` (`init.tunnel.ts`, `init.tunnel.api.ts`, `init.cftoken.save.ts`, `init.types.ts`,
    `settings.service.ts`, fake host scenario, init tests, `cli.test.sh`).
  - **W3:** lab TL0 then TL1 **before W2 starts** (TL1 gates N1, TL0 gates N15; `cloudflare.token-link.ts` is added to `wkr-cf-api-01` after TL0). TL2–TL7 after W2 on a dev build (`rsync --partial` + `ssh poco`,
    C28). Then `wkr-cf-docs-05`: `docs/cli/cloudflare.md` + `docs/cli/id/cloudflare.md` (token route first,
    browser second, permission list, unattended recipe, secrets), README install section (limited update, Rule 16),
    settings help copy en/id, CHANGELOG 0.7.0, version bump.
- W-token-check (in W2, `wkr-cf-init-04`): the N16 verify + probe in `src/server/cloudflare/token.check.ts` (~100 lines) with tests against the fake API (one 403 per probe names the right permission).
- Gates: tests, typecheck, lint, build, `bundle:check`; TL1–TL7 pass; pre-deploy checklist (Rule 6) before the tag.

## 13. Risks

See R&D §5. The main ones for this plan:

- TL1 fails on Termux (e.g. cloudflared wants an origin cert anyway) → stop, back to the research. The source says it
  does not (R&D §2.3).
- A token with too much scope is saved in the panel. Mitigation: exact template in the docs and the prompt, and a
  warning line when the token sees more than 1 zone. Still less than `cert.pem` (R&D §3).
- The audit FK on `updatedBy`. Covered by the null-actor change (§4.3); a test pins it.

## 14. Open questions for the owner (with recommendations)

| #   | Question                                                                                                                                                                                                                                                                   | Recommendation                                                                                                                                                                                                                   | Decision (owner, 2026-11-29)                                                                                               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Q1  | Save the token in the panel settings after init (N2, N11), or use it only during init and throw it away?                                                                                                                                                                   | **Save it.** Without it and without `cert.pem`, new sites need hand-made DNS records (R&D §2.1).                                                                                                                                 | **Yes**, save it in the panel setting after init.                                                                          |
| Q2  | Allow reading a secret from stdin/file (`--cf-token -`/`<file>`)? Today the CLI never reads secrets from a pipe (`cli.prompt.ts`).                                                                                                                                         | **Yes** for this one flag: needed for `--yes` without a terminal; same pattern as `docker login --password-stdin`. Argv stays refused.                                                                                           | **Yes**, stdin/file only for `--cf-token`; argv stays refused.                                                             |
| Q3  | Also support the env variable `PANEL_CF_TOKEN`?                                                                                                                                                                                                                            | **Yes**, read once and deleted (N5). Or drop it if you prefer one way (file/stdin only).                                                                                                                                         | **Yes**, support the env variable, read once and deleted.                                                                  |
| Q4  | When both a token and `cert.pem` exist, use the token (N6)?                                                                                                                                                                                                                | **Yes**: one route when a token is given; it can also show the real old DNS target before a move.                                                                                                                                | **Yes**, the token wins when a token and `cert.pem` both exist.                                                            |
| Q5  | On a TTY without a token, offer the token prompt first (Enter = browser login), as in §3.3?                                                                                                                                                                                | **Yes**: the token route is the one that also works later without a terminal.                                                                                                                                                    | **Yes**, token prompt first on a TTY (Enter = browser login).                                                              |
| Q6  | Offer "recover credentials" of an existing tunnel (N8, TTY only, only when it is not running)?                                                                                                                                                                             | **Yes**: it fixes "credentials lost after a wipe" without a new tunnel name. It never runs with `--yes`.                                                                                                                         | **Yes**, recover credentials on a TTY only, tunnel not running, never with `--yes`.                                        |
| Q7  | Which token type should the docs recommend: account API token (`cfat_`, survives a member leaving) or user token?                                                                                                                                                          | **Account API token**; user tokens also work.                                                                                                                                                                                    | **Yes**, account API token recommended in the docs; user tokens also work.                                                 |
| Q8  | Accept that the saved token keeps Tunnel Edit (the panel itself only needs Zone Read + DNS Edit), or ask for two tokens?                                                                                                                                                   | **Accept one token**: it is narrower than the `cert.pem` we keep today. Two tokens double the setup for little gain.                                                                                                             | **Yes**, one token with Tunnel Edit + DNS Edit + Zone Read.                                                                |
| Q9  | Lab tokens: will you create them (full, no Tunnel, no DNS, no Zone Read, account token) and put them on POCO as files for TL1–TL7?                                                                                                                                         | Needed before W2; TL1 runs first.                                                                                                                                                                                                | **Yes**, the owner creates the lab tokens and places them on POCO as files for TL1–TL7; TL1 first.                         |
| Q10 | QR code of the login/token link in the terminal? Needs a QR encoder. `package.json` has none. The links are long (~400 characters), so the QR is large (version 14+, 73 modules) and hard to scan from a terminal; writing our own encoder is far over 20 lines (Rule 10). | **Not in 0.7.0.** Keep "the link works on any device, copy it to your laptop". Revisit if testers ask. If you want it: add a small maintained package (needs a licence and maintenance check first), not a hand-written encoder. | **Yes**, not in 0.7.0: the hint "the link can be opened on any device" is enough; no QR code. Revisit only if testers ask. |
| Q11 | OAuth (Cloudflare self-managed OAuth client, PKCE) as a third way to get a token: separate R&D item after 0.7.0?                                                                                                                                                           | **Yes, separate item**: needs an OAuth client registration owned by the project and a localhost/redirect story on a phone; not needed once the prefilled link works.                                                             | **Yes**, separate R&D item after 0.7.0 (not in 0.7.0).                                                                     |
