// Service side of site.deploy / site.rollback / job.cleanup: app_restart (with the health baseline), the revert after
// an undo, and the health step (log tail logged redacted on failure).

import { existsSync } from "node:fs";
import { asc, eq } from "drizzle-orm";
import { siteHostname } from "../db/schema";
import { log } from "../log.service";
import { errMsg, type StepDef, StepError, type StepOutcome } from "../sites/job.step";
import type { SiteCtx } from "../sites/site.checks";
import { siteSecretsFor } from "../sites/site.secrets";
import { redactLines } from "../system/log.redact";
import { SiteRefusedError, SystemError } from "../system/system.types";
import { appName, binsOf, type DeployState, type SiteRow } from "./deploy.steps";
import { baselineOf, type HealthTiming, waitHealthy } from "./health.check";

const TAIL_LINES = 20;
const MS_PER_SEC = 1000;
/** Runs an apps call: a refused change → its reason as the code, other system errors → `app_failed`. */
export async function appsCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof SiteRefusedError) throw new StepError(e.reason, { service: e.service }, e.message);
    if (e instanceof SystemError) throw new StepError("app_failed", {}, e.message);
    throw e;
  }
}

/** (Re)starts the site's app with a new process from its apps.json entry, which also refreshes the service. */
export async function restartApp(ctx: SiteCtx, s: SiteRow): Promise<StepOutcome> {
  const name = appName(s);
  return appsCall(async () => {
    const known = (await ctx.system.apps.list()).some((a) => a.name === name);
    if (!(await ctx.system.apps.load(name, true)))
      throw new StepError("app_not_loaded", { name }, `apps.json has no entry ${name}`);
    return { code: known ? "app_restarted" : "app_started", params: { name } };
  });
}

/** app_restart; the baseline for `health` is read right after it. */
export const appRestartStep = (ctx: SiteCtx, s: SiteRow, st: DeployState): StepDef => ({
  key: "app_restart",
  async run() {
    st.restarted = true;
    const out = await restartApp(ctx, s);
    st.baseline = await appsCall(() => baselineOf(ctx.system.apps, appName(s)));
    return out;
  },
});

/**
 * Rollback hook: the service back in line with the restored files. No binary left (first deploy undone) → a managed app is
 * removed again, an adopted one stopped. Returns what was done (null = nothing).
 */
export async function revertApp(ctx: SiteCtx, s: SiteRow, st: DeployState): Promise<string | null> {
  if (!st.restarted) return null;
  const name = appName(s);
  if (existsSync(binsOf(s).app)) return (await restartApp(ctx, s)).code;
  if (s.managed) return (await appsCall(() => ctx.system.apps.remove(name))) ? "app_removed" : null;
  return (await appsCall(() => ctx.system.apps.control(name, "stop"))) ? "app_stopped" : null;
}

/** Writes the last log lines of the app (redacted) to the panel log, so a failed health check can be diagnosed. */
async function logTail(ctx: SiteCtx, s: SiteRow): Promise<void> {
  try {
    const lines = await ctx.system.apps.readLog(appName(s), TAIL_LINES);
    if (!lines?.length) return;
    const r = redactLines(lines, siteSecretsFor(ctx.db, appName(s)));
    log.warn(`[deploy] ${s.name}: log of ${appName(s)} (${r.redacted} masked):\n${r.lines.join("\n")}`);
  } catch (e) {
    log.warn(`[deploy] ${s.name}: log of ${appName(s)} unavailable: ${errMsg(e)}`);
  }
}

/** health per site settings (path/expect/timeout, Host = main domain); `timeoutMs` overrides (tests). */
export function healthStep(
  ctx: SiteCtx,
  s: SiteRow,
  st: DeployState,
  timing?: HealthTiming,
  timeoutMs?: number,
): StepDef {
  return {
    key: "health",
    async run() {
      const host = ctx.db
        .select({ h: siteHostname.hostname })
        .from(siteHostname)
        .where(eq(siteHostname.siteName, s.name))
        .orderBy(asc(siteHostname.createdAt))
        .get()?.h;
      const target = {
        app: appName(s),
        port: s.port,
        path: s.healthPath,
        expect: s.healthExpect,
        timeoutMs: timeoutMs ?? s.healthTimeoutSec * MS_PER_SEC,
        ...(host ? { host } : {}),
      };
      try {
        return await appsCall(() => waitHealthy(ctx.system, target, st.baseline, timing));
      } catch (e) {
        await logTail(ctx, s);
        throw e;
      }
    },
  };
}
