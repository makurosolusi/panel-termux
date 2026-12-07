// Init steps of the plain-Linux mode (Debian/Ubuntu, systemd). Shared steps are reused as they are; the three that
// differ per platform are placeholders until their own files land in this branch.

import type { ExecResult } from "../server/exec/termux.exec";
import type { CliExecOptions, CliHost } from "./cli.host";
import { binaryStep } from "./init.binary";
import { docsStep } from "./init.docs";
import { envStep } from "./init.env";
import { panelSvStep } from "./init.panel-sv";
import { sitesStep } from "./init.sites";
import { startStep } from "./init.start";
import { tunnelStep } from "./init.tunnel";
import { defineStep, type InitStep, type InitStepId } from "./init.types";

const ROOT_UID = 0;

/** argv that runs `tool` as root: directly when we are root, else `sudo -n` (no TTY here, so it must not prompt). */
export function rootCommand(
  host: CliHost,
  tool: string,
  args: readonly string[] = [],
): { tool: string; args: string[] } {
  return host.proc.uid === ROOT_UID ? { tool, args: [...args] } : { tool: "sudo", args: ["-n", tool, ...args] };
}

/** Runs `tool` as root (see rootCommand) through host.exec; non-zero exit is returned, not thrown. */
export function asRoot(
  host: CliHost,
  tool: string,
  args: readonly string[] = [],
  opts?: CliExecOptions,
): Promise<ExecResult> {
  const cmd = rootCommand(host, tool, args);
  return host.exec(cmd.tool, cmd.args, opts);
}

// Replaced by init.linux.{packages,runit,postgres}.ts in this branch. Never passes silently.
const placeholder = (id: InitStepId): InitStep =>
  defineStep({
    id,
    detect: async () => {
      throw new Error(`linux init step "${id}" is not implemented yet`);
    },
    plan: () => [],
    apply: async () => {
      throw new Error(`linux init step "${id}" is not implemented yet`);
    },
  });

/** Linux init steps in run order. */
export const LINUX_INIT_STEPS: readonly InitStep[] = [
  binaryStep,
  envStep,
  placeholder("packages"),
  placeholder("runit"),
  placeholder("postgres"),
  panelSvStep,
  sitesStep,
  docsStep,
  tunnelStep,
  startStep,
];
