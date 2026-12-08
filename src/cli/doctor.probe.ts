// Doctor facts (PLAN/07 §3.1, §3.3): everything doctor and (0.5.1) init need to know about the phone, gathered
// read-only through CliHost + SystemAdapters. No file is created or written here (K12); `.env` values stay in memory.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { uptime } from "node:os";
import { join, resolve } from "node:path";
import { TermuxExecError } from "../server/exec/termux.exec";
import { pm2Present } from "../server/system/apps.runit.state";
import { type SuperviseState, SystemError } from "../server/system/system.types";
import { ENV_VARS } from "../shared/env.schema";
import type { Platform } from "../shared/platform";
import { type BootLogState, bootLogState } from "./boot.log";
import { type CliExecOptions, type CliHost, hostPlatform, type ProcInfo, probePaths } from "./cli.host";
import { type EnvFileValues, readEnvFile } from "./env.file";
import { readTunnelSkipped } from "./tunnel.skip";

/** dpkg packages doctor asks about. */
export const PROBED_PACKAGES = ["termux-services", "util-linux", "cloudflared", "postgresql", "termux-api"] as const;
/** dpkg packages doctor asks about on plain Linux (`runit` is reported in `linux.runit`). */
const LINUX_PACKAGES = ["util-linux", "cloudflared", "postgresql", "runit"] as const;
/** systemd unit that runs runsvdir on plain Linux. */
export const SYSTEMD_UNIT = "panel-termux";
/** dpkg state of a package: `broken` = present but not fully installed (half-installed, unpacked, …). */
export type PackageState = "installed" | "broken" | "missing";
/** Packages that must be held (`apt-mark hold`, C15). */
export const HELD_PACKAGES = ["cloudflared", "postgresql"] as const;
/** Android apps checked with `cmd package list packages`. */
export const ANDROID_APPS = { boot: "com.termux.boot", api: "com.termux.api" } as const;
/** runit services doctor reports. */
export const SERVICES = ["panel", "cloudflared", "postgres"] as const;
/** Binary names that are a panel server process (PLAN/07 §3.1 `panel_instances`). */
const PANEL_BINARIES = new Set([
  "panel",
  "panel.prev",
  "panel.new",
  "panel-android-arm64",
  "panel-linux-arm64",
  "panel-linux-x64",
]);
/** CLI subcommands: a process running one of them is not a server. */
const CLI_COMMANDS = new Set(["doctor", "docs", "env", "rollback", "init", "upgrade", "help"]);
/** Bun loads these from the cwd and they override `.env` (debate D8). */
const EXTRA_ENV = /^\.env\.(local|development|production|test|.+\.local)$/;
/** A Termux:Boot script that starts termux-services (doctor's check and init's boot step). */
export const BOOT_STARTS_SERVICES = /service-daemon|ensure-services|start-services/;
/** A site run script that runs a glibc binary (deploy/run.script.ts: `exec $PREFIX/bin/grun ./app`). */
const GRUN_EXEC = /\/bin\/grun\b/;
const PANEL_HEALTH_TIMEOUT_MS = 3000;
const CMD_TIMEOUT_MS = 5000;
const CMD = "/system/bin/cmd";
const DEFAULT_PORT = Number(ENV_VARS.find((v) => v.name === "PORT")?.default);
const DEFAULT_DATA_DIR = ENV_VARS.find((v) => v.name === "PANEL_DATA_DIR")?.default ?? "data";

/** Everything doctor checks, as plain facts (null = could not be determined). */
export type DoctorProbe = {
  mode: CliHost["mode"];
  /** Path layout in use (a fake host may be mode "fake" with the linux layout); decides which checks apply. */
  platform: Platform;
  /** Plain-Linux facts; null on Termux. `enabled` null = systemctl missing, `active` likewise; `nobus` = systemctl cannot reach the system bus (no dbus). */
  linux: {
    runit: PackageState;
    enabled: "enabled" | "disabled" | "missing" | "nobus" | null;
    active: boolean | null;
    root: boolean;
  } | null;
  /** Inside the Docker image: runit is the supervisor, there is no systemd. */
  container: boolean;
  arch: string;
  termuxEnv: CliHost["termuxEnv"];
  isTermux: boolean;
  freeBytes: number | null;
  files: { apt: boolean; pacman: boolean; binary: boolean; cfCert: boolean };
  packages: Record<(typeof PROBED_PACKAGES)[number], PackageState>;
  held: string[] | null;
  apps: Record<keyof typeof ANDROID_APPS, boolean | null>;
  pgDataMajor: string | null;
  pgBinMajor: string | null;
  daemonAlive: boolean;
  /**
   * runsvdir is dead but a runsv or a service process it started outlived it: only a SIGKILL does that (a stopped
   * runsvdir takes its runsv down with it), so Android killed it (phantom process killer, POCO 2026-11-29).
   */
  daemonKilled: boolean;
  /** Service folders whose runsv is gone; `orphan` = the service process still runs without it. */
  unsupervised: UnsupervisedService[];
  services: Record<(typeof SERVICES)[number], SuperviseState | null>;
  /** $SVDIR/pm2 exists without `down`: pm2 may still start the sites (the same guard the site services use). */
  pm2Present: boolean;
  /** `site-*` services that should run (no `down` file) and the ones among them without a runsv. */
  sites: { total: number; unsupervised: string[] };
  /** $PREFIX/bin/grun exists (package glibc-runner), and the `site-*` services whose run script execs it. */
  grun: { installed: boolean; sites: string[] };
  /** `panel init --skip tunnel` was the last init (tunnel.skip.ts). */
  tunnelSkipped: boolean;
  cfDownFile: boolean;
  /** sshd: runit runs it (`supervised`), the package's `down` file is there, or the user runs one by hand. */
  sshd: { supervised: boolean; down: boolean; manual: boolean };
  cfRunScript: string | null;
  cfConfig: string | null;
  env: EnvFileValues | null;
  port: number;
  dataDir: string;
  envExtraFiles: string[];
  dataDirMode: number | null;
  panelProcs: ProcInfo[];
  panelHealth: number | null;
  /** Host of APP_BASE_URL when it is a public https URL, and its GET status (null = unreachable). */
  publicHost: string | null;
  publicStatus: number | null;
  bootScript: boolean;
  /** Whether the last boot left a line in the boot log (boot.log.ts). */
  bootLog: BootLogState;
};

// Missing file, or a folder where a file was expected (a boot dir entry): no content.
const UNREADABLE = new Set(["ENOENT", "EISDIR"]);
const readOrNull = (file: string): string | null => {
  try {
    return readFileSync(file, "utf8");
  } catch (e) {
    if (UNREADABLE.has((e as NodeJS.ErrnoException).code ?? "")) return null;
    throw new Error(`doctor: read ${file} failed: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`, {
      cause: e,
    });
  }
};
// Sorted: readdir order is filesystem-dependent and these names reach doctor output and --json.
const listOrEmpty = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).sort() : []);

/** `exec` that turns a missing tool or timeout into null (a probe answer, not a doctor failure). */
async function tryExec(host: CliHost, tool: string, args: string[], opts: CliExecOptions = {}) {
  try {
    return await host.exec(tool, args, opts);
  } catch (e) {
    if (e instanceof TermuxExecError) return null; // missing command / timeout: the check reports "unknown"
    throw e;
  }
}

/** `dpkg -s` (LC_ALL=C, L8) `Status: <want> <flag> <state>`: `hold ok installed` is installed; no dpkg = missing. */
export async function dpkgState(host: CliHost, pkg: string): Promise<PackageState> {
  const r = await tryExec(host, "dpkg", ["-s", pkg], { lcAllC: true });
  const status = r?.code === 0 ? /^Status: (\S+) (\S+) (\S+)$/m.exec(r.stdout) : null;
  if (!status || status[3] === "not-installed" || status[3] === "config-files") return "missing";
  return status[2] === "ok" && status[3] === "installed" ? "installed" : "broken";
}

/** systemctl in a container/minimal image without dbus: it knows nothing about the unit, so say nothing about it. */
const noBus = (r: { stderr: string }) => /Failed to connect to (system )?bus/i.test(r.stderr);

/** `systemctl is-enabled panel-termux`: stdout is the state; an unknown unit prints only to stderr. */
async function unitEnabled(host: CliHost): Promise<NonNullable<DoctorProbe["linux"]>["enabled"]> {
  const r = await tryExec(host, "systemctl", ["is-enabled", SYSTEMD_UNIT]);
  if (!r) return null;
  if (r.code === 0) return "enabled";
  if (noBus(r)) return "nobus";
  return r.stdout.trim() ? "disabled" : "missing";
}

async function unitActive(host: CliHost): Promise<boolean | null> {
  const r = await tryExec(host, "systemctl", ["is-active", SYSTEMD_UNIT]);
  return r && !noBus(r) ? r.code === 0 : null;
}

async function androidApp(host: CliHost, id: string): Promise<boolean | null> {
  const r = await tryExec(host, CMD, ["package", "list", "packages", id], { timeoutMs: CMD_TIMEOUT_MS });
  if (r?.code !== 0) return null;
  return r.stdout.split("\n").some((l) => l.trim() === `package:${id}`);
}

async function pgBinMajor(host: CliHost): Promise<string | null> {
  const r = await tryExec(host, "postgres", ["--version"]);
  return r?.code === 0 ? (/\)\s*(\d+)/.exec(r.stdout)?.[1] ?? null) : null;
}

/** Server processes of this user other than doctor itself (cmdline without a CLI command, or `serve`). */
function panelProcs(host: CliHost): ProcInfo[] {
  return host.proc.list().filter((p) => {
    if (p.pid === host.proc.selfPid || p.uid !== host.proc.uid) return false;
    const name = p.exe.split("/").pop() ?? "";
    return PANEL_BINARIES.has(name) && !CLI_COMMANDS.has(p.cmdline[1] ?? "serve");
  });
}

const RUNSVDIR_COMM = "runsvdir";

/** runsvdir is alive: its pidfile names a live pid (on Linux also a process called runsvdir: pids are reused after a reboot). */
export function daemonAlive(host: CliHost, pidFile: string): boolean {
  const pid = Number(readOrNull(pidFile)?.trim());
  if (!Number.isInteger(pid) || pid <= 0 || !host.proc.alive(pid)) return false;
  return hostPlatform(host) !== "linux" || host.proc.comm(pid) === RUNSVDIR_COMM;
}

/** A runit service whose runsv is gone; `orphan` = its process still runs without runsv. */
export type UnsupervisedService = { name: string; orphan: boolean };

/**
 * Every service folder under SVDIR whose runsv is gone (runit adapter state `unsupervised`). Starting runsvdir then
 * makes the new runsv of an orphan crash-loop (port 8022, postmaster.pid, agent socket in use): init must not.
 */
export async function unsupervisedServices(host: CliHost): Promise<UnsupervisedService[]> {
  const dir = host.paths.svdir;
  if (!existsSync(dir)) return [];
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((d) => !d.name.startsWith(".") && (d.isDirectory() || d.isSymbolicLink()))
    .map((d) => d.name)
    .sort();
  const runit = host.system().runit;
  const out: UnsupervisedService[] = [];
  for (const name of names) {
    let s: SuperviseState | null;
    try {
      s = await runit.supervise(name);
    } catch (e) {
      // a folder this user cannot read (EACCES) is no runsv of ours: skip it rather than fail the whole probe
      if (e instanceof SystemError) continue;
      throw e;
    }
    if (s?.state === "unsupervised") out.push({ name, orphan: s.pid !== null });
  }
  return out;
}

/** The `site-*` folders without `down`, and which of them have no runsv (PLAN/11: a stopped site has `down`). */
function siteServices(svdir: string, unsupervised: UnsupervisedService[]): DoctorProbe["sites"] {
  const names = listOrEmpty(svdir).filter((n) => n.startsWith("site-") && !existsSync(join(svdir, n, "down")));
  return { total: names.length, unsupervised: names.filter((n) => unsupervised.some((u) => u.name === n)) };
}

/**
 * runsvdir is dead while an orphan or a live runsv (a supervised state) outlived it. The pidfile's age proves
 * nothing: it stays after `service-daemon stop` and a reboot without Termux:Boot, where every `stat` is stale too.
 */
function daemonKilled(alive: boolean, orphans: boolean, services: (SuperviseState | null)[]): boolean {
  if (alive) return false;
  return orphans || services.some((s) => s !== null && s.state !== "unsupervised" && s.state !== "unknown");
}

/** Hostname of an https APP_BASE_URL (not localhost), else null. */
function publicHostOf(url: string | undefined): string | null {
  if (!url || !URL.canParse(url)) return null;
  const u = new URL(url);
  return u.protocol === "https:" && u.hostname !== "localhost" ? u.hostname : null;
}

function modeOf(dir: string): number | null {
  try {
    return statSync(dir).mode & 0o777;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`doctor: stat ${dir} failed: ${(e as Error).message}`, { cause: e });
  }
}

/** Gathers every DoctorProbe fact; independent probes run in parallel. Never writes. */
export async function collectDoctorProbe(host: CliHost): Promise<DoctorProbe> {
  const { paths } = host;
  const p = probePaths(paths);
  const system = host.system();
  const env = readEnvFile(p.envFile);
  const port = Number(env?.PORT?.trim() || DEFAULT_PORT);
  const svc = (name: string) => join(paths.svdir, name);
  const publicHost = publicHostOf(env?.APP_BASE_URL);
  // varDir is $PREFIX/var on Termux and ~/panel/var on Linux (pathsFrom): that, not host.mode, tells the layout (fake hosts)
  const platform: Platform = paths.varDir === join(paths.prefix, "var") ? "termux" : "linux";
  const linux = platform === "linux";
  const names: readonly (typeof PROBED_PACKAGES)[number][] = linux
    ? LINUX_PACKAGES.filter((n) => n !== "runit")
    : PROBED_PACKAGES;
  const [packages, held, boot, api, binMajor, services, health, pub, sshd, linuxFacts] = await Promise.all([
    Promise.all(names.map(async (k) => [k, await dpkgState(host, k)] as const)),
    tryExec(host, "apt-mark", ["showhold"]),
    linux ? null : androidApp(host, ANDROID_APPS.boot),
    linux ? null : androidApp(host, ANDROID_APPS.api),
    pgBinMajor(host),
    Promise.all(SERVICES.map(async (s) => [s, await system.runit.supervise(s)] as const)),
    Number.isInteger(port) ? system.net.httpStatus(port, "/api/health", PANEL_HEALTH_TIMEOUT_MS) : null,
    publicHost ? system.cloudflared.probe(publicHost) : null,
    system.runit.supervise("sshd"),
    linux ? Promise.all([dpkgState(host, "runit"), unitEnabled(host), unitActive(host)]) : null,
  ]);
  const dataDir = resolve(paths.panelDir, env?.PANEL_DATA_DIR?.trim() || DEFAULT_DATA_DIR);
  const alive = daemonAlive(host, p.daemonPid);
  const unsupervised = await unsupervisedServices(host);
  return {
    mode: host.mode,
    platform,
    linux: linuxFacts
      ? { runit: linuxFacts[0], enabled: linuxFacts[1], active: linuxFacts[2], root: host.proc.uid === 0 }
      : null,
    container: host.container === true,
    arch: host.arch,
    termuxEnv: host.termuxEnv,
    isTermux: existsSync(p.pkg) || existsSync(p.apt) || Boolean(host.termuxEnv.TERMUX_VERSION),
    freeBytes: existsSync(paths.home) ? host.freeBytes(paths.home) : null,
    files: {
      apt: existsSync(p.apt),
      pacman: existsSync(p.pacman),
      binary: existsSync(p.binary),
      cfCert: existsSync(join(p.cloudflaredDir, "cert.pem")),
    },
    packages: {
      "termux-services": "missing",
      "termux-api": "missing",
      ...Object.fromEntries(packages),
    } as DoctorProbe["packages"],
    held:
      held?.code === 0
        ? held.stdout
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean)
        : null,
    apps: { boot, api },
    pgDataMajor: linux ? null : readOrNull(p.pgVersion)?.trim().split(".")[0] || null,
    pgBinMajor: binMajor,
    // Linux: systemd runs runsvdir (no pidfile); there is no Android killer to blame
    daemonAlive: alive || linuxFacts?.[2] === true,
    daemonKilled:
      !linux &&
      daemonKilled(
        alive,
        unsupervised.some((u) => u.orphan),
        [...services.map(([, s]) => s), sshd],
      ),
    unsupervised,
    pm2Present: pm2Present(paths.svdir),
    sites: siteServices(paths.svdir, unsupervised),
    grun: {
      installed: existsSync(join(paths.prefix, "bin", "grun")),
      sites: listOrEmpty(paths.svdir).filter(
        (n) => n.startsWith("site-") && GRUN_EXEC.test(readOrNull(join(svc(n), "run")) ?? ""),
      ),
    },
    services: Object.fromEntries(services) as DoctorProbe["services"],
    tunnelSkipped: readTunnelSkipped(paths),
    cfDownFile: existsSync(join(svc("cloudflared"), "down")),
    sshd: {
      supervised: sshd?.state === "run",
      down: existsSync(join(svc("sshd"), "down")),
      manual: host.proc.list().some((q) => q.uid === host.proc.uid && (q.exe.split("/").pop() ?? "") === "sshd"),
    },
    cfRunScript: readOrNull(join(svc("cloudflared"), "run")),
    cfConfig: readOrNull(join(p.cloudflaredDir, "config.yml")),
    env,
    port,
    dataDir,
    envExtraFiles: listOrEmpty(paths.panelDir).filter((n) => EXTRA_ENV.test(n)),
    dataDirMode: modeOf(dataDir),
    panelProcs: panelProcs(host),
    panelHealth: health,
    publicHost,
    publicStatus: pub?.status ?? null,
    bootScript: listOrEmpty(p.bootDir).some((n) => BOOT_STARTS_SERVICES.test(readOrNull(join(p.bootDir, n)) ?? "")),
    bootLog: bootLogState(paths, Date.now() - uptime() * 1000),
  };
}
