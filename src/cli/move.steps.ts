// `panel move-sites`, part 2: the steps that touch the phone. Every step is idempotent and judged by what it left on
// disk or in /proc, never by an exit code alone. pm2 is never called (it may be hung); it is stopped through its runit
// service, and nothing is signalled besides the `sv` stop.
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect, type NetConnectOpts } from "node:net";
import { join, resolve } from "node:path";
import { writeAtomic } from "../server/sites/site.files";
import { portFromArgs, portOf } from "../server/system/app.port";
import { isExecutable } from "../server/system/apps.runit.state";
import type { CliHost } from "./cli.host";
import { daemonAlive } from "./init.runit";
import { type MovedEntry, MoveError } from "./move.convert";

/** Read-only questions about the phone; tests answer them. */
export type MoveProbe = {
  portFree: (port: number) => Promise<boolean>;
  /** The unix socket refuses connections (or is gone). A socket that accepts, or does not answer, is not dead. */
  socketDead: (path: string) => Promise<boolean>;
  /** A process of pm2 (its daemon or pm2-runtime) is running. */
  pm2Alive: (host: CliHost) => boolean;
  /** No process (of ours) has `dir` or a folder below it as its working directory. */
  cwdFree: (dir: string) => boolean;
};

/** Waits of the steps; tests pass small ones. */
export type MoveTiming = { stopMs: number; verifyMs: number; pollMs: number };
export const MOVE_TIMING: MoveTiming = { stopMs: 15_000, verifyMs: 30_000, pollMs: 500 };

const CONNECT_MS = 1000;
const REFUSED = new Set(["ECONNREFUSED", "ENOENT", "ENOTSOCK"]);

function tryConnect(opts: NetConnectOpts): Promise<"open" | "refused" | "unknown"> {
  return new Promise((done) => {
    const s = connect(opts);
    const end = (r: "open" | "refused" | "unknown") => {
      s.destroy();
      done(r);
    };
    s.setTimeout(CONNECT_MS, () => end("unknown"));
    s.once("connect", () => end("open"));
    s.once("error", (e: NodeJS.ErrnoException) => end(REFUSED.has(e.code ?? "") ? "refused" : "unknown"));
  });
}

/** The real probe (node:net and /proc). */
export const REAL_PROBE: MoveProbe = {
  portFree: async (port) => (await tryConnect({ host: "127.0.0.1", port })) === "refused",
  socketDead: async (path) => (await tryConnect({ path })) === "refused",
  pm2Alive: (host) => host.proc.list().some((p) => isPm2Process(p, host.proc.selfPid)),
  cwdFree: (dir) => {
    for (const pid of existsSync("/proc") ? readdirSync("/proc").filter((n) => /^\d+$/.test(n)) : []) {
      let cwd: string;
      try {
        cwd = readlinkSync(`/proc/${pid}/cwd`);
      } catch {
        continue; // gone, or another user's
      }
      if (Number(pid) !== process.pid && (cwd === dir || cwd.startsWith(`${dir}/`))) return false;
    }
    return true;
  },
};

/** runit's own processes for the pm2 service survive `force-stop` (runsv, its svlogd) and are not pm2. */
const RUNIT_TOOLS = new Set(["runsv", "svlogd", "runsvdir", "sv"]);

/** pm2's daemon or pm2-runtime (argv or process title), not runit's processes around them and not this command. */
export function isPm2Process(p: { pid: number; cmdline: string[] }, selfPid: number): boolean {
  const argv0 = (p.cmdline[0] ?? "").split("/").pop() ?? "";
  return (
    p.pid !== selfPid &&
    !RUNIT_TOOLS.has(argv0) &&
    !p.cmdline.includes("move-sites") &&
    p.cmdline.some((a) => /pm2/i.test(a))
  );
}

/** Where everything is. */
export type MovePaths = {
  sites: string;
  appsJson: string;
  ecosystem: string;
  pm2Service: string;
  pm2Home: string;
  backup: string;
};

export const movePaths = (host: CliHost): MovePaths => ({
  sites: join(host.paths.home, "sites"),
  appsJson: join(host.paths.home, "sites", "apps.json"),
  ecosystem: join(host.paths.home, "sites", "ecosystem.config.js"),
  pm2Service: join(host.paths.svdir, "pm2"),
  pm2Home: join(host.paths.home, ".pm2"),
  backup: join(host.paths.panelDir, "move-sites-backup"),
});

const ENV_FILE_PORT = /^\s*(?:export\s+)?PORT\s*=\s*["']?(\d+)["']?\s*(?:#.*)?$/m;

/** PORT of `<cwd>/.env` (parsed, never printed): the binary reads it itself, so the entry does not carry it. */
function envFilePort(cwd: string): number | null {
  try {
    return portOf(ENV_FILE_PORT.exec(readFileSync(join(cwd, ".env"), "utf8"))?.[1]);
  } catch {
    return null;
  }
}

/** Port of an entry: env PORT, else a port in its args, else PORT in its .env. */
export const portOfEntry = (e: Pick<MovedEntry, "args" | "env" | "cwd">): number | null =>
  portOf(e.env?.PORT) ?? portFromArgs(e.args ?? []) ?? envFilePort(e.cwd);

async function until(check: () => boolean | Promise<boolean>, ms: number, pollMs: number): Promise<boolean> {
  for (const end = Date.now() + ms; ; await Bun.sleep(pollMs)) {
    if (await check()) return true;
    if (Date.now() >= end) return false;
  }
}

/** `sv -w 10 <action> <service>` from home; the result is judged by the caller. */
export const sv = (host: CliHost, action: string, service: string, wait = 10) =>
  host
    .exec("sv", ["-w", String(wait), action, service], { timeoutMs: (wait + 10) * 1000 })
    .catch(() => ({ code: -1, stdout: "", stderr: "" }));

/** What the backup remembers for the rollback. */
export type BackupState = { pm2DownExisted: boolean; appsJsonExisted: boolean; panelWasUp: boolean };

const FILE = 0o600;
const DIR = 0o700;

/** Copies the files a rollback needs into a private folder and reads every copy back. */
export function backup(p: MovePaths, panelWasUp: boolean): void {
  if (existsSync(p.backup))
    throw new MoveError(`${p.backup} exists: a move is half done; run: panel move-sites --rollback`);
  const copies: [string, string][] = [
    [p.appsJson, "apps.json"],
    [p.ecosystem, "ecosystem.config.js"],
    [join(p.pm2Service, "run"), "pm2-run"],
    ...(existsSync(p.pm2Home)
      ? readdirSync(p.pm2Home)
          .filter((n) => n.endsWith(".json"))
          .map((n): [string, string] => [join(p.pm2Home, n), `pm2-home/${n}`])
      : []),
  ];
  try {
    mkdirSync(join(p.backup, "pm2-home"), { recursive: true, mode: DIR });
    chmodSync(p.backup, DIR);
    for (const [src, name] of copies) {
      if (!existsSync(src)) continue;
      const dst = join(p.backup, name);
      copyFileSync(src, dst);
      chmodSync(dst, FILE);
      if (!readFileSync(src).equals(readFileSync(dst)))
        throw new MoveError(`the backup copy of ${name} differs from the original`);
    }
    const state: BackupState = {
      pm2DownExisted: existsSync(join(p.pm2Service, "down")),
      appsJsonExisted: existsSync(p.appsJson),
      panelWasUp,
    };
    writeFileSync(join(p.backup, "state.json"), JSON.stringify(state), { mode: FILE });
  } catch (e) {
    rmSync(p.backup, { recursive: true, force: true }); // nothing else was touched yet
    throw e;
  }
}

/** `down` for pm2, so a reboot or a crash of runsv never starts it again. */
export function pm2Down(p: MovePaths): void {
  if (existsSync(p.pm2Service) && !existsSync(join(p.pm2Service, "down")))
    writeFileSync(join(p.pm2Service, "down"), "", { mode: FILE });
}

/** Ports and working folders of the entries: what must be free before the other side opens. */
const portsOf = (entries: MovedEntry[]) => entries.flatMap((e) => portOfEntry(e) ?? []);

async function allFree(probe: MoveProbe, entries: MovedEntry[]): Promise<boolean> {
  return (
    (await Promise.all(portsOf(entries).map((q) => probe.portFree(q)))).every(Boolean) &&
    entries.every((e) => probe.cwdFree(e.cwd))
  );
}

/**
 * Stops pm2 through runit and proves it is gone: no pm2 process, dead sockets, free ports, and no process left in an
 * app's folder (an app without a known port could not be seen otherwise).
 */
export async function stopPm2(
  host: CliHost,
  p: MovePaths,
  probe: MoveProbe,
  entries: MovedEntry[],
  t: MoveTiming,
): Promise<void> {
  if (existsSync(p.pm2Service)) await sv(host, "force-stop", "pm2");
  const sockets = ["rpc.sock", "pub.sock"].map((n) => join(p.pm2Home, n));
  const gone = async () =>
    !probe.pm2Alive(host) &&
    (await Promise.all(sockets.map((s) => probe.socketDead(s)))).every(Boolean) &&
    (await allFree(probe, entries));
  if (!(await until(gone, t.stopMs, t.pollMs)))
    throw new MoveError(
      "pm2 or one of its apps is still running (process, socket, port or folder): nothing was signalled",
    );
}

/** The panel service down (it would start sites itself) and proven down; `sv -w 130` waits for a running stop. */
export async function panelDown(host: CliHost, t: MoveTiming): Promise<void> {
  await sv(host, "down", "panel", 130);
  const down = async () => (await host.system().runit.supervise("panel"))?.state === "down";
  if (!(await until(down, t.stopMs, t.pollMs))) throw new MoveError("the panel service could not be stopped");
}

/** The panel service up again, proven running. */
export async function panelUp(host: CliHost, t: MoveTiming): Promise<void> {
  await sv(host, "up", "panel");
  const up = async () => (await host.system().runit.supervise("panel"))?.state === "run";
  if (!(await until(up, t.stopMs, t.pollMs))) throw new MoveError("the panel service did not come back up");
}

/** Everything that must hold before the first change: tools, runsvdir, and every site's files. */
export function preflight(host: CliHost, entries: MovedEntry[]): void {
  const bin = join(host.paths.prefix, "bin");
  for (const tool of ["flock", "setsid"])
    if (!isExecutable(join(bin, tool))) throw new MoveError(`${tool} is not installed (pkg install util-linux)`);
  if (!daemonAlive(host)) throw new MoveError("runsvdir is not running: nothing can supervise the sites");
  for (const e of entries) {
    if (!existsSync(e.cwd)) throw new MoveError(`app "${e.name}": the folder in key "cwd" does not exist`);
    if (!existsSync(resolve(e.cwd, e.script)))
      throw new MoveError(`app "${e.name}": the file in key "script" does not exist`);
  }
}

/** Writes apps.json (600) from the converted entries. */
export function writeApps(p: MovePaths, entries: MovedEntry[]): void {
  writeAtomic(p.appsJson, `${JSON.stringify(entries, null, 2)}\n`, { mode: FILE });
}

/** Each site runs under runit with one stable pid for `verifyMs`, and its port (when known) answers. */
export async function verifySites(
  host: CliHost,
  entries: MovedEntry[],
  probe: MoveProbe,
  t: MoveTiming,
): Promise<void> {
  const runit = host.system().runit;
  const pids = new Map<string, number>();
  const sample = async () => {
    for (const e of entries) {
      const s = await runit.supervise(`site-${e.name}`);
      if (s?.state !== "run" || s.pid === null) throw new MoveError(`site-${e.name} is not running`);
      if (pids.get(e.name) !== undefined && pids.get(e.name) !== s.pid) throw new MoveError(`site-${e.name} restarted`);
      pids.set(e.name, s.pid);
    }
  };
  await sample();
  await Bun.sleep(t.verifyMs);
  await sample();
  for (const e of entries) {
    const port = portOfEntry(e);
    if (port !== null && (await probe.portFree(port)))
      throw new MoveError(`site-${e.name}: port ${port} does not answer`);
  }
}

/**
 * Puts the phone back: the current apps.json is kept in the backup, every `site-*` gets `down` and a force-stop and is
 * proven down, their ports and folders are proven free, apps.json comes back, and only then pm2 is opened again. The
 * old side is closed and checked before the other opens (PLAN/11 §6). The panel service comes back as it was.
 */
export async function restore(host: CliHost, p: MovePaths, probe: MoveProbe, t: MoveTiming): Promise<void> {
  const state = JSON.parse(readFileSync(join(p.backup, "state.json"), "utf8")) as BackupState;
  if (existsSync(p.appsJson)) {
    copyFileSync(p.appsJson, join(p.backup, "apps.json.attempt")); // what the move wrote
    chmodSync(join(p.backup, "apps.json.attempt"), FILE);
  }
  const sites = existsSync(host.paths.svdir) ? readdirSync(host.paths.svdir).filter((n) => /^site-/.test(n)) : [];
  for (const s of sites) {
    const down = join(host.paths.svdir, s, "down");
    if (!existsSync(down)) writeFileSync(down, "", { mode: FILE });
    await sv(host, "force-stop", s);
  }
  let entries: MovedEntry[] = [];
  try {
    entries = JSON.parse(readFileSync(p.appsJson, "utf8")) as MovedEntry[];
  } catch {
    // apps.json is missing or broken: the sites are stopped by name above, there is no port to prove
  }
  const runit = host.system().runit;
  const closed = async () => {
    for (const s of sites)
      if (!existsSync(join(host.paths.svdir, s, "down")) || (await runit.supervise(s))?.state === "run") return false;
    return allFree(probe, entries);
  };
  if (!(await until(closed, t.stopMs, t.pollMs)))
    throw new MoveError("a site is not down or still holds its port; pm2 was not started");
  if (state.appsJsonExisted) writeAtomic(p.appsJson, readFileSync(join(p.backup, "apps.json")), { mode: FILE });
  else rmSync(p.appsJson, { force: true });
  if (existsSync(p.pm2Service)) {
    if (!state.pm2DownExisted) rmSync(join(p.pm2Service, "down"), { force: true });
    await sv(host, "up", "pm2");
    const up = async () => (await runit.supervise("pm2"))?.state === "run";
    if (!state.pm2DownExisted && !(await until(up, t.stopMs, t.pollMs)))
      throw new MoveError("pm2 did not come back up");
  }
  if (state.panelWasUp) await panelUp(host, t);
  const done = `${p.backup}.rolled-back`;
  rmSync(done, { recursive: true, force: true });
  renameSync(p.backup, done);
}
