// Generated scripts of a site's runit service (PLAN/11 §3): run, finish, reap and log/run. run/finish/reap are the ones
// proven in lab 02, plus the pm2 guard, env and quoting. Every value enters a script through `sq` and nothing else.
import { isAbsolute } from "node:path";
import { ENV_KEY_RE } from "../../shared/site.types";
import type { ServiceFile } from "./service.dir";
import { SystemError } from "./system.types";

/** One app of apps.json (D1). */
export type SiteEntry = { name: string; cwd: string; script: string; args: string[]; env: Record<string, string> };

/** Second line of every generated `run`; a `site-*` folder without it is not ours (D6). */
export const SERVICE_HEADER = "# panel-termux:site v1 (generated from apps.json, do not edit)";
const MODE = 0o700;
/** Same rule as site.checks, whose import would pull the HTTP stack into the CLI (a test keeps them equal). */
export const SITE_NAME_RE = /^[a-z][a-z0-9-]{1,30}$/;
/** flock's exit code when the lock was not free in time, unlike any of reap's. */
export const LOCK_BUSY = 75;
/** Longest wait for the lock: reap alone takes up to about 8 s. */
export const LOCK_WAIT_SEC = 20;
/** Prefixes land in a shebang line, which has no quoting. */
const PREFIX_RE = /^\/[\w./+-]+$/;
/** dash aborts (printing the value) when OPTIND is not a number. */
const SHELL_ENV_KEYS: readonly string[] = ["OPTIND"];

/** Single-quotes `s` for sh. NUL cannot be in a script and a lone surrogate would not arrive byte-identical. */
export function sq(s: string): string {
  if (s.includes("\0")) throw new SystemError("a value contains NUL");
  if (!s.isWellFormed()) throw new SystemError("a value is not valid Unicode");
  return `'${s.replaceAll("'", "'\\''")}'`;
}

/** Whether `key` may be an env key of a site. */
export const envKeyOk = (key: string) => ENV_KEY_RE.test(key) && !SHELL_ENV_KEYS.includes(key);

const text = (v: unknown): v is string => typeof v === "string" && !v.includes("\0") && v.isWellFormed();
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Checks per key of an entry; the last two are pm2 leftovers, accepted and ignored. */
const KEYS: Record<string, (v: unknown) => boolean> = {
  name: (v) => typeof v === "string" && SITE_NAME_RE.test(v),
  cwd: (v) => text(v) && isAbsolute(v),
  script: (v) => text(v) && v !== "",
  args: (v) => Array.isArray(v) && v.every(text),
  env: object,
  interpreter: (v) => v === "none",
  exp_backoff_restart_delay: (v) => typeof v === "number",
};

/** One item of apps.json: its entry, or why it cannot be used (`name` when at least that is valid). */
export type SiteEntryResult = { name: string; entry: SiteEntry } | { name: string | null; error: SystemError };

function readEntry(raw: unknown, i: number): SiteEntryResult {
  const name = object(raw) && KEYS.name?.(raw.name) ? (raw.name as string) : null;
  const fail = (what: string) => ({ name, error: new SystemError(`apps.json entry ${i + 1}${what}`) });
  const bad = (key: string) => fail(`: key ${JSON.stringify(key)} is not allowed`);
  if (!object(raw)) return fail(" is not an object");
  for (const [k, v] of Object.entries(raw)) if (!Object.hasOwn(KEYS, k) || !KEYS[k]?.(v)) return bad(k);
  for (const k of ["name", "cwd", "script"]) if (!Object.hasOwn(raw, k)) return fail(`: key "${k}" is missing`);
  const { args = [], env = {}, ...e } = raw as SiteEntry & Partial<Pick<SiteEntry, "args" | "env">>;
  for (const [k, v] of Object.entries(env)) if (!envKeyOk(k) || !text(v)) return bad(`env.${k}`);
  return { name: e.name, entry: { name: e.name, cwd: e.cwd, script: e.script, args, env } };
}

/** apps.json item by item (null/empty = no apps); throws only when the file is no JSON array. Names never repeat as valid. */
export function readSiteEntries(source: string | null): SiteEntryResult[] {
  if (source === null || source.trim() === "") return [];
  let data: unknown;
  try {
    data = JSON.parse(source);
  } catch (e) {
    // no cause: the parser's message quotes the text, which may be an env value
    throw new SystemError(`apps.json is not valid JSON (${(e as Error).name})`);
  }
  if (!Array.isArray(data)) throw new SystemError("apps.json is not an array");
  const all = data.map(readEntry);
  return all.map((r, i) =>
    r.name !== null && all.some((o, j) => j !== i && o.name === r.name)
      ? { name: r.name, error: new SystemError(`apps.json entry ${i + 1}: the name is used twice`) }
      : r,
  );
}

/** Strict parse of apps.json. Errors name the key, never a value (env values are secrets). */
export const parseSiteEntries = (source: string | null): SiteEntry[] =>
  readSiteEntries(source).map((r) => {
    if ("error" in r) throw r.error;
    return r.entry;
  });

/** What a service needs besides its entry. `argv` is resolved (absolute program); `proc` differs only in tests. */
export type ServiceContext = {
  prefix: string;
  home: string;
  svdir: string;
  logDir: string;
  argv: readonly string[];
  proc?: string;
};

/** `run`: pm2 guard, reap, proc file, env, exec. setsid does not fork here, so the app keeps the supervised pid. */
function runText(e: SiteEntry, c: ServiceContext): string {
  const bin = `${c.prefix}/bin`;
  const proc = sq(c.proc ?? "/proc");
  for (const k of Object.keys(e.env)) if (!envKeyOk(k)) throw new SystemError(`site ${e.name}: invalid env key`);
  if (!c.argv[0] || !isAbsolute(c.argv[0])) throw new SystemError(`site ${e.name}: program is not an absolute path`);
  return `#!${bin}/sh
${SERVICE_HEADER}
exec 2>&1
if [ -d ${sq(`${c.svdir}/pm2`)} ] && [ ! -e ${sq(`${c.svdir}/pm2/down`)} ]; then
  echo "panel: pm2 is still installed here, refusing to start a second copy"; exit 1
fi
export HOME=${sq(c.home)} PATH=${sq(bin)}
# One run at a time from before reap until proc names this process: of two overlapping ones the later reaps the earlier.
exec 9> lock
${sq(`${bin}/flock`)} -w ${LOCK_WAIT_SEC} -E ${LOCK_BUSY} 9 || exit 1
${sq(`${bin}/sh`)} ./reap ${sq(e.cwd)} || exit 1
read -r s < ${proc}/$$/stat; s=\${s##*) }; set -- $s
# runsv died meanwhile: a new one has started or will start its own run
[ "$2" = "$PPID" ] && [ "$2" != 1 ] || exit 1
shift 19
boot=; read -r boot 2>/dev/null < ${proc}/sys/kernel/random/boot_id
echo "$$ $1
$boot" > proc.new && mv proc.new proc || exit 1
exec 9>&- # the app does not hold the lock
cd ${sq(e.cwd)} || exit 1
${Object.entries(e.env)
  .map(([k, v]) => `export ${k}=${sq(v)}\n`)
  .join("")}exec ${[`${bin}/setsid`, ...c.argv].map(sq).join(" ")}
`;
}

/** `finish`: reaps, counts crashes and backs off 1 2 4 8 16 30 s (reset after a run over 60 s). */
const finishText = (e: SiteEntry, bin: string) => `#!${bin}/sh
# $1 = exit code (-1: signal), $2 = signal. runit waits for finish, so sleeping here delays the next start.
exec 2>&1
export PATH=${sq(bin)}
sh ./reap ${sq(e.cwd)} finish
# "want exit": runsv itself was told to end (sv exit, runsvdir stopping)
wantdown() { case "$(cat supervise/stat 2>/dev/null)" in *"want down"*|*"want exit"*) return 0 ;; esac; return 1; }
# Requested stop or restart (both stop first). The signal says nothing: force-stop ends with KILL, an app may TERM itself.
if wantdown; then rm -f backoff; exit 0; fi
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
echo "exit $1 signal $2, restarting in \${d}s"
i=0
while [ $i -lt $d ]; do
  wantdown && exit 0
  sleep 1; i=$((i + 1))
done
`;

/**
 * `reap`: ends what is left of the previous run. Functions with a ( ) body keep their variables to themselves, the
 * identity is readonly, and `signal_all` is the only place that signals, rechecking each target right before.
 */
const reapText = (bin: string, proc: string) => `#!${bin}/sh
# $1 = site dir, $2 = finish when run by it. Reads ./proc ("pid starttime", written by run before it execs the app as its own group leader).
# TERM, up to 5 s, then KILL. Exit 1 when something survives, so a second copy never starts.
PROC=${sq(proc)}
SITE=$(cd "$1" 2>/dev/null && pwd -P) || exit 1
boot=; now=
{ read -r pid start rest && { read -r boot || :; }; } 2>/dev/null < ./proc || exit 0
case "$rest" in ?*) exit 0 ;; esac
case "$pid" in ''|*[!0-9]*|0*|1) exit 0 ;; esac
case "$start" in ''|*[!0-9]*) exit 0 ;; esac
# Another boot: the pid and start time say nothing. Compared only when both are known.
read -r now 2>/dev/null < "$PROC/sys/kernel/random/boot_id"
[ -n "$boot" ] && [ -n "$now" ] && [ "$boot" != "$now" ] && exit 0
readonly PROC SITE pid start
# Sets state, pgrp and begin of process $1. Call it only inside a ( ) function.
stat() {
  read -r s 2>/dev/null < "$PROC/$1/stat" || return 1
  s=\${s##*) }; set -- $s
  [ $# -ge 20 ] || return 1
  state=$1 pgrp=$3; shift 19; begin=$1
}
recycled() ( stat "$pid" && [ "$begin" != "$start" ] )
leader() ( stat "$pid" && [ "$begin" = "$start" ] && [ "$state" != Z ] )
# Process $1 is in the app's group and works in the site folder.
member() (
  case "$1" in ''|*[!0-9]*|0*|1|"$$") exit 1 ;; esac
  [ "$(readlink "$PROC/$1/cwd" 2>/dev/null)" = "$SITE" ] || exit 1
  stat "$1" && [ "$pgrp" = "$pid" ] && [ "$state" != Z ]
)
members() (
  ls -ld "$PROC"/[0-9]*/cwd 2>/dev/null | while read -r line; do # one fork, not one per process
    [ "\${line##* -> }" = "$SITE" ] || continue
    p=\${line%% -> *}; p=\${p##*"$PROC"/}; p=\${p%%/*} # the target may contain "/proc/" too
    member "$p" && echo "$p"
  done
)
leads() ( leader && stat "$pid" && [ "$pgrp" = "$pid" ] )
# The group is the app's once the app was proven to lead it: a pid is not reused while its group has members.
group() { [ -n "$trusted" ] && ! recycled && kill -s 0 -- "-$pid" 2>/dev/null; }
alive() { leader || group || [ -n "$(members)" ]; }
own_group() ( stat "$$" && [ "$pgrp" = "$pid" ] )
# The only place that signals: the app's group while or after the proven app leads it, the app alone when it does not,
# and without the app one proven member at a time.
signal_all() (
  if stat "$pid"; then
    [ "$begin" = "$start" ] || exit 0 # recycled meanwhile
    if [ "$state" != Z ]; then
      if [ "$pgrp" = "$pid" ]; then kill -s "$1" -- "-$pid"; else kill -s "$1" "$pid"; fi
      exit
    fi
  fi
  if group; then kill -s "$1" -- "-$pid"; exit; fi
  for m in $(members); do
    if ! recycled && member "$m"; then kill -s "$1" "$m"; fi
  done
) 2>/dev/null
recycled && exit 0
own_group && exit 1 # never this script, its service or runsvdir
trusted=; leads && trusted=1
# runsv has just reaped the app that finish is for. One that lives is a newer copy: this finish lost its runsv.
[ "$2" = finish ] && leader && exit 0
# Accepted limit: with the app already dead nothing proves its group, so only members in the site folder are signalled
# and a TERM-ignoring child in another folder survives.
readonly trusted
alive || exit 0
echo "killing orphan $pid"
signal_all TERM
# counted, not timed: the wall clock may jump
n=0
while alive && [ $n -lt 10 ]; do sleep 0.5; n=$((n + 1)); done
n=0
while alive; do
  echo "orphan $pid ignored TERM, KILL"
  signal_all KILL
  [ $n -ge 10 ] && exit 1
  sleep 0.2; n=$((n + 1))
done
exit 0
`;

/** Files of the service folder of `e`, scripts 700 (run holds the entry's env). */
export function serviceFiles(e: SiteEntry, c: ServiceContext): ServiceFile[] {
  if (!PREFIX_RE.test(c.prefix)) throw new SystemError("the Termux prefix has characters a shebang cannot hold");
  if (!isAbsolute(e.cwd)) throw new SystemError(`site ${e.name}: cwd is not an absolute path`);
  const bin = `${c.prefix}/bin`;
  const log = `#!${bin}/sh\nexec ${sq(`${bin}/svlogd`)} -tt ${sq(c.logDir)}\n`;
  return [
    { path: "cwd", mode: 0o600, data: e.cwd }, // what stop and remove give to reap, without apps.json
    { path: "reap", mode: MODE, data: reapText(bin, c.proc ?? "/proc") },
    { path: "finish", mode: MODE, data: finishText(e, bin) },
    { path: "log/run", mode: MODE, data: log },
    { path: "run", mode: MODE, data: runText(e, c) },
  ];
}
