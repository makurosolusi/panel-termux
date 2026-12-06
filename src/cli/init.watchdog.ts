// Init step "watchdog" (PLAN/11 §7): installs deploy/watchdog/panel-watchdog next to the panel binary and schedules it
// with termux-job-scheduler every 15 minutes. Runs in every mode, so phones that already have the panel get it too. A job
// that starts runsvdir on its own (ensure-services) is cancelled: two starters would race. A missing or slow Termux:API
// is a warning, never a failure: the phone still works, it only does not heal itself after Android kills runsvdir.
// It also rewrites ~/.termux/boot/panel-termux when that is a known older text of ours (classifyBootScript): the new
// one logs each boot and runs this watchdog once, and existing phones only get it here (boot is not run on upgrade).
import { existsSync, mkdirSync, readFileSync } from "node:fs";
// @ts-expect-error TS2307: Bun embeds the shipped script as text (`type: "text"`); tsc has no module for it.
import WATCHDOG from "../../deploy/watchdog/panel-watchdog" with { type: "text" };
import { TermuxExecError } from "../server/exec/termux.exec";
import { writeAtomic } from "../server/sites/site.files";
import type { CliHost } from "./cli.host";
import { tr } from "./cli.locale";
import { BOOT_STARTS_SERVICES } from "./doctor.probe";
import { bootScript, classifyBootScript, watchdogFile } from "./init.boot";
import { defineStep, type InitContext, type PlanLine } from "./init.types";

/** Embedded deploy/watchdog/panel-watchdog. */
export const WATCHDOG_TEMPLATE = WATCHDOG as string;
/** Job id of our job: the same one every time, so a rerun replaces it instead of adding a second. */
export const WATCHDOG_JOB_ID = 4271;
/** 15 minutes, the shortest period Android accepts for a periodic job. */
export const WATCHDOG_PERIOD_MS = 900_000;
/** Every termux-job-scheduler call is short: it only talks to the Termux:API app. */
export const SCHEDULER_TIMEOUT_MS = 10_000;
const TOOL = "termux-job-scheduler";

export const watchdogPath = (host: CliHost) => watchdogFile(host.paths);

/** What the step found. `pending` null = the scheduler did not answer (no Termux:API or it hangs). */
export type WatchdogState = {
  file: string;
  fileCurrent: boolean;
  pending: string[] | null;
  /** The list could not be read (see pendingJobs): ours is scheduled again, nobody else's job is touched. */
  unknown: boolean;
  scheduled: boolean;
  /** Other jobs whose script starts runsvdir: id + the script's path. */
  stale: { id: number; script: string }[];
  /** ~/.termux/boot/panel-termux is an outdated script of ours: its path, else null. */
  oldBoot: string | null;
};

/**
 * The job list. `unknown` = the tool answered with rc 0 but with neither "Pending Job" lines nor "No jobs found":
 * Termux:API crashes while formatting a job that has a network constraint (NullPointerException in formatJobInfo) and
 * then prints nothing for every later `--pending`. That says nothing about which jobs exist.
 */
async function pendingJobs(host: CliHost): Promise<{ lines: string[]; unknown: boolean } | null> {
  try {
    const r = await host.exec(TOOL, ["--pending"], { timeoutMs: SCHEDULER_TIMEOUT_MS });
    if (r.code !== 0) return null;
    const lines = r.stdout.split("\n").filter((l) => /\bPending Job\s+\d+/i.test(l));
    return { lines, unknown: lines.length === 0 && !/No jobs found/i.test(r.stdout) };
  } catch (e) {
    if (e instanceof TermuxExecError) return null; // not installed, or it timed out
    throw e;
  }
}

const jobId = (line: string) => Number(/\bjob\s+(\d+)/i.exec(line)?.[1]);

/** A script path named in a job line whose file starts runsvdir. */
function startsServices(line: string): string | null {
  for (const token of line.split(/\s+/)) {
    if (!token.startsWith("/") || !existsSync(token)) continue;
    try {
      if (BOOT_STARTS_SERVICES.test(readFileSync(token, "utf8"))) return token;
    } catch {
      // unreadable: not ours to judge, left alone
    }
  }
  return null;
}

async function detect(ctx: InitContext): Promise<WatchdogState> {
  const file = watchdogPath(ctx.host);
  const jobs = await pendingJobs(ctx.host);
  const pending = jobs?.lines ?? null;
  const stale: WatchdogState["stale"] = [];
  let scheduled = false;
  for (const line of pending ?? []) {
    const id = jobId(line);
    // "(battery not low)" would keep it from running on a low battery; no "(persisted)" loses it at reboot. The phone
    // always prints "(network: NetworkRequest [...])", even for a job without a network condition: not a reason.
    if (id === WATCHDOG_JOB_ID)
      scheduled = line.includes(file) && /\(persisted\)/i.test(line) && !/\(battery not low\)/i.test(line);
    else {
      const script = startsServices(line);
      if (script !== null) stale.push({ id, script });
    }
  }
  const boot = classifyBootScript(ctx.host.paths);
  return {
    oldBoot: boot.kind === "old" ? boot.file : null,
    file,
    fileCurrent: existsSync(file) && readFileSync(file, "utf8") === WATCHDOG_TEMPLATE,
    pending,
    unknown: jobs?.unknown ?? false,
    scheduled,
    stale,
  };
}

const unreadable = () =>
  tr(
    "The job list of Termux:API cannot be read; the watchdog job is scheduled again and no other job is touched",
    "Daftar job Termux:API tidak bisa dibaca; job watchdog dijadwalkan lagi dan job lain tidak disentuh",
  );
const unconfirmed = () =>
  tr(
    "Could not confirm that the watchdog job is scheduled (the job list is empty or unreadable)",
    "Tidak bisa memastikan job watchdog terjadwal (daftar job kosong atau tidak terbaca)",
  );

const noApi = () =>
  tr(
    "Termux:API did not answer, so the watchdog is not scheduled (runit will not restart itself after Android kills it)",
    "Termux:API tidak menjawab, jadi watchdog tidak dijadwalkan (runit tidak menyala sendiri setelah dimatikan Android)",
  );

function plan(_ctx: InitContext, s: WatchdogState): PlanLine[] {
  const lines: PlanLine[] = [];
  if (!s.fileCurrent || s.unknown || (s.pending !== null && (!s.scheduled || s.stale.length > 0)))
    lines.push({
      kind: "action",
      text: tr(
        "Installing the watchdog that starts runit again when Android kills it (every 15 minutes)",
        "Memasang watchdog yang menyalakan lagi runit bila dimatikan Android (tiap 15 menit)",
      ),
    });
  if (s.oldBoot)
    lines.push({
      kind: "action",
      text: tr(
        "Updating the boot script (it now logs each boot and runs the watchdog once)",
        "Memperbarui skrip boot (kini mencatat tiap boot dan menjalankan watchdog sekali)",
      ),
    });
  if (s.pending === null) lines.push({ kind: "warning", text: noApi(), hint: "panel docs android" });
  if (s.unknown) lines.push({ kind: "warning", text: unreadable(), hint: "panel docs android" });
  return lines;
}

async function schedule(ctx: InitContext, args: string[]): Promise<boolean> {
  try {
    return (await ctx.host.exec(TOOL, args, { timeoutMs: SCHEDULER_TIMEOUT_MS })).code === 0;
  } catch (e) {
    if (e instanceof TermuxExecError) return false;
    throw e;
  }
}

async function apply(ctx: InitContext, s: WatchdogState): Promise<void> {
  if (!s.fileCurrent) {
    mkdirSync(ctx.host.paths.panelDir, { recursive: true });
    writeAtomic(s.file, WATCHDOG_TEMPLATE, { mode: 0o755 });
    ctx.state.changed.push(s.file);
  }
  if (s.oldBoot) {
    writeAtomic(s.oldBoot, bootScript(ctx.host.paths), { mode: 0o755 });
    ctx.state.changed.push(s.oldBoot);
  }
  if (s.pending === null) {
    ctx.out.check("warning", noApi(), "panel docs android");
    return;
  }
  // ours first: theirs is cancelled only once ours runs, so a failure leaves the phone with at least one starter
  const ok =
    s.scheduled ||
    (await schedule(ctx, [
      "--job-id",
      String(WATCHDOG_JOB_ID),
      "--script",
      s.file,
      "--period-ms",
      String(WATCHDOG_PERIOD_MS),
      // no --network: `--network none` makes every later `--pending` crash (see pendingJobs); offline the tunnel is down anyway
      "--battery-not-low",
      "false",
      "--persisted",
      "true",
    ]));
  if (!ok) {
    ctx.out.check("warning", noApi(), "panel docs android");
    return;
  }
  if (!s.scheduled) {
    // success only when the list shows our job; an empty list after scheduling proves nothing
    const after = await pendingJobs(ctx.host);
    const seen = after?.lines.some((l) => jobId(l) === WATCHDOG_JOB_ID && l.includes(s.file));
    if (seen) ctx.out.check("ok", tr("Watchdog scheduled every 15 minutes", "Watchdog dijadwalkan tiap 15 menit"));
    else ctx.out.check("warning", unconfirmed(), "panel docs android");
  }
  for (const j of s.stale) {
    if (await schedule(ctx, ["--cancel", "--job-id", String(j.id)]))
      ctx.out.line(
        tr(
          `Cancelled job ${j.id} (${j.script}) that also starts runit`,
          `Job ${j.id} (${j.script}) yang ikut menyalakan runit dibatalkan`,
        ),
      );
    else ctx.out.check("warning", tr(`Could not cancel job ${j.id}`, `Job ${j.id} tidak bisa dibatalkan`));
  }
}

/** The watchdog step. */
export const watchdogStep = defineStep<WatchdogState>({ id: "watchdog", detect, plan, apply });
