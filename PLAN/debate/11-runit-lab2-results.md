# runit lab 02, 2026-12-01 08:32 to 08:44 WITA: STOPPED in gate G after I killed the real sshd

## Incident (my fault, hard rule broken)

08:43:22.304 `kill -9 12309 26512`. 12309 = lab runsvdir (intended). 26512 = the REAL sshd listener (not intended; the intended target was lab runsv 12332).
Cause: in glib.sh `killboth` stored the target in global `r`; `own()` loops `for r in $REALPIDS` and so overwrote `r` with the last real pid, 26512, AFTER it had checked the right pid. The target list was then killed without a last check. The wrong target was even printed before the kill, and nothing read it.
Effect: runsv 26501 started sshd again (pid 12392); its log says "Server listening" at 08:43:22.359 (about 60 ms later). Established sessions were separate processes; mine stayed. A fresh ssh login worked at about 08:43:52.
All other real pids (26495 26500-26505 26507 26510 26516 26517 26632 26635) kept their pid, checked 08:43:38 and 08:43:50.
The realcheck after the test (08:43:30) caught it; testing stopped at once. No further test ran.
This was not an Android kill. It must not be counted against the soak.
The real pid list from now on has sshd 12392 in place of 26512.
Prevention for any rerun: `local` variables in helpers, and one kill function that rechecks every pid against the real list, cmdline, cwd and start time immediately before signalling.

## Results (before every stage the real pids were all present up to 08:43:22)

| Gate      | Result                 | Observed (raw file)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A         | PASS, root cause found | Termux chpst ignores the directory of its program and searches only the basename in PATH. `chpst /nonexistent/dir/sh -c ..` ran dash; `PATH=/system/bin chpst $P/bin/sh` ran /system/bin/sh; `./abs.sh` and its absolute path fail until its folder is in PATH. Not shebang, cwd, -P or LD_PRELOAD (native ELF and `chpst` without -P fail too; `./abs.sh` without LD_PRELOAD works) (a1 a2 a3). It is also unsafe: it silently runs another program of the same name. Do not use chpst for argv                                                                                                                                                                                                       |
| B / L3    | PASS with setsid       | native, php, relative script and grun: supervise/pid = proc = app pid, pgrp = sid = pid, ppid = runsv. grun ends in `ld.so .../glibc/bin/sleep`, same pid. chpst -P also keeps the pid, for a PATH name only. setsid does not fork here because runsv's child is not a group leader (b). Not tested: run as group leader. Read only: grun passes `$@` unquoted, so arguments with spaces may break                                                                                                                                                                                                                                                                                                     |
| C / L1 L2 | PASS                   | reap: 19 bad/recycled/corrupt proc cases (missing, empty, blank, letters, no start, truncated, wrong start, extra field, 0, 1, leading zero, no such pid, real group number 26494 with bad start, own group, missing site dir (exit 1), binary...) signalled nothing. The "negative" case is void: printf failed, the file was empty. "real group" cases had no member with the site cwd except the victims in other groups. Exact pid in an inherited group: only that pid died. Leader gone: cwd members and a TERM-ignoring one reaped, 5.4 s, rc 0 (c2 c3). Supervised `kill -9 runsv`: php, TERM-ignoring (7 s + rescan), forked: one copy afterwards, old svlogd gone and a new one running (c1) |
| C gap     | observed               | With the leader dead, a child that changed cwd survives (sleep 664, cleaned by hand). In c1 case 4 `finish` had already reaped in the 75 ms between the kills, so `run` did not face it; c3 covers it directly                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| D / L4 L7 | PASS                   | gaps 1.2 2.2 4.3 8.4 s, exits=5. Stop in back-off: rc 0 in 0.45 and 0.87 s, no later start. TERM-ignoring app: force-stop -w 3 rc 111 at 3.8 s, state "finish, want down" at that moment, "down" 1 s later, byte 17 = d, exits not counted. So the adapter must re-read for a moment, not once. TERM-ignoring child: rc 0 in 5.1 s, nothing left (d1)                                                                                                                                                                                                                                                                                                                                                  |
| D fix     | changed                | Old finish counted a requested force-stop (signal 9) as a crash (c1 log "exit -1 signal 9, restarting in 1s"). The new finish checks "want down" first; d1 shows exits and backoff absent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| E / L8    | PASS (measured)        | svlogd killed: runsv restarts it, app pid kept, no gap in numbered lines. svlogd held down, runsv alive: the app BLOCKS in pipe_write (pos 34, stuck over 6 s), resumes when svlogd returns, no line lost in that run; force-stop of the blocked app 0.43 s. runsv + svlogd killed together: the sh writer died at once at its next write (consistent with SIGPIPE), new copy about 4.5 s later (e e2 e4). e2 and E2 of e are void as a stall test: lines too small. Apps that ignore SIGPIPE: untested                                                                                                                                                                                                |
| F         | PASS                   | runsvdir + runsv killed in one kill: app became a ppid-1 orphan. New runsvdir: php back in 0.32 s, with svlogd also killed 0.31 s, TERM-ignoring child 4.9 s, TERM-ignoring app 5.2 s. One copy each, stable 4 s later (f). Lab runsvdir started by hand, not by the watchdog                                                                                                                                                                                                                                                                                                                                                                                                                          |
| G / L9    | UNTESTED except:       | cold start OK, lock free afterwards, alive = no action, `flock -n supervise/lock` sees a live runsv (rc 1). Two watchdogs at once after ONLY runsvdir died: one runsvdir, app and runsv kept (the intended both-dead case did not happen). Nothing else: unknown orphan, down, sshd, panel, and the postgres branch never ran; no cluster was created (g1)                                                                                                                                                                                                                                                                                                                                             |

## Remaining risks in the templates

- Window between `kill -9 runsv` and the orphaned `run` reaching its exec: two `run` shells could both start an app. Not tested, not closed.
- A site with `down` whose supervisors died keeps its orphan serving: nothing executes `run`, so nothing reaps. Start reaps; Stop on a fresh runsv does not. Reasoned, not tested.
- An orphaned `finish` may overlap a new `run` and read the new proc file. Reasoned, not tested.
- Env values and quoting were not tested. The pm2 guard lines are not in the tested `run`.

## Left behind

No lab process (checked 08:43:51). Files only: ~/sites-lab2 on the phone (and ~/sites-lab from lab 01). Nothing installed, no real file changed.

## run.tpl

```sh
#!/data/data/com.termux/files/usr/bin/sh
exec 2>&1
export HOME=/data/data/com.termux/files/home PATH=/data/data/com.termux/files/usr/bin
/data/data/com.termux/files/usr/bin/sh ./reap @SITE@ || exit 1
read -r s < /proc/$$/stat; s=${s##*) }; set -- $s; shift 19
echo "$$ $1" > proc.new && mv proc.new proc || exit 1
cd @SITE@ || exit 1
exec /data/data/com.termux/files/usr/bin/setsid @ARGV@
```

## finish.tpl

```sh
#!/data/data/com.termux/files/usr/bin/sh
# Bounded backoff: 1 2 4 8 16 30 s, reset after a run longer than 60 s. $1 = exit code (-1: signal), $2 = signal.
# runit waits for finish, so sleeping here delays the next start. Polls so `sv down` is not held up.
exec 2>&1
export PATH=/data/data/com.termux/files/usr/bin
sh ./reap @SITE@
wantdown() { case "$(cat supervise/stat 2>/dev/null)" in *"want down"*) return 0 ;; esac; return 1; }
# Requested stop or restart. force-stop ends with KILL, so the signal alone is not enough.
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
while [ $i -lt $d ]; do
  wantdown && exit 0
  sleep 1; i=$((i + 1))
done
```

## reap

```sh
#!/data/data/com.termux/files/usr/bin/sh
# $1 = site dir. Reads ./proc ("pid starttime", written by run before it execs the app as its own group leader).
# TERM, up to 5 s, then KILL. Exit 1 when something survives, so a second copy never starts.
SITE=$(cd "$1" 2>/dev/null && pwd -P) || exit 1
read -r pid start rest 2>/dev/null < ./proc || exit 0
case "$rest" in ?*) exit 0 ;; esac
case "$pid" in ''|*[!0-9]*|0*|1) exit 0 ;; esac
case "$start" in ''|*[!0-9]*) exit 0 ;; esac
stat() { read -r s 2>/dev/null < "/proc/$1/stat" || return 1; s=${s##*) }; set -- $s; state=$1 pgrp=$3; shift 19; begin=$1; }
leader() { stat "$pid" && [ "$begin" = "$start" ] && [ "$state" != Z ]; }
members() {
  ls -ld /proc/[0-9]*/cwd 2>/dev/null | while read -r line; do # one fork, not one per process
    [ "${line##* -> }" = "$SITE" ] || continue
    p=${line##*/proc/}; p=${p%%/*}
    [ "$p" = "$$" ] && continue
    stat "$p" && [ "$pgrp" = "$pid" ] && [ "$state" != Z ] && echo "$p"
  done
}
alive() { leader || [ -n "$(members)" ]; }
sig() {
  if leader; then
    if [ "$pgrp" = "$pid" ]; then kill -s "$1" -- "-$pid"; else kill -s "$1" "$pid"; fi
  else
    m=$(members); [ -n "$m" ] && kill -s "$1" $m
  fi 2>/dev/null
}
# The pid was recycled when it exists with another start time.
stat "$pid" && [ "$begin" != "$start" ] && exit 0
alive || exit 0
echo "killing orphan $pid"
sig TERM
end=$(($(date +%s) + 5))
while alive && [ "$(date +%s)" -lt "$end" ]; do sleep 0.5; done
end=$(($(date +%s) + 2))
while alive; do
  echo "orphan $pid ignored TERM, KILL"
  sig KILL
  [ "$(date +%s)" -ge "$end" ] && exit 1
  sleep 0.2
done
exit 0
```

## wd (draft, mostly UNTESTED)

```sh
#!/data/data/com.termux/files/usr/bin/sh
# Restarts runsvdir when it is dead. Logs only when acting. WD_* overrides exist for the isolated lab test only.
export PREFIX=/data/data/com.termux/files/usr HOME=/data/data/com.termux/files/home
export PATH=$PREFIX/bin TMPDIR=$PREFIX/tmp LANG=en_US.UTF-8 SHELL=$PREFIX/bin/bash
export LD_PRELOAD=$PREFIX/lib/libtermux-exec-ld-preload.so
export SVDIR=${WD_SVDIR:-$PREFIX/var/service} LOGDIR=${WD_LOGDIR:-$PREFIX/var/log}
PIDFILE=${WD_PIDFILE:-$PREFIX/var/run/service-daemon.pid}
STATE=${WD_STATE:-$HOME/.local/state/panel-termux-watchdog}
PG_CTL=${WD_PG_CTL:-pg_ctl}
umask 077
mkdir -p "$STATE" && cd / || exit 1
# flock -o: the flock process alone holds the lock, so a started runsvdir cannot inherit it.
[ "$1" = --locked ] || exec flock -n -o -E 0 "$STATE/lock" "$PREFIX/bin/sh" "$0" --locked
date +%s > "$STATE/last-run"
log() { echo "$(date '+%F %T') $*" >> "$STATE/log"; }
refuse() { log "not starting runsvdir: $*"; exit 1; }
runsvdir_alive() { ps -ww -eo args= | awk -v s="$SVDIR" '($1=="runsvdir" || $1 ~ /\/runsvdir$/) && $2==s{f=1} END{exit !f}'; }
runsvdir_alive && exit 0

ps -ww -eo pid=,ppid=,etimes=,args= > "$STATE/ps" || refuse "ps failed"
# fields of the process $1 in that snapshot: sets ppid age cmd, false when it is not running
find() { l=$(awk -v p="$1" '$1==p{$1="";print;exit}' "$STATE/ps"); [ -n "$l" ] || return 1; set -- $l; ppid=$1 age=$2; shift 2; cmd=$*; }
# runsv holds supervise/lock while it lives.
runsv_alive() { ! flock -n "$1/supervise/lock" true; }
for s in "$SVDIR"/*/; do
  s=${s%/}; n=${s##*/}
  [ -e "$s/down" ] && continue
  case "$n" in site-*|panel|cloudflared) continue ;; esac # their run script reaps its own orphan
  [ "$n" = sshd ] && continue # the way in: never touched
  [ -e "$s/supervise/lock" ] || continue
  runsv_alive "$s" && continue
  p=; read -r p 2>/dev/null < "$s/supervise/pid"
  [ -n "$p" ] || continue
  find "$p" || continue
  if [ "$n" = postgres ]; then
    dir=${cmd#postgres -D }
    [ "$ppid" = 1 ] && [ "$cmd" = "postgres -D $dir" ] && [ -f "$dir/postmaster.pid" ] || refuse "orphan $p of postgres is not proven"
    { read -r ppidf; read -r pdir; read -r pstart; } < "$dir/postmaster.pid"
    [ "$ppidf" = "$p" ] && [ "$pdir" = "$dir" ] || refuse "postmaster.pid does not name $p"
    off=$(( $(date +%s) - age - pstart )); [ "$off" -ge -5 ] && [ "$off" -le 5 ] || refuse "postgres $p start time differs by $off s"
    timeout 70 "$PG_CTL" -D "$dir" stop -m fast -w -t 60 >/dev/null 2>&1 || refuse "pg_ctl stop failed for $p"
    [ -d "/proc/$p" ] && refuse "postgres $p is still running"
    log "stopped orphan postgres $p"
    continue
  fi
  refuse "orphan $p of $n"
done

rm -f "$PIDFILE" # runsvdir is dead, so it is stale
setsid start-stop-daemon -S -b -m -p "$PIDFILE" -x "$PREFIX/bin/runsvdir" -d "$PREFIX" -- "$SVDIR" </dev/null >/dev/null 2>&1
i=0; while [ $i -lt 10 ]; do runsvdir_alive && { log "runsvdir was dead, started pid $(cat "$PIDFILE")"; exit 0; }; i=$((i+1)); sleep 0.5; done
log "FAILED to start runsvdir"; exit 1
```

## log/run

```sh
#!/data/data/com.termux/files/usr/bin/sh
exec /data/data/com.termux/files/usr/bin/svlogd -tt <log dir>
```
