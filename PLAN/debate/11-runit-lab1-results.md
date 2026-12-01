# runit lab, 2026-12-01: STOPPED, cutover not done

## Incident
Wave 1 (before 07:50:33): real runsvdir 21738 and runsv postgres were already gone in my first listing.
Wave 2 (pm2's last log line 07:56:28, first panel no_daemon 07:57:08): pm2-runtime vanished. By the 07:58:59 listing so had pm2-logrotate, runsv sshd/pm2/panel/cloudflared/ssh-agent and the sshd listener. Their exact times are unknown.
Their logs show no shutdown lines and their children survived, consistent with SIGKILL (inference).
Wave 3 (08:01:06 to 08:01:30): lab runsvdir and runsv site-lab vanished with 29 processes; clean.sh reported "runsv not running" on its first command.

Cause UNPROVEN. Candidate: Android phantom-process trimming (35 processes at baseline, 43 with the lab running).
Against a simple count of ours > 32: wave 3 happened at 29 (the limit may count other apps, which we cannot see).
My lab load (fork-heavy old killown, parallel with ssh sessions) very plausibly contributed to wave 2.
logcat readable only for our uid, no kill lines found. Phantom setting NOT readable (SecurityException).

## Commands before wave 1 was seen
ssh master, mkdir ~/sites-lab/tools, scp base.sh look.sh, then base.sh (read-only), all around 07:50:30. look.sh ran after the listing. None signals a process.
All kill -9 targets: 27992 27897 27896 29613 30187 28847 27890 3659 7210 16636, each logged with a sites-lab cmdline.
killown signalled only 28249 29245 3323 16556 (lab apps). L5 group kills ran about 08:00, after wave 2.
One careless overlap: new killown.sh was copied over while tests3c.sh was still running.

## Evidence caveats
t1 "T3 recovered in 32 ms" is a false positive: the orphan answered. That run had `down` present, so nothing restarted the app.
t3b T8 (old cwd+ppid killown): orphan still alive after 14 s, bound was not wall clock. Fixed, t3c passed.
t6 (chpst -P, pid+starttime): every app start failed with "chpst: fatal: unable to run: ./app.sh: file does not exist". Cause not found.
Consequently the new killown.sh (pid+starttime) has NEVER been exercised, and chpst/grun/L1 evidence is void.
t6 "L3 grun" pid lines are finish processes, not apps.
Watchdog was used only as a runsvdir starter in t3b T9. tests4 and tests5 (watchdog and postgres branches) never ran.

Raw outputs are next to this file: baseline.txt look.txt t2.out t3.out t3b.out t3c.out t6.out clean.out final.txt (t1 is in the task output).

## Rollback
No real service file was changed, so nothing to roll back. ~/sites-lab (files only) is left over.
Recover supervision (needs a decision, not run): panel, cloudflared, postgres and pm2 apps are orphans; a plain runsvdir start gives
port-conflict loops for panel and postgres, a second cloudflared connector, and pm2 would kill and restart both apps.

## Scripts (none installed)

### run.site-lab

    #!/data/data/com.termux/files/usr/bin/sh
    exec 2>&1
    export HOME=/data/data/com.termux/files/home
    SITE=$HOME/sites-lab/site
    date +%s.%N >> $HOME/sites-lab/starts
    /data/data/com.termux/files/usr/bin/sh $HOME/sites-lab/tools/killown.sh "$PWD/proc" "$SITE" || exit 1
    read -r s < /proc/$$/stat; s=${s##*) }; set -- $s; shift 19
    echo "$$ $1" > proc
    cd "$SITE" || exit 1
    exec chpst -P ./app.sh

### finish

    #!/data/data/com.termux/files/usr/bin/sh
    # Bounded backoff: 1 2 4 8 16 30 s, reset after a run longer than 60 s. $1 = exit code (-1: signal), $2 = signal.
    # runit waits for finish, so sleeping here delays the next start. Polls so `sv down` is not held up.
    [ "$2" = 15 ] && { rm -f backoff; exit 0; } # requested stop or restart
    now=$(date +%s); last=0; n=0
    [ -f backoff ] && read last n < backoff
    case "$last$n" in *[!0-9]*|'') last=0; n=0 ;; esac
    [ $((now - last)) -gt 60 ] && n=0
    d=1; i=0; while [ $i -lt $n ]; do d=$((d * 2)); i=$((i + 1)); done
    [ $d -gt 30 ] && d=30
    n=$((n + 1)); [ $n -gt 6 ] && n=6
    echo "$((now + d)) $n" > backoff
    echo "exit $1 signal $2, restarting in ${d}s"
    i=0
    while [ $i -lt $d ]; do
      case "$(cat supervise/stat 2>/dev/null)" in *"want down"*) exit 0 ;; esac
      sleep 1; i=$((i + 1))
    done

### logrun

    #!/data/data/com.termux/files/usr/bin/sh
    pwd=${PWD%/*}
    service=${pwd##*/}
    mkdir -p "$LOGDIR/sv/$service"
    # A kill -9'd runsv leaves the old svlogd orphaned, holding the log lock. The run script restarts it.
    exec svlogd -tt "$LOGDIR/sv/$service"

### killown.sh

    # Reaps what a kill -9'd runsv left behind. $1 = file "pid starttime" written by run before exec (the app is its
    # own process-group leader), $2 = site dir. Kills only: the group of that exact process, or, when the leader is
    # gone, members of that group whose cwd is the site dir. TERM, up to 5 s, then KILL; exit 1 when something survives.
    SITE=$(cd "$2" 2>/dev/null && pwd -P) || exit 1
    read -r pid start 2>/dev/null < "$1" || exit 0
    case "$pid" in ''|*[!0-9]*|0|1) exit 0 ;; esac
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
    # The pid was recycled when it exists with another start time.
    stat "$pid" && [ "$begin" != "$start" ] && exit 0
    alive() { leader || [ -n "$(members)" ]; }
    alive || exit 0
    sig() { if leader && [ "$pgrp" = "$pid" ]; then /data/data/com.termux/files/usr/bin/kill -s "$1" -- "-$pid"; elif leader; then kill -"$1" "$pid"; fi; m=$(members); [ -n "$m" ] && kill -"$1" $m; } 2>/dev/null
    echo "killing orphan $pid"
    sig TERM
    end=$(($(date +%s) + 5))
    while alive && [ "$(date +%s)" -lt $end ]; do sleep 0.2; done
    end=$(($(date +%s) + 2))
    while alive; do
      echo "orphan $pid ignored TERM, KILL"
      sig KILL
      [ "$(date +%s)" -ge $end ] && exit 1
      sleep 0.2
    done
    exit 0

### panel-termux-watchdog

    #!/data/data/com.termux/files/usr/bin/sh
    # Restarts runsvdir when it is dead. Run every 15 min by termux-job-scheduler (job 8801). Logs only when acting.
    # WD_* overrides exist for the isolated lab test only.
    export PREFIX=/data/data/com.termux/files/usr HOME=/data/data/com.termux/files/home
    export PATH=$PREFIX/bin TMPDIR=$PREFIX/tmp LANG=en_US.UTF-8 SHELL=$PREFIX/bin/bash
    export LD_PRELOAD=$PREFIX/lib/libtermux-exec-ld-preload.so
    export SVDIR=${WD_SVDIR:-$PREFIX/var/service} LOGDIR=${WD_LOGDIR:-$PREFIX/var/log}
    PIDFILE=${WD_PIDFILE:-$PREFIX/var/run/service-daemon.pid}
    STATE=${WD_STATE:-$HOME/.local/state/panel-termux-watchdog}
    umask 077
    mkdir -p "$STATE" && cd / || exit 1
    exec 9>"$STATE/lock"
    flock -n 9 || exit 0
    date +%s > "$STATE/last-run"
    log() { echo "$(date '+%F %T') $*" >> "$STATE/log"; }
    cmd() { tr '\0' ' ' < "/proc/$1/cmdline" 2>/dev/null; }
    ppid() { awk '/^PPid/{print $2}' "/proc/$1/status" 2>/dev/null; }
    runsvdir_alive() {
      for d in /proc/[0-9]*; do
        case "$(cmd ${d#/proc/})" in "runsvdir $SVDIR "*|"$PREFIX/bin/runsvdir $SVDIR "*) return 0 ;; esac
      done
      return 1
    }
    runsv_alive() { # $1 = service name
      for d in /proc/[0-9]*; do
        [ "$(cmd ${d#/proc/})" = "runsv $1 " ] && [ "$(readlink $d/cwd)" = "$SVDIR/$1" ] && return 0
      done
      return 1
    }
    
    # A missing Termux app must not stop the watchdog.
    timeout -k 2 10 termux-wake-lock </dev/null >/dev/null 2>&1 9>&-
    runsvdir_alive && exit 0
    
    # A service whose runsv died can have left its main process running. A second copy would crash-loop.
    for s in "$SVDIR"/*/; do
      n=$(basename "$s")
      [ -f "$s/down" ] && continue
      case "$n" in site-*) continue ;; esac # their run script cleans up its own orphans
      runsv_alive "$n" && continue
      p=$(cat "$s/supervise/pid" 2>/dev/null)
      [ -n "$p" ] && [ "$(ppid "$p")" = 1 ] || continue
      c=$(cmd "$p")
      # A recycled pid: another process of ours is now a ppid-1 daemon. Those are runit's own.
      case "$c" in "runsv "*|"svlogd "*|*runsvdir*) continue ;; esac
      case "$c" in
        "postgres -D "*)
          dir=${c#postgres -D }; dir=${dir% }
          if [ "$(head -n1 "$dir/postmaster.pid" 2>/dev/null)" = "$p" ] && timeout 70 pg_ctl -D "$dir" stop -m fast -w -t 60 >/dev/null 2>&1 9>&-; then
            log "stopped orphan postgres $p ($n)"
            continue
          fi ;;
      esac
      log "not starting runsvdir: orphan main process $p of $n would make it crash-loop"
      exit 1
    done
    
    rm -f "$PIDFILE" # nothing of ours is running, so it is stale (or its pid was recycled)
    # same command as `service-daemon start`; setsid detaches it from any terminal or ssh session
    setsid start-stop-daemon -S -b -m -p "$PIDFILE" -x "$PREFIX/bin/runsvdir" -d "$PREFIX" -- "$SVDIR" </dev/null >/dev/null 2>&1 9>&-
    i=0; while [ $i -lt 10 ]; do runsvdir_alive && { log "runsvdir was dead, started pid $(cat "$PIDFILE")"; exit 0; }; i=$((i+1)); sleep 0.5; done
    log "FAILED to start runsvdir"; exit 1
