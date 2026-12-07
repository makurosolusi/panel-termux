// Running things as root on plain Linux: directly when we are root, else `sudo -n` (no TTY, so it must not prompt).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExecResult } from "../server/exec/termux.exec";
import type { CliExecOptions, CliHost, RunOptions } from "./cli.host";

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

/** Like asRoot but a long step with visible stdio (host.run); resolves to the exit code. */
export function runAsRoot(
  host: CliHost,
  tool: string,
  args: readonly string[] = [],
  opts?: RunOptions,
): Promise<number> {
  const cmd = rootCommand(host, tool, args);
  return host.run(cmd.tool, cmd.args, opts);
}

/** Writes `data` to root-owned `dest` (`install -m <mode>` from a temp file under host.paths.tmpDir); returns the exit code. */
export async function installRootFile(
  host: CliHost,
  data: string | Uint8Array,
  dest: string,
  mode = "644",
): Promise<number> {
  mkdirSync(host.paths.tmpDir, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(host.paths.tmpDir, "root-file-"));
  const tmp = join(dir, "file");
  try {
    writeFileSync(tmp, data, { mode: 0o600 });
    return (await asRoot(host, "install", ["-m", mode, tmp, dest])).code;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
