// Preflight checks of the deploy API (PLAN/03 §3.4 error table), thrown as ApiError before any job starts.
import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import type { ScriptRuntime, SiteRuntime } from "../../shared/site.types";
import { assertChildProcessOk } from "../android/restriction.service";
import type { Db } from "../db/client";
import { deploy } from "../db/schema";
import { ApiError } from "../routes/http.error";
import { envText } from "../sites/env.file";
import { writeAtomic } from "../sites/site.files";
import { SiteRefusedError, type SystemAdapters } from "../system/system.types";
import { appName, type SiteRow } from "./deploy.steps";
import { scriptRuntimeOf } from "./run.script";

/** Free space kept on the site's filesystem when app.new has to be copied there from another filesystem. */
const SITE_SPACE_MARGIN = 100 * 1000 * 1000;

/** What an adopted site's hand-written entry runs; null for managed sites (the panel writes `run`) or without an entry. */
export async function scriptRuntime(system: SystemAdapters, s: SiteRow): Promise<ScriptRuntime | null> {
  if (s.managed) return null;
  const p = (await system.apps.procs()).find((a) => a.name === appName(s));
  return p ? scriptRuntimeOf(p) : null;
}

/** Throws SiteRefusedError (409 with its reason) when the site's app could not be changed now: before a job touches files. */
export function assertChangeable({ apps }: SystemAdapters, s: SiteRow): void {
  const reason = apps.refusal(appName(s));
  if (reason) throw new SiteRefusedError(reason, `site-${appName(s)}`);
}

/** 409 `runtime_mismatch {expected, got}` when the entry runs native/grun and the binary needs the other. */
export function assertRuntime(expected: ScriptRuntime | null, got: SiteRuntime): void {
  if ((expected === "native" || expected === "grun") && expected !== got) {
    throw new ApiError(409, "runtime_mismatch", `the apps.json entry runs a ${expected} binary, this one is ${got}`, {
      expected,
      got,
    });
  }
}

/**
 * A managed site that never ran: no binary (`app`, `app.prev`) and no deploy row. An adopted site, or any site that
 * was deployed before, is existing and is never refused, even stopped.
 */
export function isFirstDeploy(db: Db, s: SiteRow): boolean {
  if (!s.managed || existsSync(`${s.dir}/app`) || existsSync(`${s.dir}/app.prev`)) return false;
  return db.select({ id: deploy.id }).from(deploy).where(eq(deploy.siteName, s.name)).limit(1).get() === undefined;
}

/** 409 `child_process_restrictions_required` for the first deploy of a managed site while the setting is off. */
export async function assertChildProcess(ctx: { db: Db; system: SystemAdapters }, s: SiteRow): Promise<void> {
  if (isFirstDeploy(ctx.db, s)) await assertChildProcessOk(ctx);
}

/** 409 `integration_required {failing}` for a managed site's first deploy while integration checks fail. */
export async function assertIntegration(s: SiteRow, failing: (() => Promise<string[]>) | undefined): Promise<void> {
  if (!s.managed || existsSync(`${s.dir}/app`) || !failing) return;
  const keys = await failing();
  if (keys.length)
    throw new ApiError(409, "integration_required", "the phone is not ready for sites", { failing: keys });
}

/** 507 `no_space` when app.new must be copied to another filesystem without size + 100 MB free there. */
export function assertSiteSpace(s: SiteRow, upload: string, sizeBytes: number, free: (p: string) => number): void {
  if (!existsSync(s.dir) || statSync(s.dir).dev === statSync(upload).dev) return;
  const needBytes = sizeBytes + SITE_SPACE_MARGIN;
  const freeNow = free(s.dir);
  if (freeNow < needBytes) {
    throw new ApiError(507, "no_space", `need ${needBytes} free bytes in ${s.dir}, have ${freeNow}`, {
      needBytes,
      freeBytes: freeNow,
    });
  }
}

const SITE_DIR_MODE = 0o700;
const ENV_MODE = 0o600;

/** A missing folder the panel can make again: a managed site without a database (its `.env` is only `PORT`). */
export const folderRecreatable = (s: Pick<SiteRow, "managed" | "database">): boolean => s.managed && !s.database;

/**
 * Site folder before an upload (R&D/07 #13). Missing + recreatable → made again (700) with `.env` `PORT`, the deploy
 * then brings the binary back; otherwise 409 `no_folder` `{ database }` (an adopted site's folder is the owner's; a
 * database site's DATABASE_URL password lived only in the lost `.env`). Returns true when it made the folder.
 */
export function ensureSiteFolder(s: SiteRow): boolean {
  if (existsSync(s.dir)) return false;
  if (!folderRecreatable(s))
    throw new ApiError(409, "no_folder", `site folder ${s.dir} does not exist`, { database: s.database !== null });
  mkdirSync(s.dir, { recursive: true, mode: SITE_DIR_MODE });
  writeAtomic(join(s.dir, ".env"), envText([["PORT", String(s.port)]]), { mode: ENV_MODE });
  return true;
}
