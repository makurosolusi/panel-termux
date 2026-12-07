// Init step 3 "runit" (PLAN/07 §4.1 row 3, K11b, m4, m5, lab L1) plus the runit helpers steps 4, 6, 7 and 10 share:
// waiting, `sv` with retry until runsv supervises the folder, and service folders built under a dot name + rename.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
// @ts-expect-error TS2307: Bun embeds the shipped script as text (`type: "text"`); tsc has no module for it.
import LOG_RUN from "../../deploy/sv/log/run" with { type: "text" };
import { installServiceDir as installDir, type ServiceFile } from "../server/system/service.dir";
import { type CliHost, hostPlatform, probePaths } from "./cli.host";
import { tr } from "./cli.locale";
import { CliExit } from "./cli.output";
import { orphanFix, unsupervisedLabel } from "./doctor.checks.services";
import { type UnsupervisedService, unsupervisedServices } from "./doctor.probe";
import { defineStep, INIT_EXIT, type InitContext } from "./init.types";

/** Waits of the service steps; tests pass small values. */
export type InitTiming = {
  /** runsvdir pidfile after `service-daemon start` (§4.1 row 3: ≤ 15 s). */
  daemonMs: number;
  /** `sv` retried until runsv supervises a new folder (runsvdir rescans every ~5 s). */
  svMs: number;
  /** /api/health after start/restart (§4.1 row 10: ≤ 30 s). */
  healthMs: number;
  pollMs: number;
};
/** Production waits. */
export const INIT_TIMING: InitTiming = { daemonMs: 15_000, svMs: 15_000, healthMs: 30_000, pollMs: 500 };

/** Polls `check` until true or `ms` passed; returns the last answer. */
export async function waitFor(check: () => boolean | Promise<boolean>, ms: number, pollMs: number): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return true;
    if (Date.now() >= end) return false;
    await Bun.sleep(pollMs);
  }
}

/** runsvdir is alive: its service-daemon pidfile names a live pid. */
export function daemonAlive(host: CliHost): boolean {
  const file = probePaths(host.paths).daemonPid;
  if (!existsSync(file)) return false;
  const pid = Number(readFileSync(file, "utf8").trim());
  return Number.isInteger(pid) && pid > 0 && host.proc.alive(pid);
}

/**
 * `sv <args>` (SVDIR/LOGDIR explicit through CliHost.exec), retried while runsv does not supervise the folder yet;
 * still failing after `t.svMs` → exit 1 with sv's own message (never secret: sv prints service paths only).
 */
export async function sv(ctx: InitContext, args: string[], t: InitTiming, timeoutMs?: number): Promise<void> {
  let last = "";
  const ok = await waitFor(
    async () => {
      const r = await ctx.host.exec("sv", args, timeoutMs ? { timeoutMs } : {});
      last = `${tr("code", "kode")} ${r.code}${r.stdout || r.stderr ? `: ${(r.stdout + r.stderr).trim().slice(0, 200)}` : ""}`;
      return r.code === 0;
    },
    t.svMs,
    t.pollMs,
  );
  if (!ok)
    throw new CliExit(
      INIT_EXIT.failed,
      tr(`Command sv ${args.join(" ")} failed (${last}).`, `Perintah sv ${args.join(" ")} gagal (${last}).`),
      tr(
        `make sure runit is running, then run again: ${ctx.resumeCommand()}`,
        `pastikan runit berjalan, lalu jalankan lagi: ${ctx.resumeCommand()}`,
      ),
    );
}

/** Removes `<svdir>/<name>/down` when present (recorded); the service then also starts after a reboot. */
export function removeDown(ctx: InitContext, name: string): void {
  const down = join(ctx.host.paths.svdir, name, "down");
  if (!existsSync(down)) return;
  rmSync(down, { force: true });
  ctx.state.changed.push(down);
}

/** termux-services' logger; `log/run` of our services links to it (output lands in $LOGDIR/sv/<name>/current). */
export const svloggerPath = (host: CliHost) => join(host.paths.prefix, "share", "termux-services", "svlogger");

/** log/run of panel and cloudflared: svlogd, or draining while an orphan svlogd holds the log lock (PLAN/11 §7). Termux paths; see logRun. */
export const SERVICE_LOG_RUN = LOG_RUN as string;

/** Termux literals of the shipped deploy/sv scripts (the only host-specific text in them). */
const TERMUX_PREFIX = "/data/data/com.termux/files/usr";
const TERMUX_HOME = "/data/data/com.termux/files/home";

/** Plain-Linux host (runit under `~/panel/var`, no termux-services). */
export const isLinuxHost = (host: CliHost) => hostPlatform(host) === "linux";

/** A shipped deploy/sv script with this host's paths; Termux layout returns `text` unchanged (byte for byte). */
export function renderTemplate(text: string, host: CliHost): string {
  if (!isLinuxHost(host)) return text;
  const { prefix, home, logdir } = host.paths;
  return text
    .replaceAll(`${TERMUX_PREFIX}/var/log`, logdir)
    .replaceAll(TERMUX_HOME, home)
    .replaceAll(TERMUX_PREFIX, prefix);
}

/** log/run for this host. */
export const logRun = (host: CliHost) => renderTemplate(SERVICE_LOG_RUN, host);

/**
 * Builds `<svdir>/.<name>.new` (run 755, `files` or log/run → svlogger, optional `down`) and renames it to `<svdir>/<name>`,
 * so runsvdir (which skips dot names) never sees a half-built folder (§4.2). The target must not exist.
 */
export function installServiceDir(
  ctx: InitContext,
  name: string,
  run: string,
  down: boolean,
  files: ServiceFile[] = [
    // Linux has no svlogger package file: the log/run is written out
    isLinuxHost(ctx.host)
      ? { path: "log/run", mode: 0o755, data: logRun(ctx.host) }
      : { path: "log/run", link: svloggerPath(ctx.host) },
  ],
): void {
  const svdir = ctx.host.paths.svdir;
  installDir(svdir, name, [{ path: "run", mode: 0o755, data: run }, ...files], { down });
  ctx.state.changed.push(join(svdir, name));
}

/** What step 3 found: runsvdir alive, and the services whose runsv is gone (orphans = their process still runs). */
export type RunitState = { alive: boolean; unsupervised: UnsupervisedService[] };

/** Step 3 with `timing` (tests shorten the waits). */
export const createRunitStep = (timing: InitTiming = INIT_TIMING) =>
  defineStep<RunitState>({
    id: "runit",
    detect: async (ctx) => ({ alive: daemonAlive(ctx.host), unsupervised: await unsupervisedServices(ctx.host) }),
    plan: (ctx, s) =>
      // Orphans (POCO 2026-11-29): a new runsvdir makes their new runsv crash-loop (port 8022, postmaster.pid, agent
      // socket in use) and every later `sv` fights over supervise/lock, so nothing may run until the phone reboots.
      s.unsupervised.some((u) => u.orphan)
        ? [
            {
              kind: "error",
              text: unsupervisedLabel(s.unsupervised),
              hint: tr(
                `${orphanFix()}. After the reboot run: ${ctx.resumeCommand()}`,
                `${orphanFix()}. Setelah HP menyala lagi, jalankan: ${ctx.resumeCommand()}`,
              ),
              blocks: true,
            },
          ]
        : s.alive
          ? []
          : [
              {
                kind: "action",
                text: tr("Starting runit (the Termux service manager)", "Menyalakan runit (pengelola layanan Termux)"),
              },
            ],
    async apply(ctx) {
      // stdio ignore + CliHost's clean env (K11b): runsvdir and every service inherit no ENV_VARS key; SVDIR/LOGDIR
      // explicit because a non-login ssh session has neither (m4, lab A). Exit 1 with runsvdir alive = ok (m5).
      const rc = await ctx.host.run("service-daemon", ["start"], { stdio: "ignore" });
      if (!(await waitFor(() => daemonAlive(ctx.host), timing.daemonMs, timing.pollMs)))
        throw new CliExit(
          INIT_EXIT.needsUser,
          tr(
            `runit is not running yet (service-daemon start code ${rc}).`,
            `runit belum menyala (service-daemon start kode ${rc}).`,
          ),
          // no orphans here (the plan refuses them), so a new login shell's service-daemon start is safe
          tr(
            `close and reopen Termux, then run: ${ctx.resumeCommand()} (if runit keeps stopping: Developer options → Disable child process restrictions, see panel docs android)`,
            `tutup dan buka lagi Termux, lalu jalankan: ${ctx.resumeCommand()} (bila runit terus berhenti: Opsi pengembang → Disable child process restrictions, lihat panel docs android)`,
          ),
        );
      ctx.out.check("ok", tr("runit is running", "runit berjalan"));
    },
  });

/** Step 3 (§4.1). */
export const runitStep = createRunitStep();
