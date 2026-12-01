#!/data/data/com.termux/files/usr/bin/sh
# shellcheck disable=SC2015,SC2016,SC2086,SC2235,SC2329,SC2034 # word lists, functions called through ok, literal $ in stand-ins
# Phone lab of the site scripts and the watchdog (PLAN/11 gates L9, L12). NOT RUN YET. REVIEW BEFORE RUNNING (§3.5).
# On the computer:  bun scripts/phone-lab/runit-lab.emit.ts lab4   then copy lab4 and runit-lab.*.sh to the phone.
# On the phone, detached, without other work on it meanwhile (about 20 min):
#   setsid nohup sh runit-lab.sh --run <path of lab4> > ~/runit-lab.out 2>&1 < /dev/null &
# After "STOP" the lab's processes are left running on purpose. Look at the output first, then: sh runit-lab.sh --cleanup.
# Everything is isolated in ~/sites-lab4: own PREFIX, HOME, SVDIR, logs, pid file and a throwaway postgres cluster
# without a TCP port. The stand-ins are copies of dash named panel, cloudflared, ... The real server is only read: its
# pids are recorded first and compared before and after every step; the first difference stops the lab.
# What ends a process here: lab_kill and lab_pg_stop below, `sv` on the lab's folders (lab_sv), and the site's own
# finish/reap, which is under test. Helpers are subshells ( ... ), so no variable crosses a function; the few that must
# exit the script (ok, finish, step, check_real) use names with their own prefix.
LAB=/data/data/com.termux/files/home/sites-lab4
REAL=/data/data/com.termux/files/usr
SV=$LAB/usr/var/service
PG=$LAB/usr/var/lib/postgresql
LOGS=$LAB/usr/var/log
PM=$PG/postmaster.pid
SERVICES="panel cloudflared postgres sshd"
NAMES="$SERVICES site-lab"
umask 077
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
MODE=''
case "$#:${1:-}" in 2:--run) [ -d "$2" ] && MODE=run ;; 1:--cleanup) MODE=cleanup ;; esac
[ -n "$MODE" ] || { echo "usage: sh runit-lab.sh --run <emitted folder> | --cleanup" >&2; exit 2; }
HERE=$(cd "$(dirname "$0")" && pwd)
export PATH=$REAL/bin
if [ $MODE = run ]; then
  preflight_android || exit 2
  [ ! -e "$LAB" ] || { echo "$LAB exists: run --cleanup, then move it away" >&2; exit 2; }
  for t in awk bash cat cp cut dash date flock grep initdb kill mkdir mkfifo mv pg_ctl ps readlink runsv runsvdir \
    service-daemon setsid sleep start-stop-daemon sv svlogd tail timeout tr wc; do
    [ -x "$REAL/bin/$t" ] || { echo "missing tool: $t" >&2; exit 2; }
  done
  for t in panel-watchdog panel/finish panel/log/run cloudflared/log/run site-lab/run site-lab/finish site-lab/reap \
    site-lab/log/run site-lab/cwd; do
    [ -s "$2/$t" ] || { echo "not emitted: $t" >&2; exit 2; }
  done
  # The emitter refused this already; the folder may have changed since. grep: 0 = found, 1 = not, 2 = error.
  grep -rqE '/files/usr/var/(service|log)|home/sites/' "$2"
  [ $? = 1 ] || { echo "an emitted file names the real server (or cannot be read): not running the lab" >&2; exit 2; }
  mkdir "$LAB" && cp -R "$2" "$LAB/emitted" || exit 2
  cp "$HERE/runit-lab.sh" "$HERE/runit-lab.steps.sh" "$LAB/" || exit 2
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
  if [ "$1" = runsv ]; then printf '%s %s\n' "$1" "$2"; else printf '%s\n' "$1"; fi
)
same() ( [ -n "$2" ] && [ "$(tick "$1")" = "$2" ] ) # pid, tick
pid_of() ( read -r p 2>/dev/null < "$SV/$1/supervise/pid" && echo "$p" )
# Every process as "pid ppid args". A failing ps must never look like "nothing is running".
procs() ( p=$(ps -ww -eo pid=,ppid=,args=) && [ -n "$p" ] && printf '%s\n' "$p" || { echo "ps failed" >&2; exit 1; } )
# Lab processes, by command line. False when ps failed.
lab_runsvdir() ( l=$(procs) && printf '%s\n' "$l" | awk -v a="$LAB/usr/bin/runsvdir" -v b="$SV" '$3==a && $4==b{print $1}' )
lab_runsv() ( # of service $1
  l=$(procs) || exit 1
  printf '%s\n' "$l" | awk -v n="$1" '$3=="runsv" && $4==n && NF==4{print $1}' | while read -r p; do
    case "$(readlink "/proc/$p/cwd")" in "$SV/$1" | "$SV/.$1.gone") echo "$p" ;; esac
  done
)
lab_apps() ( l=$(procs) && printf '%s\n' "$l" | awk -v a="$LAB/bin/" 'index($3,a)==1 || $3=="./panel"{print $1, $3}' )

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
  printf '%s\n' "$l" | baseline_pids | while read -r p; do
    case "$(readlink "/proc/$p/cwd")/" in /data/data/com.termux/files/home/sites-lab4/*) continue ;; esac
    t=$(tick "$p") && printf '%s %s %s\n' "$p" "$t" "$(name_of "$p")"
    : # a process that has just ended is no error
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
    printf 'STOP (%s): real process %s (%s) is gone\n' "$1" "$real_pid" "$real_cmd"
    # Nothing more is signalled after an unexpected death.
    echo "lab processes are still running: look first, then run: sh runit-lab.sh --cleanup"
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
  [ -s /data/data/com.termux/files/home/sites-lab4/real.pids ] || { echo "REFUSED: no baseline"; exit 9; }
  while read -r k_real k_rest; do
    [ "$1" != "$k_real" ] || { printf 'REFUSED: %s is real (%s)\n' "$1" "$k_rest"; exit 9; }
  done < /data/data/com.termux/files/home/sites-lab4/real.pids || { echo "REFUSED: no baseline"; exit 9; }
  k_cmd=$(cmdline "$1")
  case "$k_cmd" in "$3"*) ;; *) printf 'REFUSED: %s is [%s], want [%s]\n' "$1" "$k_cmd" "$3"; exit 9 ;; esac
  case "$(readlink "/proc/$1/cwd")/" in
    /data/data/com.termux/files/home/sites-lab4/?*) ;;
    *) echo "REFUSED: folder of $1 is not the lab"; exit 9 ;;
  esac
  case "$k_cmd" in
    *runsvdir*)
      [ "$k_cmd" = "/data/data/com.termux/files/home/sites-lab4/usr/bin/runsvdir /data/data/com.termux/files/home/sites-lab4/usr/var/service " ] ||
        { echo "REFUSED: SVDIR of $1 is not the lab"; exit 9; } ;;
    postgres* | *sshd\ -D* | *sshd-session*) printf 'REFUSED: never %s\n' "$k_cmd"; exit 9 ;;
  esac
  printf '  KILL %s [%s]\n' "$1" "$k_cmd"
  [ "$(tick "$1")" = "$2" ] || { echo "REFUSED: $1 was recycled"; exit 9; }
  exec /data/data/com.termux/files/usr/bin/kill -s KILL "$1"
)

# The only other way anything ends: pg_ctl signals the pid in postmaster.pid, which may be stale and reused. So that pid
# must be our throwaway postgres: not real, exact command line and folder, started when line 3 says (within 10 s).
lab_pg_stop() (
  dir=/data/data/com.termux/files/home/sites-lab4/usr/var/lib/postgresql
  [ -s /data/data/com.termux/files/home/sites-lab4/real.pids ] || { echo "REFUSED: no baseline"; exit 9; }
  { read -r pid; IFS= read -r f_dir; read -r f_start; } 2>/dev/null < "$dir/postmaster.pid" ||
    { echo "REFUSED: postmaster.pid is unreadable"; exit 9; }
  is_num "$pid" && [ "$pid" -gt 1 ] && is_num "$f_start" && [ "$f_dir" = "$dir" ] ||
    { echo "REFUSED: postmaster.pid is malformed"; exit 9; }
  while read -r k_real k_rest; do
    [ "$pid" != "$k_real" ] || { printf 'REFUSED: %s is real (%s)\n' "$pid" "$k_rest"; exit 9; }
  done < /data/data/com.termux/files/home/sites-lab4/real.pids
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

# sv on the lab only: $1 action, $2 folder below the lab's SVDIR. The literal path is the whole point.
lab_sv() (
  case "$2" in site-lab | .site-lab.gone) ;; *) echo "REFUSED: sv $1 $2"; exit 9 ;; esac
  cd /data/data/com.termux/files/home/sites-lab4 || exit 2 # sv opens ".", and Android does not let us read "/"
  exec /data/data/com.termux/files/usr/bin/sv -w 15 "$1" "/data/data/com.termux/files/home/sites-lab4/usr/var/service/$2"
)

# --- helpers -----------------------------------------------------------------------------------------------------
# $@ with the lab's environment only.
in_lab() (
  exec env -i PATH="$REAL/bin" PREFIX="$LAB/usr" HOME="$LAB/home" SVDIR="$SV" LOGDIR="$LOGS" PROC=/proc PANEL_WATCHDOG_TEST=1 "$@"
)
wd() (
  in_lab "$REAL/bin/dash" "$LAB/emitted/panel-watchdog"
  printf '  watchdog rc=%s %s\n' "$?" "$(tail -n 1 "$LOGS/panel-watchdog/log" 2>/dev/null)"
)
cold_start() ( in_lab "$REAL/bin/setsid" "$REAL/bin/service-daemon" start </dev/null >/dev/null 2>&1 )
ok() { # $1 label, $2... a test
  ok_label=$1; shift
  if "$@"; then PASS=$((PASS + 1)); printf '  ok   %s\n' "$ok_label"; else printf '  FAIL %s\n' "$ok_label"; finish 1; fi
}
# Waits until the test $2... is true, at most $1 s.
within() ( n=$1; shift; i=0; until out=$("$@"); do [ $i -lt "$n" ] || { printf '%s\n' "$out"; exit 1; }; i=$((i + 1)); sleep 1; done )
not() ( ! "$@" )
# Exactly $1 lab processes have the command line $2 (its beginning). False when ps failed.
count() (
  l=$(lab_list) || exit 1
  n=$(printf '%s\n' "$l" | C="$2 " awk '{ s = $0 " "; sub(/^[0-9]+ /, "", s); if (index(s, ENVIRON["C"]) == 1) n++ } END { print n + 0 }')
  [ "$n" = "$1" ] || { printf '       %s processes of [%s]\n' "$n" "$2"; exit 1; }
)
# "pid args" of every process that works below the lab's folder. $$ is this script, wherever it works.
lab_list() ( l=$(procs) && printf '%s\n' "$l" | while read -r p _ args; do
  case "$(readlink "/proc/$p/cwd")/" in "$LAB"/*) printf '%s %s\n' "$p" "$args" ;; esac
done )
one_runsvdir() ( p=$(lab_runsvdir) && is_num "$p" ) # one line
no_runsvdir() ( p=$(lab_runsvdir) && [ -z "$p" ] )
pg_answers() ( "$REAL/bin/pg_ctl" -D "$PG" status -s )
main_up() ( p=$(pid_of "$1") && is_num "$p" && [ -d "/proc/$p/fd" ] )
# Each named service has a runsv and a live main process. At most 20 s.
supervised() ( is_num "$(lab_runsv "$1")" && main_up "$1" )
up() ( for n in "$@"; do within 20 supervised "$n" || { printf '  %s is not up\n' "$n"; exit 1; }; done )
gone() ( ! same "$1" "$2" )
log_has() ( tail -n 1 "$LOGS/panel-watchdog/log" | grep -q "$1" )
# Signals every pid given on stdin ("pid" per line) with command line prefix $1. False when one was refused.
kill_each() ( rc=0; while read -r p; do lab_kill "$p" "$(tick "$p")" "$1" || rc=1; done; exit $rc )
# Ends the runsv of every named service; the lab's runsvdir first with fell.
fell_runsv() (
  rc=0
  for n in "$@"; do lab_runsv "$n" > "$LAB/pids" && kill_each "runsv $n " < "$LAB/pids" || rc=1; done
  exit $rc
)
fell() (
  rc=0
  lab_runsvdir > "$LAB/pids" && kill_each "$LAB/usr/bin/runsvdir $SV " < "$LAB/pids" || rc=1
  fell_runsv "$@" || rc=1
  sleep 1
  exit $rc
)
# Ends everything of the lab. Never stops at a refusal: it says so and goes on.
clean_lab() (
  fell $NAMES
  if [ -f "$PM" ]; then lab_pg_stop; fi
  lab_apps > "$LAB/left"
  while read -r p arg; do
    case "$(readlink "/proc/$p/cwd")/" in "$LAB"/*) ;; *) continue ;; esac # the real ./panel
    lab_kill "$p" "$(tick "$p")" "$arg"
  done < "$LAB/left"
  within 45 nothing_left # a finish may still poll, a log/run reads the end of its pipe
  echo "leftover lab processes:"
  lab_list
)
nothing_left() ( l=$(lab_list) && [ -z "$l" ] )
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
step() { printf '== %s\n' "$1"; check_real "before"; }

if [ $MODE = cleanup ]; then
  trap '' PIPE
  cd / || exit 2
  # A real process may have a new pid since: add today's to the list that is refused. Health is not required here.
  real_now >> "$LAB/real.pids" || { echo "ps failed: nothing done" >&2; exit 2; }
  clean_lab
  exit 0
fi
trap interrupted INT TERM HUP PIPE
baseline
cd / || exit 2
. "$LAB/runit-lab.steps.sh"
finish 0
