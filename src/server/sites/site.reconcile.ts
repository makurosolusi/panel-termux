// Boot (PLAN/11 §5): a runnable apps.json entry without a service gets one (a restore on a new phone). Folders without
// an entry are left alone. A service installed but never started (marker `unstarted`) is started too.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { termuxPrefix } from "../exec/termux.exec";
import { log } from "../log.service";
import { cleanSiteLeftovers, SITE_PREFIX, UNSTARTED } from "../system/apps.runit.state";
import { runnablePanelApps } from "./fix.plan";
import type { SiteCtx } from "./site.checks";

/** Deletes half-built service folders, then installs and starts the missing services one by one; a failure is logged and does not stop the others. */
export async function reconcileSites(ctx: SiteCtx): Promise<string[]> {
  const { apps } = ctx.system;
  const svdir = join(ctx.system.varDir ?? join(ctx.system.prefix ?? termuxPrefix(), "var"), "service");
  cleanSiteLeftovers(svdir);
  const started: string[] = [];
  const known = new Set((await apps.list()).map((a) => a.name));
  // a folder still marked `unstarted` was installed but never started (a crash in between): nobody stopped it on purpose
  const never = (n: string) => existsSync(join(svdir, SITE_PREFIX + n, UNSTARTED));
  const missing = runnablePanelApps(ctx).filter((n) => !known.has(n) || never(n));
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
