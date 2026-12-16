// The owner's deliberate `panel init --skip tunnel` (Docker, or Linux behind nginx/frp/Tailscale), remembered so
// `panel doctor` shows the Cloudflare rows as skipped instead of errors. A marker file in ~/panel: init sets it when
// the tunnel step is skipped and clears it when init runs with the tunnel step.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { DoctorCheck } from "../shared/doctor.types";
import { TUNNEL_SKIP_MARKER as MARKER } from "../shared/tunnel.skip";
import type { CliHost, CliPaths } from "./cli.host";
import { tr } from "./cli.locale";
import { CliExit } from "./cli.output";
import type { DoctorProbe } from "./doctor.probe";
import { INIT_EXIT } from "./init.types";

/**
 * Doctor rows that only exist because of the Cloudflare tunnel. `pkg_cloudflared`: skipping the tunnel skips the
 * package too. `tunnel` is the Setup card row (group situs, IntegrationCheckKey), not a bootstrap key.
 */
const TUNNEL_ROWS = new Set([
  "pkg_cloudflared",
  "cf_cert",
  "cf_config",
  "cf_panel_ingress",
  "svc_cloudflared",
  "cloudflared_down_file",
  "cloudflared_run_script",
  "tunnel",
]);

export const tunnelSkipFile = (paths: CliPaths): string => `${paths.panelDir}/${MARKER}`;

/** Records (`true`) or clears (`false`) the skipped tunnel step. */
export function setTunnelSkipped(host: CliHost, on: boolean): void {
  const file = tunnelSkipFile(host.paths);
  try {
    if (!on) {
      rmSync(file, { force: true });
      return;
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "");
  } catch (e) {
    throw new CliExit(
      INIT_EXIT.failed,
      tr(
        `Could not ${on ? "write" : "remove"} ${file}: ${(e as Error).message}`,
        `Gagal ${on ? "menulis" : "menghapus"} ${file}: ${(e as Error).message}`,
      ),
    );
  }
}

export const readTunnelSkipped = (paths: CliPaths): boolean => existsSync(tunnelSkipFile(paths));

/**
 * Tunnel rows that are not ok become `info` when the owner skipped the tunnel. A tunnel that exists anyway (cert,
 * config.yml or a running cloudflared) keeps its real rows.
 */
export function applyTunnelSkip(p: DoctorProbe, checks: DoctorCheck[]): DoctorCheck[] {
  const configured = p.files.cfCert || p.cfConfig !== null || p.services.cloudflared?.state === "run";
  if (!p.tunnelSkipped || configured) return checks;
  return checks.map((c) =>
    TUNNEL_ROWS.has(c.key) && (c.state === "error" || c.state === "warning")
      ? {
          ...c,
          state: "info",
          label: tr(`Tunnel skipped (--skip tunnel): ${c.label}`, `Tunnel dilewati (--skip tunnel): ${c.label}`),
          action: null,
          hint: null,
        }
      : c,
  );
}
