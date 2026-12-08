// `panel service logs [name] [-f] [-n N]`: the svlogd `current` file of a service (LOGDIR/sv/<name>/current).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CliHost } from "./cli.host";
import { tr } from "./cli.locale";
import type { CliIo, ParsedArgs } from "./cli.main";
import { CliExit } from "./cli.output";
import { PANEL, requireService } from "./service.names";

const DEFAULT_LINES = 50;
const USAGE = 2;
const FAILED = 1;

/** The log file svlogd writes for `name` (same place on Termux and Linux: LOGDIR). */
export const serviceLogPath = (host: CliHost, name: string): string => join(host.paths.logdir, "sv", name, "current");

function lineCount(raw: unknown): number {
  if (raw === undefined) return DEFAULT_LINES;
  const n = Number(raw);
  if (typeof raw === "string" && /^\d+$/.test(raw) && n > 0) return n;
  throw new CliExit(
    USAGE,
    tr(`Invalid -n value: ${raw}`, `Nilai -n tidak valid: ${raw}`),
    tr("use a number, e.g. -n 100", "pakai angka, mis. -n 100"),
  );
}

/** Prints the last N lines of the service log; with -f keeps following through `tail -f`. */
export async function logsCommand(args: ParsedArgs, io: CliIo): Promise<number> {
  const host = await io.host();
  const name = requireService(host, args.positionals[1] ?? PANEL);
  const n = lineCount(args.values.n);
  const file = serviceLogPath(host, name);
  if (!existsSync(file))
    throw new CliExit(
      FAILED,
      tr(`There is no log for ${name} yet: ${file} does not exist.`, `Belum ada log untuk ${name}: ${file} tidak ada.`),
      tr(`check the service: panel service status ${name}`, `periksa layanannya: panel service status ${name}`),
    );
  if (args.values.follow) return host.run("tail", ["-n", String(n), "-f", file]);
  const lines = readFileSync(file, "utf8").split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const l of lines.slice(-n)) io.out.line(l);
  return 0;
}
