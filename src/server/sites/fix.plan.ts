// Plans of the integration fixes (PLAN/06 §3.3, §6.2) and which of them GET /integration offers (`fixes[]`); the list,
// preview and apply share them.
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import type { FixAvailability, FixBackup, FixBlockReason, FixChange, FixEffects, FixKey } from "../../shared/fix.types";
import type { IntegrationCheckKey } from "../../shared/site.types";
import { entryBinary, parseApps } from "./apps.file";
import { planAppsRebuild } from "./apps.rebuild";
import { type FixBackupEntry, latestFixBackups } from "./fix.backup";
import { type SiteCtx, sitePaths } from "./site.checks";
import { readBytesOrNull, readTextOrNull } from "./site.files";

/** Site context plus the panel data dir (fix backups); without it `lastFixes` is empty. */
export type FixCtx = SiteCtx & { dataDir?: string };
/** Every fix, in the order the card lists them. */
export const FIX_KEYS: readonly FixKey[] = ["sites_dir_create", "apps_json_rebuild"];
/** A change of apps.json ready to write. */
export type FilePatch = { path: string; original: Buffer; sha: string; candidate: Buffer; changes: FixChange[] };
/** What a fix would do now; `patch` null = only new files are made (sites_dir_create: folder, apps.json). */
export type FixPlan =
  | { kind: "patch"; patch: FilePatch | null; effects: FixEffects }
  | { kind: "unchanged" }
  | { kind: "manual"; reason: FixBlockReason };

/** Effects of a fix that changes nothing visible (preview of `unchanged`). */
export const NO_EFFECTS: FixEffects = { addApps: [], fromBackup: false, dir: null };
/** sha256 hex of bytes. */
export const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** realpath, or null when the path does not exist. */
function realOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`realpath ${path}: ${(e as Error).message}`, { cause: e });
  }
}

/** apps.json entries, or [] when the file is missing or invalid (its own check reports that). */
function panelEntries(ctx: SiteCtx): Record<string, unknown>[] {
  try {
    return parseApps(readTextOrNull(sitePaths(ctx).appsJson));
  } catch {
    return []; // apps_json check shows the parse error
  }
}

/** Names of apps.json entries that can run: a non-empty string `script` and every binary present. */
export function runnablePanelApps(ctx: SiteCtx): string[] {
  const { sitesDir } = sitePaths(ctx);
  return panelEntries(ctx)
    .filter((a) => typeof a.script === "string" && a.script !== "")
    .filter((a) => entryBinary(a, sitesDir).every((f) => existsSync(f)))
    .map((a) => a.name as string);
}

/** FixBackup view of a backup entry: edited since (sha8 of the live file differs) and the sites a restore affects. */
function fixBackupView(ctx: SiteCtx, e: FixBackupEntry): FixBackup {
  const cur = readBytesOrNull(sitePaths(ctx).appsJson);
  return {
    id: e.id,
    file: e.file,
    at: e.at,
    changedSince: cur === null || sha256(cur).slice(0, 8) !== e.sha8,
    affectedSites: panelEntries(ctx).map((a) => a.name as string),
  };
}

/** `Integration.lastFixes`: newest backup of each fixed file, newest first (undo is per file). */
export const lastFixesOf = (ctx: FixCtx): FixBackup[] =>
  ctx.dataDir ? latestFixBackups(ctx.dataDir).map((e) => fixBackupView(ctx, e)) : [];

/** Sites folder missing → make it (+ apps.json), only below HOME. */
function planSitesDir(ctx: SiteCtx): FixPlan {
  const dir = resolve(sitePaths(ctx).sitesDir);
  if (existsSync(dir)) return { kind: "unchanged" };
  let parent = dirname(dir);
  while (!existsSync(parent) && parent !== dirname(parent)) parent = dirname(parent);
  const home = realOrNull(ctx.system.home);
  const real = realOrNull(parent);
  if (!home || !real || (real !== home && !real.startsWith(home + sep)))
    return { kind: "manual", reason: "sites_dir_outside_home" };
  return { kind: "patch", patch: null, effects: { ...NO_EFFECTS, dir } };
}

function planAppsJson(ctx: SiteCtx): FixPlan {
  const r = planAppsRebuild(ctx);
  if (r === null) return { kind: "unchanged" };
  const { path, original, candidate, changes, names, fromBackup } = r;
  return {
    kind: "patch",
    effects: { ...NO_EFFECTS, addApps: names, fromBackup },
    patch: { path, original, sha: sha256(original), candidate, changes },
  };
}

/** Plan of fix `key` from the files as they are now. */
export const planFix = (ctx: SiteCtx, key: FixKey): FixPlan =>
  key === "apps_json_rebuild" ? planAppsJson(ctx) : planSitesDir(ctx);

/** Checks each fix resolves; the first one decides whether it is offered. A missing folder is one row with apps.json. */
const RESOLVES: Record<FixKey, [IntegrationCheckKey, ...IntegrationCheckKey[]]> = {
  sites_dir_create: ["sites_dir", "apps_json"],
  apps_json_rebuild: ["apps_json"],
};

/** `Integration.fixes`: a fix is listed when its check fails, no earlier fix claimed it and there is something to do. */
export function fixAvailability(ctx: SiteCtx, failing: ReadonlySet<IntegrationCheckKey>): FixAvailability[] {
  const out: FixAvailability[] = [];
  const claimed = new Set<IntegrationCheckKey>();
  for (const key of FIX_KEYS) {
    const open = (k: IntegrationCheckKey) => failing.has(k) && !claimed.has(k);
    if (!open(RESOLVES[key][0])) continue;
    const plan = planFix(ctx, key);
    if (plan.kind === "unchanged") continue;
    const checks = RESOLVES[key].filter(open);
    out.push(
      plan.kind === "patch" ? { key, checks, available: true } : { key, checks, available: false, reason: plan.reason },
    );
    for (const k of checks) claimed.add(k);
  }
  return out;
}
