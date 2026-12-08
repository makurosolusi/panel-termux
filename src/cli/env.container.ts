// Container mode: the compose/Portainer environment is the source of truth for ~/panel/.env. The CLI scrubs every panel
// variable from process.env at start (K11b), so main.ts snapshots them first; `init` then copies them into .env.
import { ENV_VARS } from "../shared/env.schema";

let captured: Record<string, string> = {};

/** Remembers the non-empty panel variables of `env` (call before scrubPanelEnv); replaces an earlier snapshot. */
export function captureContainerEnv(env: Record<string, string | undefined> = process.env): void {
  captured = {};
  for (const v of ENV_VARS) {
    const value = env[v.name]?.trim();
    if (value) captured[v.name] = value;
  }
}

/** The snapshot: panel variable name → value, non-empty only. */
export const containerEnvValues = (): Readonly<Record<string, string>> => captured;
