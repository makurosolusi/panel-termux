// Init steps of the Docker image (container mode). The image bakes in the packages and its entrypoint starts runsvdir,
// so there is no packages/systemd/sudo/boot/watchdog/ssh step; the "runit" step only checks the daemon and installs the
// postgres service dir (the Termux package does that elsewhere). The Termux-style postgres step then runs unchanged.
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { probePaths } from "./cli.host";
import { tr } from "./cli.locale";
import { binaryStep } from "./init.binary";
import { docsStep } from "./init.docs";
import { envStep } from "./init.env";
import { panelSvStep } from "./init.panel-sv";
import { postgresStep } from "./init.postgres";
import { daemonAlive, installServiceDir } from "./init.runit";
import { sitesStep } from "./init.sites";
import { startStep } from "./init.start";
import { tunnelStep } from "./init.tunnel";
import { defineStep, type InitContext, type InitStep, type PlanLine } from "./init.types";

const DATA_DIR_MODE = 0o700; // PostgreSQL refuses a data folder that others can read

/** What the step found: runsvdir alive, the postgres service dir and its data folder present. */
export type ContainerRunitState = { alive: boolean; service: boolean; dataDir: string; dataDirExists: boolean };

/** `run` of the postgres service: the cluster `initdb` makes at the Termux-style path (a symlink into ~/panel/var). */
const postgresRun = (ctx: InitContext, dir: string) =>
  `#!/usr/bin/sh\nexec 2>&1\nexec ${join(ctx.host.paths.prefix, "bin", "postgres")} -D ${dir}\n`;

/** Step "runit" in the image: the entrypoint owns runsvdir; this installs the postgres service (down until initdb). */
export const containerRunitStep = defineStep<ContainerRunitState>({
  id: "runit",
  async detect(ctx) {
    const dataDir = dirname(probePaths(ctx.host.paths).pgVersion);
    return {
      alive: daemonAlive(ctx.host),
      service: existsSync(join(ctx.host.paths.svdir, "postgres")),
      dataDir,
      dataDirExists: existsSync(join(ctx.host.paths.varDir, "lib", "postgresql")),
    };
  },
  plan(ctx, s): PlanLine[] {
    if (!s.alive)
      return [
        {
          kind: "error",
          text: tr("runit is not running in this container", "runit tidak berjalan di container ini"),
          hint: tr(
            "runsvdir is started by the image entrypoint; start the container with its default command",
            "runsvdir dijalankan oleh entrypoint image; jalankan container dengan command bawaannya",
          ),
          blocks: true,
        },
      ];
    if (ctx.args.skip.has("postgres") || (s.service && s.dataDirExists)) return [];
    return [
      { kind: "action", text: tr("Setting up the postgres service (runit)", "Menyiapkan layanan postgres (runit)") },
    ];
  },
  async apply(ctx, s) {
    mkdirSync(join(ctx.host.paths.varDir, "lib", "postgresql"), { recursive: true, mode: DATA_DIR_MODE });
    if (!s.service)
      // down until postgres step ran initdb: a postgres service without a cluster would only crash-loop
      installServiceDir(ctx, "postgres", postgresRun(ctx, s.dataDir), !existsSync(join(s.dataDir, "PG_VERSION")));
  },
});

/** Container init steps in run order. */
export const CONTAINER_INIT_STEPS: readonly InitStep[] = [
  binaryStep,
  envStep,
  containerRunitStep,
  postgresStep,
  panelSvStep,
  sitesStep,
  docsStep,
  tunnelStep,
  startStep,
];
