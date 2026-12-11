import { describe, expect, test } from "bun:test";
import type { DriveErrorCode, DriveStatus, DriveTest } from "@/shared/backup.drive.types";
import type { BackupStatus } from "@/shared/backup.types";
import type { DevSetting } from "@/shared/dev.types";
import {
  DRIVE_RETURN_QUERY,
  driveCardState,
  driveCodeOr,
  driveHintTitle,
  driveMessage,
  driveMessageOf,
  FIX_FOR,
  forecastLine,
  isDriveCode,
  PAUSING_CODES,
  returnedFromGoogle,
  storageLine,
  targetHeader,
  testOutcome,
  WARNING_CODES,
} from "@/web/backup/backup.drive.state";
import { backupBanners } from "@/web/backup/backup.state";
import { fieldDef, S3_FIELD_KEYS, SETTING_FIELDS } from "@/web/dev/settings.registry";
import { effectiveTarget } from "@/web/dev/settings.state";
import { tBackup } from "@/web/i18n/en.backup";
import { tBackupDrive } from "@/web/i18n/en.backup.drive";

const GB = 1024 ** 3;
// test-only fixtures
const drive = (over: Partial<DriveStatus> = {}): DriveStatus => ({
  connected: true,
  email: "ana@gmail.com",
  connectedBy: { id: "u1", name: "Ana" },
  connectedAt: "2026-12-01T00:00:00Z",
  folderUrl: "https://drive.google.com/drive/folders/f1",
  folderPath: "Panel Termux backups/panel.example.com",
  quota: { limit: 15 * GB, usage: 3 * GB, panelUsage: GB, at: "2026-12-01T00:00:00Z" },
  error: null,
  errorDetail: null,
  enableApiUrl: "https://console.cloud.google.com/flows/enableapi?apiid=drive.googleapis.com",
  audienceUrl: "https://console.cloud.google.com/auth/audience",
  storageUrl: "https://one.google.com/storage",
  publishedAck: false,
  ...over,
});
const status = (over: Partial<BackupStatus> = {}): BackupStatus =>
  ({
    target: "gdrive",
    drive: drive(),
    s3Bucket: null,
    panelHost: "panel.example.com",
    panelRestore: null,
    configured: true,
    missing: [],
    hourLocal: 3,
    nextRunAt: null,
    retentionDays: 14,
    running: false,
    lastRun: null,
    ...over,
  }) satisfies BackupStatus;

const CODES = Object.keys(tBackupDrive.errors) as DriveErrorCode[];

describe("drive card state", () => {
  test("not connected, connected, and needs attention", () => {
    expect(driveCardState(drive({ connected: false, email: null }))).toBe("notConnected");
    expect(driveCardState(drive())).toBe("connected");
    expect(driveCardState(drive({ error: "drive_api_off" }))).toBe("attention");
    expect(driveCardState(drive({ connected: false, error: "drive_access_revoked" }))).toBe("attention");
    expect(driveCardState(drive({ connected: false, error: "drive_not_connected" }))).toBe("notConnected");
  });

  test("every code has a message, and exactly one fix action", () => {
    expect(CODES).toHaveLength(10);
    for (const c of CODES) {
      expect(driveMessage(c, null).length, c).toBeGreaterThan(10);
      expect(FIX_FOR[c], c).toBeDefined();
    }
    expect(FIX_FOR.drive_api_off).toBe("enableApi");
    expect(FIX_FOR.drive_testing_expired).toBe("audience");
    expect(FIX_FOR.drive_access_revoked).toBe("reconnect");
    expect(FIX_FOR.drive_scope_missing).toBe("connect");
    expect(FIX_FOR.drive_quota_low).toBe("storage");
    expect(FIX_FOR.drive_unreachable).toBe("backupNow");
    expect(WARNING_CODES).toEqual(["drive_quota_low", "drive_rate_limited", "drive_unreachable"]);
  });

  test("unknown codes read as the generic Drive error", () => {
    expect(isDriveCode("drive_api_off")).toBe(true);
    expect(isDriveCode("nope")).toBe(false);
    expect(driveCodeOr(null)).toBe("drive_error");
    expect(driveMessageOf("whatever")).toBe(tBackupDrive.errors.drive_error);
  });

  test("the quota message names the numbers when the limit is known", () => {
    const q = drive().quota;
    expect(driveMessage("drive_quota_low", q)).toContain("15");
    expect(driveMessage("drive_quota_low", null)).toBe(tBackupDrive.errors.drive_quota_low);
  });

  test("storage line shows used, limit and the panel's share", () => {
    const line = storageLine(drive().quota);
    expect(line).toContain("3");
    expect(line).toContain("15");
    expect(line).toContain("Panel Termux");
    expect(storageLine(drive({ quota: { limit: null, usage: GB, panelUsage: GB, at: "x" } }).quota)).not.toContain(
      "of",
    );
    expect(storageLine(null)).toBeNull();
  });

  test("forecast line: nothing without a forecast, level-off size, or days to 90%", () => {
    const q = (forecast: NonNullable<DriveStatus["quota"]>["forecast"]) => ({ ...drive().quota!, forecast });
    expect(forecastLine(null)).toBeNull();
    expect(forecastLine(q(null))).toBeNull();
    expect(forecastLine(q({ steadyBytes: 100 * 1024 * 1024, daysToGuard: null, warn: false }))).toContain("level off");
    expect(forecastLine(q({ steadyBytes: 100 * 1024 * 1024, daysToGuard: null, warn: false }))).toContain("100");
    expect(forecastLine(q({ steadyBytes: GB, daysToGuard: 0, warn: true }))).toBe("Drive is at 90% now.");
    expect(forecastLine(q({ steadyBytes: GB, daysToGuard: 12, warn: true }))).toBe("Drive reaches 90% in ~12 days.");
  });
});

describe("test outcome", () => {
  const t = (over: Partial<DriveTest>): DriveTest => ({
    ok: false,
    code: "drive_error",
    detail: null,
    ms: 120,
    quota: null,
    ...over,
  });
  test("success, warning and danger tones", () => {
    expect(testOutcome(t({ ok: true, code: "ok" })).tone).toBe("success");
    expect(testOutcome(t({ ok: true, code: "ok" })).text).toContain("120 ms");
    expect(testOutcome(t({ code: "drive_unreachable" })).tone).toBe("warning");
    const bad = testOutcome(t({ code: "drive_api_off", detail: "403 accessNotConfigured" }));
    expect(bad.tone).toBe("danger");
    expect(bad.detail).toBe("403 accessNotConfigured");
  });
});

describe("backups page", () => {
  test("header line names the Drive account or the S3 bucket", () => {
    expect(targetHeader(status())).toContain("ana@gmail.com");
    expect(targetHeader(status())).toContain("Google Drive");
    expect(targetHeader(status({ target: "s3", s3Bucket: "panel-backups" }))).toContain("panel-backups");
    expect(targetHeader(status({ drive: drive({ connected: false, email: null }) }))).toBe(
      tBackupDrive.header.notConnected,
    );
  });

  test("banners: a Drive failure and a finished panel restore are shown, not_connected is not a Drive failure", () => {
    expect(backupBanners(status({ drive: drive({ error: "drive_access_revoked" }) }), undefined)).toEqual([
      "drive_error",
    ]);
    expect(backupBanners(status({ drive: drive({ error: "drive_not_connected" }) }), undefined)).toEqual([]);
    const done = {
      at: "2026-12-06T00:00:00Z",
      runId: "r1",
      snapshot: "s",
      keyCheck: { ok: true, unreadable: [], driveReconnect: false },
    };
    expect(backupBanners(status({ panelRestore: done }), undefined)).toEqual(["panel_restored"]);
    expect(backupBanners(status({ target: "s3", drive: drive({ error: "drive_api_off" }) }), undefined)).toEqual([]);
  });

  test("the Drive restore hint says which folder to download from", () => {
    expect(driveHintTitle("blog.dump", "Panel Termux backups/host")).toContain("Panel Termux backups/host");
  });

  test("new backup error codes have messages", () => {
    for (const c of ["target_not_configured", "integrity_failed", "checksum_mismatch", "download_failed", "forbidden"])
      expect(tBackup.errorCodes[c as keyof typeof tBackup.errorCodes], c).toBeTruthy();
    expect(tBackup.itemErrors.quota_low).toBeTruthy();
    expect(tBackup.itemErrors.drive_error).toBeTruthy();
  });
});

describe("connect return and settings layout", () => {
  test("only ?drive=connected finishes the connection", () => {
    expect(returnedFromGoogle(`?${DRIVE_RETURN_QUERY}=connected`)).toBe(true);
    expect(returnedFromGoogle("?drive=other")).toBe(false);
    expect(returnedFromGoogle("")).toBe(false);
  });

  test("the S3 fields are the six storage keys; the destination key is a select", () => {
    const s3Keys: string[] = [...S3_FIELD_KEYS].sort();
    expect(s3Keys).toEqual(
      [
        "backup.prefix",
        "backup.s3_access_key_id",
        "backup.s3_bucket",
        "backup.s3_endpoint",
        "backup.s3_region",
        "backup.s3_secret_access_key",
      ].sort(),
    );
    for (const k of S3_FIELD_KEYS) expect(SETTING_FIELDS[k].group).toBe("backup");
    expect(fieldDef("backup.target").choices).toEqual(["gdrive", "s3"]);
  });
});

describe("destination and schedule pause", () => {
  // test-only fixture
  const set = (key: string, isSet: boolean, value: string | null = null): DevSetting =>
    ({ key, secret: false, value, default: null, isSet, readable: true, updatedAt: null }) as DevSetting;
  const S3 = ["backup.s3_endpoint", "backup.s3_bucket", "backup.s3_access_key_id", "backup.s3_secret_access_key"];

  test("unset target: S3 only when its four fields are filled (same rule as the server)", () => {
    expect(effectiveTarget([set("backup.target", false, "gdrive")])).toBe("gdrive");
    expect(effectiveTarget(S3.map((k) => set(k, true, "x")))).toBe("s3");
    expect(effectiveTarget(S3.slice(1).map((k) => set(k, true, "x")))).toBe("gdrive");
  });

  test("a stored target wins over the S3 fields", () => {
    const filled = S3.map((k) => set(k, true, "x"));
    expect(effectiveTarget([...filled, set("backup.target", true, "gdrive")])).toBe("gdrive");
    expect(effectiveTarget([set("backup.target", true, "s3")])).toBe("s3");
  });

  test("the five owner-needed problems pause the schedule; quota, busy and offline do not", () => {
    const pausing: string[] = [...PAUSING_CODES].sort();
    expect(pausing).toEqual(
      [
        "drive_access_revoked",
        "drive_api_off",
        "drive_no_refresh_token",
        "drive_scope_missing",
        "drive_testing_expired",
      ].sort(),
    );
    for (const c of WARNING_CODES) expect(PAUSING_CODES).not.toContain(c);
  });
});
