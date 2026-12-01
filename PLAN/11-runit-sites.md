# PLAN 11: sites under runit, pm2 removed (revision 2)

By `wkr-runit-plan-01`, 2026-12-01. I read code and lab files only: nothing was run and the phone was not touched. Paths are relative to the repo. `lab/` = the scratchpad lab folder.

## Summary

1. Each site becomes a runit service `$SVDIR/site-<name>`. pm2, the ecosystem patcher and the node dependency are deleted in one release.
2. There is no production (owner), so there is no dual backend, conversion job, importer, "back to pm2" button or wire-code compatibility.
3. `~/sites/apps.json` stays the one list. Service folders are generated from it. No DB migration, no new dependency.
4. Today's `Pm2Adapter` is renamed `AppsAdapter` and gets a runit implementation. Deploy, health, adopt and monitor keep their logic.
5. Guard: no `site-*` starts while `$SVDIR/pm2` exists without `down`. The generated `run`, the adapter, boot and init all enforce it.
6. POCO's two apps move once, with a script that has backup, verification and rollback (§6).
7. **A stranger upgrading from ≤ 0.6.x:** `panel init` sees pm2, stops before any change with exit 3 and instructions, and their sites and old panel keep running.
8. The lab stopped early. The `run` design (process group + pid/start-time orphan check) has **never run successfully**. Gates L1–L12 come before any code that depends on them.
9. Android SIGKILLed runsvdir **and** runsv. The design assumes any of them can die, at any time, alone or together.
10. Order: after `feature/require-child-process-setting` (mandatory Android setting). server-termux must be changed before POCO moves.

## 1. Cause

- **Reported incident:** runit said `pm2: run`, but that pm2-runtime had attached to another daemon's `rpc.sock` and supervised nothing. Both panel guards still passed (`pm2.termux.ts:124-126`, `system.select.ts:18-22`). Runit per site removes the shared daemon and the socket.
- **Second cause, separate:** something SIGKILLs runsvdir, runsv and sshd in waves (`lab/runit-lab.md`, Incident). Android phantom-process trimming is the candidate, **unproven**: wave 3 happened at 29 processes. Runit does not prevent it. The mandatory setting check, per-site orphan recovery and the watchdog (§7) address it.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | `apps.json` is the source of truth, mode 600. Entry: `name cwd script args[] env{}`. `interpreter:"none"` and `exp_backoff_restart_delay` are accepted and ignored. **Any other key or type makes the file invalid and names the key**, so nothing is dropped silently |
| D2 | `<site>/run` stays as it is, rewritten on each deploy (`run.script.ts:19-40`). The service `run` execs it, so deploy never edits a service |
| D3 | Panel Stop writes `down`, Start removes it: a stopped site stays stopped after a reboot |
| D4 | One combined log per site. The stdout/stderr toggle goes |
| D5 | Codes and types are renamed freely (`apps_unavailable`, `app_failed`, `system.apps`). Old job rows fall back to the generic text |
| D6 | The `site-` prefix is reserved. A `site-*` folder without our header line is never written, started or deleted |
| D7 | The panel deletes no pm2 file, package or service on a phone. `rm` of pm2 leftovers is a documented manual step after the soak |

Supersedes B14, B18, B24, B25, C1, C3, C4, C8 (pm2 parts), PLAN/03 D30 and PLAN/06 F1, F3, F4, F10, F11.

## 3. Service design

### 3.1 Layout and atomic install

`$SVDIR/site-<name>/` (700): `run`, `finish`, `reap`, `log/run` (all 700, generated), `down`, `proc` ("pid starttime"), `exits`, `backoff`. Logs: `$PREFIX/var/log/sv/site-<name>/`, svlogd `config` `s1000000 n10`, so the existing reader works (`runit.termux.ts:229-231`).

Extract the body of `installServiceDir` (`init.runit.ts:85-101`) into `src/server/system/service.dir.ts`, used by the CLI too:

1. Build `.site-<name>.new` **with `down`**, fsync, rename to `site-<name>`, fsync `$SVDIR`.
2. Wait until `runsvAlive` (≤ 15 s; runsvdir rescans about every 5 s).
3. Pass the pm2 guard, remove `down`, `sv up`.

Update = `writeAtomic` only when bytes differ. Remove = `down`, force-stop, `sv exit`, rename to a dot name, delete. Leftover `.site-*` folders are cleaned at boot.

### 3.2 Quoting and secrecy

- `sq()` = `"'" + s.replaceAll("'", "'\\''") + "'"` is the only way a value enters a script. NUL is rejected. Env keys match `ENV_KEY_RE` (`site.types.ts:17`).
- No value is interpolated into a comment or unquoted.
- The argv goes through `resolveArgv` (`termux.exec.ts:43-52`), because Android has no `/usr/bin/env`.
- App names must match `SITE_NAME_RE`. Others are invalid entries, with no slug logic.
- Entry env lives only in `apps.json` (600) and `run` (700 in a 700 folder). Never in logs, audit, job input, API or error text. Panel sites keep using `.env`.

### 3.3 Templates

`run` (`<...>` = `sq()` output, P = prefix):

```sh
#!P/bin/sh
# panel-termux:site v1 (generated from apps.json, do not edit)
exec 2>&1
if [ -d <svdir/pm2> ] && [ ! -e <svdir/pm2/down> ]; then
  echo "panel: pm2 is still installed here, refusing to start a second copy"; exit 1
fi
export HOME=<home> PATH=<P/bin>
P/bin/sh ./reap <cwd> || exit 1
read -r s < /proc/$$/stat; s=${s##*) }; set -- $s; shift 19
echo "$$ $1" > proc.new && mv proc.new proc
cd <cwd> || exit 1
export KEY=<value>
exec P/bin/chpst -P <argv...>      # gate L3: setsid if chpst cannot be made to work
```

`finish` = the lab's polling version (`lab/runit-lab.md`, "finish": 1 2 4 8 16 30 s, reset after a run over 60 s, gives up its wait on `want down`), plus, before its `$2 = 15` line: run `reap` so children of a dead leader go too, and increment `exits`. A static `sleep` is **not** allowed here: it made `sv down` time out after 10.5 s (L4).

`reap` = the lab's `killown.sh`. Kill-target rules, all required:

- Only the pid in our own `proc` file, and only with the same start time. A recycled pid → exit without killing.
- `kill -- -pid` only when that process is its own group leader (`pgrp == pid`). Lab services inherited runsvdir's group (pgid 7209 in `lab/t6.out`), so killing by inherited group would hit runsvdir.
- With the leader gone: only members of that group whose cwd is the site folder.
- TERM, up to 5 s, then KILL. A survivor → exit 1, so a second copy never starts.
- No fork-heavy `/proc` loops. The lab suspects its own fork load contributed to wave 2.

`log/run`: `exec svlogd -tt <log dir>` with an absolute path. It must not rely on `LOGDIR`, which a non-login start lacks.

### 3.4 Lab results as gates

| # | Question | Result | Gate |
|---|---|---|---|
| L1 | Orphan app after `kill -9 runsv` is reaped and the site returns | **PARTIAL.** Old cwd+ppid version worked: `t2` (normal app), `t3c` (TERM-ignoring app, after one failure in `t3b`). The pid+start-time version in §3.3 is **UNTESTED**. `t1` "32 ms" is a false positive | Must pass before W2 |
| L2 | Orphan svlogd releases its lock | **PARTIAL.** In `t2` the old svlogd was gone and a new one ran. Evidence in `t6` is void | Must pass |
| L3 | `chpst -P` own group, grun keeps the pid | **FAILED / UNKNOWN.** chpst exists, but every start died with `unable to run: ./app.sh: file does not exist`. Cause not found. grun untested | Must pass with chpst or setsid |
| L4 | Back-off in `finish` | **PASS for polling** (`t3b`: 1.5 2.5 4.6 8.8 s; `sv down` in back-off 1.3 s, rc 0). **FAIL for static sleep** (10.5 s timeout). Fixed 5 s finish untested and dropped | Done; re-run with `reap` added |
| L5 | Group kill syntax | **PASS** for dash `kill -s TERM -- -PID` and `P/bin/kill`, on a group made by `setsid`, not by chpst | Re-run with L3 |
| L6 | Parking `$SVDIR/pm2` ends its runsv | **UNTESTED** | §6 does not depend on it |
| L7 | `force-stop` kills; status byte 17 | **PASS** both (`u`/`d`). **But force-stop returns rc 111 after a successful kill** | Adapter judges by state (§4) |
| L8 | App blocked on a log pipe without reader | **UNTESTED** | Must be measured |
| L9 | Watchdog branches (orphans, postgres) | **UNTESTED**: `tests4`/`tests5` never ran. It was only used as a runsvdir starter | §7 |
| L10 | runsvdir killed, runsv alive | **PARTIAL.** New runsvdir kept the old runsv and app pid (`t2` T5). Duplicate attempts cost 3 ticks per 20 s (`t3c` T9). **"runsv survives" must not be relied on**: they were SIGKILLed too | Design treats both as mortal |
| L11 | Crash loop without `finish` | 8 starts in 10 s (`t3` T6) | `finish` is mandatory |
| L12 | Whole-tree kill and recovery with the Android setting on | **UNTESTED.** Services recovered 08:10, about 40 processes, 20 min soak running (coordinator) | Soak result before POCO moves |

Lab reruns use an isolated SVDIR, fewer forks, one test at a time, only after the soak passed.

## 4. Operations mapping

| Operation | runit |
|---|---|
| list / procs | `supervise(name)` per `apps.json` entry: file reads, no spawn |
| start | guard, remove `down`, `exits`=0, `sv -w 10 start` |
| stop | write `down`, `sv -w 10 force-stop` |
| restart | guard, remove `down`, `sv -w 10 force-restart`, `exits`=0 |
| `load(name)` (was `startFromEcosystem`) | write/refresh the service, start |
| remove | §3.1 |
| log | `site-<name>/current`; `stream` parameter removed |
| pid, uptime | existing `supervise/` readers |
| memory | `VmRSS` of `/proc/<pid>/status`; CPU null as today |
| restarts | `exits` |

- `runit.termux.ts:167` throws on any non-zero `sv`. For force-stop and force-restart, re-read the state and throw only when it is wrong (L7). `SuperviseState` gains `wantUp` from byte 17.
- Status: `run` → online; `finish` or down + want up → launching; down + want down → stopped; runsv gone → unknown + existing `service_unsupervised`; no folder → not_deployed. `errored` is dropped: `app_crash_loop` is the signal.
- Control on an unsupervised site is a 409. It never pretends to have worked.
- `waitHealthy` is unchanged (`health.check.ts:45-114`). A counter that drops is already a reset (`monitor.state.ts:39`).
- `site-*` is filtered from Services (`monitor.service.ts:107-113`). `controlService`/`serviceLog` answer 404 for it.
- **Hung detection:** the tick adds one local HTTP probe per site (its path, 5 s, Host). No answer on 3 ticks, while `online` and answered before with this pid → problem `site_hung` and one audited restart, at most one per 30 min, never during a job. 5xx does not count. Constants, in memory.

## 5. Flows

- **Create, redeploy, rollback, env, cleanup:** same steps; `restartApp` (`deploy.restart.ts:34-53`) calls `load`. After an undone first deploy the service is removed.
- **Delete:** unchanged order. An adopted site keeps its service and entry (`site.delete.job.ts:54`).
- **Adopt / discover:** candidates = `apps.json` entries without a site row. `candidateOf` is unchanged.
- **Other hand-written apps:** a runit service of your own outside `site-*`, shown under Services. Editing `ecosystem.config.js` does nothing.
- **Boot reconcile:** after the guard, an entry whose files exist but has no service is installed and started (covers a restore on a new phone). Folders without an entry are reported only.
- **Broken apps.json:** services keep running. The rebuild (`apps.rebuild.ts`) knows managed sites only, so it must offer `apps.json.bak` first when that parses. Otherwise adopted entries would be lost.

## 6. Moving POCO once

`scripts/move-pm2-to-runit.sh`, run over ssh by the coordinator, plus a short runbook in `docs/move-from-pm2.md`. No UI, no panel code. Apps: `makuro-solusi` (grun) and `adminneo` (php -S). Both ecosystem entries use only `args cwd exp_backoff_restart_delay interpreter name script`, no env (`03-pm2-lab-results.md:397-401`).

Preconditions: soak passed, Android setting on, server-termux merged, gates closed, every service supervised, no site job or backup running, physical access to the phone.

1. **Backup** to the phone and to `/Users/bip/panel-termux-backups/`: the panel's own backup, plus `~/sites` files except binaries, `~/.pm2/*.json`, `$SVDIR/pm2`, `panel.db` (SQLite backup), `~/panel/panel`. Read the copy back before continuing.
2. **Prepare** `apps.json.new` with `umask 077`, from the ecosystem, straight to a file. Values are never printed. The script **aborts** on any key outside D1 (cluster, cron, watch, ...), a quoted `args` string, or a duplicate name or port.
3. **Stop pm2:** `touch pm2/down`, `sv -w 10 force-stop pm2`. If `rpc.sock` still accepts: `pm2 kill`. Then verify: socket dead, no process whose cmdline is pm2 for this `PM2_HOME`, ports 3005 and 3006 free. A leftover app is signalled only if its pid + start time were recorded in this step. Anything else → stop and roll back.
4. Install `apps.json` (old one kept), then `rsync` the new binary and `init --yes`. The guard now passes. The panel restarts and the boot reconcile creates and starts both services.
5. **Verify:** both `run` with a stable pid for 30 s, HTTP ok locally and on the public domain, parent is runsv, exactly one process per port. Then one reboot, and verify again.
6. Soak 24 h. Only then remove the pm2 service and packages by hand.

**Rollback** (same script, `rollback` argument, works after a half-done step 3–5): write `down` on every `site-*` and force-stop them → verify ports free → restore `apps.json` → `panel rollback` (no schema change, no `--db`) → `rm pm2/down`, `sv up pm2` → verify. Both directions close the old side and verify it before opening the new one. A power cut in between starts at most one side: pm2 has `down`, or the `run` guard refuses.

**Strangers on ≤ 0.6.x:** init adds a plan line with `blocks: true` when `$SVDIR/pm2` lacks `down`, or `~/.pm2/rpc.sock` accepts. The existing mechanism then exits 3 before the first write (`init.command.ts:246-252`), in fresh, repair and upgrade mode. Text: "This phone still runs its sites with pm2. This version replaces pm2. Nothing was changed; your sites keep running. Steps: panel docs pm2". A binary copied by hand boots, starts no site, and shows problem `pm2_present`. An old panel under pm2 is never upgraded silently.

## 7. Android limits and watchdog

**Setting:** `getprop persist.sys.fflag.override.settings_enable_monitor_phantom_procs` = `false` means the restriction is disabled. The other branch makes this a mandatory UI check with problem, doctor and init rows. This plan adds **no** process-count estimate and only reuses that check: it is a precondition of §6 and of moving any site. Cost for information: 2 extra processes per site (about 0.1 MB PSS in `lab/baseline.txt`), minus pm2-runtime and logrotate (about 28 MB PSS each).

**Watchdog: still needed**, and not finished. Two findings about the lab script:

- As written it refuses to start runsvdir when a non-site orphan exists. In the real incident panel, cloudflared, postgres and sshd were all orphans, so it would have done nothing.
- A plain start instead gives port loops for panel and postgres and a **second cloudflared connector** (`lab/runit-lab.md`, Rollback).

Safe handling (**design only, untested, gate L9**), under `flock`, only when no runsvdir for this SVDIR is alive:

| Orphan (runsv dead, process proven by pid, start time and cmdline) | Action |
|---|---|
| `site-*` | None: its `run` reaps |
| `panel`, `cloudflared` | Their `run` gets the same `proc` + `reap` lines. The watchdog does nothing |
| `postgres` | `pg_ctl stop -m fast` only if line 1 of `postmaster.pid` is that pid. **Never KILL.** Failure → do not start runsvdir, log, alert |
| `sshd` | **Never touched** (the way in). Its new runsv loops until the next reboot while the old listener keeps serving |
| pm2 or anything unknown | Do not start runsvdir, log |
| service with `down` | Skipped |

- Runs from `termux-job-scheduler` every 15 min (installed by `init.boot.ts`, replacing server-termux's `ensure-services`, which starts runsvdir blindly).
- It writes a last-run stamp. The panel shows "last supervisor repair", and a repair is a problem notice, so kills are not hidden.
- It ships in this release only if L9 passes. Otherwise the 0.6.3 reboot advice stays (`doctor.checks.services.ts:26-30`) and runsvdir death remains unrepaired.

## 8. What happens to each pm2 touchpoint

| Area | Change |
|---|---|
| `pm2.termux.ts`, `pm2.fake.ts`, `ecosystem.{patch,probe,template}.ts`, `runscript.patch.ts`, `deploy/pm2/*`, `init.pm2.ts`, `tests/ecosystem.*`, `runscript.patch`, `cli.init.pm2`, their fixtures | **Deleted** (`toApp`, `portFromArgs` move to `app.port.ts`/`apps.runit.ts`) |
| `system.types.ts`, `system.select.ts`, `system.fake.ts`, `fake.integration.ts` | `AppsAdapter`, runit backend, fake `site-*` |
| `fix.plan.ts`, `fix.planners.ts`, `integration.fix.ts`, `fix.backup.ts` | Keep `sites_dir_create` and `apps_json_rebuild`; delete the other two fixes and the checked pm2 restart |
| `integration.service.ts` | Drop `ecosystem_*`, `snippet_current`, `pm2_*`; add `supervisor` (runsvdir alive, no pm2, plus the Android check from the other branch) |
| `apps.file.ts`, `run.script.ts`, `apps.rebuild.ts`, `deploy/*`, `site.*`, `adopt.*`, `job.runner.ts` | Rename, strict codec, `load` |
| monitor, panel service, routes, settings, backup text | §4; `POST /integration/pm2/restart` deleted; `pm2` leaves locked/protected/boot sets |
| CLI | `init.sites.ts` (make `~/sites`, `apps.json` `[]`, pm2 block); packages drop `nodejs-lts` and pm2; doctor drops node/pm2 rows, adds `pm2_present` and `sites_supervised`. `.pm2` stays a user-data marker (`init.mode.ts:50`), or an old phone looks new and gets `pkg upgrade` |
| Web, i18n (en + id), scripts, README ×2, `docs/*`, CHANGELOG, DECISIONS | pm2 wording removed, new `panel docs pm2` topic |
| server-termux (own PR, **before** POCO moves) | Drop pm2 and nodejs steps (`install.sh:42,59-72,95,105`), `files/sv/pm2`, `files/sites/ecosystem.config.js`, `ensure-services` start logic, docs. Today a repair rerun starts pm2 again; the guard stops new site starts, but not sites already running |

**Breaking changes:** no pm2 (`pm2 ls/logs`), no ecosystem file, no cluster/cron/watch, stop signal TERM instead of INT, logs under `$PREFIX/var/log/sv/site-*`, Stop survives a reboot, `pm_id`/`NODE_APP_INSTANCE` unset, API and codes renamed, upgrade from pm2 phones needs manual steps.

## 9. Tests

- Generated scripts run with a real `sh`: injection corpus (quotes, `$()`, backticks, newline, `;`, leading `-`, UTF-8) in cwd, args and env arrives byte-identical. Bad keys and NUL rejected.
- `reap`: recycled pid, wrong start time, inherited group, leader gone, TERM-ignoring, corrupt `proc`. It must never signal a process outside those rules.
- Guard: pm2 with/without `down` × `run`, adapter, boot, init (fresh, repair, upgrade, `--dry-run`): nothing written, exit 3.
- Service dir: never visible without `down`; foreign folder untouched; crash leftovers cleaned.
- Adapter: state table, rc 111 with state down is success, stop persists, unsupervised refuses.
- Strict codec: unknown key named, env value never in the error.
- Hung rule; the move script in a temp SVDIR with stub `sv`, failing after every step, then `rollback`.
- Watchdog decision table with a fake `/proc` root. Phone lab for everything in §3.4. No Docker.

## 10. Waves

Prerequisite: `feature/require-child-process-setting` merged and this branch rebased on it. It owns overlapping files (system, integration, Setup card, problems, doctor, init). All files ≤ 500 lines / 20,000 chars; new ones ≤ 300.

| Wave | Worker | Files | Size |
|---|---|---|---|
| **G0** | `wkr-runit-lab-02` | Lab only: L1, L2, L3, L5, L8, then L9, L12. Templates frozen from the result | – |
| **W0** | `wkr-runit-contract-01` | Codemod rename (72 files, pure commit), then `system.types.ts`, `shared/*.types.ts` | M |
| **W1** | `wkr-runit-adapter-02` | New `service.script.ts`, `service.dir.ts`, `apps.runit.ts`, `app.port.ts`; `runit.termux.ts`, `system.select.ts`, `init.runit.ts`; tests | L |
| | `wkr-runit-fake-03` | Fakes, `scripts/demo-seed*`, `adapter-probe.ts`; tests | M |
| **W2** | `wkr-runit-sites-04` | `server/sites/*`, `server/deploy/*`, `boot.ts`, `routes/{sites,deploy,api}.routes.ts`, the deletions there; tests | L |
| | `wkr-runit-monitor-05` | `monitor/*`, `panel/*`, `routes/panel.routes.ts`, settings, backup text, `problem.copy.*`; tests | M |
| | `wkr-runit-cli-06` | `src/cli/*` except `init.runit.ts`, `deploy/sv/panel/run`, `deploy/pm2` deletion, watchdog script (if L9); tests | L |
| **W3** | `wkr-runit-web-07` | `src/web/**`, i18n, web tests | L |
| | `wkr-runit-move-08` | `scripts/move-pm2-to-runit.sh`, its test, `docs/move-from-pm2.md` | M |
| | `wkr-runit-stermux-09` | server-termux PR | S |
| **W4** | `wkr-runit-qa-10`, then `wkr-runit-docs-11` | Security review (quoting, kill targets, secrets), POCO move, reboot, soak; then README, CHANGELOG, DECISIONS §G | M |

W2 lands in this order: cli-06 (drops imports of deleted files), then sites-04. A change to `deploy/sv/panel/run` adds the old md5 to `OLD_PANEL_RUN_MD5` (`init.panel-sv.ts:20-22`). Release gate: G0 closed, server-termux merged, POCO moved, rebooted and soaked, rollback rehearsed.

## 11. Risks

| Risk | Mitigation |
|---|---|
| The `run` design does not work on Android (L3 failed once) | G0 before W1. Fallback: `setsid`, else no group kill and the tested cwd+ppid reaper |
| Kills continue even with the setting on (cause unproven) | Soak gate, watchdog, orphan-safe `run`. If L12 fails, stop: runit alone does not solve it |
| Wrong process killed | §3.3 rules and tests. postgres never KILLed, sshd never touched |
| Two supervisors | Guard in `run` itself, §6 order, server-termux first |
| POCO data loss | Step 1 backup, read back. No schema change |
| Lab load triggers more kills | One light test at a time, isolated SVDIR, no parallel ssh load |
| A stranger is stuck on ≤ 0.6.x | Their sites keep working; documented manual steps |

## 12. Open owner decisions

| # | Question | Recommendation |
|---|---|---|
| Q1 | May POCO's sites be offline for a few minutes for the move, with physical access to the phone? | **Yes**, after the soak and G0 |
| Q2 | Restart a hung site automatically? | **Yes**, at most once per 30 min |
| Q3 | If the watchdog gate (L9) fails, release without it? | **No**: hold the release. Without it, one runsvdir kill still needs a person |
| Q4 | Before or after 0.7.0 (tunnel token)? | **After** `require-child-process-setting`, **before** 0.7.0: broken supervision outranks a feature, and nothing is in production |

## 13. Verified versus assumed

- **Read:** every cited code line and lab output file. L results follow `lab/runit-lab.md`; where raw outputs looked better than its caveats, the caveats win.
- **From the coordinator, not checked by me:** the owner's quote, the `getprop` name and meaning, the 08:10 recovery, about 40 processes, the soak, the content of the other branch.
- **Documentation only:** [sv(8)](https://smarden.org/runit/sv.8), [runsv(8)](https://smarden.org/runit/runsv.8).
- **Not verified:** everything marked UNTESTED or PARTIAL, and all of §7's watchdog table. Web and i18n files were inventoried by search, not read line by line.
