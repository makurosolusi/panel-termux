#!/data/data/com.termux/files/usr/bin/sh
# shellcheck disable=SC2015,SC2016,SC2086,SC2235,SC2329 # word lists, functions called through ok, literal $ in stand-ins
# Phone lab of deploy/watchdog/panel-watchdog (PLAN/11 gate L9). REVIEW BEFORE RUNNING (PLAN/11 §3.5).
# Run it detached, with the output in a file, and do not log in or touch the phone's services meanwhile (about 5 min):
#   setsid nohup sh watchdog-lab.sh --run <path of panel-watchdog> > ~/watchdog-lab.out 2>&1 < /dev/null &
# After "STOP" the lab's processes are left running on purpose. Look at the output first, then: sh watchdog-lab.sh
# --cleanup. It ends lab processes only, through lab_kill (and lab_pg_stop for the throwaway postgres).
# Add `--reaper <PLAN/debate/11-runit-lab2-results.md>` for step 9: a site with the real run, finish and reap of lab 02.
# It needs watchdog-lab.reaper.sh next to this script.
# Everything is isolated in ~/sites-lab3: own PREFIX, HOME, SVDIR, logs, pid file and a throwaway postgres cluster
# without a TCP port. The stand-ins are copies of dash named panel, cloudflared, ... The real server is only read: its
# pids are recorded first and compared before and after every step; the first difference stops the lab.
# Every helper is a subshell ( ... ), so no variable crosses a function. The few that must exit the script (ok, finish,
# step, check_real) use names with their own prefix.
LAB=/data/data/com.termux/files/home/sites-lab3
REAL=/data/data/com.termux/files/usr
SV=$LAB/usr/var/service
PG=$LAB/usr/var/lib/postgresql
SERVICES="panel cloudflared postgres sshd site-lab"
umask 077

NAMES="$SERVICES mine pm2 site-real"
is_num() { case "$1" in '' | *[!0-9]* | 0?*) return 1 ;; esac; [ "${#1}" -le 15 ]; }
for t in 0 1 42 4194304; do is_num "$t" || { echo "is_num is broken: rejects $t" >&2; exit 2; }; done
for t in '' -1 +1 01 1a a1 '1 2' '*' 0x1 1234567890123456; do
  if is_num "$t"; then echo "is_num is broken: accepts $t" >&2; exit 2; fi
done
# The phone must not be killing processes by itself, or nothing seen here means anything.
preflight_android() (
  v=$(/system/bin/getprop persist.sys.fflag.override.settings_enable_monitor_phantom_procs) || v=unreadable
  [ "$v" = false ] || { echo "child process restrictions are not disabled (got '$v'): not running the lab" >&2; exit 2; }
)
MODE='' REAPER=''
if [ "$#:${1:-}:${3:-}" = 4:--run:--reaper ] && [ -f "$4" ]; then REAPER=$4; set -- "$1" "$2"; fi
case "$#:${1:-}" in 2:--run) [ -f "$2" ] && MODE=run ;; 1:--cleanup) MODE=cleanup ;; esac
[ -n "$MODE" ] || { echo "usage: sh watchdog-lab.sh --run <panel-watchdog> [--reaper <lab 02 results>] | --cleanup" >&2; exit 2; }
HERE=$(cd "$(dirname "$0")" && pwd)
export PATH=$REAL/bin
# shellcheck source=/dev/null
if [ -n "$REAPER" ]; then . "$HERE/watchdog-lab.reaper.sh" || exit 2; fi
if [ $MODE = run ]; then
  preflight_android || exit 2
  [ ! -e "$LAB" ] || { echo "$LAB exists: run --cleanup, then move it away" >&2; exit 2; }
  for t in awk cat cp cut dash date dd flock grep initdb kill mkdir mkfifo mv od pg_ctl ps readlink runsv runsvdir \
    service-daemon setsid sleep start-stop-daemon tail timeout tr wc; do
    [ -x "$REAL/bin/$t" ] || { echo "missing tool: $t" >&2; exit 2; }
  done
  mkdir "$LAB" && cp "$2" "$LAB/panel-watchdog" || exit 2
  echo "processes now: $(ps -eo pid= | wc -l)"
else
  [ -s "$LAB/real.pids" ] || { echo "no lab in $LAB" >&2; exit 2; }
fi
PASS=0

# --- readers -----------------------------------------------------------------------------------------------------
tick() ( # start tick of pid $1
  read -r s 2>/dev/null < "/proc/$1/stat" || exit 1
  # shellcheck disable=SC2086 # fields
  set -- ${s##*) }
  shift 19
  echo "$1"
)
cmdline() ( tr '\000' ' ' 2>/dev/null < "/proc/$1/cmdline" )
name_of() ( # no arguments: they may hold a token
  c=$(cmdline "$1")
  # shellcheck disable=SC2086 # words
  set -f; set -- $c
  if [ "$1" = runsv ]; then echo "$1 $2"; else echo "$1"; fi
)
same() ( [ -n "$2" ] && [ "$(tick "$1")" = "$2" ] ) # pid, tick
pid_of() ( read -r p 2>/dev/null < "$SV/$1/supervise/pid" && echo "$p" )
# Every process as "pid ppid args". A failing ps must never look like "nothing is running".
procs() ( p=$(ps -ww -eo pid=,ppid=,args=) && [ -n "$p" ] && echo "$p" || { echo "ps failed" >&2; exit 1; } )
# Lab processes, by command line. False when ps failed.
lab_runsvdir() ( l=$(procs) && echo "$l" | awk -v a="$LAB/usr/bin/runsvdir" -v b="$SV" '$3==a && $4==b{print $1}' )
lab_runsv() ( # of service $1
  l=$(procs) || exit 1
  echo "$l" | awk -v n="$1" '$3=="runsv" && $4==n && NF==4{print $1}' | while read -r p; do
    [ "$(readlink "/proc/$p/cwd")" != "$SV/$1" ] || echo "$p"
  done
)
lab_apps() ( l=$(procs) && echo "$l" | awk -v a="$LAB/bin/" 'index($3,a)==1 || $3=="./panel"{print $1, $3}' )

# --- the real server ---------------------------------------------------------------------------------------------
# runsvdir, its runsv, their children, and what pm2 runs. Not the short-lived children of panel, sshd or postgres, and
# nothing of a lab that is still there.
baseline_pids() ( awk '
  { pp[$1]=$2; n=split($3,a,"/"); c[$1]=a[n]; arg[$1]=$4 }
  END { for (p in pp) { q=pp[p]; g=pp[q]
    if (c[p]=="runsvdir" || c[p]=="runsv" || c[q]=="runsv" || (c[g]=="runsv" && arg[g]=="pm2")) print p } }' )
healthy() (
  grep -Eq '^[0-9]+ [0-9]+ ([^ ]*/)?runsvdir$' "$1" && grep -Eq '^[0-9]+ [0-9]+ ([^ ]*/)?sshd$' "$1"
)
real_now() (
  l=$(procs) || exit 1
  echo "$l" | baseline_pids | while read -r p; do
    case "$(readlink "/proc/$p/cwd")/" in /data/data/com.termux/files/home/sites-lab3/*) continue ;; esac
    t=$(tick "$p") && echo "$p $t $(name_of "$p")"
  done
)
baseline() {
  real_now > "$LAB/real.new" || exit 2
  cat "$LAB/real.new" >> "$LAB/real.pids"
  healthy "$LAB/real.new" ||
    { echo "the real server is not healthy (no runsvdir or sshd): not running the lab" >&2; exit 2; }
  echo "real processes:"; cat "$LAB/real.pids"
}
check_real() {
  [ -s "$LAB/real.pids" ] || { echo "STOP ($1): no list of real processes"; exit 3; }
  while read -r real_pid real_tick real_cmd; do
    same "$real_pid" "$real_tick" && continue
    echo "STOP ($1): real process $real_pid ($real_cmd) is gone"
    # Nothing more is signalled after an unexpected death.
    echo "lab processes are still running: look first, then run: sh watchdog-lab.sh --cleanup"
    exit 3
  done < "$LAB/real.pids"
  echo "  $(date +%T) real ok ($1)"
}

# --- the ONLY place that signals -----------------------------------------------------------------------------------
# $1 pid, $2 start tick, $3 command line prefix. SIGKILL to that one pid, after reading everything again. The lab paths
# are literals on purpose: no variable can widen what may be hit.
lab_kill() (
  [ $# = 3 ] || { echo "REFUSED: arguments"; exit 9; }
  case "$1" in '' | *[!0-9]* | 0* | 1) echo "REFUSED: pid '$1'"; exit 9 ;; esac
  case "$2" in '' | *[!0-9]*) echo "REFUSED: tick '$2'"; exit 9 ;; esac
  is_num "$1" && is_num "$2" || { echo "REFUSED: not a number"; exit 9; }
  [ -n "$3" ] || { echo "REFUSED: no command line"; exit 9; }
  [ -s /data/data/com.termux/files/home/sites-lab3/real.pids ] || { echo "REFUSED: no baseline"; exit 9; }
  while read -r k_real k_rest; do
    [ "$1" != "$k_real" ] || { echo "REFUSED: $1 is real ($k_rest)"; exit 9; }
  done < /data/data/com.termux/files/home/sites-lab3/real.pids || { echo "REFUSED: no baseline"; exit 9; }
  k_cmd=$(cmdline "$1")
  case "$k_cmd" in "$3"*) ;; *) echo "REFUSED: $1 is [$k_cmd], want [$3]"; exit 9 ;; esac
  case "$(readlink "/proc/$1/cwd")/" in
    /data/data/com.termux/files/home/sites-lab3/?*) ;;
    *) echo "REFUSED: folder of $1 is not the lab"; exit 9 ;;
  esac
  case "$k_cmd" in
    *runsvdir*)
      [ "$k_cmd" = "/data/data/com.termux/files/home/sites-lab3/usr/bin/runsvdir /data/data/com.termux/files/home/sites-lab3/usr/var/service " ] ||
        { echo "REFUSED: SVDIR of $1 is not the lab"; exit 9; } ;;
    postgres* | *sshd\ -D* | *sshd-session*) echo "REFUSED: never $k_cmd"; exit 9 ;;
  esac
  echo "  KILL $1 [$k_cmd]"
  [ "$(tick "$1")" = "$2" ] || { echo "REFUSED: $1 was recycled"; exit 9; }
  exec /data/data/com.termux/files/usr/bin/kill -s KILL "$1"
)

# The only other way anything ends: pg_ctl signals the pid in postmaster.pid, which may be stale and reused. So that pid
# must be our throwaway postgres: not real, exact command line and folder, started when line 3 says (within 10 s).
lab_pg_stop() (
  dir=/data/data/com.termux/files/home/sites-lab3/usr/var/lib/postgresql
  [ -s /data/data/com.termux/files/home/sites-lab3/real.pids ] || { echo "REFUSED: no baseline"; exit 9; }
  { read -r pid; IFS= read -r f_dir; read -r f_start; } 2>/dev/null < "$dir/postmaster.pid" ||
    { echo "REFUSED: postmaster.pid is unreadable"; exit 9; }
  is_num "$pid" && [ "$pid" -gt 1 ] && is_num "$f_start" && [ "$f_dir" = "$dir" ] ||
    { echo "REFUSED: postmaster.pid is malformed"; exit 9; }
  while read -r k_real k_rest; do
    [ "$pid" != "$k_real" ] || { echo "REFUSED: $pid is real ($k_rest)"; exit 9; }
  done < /data/data/com.termux/files/home/sites-lab3/real.pids
  want=$(printf 'postgres\n-D\n%s' "$dir")
  [ "$(tr '\000' '\n' 2>/dev/null < "/proc/$pid/cmdline")" = "$want" ] || { echo "REFUSED: $pid is not our postgres"; exit 9; }
  [ "$(readlink "/proc/$pid/cwd")" = "$dir" ] || { echo "REFUSED: folder of $pid is not the lab"; exit 9; }
  now=$(date +%s); now_tick=$(tick self); start=$(tick "$pid")
  is_num "$now" && is_num "$now_tick" && is_num "$start" || { echo "REFUSED: no start time of $pid"; exit 9; }
  off=$((now - (now_tick - start) / 100 - f_start))
  [ "$off" -ge -10 ] && [ "$off" -le 10 ] || { echo "REFUSED: $pid started at another time (off by $off s)"; exit 9; }
  echo "  pg_ctl stop $pid"
  exec /data/data/com.termux/files/usr/bin/pg_ctl -D "$dir" stop -m fast -w -t 60 >/dev/null 2>&1
)

# --- helpers -----------------------------------------------------------------------------------------------------
wd() ( # runs the watchdog in the lab
  env -i PATH="$REAL/bin" PREFIX="$LAB/usr" HOME="$LAB/home" SVDIR="$SV" LOGDIR="$LAB/usr/var/log" PROC_ROOT=/proc PANEL_WATCHDOG_TEST=1 \
    "$REAL/bin/dash" "$LAB/panel-watchdog" "$@"
  echo "  watchdog rc=$? $(tail -n 1 "$LAB/usr/var/log/panel-watchdog/log" 2>/dev/null)"
)
# A stand-in service: a copy of dash, blocked in a builtin read, with the argument $2.
stand_in() (
  mkdir -p "$SV/$1" && cp "$REAL/bin/dash" "$LAB/bin/$1" && mkfifo "$SV/$1/fifo" || exit 1
  echo 'read -r x <> "$LAB_FIFO"' > "$SV/$1/$2"
  printf '#!%s/bin/sh\nexport LAB_FIFO=%s/fifo\nexec %s/bin/%s %s\n' "$REAL" "$SV/$1" "$LAB" "$1" "$2" > "$SV/$1/run"
  chmod 700 "$SV/$1/run"
)
ok() { # $1 label, $2... a test
  ok_label=$1; shift
  if "$@"; then PASS=$((PASS + 1)); echo "  ok   $ok_label"; else echo "  FAIL $ok_label"; finish 1; fi
}
one_runsvdir() ( p=$(lab_runsvdir) && is_num "$p" ) # one line
no_runsvdir() ( p=$(lab_runsvdir) && [ -z "$p" ] )
pg_answers() ( # at most 10 s: it may still be starting
  i=0
  until "$REAL/bin/pg_ctl" -D "$PG" status -s; do
    [ $i -lt 10 ] || exit 1
    i=$((i + 1)); sleep 1
  done
)
# Each named service has a runsv and a live main process. At most 20 s.
up() (
  for n in "$@"; do
    i=0
    while [ -z "$(lab_runsv "$n")" ] || [ ! -d "/proc/$(pid_of "$n")/fd" ]; do
      [ $i -lt 20 ] || { echo "  $n is not up"; exit 1; }
      i=$((i + 1)); sleep 1
    done
  done
)
gone() ( ! same "$1" "$2" )
log_has() ( tail -n 1 "$LAB/usr/var/log/panel-watchdog/log" | grep -q "$1" )
# Signals every pid given on stdin ("pid" per line) with command line prefix $1. False when one was refused.
kill_each() (
  rc=0
  while read -r p; do lab_kill "$p" "$(tick "$p")" "$1" || rc=1; done
  exit $rc
)
# Ends the lab runsvdir, and the runsv of every named service.
fell() (
  rc=0
  lab_runsvdir > "$LAB/pids" && kill_each "$LAB/usr/bin/runsvdir $SV " < "$LAB/pids" || rc=1
  for n in "$@"; do
    lab_runsv "$n" > "$LAB/pids" && kill_each "runsv $n " < "$LAB/pids" || rc=1
  done
  sleep 1
  exit $rc
)
PM=$PG/postmaster.pid
# Makes postmaster.pid unproven by its start line only. Removing it, or another pid in it, makes postgres shut itself
# down at its next check (once a minute). Same length and one write without truncation, so no reader sees a half file.
put_pm() ( dd if="$1" of="$PM" conv=notrunc bs=4096 2>/dev/null )
spoil_pm() (
  cat "$PM" > "$LAB/pm.orig" && awk 'NR==3{$0="1000000000"} {print}' "$LAB/pm.orig" > "$LAB/pm.bad" &&
    [ "$(wc -c < "$LAB/pm.bad")" -eq "$(wc -c < "$PM")" ] && put_pm "$LAB/pm.bad"
)
restore_pm() (
  [ -s "$LAB/pm.orig" ] || exit 0
  read -r old < "$LAB/pm.orig"; new=''; read -r new 2>/dev/null < "$PM"
  if [ "$old" = "$new" ]; then put_pm "$LAB/pm.orig" || exit 1; fi # else a newer postgres: not ours to undo
  mv "$LAB/pm.orig" "$LAB/pm.done"
)
# Ends everything of the lab. Never stops at a refusal: it says so and goes on.
clean_lab() (
  restore_pm
  # shellcheck disable=SC2086
  fell $NAMES
  if [ -f "$PM" ]; then lab_pg_stop; fi
  lab_apps > "$LAB/left"
  while read -r p arg; do
    case "$(readlink "/proc/$p/cwd")/" in "$LAB"/*) ;; *) continue ;; esac # the real ./panel
    lab_kill "$p" "$(tick "$p")" "$arg"
  done < "$LAB/left"
  sleep 2
  echo "leftover lab processes:"
  l=$(procs) && echo "$l" | awk -v l="$LAB" -v me="$$" 'index($0,l) && $1!=me && $3!="awk" && $2!=me'
)
finish() { # exit code
  trap '' INT TERM HUP PIPE
  echo "== cleanup"
  check_real "before cleanup"
  clean_lab
  check_real "after cleanup"
  echo "passed checks: $PASS, $([ "$1" = 0 ] && echo DONE || echo "STOPPED EARLY"). Files stay in $LAB"
  exit "$1"
}
# The terminal or pipe may be gone: from here the output goes to a file.
interrupted() { exec >> "$LAB/interrupted.out" 2>&1; echo "interrupted"; finish 1; }
step() { echo "== $1"; check_real "before"; }

# --- setup -------------------------------------------------------------------------------------------------------
if [ $MODE = cleanup ]; then
  trap '' PIPE
  # A real process may have a new pid since: add today's to the list that is refused. Health is not required here.
  real_now >> "$LAB/real.pids" || { echo "ps failed: nothing done" >&2; exit 2; }
  clean_lab
  exit 0
fi
trap interrupted INT TERM HUP PIPE
baseline
mkdir -p "$SV" "$PG" "$LAB/bin" "$LAB/home/panel" "$LAB/home/sites" "$LAB/usr/tmp" "$LAB/usr/var/log" "$LAB/usr/lib"
ln -s "$REAL/bin" "$LAB/usr/bin"
for f in "$REAL"/lib/libtermux-exec*; do ln -s "$f" "$LAB/usr/lib/"; done
stand_in cloudflared tunnel && stand_in sshd listen && stand_in site-lab app || finish 1
mkdir "$SV/panel" && cp "$REAL/bin/dash" "$LAB/home/panel/panel" && mkfifo "$SV/panel/fifo" || finish 1
printf '#!%s/bin/sh\ncd %s/home/panel || exit 1\nexec ./panel 0<> %s/fifo\n' "$REAL" "$LAB" "$SV/panel" > "$SV/panel/run"
"$REAL/bin/initdb" -D "$PG" -U lab -A trust >/dev/null 2>&1 || { echo "initdb failed"; finish 1; }
printf "listen_addresses = ''\nunix_socket_directories = '%s'\nport = 54329\nshared_buffers = 1MB\n" "$LAB/usr/tmp" >> "$PG/postgresql.conf"
mkdir "$SV/postgres"
printf '#!%s/bin/sh\nexec postgres -D %s\n' "$REAL" "$PG" > "$SV/postgres/run"
chmod 700 "$SV/panel/run" "$SV/postgres/run"
each() ( for e_n in $SERVICES; do "$@" "$e_n" || exit 1; done )
remember() ( for r_n in $SERVICES; do p=$(pid_of "$r_n"); echo "$p $(tick "$p")" > "$LAB/was.$r_n"; done )
kept() ( read -r p t < "$LAB/was.$1" && same "$p" "$t" )
ended() ( read -r p t < "$LAB/was.$1" && gone "$p" "$t" )

# --- tests -------------------------------------------------------------------------------------------------------
step "0 the REAL server, dry run (read only): it must see the real runsvdir"
env -i PATH="$REAL/bin" "$REAL/bin/dash" "$LAB/panel-watchdog" --dry-run > "$LAB/dry.out"; cat "$LAB/dry.out"
ok "sees the live real runsvdir" grep -q '^runsvdir [0-9]* is alive: nothing to do$' "$LAB/dry.out"
check_real "after"

step "0b everything else is refused a signal"
# Start tick 1 on purpose: even a broken check could not send this signal.
for bad in "" 0 1 -1 012 "$$" $(cut -d' ' -f1 "$LAB/real.pids"); do
  out=$(lab_kill "$bad" 1 "$(cmdline "$bad" 2>/dev/null)") && { echo "  FAIL not refused: $bad"; finish 1; }
  case "$bad:$out" in
    [2-9]*REFUSED*" is real "* | 1?*REFUSED*" is real "* | "$$":*REFUSED* | :*REFUSED* | 0*REFUSED* | 1:*REFUSED* | -1:*REFUSED*) ;;
    *) echo "  FAIL wrong reason for $bad: $out"; finish 1 ;;
  esac
done
echo "  ok   all refused"
check_real "after"

step "1 cold start"
wd; ok "one runsvdir" one_runsvdir; ok "services up" up $SERVICES
ok "lock is free" flock -n "$LAB/usr/var/log/panel-watchdog/lock" true
check_real "after"

step "2 alive: no action"
remember; wd; ok "one runsvdir" one_runsvdir; ok "all pids kept" each kept
check_real "after"

step "3 only runsvdir dies: degraded, nothing is started"
fell || finish 1
wd; ok "no runsvdir" no_runsvdir; ok "all pids kept" each kept; ok "logged" log_has 'degraded: runsvdir is dead'
ok "stamp" test -e "$LAB/usr/var/log/panel-watchdog/degraded"
check_real "after"

step "4 runsvdir and all runsv die: dry run changes nothing"
fell $SERVICES || finish 1
wd --dry-run; ok "still no runsvdir" no_runsvdir; ok "all pids kept" each kept
check_real "after"

step "5 the same state: postmaster.pid unproven, refuse before anything is stopped"
spoil_pm || finish 1
wd; ok "no runsvdir" no_runsvdir; ok "all pids kept" each kept; ok "logged" log_has 'postgres: orphan'
restore_pm || finish 1
check_real "after"

step "6 the same state (the incident): two watchdogs at once, in a session that ends; runsvdir survives it"
setsid -w "$REAL/bin/dash" -c 'for i in 1 2; do env -i PATH="$1/bin" PREFIX="$2/usr" HOME="$2/home" \
  SVDIR="$2/usr/var/service" LOGDIR="$2/usr/var/log" PROC_ROOT=/proc PANEL_WATCHDOG_TEST=1 \
  "$1/bin/dash" "$2/panel-watchdog" & done; wait' launcher "$REAL" "$LAB"
ok "one runsvdir" one_runsvdir
for n in panel postgres cloudflared; do ok "$n: orphan ended" ended "$n"; done
for n in sshd site-lab; do ok "$n: orphan untouched" kept "$n"; done
ok "services up" up $SERVICES
ok "postgres answers" pg_answers
ok "logged" log_has 'stopped orphans: cloudflared [0-9]* panel [0-9]* postgres [0-9]*'
check_real "after"

step "6b the launcher's session is gone for 60 s: the same runsvdir is alive"
surv_pid=$(lab_runsvdir); surv_tick=$(tick "$surv_pid")
sleep 60
ok "same runsvdir" same "$surv_pid" "$surv_tick"; ok "one runsvdir" one_runsvdir; ok "services up" up $SERVICES
check_real "after"

step "7 unknown and pm2 orphans: refuse, nothing stopped; with down: skipped"
for lab_svc in mine pm2; do
  stand_in "$lab_svc" app || finish 1
  sleep 6; ok "$lab_svc up" up "$lab_svc"; remember
  fell $SERVICES "$lab_svc" || finish 1
  wd; ok "no runsvdir" no_runsvdir; ok "all pids kept" each kept; ok "logged" log_has "$lab_svc: orphan"
  : > "$SV/$lab_svc/down"; wd; ok "one runsvdir" one_runsvdir; ok "services up" up $SERVICES
  check_real "after $lab_svc"
done

step "8 stale pid file that names a live process"
remember; fell $SERVICES || finish 1
pid_of site-lab > "$LAB/usr/var/run/service-daemon.pid"
wd; ok "one runsvdir" one_runsvdir; ok "services up" up $SERVICES; ok "site untouched" kept site-lab
check_real "after"

if [ -n "$REAPER" ]; then reaper_step; fi
finish 0
