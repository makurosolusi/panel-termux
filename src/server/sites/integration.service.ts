// Integration status of the phone for panel-managed sites (PLAN/03 §3.6, PLAN/11 §8): checks, fixes, 30 s cache.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Integration, IntegrationCheck, IntegrationCheckKey, JobParams } from "../../shared/site.types";
import { childProcessStatus } from "../android/restriction.service";
import { describeSetting } from "../settings.service";
import { parseSiteEntries } from "../system/service.script";
import { ensureAppsJson, parseApps } from "./apps.file";
import { type FixCtx, fixAvailability, lastFixesOf, runnablePanelApps } from "./fix.plan";
import { readTunnelId } from "./ingress.editor";
import { noTunnel, portRange, sitePaths } from "./site.checks";
import { readTextOrNull } from "./site.files";

const CACHE_MS = 30_000;
const READY_KEYS: IntegrationCheckKey[] = ["sites_dir", "apps_json", "supervisor", "tunnel"];

const check = (key: IntegrationCheckKey, ok: boolean, bad: "warning" | "error", params: JobParams = {}) =>
  ({ key, state: ok ? "ok" : bad, params, detail: null }) as IntegrationCheck;

/** Row for Android's child process restrictions: none below Android 12, a warning when the phone cannot be asked. */
async function androidChecks(ctx: FixCtx, fresh: boolean): Promise<IntegrationCheck[]> {
  const { state, sdk, confirmable } = await childProcessStatus(ctx, { fresh });
  if (state === "not_applicable") return [];
  const params: JobParams = { sdk, confirmable, ...(state === "confirmed" ? { confirmed: true } : {}) };
  const ok = state === "ok" || state === "confirmed";
  return [check("child_process_restrictions", ok, state === "required" ? "error" : "warning", params)];
}

async function compute(ctx: FixCtx, freshAndroid = false): Promise<Integration> {
  const p = sitePaths(ctx);
  const appsText = readTextOrNull(p.appsJson);
  let total: number | null = null;
  let invalid: string | null = null;
  try {
    if (appsText !== null) total = parseApps(appsText).length;
    parseSiteEntries(appsText); // strict (PLAN/11 D1); names the key, never a value
  } catch (e) {
    invalid = (e as Error).message;
  }
  let tunnelId: string | null = null;
  let tunnelDetail: string | null = null;
  try {
    const cfg = readTextOrNull(p.cfConfig);
    tunnelId = cfg === null ? null : readTunnelId(cfg);
    if (cfg === null) tunnelDetail = `${p.cfConfig} not found`;
  } catch (e) {
    tunnelDetail = (e as Error).message;
  }
  const runnable = runnablePanelApps(ctx).length;
  const tokenSet = describeSetting(ctx.db, "cloudflare.api_token").isSet;
  const supervisor = ctx.system.apps.supervisor();
  const skipped = noTunnel(ctx);
  const checks: IntegrationCheck[] = [
    ...(await androidChecks(ctx, freshAndroid)),
    check("sites_dir", existsSync(p.sitesDir), "error", { path: p.sitesDir }),
    {
      ...check("apps_json", appsText !== null && invalid === null, "error", {
        ...(appsText === null ? { reason: "missing" } : invalid !== null ? { reason: "invalid" } : {}),
      }),
      detail: invalid,
    },
    // Unreadable apps.json: "every entry has a binary" would be a pass over nothing (QA fix-07 N10).
    ...(total === null
      ? []
      : [check("apps_entries_runnable", runnable === total, "warning", { count: total - runnable })]),
    check("supervisor", supervisor === null, "error", supervisor === null ? {} : { reason: supervisor }),
    ...(skipped
      ? []
      : [
          { ...check("tunnel", tunnelId !== null, "error"), detail: tunnelDetail },
          check("cloudflare_token", tokenSet, "warning"),
        ]),
  ];
  const failing = checks.filter((c) => c.state !== "ok");
  return {
    ready: READY_KEYS.filter((k) => !skipped || k !== "tunnel").every(
      (k) => checks.find((c) => c.key === k)?.state === "ok",
    ),
    ...(skipped ? { noTunnel: { portRange: portRange(ctx) } } : {}),
    checks,
    appsJsonPath: p.appsJson,
    checkedAt: new Date().toISOString(),
    fixes: fixAvailability(ctx, new Set(failing.map((c) => c.key))),
    lastFixes: lastFixesOf(ctx),
    // Same rule as the site job's DNS step (site.steps routeWithCert): token, else cert.pem next to config.yml.
    dnsMode: tokenSet ? "token" : existsSync(join(dirname(p.cfConfig), "cert.pem")) ? "cloudflared" : "manual",
    // 0.2.x fields, read by the web until its Persiapan card lands (W5).
    appsJsonExists: appsText !== null,
    tunnelId,
    cloudflareTokenSet: tokenSet,
    issues: failing.map((c) => `${c.key}: ${c.state}${c.detail ? ` (${c.detail})` : ""}`),
  };
}

/** Integration status with a ≤ 30 s cache keyed by the sites dir (a sites.dir change recomputes). */
export function createIntegration(ctx: FixCtx) {
  let cache: { at: number; dir: string; value: Integration } | null = null;

  async function refresh(freshAndroid = false): Promise<Integration> {
    const value = await compute(ctx, freshAndroid);
    cache = { at: Date.now(), dir: sitePaths(ctx).sitesDir, value };
    return value;
  }
  const fresh = () => cache && Date.now() - cache.at < CACHE_MS && cache.dir === sitePaths(ctx).sitesDir;

  return {
    /** GET /integration: cached status, no writes. */
    get: async (): Promise<Integration> => (fresh() ? (cache?.value as Integration) : refresh()),
    /** Recomputes now (after a fix wrote a file). */
    refresh,
    /** POST /integration/verify: creates apps.json `[]` when missing (D3), then re-checks. */
    async verify(): Promise<Integration> {
      ensureAppsJson(ctx);
      return refresh(true); // "Check again" also re-asks the phone about Android's setting
    },
    /** Names of the `env` keys of apps.json entry `app` (they override .env, E6b); [] when unknown. */
    envKeysOf(app: string): string[] {
      try {
        const env = parseApps(readTextOrNull(sitePaths(ctx).appsJson)).find((a) => a.name === app)?.env;
        return typeof env === "object" && env !== null ? Object.keys(env) : [];
      } catch {
        return []; // apps_json check shows the parse error
      }
    },
    /** Sync view for /dev/setup: the owner skipped the Cloudflare tunnel, so its token row does not apply. */
    tunnelSkipped: (): boolean => noTunnel(ctx),
    /** Sync view for /dev/setup: the list of sites exists and is valid (files only). */
    appsJsonOk(): boolean {
      try {
        const text = readTextOrNull(sitePaths(ctx).appsJson);
        parseSiteEntries(text);
        return text !== null;
      } catch {
        return false; // apps_json check shows why
      }
    },
  };
}

/** The integration instance type. */
export type IntegrationService = ReturnType<typeof createIntegration>;
