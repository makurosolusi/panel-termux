# runit lab 03 (watchdog, gate L9), 2026-12-01 11:13 to 11:15 WITA

`scripts/phone-lab/watchdog-lab.sh --run`, at the version of commit 88cb986, run on POCO by the coordinator. 42 checks passed, 0 failed, no leftover lab process. Every real pid and start tick was the same before and after every step. Summary by `wkr-runit-watchdog-01`, from the output only.

## What it shows

- The real server was only read: the dry run saw the live real runsvdir on Android's `/proc`.
- Cold start. No action while runsvdir is alive. Only runsvdir dead: degraded, nothing started.
- Whole tree dead: one cloudflared, panel and postgres orphan stopped in that order, one runsvdir, services up. Two watchdogs at once gave one runsvdir.
- `postgres` not proven, an unknown orphan, a pm2 orphan: refused, all pids kept.
- The lab runsvdir was still the same process 60 s after the launcher's session ended.
- A stale pid file that names a live process did not prevent the start. The lock was free after a repair.

## What it does not show

- Panel, cloudflared, sshd, pm2 and the site were stand-ins (copies of dash). Only postgres was real (a throwaway cluster).
- The site stand-in has no reaper: after each wave its orphan stayed alive **next to the new copy** (5 `site-lab` processes and 5 `sshd` stand-ins at cleanup). "Untouched" was the expected result for both. Watchdog and reaper together are **not proven**; step 9 (`--reaper`) exists for that and has not been run.
- In step 4 the "watchdog rc=0 ... degraded" line is the last log line, left by step 3. A dry run does not log.
- "one runsvdir" and "no runsvdir" would also have accepted a failing `ps`; fixed afterwards. The pids printed in the output make that unlikely here for "one", and leave it open for "no".
- Not run: termux-job-scheduler as the launcher, a cloudflared or panel that ignores TERM, a failing pg_ctl, a clock step, `--cleanup`, a kill by Android itself.
- The watchdog was changed after this run (review findings C1, C2, C4). Those changes are tested off-phone only.

## Output (verbatim)

```text
processes now: 40
real processes:
1314 17504727 ./panel
12392 17033897 sshd
26495 16836496 /data/data/com.termux/files/usr/bin/runsvdir
26500 16836498 runsv postgres
26501 16836498 runsv sshd
26502 16836498 runsv ssh-agent
26503 16836498 runsv panel
26504 16836498 runsv cloudflared
26505 16836498 runsv pm2
26506 16836499 svlogd
26507 16836499 postgres
26508 16836499 svlogd
26509 16836499 svlogd
26510 16836499 node
26513 16836499 svlogd
26514 16836499 svlogd
26515 16836499 svlogd
26517 16836499 cloudflared
26622 16836617 node
26632 16836625 ld.so
26635 16836626 /data/data/com.termux/files/usr/bin/php
== 0 the REAL server, dry run (read only): it must see the real runsvdir
  11:13:23 real ok (before)
runsvdir 26495 is alive: nothing to do
  ok   sees the live real runsvdir
  11:13:23 real ok (after)
== 0b everything else is refused a signal
  11:13:23 real ok (before)
  ok   all refused
  11:13:24 real ok (after)
== 1 cold start
  11:13:24 real ok (before)
  watchdog rc=0 2026-12-01 11:13:25 runsvdir was dead, now running as 23333
  ok   one runsvdir
  ok   services up
  ok   lock is free
  11:13:26 real ok (after)
== 2 alive: no action
  11:13:26 real ok (before)
  watchdog rc=0 2026-12-01 11:13:25 runsvdir was dead, now running as 23333
  ok   one runsvdir
  ok   all pids kept
  11:13:27 real ok (after)
== 3 only runsvdir dies: degraded, nothing is started
  11:13:27 real ok (before)
  KILL 23333 [/data/data/com.termux/files/home/sites-lab3/usr/bin/runsvdir /data/data/com.termux/files/home/sites-lab3/usr/var/service ]
  watchdog rc=0 2026-12-01 11:13:29 degraded: runsvdir is dead, but every service that should run has its runsv; nothing started
  ok   no runsvdir
  ok   all pids kept
  ok   logged
  ok   stamp
  11:13:29 real ok (after)
== 4 runsvdir and all runsv die: dry run changes nothing
  11:13:29 real ok (before)
  KILL 23339 [runsv panel ]
  KILL 23336 [runsv cloudflared ]
  KILL 23340 [runsv postgres ]
  KILL 23337 [runsv sshd ]
  KILL 23338 [runsv site-lab ]
cloudflared: TERM orphan 23345
panel: TERM orphan 23343
postgres: pg_ctl stop -m fast orphan 23348
site-lab: none, its run script reaps
sshd: none, never touched
would start runsvdir
  watchdog rc=0 2026-12-01 11:13:29 degraded: runsvdir is dead, but every service that should run has its runsv; nothing started
  ok   still no runsvdir
  ok   all pids kept
  11:13:32 real ok (after)
== 5 the same state: postmaster.pid unproven, refuse before anything is stopped
  11:13:32 real ok (before)
  watchdog rc=1 2026-12-01 11:13:33 runsvdir NOT started: postgres: orphan 23348 is not proven
  ok   no runsvdir
  ok   all pids kept
  ok   logged
  11:13:33 real ok (after)
== 6 the same state (the incident): two watchdogs at once, in a session that ends; runsvdir survives it
  11:13:33 real ok (before)
  ok   one runsvdir
  ok   panel: orphan ended
  ok   postgres: orphan ended
  ok   cloudflared: orphan ended
  ok   sshd: orphan untouched
  ok   site-lab: orphan untouched
  ok   services up
pg_ctl: server is running (PID: 25010)
/data/data/com.termux/files/usr/bin/postgres "-D" "/data/data/com.termux/files/home/sites-lab3/usr/var/lib/postgresql"
  ok   postgres answers
  ok   logged
  11:13:35 real ok (after)
== 6b the launcher's session is gone for 60 s: the same runsvdir is alive
  11:13:36 real ok (before)
  ok   same runsvdir
  ok   one runsvdir
  ok   services up
  11:14:36 real ok (after)
== 7 unknown and pm2 orphans: refuse, nothing stopped; with down: skipped
  11:14:36 real ok (before)
  ok   mine up
  KILL 24991 [/data/data/com.termux/files/home/sites-lab3/usr/bin/runsvdir /data/data/com.termux/files/home/sites-lab3/usr/var/service ]
  KILL 25001 [runsv panel ]
  KILL 24996 [runsv cloudflared ]
  KILL 25002 [runsv postgres ]
  KILL 24997 [runsv sshd ]
  KILL 25000 [runsv site-lab ]
  KILL 25643 [runsv mine ]
  watchdog rc=1 2026-12-01 11:14:45 runsvdir NOT started: mine: orphan 25644
  ok   no runsvdir
  ok   all pids kept
  ok   logged
  watchdog rc=0 2026-12-01 11:14:46 runsvdir was dead, now running as 26024 (stopped orphans: cloudflared 25005 panel 25003 postgres 25010)
  ok   one runsvdir
  ok   services up
  11:14:47 real ok (after mine)
  ok   pm2 up
  KILL 26024 [/data/data/com.termux/files/home/sites-lab3/usr/bin/runsvdir /data/data/com.termux/files/home/sites-lab3/usr/var/service ]
  KILL 26030 [runsv panel ]
  KILL 26027 [runsv cloudflared ]
  KILL 26031 [runsv postgres ]
  KILL 26028 [runsv sshd ]
  KILL 26029 [runsv site-lab ]
  KILL 26236 [runsv pm2 ]
  watchdog rc=1 2026-12-01 11:14:56 runsvdir NOT started: pm2: orphan 26237
  ok   no runsvdir
  ok   all pids kept
  ok   logged
  watchdog rc=0 2026-12-01 11:14:57 runsvdir was dead, now running as 26682 (stopped orphans: cloudflared 26034 panel 26039 postgres 26036)
  ok   one runsvdir
  ok   services up
  11:14:58 real ok (after pm2)
== 8 stale pid file that names a live process
  11:14:58 real ok (before)
  KILL 26682 [/data/data/com.termux/files/home/sites-lab3/usr/bin/runsvdir /data/data/com.termux/files/home/sites-lab3/usr/var/service ]
  KILL 26688 [runsv panel ]
  KILL 26685 [runsv cloudflared ]
  KILL 26689 [runsv postgres ]
  KILL 26686 [runsv sshd ]
  KILL 26687 [runsv site-lab ]
  watchdog rc=0 2026-12-01 11:15:02 runsvdir was dead, now running as 27180 (stopped orphans: cloudflared 26692 panel 26696 postgres 26697)
  ok   one runsvdir
  ok   services up
  ok   site untouched
  11:15:02 real ok (after)
== cleanup
  11:15:03 real ok (before cleanup)
  KILL 27180 [/data/data/com.termux/files/home/sites-lab3/usr/bin/runsvdir /data/data/com.termux/files/home/sites-lab3/usr/var/service ]
  KILL 27186 [runsv panel ]
  KILL 27183 [runsv cloudflared ]
  KILL 27187 [runsv postgres ]
  KILL 27184 [runsv sshd ]
  KILL 27185 [runsv site-lab ]
  KILL 26032 [runsv mine ]
  KILL 26691 [runsv pm2 ]
  pg_ctl stop 27196
  KILL 23344 [/data/data/com.termux/files/home/sites-lab3/bin/site-lab app ]
  KILL 23347 [/data/data/com.termux/files/home/sites-lab3/bin/sshd listen ]
  KILL 25006 [/data/data/com.termux/files/home/sites-lab3/bin/sshd listen ]
  KILL 25007 [/data/data/com.termux/files/home/sites-lab3/bin/site-lab app ]
  KILL 25644 [/data/data/com.termux/files/home/sites-lab3/bin/mine app ]
  KILL 26037 [/data/data/com.termux/files/home/sites-lab3/bin/sshd listen ]
  KILL 26038 [/data/data/com.termux/files/home/sites-lab3/bin/site-lab app ]
  KILL 26237 [/data/data/com.termux/files/home/sites-lab3/bin/pm2 app ]
  KILL 26695 [/data/data/com.termux/files/home/sites-lab3/bin/sshd listen ]
  KILL 26698 [/data/data/com.termux/files/home/sites-lab3/bin/site-lab app ]
  KILL 27192 [/data/data/com.termux/files/home/sites-lab3/bin/cloudflared tunnel ]
  KILL 27193 [/data/data/com.termux/files/home/sites-lab3/bin/site-lab app ]
  KILL 27194 [./panel ]
  KILL 27195 [/data/data/com.termux/files/home/sites-lab3/bin/sshd listen ]
leftover lab processes:
  11:15:08 real ok (after cleanup)
passed checks: 42, DONE. Files stay in /data/data/com.termux/files/home/sites-lab3
```
