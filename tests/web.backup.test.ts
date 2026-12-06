import { describe, expect, test } from "bun:test";
import type { DriveStatus } from "@/shared/backup.drive.types";
import type { BackupItem, BackupLastGood, BackupRestore, BackupRun, BackupStatus } from "@/shared/backup.types";
import { BACKUP_ERROR_CODES, backupItemDownloadUrl, backupUrl } from "@/web/backup/backup.api";
import { canDropRestore } from "@/web/backup/backup.restores";
import {
  backupBanners,
  canDownload,
  canRestore,
  contentKinds,
  findItem,
  isBackupBusy,
  isInterrupted,
  isPageBusy,
  lastGoodRows,
  runBlock,
  STALE_AFTER_MS,
} from "@/web/backup/backup.state";
import { backupHeadline, restoreStatusKey, runStatusKey } from "@/web/backup/backup.status-key";
import { tBackup } from "@/web/i18n/en.backup";
import { apiErrorMessage, errorFromResponse } from "@/web/shared/api.client";

// test-only fixtures
const DRIVE_OFF: DriveStatus = {
  connected: false,
  email: null,
  connectedBy: null,
  connectedAt: null,
  folderUrl: null,
  folderPath: "Panel Termux backups/panel.example.com",
  quota: null,
  error: null,
  errorDetail: null,
  enableApiUrl: "https://console.cloud.google.com/flows/enableapi?apiid=drive.googleapis.com",
  audienceUrl: "https://console.cloud.google.com/auth/audience",
  storageUrl: "https://one.google.com/storage",
  publishedAck: false,
};
const item = (over: Partial<BackupItem> = {}): BackupItem => ({
  kind: "database",
  name: "blog",
  key: "k1",
  sizeBytes: 1024,
  ok: true,
  error: null,
  restoreHint: "pg_restore -d blog blog.dump",
  ...over,
});
const run = (over: Partial<BackupRun> = {}): BackupRun => ({
  id: "r1",
  trigger: "manual",
  status: "succeeded",
  startedAt: "2026-11-26T03:00:00Z",
  finishedAt: "2026-11-26T03:01:00Z",
  items: [],
  error: null,
  errorCode: null,
  target: "s3",
  ...over,
});
const good = (over: Partial<BackupLastGood> = {}): BackupLastGood => ({
  kind: "database",
  name: "blog",
  runId: "r1",
  itemIndex: 0,
  at: "2026-11-26T03:00:00Z",
  sizeBytes: 1024,
  checked: true,
  restoreHint: "pg_restore -d blog blog.dump",
  ...over,
});
const status = (over: Partial<BackupStatus> = {}): BackupStatus => ({
  target: "s3",
  drive: DRIVE_OFF,
  s3Bucket: "panel-backups",
  panelHost: "panel.example.com",
  panelRestore: null,
  configured: true,
  missing: [],
  hourLocal: 3,
  nextRunAt: "2026-11-27T03:00:00Z",
  retentionDays: 14,
  running: false,
  lastRun: run(),
  ...over,
});
const restore = (over: Partial<BackupRestore> = {}): BackupRestore => ({
  id: "x1",
  runId: "r1",
  itemIndex: 0,
  sourceName: "blog",
  targetDb: "blog_r202611260300",
  status: "succeeded",
  error: null,
  errorCode: null,
  tableCount: 4,
  startedAt: "2026-11-26T04:00:00Z",
  finishedAt: "2026-11-26T04:01:00Z",
  droppedAt: null,
  inUse: false,
  actor: null,
  ...over,
});

describe("run button", () => {
  test.each([
    [{ configured: false }, "not_configured"],
    [{ keyMismatch: true, running: true }, "key_mismatch"],
    [{ running: true }, "running"],
    [{ restoring: true }, "restoring"],
    [{}, null],
  ] as const)("%p → %p", (over, block) => expect(runBlock(status(over))).toBe(block));

  test("every block reason has copy", () => {
    for (const b of ["not_configured", "key_mismatch", "running", "restoring"] as const)
      expect(tBackup.run.blocked[b]).toBeTruthy();
  });

  test("busy while a run or a restore goes", () => {
    expect(isBackupBusy(status({ restoring: true }))).toBe(true);
    expect(isBackupBusy(status({ running: true }))).toBe(true);
    expect(isBackupBusy(status())).toBe(false);
    expect(isBackupBusy(undefined)).toBe(false);
  });

  test("page keeps polling while a fetched restore row is still running, even if /status missed it (QA M1)", () => {
    expect(isPageBusy(status(), [{ status: "running" }])).toBe(true);
    expect(isPageBusy(status(), [{ status: "failed" }, { status: "succeeded" }])).toBe(false);
    expect(isPageBusy(status({ restoring: true }), [])).toBe(true);
    expect(isPageBusy(undefined, undefined)).toBe(false);
  });
});

describe("banners", () => {
  test("most urgent first", () =>
    expect(backupBanners(status({ keyMismatch: true, configured: false, includeSecrets: true }), null)).toEqual([
      "key_mismatch",
      "not_configured",
      "secrets_included",
    ]));
  test("no key copy only when known never exported and secrets are off", () => {
    expect(backupBanners(status(), null)).toEqual(["no_key_copy"]);
    expect(backupBanners(status(), undefined)).toEqual([]);
    expect(backupBanners(status(), "2026-11-01T00:00:00Z")).toEqual([]);
    expect(backupBanners(status({ includeSecrets: true }), null)).toEqual(["secrets_included"]);
  });
});

describe("last good per item", () => {
  const now = new Date("2026-11-26T12:00:00Z");
  test("stale after 36 hours", () => {
    const old = new Date(now.getTime() - STALE_AFTER_MS - 1).toISOString();
    const rows = lastGoodRows(status({ lastGood: [good(), good({ name: "shop", at: old })] }), now);
    expect(rows.map((r) => [r.name, r.stale])).toEqual([
      ["blog", false],
      ["shop", true],
    ]);
  });
  test("failed item of the last run without a good copy is 'never', bookkeeping files skipped", () => {
    const last = run({
      status: "partial",
      items: [
        item(),
        item({ name: "shop", ok: false }),
        item({ kind: "manifest", name: "m", ok: false }),
        item({ name: "shop", ok: false }),
      ],
    });
    const rows = lastGoodRows(status({ lastRun: last, lastGood: [good()] }), now);
    expect(rows.map((r) => [r.name, r.good === null])).toEqual([
      ["blog", false],
      ["shop", true],
    ]);
  });
  test("item lookup for the restore command", () => {
    const runs = [run({ id: "a" }), run({ id: "r1", items: [item({ restoreHint: "cmd" })] })];
    expect(findItem(runs, "r1", 0)?.restoreHint).toBe("cmd");
    expect(findItem(runs, "r1", 3)).toBeNull();
    expect(findItem(runs, "zz", 0)).toBeNull();
  });
  test("contents list unique kinds without checksums/manifest", () =>
    expect(
      contentKinds(run({ items: [item(), item({ name: "b" }), item({ kind: "checksums" }), item({ kind: "panel" })] })),
    ).toEqual(["database", "panel"]));
});

describe("download and restore rules", () => {
  const access = { keyMismatch: false, superAdmin: false };
  test("secrets only for super_admin, nothing on mismatch, pruned or failed", () => {
    expect(canDownload(item(), access)).toBe(true);
    expect(canDownload(item({ kind: "secrets" }), access)).toBe(false);
    expect(canDownload(item({ kind: "secrets" }), { ...access, superAdmin: true })).toBe(true);
    expect(canDownload(item(), { ...access, keyMismatch: true })).toBe(false);
    expect(canDownload(item({ pruned: true }), access)).toBe(false);
    expect(canDownload(item({ ok: false }), access)).toBe(false);
  });
  test("restore only for databases while idle and key ok", () => {
    expect(canRestore("database", status())).toBe(true);
    expect(canRestore("sites", status())).toBe(false);
    expect(canRestore("database", status({ restoring: true }))).toBe(false);
    expect(canRestore("database", status({ keyMismatch: true }))).toBe(false);
  });
  test("drop test database hidden when dropped, in use or running", () => {
    expect(canDropRestore(restore())).toBe(true);
    expect(canDropRestore(restore({ droppedAt: "2026-11-26T05:00:00Z" }))).toBe(false);
    expect(canDropRestore(restore({ inUse: true }))).toBe(false);
    expect(canDropRestore(restore({ status: "running" }))).toBe(false);
    // QA #19: failed before pg_restore → no database exists to drop
    expect(canDropRestore(restore({ status: "failed", errorCode: "download_failed" }))).toBe(false);
    expect(canDropRestore(restore({ status: "failed", errorCode: "checksum_mismatch" }))).toBe(false);
    expect(canDropRestore(restore({ status: "failed", errorCode: "restore_failed" }))).toBe(true);
  });
});

describe("status keys", () => {
  test("runs", () => {
    expect(runStatusKey(run({ status: "running" }))).toBe("processing");
    expect(runStatusKey(run())).toBe("succeeded");
    expect(runStatusKey(run({ status: "partial" }))).toBe("partial");
    expect(runStatusKey(run({ status: "failed", error: "s3 down" }))).toBe("failed");
    expect(
      runStatusKey(run({ status: "failed", error: "interrupted by panel restart", errorCode: "interrupted" })),
    ).toBe("interrupted");
  });
  test("restores", () => {
    expect(restoreStatusKey(restore({ status: "running" }))).toBe("processing");
    expect(
      restoreStatusKey(restore({ status: "failed", error: "interrupted by panel restart", errorCode: "interrupted" })),
    ).toBe("interrupted");
    expect(restoreStatusKey(restore({ status: "failed", error: "pg_restore: x" }))).toBe("failed");
    // the code decides, not the error text
    expect(isInterrupted({ errorCode: null })).toBe(false);
    expect(restoreStatusKey(restore({ status: "failed", error: "interrupted by panel restart" }))).toBe("failed");
  });
  test("headline", () => {
    expect(backupHeadline(status({ keyMismatch: true, configured: false })).state).toBe("key_mismatch");
    expect(backupHeadline(status({ configured: false })).state).toBe("not_configured");
    expect(backupHeadline(status({ restoring: true }))).toEqual({
      state: "processing",
      label: tBackup.headline.restoring,
    });
    expect(backupHeadline(status({ lastRun: null })).label).toBe(tBackup.headline.never);
    expect(backupHeadline(status({ lastRun: run({ status: "partial" }) })).state).toBe("partial");
  });
});

describe("backup api", () => {
  test("urls", () => {
    expect(backupUrl("/status")).toBe("/api/panel/backups/status");
    expect(backupUrl("", { page: 2, pageSize: 20 })).toBe("/api/panel/backups?page=2&pageSize=20");
    expect(backupItemDownloadUrl("r/1", 0)).toBe("/api/panel/backups/r%2F1/items/0/download");
  });
  test.each([
    [409, "busy"],
    [400, "not_configured"],
    [409, "key_mismatch"],
    [410, "pruned"],
    [409, "in_use"],
    [400, "confirm_mismatch"],
  ] as const)("%p %p → backup copy", (code, error) =>
    expect(apiErrorMessage(errorFromResponse(code, { error }), BACKUP_ERROR_CODES)).toBe(tBackup.errorCodes[error]),
  );
  test("copy", () => {
    expect(tBackup.status.scheduleAt(3)).toBe("Daily at 03:00");
    expect(tBackup.status.retentionValue(14, 3)).toBe("14 days, at least the last 3 successful backups");
    expect(tBackup.status.retentionValue(1, 1)).toBe("1 day, at least the last successful backup");
    expect(tBackup.restores.done(4)).toBe("Ready: 4 tables");
    expect(tBackup.runs.items(1)).toBe("1 file");
  });
});
