// Init step 7 "sites" (PLAN/11 §8): makes ~/sites and an empty apps.json; each site becomes its own runit service later
// (panel boot). A phone that still runs pm2 ($SVDIR/pm2 without `down`) blocks the whole run before anything is written:
// two supervisors would start every site twice (PLAN/11 §6). `panel move-sites` is the way out.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "../server/sites/site.files";
import { pm2Present } from "../server/system/apps.runit.state";
import { tr } from "./cli.locale";
import { defineStep, type InitContext, type PlanLine } from "./init.types";

/** apps.json of a phone without sites. */
export const EMPTY_APPS = "[]\n";
const PRIVATE = 0o600; // entries hold env values

/** What the step found: the paths, what is missing, and whether pm2 still supervises sites. */
export type SitesState = { sitesDir: string; appsJson: string; dir: boolean; apps: boolean; pm2: boolean };

const detect = async ({ host }: InitContext): Promise<SitesState> => {
  const sitesDir = join(host.paths.home, "sites");
  return {
    sitesDir,
    appsJson: join(sitesDir, "apps.json"),
    dir: existsSync(sitesDir),
    apps: existsSync(join(sitesDir, "apps.json")),
    pm2: pm2Present(host.paths.svdir),
  };
};

function plan(_ctx: InitContext, s: SitesState): PlanLine[] {
  if (s.pm2)
    return [
      {
        kind: "error",
        text: tr(
          "This phone still runs its sites with pm2. This version replaces pm2. Nothing was changed; your sites keep running.",
          "HP ini masih menjalankan situs dengan pm2. Versi ini menggantikan pm2. Tidak ada yang diubah; situs Anda tetap berjalan.",
        ),
        hint: tr("run: panel move-sites (then panel docs pm2)", "jalankan: panel move-sites (lalu panel docs pm2)"),
        blocks: true,
      },
    ];
  if (s.dir && s.apps) return [];
  return [
    {
      kind: "action",
      text: tr("Making the sites folder (~/sites, apps.json)", "Membuat folder situs (~/sites, apps.json)"),
    },
  ];
}

async function apply(ctx: InitContext, s: SitesState): Promise<void> {
  mkdirSync(s.sitesDir, { recursive: true });
  if (!s.apps) {
    writeAtomic(s.appsJson, EMPTY_APPS, { mode: PRIVATE });
    ctx.state.changed.push(s.appsJson);
  }
  ctx.out.check("ok", tr("Sites folder ready", "Folder situs siap"));
}

/** Step 7 (PLAN/11 §8). */
export const sitesStep = defineStep<SitesState>({ id: "sites", detect, plan, apply });
