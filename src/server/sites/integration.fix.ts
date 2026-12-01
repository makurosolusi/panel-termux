// In-UI integration fixes (PLAN/06 §3.4–3.5, §6.2; DECISIONS C1/C3/C6): preview, apply and restore. Synchronous under
// jobs.assertIdle() + backup.busy() + one `integration` action lock (F5). File contents and env values never reach the
// audit or the log.
import { mkdirSync, readFileSync } from "node:fs";
import type { FixEffects, FixKey, FixPreview, FixResult } from "../../shared/fix.types";
import { recordAudit } from "../audit.service";
import { log } from "../log.service";
import { createActionLocks } from "../panel/action.lock";
import { ApiError } from "../routes/http.error";
import { APPS_MODE, ensureAppsJson } from "./apps.file";
import { fixIoError, resolveFixBackup, saveFixBackup } from "./fix.backup";
import { FIX_KEYS, type FilePatch, type FixCtx, NO_EFFECTS, planFix, sha256 } from "./fix.plan";
import type { IntegrationService } from "./integration.service";
import type { JobRunner } from "./job.runner";
import { sitePaths } from "./site.checks";
import { readBytesOrNull, writeAtomic } from "./site.files";

const SITES_DIR_MODE = 0o700;

/** Deps of the fix service; `ctx.dataDir` holds the fix backups. */
export type IntegrationFixDeps = {
  ctx: FixCtx & { dataDir: string };
  jobs: Pick<JobRunner, "assertIdle">;
  backupBusy?: () => boolean;
  integration: IntegrationService;
};

const obj = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** Fix key from the URL, or 404 `not_found`. */
function fixKey(raw: string): FixKey {
  if (!FIX_KEYS.includes(raw as FixKey)) throw new ApiError(404, "not_found", `unknown fix ${JSON.stringify(raw)}`);
  return raw as FixKey;
}

/** Runs `fn`; ENOSPC → 507 `disk_full`, EACCES/EPERM → 422 `not_writable`, other errors re-thrown with `op`. */
async function io<T>(op: string, fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const code = fixIoError(e);
    if (code === "disk_full") throw new ApiError(507, "disk_full", `${op}: no space left on the device`);
    if (code === "not_writable") throw new ApiError(422, "not_writable", `${op}: permission denied`);
    if (e instanceof ApiError) throw e;
    throw new Error(`${op}: ${(e as Error).message}`, { cause: e });
  }
}

/** Fix service behind /api/panel/integration/{fixes,backups}. */
export function createIntegrationFixes(deps: IntegrationFixDeps) {
  const { ctx, jobs, integration } = deps;
  const { db, dataDir } = ctx;
  const withLock = createActionLocks();

  /** 409 `busy` while a site job or a backup runs, then the `integration` lock (a second click is 409 too). */
  function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    jobs.assertIdle();
    if (deps.backupBusy?.()) throw new ApiError(409, "busy", "a backup run or restore is in progress");
    return withLock("integration", fn);
  }

  const result = async (key: FixResult["key"], outcome: FixResult["outcome"]): Promise<FixResult> => ({
    key,
    outcome,
    integration: await integration.refresh(),
  });

  /** sites_dir_create: folder (700) and apps.json `[]`, each only when missing. */
  async function createMissing(actorId: string, key: FixKey, effects: FixEffects): Promise<void> {
    if (effects.dir) {
      const dir = effects.dir;
      await io(`create ${dir}`, () => mkdirSync(dir, { recursive: true, mode: SITES_DIR_MODE }));
    }
    await io("create apps.json", () => ensureAppsJson(ctx));
    recordAudit(db, { actorId, action: "integration.fix", target: key, meta: { key, outcome: "applied" } });
    log.info(`[integration] fix ${key} applied by ${actorId}`);
  }

  /** Steps 7–11 of PLAN/06 §3.4: re-check, backup, atomic write, sha after, audit. */
  async function write(actorId: string, key: FixKey, patch: FilePatch): Promise<void> {
    const now = readBytesOrNull(patch.path);
    if (now === null || sha256(now) !== patch.sha)
      throw new ApiError(409, "changed_during_fix", `${patch.path} changed while the fix ran`);
    const shaCand = sha256(patch.candidate);
    const backup = await io(`back up ${patch.path}`, () =>
      saveFixBackup(dataDir, "apps_json", patch.original, shaCand),
    );
    await io(`write ${patch.path}`, () => writeAtomic(patch.path, patch.candidate, { mode: APPS_MODE }));
    const live = readBytesOrNull(patch.path);
    const shaAfter = live === null ? null : sha256(live);
    if (shaAfter !== shaCand) log.warn(`[integration] ${patch.path} differs from the fix right after writing it`);
    recordAudit(db, {
      actorId,
      action: "integration.fix",
      target: key,
      meta: { key, file: "apps_json", backupId: backup.id, shaBefore: patch.sha, shaAfter, outcome: "applied" },
    });
    log.info(`[integration] fix ${key} applied to ${patch.path} by ${actorId} (backup ${backup.id})`);
  }

  return {
    /** POST /integration/fixes/:key/preview: the change and its sha, nothing written. */
    async preview(rawKey: string): Promise<FixPreview> {
      const key = fixKey(rawKey);
      const plan = planFix(ctx, key);
      if (plan.kind === "manual")
        throw new ApiError(422, "not_fixable", `fix ${key} cannot run: ${plan.reason}`, { reason: plan.reason });
      if (plan.kind === "unchanged") return { key, files: [], effects: NO_EFFECTS };
      const p = plan.patch;
      return {
        key,
        effects: plan.effects,
        files: p ? [{ file: "apps_json", path: p.path, sha: p.sha, changes: p.changes }] : [],
      };
    },

    /** POST /integration/fixes/:key with `{ expect: { path: sha } }` from the preview (PLAN/06 §3.4, §6.2). */
    async apply(actorId: string, rawKey: string, body: unknown): Promise<FixResult> {
      const key = fixKey(rawKey);
      const expect = obj(obj(body).expect);
      return exclusive(async () => {
        const plan = planFix(ctx, key);
        if (plan.kind === "manual")
          throw new ApiError(422, "not_fixable", `fix ${key} cannot run: ${plan.reason}`, { reason: plan.reason });
        if (plan.kind === "unchanged") return result(key, "unchanged");
        const patch = plan.patch;
        if (patch === null) {
          await createMissing(actorId, key, plan.effects);
          return result(key, "applied");
        }
        if (expect[patch.path] !== patch.sha)
          throw new ApiError(409, "changed", `${patch.path} changed since the preview`);
        await write(actorId, key, patch);
        return result(key, "applied");
      });
    },

    /** POST /integration/backups/:id/restore `{ force? }` (PLAN/06 §3.5). */
    async restore(actorId: string, id: string, body: unknown): Promise<FixResult> {
      const force = obj(body).force === true;
      const e = resolveFixBackup(dataDir, id);
      if (!e) throw new ApiError(404, "not_found", "no such fix backup");
      return exclusive(async () => {
        const path = sitePaths(ctx).appsJson;
        const cur = readBytesOrNull(path);
        if (!force && (cur === null || sha256(cur).slice(0, 8) !== e.sha8))
          throw new ApiError(409, "changed_since", `${path} was edited after the fix`);
        const bytes = readFileSync(e.path);
        // The backup is the unparsable file itself: putting it back is what undo means, so no check.
        // Undo of the undo: the current file is backed up as well (named after the bytes restored now).
        const undo =
          cur === null ? null : await io(`back up ${path}`, () => saveFixBackup(dataDir, e.file, cur, sha256(bytes)));
        await io(`write ${path}`, () => writeAtomic(path, bytes, { mode: APPS_MODE }));
        recordAudit(db, {
          actorId,
          action: "integration.restore",
          target: e.file,
          meta: { file: e.file, backupId: e.id, forced: force, undoId: undo?.id ?? null },
        });
        log.info(`[integration] ${e.file} restored from ${e.id} by ${actorId}${force ? " (forced)" : ""}`);
        return result("restore", "restored");
      });
    },
  };
}

/** The fix service instance type. */
export type IntegrationFixes = ReturnType<typeof createIntegrationFixes>;
