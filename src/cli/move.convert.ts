// `panel move-sites`, part 1 (PLAN/11 §6): pm2 ecosystem entries → apps.json entries, strictly. Only name, cwd, script,
// args, env and `interpreter: "none"` carry over; `exp_backoff_restart_delay` is dropped (runit has its own back-off).
// Anything else aborts, naming the key and the app. Messages never hold a value: env values are secrets.
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { envKeyOk, parseSiteEntries, SITE_NAME_RE } from "../server/system/service.script";

/** pm2's own keeper entry in the shipped ecosystem; runit needs none. */
const PM2_GUARD = "pm2-guard";
const KEPT = new Set(["name", "cwd", "script", "args", "env", "interpreter"]);
const DROPPED = new Set(["exp_backoff_restart_delay"]);
/** A string `args` is split on spaces only when nothing in it needs shell quoting. */
const NEEDS_QUOTING = /["'`\\$]/;

/** Thrown for anything that cannot be converted; the message names a key, never a value. */
export class MoveError extends Error {}

/** One converted entry (the apps.json shape of PLAN/11 D1). */
export type MovedEntry = {
  name: string;
  cwd: string;
  script: string;
  interpreter: "none";
  args?: string[];
  env?: Record<string, string>;
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function convertEnv(app: string, raw: unknown): Record<string, string> | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) throw new MoveError(`app "${app}": key "env" is not an object`);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!envKeyOk(k) || !(typeof v === "string" || typeof v === "number" || typeof v === "boolean"))
      throw new MoveError(`app "${app}": key "env.${k}" is not supported`);
    env[k] = String(v);
  }
  return Object.keys(env).length > 0 ? env : undefined;
}

function convertArgs(app: string, raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw === "string") {
    if (NEEDS_QUOTING.test(raw)) throw new MoveError(`app "${app}": key "args" is a quoted string, use a list`);
    return raw.split(/\s+/).filter(Boolean);
  }
  if (!Array.isArray(raw) || !raw.every((a) => typeof a === "string"))
    throw new MoveError(`app "${app}": key "args" is not a list of strings`);
  return raw.length > 0 ? (raw as string[]) : undefined;
}

/** One pm2 app object → entry; `null` for pm2's keeper. */
export function convertApp(raw: unknown, i: number): MovedEntry | null {
  if (!isObject(raw)) throw new MoveError(`app ${i + 1} is not an object`);
  const name = raw.name;
  if (name === PM2_GUARD) return null;
  if (typeof name !== "string" || !SITE_NAME_RE.test(name))
    throw new MoveError(`app ${i + 1}: key "name" is not valid`);
  for (const k of Object.keys(raw))
    if (!KEPT.has(k) && !DROPPED.has(k)) throw new MoveError(`app "${name}": key "${k}" is not supported`);
  const { cwd, script, interpreter } = raw;
  if (typeof cwd !== "string" || !isAbsolute(cwd))
    throw new MoveError(`app "${name}": key "cwd" must be an absolute path`);
  if (typeof script !== "string" || script === "") throw new MoveError(`app "${name}": key "script" is missing`);
  if (interpreter !== undefined && interpreter !== "none")
    throw new MoveError(`app "${name}": key "interpreter" must be "none"`);
  const args = convertArgs(name, raw.args);
  const env = convertEnv(name, raw.env);
  return { name, cwd, script, interpreter: "none", ...(args ? { args } : {}), ...(env ? { env } : {}) };
}

/**
 * Entries of the ecosystem and of apps.json (which the old ecosystem also spreads), merged by name: the same name must
 * convert to the same entry. The result passes the strict codec the site services use.
 */
export function convertAll(ecosystem: unknown[], appsJson: unknown[]): MovedEntry[] {
  const out = new Map<string, MovedEntry>();
  for (const [i, raw] of [...ecosystem, ...appsJson].entries()) {
    const e = convertApp(raw, i);
    if (!e) continue;
    const had = out.get(e.name);
    if (had && JSON.stringify(had) !== JSON.stringify(e))
      throw new MoveError(`app "${e.name}" differs between ecosystem.config.js and apps.json`);
    out.set(e.name, e);
  }
  const list = [...out.values()];
  try {
    parseSiteEntries(JSON.stringify(list));
  } catch (e) {
    throw new MoveError(`the converted list is not valid: ${(e as Error).message}`); // the codec's message holds no value
  }
  return list;
}

/** The `apps` of ecosystem.config.js (evaluated: it is the owner's own file); [] when there is none. */
export async function readEcosystemApps(file: string): Promise<unknown[]> {
  if (!existsSync(file)) return [];
  let mod: { default?: unknown; apps?: unknown };
  try {
    mod = await import(file);
  } catch (e) {
    throw new MoveError(`ecosystem.config.js cannot be loaded (${(e as Error).name})`); // no message: it may quote a value
  }
  const apps = (isObject(mod.default) ? mod.default : mod).apps;
  if (!Array.isArray(apps)) throw new MoveError("ecosystem.config.js has no apps list");
  return apps;
}
