// Sandbox files per fake integration scenario, so QA can exercise every Setup fix in fake mode. Test-only fixtures.
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeDemoApps } from "./apps.fake";

/**
 * Setup state of the sandbox: `ready` = apps.json lists the demo sites (all checks pass); `poco` = ready, no Cloudflare
 * token but a cloudflared login (cert.pem); `broken_apps` = apps.json does not parse; `no_sites_dir` = no sites folder.
 */
export const FAKE_INTEGRATIONS = ["ready", "poco", "broken_apps", "no_sites_dir"] as const;
export type FakeIntegration = (typeof FAKE_INTEGRATIONS)[number];

/** Stand-ins for the Termux binaries the entries name (only existence is checked). */
const FAKE_TOOLS = { grun: '#!/bin/sh\nexec "$@"\n', php: "#!/bin/sh\nexit 0\n" };
const APPS_MODE = 0o600;

/** Writes the scenario's files into the sandbox `home` when absent (kept across restarts). */
export function writeFakeIntegration(home: string, scenario: FakeIntegration): void {
  const binDir = join(home, "usr", "bin");
  for (const d of [binDir, join(home, "usr", "var", "service")]) mkdirSync(d, { recursive: true });
  for (const [tool, body] of Object.entries(FAKE_TOOLS)) {
    const file = join(binDir, tool);
    if (existsSync(file)) continue;
    writeFileSync(file, body);
    chmodSync(file, 0o755);
  }
  if (scenario === "poco") {
    const cert = join(home, ".cloudflared", "cert.pem");
    mkdirSync(join(home, ".cloudflared"), { recursive: true });
    if (!existsSync(cert)) writeFileSync(cert, "fake cert.pem (test-only, not a certificate)\n", { mode: 0o600 });
  }
  if (scenario === "no_sites_dir") return;
  mkdirSync(join(home, "sites"), { recursive: true });
  const appsJson = join(home, "sites", "apps.json");
  if (scenario === "broken_apps" && !existsSync(appsJson))
    writeFileSync(appsJson, '[\n  { "name": "demo-api",\n', { mode: APPS_MODE });
  writeDemoApps(home);
}
