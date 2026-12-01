// Boot (PLAN/11 §5): a runnable apps.json entry without a service gets one (a restore on a new phone). Folders without
// an entry are left alone.
import { join } from "node:path";
import { termuxPrefix } from "../exec/termux.exec";
import { log } from "../log.service";
import { cleanSiteLeftovers } from "../system/apps.runit.state";
import { runnablePanelApps } from "./fix.plan";
import type { SiteCtx } from "./site.checks";

/** Deletes half-built service folders, then installs and starts the missing services one by one; a failure is logged and does not stop the others. */
export async function reconcileSites(ctx: SiteCtx): Promise<string[]> {
  const { apps } = ctx.system;
  cleanSiteLeftovers(join(ctx.system.prefix ?? termuxPrefix(), "var", "service"));
  const started: string[] = [];
  const known = new Set((await apps.list()).map((a) => a.name));
  const missing = runnablePanelApps(ctx).filter((n) => !known.has(n));
  const blocked = missing.length ? apps.supervisor() : null;
  if (blocked) {
    log.warn(`[sites] ${missing.join(", ")}: no service yet, and none can be made now (${blocked})`);
    return started;
  }
  for (const name of missing) {
    try {
      if (await apps.load(name)) started.push(name);
    } catch (e) {
      log.error(`[sites] boot: service of ${name} not started: ${(e as Error).message}`);
    }
  }
  if (started.length) log.info(`[sites] boot: started ${started.join(", ")} (no service yet)`);
  return started;
}
