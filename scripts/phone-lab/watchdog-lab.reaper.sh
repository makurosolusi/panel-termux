# shellcheck shell=dash disable=SC2086,SC2154,SC2016 # word list and paths of watchdog-lab.sh, which sources this file
# Step 9 of watchdog-lab.sh, only with --reaper. The scripts under test are taken verbatim from the lab 02 results.
# The reaper signals too (not through lab_kill): only the process in the `proc` file that its own run script wrote, with
# the same start tick, or members of its group in the lab's site folder.
# The block under "## $1" of the lab 02 results, with the lab's site folder and argv put in.
from_lab2() ( awk -v h="## $1" -v s="$LAB/home/sites/real" -v a="$LAB/bin/site-real app" '
  $0==h {on=1} on && /^```/ {n++; next} on && n==1 {gsub(/@SITE@/,s); gsub(/@ARGV@/,a); print}' "$REAPER" )
real_site() (
  d=$SV/site-real site=$LAB/home/sites/real
  mkdir -p "$SV/.site-real" "$site" && cp "$REAL/bin/dash" "$LAB/bin/site-real" && mkfifo "$site/fifo" || exit 1
  echo 'read -r x <> ./fifo' > "$site/app"
  for f in run finish; do from_lab2 "$f.tpl" > "$SV/.site-real/$f" || exit 1; done
  from_lab2 reap > "$SV/.site-real/reap"
  for f in run finish reap; do [ -s "$SV/.site-real/$f" ] || { echo "no $f in $REAPER"; exit 1; }; chmod 700 "$SV/.site-real/$f"; done
  mv "$SV/.site-real" "$d" # runsvdir must not see it half made
)
one_copy() ( l=$(lab_apps) && [ "$(echo "$l" | awk -v a="$LAB/bin/site-real" '$2==a{n++} END{print n+0}')" = 1 ] )
reaper_step() {
  step "9 the real run, finish and reap: exactly one copy after a whole-tree kill"
  real_site || finish 1
  sleep 6; ok "site-real up" up site-real; ok "one copy" one_copy
  for lab_round in 1 2; do
    old_pid=$(pid_of site-real); old_tick=$(tick "$old_pid")
    fell $SERVICES site-real || finish 1
    ok "the orphan is alive ($lab_round)" same "$old_pid" "$old_tick"
    wd; ok "one runsvdir" one_runsvdir; ok "services up" up $SERVICES site-real
    sleep 8; ok "the orphan was reaped" gone "$old_pid" "$old_tick"; ok "one copy" one_copy
    check_real "after round $lab_round"
  done
}
