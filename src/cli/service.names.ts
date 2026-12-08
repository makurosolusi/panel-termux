// Service names of `panel service`: the folders under SVDIR (panel, site-<name>, cloudflared, postgres, sshd).
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { CliHost } from "./cli.host";
import { tr } from "./cli.locale";
import { CliExit } from "./cli.output";

const USAGE = 2;
/** The panel's own service: stopping it takes the web UI down. */
export const PANEL = "panel";
/** `all` = every site service plus these; never the panel (its web UI) or sshd (your way in). */
const ALL_EXTRA = ["cloudflared", "postgres"];

/** Service folders under SVDIR, sorted; none when SVDIR does not exist. */
export function serviceNames(host: CliHost): string[] {
  const dir = host.paths.svdir;
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => (d.isDirectory() || d.isSymbolicLink()) && !d.name.startsWith("."))
    .map((d) => d.name)
    .sort();
}

/** Names `all` stands for among `names`: sites, cloudflared, postgres. */
export const allNames = (names: string[]): string[] =>
  names.filter((n) => n.startsWith("site-") || ALL_EXTRA.includes(n));

/** `name` when it is a service of this host; else exit 2 listing the valid names. */
export function requireService(host: CliHost, name: string, allowAll = false): string {
  const names = serviceNames(host);
  if (names.includes(name) || (allowAll && name === "all")) return name;
  const valid = [...(allowAll ? ["all"] : []), ...names].join(", ") || tr("(none)", "(tidak ada)");
  throw new CliExit(
    USAGE,
    tr(`Unknown service: ${name}`, `Layanan tidak dikenal: ${name}`),
    tr(`valid names: ${valid}`, `nama yang valid: ${valid}`),
  );
}

/** `<svdir>/<name>/down` exists: the service is meant to stay off after a boot. */
export const hasDownFile = (host: CliHost, name: string): boolean => existsSync(join(host.paths.svdir, name, "down"));
