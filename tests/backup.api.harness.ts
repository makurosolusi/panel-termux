// Shared setup of tests/backup.api.test.ts and tests/backup.api.secrets.test.ts (not a test file itself). The `let`
// exports are live bindings filled by backupApiHarness()'s beforeAll.
import { afterAll, beforeAll, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { Elysia } from "elysia";
import { createAuth } from "@/server/auth/auth.service";
import { createBackupDevRoutes, createBackupRoutes } from "@/server/backup/backup.routes";
import { backupServiceFor } from "@/server/backup/backup.service";
import { type Db, openDb } from "@/server/db/client";
import { runMigrations } from "@/server/db/migrate";
import { backupRun, user } from "@/server/db/schema";
import { type SettingKey, setSetting } from "@/server/settings.service";
import { createFakeSystem } from "@/server/system/system.fake";
import type { BackupRun } from "@/shared/backup.types";
import type { Page } from "@/shared/dev.types";
import type { Role } from "@/shared/roles";
import { startMockS3 } from "./backup.s3mock";

// test-only dummy values
export const BASE = "http://localhost";
export const SECRET = "0123456789abcdef".repeat(4);
const SUPER_ADMIN_EMAILS = ["root@x.io"];
const env = { APP_BASE_URL: BASE, GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret", SUPER_ADMIN_EMAILS };
export const BUCKET = "bkt";
export const PREFIX = "pt/";
export const KEY_ID = "AKIDTESTONLY0001";
export const S3_SECRET = "TestOnlySecretAccessKey0123456789abcdef";
export const GB = 1024 ** 3;

export let dir: string;
export let tmp: string;
export let home: string;
export let system: ReturnType<typeof createFakeSystem>;
export let s3: ReturnType<typeof startMockS3>;
export let realDump: ReturnType<typeof createFakeSystem>["postgres"]["dump"];
let free = 10 * GB;
/** Free bytes the backup service sees (space checks). */
export function setFree(bytes: number): void {
  free = bytes;
}
export let db: Db;
export let api: { handle(req: Request): Promise<Response> };
export let admin: string;
export let root: string;
export let plain: string;
export let adminId: string;
export let rootId: string;
export const texts: string[] = [];

async function cookieFor(auth: ReturnType<typeof createAuth>, email: string, role: Role): Promise<[string, string]> {
  const id = crypto.randomUUID();
  db.insert(user).values({ id, email, name: role, role }).run();
  const s = await (await auth.$context).internalAdapter.createSession(id);
  if (!s) throw new Error(`createSession for ${email} returned null`);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(s.token));
  const v = `${s.token}.${btoa(String.fromCharCode(...new Uint8Array(sig)))}`;
  return [`better-auth.session_token=${encodeURIComponent(v)}`, id];
}

export async function call(method: string, path: string, cookie = admin, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { origin: BASE, "x-requested-with": "XMLHttpRequest", cookie };
  if (body !== undefined) headers["content-type"] = "application/json";
  const url = path.startsWith("/dev") ? `${BASE}/api${path}` : `${BASE}/api/panel/backups${path}`;
  const res = await api.handle(
    new Request(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
  );
  texts.push(`${res.headers.get("location") ?? ""} ${await res.clone().text()}`);
  return res;
}
export const json = async <T>(res: Response, status = 200): Promise<T> => {
  const text = await res.text();
  expect({ status: res.status, text }).toMatchObject({ status });
  return JSON.parse(text) as T;
};
export const errOf = async (res: Response, status: number) => (await json<{ error: string }>(res, status)).error;
export const firstGood = () => db.select().from(backupRun).where(eq(backupRun.status, "succeeded")).get() as RunRow;
type RunRow = typeof backupRun.$inferSelect;
export const set = (k: SettingKey, v: string | null) => setSetting({ db, secret: SECRET }, k, v, adminId);
export const backup = () => backupServiceFor({ db, secret: SECRET, dataDir: dir, system, freeBytes: () => free });
export const body = (key: string) => s3.objects.get(key)?.body as Uint8Array;
export const text = (key: string) => new TextDecoder().decode(body(key));

export async function runOnce(): Promise<BackupRun> {
  const { runId } = await json<{ runId: string }>(await call("POST", "/run"), 202);
  await backup().idle();
  const page = await json<Page<BackupRun>>(await call("GET", "/?pageSize=100"));
  const run = page.items.find((r) => r.id === runId);
  if (!run) throw new Error(`run ${runId} missing from list`);
  return run;
}
export const item = (run: BackupRun, kind: string, name = kind) => {
  const i = run.items.find((x) => x.kind === kind && x.name === name);
  if (!i) throw new Error(`no ${kind}/${name} in run ${run.id}`);
  return i;
};

const clean = (entry: string) => entry.replace(/^\.\//, "").replace(/\/$/, "");
/** Entries of a tar.gz object, via the host tar. */
export async function tarEntries(key: string): Promise<string[]> {
  const f = join(dir, "list.tgz");
  writeFileSync(f, body(key));
  const out = await Bun.$`tar -tzf ${f}`.text();
  return out.trim().split("\n").map(clean);
}

/** Registers the shared setup (temp DB, fake system, mock S3, users, site files) and its cleanup; once per file. */
export function backupApiHarness(): void {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "panel-backup-"));
    tmp = join(dir, "backup-tmp");
    home = join(dir, "home");
    system = createFakeSystem({ home });
    s3 = startMockS3(BUCKET);
    realDump = system.postgres.dump;
    free = 10 * GB;
    texts.length = 0;
    db = openDb(dir);
    runMigrations(db);
    backup(); // first call wins: the test freeBytes stub is in place for the routes too
    const auth = createAuth({ db, env, secret: SECRET });
    const deps = { auth, db, secret: SECRET, dataDir: dir, system };
    api = new Elysia({ prefix: "/api" }).use(createBackupRoutes(deps)).use(createBackupDevRoutes(deps));
    [admin, adminId] = await cookieFor(auth, "admin@x.io", "admin");
    [root, rootId] = await cookieFor(auth, "root@x.io", "super_admin");
    [plain] = await cookieFor(auth, "plain@x.io", "user");
    // A site folder: binaries/deps/temp files at site level are skipped, nested look-alikes are kept (K20).
    const s = join(home, "sites", "shop");
    for (const d of ["app.prev", "node_modules/x", "data/app", "web/node_modules"])
      mkdirSync(join(s, d), { recursive: true });
    for (const f of ["app", ".env", "upload.tmp", "chunk.part", "data/app/keep.txt", "web/node_modules/k.js"])
      writeFileSync(join(s, f), "x");
    writeFileSync(join(home, "sites", "apps.json"), "[]");
    writeFileSync(join(home, ".cloudflared", "config.yml.bak1"), "tunnel: old\n");
    writeFileSync(join(home, ".cloudflared", "cert.pem"), "CERT");
    writeFileSync(join(dir, "secret"), SECRET);
  });
  afterAll(() => {
    s3.stop();
    db.$client.close();
    rmSync(dir, { recursive: true, force: true });
  });
}

export const tmpEmpty = () => !existsSync(tmp) || readdirSync(tmp).length === 0;
/** The S3 settings of the "configured" tests (mock S3 endpoint, bucket, keys, prefix). */
export function configureS3(): void {
  set("backup.s3_endpoint", s3.endpoint);
  set("backup.s3_bucket", BUCKET);
  set("backup.s3_access_key_id", KEY_ID);
  set("backup.s3_secret_access_key", S3_SECRET);
  set("backup.prefix", PREFIX);
}
