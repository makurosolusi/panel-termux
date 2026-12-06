import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { termuxPrefix } from "../exec/termux.exec";
import { log } from "../log.service";
import { sitesDirPath } from "../sites/site.files";
import { createTermuxAndroid } from "./android.termux";
import { createRunitApps } from "./apps.runit";
import { createTarArchive } from "./archive.tar";
import { createTermuxCloudflared } from "./cloudflared.termux";
import { createTermuxDevice } from "./device.termux";
import { createTermuxMetrics } from "./metrics.termux";
import { createTermuxNet } from "./net.termux";
import { createTermuxPostgres } from "./postgres.termux";
import { createTermuxRunit } from "./runit.termux";
import { createFakeSystem } from "./system.fake";
import type { SystemAdapters } from "./system.types";

/** How the adapters find the sites: the current value of setting `sites.dir` (absent = the default `~/sites`). */
export type SelectOptions = { sitesDir?: () => string | null };

/** Real Termux adapters (no mode detection). */
export function createTermuxSystem({ sitesDir = () => null }: SelectOptions = {}): SystemAdapters {
  const runit = createTermuxRunit();
  const home = process.env.HOME || homedir();
  return {
    mode: "termux",
    home,
    net: createTermuxNet(),
    runit,
    apps: createRunitApps({ runit, home, appsJson: () => join(sitesDirPath(sitesDir(), home), "apps.json") }),
    cloudflared: createTermuxCloudflared(),
    postgres: createTermuxPostgres(),
    device: createTermuxDevice(),
    android: createTermuxAndroid(),
    archive: createTarArchive(),
    metrics: createTermuxMetrics(),
  };
}

/**
 * Termux adapters when `$PREFIX/bin/sv` exists, else the fake with offline S3/Telegram/DNS (D-W9-4) and sandbox HOME
 * `fakeHome` (boot: `<data dir>/fake-home`, kept across restarts; default a fresh temp dir). Logs the chosen mode.
 */
export function selectSystem(opts: SelectOptions & { fakeHome?: string } = {}): SystemAdapters {
  const sv = `${termuxPrefix()}/bin/sv`;
  const system = existsSync(sv)
    ? createTermuxSystem(opts)
    : createFakeSystem({ home: opts.fakeHome, offline: true, sitesDir: opts.sitesDir });
  log.info(`[panel] system adapters: ${system.mode}${system.mode === "fake" ? ` (${sv} not found)` : ""}`);
  return system;
}
