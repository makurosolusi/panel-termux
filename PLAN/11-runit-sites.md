# PLAN 11: sites under runit, pm2 removed (revision 2)

By `wkr-runit-plan-01`, 2026-12-01. I read code and lab files only: nothing was run and the phone was not touched. Paths are relative to the repo. `lab/` = the raw lab output folder (not in the repo).

## Summary

1. Each site becomes a runit service `$SVDIR/site-<name>`. pm2, the ecosystem patcher and the node dependency are deleted in one release.
2. There is no production (owner), so there is no dual backend, conversion job, importer, "back to pm2" button or wire-code compatibility.
3. `~/sites/apps.json` stays the one list. Service folders are generated from it. No DB migration, no new dependency.
4. Today's `Pm2Adapter` is renamed `AppsAdapter` and gets a runit implementation. Deploy, health, adopt and monitor keep their logic.
5. Guard: no `site-*` starts while `$SVDIR/pm2` exists without `down`. The generated `run`, the adapter, boot and init all enforce it.
6. POCO's two apps move once, with a script that has backup, verification and rollback (§6).
7. **A stranger upgrading from ≤ 0.6.x:** `panel init` sees pm2, stops before any change with exit 3 and instructions, and their sites and old panel keep running.
8. Lab 02 (2026-12-01) proved the `run` design (own process group via `setsid`, pid/start-time orphan check) in an isolated SVDIR for gates A-F, then **stopped in gate G (watchdog) after an incident**: the real sshd was killed by mistake (§3.5). Lab 03 proved an earlier watchdog. Its replacement (§7, never signals) is not proven on the phone.
9. Android SIGKILLed runsvdir **and** runsv. The design assumes any of them can die, at any time, alone or together.
10. Order: the Android setting branch (`feature/require-child-process-setting`) is now merged to local main. server-termux must be changed before POCO moves.

## 1. Cause

- **Reported incident:** runit said `pm2: run`, but that pm2-runtime had attached to another daemon's `rpc.sock` and supervised nothing. Both panel guards still passed (`pm2.termux.ts:124-126`, `system.select.ts:18-22`). Runit per site removes the shared daemon and the socket.
- **Second cause, separate:** something SIGKILLs runsvdir, runsv and sshd in waves (`PLAN/debate/11-runit-lab1-results.md`, Incident). Android phantom-process trimming is the candidate, **unproven**: wave 3 happened at 29 processes. Runit does not prevent it. The mandatory setting check, per-site orphan recovery and the watchdog (§7) address it.

## 2. Decisions

| #   | Decision                                                                                                                                                                                                                                                               |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | `apps.json` is the source of truth, mode 600. Entry: `name cwd script args[] env{}`. `interpreter:"none"` and `exp_backoff_restart_delay` are accepted and ignored. **Any other key or type makes the file invalid and names the key**, so nothing is dropped silently |
| D2  | `<site>/run` stays as it is, rewritten on each deploy (`run.script.ts:19-40`). The service `run` execs it, so deploy never edits a service                                                                                                                             |
| D3  | Panel Stop writes `down`, Start removes it: a stopped site stays stopped after a reboot                                                                                                                                                                                |
| D4  | One combined log per site. The stdout/stderr toggle goes                                                                                                                                                                                                               |
| D5  | Codes and types are renamed freely (`apps_unavailable`, `app_failed`, `system.apps`). Old job rows fall back to the generic text                                                                                                                                       |
| D6  | The `site-` prefix is reserved. A `site-*` folder without our header line is never written, started or deleted                                                                                                                                                         |
| D7  | The panel deletes no pm2 file, package or service on a phone. `rm` of pm2 leftovers is a documented manual step after the soak                                                                                                                                         |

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

**chpst is not used.** Root cause (lab 02, gate A): Termux `chpst` ignores the directory of its program and searches only the basename in `PATH`. `chpst /nonexistent/dir/sh` ran dash, and `PATH=/system/bin chpst $P/bin/sh` ran `/system/bin/sh`. It is also unsafe: it silently runs another program of the same name. Not the shebang, cwd, `-P` or `LD_PRELOAD`. `setsid` replaces it.

`run` (`<...>` = `sq()` output, P = prefix). The lab-proven lines are those without a marker. **UNTESTED** lines (pm2 guard, env export) were not in the lab `run`:

```sh
#!P/bin/sh
# panel-termux:site v1 (generated from apps.json, do not edit)
exec 2>&1
# UNTESTED: pm2 guard
if [ -d <svdir/pm2> ] && [ ! -e <svdir/pm2/down> ]; then
  echo "panel: pm2 is still installed here, refusing to start a second copy"; exit 1
fi
export HOME=<home> PATH=<P/bin>
P/bin/sh ./reap <cwd> || exit 1
read -r s < /proc/$$/stat; s=${s##*) }; set -- $s; shift 19
echo "$$ $1" > proc.new && mv proc.new proc || exit 1
cd <cwd> || exit 1
export KEY=<value>                 # UNTESTED: env values and quoting
exec P/bin/setsid <argv...>
```

`setsid` does not fork here (runsv's child is not a group leader), so the app keeps the pid and becomes group leader (pgrp = sid = pid, ppid = runsv). Tested with native, php, a relative script and grun. Not tested: `run` as group leader.

`finish` (lab-proven; back-off 1 2 4 8 16 30 s, reset after a run over 60 s):

```sh
#!P/bin/sh
exec 2>&1
export PATH=<P/bin>
sh ./reap <cwd>
wantdown() { case "$(cat supervise/stat 2>/dev/null)" in *"want down"*) return 0 ;; esac; return 1; }
# force-stop ends with KILL, so the signal alone is not enough: check want down first
if [ "$2" = 15 ] || wantdown; then rm -f backoff; exit 0; fi
x=0; [ -f exits ] && read -r x < exits
case "$x" in ''|*[!0-9]*) x=0 ;; esac
echo $((x + 1)) > exits.new && mv exits.new exits
now=$(date +%s); last=0; n=0
[ -f backoff ] && read -r last n < backoff
case "$last$n" in *[!0-9]*|'') last=0; n=0 ;; esac
[ $((now - last)) -gt 60 ] && n=0
d=1; i=0; while [ $i -lt $n ]; do d=$((d * 2)); i=$((i + 1)); done
[ $d -gt 30 ] && d=30
n=$((n + 1)); [ $n -gt 6 ] && n=6
echo "$((now + d)) $n" > backoff
echo "exit $1 signal $2, restarting in ${d}s"
i=0
while [ $i -lt $d ]; do wantdown && exit 0; sleep 1; i=$((i + 1)); done
```

The old `finish` counted a requested force-stop (signal 9) as a crash; checking `want down` first fixed it (d1). A static `sleep` is **not** allowed: it made `sv down` time out after 10.5 s (L4).

`reap` = lab 02's script, copied verbatim from `PLAN/debate/11-runit-lab2-results.md` (it finds group members with one `ls -ld /proc/[0-9]*/cwd`). Kill-target rules, all required:

- Only the pid in our own `proc` file, and only with the same start time. A recycled pid → exit without killing.
- `kill -- -pid` only when that process is its own group leader (`pgrp == pid`). Lab services inherited runsvdir's group (pgid 7209 in `lab/t6.out`), so killing by inherited group would hit runsvdir.
- With the leader gone: only members of that group whose cwd is the site folder.
- TERM, up to 5 s, then KILL. A survivor → exit 1, so a second copy never starts.
- No fork-heavy `/proc` loops. The lab suspects its own fork load contributed to wave 2.

`log/run`: `exec svlogd -tt <log dir>` with an absolute path. It must not rely on `LOGDIR`, which a non-login start lacks.

Read-only finding: the glibc runner (grun) passes `$@` unquoted, so arguments with spaces may break.

### 3.4 Lab results as gates

| #                                                                                                                                         | Question | Result | Gate |
| ----------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------ | ---- |
| Results from lab 02 (`PLAN/debate/11-runit-lab2-results.md`, isolated SVDIR) unless marked lab 01. Raw files are named in brackets there. |

| #   | Question                                                        | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Gate                                     |
| --- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| L1  | Orphan app after `kill -9 runsv` is reaped and the site returns | **PASS** (c). 19 bad/recycled/corrupt `proc` cases signalled nothing; the "negative" case is **void** (printf failed, empty file) and the "real group" cases had no site-cwd member except victims in other groups. Exact pid in an inherited group: only that pid died. Leader gone: cwd members and a TERM-ignoring one reaped, 5.4 s, rc 0. Supervised `kill -9 runsv` (php, TERM-ignoring, forked): one copy afterwards. In c1 case 4, `finish` had already reaped 75 ms earlier, so `run` did not face it; c3 covers it | Closed; risks in §4                      |
| L2  | Orphan svlogd releases its lock                                 | **PASS** (c1): old svlogd gone, new one running                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Closed                                   |
| L3  | Own group, app keeps the pid                                    | **PASS with setsid** (b); chpst root cause in §3.3. `chpst -P` also keeps the pid, for a PATH name only. grun ends in `ld.so .../glibc/bin/sleep`, same pid                                                                                                                                                                                                                                                                                                                                                                  | Closed. `$@` unquoted in grun: read only |
| L4  | Back-off in `finish`                                            | **PASS** (d): gaps 1.2 2.2 4.3 8.4 s, exits=5. Stop in back-off: rc 0 in 0.45 and 0.87 s, no later start. **FAIL for static sleep** (lab 01, 10.5 s timeout)                                                                                                                                                                                                                                                                                                                                                                 | Closed                                   |
| L5  | Group kill syntax                                               | **PASS** for dash `kill -s TERM -- -PID` on a `setsid` group (lab 01, and used by `reap`)                                                                                                                                                                                                                                                                                                                                                                                                                                    | Closed                                   |
| L6  | Parking `$SVDIR/pm2` ends its runsv                             | **UNTESTED**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | §6 does not depend on it                 |
| L7  | `force-stop` kills; status byte 17                              | **PASS** (d): TERM-ignoring app, `force-stop -w 3` rc 111 at 3.8 s with state "finish, want down" at that moment, "down" 1 s later, byte 17 = d, exits not counted. TERM-ignoring child: rc 0 in 5.1 s, nothing left                                                                                                                                                                                                                                                                                                         | Adapter polls the state (§4)             |
| L8  | App blocked on a log pipe without reader                        | **PASS (measured)** (e): svlogd killed, runsv restarts it, app pid kept, no gap in numbered lines. svlogd held down, runsv alive: the app **BLOCKS** in `pipe_write` (stuck over 6 s), resumes when svlogd returns, no line lost in that run; force-stop of the blocked app 0.43 s. runsv + svlogd killed together: the sh writer died at its next write (consistent with SIGPIPE), new copy about 4.5 s later. e2/E2 are **void** as a stall test (lines too small). Apps that ignore SIGPIPE: untested                     | Closed; risk in §4                       |
| L9  | Watchdog                                                        | **NOT PROVEN.** Lab 03 passed 42 checks for the earlier watchdog, which is gone. The new one, panel `finish` and `log/run` are tested off-phone only (`tests/watchdog.test.ts`, `tests/service.logrun.test.ts`). `scripts/phone-lab/runit-lab.sh` (A site scripts, B watchdog, C both) is written and **not run**                                                                                                                                                                                                            | Open: run the lab after review           |
| L10 | runsvdir killed, runsv alive                                    | **PARTIAL.** Lab 01: new runsvdir kept the old runsv and app pid. **Do not rely on "runsv survives"**: they were SIGKILLed too. See L13                                                                                                                                                                                                                                                                                                                                                                                      | Design treats both as mortal             |
| L11 | Crash loop without `finish`                                     | 8 starts in 10 s (lab 01)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `finish` is mandatory                    |
| L12 | Whole-tree kill and recovery with the Android setting on        | **NOT PROVEN.** With the setting on: recovered 08:10. The lab 03 output shows 21 real processes keeping pid and start tick (runsvdir 26495 among them) from 11:13 to 11:15, 40 processes in total at its start. No Android kill was provoked or observed in that window, and a whole-tree kill by Android was not tested. Recovery by the new watchdog is not proven either: part C of the new lab kills the lab tree itself and is not run                                                                                  | Soak result before POCO moves            |
| L13 | runsvdir + runsv killed together                                | **PASS** (f): app became a ppid-1 orphan. New runsvdir: php back in 0.32 s, with svlogd also killed 0.31 s, TERM-ignoring child 4.9 s, TERM-ignoring app 5.2 s. One copy each, stable 4 s later. Lab runsvdir started by hand, **not** by the watchdog                                                                                                                                                                                                                                                                       | Closed                                   |

Lab reruns use an isolated SVDIR, fewer forks, one test at a time, only after the soak passed.

### 3.5 Incident and rule for kill tests

During gate G, `kill -9 12309 26512` killed the lab runsvdir (intended) and the **real sshd listener** (not intended; the target was lab runsv 12332). Cause: in `killboth` the target sat in the global `r`, and `own()` loops `for r in $REALPIDS`, which overwrote `r` with the last real pid after the right pid was checked. No last check ran, and the wrong target, printed before the kill, was not read. Effect: runsv restarted sshd (new pid 12392, listening about 60 ms later); established sessions survived; a fresh login worked about 30 s later; all other real pids kept their pid. The post-test real check caught it and testing stopped. This was not an Android kill and **must not count against the soak**.

**Rule:** no kill test on the phone without a script reviewed by another worker, and one kill function that uses `local` variables and, directly before each signal, rechecks pid, start time and the lab's cwd/cmdline against the real list.

## 4. Operations mapping

| Operation                               | runit                                                         |
| --------------------------------------- | ------------------------------------------------------------- |
| list / procs                            | `supervise(name)` per `apps.json` entry: file reads, no spawn |
| start                                   | guard, remove `down`, `exits`=0, `sv -w 10 start`             |
| stop                                    | write `down`, `sv -w 10 force-stop`                           |
| restart                                 | guard, remove `down`, `sv -w 10 force-restart`, `exits`=0     |
| `load(name)` (was `startFromEcosystem`) | write/refresh the service, start                              |
| remove                                  | §3.1                                                          |
| log                                     | `site-<name>/current`; `stream` parameter removed             |
| pid, uptime                             | existing `supervise/` readers                                 |
| memory                                  | `VmRSS` of `/proc/<pid>/status`; CPU null as today            |
| restarts                                | `exits`                                                       |

- `runit.termux.ts:167` throws on any non-zero `sv`. For force-stop and force-restart, **poll** the state for a few seconds and throw only when it is still wrong: right after rc 111 the state can still be "finish, want down" and "down" came 1 s later (L7). A single re-read is not enough. `SuperviseState` gains `wantUp` from byte 17.
- **Residual risks of the tested templates** (all open):
  - A child that changed its cwd survives when the leader is dead (a `sleep` needed manual cleanup).
  - Two `run` shells could both start an app in the window between `kill -9 runsv` and the orphaned `run` reaching its exec. Not tested, not closed.
  - A site with `down` whose supervisors died keeps its orphan serving: nothing runs `run`, so nothing reaps (Start reaps; Stop on a fresh runsv does not). Reasoned, not tested.
  - An orphaned `finish` may overlap a new `run` and read the new `proc`. Reasoned, not tested.
  - grun passes `$@` unquoted: arguments with spaces may break (read only).
  - With svlogd held down and runsv alive, the app blocks in a pipe write until svlogd returns (L8).
  - Env values, quoting and the pm2 guard are not in the tested `run`.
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

**The cause of the kill waves is unproven.** Phantom-process trimming is only a candidate.

**Setting:** `getprop persist.sys.fflag.override.settings_enable_monitor_phantom_procs` = `false` means the restriction is disabled. The Android setting branch (now merged to local main) makes this a mandatory UI check with problem, doctor and init rows. This plan adds **no** process-count estimate and only reuses that check: it is a precondition of §6 and of moving any site. Cost for information: 2 extra processes per site (about 0.1 MB PSS in `lab/baseline.txt`), minus pm2-runtime and logrotate (about 28 MB PSS each).

**Watchdog:** `deploy/watchdog/panel-watchdog`, rewritten (owner, 2026-12-01). The earlier one stopped orphans and was refused in review three times for failing open. This one **never signals, stops or removes anything**: it starts runsvdir or does nothing.

1. Termux paths are fixed. Inherited `PREFIX`, `HOME`, `SVDIR`, `LOGDIR`, `PROC` count only with `PANEL_WATCHDOG_TEST=1`.
2. `flock -n -o`: one run at a time, and runsvdir does not inherit the lock. Then `timeout` on `termux-wake-lock`.
3. A runsvdir of exactly our SVDIR is alive: exit. Anything in `/proc` that cannot be read, has no command line (and is no zombie), is a runsvdir with an unclear folder, or mentions `service-daemon`, `start-stop-daemon` or a runsvdir run through `linker*`: **doubt**, so nothing is started and one line is logged.
4. Every service without `down` has a held `supervise/lock`: **degraded**, logged only. A new runsvdir would respawn a second runsv per service every second. A lock that cannot be tested, or an unreadable folder: doubt.
5. Otherwise step 3 again, then `setsid service-daemon start`, then up to 10 s until that runsvdir is visible. One log line.

`service-daemon start` on POCO (read, 2026-12-01) is `start-stop-daemon -S -b -m -p <pid file> -x <runsvdir>` and looks at nothing else: a live runsvdir with a missing pid file would get a second one, hence step 3. Stale pid file naming another live program: lab 03 step 8 saw it start. Naming another **runsvdir**: expected to refuse to start (by `-x`, not observed). Then the watchdog logs `FAILED` every 15 min and a person must look. `service-daemon stop` and `restart` kill and delete, and are never called.

**After a full wave every service is an orphan and a new copy starts beside it, without any signal:**

| Service          | New copy while the orphan lives                                                                                                                              | Afterwards             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------- |
| `panel`          | Refused by its instance check (exit 1). `deploy/sv/panel/finish` backs off 1 2 4 8 16 30 s and polls, so `sv down` stays quick; no wait after exit 0 or TERM | Takes over within 30 s |
| `postgres`       | Refused by `postmaster.pid`, about once a second                                                                                                             | Takes over             |
| `sshd`           | Refused by its port, about once a second                                                                                                                     | Takes over             |
| `cloudflared`    | **Runs twice** (two connectors, accepted)                                                                                                                    | One copy               |
| `site-*`         | Its own `run` reaps the orphan first                                                                                                                         | –                      |
| `pm2` (until §6) | Its `run` kills orphans below `~/sites` and starts them again: accepted                                                                                      | –                      |

- **Log pipe:** an orphan svlogd holds the log lock as long as its writer lives, so a new copy's pipe would fill (64 KB) and block it. `deploy/sv/log/run` (panel, cloudflared) tries svlogd and, while the lock is held, throws the lines away and tries again every 60 s. It is one bash process without children, so nothing can be left reading the pipe. Other services keep the package's svlogger, whose file is never edited.
- **Site `log/run` stays plain svlogd.** `run` ends the orphan before the app starts, so the old svlogd reads its end of input and exits. Exception: a descendant that left the app's group, or a TERM-ignoring one in another folder after the app died (§3.3 limit), keeps the pipe and the lock; that site then blocks after 64 KB of output until the descendant ends. Give sites the same log/run if the lab or POCO shows it.
- **A second wave during draining:** the drain ends after at most 60 s without a runsv to repeat it, so the orphan's next write fails (SIGPIPE ends cloudflared, the new copy remains).
- **Partly lost runsv:** when some runsv live and others do not, a new runsvdir is started and respawns a losing runsv per live one every second until the next reboot. Accepted.
- **Installed by `panel init`:** new panel service (`finish`, `log/run`), new cloudflared folder, and a cloudflared folder whose `run` init replaces (`log/run` only when it links to the package's svlogger). `deploy/sv/panel/run` is unchanged, so `OLD_PANEL_RUN_MD5` is too. **Not yet:** existing installs (POCO). `panel-sv` must get a `repair` and `upgrade` action that adds `finish` when missing and replaces `log/run` when it is the link to svlogger, by rename, also for a cloudflared `run` that is already ours (cli-06).
- Runs from `termux-job-scheduler` every 15 min (installed by `init.boot.ts`, not built). **The installer must remove the `ensure-services` job and any other job that starts runsvdir first.** Whether a runsvdir started from a job outlives that job is untested. The panel does not show the log (`$LOGDIR/panel-watchdog/log`) yet.

## 8. What happens to each pm2 touchpoint

| Area                                                                                                                                                                                               | Change                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pm2.termux.ts`, `pm2.fake.ts`, `ecosystem.{patch,probe,template}.ts`, `runscript.patch.ts`, `deploy/pm2/*`, `init.pm2.ts`, `tests/ecosystem.*`, `runscript.patch`, `cli.init.pm2`, their fixtures | **Deleted** (`toApp`, `portFromArgs` move to `app.port.ts`/`apps.runit.ts`)                                                                                                                                                                                                     |
| `system.types.ts`, `system.select.ts`, `system.fake.ts`, `fake.integration.ts`                                                                                                                     | `AppsAdapter`, runit backend, fake `site-*`                                                                                                                                                                                                                                     |
| `fix.plan.ts`, `fix.planners.ts`, `integration.fix.ts`, `fix.backup.ts`                                                                                                                            | Keep `sites_dir_create` and `apps_json_rebuild`; delete the other two fixes and the checked pm2 restart                                                                                                                                                                         |
| `integration.service.ts`                                                                                                                                                                           | Drop `ecosystem_*`, `snippet_current`, `pm2_*`; add `supervisor` (runsvdir alive, no pm2, plus the Android check from the other branch)                                                                                                                                         |
| `apps.file.ts`, `run.script.ts`, `apps.rebuild.ts`, `deploy/*`, `site.*`, `adopt.*`, `job.runner.ts`                                                                                               | Rename, strict codec, `load`                                                                                                                                                                                                                                                    |
| monitor, panel service, routes, settings, backup text                                                                                                                                              | §4; `POST /integration/pm2/restart` deleted; `pm2` leaves locked/protected/boot sets                                                                                                                                                                                            |
| CLI                                                                                                                                                                                                | `init.sites.ts` (make `~/sites`, `apps.json` `[]`, pm2 block); packages drop `nodejs-lts` and pm2; doctor drops node/pm2 rows, adds `pm2_present` and `sites_supervised`. `.pm2` stays a user-data marker (`init.mode.ts:50`), or an old phone looks new and gets `pkg upgrade` |
| Web, i18n (en + id), scripts, README ×2, `docs/*`, CHANGELOG, DECISIONS                                                                                                                            | pm2 wording removed, new `panel docs pm2` topic                                                                                                                                                                                                                                 |
| server-termux (own PR, **before** POCO moves)                                                                                                                                                      | Drop pm2 and nodejs steps (`install.sh:42,59-72,95,105`), `files/sv/pm2`, `files/sites/ecosystem.config.js`, `ensure-services` start logic, docs. Today a repair rerun starts pm2 again; the guard stops new site starts, but not sites already running                         |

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

Prerequisite: `feature/require-child-process-setting` is merged to local main; rebase this branch on it. It owns overlapping files (system, integration, Setup card, problems, doctor, init). All files ≤ 500 lines / 20,000 chars; new ones ≤ 300.

| Wave   | Worker                                      | Files                                                                                                                                                                                                                                                                      | Size |
| ------ | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| **G0** | `wkr-runit-lab-02`                          | Lab only. L1-L5, L7, L8, L13 closed in lab 02 (templates in §3.3 frozen, except untested parts). Left: watchdog L9 (decision logic off-phone with a fake `/proc` first; phone kill tests only under §3.5), the untested pm2 guard/env lines and the §4 residual risks, L12 | –    |
| **W0** | `wkr-runit-contract-01`                     | Codemod rename (72 files, pure commit), then `system.types.ts`, `shared/*.types.ts`                                                                                                                                                                                        | M    |
| **W1** | `wkr-runit-adapter-02`                      | New `service.script.ts`, `service.dir.ts`, `apps.runit.ts`, `app.port.ts`; `runit.termux.ts`, `system.select.ts`, `init.runit.ts`; tests                                                                                                                                   | L    |
|        | `wkr-runit-fake-03`                         | Fakes, `scripts/demo-seed*`, `adapter-probe.ts`; tests                                                                                                                                                                                                                     | M    |
| **W2** | `wkr-runit-sites-04`                        | `server/sites/*`, `server/deploy/*`, `boot.ts`, `routes/{sites,deploy,api}.routes.ts`, the deletions there; tests                                                                                                                                                          | L    |
|        | `wkr-runit-monitor-05`                      | `monitor/*`, `panel/*`, `routes/panel.routes.ts`, settings, backup text, `problem.copy.*`; tests                                                                                                                                                                           | M    |
|        | `wkr-runit-cli-06`                          | `src/cli/*` except `init.runit.ts`, `deploy/sv/panel/run`, `deploy/pm2` deletion, watchdog script (if L9); tests                                                                                                                                                           | L    |
| **W3** | `wkr-runit-web-07`                          | `src/web/**`, i18n, web tests                                                                                                                                                                                                                                              | L    |
|        | `wkr-runit-move-08`                         | `scripts/move-pm2-to-runit.sh`, its test, `docs/move-from-pm2.md`                                                                                                                                                                                                          | M    |
|        | `wkr-runit-stermux-09`                      | server-termux PR                                                                                                                                                                                                                                                           | S    |
| **W4** | `wkr-runit-qa-10`, then `wkr-runit-docs-11` | Security review (quoting, kill targets, secrets), POCO move, reboot, soak; then README, CHANGELOG, DECISIONS §G                                                                                                                                                            | M    |

W2 lands in this order: cli-06 (drops imports of deleted files), then sites-04. A change to `deploy/sv/panel/run` adds the old md5 to `OLD_PANEL_RUN_MD5` (`init.panel-sv.ts:20-22`). Release gate: G0 closed, server-termux merged, POCO moved, rebooted and soaked, rollback rehearsed.

## 11. Risks

| Risk                                                                                      | Mitigation                                                                                |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `run` design: proven in the lab for A-F; pm2 guard, env and the §4 residual risks are not | G0 closes the rest before W1                                                              |
| A kill test hits a real process (sshd incident, §3.5)                                     | Reviewed script, one kill function with local variables and a last check                  |
| Kills continue even with the setting on (cause unproven)                                  | Soak gate, watchdog, orphan-safe `run`. If L12 fails, stop: runit alone does not solve it |
| Wrong process killed                                                                      | §3.3 rules and tests. postgres never KILLed, sshd never touched                           |
| Two supervisors                                                                           | Guard in `run` itself, §6 order, server-termux first                                      |
| POCO data loss                                                                            | Step 1 backup, read back. No schema change                                                |
| Lab load triggers more kills                                                              | One light test at a time, isolated SVDIR, no parallel ssh load                            |
| A stranger is stuck on ≤ 0.6.x                                                            | Their sites keep working; documented manual steps                                         |

## 12. Open owner decisions

| #   | Question                                                                                       | Recommendation                                                                                                                   |
| --- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | May POCO's sites be offline for a few minutes for the move, with physical access to the phone? | **Yes**, after the soak and G0                                                                                                   |
| Q2  | Restart a hung site automatically?                                                             | **Yes**, at most once per 30 min                                                                                                 |
| Q3  | If the watchdog gate (L9) fails, release without it?                                           | **No**: hold the release. Without it, one runsvdir kill still needs a person                                                     |
| Q4  | Before or after 0.7.0 (tunnel token)?                                                          | **After** `require-child-process-setting`, **before** 0.7.0: broken supervision outranks a feature, and nothing is in production |

## 13. Verified versus assumed

- **Read:** every cited code line and lab output file. L results follow `PLAN/debate/11-runit-lab1-results.md` (lab 01) and `PLAN/debate/11-runit-lab2-results.md` (lab 02, merged 2026-12-01); where raw outputs looked better than the caveats, the caveats win.
- **From the coordinator, not checked by me:** the owner's quote, the `getprop` name and meaning, the 08:10 recovery, about 40 processes, the soak, the content of the Android setting branch.
- **Documentation only:** [sv(8)](https://smarden.org/runit/sv.8), [runsv(8)](https://smarden.org/runit/runsv.8).
- **Not verified:** everything marked UNTESTED or PARTIAL, and all of §7's watchdog table. Web and i18n files were inventoried by search, not read line by line.
