// Contract of the in-UI integration fixes (PLAN/06 §5.1): preview, apply, restore.
import type { Integration, IntegrationCheckKey } from "./site.types";

/**
 * Integration fixes the panel can apply itself. `sites_dir_create` makes whatever of sites folder and apps.json is
 * missing; `apps_json_rebuild` rewrites an unparsable apps.json from its .bak and the panel's site list (backup + undo).
 */
export type FixKey = "sites_dir_create" | "apps_json_rebuild";
/** Why the panel will not apply a fix (copy: setup.unfixable.*). */
export type FixBlockReason = "sites_dir_outside_home";
/** Per fix: which checks it resolves and whether it can run now. */
export type FixAvailability = { key: FixKey; checks: IntegrationCheckKey[] } & (
  | { available: true }
  | { available: false; reason: FixBlockReason }
);
/** Which file a change or backup belongs to. */
export type FixFile = "apps_json";
/** One hunk of the change (1-based lines of the current file). */
export type FixChange =
  | { kind: "add"; afterLine: number; lines: string[] }
  | { kind: "remove"; line: number; text: string };
/** Preview of one file; `sha` goes back in the apply request. */
export type FixFilePreview = { file: FixFile; path: string; sha: string; changes: FixChange[] };
/** What the change means, for the plain-language dialog. */
export type FixEffects = {
  /** apps_json_rebuild: the sites the new file lists. */
  addApps: string[];
  /** apps_json_rebuild: the new file starts from apps.json.bak (so adopted sites are kept). */
  fromBackup: boolean;
  /** sites_dir_create: the folder made (null = it exists). */
  dir: string | null;
};
/** POST /integration/fixes/:key/preview. */
export type FixPreview = { key: FixKey; files: FixFilePreview[]; effects: FixEffects };
/** Body of POST /integration/fixes/:key; `expect` = path → sha from the preview. */
export type FixApplyRequest = { expect: Record<string, string> };
/** Error codes of the fix endpoints. */
export type FixErrorCode =
  | "busy"
  | "changed"
  | "changed_during_fix"
  | "changed_since"
  | "not_fixable"
  | "disk_full"
  | "not_writable"
  | "not_found";
/** Latest panel backup of one file; `changedSince` = file edited after the fix (restore needs force). */
export type FixBackup = { id: string; file: FixFile; at: string; changedSince: boolean; affectedSites: string[] };
/** Result of a fix or a restore. */
export type FixResult = {
  key: FixKey | "restore";
  outcome: "applied" | "unchanged" | "restored";
  integration: Integration;
};
