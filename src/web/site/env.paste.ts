// "Tempel .env" (PLAN/03 §5.6): parse pasted text with the shared Bun codec into a preview, then merge into the draft.
import { decodeEnvValue, envValueProblem, expandsVariable } from "@/shared/env.codec";
import { ENV_KEY_RE } from "@/shared/site.types";
import { type JsonPasteEntry, parseJsonPaste, stripDockerPrefix, yamlLineToEnv } from "./env.paste-formats";
import { type EnvDraft, type EnvRow, newEnvRow } from "./env.rows";

/** What is wrong (or worth knowing) about one pasted line; `entry` and `dollar` do not block applying it. */
export type PasteProblem = "invalid" | "locked" | "entry" | "duplicate" | "multiline" | "quote" | "too_long" | "dollar";

/** One `KEY=value` line of the paste; `action: "skip"` lines are not applied. */
export type PasteEntry = {
  line: number;
  key: string;
  value: string;
  action: "new" | "replace" | "skip";
  problems: PasteProblem[];
};

/** Keys the paste is judged against: already present, owned by the panel, set in apps.json. */
export type PasteCtx = { existing: readonly string[]; locked: readonly string[]; entry: readonly string[] };

/** Problems that make an entry skipped. */
export const BLOCKING: ReadonlySet<PasteProblem> = new Set([
  "invalid",
  "locked",
  "duplicate",
  "multiline",
  "quote",
  "too_long",
]);
const LINE = /^\s*(?:export\s+)?([^=\s]+)\s*=(.*)$/;
const QUOTES = new Set(["'", '"', "`"]);

/** Quote char a raw value opens without closing on the same line (Bun then reads following lines), else null. */
function openQuote(raw: string): string | null {
  const s = raw.trimStart();
  const q = s[0] ?? "";
  if (!QUOTES.has(q)) return null;
  for (let i = 1; i < s.length; i++) {
    if (s[i] === "\\") i++;
    else if (s[i] === q) return null;
  }
  return q;
}

/** Problems of a key, the same for every format. */
function keyProblems(key: string, ctx: PasteCtx): PasteProblem[] {
  if (!ENV_KEY_RE.test(key)) return ["invalid"];
  if (ctx.locked.includes(key)) return ["locked"];
  return ctx.entry.includes(key) ? ["entry"] : [];
}

/** Entries of a JSON object: values are literal (no quoting or `$` rules), only envValueProblem applies. */
function jsonEntries(items: readonly JsonPasteEntry[], ctx: PasteCtx): PasteEntry[] {
  return items.map((it) => {
    const problems = keyProblems(it.key, ctx);
    const valueProblem = it.bad ? "invalid" : envValueProblem(it.value);
    if (valueProblem) problems.push(valueProblem);
    return { line: it.line, key: it.key, value: it.value, action: "new", problems };
  });
}

/** Entries of `.env`-style lines (also `export`, `KEY: value`, docker `-e KEY=VAL`); CRLF and CR line ends work. */
function lineEntries(text: string, ctx: PasteCtx): PasteEntry[] {
  const entries: PasteEntry[] = [];
  let quote: string | null = null; // inside a multi-line value: skip its continuation lines
  text.split(/\r\n?|\n/).forEach((rawLine, i) => {
    if (quote) {
      if (rawLine.includes(quote)) quote = null;
      return;
    }
    if (rawLine.trim() === "" || rawLine.trimStart().startsWith("#")) return;
    const m = LINE.exec(yamlLineToEnv(rawLine) ?? stripDockerPrefix(rawLine));
    if (!m) {
      entries.push({ line: i + 1, key: "", value: "", action: "skip", problems: ["invalid"] });
      return;
    }
    const key = m[1] ?? "";
    const raw = m[2] ?? "";
    const problems = keyProblems(key, ctx);
    quote = openQuote(raw);
    const value = quote ? "" : decodeEnvValue(raw);
    const valueProblem = quote ? "multiline" : envValueProblem(value);
    if (valueProblem) problems.push(valueProblem);
    if (expandsVariable(raw)) problems.push("dollar");
    entries.push({ line: i + 1, key, value, action: "new", problems });
  });
  return entries;
}

/** Preview rows of a pasted `.env` (or JSON object, `KEY: value`, docker `-e`). Blank and `#` lines are skipped; for repeated keys the last line wins. */
export function parseEnvPaste(text: string, ctx: PasteCtx): PasteEntry[] {
  const json = parseJsonPaste(text);
  const entries = json ? jsonEntries(json, ctx) : lineEntries(text, ctx);
  const lastIndex = new Map(entries.map((e, i) => [e.key, i]));
  return entries.map((e, i) => {
    // An invalid line may hold anything (a secret pasted by mistake): keep only its line number, never its text.
    if (e.problems.includes("invalid")) return { ...e, key: "", value: "", action: "skip" };
    const problems = e.key && lastIndex.get(e.key) !== i ? [...e.problems, "duplicate" as const] : e.problems;
    const blocked = problems.some((p) => BLOCKING.has(p));
    return { ...e, problems, action: blocked ? "skip" : ctx.existing.includes(e.key) ? "replace" : "new" };
  });
}

/** Number of preview rows that will be applied. */
export const pasteApplicable = (entries: readonly PasteEntry[]): number =>
  entries.filter((e) => e.action !== "skip").length;

const isBlank = (r: EnvRow): boolean => r.key.trim() === "" && r.value === "";

/**
 * Merges applicable entries into the draft: existing keys get a replacement (and stop being unset); a key already in a
 * row overwrites that row; others become rows. Blank rows are dropped, and new rows take the place of the blank
 * `targetId` row (else go last). Nothing applicable returns the same draft; untouched parts keep their identity.
 */
export function applyPaste(draft: EnvDraft, entries: readonly PasteEntry[], targetId?: number): EnvDraft {
  const todo = entries.filter((e) => e.action !== "skip");
  if (todo.length === 0) return draft;
  let replaced = draft.replaced;
  let unset = draft.unset;
  for (const e of todo.filter((x) => x.action === "replace")) {
    replaced = { ...replaced, [e.key]: e.value };
    if (unset.has(e.key)) unset = new Set([...unset].filter((k) => k !== e.key));
  }
  const values = new Map(todo.filter((e) => e.action === "new").map((e) => [e.key, e.value]));
  const used = new Set<string>();
  const kept: EnvRow[] = [];
  let at = -1;
  for (const r of draft.rows) {
    if (isBlank(r)) {
      if (r.id === targetId) at = kept.length;
      continue;
    }
    const key = r.key.trim();
    if (values.has(key)) used.add(key);
    kept.push(values.has(key) ? { ...r, value: values.get(key) ?? "" } : r);
  }
  const fresh = [...values].filter(([k]) => !used.has(k)).map(([k, v]) => newEnvRow(k, v));
  const insertAt = at < 0 ? kept.length : at;
  return { replaced, unset, rows: [...kept.slice(0, insertAt), ...fresh, ...kept.slice(insertAt)] };
}
