// Smart paste into the env row inputs: decide when a paste is a whole .env, and merge its entries into the draft.
import { applyPaste, type PasteEntry, type PasteProblem, parseEnvPaste } from "./env.paste";
import { parseJsonPaste, stripDockerPrefix, yamlLineToEnv } from "./env.paste-formats";
import type { EnvDraft, EnvRow } from "./env.rows";

/** Why a pasted line was not added. */
export type SkipReason = Exclude<PasteProblem, "entry" | "dollar">;

/** One pasted line that was not added; `key` is empty for invalid lines (their text is never kept). */
export type PasteSkip = { line: number; key: string; reason: SkipReason };

/** The draft after a paste and what happened to the pasted lines. */
export type DraftPasteResult = { draft: EnvDraft; added: number; replaced: number; skipped: PasteSkip[] };

const KEY_ASSIGN = /^\s*[A-Za-z_][A-Za-z0-9_]*\s*=/;
const NO_CTX = { existing: [], locked: [], entry: [] };

/**
 * Whether a paste into a Name or Value field is a whole .env. Several lines qualify; in a Value field only when every
 * line is a valid entry (a PEM key or any other text keeps the browser's normal paste, as does a JSON value). A Name
 * field also takes a single `KEY=VALUE`, `KEY: value` or JSON object.
 */
export function wantsSmartPaste(field: "key" | "value", text: string): boolean {
  if (/[\r\n]/.test(text.replace(/[\r\n]+$/, ""))) {
    if (field === "key") return true;
    const entries = parseEnvPaste(text, NO_CTX);
    return parseJsonPaste(text) === null && entries.length > 0 && entries.every((e) => !e.problems.includes("invalid"));
  }
  if (field !== "key") return false;
  const line = stripDockerPrefix(text).replace(/^\s*export\s+/, "");
  return KEY_ASSIGN.test(line) || yamlLineToEnv(text) !== null || parseJsonPaste(text) !== null;
}

const BLOCKING_ORDER: readonly SkipReason[] = ["invalid", "locked", "duplicate", "multiline", "quote", "too_long"];

/** First blocking reason of a skipped entry. */
const reasonOf = (e: PasteEntry): SkipReason => BLOCKING_ORDER.find((r) => e.problems.includes(r)) ?? "invalid";

/** Counts of an applied paste: new rows, overwritten values (saved keys or rows already in the form), skipped lines. */
export function pasteCounts(draft: EnvDraft, entries: readonly PasteEntry[]): Omit<DraftPasteResult, "draft"> {
  const rowKeys = new Set(draft.rows.map((r) => r.key.trim()));
  const applied = entries.filter((e) => e.action !== "skip");
  const replaced = applied.filter((e) => e.action === "replace" || rowKeys.has(e.key)).length;
  return {
    added: applied.length - replaced,
    replaced,
    skipped: entries.filter((e) => e.action === "skip").map((e) => ({ line: e.line, key: e.key, reason: reasonOf(e) })),
  };
}

/**
 * Parses pasted `text` and merges it into the draft. `existing` = keys already saved on the site (replaced through
 * `draft.replaced`, like the dialog); `locked` = keys the panel owns (skipped, never dropped silently).
 */
export function smartPaste(
  draft: EnvDraft,
  text: string,
  opts: { targetId?: number; existing?: readonly string[]; locked: readonly string[] },
): DraftPasteResult {
  const entries = parseEnvPaste(text, { existing: opts.existing ?? [], locked: opts.locked, entry: [] });
  return { draft: applyPaste(draft, entries, opts.targetId), ...pasteCounts(draft, entries) };
}

/** Rows after "Apply" in the wizard's dialog: keys already in the form (shown as "replace") overwrite their row. */
export function wizardPaste(rows: EnvRow[], entries: readonly PasteEntry[]): EnvRow[] {
  const asRows = entries.map((e): PasteEntry => (e.action === "replace" ? { ...e, action: "new" } : e));
  return applyPaste({ replaced: {}, unset: new Set(), rows }, asRows).rows;
}
