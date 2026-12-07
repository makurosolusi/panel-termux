// Run plumbing of the CLI host (split from cli.host.ts): y/n answers, the scrubbed child env, the visible runner and
// the PANEL_CLI_FAKE_ANSWERS parser. cli.host.ts re-exports them.
import { resolveArgv } from "../server/exec/termux.exec";
import { ENV_VARS } from "../shared/env.schema";
import type { CliPaths, RunOptions } from "./cli.host";
import { tr } from "./cli.locale";
import { ttyAsk } from "./cli.prompt";

/** Thrown for an unknown PANEL_CLI_FAKE value or a malformed PANEL_CLI_FAKE_ANSWERS (exit 2). */
export class FakeScenarioError extends Error {}

/** y/ya/yes = yes, n/no/tidak = no, empty line = `defaultYes`; anything else (or EOF) = no. */
export function confirmAnswer(answer: string | null, defaultYes = false): boolean {
  const a = answer?.trim() ?? null;
  if (a === "") return defaultYes;
  return /^(y|ya|yes)$/i.test(a ?? "");
}

/** Asks on the terminal with `[Y/n]` or `[y/N]` (the capital letter = what Enter means). */
export async function confirmOnTty(question: string, defaultYes = false): Promise<boolean> {
  return confirmAnswer(await ttyAsk(`${question} ${defaultYes ? "[Y/n]" : "[y/N]"}`), defaultYes);
}

/**
 * Env of every CLI child: `base` (default the already scrubbed process.env) without ENV_VARS keys (K11b, also when
 * a caller passes its own env), SVDIR/LOGDIR from `paths`, and LC_ALL=C when asked.
 */
export function childEnv(
  paths: CliPaths,
  base: Record<string, string | undefined> = process.env,
  lcAllC = false,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...base, SVDIR: paths.svdir, LOGDIR: paths.logdir };
  for (const v of ENV_VARS) delete env[v.name];
  if (lcAllC) env.LC_ALL = "C";
  return env;
}

/** Echoes every line of `stream` to our stderr (the user sees it) and hands it to `onLine`; the last one too. */
async function eachLine(stream: ReadableStream, onLine: (line: string) => void): Promise<void> {
  let rest = "";
  const emit = (line: string) => {
    process.stderr.write(`${line}\n`);
    onLine(line);
  };
  for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) emit(line);
  }
  if (rest) emit(rest);
}

/** Exit code `runVisible` returns for a child killed by `timeoutMs` (same as coreutils `timeout`). */
export const RUN_TIMEOUT_EXIT = 124;

/**
 * Runs a Termux tool with stdio per RunOptions; spawn failure throws with the command name (Rule 11). With `onLine`
 * both stdout and stderr are piped: cloudflared prints its login URL on stderr.
 */
export async function runVisible(tool: string, args: readonly string[] = [], opts: RunOptions = {}): Promise<number> {
  const argv = resolveArgv(tool, args);
  const stdio = opts.stdio ?? "inherit";
  const out = opts.onLine ? "pipe" : stdio;
  let proc: Bun.Subprocess;
  try {
    proc = Bun.spawn(argv, { env: opts.env ?? process.env, cwd: opts.cwd, stdin: stdio, stdout: out, stderr: out });
  } catch (e) {
    throw new Error(`run ${tool} failed to spawn: ${(e as Error).message}`, { cause: e });
  }
  let timedOut = false;
  const timer = opts.timeoutMs
    ? setTimeout(() => {
        timedOut = true;
        proc.kill();
      }, opts.timeoutMs)
    : undefined;
  const { onLine } = opts;
  try {
    if (onLine)
      await Promise.all(
        [proc.stdout, proc.stderr].map((s) => (s instanceof ReadableStream ? eachLine(s, onLine) : undefined)),
      );
    const code = await proc.exited;
    return timedOut ? RUN_TIMEOUT_EXIT : code;
  } finally {
    clearTimeout(timer);
  }
}

/** PANEL_CLI_FAKE_ANSWERS: a JSON array of strings/booleans/null (FakeAnswer); unset = none, anything else exit 2. */
export function fakeAnswers(json: string | undefined): (string | boolean | null)[] | undefined {
  if (!json) return undefined;
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch (e) {
    const why = (e as Error).message;
    throw new FakeScenarioError(
      tr(`PANEL_CLI_FAKE_ANSWERS is not JSON: ${why}`, `PANEL_CLI_FAKE_ANSWERS bukan JSON: ${why}`),
    );
  }
  const answer = (a: unknown) => a === null || typeof a === "string" || typeof a === "boolean";
  if (!Array.isArray(v) || !v.every(answer))
    throw new FakeScenarioError(
      tr(
        "PANEL_CLI_FAKE_ANSWERS must be a JSON array of text, true/false or null",
        "PANEL_CLI_FAKE_ANSWERS harus array JSON berisi teks, true/false atau null",
      ),
    );
  return v;
}
