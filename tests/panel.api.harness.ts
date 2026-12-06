// Shared setup of tests/panel.api.test.ts and tests/panel.api.control.test.ts (not a test file itself). The `let`
// exports are live bindings filled by panelApiHarness()'s beforeAll.
import { afterAll, beforeAll, expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { Elysia } from "elysia";
import { createAuth } from "@/server/auth/auth.service";
import { backupServiceFor } from "@/server/backup/backup.service";
import { getSecurityStatus } from "@/server/data-key.service";
import { type Db, openDb } from "@/server/db/client";
import { runMigrations } from "@/server/db/migrate";
import { auditLog, site, user } from "@/server/db/schema";
import { createMonitor } from "@/server/monitor/monitor.service";
import { createMetricsRoutes } from "@/server/routes/metrics.routes";
import { createPanelRoutes } from "@/server/routes/panel.routes";
import { createFakeSystem, type FakeOptions } from "@/server/system/system.fake";
import type { Role } from "@/shared/roles";

// test-only dummy values
export const BASE = "http://localhost:3200";
export const SECRET = "0123456789abcdef".repeat(4);
export const env = {
  APP_BASE_URL: BASE,
  GOOGLE_CLIENT_ID: "cid",
  GOOGLE_CLIENT_SECRET: "csecret",
  SUPER_ADMIN_EMAILS: [],
};
const FAKE_DELAY_MS = 30;
/** Child process restrictions not disabled: one danger problem. */
export const RESTRICTED = { "persist.sys.fflag.override.settings_enable_monitor_phantom_procs": "true" };
export const SITE_SECRET = "demo line 1"; // test-only: an .env value that occurs in the fake adminneo log

export let dir: string;
export let db: Db;
export let auth: ReturnType<typeof createAuth>;
export let admin: string;
export let userCookie: string;
export let adminId: string;
export type Api = { handle(r: Request): Promise<Response> };
export let api: Api;
export let system: ReturnType<typeof createFakeSystem>;
export const gate = { jobActive: false, jobLocked: false, backupBusy: false };
export const restarts: number[] = [];
export let seq = 0;
export function addUser(email: string, role: Role): string {
  const id = `p${++seq}`;
  db.insert(user)
    .values({ id, email, name: `n${seq}`, role })
    .run();
  return id;
}

export async function cookieFor(userId: string): Promise<string> {
  const ctx = await auth.$context;
  const s = await ctx.internalAdapter.createSession(userId);
  if (!s) throw new Error(`createSession for ${userId} returned null`);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(s.token));
  return `better-auth.session_token=${encodeURIComponent(`${s.token}.${btoa(String.fromCharCode(...new Uint8Array(sig)))}`)}`;
}

/** Panel routes over a fresh fake system and monitor (one tick done). */
export async function makeApi(fake: FakeOptions = {}): Promise<Api> {
  system = createFakeSystem({ delayMs: FAKE_DELAY_MS, home: mkdtempSync(join(dir, "home-")), ...fake });
  const backup = backupServiceFor({ db, secret: SECRET, dataDir: dir, system });
  const monitor = createMonitor({
    db,
    secret: SECRET,
    system,
    backupStatus: () => backup.status(),
    securityStatus: () => getSecurityStatus({ db, secret: SECRET }, { appBaseUrl: BASE, createdThisBoot: false }),
    jobs: () => [],
    adminSeenSinceBoot: () => false,
    appBaseUrl: BASE,
    panelPort: 3200,
    bootNotice: { cleanShutdown: true, uptimeSec: 86_400 },
    connectivityUrl: "http://127.0.0.1:1/", // test-only: never reached while some domain answers
  });
  await monitor.tick();
  const routes = createPanelRoutes(auth, {
    db,
    secret: SECRET,
    system,
    monitor,
    jobs: { active: () => (gate.jobActive ? ({ id: "j" } as never) : null), isLocked: () => gate.jobLocked },
    backup: { busy: () => gate.backupBusy },
    bootId: "boot-1",
    panelPort: 3200,
    restartSelf: () => restarts.push(Date.now()),
  });
  return new Elysia({ prefix: "/api" }).use(routes).use(createMetricsRoutes(auth, { db, secret: SECRET, monitor }));
}

export const call = (method: string, path: string, opts: { cookie?: string; body?: unknown; on?: Api } = {}) =>
  (opts.on ?? api).handle(
    new Request(`${BASE}/api/panel${path}`, {
      method,
      headers: {
        ...(opts.cookie === "" ? {} : { cookie: opts.cookie ?? admin }),
        ...(opts.body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
  );
export const json = async <T>(res: Response, status = 200): Promise<T> => {
  expect(res.status).toBe(status);
  return (await res.json()) as T;
};
export const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).all();

/** Registers the shared setup (temp DB, users, site, panel routes) and its cleanup; once per test file. */
export function panelApiHarness(): void {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "panel-api-"));
    db = openDb(dir);
    runMigrations(db);
    auth = createAuth({ db, env, secret: SECRET });
    const siteDir = join(dir, "site-adminneo");
    mkdirSync(siteDir);
    writeFileSync(join(siteDir, ".env"), `PORT=3006\nAPP_KEY=${SITE_SECRET}\n`);
    db.insert(site)
      .values({
        name: "neo",
        port: 3006,
        app: "adminneo",
        database: "adminneo",
        runtime: "native",
        managed: true,
        dir: siteDir,
      })
      .run();
    adminId = addUser("admin@x.io", "admin");
    admin = await cookieFor(adminId);
    userCookie = await cookieFor(addUser("plain@x.io", "user"));
    api = await makeApi({ panelPid: process.pid, androidProps: RESTRICTED });
  });
  afterAll(() => {
    db.$client.close();
    rmSync(dir, { recursive: true, force: true });
  });
}

/** Swaps the fake system back (a test that built a second API with makeApi). */
export function setSystem(s: ReturnType<typeof createFakeSystem>): void {
  system = s;
}
