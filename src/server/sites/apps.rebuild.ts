// apps_json_rebuild fix (R&D/07 #7): an apps.json that no longer parses is rebuilt from apps.json.bak when that parses
// (it also has the adopted and hand-written entries) plus the managed sites of the panel's site table it misses. Only
// managed sites whose `run` and `app` exist get an entry (D5), so no service gets a program that is not there.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import type { FixChange } from "../../shared/fix.types";
import { site } from "../db/schema";
import { panelAppEntry } from "../deploy/run.script";
import { parseSiteEntries } from "../system/service.script";
import { parseApps } from "./apps.file";
import { type SiteCtx, sitePaths } from "./site.checks";
import { readBytesOrNull, readTextOrNull } from "./site.files";

/** What the rebuild would write: the current bytes, the new list and a preview of it. */
export type AppsRebuild = {
  path: string;
  original: Buffer;
  candidate: Buffer;
  changes: FixChange[];
  names: string[];
  fromBackup: boolean;
};

/** Entries of apps.json.bak; null when there is none or it is not valid either. */
function backupEntries(path: string): Record<string, unknown>[] | null {
  const text = readTextOrNull(`${path}.bak`);
  if (text === null) return null;
  try {
    parseSiteEntries(text);
    return parseApps(text);
  } catch {
    return null; // no use as a source: rebuilt from the site table
  }
}

const listText = (entries: readonly object[]) => `${JSON.stringify(entries, null, 2)}\n`;
/** Env values are secrets: the preview shows the keys only. */
const masked = (e: Record<string, unknown>) =>
  typeof e.env === "object" && e.env !== null
    ? { ...e, env: Object.fromEntries(Object.keys(e.env).map((k) => [k, "***"])) }
    : e;

/** The rebuild of apps.json, or null when the file is missing (D3 creates it) or still parses. */
export function planAppsRebuild(ctx: SiteCtx): AppsRebuild | null {
  const path = sitePaths(ctx).appsJson;
  const original = readBytesOrNull(path);
  if (original === null) return null;
  const text = original.toString("utf8");
  try {
    parseApps(text);
    return null;
  } catch {
    // unparsable: rebuilt below
  }
  const bak = backupEntries(path);
  const entries = bak ?? [];
  const managed = ctx.db
    .select()
    .from(site)
    .where(eq(site.managed, true))
    .all()
    .filter((s) => existsSync(join(s.dir, "run")) && existsSync(join(s.dir, "app")));
  for (const s of managed) {
    const name = s.app ?? s.name;
    if (!entries.some((e) => e.name === name)) entries.push(panelAppEntry(name, s.dir));
  }
  return {
    path,
    original,
    candidate: Buffer.from(listText(entries)),
    // The old text is not shown: it does not parse, so its env values cannot be told from the rest.
    changes: [{ kind: "add", afterLine: 0, lines: listText(entries.map(masked)).trimEnd().split("\n") }],
    names: entries.map((e) => e.name as string),
    fromBackup: bak !== null,
  };
}
