import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { readBackupConfig } from "@/server/backup/backup.config";
import { driveClient } from "@/server/backup/backup.drive.client";
import { readDriveState } from "@/server/backup/backup.drive.state";
import { driveTarget } from "@/server/backup/backup.drive.target";
import { driveRunFolder, executeRun } from "@/server/backup/backup.run";
import type { BackupTarget } from "@/server/backup/backup.target";
import { type Db, openDb } from "@/server/db/client";
import { runMigrations } from "@/server/db/migrate";
import { backupRun } from "@/server/db/schema";
import { readLogs } from "@/server/log.service";
import { createFakeDrive } from "@/server/system/drive.fake";
import { createFakeSystem } from "@/server/system/system.fake";

// test-only dummy values
const SECRET = "0123456789abcdef".repeat(4);
const TOKEN = "ya29.test-only-drive-token";
const DAY = 86_400_000;
const GB = 1024 ** 3;
const GUARD = 0.9; // DRIVE_QUOTA_GUARD (backup.drive.target.ts)

const dir = mkdtempSync(join(tmpdir(), "panel-quota-run-"));
const system = createFakeSystem({ home: join(dir, "home") });
const prevBaseUrl = process.env.APP_BASE_URL;
let db: Db;
let drive: ReturnType<typeof createFakeDrive>;
let removed: string[];

const row = (id: string) => db.select().from(backupRun).where(eq(backupRun.id, id)).get();
const quotaLow = (id: string) => row(id)?.items.filter((i) => i.errorCode === "quota_low");

/** One run to the fake Drive at `startedAt`; retention_days is huge, so only the quota guard can prune. */
async function runAt(id: string, startedAt: Date) {
  const deps = { db, secret: SECRET, dataDir: dir, system, freeBytes: () => 10 * GB };
  db.insert(backupRun)
    .values({ id, trigger: "manual", status: "running", items: [], startedAt, target: "gdrive" })
    .run();
  const client = driveClient({ fetch: drive.fetch, token: async () => TOKEN, sleep: async () => {} });
  const root = await client.findOrCreateFolder("host", "root");
  const real = driveTarget({
    db,
    client,
    accountId: "acc",
    hostFolderId: root.id,
    runFolder: driveRunFolder(startedAt),
    runId: id,
  });
  const target: BackupTarget = {
    ...real,
    remove: (ref) => {
      removed.push(ref.key);
      return real.remove(ref);
    },
  };
  const cfg = { ...readBackupConfig(deps), retentionDays: 3650, keepMinRuns: 1, orphanDays: null };
  await executeRun(deps, { id, startedAt, actorId: null }, cfg, target);
}
const driveBytes = () => [...drive.files.values()].reduce((n, f) => n + f.body.length, 0);

beforeAll(() => {
  process.env.APP_BASE_URL = "https://panel.example.com";
  db = openDb(dir);
  runMigrations(db);
});
afterAll(() => {
  process.env.APP_BASE_URL = prevBaseUrl;
  db.$client.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  db.delete(backupRun).run();
  removed = [];
});

const LIMIT = 15 * GB;
const GUARD_BYTES = Math.floor(GUARD * LIMIT);
const tripped = (id: string) => readLogs({ q: `run ${id}: quota guard tripped`, limit: 5 });

/** Seeds A (30 days old) and, unless `onlyB`, B (20 days old) on a Drive; returns the bytes of one run. */
async function seed(limit: number | null, ...ids: string[]): Promise<number> {
  drive = createFakeDrive({ token: TOKEN, limit });
  let one = 0;
  for (const [n, id] of ids.entries()) {
    await runAt(id, new Date(Date.now() - (30 - 10 * n) * DAY));
    expect(row(id)?.status).toBe("succeeded");
    if (!n) one = driveBytes();
  }
  return one;
}

describe("quota guard makes room before skipping", () => {
  test("prunes an old run, then the upload succeeds", async () => {
    const one = await seed(LIMIT, "A", "B");
    drive.faults.extraUsage = GUARD_BYTES - Math.floor(2.5 * one); // C fits only once A is gone
    await runAt("C1", new Date());
    expect(row("C1")?.status).toBe("succeeded");
    expect(quotaLow("C1")).toHaveLength(0);
    expect(row("A")?.prunedAt).toBeInstanceOf(Date);
    expect(row("B")?.prunedAt).toBeNull();
    expect(removed.length).toBeGreaterThan(0);
    expect(tripped("C1")).toHaveLength(1);
    expect(readDriveState(db).error).toBeNull();
  });

  test("nothing to prune: the item is skipped with quota_low", async () => {
    const one = await seed(LIMIT, "B");
    drive.faults.extraUsage = GUARD_BYTES - Math.floor(1.5 * one);
    await runAt("C2", new Date());
    expect(row("C2")?.status).toBe("partial");
    expect(quotaLow("C2")?.length).toBeGreaterThan(0);
    expect(removed).toHaveLength(0);
    expect(readDriveState(db).error?.code).toBe("drive_quota_low");
    expect(row("B")?.prunedAt).toBeNull();
  });

  test("makeRoom runs at most once per run, even when space runs out again", async () => {
    const one = await seed(LIMIT, "A", "B");
    drive.faults.extraUsage = GUARD_BYTES - Math.floor(1.5 * one); // still short by half a run after A is gone
    await runAt("C3", new Date());
    expect(row("A")?.prunedAt).toBeInstanceOf(Date);
    expect(quotaLow("C3")?.length).toBeGreaterThan(0);
    expect(tripped("C3")).toHaveLength(1);
    expect(readDriveState(db).error?.code).toBe("drive_quota_low");
    expect(row("B")?.prunedAt).toBeNull();
  });

  test("an unlimited Drive never trips the guard, so nothing is pruned", async () => {
    await seed(null, "A", "B");
    await runAt("C4", new Date());
    expect(row("C4")?.status).toBe("succeeded");
    expect(removed).toHaveLength(0);
    expect(row("A")?.prunedAt).toBeNull();
    expect(tripped("C4")).toHaveLength(0);
  });
});
