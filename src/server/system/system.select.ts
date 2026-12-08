import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { BUILD_PLATFORM, type Platform } from "../../shared/platform";
import { runitVarDir, termuxPrefix } from "../exec/termux.exec";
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
import type { AndroidAdapter, SystemAdapters } from "./system.types";

/** How the adapters find the sites: the current value of setting `sites.dir` (absent = the default `~/sites`). */
export type SelectOptions = { sitesDir?: () => string | null; platform?: Platform };

/**
 * Plain Linux has no Android: the child-process restriction reads SDK 0, which the service reports as
 * `not_applicable` (below Android 12), so the banner, guard and checklist stay hidden.
 */
const NO_ANDROID: AndroidAdapter = { cacheMs: Number.MAX_SAFE_INTEGER, getprop: async () => "0" };

/** Real adapters of the build platform (no mode detection): Termux, or Linux with runit under `~/panel/var`. */
export function createTermuxSystem({
  sitesDir = () => null,
  platform = BUILD_PLATFORM,
}: SelectOptions = {}): SystemAdapters {
  const home = process.env.HOME || homedir();
  const prefix = termuxPrefix(platform);
  const varDir = runitVarDir(home, platform);
  const linux = platform === "linux";
  const runit = createTermuxRunit(prefix, "/proc", varDir);
  return {
    mode: platform,
    home,
    prefix,
    varDir,
    net: createTermuxNet(),
    runit,
    apps: createRunitApps({
      runit,
      prefix,
      varDir,
      home,
      appsJson: () => join(sitesDirPath(sitesDir(), home), "apps.json"),
    }),
    cloudflared: createTermuxCloudflared(),
    postgres: createTermuxPostgres(),
    device: createTermuxDevice(home, !linux),
    android: linux ? NO_ANDROID : createTermuxAndroid(),
    archive: createTarArchive(),
    metrics: createTermuxMetrics(),
  };
}

/**
 * Termux adapters when `$PREFIX/bin/sv` exists, else the fake with offline S3/Telegram/DNS (D-W9-4) and sandbox HOME
 * `fakeHome` (boot: `<data dir>/fake-home`, kept across restarts; default a fresh temp dir). Logs the chosen mode.
 */
export function selectSystem(opts: SelectOptions & { fakeHome?: string } = {}): SystemAdapters {
  const sv = `${termuxPrefix(opts.platform)}/bin/sv`;
  const system = existsSync(sv)
    ? createTermuxSystem(opts)
    : createFakeSystem({ home: opts.fakeHome, offline: true, sitesDir: opts.sitesDir });
  log.info(`[panel] system adapters: ${system.mode}${system.mode === "fake" ? ` (${sv} not found)` : ""}`);
  // On a real phone or Linux server the fake hides that runit is missing: say so (dev machines stay quiet).
  if (
    system.mode === "fake" &&
    ((opts.platform ?? BUILD_PLATFORM) === "linux" || process.env.TERMUX_VERSION || process.platform === "android")
  )
    log.warn(
      `[panel] runit is missing (${sv} not found): services and sites are simulated. Run \`panel init\` to install it.`,
    );
  return system;
}
