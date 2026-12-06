import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { Elysia } from "elysia";
import { createAuth } from "@/server/auth/auth.service";
import { createBackupDevRoutes, createBackupRoutes } from "@/server/backup/backup.routes";
import { backupServiceFor } from "@/server/backup/backup.service";
import { type Db, openDb } from "@/server/db/client";
import { runMigrations } from "@/server/db/migrate";
import { account, auditLog, backupRun, session, setting, user } from "@/server/db/schema";
import { readLogs } from "@/server/log.service";
import { getSetting } from "@/server/settings.service";
import { createFakeDrive } from "@/server/system/drive.fake";
import { createFakeSystem } from "@/server/system/system.fake";
import { DRIVE_FILE_SCOPE, type DriveStatus, type DriveTest } from "@/shared/backup.drive.types";
import type { BackupRun, BackupStatus } from "@/shared/backup.types";
import type { Page } from "@/shared/dev.types";
import type { Role } from "@/shared/roles";

// test-only dummy values
const BASE = "https://panel.example.com";
const HOST = "panel.example.com";
const SECRET = "0123456789abcdef".repeat(4);
const TOKEN = "ya29.test-only-drive-token";
const env = {
  APP_BASE_URL: BASE,
  GOOGLE_CLIENT_ID: "cid",
  GOOGLE_CLIENT_SECRET: "csecret",
  SUPER_ADMIN_EMAILS: ["root@x.io"],
};
const GB = 1024 ** 3;

const dir = mkdtempSync(join(tmpdir(), "panel-drive-run-"));
const home = join(dir, "home");
const system = createFakeSystem({ home });
const drive = createFakeDrive({ token: TOKEN, limit: 15 * GB, email: "owner@example.com" });
const prevBaseUrl = process.env.APP_BASE_URL;
const restarts: number[] = [];
let db: Db;
let auth: ReturnType<typeof createAuth>;
let api: { handle(req: Request): Promise<Response> };
let root: string;
let rootId: string;
let admin: string;
const texts: string[] = [];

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
  return [
    `__Secure-better-auth.session_token=${encodeURIComponent(`${s.token}.${btoa(String.fromCharCode(...new Uint8Array(sig)))}`)}`,
    id,
  ];
}
async function call(method: string, path: string, cookie = root, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { origin: BASE, "x-requested-with": "XMLHttpRequest", cookie };
  if (body !== undefined) headers["content-type"] = "application/json";
  const url = path.startsWith("/dev") ? `${BASE}/api${path}` : `${BASE}/api/panel/backups${path}`;
  const res = await api.handle(
    new Request(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
  );
  texts.push(await res.clone().text());
  return res;
}
const json = async <T>(res: Response, status = 200): Promise<T> => {
  const text = await res.text();
  expect({ status: res.status, text }).toMatchObject({ status });
  return JSON.parse(text) as T;
};
const deps = () => ({
  db,
  secret: SECRET,
  dataDir: dir,
  system,
  freeBytes: () => 10 * GB,
  restartSelf: () => void restarts.push(Date.now()),
  drive: { token: async () => TOKEN, fetch: drive.fetch, sleep: async () => {}, chunkBytes: 256 * 1024 },
});
const backup = () => backupServiceFor(deps());
async function runOnce(): Promise<BackupRun> {
  const { runId } = await json<{ runId: string }>(await call("POST", "/run", admin), 202);
  await backup().idle();
  const page = await json<Page<BackupRun>>(await call("GET", "/?pageSize=100", admin));
  const run = page.items.find((r) => r.id === runId);
  if (!run) throw new Error(`run ${runId} missing`);
  return run;
}
const folders = () => [...drive.files.values()].filter((f) => f.mimeType.endsWith("folder"));
const linkGoogle = (refresh: string | null, scope = `openid,email,profile,${DRIVE_FILE_SCOPE}`) => {
  db.delete(account).where(eq(account.userId, rootId)).run();
  db.insert(account)
    .values({
      id: crypto.randomUUID(),
      accountId: "g-1",
      providerId: "google",
      userId: rootId,
      scope,
      refreshToken: refresh,
    })
    .run();
};

beforeAll(async () => {
  process.env.APP_BASE_URL = BASE;
  db = openDb(dir);
  runMigrations(db);
  backup(); // first call wins: drive deps + restart stub are used by the routes too
  auth = createAuth({ db, env, secret: SECRET });
  const d = { auth, ...deps() };
  api = new Elysia({ prefix: "/api" }).use(createBackupRoutes(d)).use(createBackupDevRoutes(d));
  [root, rootId] = await cookieFor(auth, "root@x.io", "super_admin");
  [admin] = await cookieFor(auth, "admin@x.io", "admin");
});
afterAll(() => {
  process.env.APP_BASE_URL = prevBaseUrl;
  db.$client.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("connect (PLAN/10 §3.2)", () => {
  test("refuses without the drive.file grant or without a refresh token", async () => {
    linkGoogle("1//refresh", "openid,email,profile");
    expect((await json<{ error: string }>(await call("POST", "/dev/backup/drive/connect"), 400)).error).toBe(
      "drive_scope_missing",
    );
    linkGoogle(null);
    expect((await json<{ error: string }>(await call("POST", "/dev/backup/drive/connect"), 400)).error).toBe(
      "drive_no_refresh_token",
    );
    expect((await call("POST", "/dev/backup/drive/connect", admin)).status).toBe(403);
  });

  test("API off: 400 drive_api_off with Google's enable link", async () => {
    linkGoogle("1//refresh");
    drive.faults.apiOff = true;
    const r = await json<{ error: string; enableApiUrl: string }>(await call("POST", "/dev/backup/drive/connect"), 400);
    drive.faults.apiOff = false;
    expect(r.error).toBe("drive_api_off");
    expect(r.enableApiUrl).toContain("project=123");
  });

  test("success makes 'Panel Termux backups/<host>' once, sets the target, and a second connect reuses it", async () => {
    const st = await json<DriveStatus>(await call("POST", "/dev/backup/drive/connect"));
    expect(st).toMatchObject({
      connected: true,
      email: "owner@example.com",
      folderPath: `Panel Termux backups/${HOST}`,
      error: null,
    });
    expect(st.connectedBy?.id).toBe(rootId);
    expect(st.quota?.limit).toBe(15 * GB);
    expect(folders().map((f) => f.name)).toEqual(["Panel Termux backups", HOST]);
    await json<DriveStatus>(await call("POST", "/dev/backup/drive/connect"));
    expect(folders()).toHaveLength(2);
    expect(getSetting({ db, secret: SECRET }, "backup.target")).toBe("gdrive");
    const test1 = await json<DriveTest>(await call("POST", "/dev/backup/drive/test"));
    expect(test1).toMatchObject({ ok: true, code: "ok" });
  });
});

describe("runs to Drive", () => {
  let first: BackupRun;
  test("full run: same items as S3, one run folder, ids stored, sizes and sha256 match Drive", async () => {
    first = await runOnce();
    expect(first).toMatchObject({ target: "gdrive", status: "succeeded" });
    const kinds = first.items.map((i) => i.kind);
    expect(kinds[0]).toBe("globals");
    expect(kinds.slice(-3)).toEqual(["panel", "checksums", "manifest"]);
    expect(kinds.filter((k) => k === "database").length).toBeGreaterThan(0);
    const stem = first.items[0]?.key.replace(/globals\.sql$/, "") ?? "";
    expect(stem).toMatch(
      new RegExp(`^Panel Termux backups/${HOST.replaceAll(".", "\\.")}/\\d{4}-\\d{2}-\\d{2} \\d{6}/$`),
    );
    const runFolder = folders().find((f) => f.name === stem.split("/")[2]);
    expect(runFolder).toBeDefined();
    for (const i of first.items) {
      expect(i).toMatchObject({ ok: true, folderId: runFolder?.id });
      const f = drive.files.get(i.remoteId ?? "");
      expect(f?.parents).toEqual([runFolder?.id as string]);
      expect(f?.body.length).toBe(i.sizeBytes as number);
      expect(new Bun.CryptoHasher("sha256").update(f?.body ?? new Uint8Array()).digest("hex")).toBe(i.sha256 as string);
    }
    const sums = new TextDecoder().decode(
      drive.files.get(first.items.find((i) => i.kind === "checksums")?.remoteId ?? "")?.body,
    );
    expect(sums).toContain("  panel.db\n");
    const manifest = JSON.parse(new TextDecoder().decode(drive.files.get(first.items.at(-1)?.remoteId ?? "")?.body));
    expect(manifest.restoreSteps[0]).toBe("sha256sum -c SHA256SUMS");
    const st = await json<BackupStatus>(await call("GET", "/status", admin));
    expect(st.drive.quota?.panelUsage).toBe(first.items.reduce((n, i) => n + (i.sizeBytes ?? 0), 0));
    expect(st).toMatchObject({ target: "gdrive", configured: true, panelHost: HOST });
  });

  test("download streams through the panel with the file name; restore test works from Drive", async () => {
    const idx = first.items.findIndex((i) => i.kind === "database");
    const res = await call("GET", `/${first.id}/items/${idx}/download`, admin);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="${first.items[idx]?.name}.dump"`);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(
      drive.files.get(first.items[idx]?.remoteId ?? "")?.body as Uint8Array<ArrayBuffer>,
    );
    const r = await json<{ restoreId: string }>(await call("POST", `/${first.id}/items/${idx}/restore`, admin), 202);
    await backup().idle();
    const list = await json<Page<{ id: string; status: string }>>(await call("GET", "/restores", admin));
    expect(list.items.find((x) => x.id === r.restoreId)?.status).toBe("succeeded");
  });

  test("an S3 run while the target is Drive: 400 target_not_configured", async () => {
    const id = crypto.randomUUID();
    const items = [
      {
        kind: "database" as const,
        name: "shop",
        key: "pt/x-shop.dump",
        sizeBytes: 1,
        ok: true,
        error: null,
        sha256: "0".repeat(64),
      },
    ];
    db.insert(backupRun)
      .values({ id, trigger: "manual", status: "succeeded", items, startedAt: new Date(0), target: "s3" })
      .run();
    expect((await json<{ error: string }>(await call("POST", `/${id}/items/0/restore`, admin), 400)).error).toBe(
      "target_not_configured",
    );
    expect((await json<{ error: string }>(await call("GET", `/${id}/items/0/download`, admin), 400)).error).toBe(
      "target_not_configured",
    );
    db.delete(backupRun).where(eq(backupRun.id, id)).run();
  });

  test("quota guard: an item that would pass 90 % is skipped with quota_low and a warning problem code", async () => {
    drive.faults.extraUsage = Math.floor(0.9 * 15 * GB) - 2000;
    const run = await runOnce();
    drive.faults.extraUsage = 0;
    expect(run.status).not.toBe("succeeded");
    expect(run.items.some((i) => i.errorCode === "quota_low")).toBe(true);
    expect(run.items.find((i) => i.errorCode === "quota_low")?.error).toContain("GB used");
    const st = await json<BackupStatus>(await call("GET", "/status", admin));
    expect(st.drive.error).toBe("drive_quota_low");
  });

  test("retention deletes old items by id and trashes (not deletes) the empty run folder", async () => {
    db.insert(setting)
      .values({ key: "backup.retention_days", value: "1" })
      .onConflictDoUpdate({ target: setting.key, set: { value: "1" } })
      .run();
    db.insert(setting)
      .values({ key: "backup.keep_min_runs", value: "1" })
      .onConflictDoUpdate({ target: setting.key, set: { value: "1" } })
      .run();
    db.update(backupRun)
      .set({ startedAt: new Date(Date.now() - 40 * 86_400_000) })
      .run();
    const folderId = first.items[0]?.folderId as string;
    const third = await runOnce();
    expect(third.status).toBe("succeeded");
    const old = db.select().from(backupRun).where(eq(backupRun.id, first.id)).get();
    expect(old?.prunedAt).toBeInstanceOf(Date);
    for (const i of first.items) expect(drive.files.has(i.remoteId ?? "")).toBe(false);
    expect(drive.files.get(folderId)?.trashed).toBe(true); // security review P3: recoverable for 30 days
    expect(db.select().from(auditLog).where(eq(auditLog.action, "backup.prune")).all().length).toBeGreaterThan(0);
  });

  test("a 404 under another Google account is not 'already gone': the item stays unpruned (security review P3)", async () => {
    const run = await runOnce();
    const idx = run.items.findIndex((i) => i.kind === "globals");
    const it = run.items[idx];
    drive.files.delete(it?.remoteId ?? ""); // invisible to the now-connected account → 404
    const { readDriveState, patchDriveState } = await import("@/server/backup/backup.drive.state");
    const real = readDriveState(db).accountId as string;
    const other = crypto.randomUUID();
    db.insert(account)
      .values({
        id: other,
        accountId: "g-9",
        providerId: "google",
        userId: rootId,
        scope: DRIVE_FILE_SCOPE,
        refreshToken: "1//x",
      })
      .run();
    patchDriveState(db, { accountId: other });
    const { applyPrune } = await import("@/server/backup/backup.retention");
    const { targetFor } = await import("@/server/backup/backup.targets");
    const { readBackupConfig } = await import("@/server/backup/backup.config");
    const target = targetFor(deps(), readBackupConfig({ db, secret: SECRET }), "gdrive");
    const res = await applyPrune(
      db,
      target as NonNullable<typeof target>,
      [{ runId: run.id, itemIndex: idx, key: it?.key ?? "", remoteId: it?.remoteId, accountId: it?.accountId }],
      run.id,
    );
    expect(res).toMatchObject({ deleted: 0, failed: 1 });
    expect(db.select().from(backupRun).where(eq(backupRun.id, run.id)).get()?.items[idx]?.pruned).toBeFalsy();
    patchDriveState(db, { accountId: real });
    db.delete(account).where(eq(account.id, other)).run();
  });

  test("a demoted Drive owner: not configured, problem code, no upload (security review P1)", async () => {
    const before = drive.requests.length;
    db.update(user).set({ role: "admin" }).where(eq(user.id, rootId)).run();
    try {
      const st = await json<BackupStatus>(await call("GET", "/status", admin));
      expect(st).toMatchObject({ configured: false, missing: ["backup.gdrive"] });
      expect(st.drive).toMatchObject({ connected: false, error: "drive_access_revoked" });
      expect((await json<{ error: string }>(await call("POST", "/run", admin), 400)).error).toBe("not_configured");
      expect(drive.requests.length).toBe(before);
    } finally {
      db.update(user).set({ role: "super_admin" }).where(eq(user.id, rootId)).run();
    }
  });

  test("API off during a run: items fail as drive_error, status names drive_api_off, no token in logs", async () => {
    drive.faults.apiOff = true;
    const run = await runOnce();
    drive.faults.apiOff = false;
    expect(run.status).toBe("failed");
    expect(run.items.every((i) => i.errorCode === "drive_error")).toBe(true);
    const st = await json<BackupStatus>(await call("GET", "/status", admin));
    expect(st.drive.error).toBe("drive_api_off");
    expect(st.drive.enableApiUrl).toContain("project=123");
    expect(JSON.stringify(readLogs({ limit: 1000 }))).not.toContain(TOKEN);
    expect(texts.join("\n")).not.toContain(TOKEN);
    await json<DriveTest>(await call("POST", "/dev/backup/drive/test")); // clears the error
  });
});

describe("tokens through Better Auth (PLAN/10 N3/N4)", () => {
  test("a plain pre-0.8.0 token row still works with encryptOAuthTokens on; a missing row = access revoked", async () => {
    const { driveTokenFor } = await import("@/server/backup/backup.drive.token");
    const id = crypto.randomUUID();
    db.insert(account)
      .values({
        id,
        accountId: "g-2",
        providerId: "google",
        userId: rootId,
        accessToken: "ya29.plain-old",
        accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
      })
      .run();
    expect(await driveTokenFor(auth)(id, rootId)).toBe("ya29.plain-old");
    const err = await driveTokenFor(auth)("missing", rootId).catch((e) => e);
    expect(err.code).toBe("drive_access_revoked");
    db.delete(account).where(eq(account.id, id)).run();
  });
});

describe("whole-panel restore (owner request)", () => {
  test("typed host, verified download, VACUUM INTO copy, staged marker, restart; boot swaps it in", async () => {
    const run = await runOnce();
    // Staging download is capped at the recorded size: a bigger remote file is refused before any sha (P3).
    const panelItem = run.items.find((i) => i.kind === "panel");
    const real = drive.files.get(panelItem?.remoteId ?? "") as NonNullable<ReturnType<typeof drive.files.get>>;
    const original = real.body;
    real.body = new Uint8Array(original.length + 1024 * 1024);
    expect(
      (
        await json<{ error: string }>(
          await call("POST", `/dev/backup/runs/${run.id}/restore-panel`, root, { confirm: HOST }),
          422,
        )
      ).error,
    ).toBe("download_failed");
    expect(existsSync(join(dir, "restore-pending"))).toBe(false);
    real.body = original;
    const marker = crypto.randomUUID();
    db.insert(user).values({ id: marker, email: "after@x.io", name: "after backup" }).run();
    expect(
      (
        await json<{ error: string }>(
          await call("POST", `/dev/backup/runs/${run.id}/restore-panel`, root, { confirm: "nope" }),
          400,
        )
      ).error,
    ).toBe("confirm_mismatch");
    expect((await call("POST", `/dev/backup/runs/${run.id}/restore-panel`, admin, { confirm: HOST })).status).toBe(403);
    const started = await json<{ snapshot: string; keyCheck: { ok: boolean } }>(
      await call("POST", `/dev/backup/runs/${run.id}/restore-panel`, root, { confirm: HOST }),
      202,
    );
    expect(started.keyCheck.ok).toBe(true);
    expect(readdirSync(join(dir, "panel-restores"))).toContain(started.snapshot);
    expect(existsSync(join(dir, "restore-pending", "pending.json"))).toBe(true);
    await Bun.sleep(1600);
    expect(restarts.length).toBe(1);

    const { applyPendingPanelRestore, recordPanelRestore } = await import("@/server/backup/backup.panel.restore");
    db.$client.close();
    const m = await applyPendingPanelRestore(dir);
    expect(m?.runId).toBe(run.id);
    expect(existsSync(join(dir, "restore-pending"))).toBe(false);
    db = openDb(dir);
    runMigrations(db);
    expect(db.select().from(session).all().length).toBeGreaterThan(0);
    recordPanelRestore(db, m as NonNullable<typeof m>);
    expect(db.select().from(session).all()).toEqual([]); // everyone signs in again (P2)
    expect(db.select().from(user).where(eq(user.id, marker)).get()).toBeUndefined(); // written after the backup
    expect(db.select().from(auditLog).where(eq(auditLog.action, "backup.panel_restore")).all().length).toBeGreaterThan(
      0,
    );
  });
});

describe("secrets stay out of Drive responses, logs and audit", () => {
  test("access token, refresh token and Google client secret never appear anywhere", () => {
    const audit = JSON.stringify(db.select().from(auditLog).all());
    const logs = JSON.stringify(readLogs({ limit: 5000 }));
    const everything = `${texts.join("\n")}\n${logs}\n${audit}`;
    expect(texts.length).toBeGreaterThan(10); // connect, test, runs, status, restore-panel were all exercised above
    for (const secret of [TOKEN, "1//refresh", env.GOOGLE_CLIENT_SECRET]) expect(everything).not.toContain(secret);
  });
});
