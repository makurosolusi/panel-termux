// Init step 7 "sites" (PLAN/11 §8): makes ~/sites and an empty apps.json; each site becomes its own runit service later
// (panel boot).
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "../server/sites/site.files";
import { tr } from "./cli.locale";
import { defineStep, type InitContext, type PlanLine } from "./init.types";

/** apps.json of a phone without sites. */
export const EMPTY_APPS = "[]\n";
const PRIVATE = 0o600; // entries hold env values

/** What the step found: the paths and what is missing. */
export type SitesState = { sitesDir: string; appsJson: string; dir: boolean; apps: boolean };

const detect = async ({ host }: InitContext): Promise<SitesState> => {
  const sitesDir = join(host.paths.home, "sites");
  return {
    sitesDir,
    appsJson: join(sitesDir, "apps.json"),
    dir: existsSync(sitesDir),
    apps: existsSync(join(sitesDir, "apps.json")),
  };
};

function plan(_ctx: InitContext, s: SitesState): PlanLine[] {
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
