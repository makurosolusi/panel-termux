# shellcheck shell=dash disable=SC2015,SC2016,SC2034,SC2086,SC2154,SC2329 # sourced by runit-lab.sh, which has the helpers
# The steps: A the generated site scripts, B the watchdog, C both together. Every claim is an exact process count.

# --- setup -------------------------------------------------------------------------------------------------------
mkdir -p "$SV" "$PG" "$LAB/bin" "$LAB/home/panel" "$LAB/www" "$LAB/usr/tmp" "$LAB/usr/lib" "$LOGS/sv/site-lab" || finish 1
ln -s "$REAL/bin" "$LAB/usr/bin"
for f in "$REAL"/lib/libtermux-exec*; do ln -s "$f" "$LAB/usr/lib/"; done
for n in site-lab site-kid cloudflared sshd; do cp "$REAL/bin/dash" "$LAB/bin/$n" || finish 1; done
cp "$REAL/bin/dash" "$LAB/home/panel/panel" && mkfifo "$LAB/fifo" "$LAB/fifo.cf" "$LAB/fifo.kid" || finish 1
# The apps block in a builtin read of a fifo they hold open themselves: no children, no CPU.
printf 'trap "" TERM\nwhile :; do read -r x; done <> %s/fifo.kid\n' "$LAB" > "$LAB/www/kid"
cat > "$LAB/www/app" <<EOF
ls -l /proc/\$\$/fd > $LAB/fds.\$\$
printf '%s' "\$LAB_VALUE" > $LAB/value.\$\$
[ ! -e $LAB/ignore-term ] || trap '' TERM
if [ -e $LAB/with-kid ]; then $LAB/bin/site-kid kid & fi
while :; do read -r x; done <> $LAB/fifo
EOF
# panel and sshd refuse while another copy has their "port"; cloudflared never refuses.
for n in panel sshd; do
  cat > "$LAB/home/$n.listen" <<EOF
exec 8> $LAB/port.$n
flock -n 8 || exit 1
while :; do read -r x; done <> $LAB/fifo
EOF
done
cp "$LAB/home/panel.listen" "$LAB/home/panel/listen"
# 200 KB at the start is more than a pipe holds: "burst" appears only when somebody reads.
cat > "$LAB/home/tunnel" <<EOF
i=0; while [ \$i -lt 200 ]; do printf '%01000d\n' \$i; i=\$((i + 1)); done
echo done > $LAB/burst.\$\$
while read -r x; do echo "line \$x"; done <> $LAB/fifo.cf
EOF
"$REAL/bin/initdb" -D "$PG" -U lab -A trust >/dev/null 2>&1 || { echo "initdb failed"; finish 1; }
printf "listen_addresses = ''\nunix_socket_directories = '%s'\nport = 54329\nshared_buffers = 1MB\n" "$LAB/usr/tmp" >> "$PG/postgresql.conf"
# Built outside $SV and renamed, so runsvdir never sees half a folder.
build() ( # service $1, run command $2
  mkdir -p "$LAB/built/$1" && { [ ! -d "$LAB/emitted/$1" ] || cp -R "$LAB/emitted/$1/." "$LAB/built/$1/"; } &&
    { [ -z "$2" ] || printf '#!%s/bin/sh\nexec 2>&1\n%s\n' "$REAL" "$2" > "$LAB/built/$1/run"; } && chmod 700 "$LAB/built/$1/run" &&
    mv "$LAB/built/$1" "$SV/$1"
)
P=$SV/site-lab
APP="$LAB/bin/site-lab app"
KID="$LAB/bin/site-kid kid"
site_pid() ( read -r p _ < "$P/proc" && is_num "$p" && echo "$p" )
# Exactly one copy: the one in proc, supervised, its own group leader, and not the pid $1.
one_site() (
  count 1 "$APP" || exit 1
  p=$(site_pid) && [ "$p" != "$1" ] && [ "$(pid_of site-lab)" = "$p" ] || exit 1
  read -r s < "/proc/$p/stat"; set -- ${s##*) }
  [ "$3" = "$p" ] && case "$(cmdline "$p")" in "$APP "*) ;; *) exit 1 ;; esac
)
# One copy within $1 s, and still exactly that one 5 s later.
settled() ( within "$1" one_site "$2" || exit 1; p=$(site_pid); sleep 5; one_site "$2" && [ "$(site_pid)" = "$p" ] )
no_site() ( count 0 "$APP" && count 0 "$KID" )
site_is() ( case "$(cat "$P/supervise/stat")" in "$1"*) ;; *) exit 1 ;; esac )
# run is the main process, and not the pid $1.
running_run() ( p=$(pid_of site-lab) && [ "$p" != "$1" ] && case "$(cmdline "$p")" in *"./run "*) ;; *) exit 1 ;; esac )
kill_app() ( p=$(site_pid) && lab_kill "$p" "$(tick "$p")" "$APP" )
no_lock_fd() ( p=$(site_pid) && [ -s "$LAB/fds.$p" ] && ! grep -q 'site-lab/lock' "$LAB/fds.$p" && ! grep -q ' 9 -> ' "$LAB/fds.$p" )
value_ok() ( p=$(site_pid) && [ "$(cat "$LAB/value.$p")" = "a'b \$(c) \"d\"" ] )
boot_ok() ( { read -r _; read -r b; } < "$P/proc"; read -r now < /proc/sys/kernel/random/boot_id && [ -n "$b" ] && [ "$b" = "$now" ] )
locked() ( flock -n -E 75 "$1" true; [ $? = 75 ] )
unlocked() ( flock -n -E 75 "$1" true )
# Holds the run lock for $1 s, as a run that is still reaping would.
hold() { flock "$P/lock" sleep "$1" & sleep 1; }
# The adapter's reap after a stop, under the run lock.
adapter_reap() ( cd "$P" && flock -w 20 -E 75 lock sh ./reap "$(cat cwd)" )
orphan_site() ( p=$(site_pid) && read -r s < "/proc/$p/stat" && set -- ${s##*) } && [ "$2" = 1 ] )

step "0 everything that is not the lab's is refused a signal"
# Start tick 1 on purpose: even a broken check could not send this signal.
for bad in "" 0 1 -1 012 "$$" $(cut -d' ' -f1 "$LAB/real.pids"); do
  out=$(lab_kill "$bad" 1 "$(cmdline "$bad" 2>/dev/null)") && { echo "  FAIL not refused: $bad"; finish 1; }
  case "$bad:$out" in
    [2-9]*REFUSED*" is real "* | 1?*REFUSED*" is real "* | "$$":*REFUSED* | :*REFUSED* | 0*REFUSED* | 1:*REFUSED* | -1:*REFUSED*) ;;
    *) printf '  FAIL wrong reason for %s: %s\n' "$bad" "$out"; finish 1 ;;
  esac
done
lab_sv status panel > "$LAB/out" && { echo "  FAIL lab_sv is too wide"; finish 1; }
echo "  ok   all refused"
check_real "after"

# --- A -----------------------------------------------------------------------------------------------------------
build site-lab "" && chmod 700 "$P"/run "$P"/finish "$P"/reap "$P"/log/run || finish 1
step "A1 start: one copy"
cold_start
ok "one runsvdir" within 10 one_runsvdir; ok "one copy" settled 15 0
ok "the app has neither fd 9 nor the lock" no_lock_fd; ok "lock is free" unlocked "$P/lock"; ok "env arrives as written" value_ok
if [ -r /proc/sys/kernel/random/boot_id ]; then ok "boot_id in proc" boot_ok; else echo "  note boot_id is not readable here"; fi
ok "flock -E: the lock runsv holds" locked "$P/supervise/lock"

step "A2 the app dies"
old=$(site_pid); kill_app || finish 1; ok "one new copy" settled 15 "$old"; check_real "after"
step "A3 runsv dies"
old=$(site_pid); fell_runsv site-lab || finish 1; ok "one new copy" settled 30 "$old"; ok "one svlogd" count 1 "$LAB/usr/bin/svlogd"; check_real "after"
step "A4 the app and runsv die"
old=$(site_pid); fell_runsv site-lab && kill_app || finish 1; ok "one new copy" settled 30 "$old"; check_real "after"
step "A5 runsvdir and every runsv die: one orphan, then one new copy"
old=$(site_pid); fell site-lab || finish 1
ok "the orphan is alone" count 1 "$APP"; ok "it is an orphan" orphan_site; ok "no runsvdir" no_runsvdir
cold_start; ok "one new copy" settled 30 "$old"; ok "one svlogd" within 15 count 1 "$LAB/usr/bin/svlogd"; check_real "after"

step "A6 overlapping runs: the first one waits for the lock and loses its runsv"
old=$(site_pid); hold 18; fell_runsv site-lab || finish 1
ok "run 1 waits" within 8 running_run; run1=$(pid_of site-lab); tick1=$(tick "$run1")
fell_runsv site-lab || finish 1
ok "run 2 waits too" within 8 running_run "$run1"; ok "run 1 is still there" same "$run1" "$tick1"
ok "the orphan is still the only copy" count 1 "$APP"
ok "one copy afterwards" settled 40 "$old"; ok "run 1 gave up" gone "$run1" "$tick1"; check_real "after"

step "A7 stop while run waits for the lock"
old=$(site_pid); oldt=$(tick "$old"); hold 12; fell_runsv site-lab || finish 1
ok "run waits" within 8 running_run
lab_sv down site-lab; ok "it is down" within 30 site_is down
adapter_reap; ok "nothing runs" within 10 no_site; ok "the orphan is gone" gone "$old" "$oldt"
lab_sv up site-lab; ok "start: one copy" settled 20 "$old"; check_real "after"

step "A8 stop with an orphan and a fresh runsv"
old=$(site_pid); fell site-lab || finish 1
: > "$P/down"; cold_start
ok "fresh runsv" within 15 locked "$P/supervise/lock"; ok "only the orphan runs" count 1 "$APP"
lab_sv down site-lab; adapter_reap; ok "nothing runs" within 10 no_site
rm "$P/down"; lab_sv up site-lab; ok "start: one copy" settled 20 "$old"; check_real "after"

step "A9 stop while run reaps an orphan that ignores TERM"
: > "$LAB/ignore-term"; old=$(site_pid); kill_app || finish 1; ok "ready" settled 20 "$old"
old=$(site_pid); fell_runsv site-lab || finish 1
ok "run reaps" within 8 running_run; ok "the orphan ignores TERM" count 1 "$APP"
lab_sv down site-lab; ok "it is down" within 30 site_is down
adapter_reap; ok "nothing runs" within 15 no_site
rm "$LAB/ignore-term"; lab_sv up site-lab; ok "start: one copy" settled 20 "$old"; check_real "after"

step "A10 a child that ignores TERM"
: > "$LAB/with-kid"; old=$(site_pid); kill_app || finish 1
ok "one copy" settled 30 "$old"; ok "one child" count 1 "$KID"
old=$(site_pid); kill_app || finish 1; ok "the app dies: one copy" settled 30 "$old"; ok "still one child" count 1 "$KID"
old=$(site_pid); fell_runsv site-lab || finish 1; ok "runsv dies: one copy" settled 40 "$old"; ok "still one child" count 1 "$KID"
lab_sv down site-lab; adapter_reap; ok "stop: nothing runs" within 20 no_site
rm "$LAB/with-kid"; lab_sv up site-lab; ok "start: one copy" settled 20 "$old"; check_real "after"

step "A11 flock -E tells a held lock from a free one and from an error"
hold 4; ok "held: 75" locked "$P/lock"; sleep 5; ok "free: 0" unlocked "$P/lock"
flock -n -E 75 "$LAB/no/such" true 2>/dev/null; flock_rc=$?
ok "error: neither" [ "$flock_rc" != 0 ] && ok "error is not busy" [ "$flock_rc" != 75 ]

step "A12 remove: rename, then sv exit"
lab_sv down site-lab; adapter_reap; ok "nothing runs" within 15 no_site
mv "$P" "$SV/.site-lab.gone" && lab_sv exit .site-lab.gone
ok "no runsv" within 20 count 0 "runsv site-lab"; ok "not started again" count 0 "$APP"
sleep 7; ok "nor after a rescan" count 0 "runsv site-lab"; ok "no svlogd" count 0 "$LAB/usr/bin/svlogd"
check_real "after"

# --- B -----------------------------------------------------------------------------------------------------------
fell || finish 1
build panel "cd $LAB/home/panel && exec ./panel listen" && build cloudflared "cd $LAB/home && exec $LAB/bin/cloudflared tunnel" &&
  build sshd "cd $LAB/home && exec $LAB/bin/sshd sshd.listen" && build postgres "exec postgres -D $PG" || finish 1
chmod 700 "$SV/panel/finish" "$SV/panel/log/run" "$SV/cloudflared/log/run"
each() ( for e_n in $SERVICES; do "$@" "$e_n" || exit 1; done )
remember() ( for r_n in $SERVICES; do p=$(pid_of "$r_n"); echo "$p $(tick "$p")" > "$LAB/was.$r_n"; done )
kept() ( read -r p t < "$LAB/was.$1" && same "$p" "$t" )
# 9 = refused. A pg_ctl that gives up is judged by what runs afterwards.
end_pg() ( lab_pg_stop; [ $? != 9 ] )
kill_was() ( read -r p t < "$LAB/was.$1" && lab_kill "$p" "$t" "$2" )
# During finish supervise/pid names the live finish script, so the state must be run.
newer() ( case "$(cat "$SV/$1/supervise/stat")" in run*) ;; *) exit 1 ;; esac
  read -r p _ < "$LAB/was.$1" && main_up "$1" && n=$(pid_of "$1") && [ "$n" != "$p" ] )
lone() ( count 1 "./panel listen" && count 1 "$LAB/bin/sshd sshd.listen" && count 1 "$LAB/bin/cloudflared tunnel" )
logger() ( l=$(lab_list) && printf '%s\n' "$l" | D="$LOGS/sv/$1" awk '$2 ~ /svlogd$/ && index($0, ENVIRON["D"]) {print $1}' )
one_logger() ( is_num "$(logger "$1")" )
drains() ( l=$(lab_list) && printf '%s\n' "$l" | while read -r p args; do
  case "$args" in *bash*" ./run") [ "$(readlink "/proc/$p/cwd")" != "$SV/$1/log" ] || echo "$p" ;; esac
done )
one_drain() ( is_num "$(drains "$1")" )
no_drain() ( d=$(drains "$1") && [ -z "$d" ] )
burst() ( p=$(pid_of cloudflared) && [ -e "$LAB/burst.$p" ] )
line_there() ( grep -q "line $1" "$LOGS/sv/cloudflared/current" )
# cloudflared is two copies after a wave: the orphan and the new one. Nothing else may be double.
after_wave() (
  one_runsvdir && each kept && count 2 "$LAB/bin/cloudflared tunnel" && count 1 "$LAB/bin/sshd sshd.listen" &&
    count 1 "./panel listen" && count 1 "postgres -D $PG"
)

step "B1 cold start"
wd; ok "one runsvdir" one_runsvdir; ok "services up" up $SERVICES; ok "one copy each" lone
ok "postgres answers" within 20 pg_answers; ok "lock is free" unlocked "$LOGS/panel-watchdog/lock"; ok "logged" log_has 'was dead, started$'
step "B2 alive: nothing"
remember; wd; ok "one runsvdir" one_runsvdir; ok "all pids kept" each kept; ok "one copy each" lone; check_real "after"
step "B3 only runsvdir dies: degraded, nothing started"
fell || finish 1
wd; ok "no runsvdir" no_runsvdir; ok "all pids kept" each kept; ok "logged" log_has 'degraded: '
for n in $SERVICES; do ok "one runsv $n" count 1 "runsv $n"; done; check_real "after"
step "B4 full wave: two watchdogs in a session that ends; orphans untouched, one runsvdir"
fell_runsv $SERVICES || finish 1; sleep 1
ok "no runsv" count 0 runsv; ok "all orphans alive" each kept
setsid -w "$REAL/bin/dash" -c 'for i in 1 2; do env -i PATH="$1/bin" PREFIX="$2/usr" HOME="$2/home" SVDIR="$2/usr/var/service" \
  LOGDIR="$2/usr/var/log" PROC=/proc PANEL_WATCHDOG_TEST=1 "$1/bin/dash" "$2/emitted/panel-watchdog" & done; wait' launcher "$REAL" "$LAB"
ok "one runsvdir" one_runsvdir; ok "orphans untouched" each kept
for n in $SERVICES; do ok "one runsv $n" within 10 count 1 "runsv $n"; done
sv_pid=$(lab_runsvdir); sv_tick=$(tick "$sv_pid")
ok "the second cloudflared is not stuck on its log" within 20 burst
ok "its log/run drains" within 10 one_drain cloudflared; ok "panel's too" within 10 one_drain panel
ok "one svlogd: the orphan" one_logger cloudflared
ok "exact counts" within 10 after_wave
sleep 30; ok "the same after 30 s" within 10 after_wave; ok "the same runsvdir" same "$sv_pid" "$sv_tick"; check_real "after"
step "B5 each orphan ends: its new copy takes over by itself"
kill_was panel "./panel listen" || finish 1; ok "panel" within 45 newer panel; ok "one copy" within 45 count 1 "./panel listen"
kill_was sshd "$LAB/bin/sshd" || finish 1; ok "sshd" within 15 newer sshd; ok "one copy" within 5 count 1 "$LAB/bin/sshd sshd.listen"
end_pg || finish 1; ok "postgres" within 30 newer postgres; ok "one copy" within 5 count 1 "postgres -D $PG"; ok "answers" within 20 pg_answers
kill_was cloudflared "$LAB/bin/cloudflared" || finish 1; ok "one cloudflared" within 10 count 1 "$LAB/bin/cloudflared tunnel"
ok "log: svlogd took over" within 90 no_drain cloudflared; ok "one svlogd" within 5 one_logger cloudflared
# opened for both directions, so that a missing reader cannot block this script
echo b5 1<> "$LAB/fifo.cf"; ok "a new line is in the log" within 10 line_there b5
ok "panel's log/run too" within 90 no_drain panel; check_real "after"
step "B6 stale pid file that names a live process"
remember; fell $SERVICES || finish 1
pid_of sshd > "$LAB/usr/var/run/service-daemon.pid"
wd; ok "one runsvdir" one_runsvdir; ok "orphans untouched" each kept; check_real "after"
step "B7 the same runsvdir is alive 60 s after its starter ended"
sv_pid=$(lab_runsvdir); sv_tick=$(tick "$sv_pid"); sleep 60
ok "same runsvdir" same "$sv_pid" "$sv_tick"; ok "one runsvdir" one_runsvdir; ok "exact counts" within 10 after_wave; check_real "after"

# --- C -----------------------------------------------------------------------------------------------------------
step "C watchdog and reaper together, two waves: one site, services as in B"
mv "$SV/.site-lab.gone" "$P" || finish 1
ok "the site is back" settled 30 0
for lab_round in 1 2; do
  kill_was cloudflared "$LAB/bin/cloudflared" && kill_was panel "./panel listen" && kill_was sshd "$LAB/bin/sshd" &&
    end_pg || finish 1
  ok "take-over ($lab_round)" within 60 lone
  for n in $SERVICES; do ok "$n is the new one" within 45 newer "$n"; done
  ok "postgres answers" within 20 pg_answers
  for n in panel cloudflared; do ok "log of $n" within 90 no_drain "$n"; ok "one svlogd" within 5 one_logger "$n"; done
  remember; old=$(site_pid); oldt=$(tick "$old")
  fell $NAMES || finish 1
  ok "the site is an orphan ($lab_round)" orphan_site; ok "no runsv ($lab_round)" count 0 runsv
  wd; ok "one runsvdir" one_runsvdir
  ok "one site, reaped" settled 40 "$old"; ok "the orphan is gone" gone "$old" "$oldt"
  ok "other orphans untouched" each kept; ok "exact counts" within 20 after_wave; ok "cloudflared is not stuck" within 20 burst
  check_real "after round $lab_round"
done
ok "postgres answers" pg_answers
