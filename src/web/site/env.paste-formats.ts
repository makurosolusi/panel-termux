// Pre-steps of "Paste .env" for formats other than plain `KEY=value`: a JSON object, `KEY: value` and docker `-e KEY=VAL`.
// They only reshape input; the shared env.codec still decides what each value means.

/** One entry read from a JSON object; `bad` = the value is not a string, number or boolean. */
export type JsonPasteEntry = { line: number; key: string; value: string; bad: boolean };

/** A JSON number whose text survives `String()`: integers beyond 2^53 were already rounded by JSON.parse, so they are refused. */
const exactNumber = (v: unknown): boolean =>
  typeof v === "number" && Number.isFinite(v) && (!Number.isInteger(v) || Number.isSafeInteger(v));

/** Entries of a pasted JSON object (values taken literally), or null when the text is not a JSON object. */
export function parseJsonPaste(text: string): JsonPasteEntry[] | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) return null;
  let data: unknown;
  try {
    data = JSON.parse(trimmed);
  } catch {
    return null; // not JSON after all (e.g. a lone "{" line): the line parser reports it
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const lines = text.split(/\r\n?|\n/);
  return Object.entries(data).map(([key, v]) => {
    const found = lines.findIndex((l) => l.includes(JSON.stringify(key)));
    const ok = typeof v === "string" || typeof v === "boolean" || exactNumber(v);
    return { line: found < 0 ? 1 : found + 1, key, value: ok ? String(v) : "", bad: !ok };
  });
}

const DOCKER_PREFIX = /^\s*(?:-e\s+|--env[\s=]\s*|-\s+)/;
const YAML_LINE = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:(?:\s+(.*)|\s*)$/;

/** Drops a docker `-e ` / `--env ` (or compose `- `) prefix, and the quotes around the whole argument, so the line reads as `KEY=VAL`. */
export function stripDockerPrefix(line: string): string {
  if (!DOCKER_PREFIX.test(line)) return line;
  const arg = line.replace(DOCKER_PREFIX, "").trim();
  const q = arg[0];
  return (q === '"' || q === "'") && arg.length > 1 && arg.endsWith(q) && arg.includes("=") ? arg.slice(1, -1) : arg;
}

/** `KEY: value` (yaml-ish) rewritten as `KEY=value`; null for any other line. */
export function yamlLineToEnv(line: string): string | null {
  const m = YAML_LINE.exec(line);
  return m ? `${m[1]}=${m[2] ?? ""}` : null;
}
