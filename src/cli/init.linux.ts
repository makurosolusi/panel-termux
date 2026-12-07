// Init steps of the plain-Linux mode (Debian/Ubuntu, systemd). Shared steps are reused as they are; packages, runit and
// postgres differ per platform (init.linux.{packages,runit,postgres}.ts).

import { binaryStep } from "./init.binary";
import { docsStep } from "./init.docs";
import { envStep } from "./init.env";
import { linuxPackagesStep } from "./init.linux.packages";
import { linuxPostgresStep } from "./init.linux.postgres";
import { linuxRunitStep } from "./init.linux.runit";
import { panelSvStep } from "./init.panel-sv";
import { sitesStep } from "./init.sites";
import { startStep } from "./init.start";
import { tunnelStep } from "./init.tunnel";
import type { InitStep } from "./init.types";

export { asRoot, rootCommand } from "./init.linux.root";

/** Linux init steps in run order. */
export const LINUX_INIT_STEPS: readonly InitStep[] = [
  binaryStep,
  envStep,
  linuxPackagesStep,
  linuxRunitStep,
  linuxPostgresStep,
  panelSvStep,
  sitesStep,
  docsStep,
  tunnelStep,
  startStep,
];
