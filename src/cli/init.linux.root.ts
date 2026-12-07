// Running things as root on plain Linux: directly when we are root, else `sudo -n` (no TTY, so it must not prompt).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExecResult } from "../server/exec/termux.exec";
import type { CliExecOptions, CliHost, RunOptions } from "./cli.host";
import { tr } from "./cli.locale";
import { CliExit } from "./cli.output";
import { INIT_EXIT } from "./init.types";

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

/** OS user names that are safe as an unquoted PostgreSQL identifier, inside a SQL string literal and in a systemd unit. */
const SAFE_USER = /^[a-z_][a-z0-9_-]{0,62}$/;

/** Stops (exit 1) before anything is written when the OS user name cannot be a role name or a unit's User=. */
export function assertSafeUser(user: string): void {
  if (SAFE_USER.test(user)) return;
  throw new CliExit(
    INIT_EXIT.failed,
    tr(
      `The user name "${user}" cannot be a PostgreSQL role name here.`,
      `Nama pengguna "${user}" tidak bisa jadi nama role PostgreSQL di sini.`,
    ),
    tr(
      "run init as a user with a plain lowercase name",
      "jalankan init sebagai pengguna dengan nama huruf kecil biasa",
    ),
  );
}

/** Why root commands cannot run (null = they can): not root, and no `sudo` or one that would ask for a password. */
export async function sudoBlocker(host: CliHost): Promise<string | null> {
  if (host.proc.uid === ROOT_UID) return null;
  try {
    if ((await host.exec("sudo", ["-n", "true"])).code === 0) return null;
  } catch {
    // exec throws when the binary does not exist: reported below
    return tr("sudo is not installed", "sudo tidak terpasang");
  }
  return tr("sudo needs a password here", "sudo meminta kata sandi di sini");
}

/** runuser lives in /usr/sbin (Ubuntu 24.04), /sbin (22.04) or /usr/bin (newer util-linux); never rely on PATH or one. */
const RUNUSER_PATHS = ["/usr/sbin/runuser", "/sbin/runuser", "/usr/bin/runuser"];

/**
 * Runs `tool` as the OS user postgres (peer auth maps it to the superuser role postgres): as root through runuser at
 * an absolute path, else `sudo -n -u postgres`. A root host without runuser gets code 127 (not found).
 */
export async function asPostgres(host: CliHost, tool: string, args: readonly string[] = []): Promise<ExecResult> {
  if (host.proc.uid !== ROOT_UID) return host.exec("sudo", ["-n", "-u", "postgres", tool, ...args]);
  for (const runuser of RUNUSER_PATHS)
    if ((await host.exec("test", ["-x", runuser])).code === 0)
      return host.exec(runuser, ["-u", "postgres", "--", tool, ...args]);
  return { code: 127, stdout: "", stderr: "runuser not found" };
}
