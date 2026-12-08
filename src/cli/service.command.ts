// `panel service status|start|stop|restart|logs|install`: one path to the runit services instead of raw `sv`. Works
// the same on Termux and Linux (SVDIR/LOGDIR come from the host). `install` is an alias of `panel init` (cli.main).
import { existsSync } from "node:fs";
import { ENV_VARS } from "../shared/env.schema";
import { type CliHost, probePaths } from "./cli.host";
import { tr } from "./cli.locale";
import type { CliIo, Command, ParsedArgs } from "./cli.main";
import { CliExit } from "./cli.output";
import { readEnvFile } from "./env.file";
import { daemonAlive, waitFor } from "./init.runit";
import { logsCommand } from "./service.logs";
import { allNames, hasDownFile, PANEL, requireService, serviceNames } from "./service.names";

const USAGE = 2;
const FAILED = 1;
const NEEDS_USER = 3;
const CANCELLED = 4;
const SV_WAIT_SEC = 130; // panel shutdown waits up to 120 s for a running site change (same as panel init)
const SV_TIMEOUT_MS = (SV_WAIT_SEC + 10) * 1000;
const HEALTH_WAIT_MS = 60_000;
const HEALTH_POLL_MS = 1000;
const DEFAULT_PORT = Number(ENV_VARS.find((v) => v.name === "PORT")?.default);
const SV_VERB = { start: "up", stop: "down", restart: "restart" } as const;
type Action = keyof typeof SV_VERB;
const ACTIONS = Object.keys(SV_VERB) as Action[];
const SUBS = ["status", ...ACTIONS, "logs"];

/** Test knobs: how long restart waits for /api/health and how often it asks. */
export type ServiceOpts = { healthMs?: number; pollMs?: number; init?: Command };

const secs = (s: number) => {
  const [d, h, m] = [Math.floor(s / 86400), Math.floor((s % 86400) / 3600), Math.floor((s % 3600) / 60)];
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
};

/** Table of the services in SVDIR, runsvdir state; exit 1 when a service that should run does not. */
async function status(host: CliHost, io: CliIo, filter: string | undefined): Promise<number> {
  const names = filter ? [requireService(host, filter)] : serviceNames(host);
  const rows: string[][] = [[tr("SERVICE", "LAYANAN"), tr("STATE", "STATUS"), "PID", tr("UPTIME", "AKTIF")]];
  let broken = 0;
  for (const name of names) {
    const s = await host.system().runit.supervise(name);
    const state = s?.state ?? "unknown";
    if (state !== "run" && s?.wantUp !== false && !hasDownFile(host, name)) broken++;
    rows.push([name, state, s?.pid ? String(s.pid) : "-", s?.uptimeSec !== undefined ? secs(s.uptimeSec) : "-"]);
  }
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length))) ?? [];
  for (const r of rows)
    io.out.line(
      r
        .map((c, i) => c.padEnd(widths[i] ?? 0))
        .join("  ")
        .trimEnd(),
    );
  const alive = daemonAlive(host);
  io.out.line(
    `runsvdir: ${alive ? tr("running", "berjalan") : tr("NOT running", "TIDAK berjalan")}${alive ? "" : ` (${tr("start it: panel init", "nyalakan: panel init")})`}`,
  );
  return broken > 0 || !alive ? FAILED : 0;
}

/** Waits for /api/health after a panel restart; exit 1 when it never answers. */
async function awaitHealth(host: CliHost, io: CliIo, opts: ServiceOpts): Promise<void> {
  const port = Number(readEnvFile(probePaths(host.paths).envFile)?.PORT?.trim() || DEFAULT_PORT);
  const ms = opts.healthMs ?? HEALTH_WAIT_MS;
  io.out.line(tr("Waiting for the panel to answer...", "Menunggu panel menjawab..."));
  const ok = await waitFor(async () => (await host.health(port)) !== null, ms, opts.pollMs ?? HEALTH_POLL_MS);
  if (!ok)
    throw new CliExit(
      FAILED,
      tr(
        `The panel does not answer on port ${port} after ${Math.round(ms / 1000)} s.`,
        `Panel belum menjawab di port ${port} setelah ${Math.round(ms / 1000)} dtk.`,
      ),
      tr("read the log: panel service logs panel", "baca lognya: panel service logs panel"),
    );
  io.out.check("ok", tr("The panel is running and answers", "Panel berjalan dan menjawab"));
}

/** start/stop/restart of one name or `all`; stopping the panel (or `all`) asks first, --yes skips. */
async function control(action: Action, args: ParsedArgs, io: CliIo, opts: ServiceOpts): Promise<number> {
  const host = await io.host();
  const given = args.positionals[1] ?? (action === "restart" ? PANEL : undefined);
  if (given === undefined)
    throw new CliExit(
      USAGE,
      tr(`panel service ${action} needs a service name`, `panel service ${action} butuh nama layanan`),
      `panel service status`,
    );
  const name = requireService(host, given, true);
  const targets = name === "all" ? allNames(serviceNames(host)) : [name];
  if (action === "stop" && (name === PANEL || name === "all") && args.values.yes !== true) {
    const why =
      name === PANEL
        ? tr("The web panel goes down.", "Panel web akan mati.")
        : tr("All sites go down.", "Semua situs akan mati.");
    if (!host.tty.isTty)
      throw new CliExit(
        NEEDS_USER,
        `${why} ${tr("Not asking without a terminal.", "Tidak bertanya tanpa terminal.")}`,
        `panel service stop ${name} --yes`,
      );
    if (!(await host.tty.confirm(`${why} ${tr(`Stop ${name}?`, `Hentikan ${name}?`)}`, false)))
      throw new CliExit(CANCELLED, tr("Cancelled. Nothing was changed.", "Dibatalkan. Tidak ada yang diubah."));
  }
  let failed = 0;
  for (const t of targets) {
    const wait = t === PANEL ? ["-w", String(SV_WAIT_SEC)] : [];
    const r = await host.exec("sv", [...wait, SV_VERB[action], t], { timeoutMs: SV_TIMEOUT_MS });
    const text = (r.stdout + r.stderr).trim();
    if (r.code === 0) io.out.check("ok", `${t}: ${action}`);
    else {
      failed++;
      io.out.check("error", `${t}: ${action} ${tr("failed", "gagal")} (${text.slice(0, 200) || `code ${r.code}`})`);
    }
  }
  if (failed > 0) return FAILED;
  if (action !== "stop" && targets.includes(PANEL)) await awaitHealth(host, io, opts);
  return 0;
}

/**
 * runit is mandatory: without `sv` offer `panel init` (it installs it). TTY asks, --yes just does it, otherwise
 * exit 1 with the exact command. Returns the init exit code when it ran, else null (runit is there).
 */
async function ensureRunit(host: CliHost, args: ParsedArgs, io: CliIo, opts: ServiceOpts): Promise<number | null> {
  if (existsSync(probePaths(host.paths).sv)) return null;
  const need = tr("runit is required (`sv` was not found).", "runit wajib ada (`sv` tidak ditemukan).");
  if (args.values.yes !== true) {
    if (!host.tty.isTty)
      throw new CliExit(FAILED, need, tr("install it with: panel init", "pasang dengan: panel init"));
    const q = tr(
      "runit is required. Install it now with `panel init`?",
      "runit wajib ada. Pasang sekarang dengan `panel init`?",
    );
    if (!(await host.tty.confirm(q, true)))
      throw new CliExit(FAILED, need, tr("install it with: panel init", "pasang dengan: panel init"));
  }
  const init = opts.init ?? (await import("./init.command")).initCommand;
  return init({ values: { yes: args.values.yes }, positionals: [] }, io);
}

/** `panel service <sub> [name]` with test knobs. */
export async function runService(args: ParsedArgs, io: CliIo, opts: ServiceOpts = {}): Promise<number> {
  const sub = args.positionals[0] ?? "";
  if (!SUBS.includes(sub))
    throw new CliExit(
      USAGE,
      sub
        ? `${tr("Unknown subcommand", "Subperintah tidak dikenal")}: ${sub}`
        : tr("Missing subcommand", "Subperintah kosong"),
      `${tr("one of", "salah satu")}: ${[...SUBS, "install"].join(", ")}`,
    );
  const host = await io.host();
  const installed = await ensureRunit(host, args, io, opts);
  if (installed !== null) return installed;
  if (sub === "status") return status(host, io, args.positionals[1]);
  if (sub === "logs") return logsCommand(args, io);
  return control(sub as Action, args, io, opts);
}

/** `panel service ...` (cli.main command table). */
export const serviceCommand: Command = (args, io) => runService(args, io);
