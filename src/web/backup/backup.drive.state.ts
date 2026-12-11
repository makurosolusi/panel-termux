// Pure logic of the Google Drive card and the Drive parts of the Backups page (PLAN/10 §3, §5).

import type { DriveErrorCode, DriveQuota, DriveStatus, DriveTest } from "@/shared/backup.drive.types";
import type { BackupStatus } from "@/shared/backup.types";
import { tBackupDrive } from "@/web/i18n/en.backup.drive";
import { formatBytes } from "@/web/shared/format";

const t = tBackupDrive;

/** Shown states of the card (PLAN/10 §3.1). */
export type DriveCardState = "notConnected" | "connected" | "attention";

/** What the one fix button of a failure does. `none` = no button. */
export type DriveFix = "enableApi" | "connect" | "reconnect" | "audience" | "storage" | "backupNow" | "none";

/** Codes the server may send; anything else is shown as `drive_error` (an old panel or a new code). */
export const isDriveCode = (c: string | null | undefined): c is DriveErrorCode => !!c && c in t.errors;

/** Quota warnings do not stop backups; every other code does (the card goes red). */
export const WARNING_CODES: readonly DriveErrorCode[] = ["drive_quota_low", "drive_rate_limited", "drive_unreachable"];

/** Problems that pause the daily schedule until fixed (same list as the server's scheduler skip). */
export const PAUSING_CODES: readonly DriveErrorCode[] = [
  "drive_api_off",
  "drive_scope_missing",
  "drive_no_refresh_token",
  "drive_testing_expired",
  "drive_access_revoked",
];

/** The one action per failure (PLAN/10 §5 table). */
export const FIX_FOR: Readonly<Record<DriveErrorCode, DriveFix>> = {
  drive_not_connected: "connect",
  drive_api_off: "enableApi",
  drive_scope_missing: "connect",
  drive_no_refresh_token: "connect",
  drive_testing_expired: "audience",
  drive_access_revoked: "reconnect",
  drive_quota_low: "storage",
  drive_rate_limited: "none",
  drive_unreachable: "backupNow",
  drive_error: "none",
};

/** Not connected / connected / needs attention. A failed connection that has no stored grant still shows its error. */
export function driveCardState(d: DriveStatus): DriveCardState {
  if (d.error && d.error !== "drive_not_connected") return "attention";
  return d.connected ? "connected" : "notConnected";
}

/** Friendly size, or the "of 15 GB" part of the storage line. */
const gb = (n: number) => formatBytes(n);

/** "3.1 GB of 15 GB used (Panel Termux: 1.2 GB)." or the unlimited variant; null when the quota is unknown. */
export function storageLine(q: DriveQuota | null): string | null {
  if (!q) return null;
  return q.limit === null
    ? t.connected.storageUnlimited(gb(q.usage), gb(q.panelUsage))
    : t.connected.storage(gb(q.usage), gb(q.limit), gb(q.panelUsage));
}

/** "Backups level off at ~100 MB" / "Drive reaches 90% in ~N days"; null when there is no forecast or it fits. */
export function forecastLine(q: DriveQuota | null): string | null {
  const f = q?.forecast;
  if (!f) return null;
  if (f.daysToGuard === null) return t.connected.forecastSteady(gb(f.steadyBytes));
  return f.daysToGuard === 0 ? t.connected.forecastNow : t.connected.forecastFull(f.daysToGuard);
}

/** The card/problem message of a code; the quota one names the numbers when they are known. */
export function driveMessage(code: DriveErrorCode, quota: DriveQuota | null): string {
  if (code === "drive_quota_low" && quota?.limit != null) return t.quotaLow(gb(quota.usage), gb(quota.limit));
  return t.errors[code];
}

/** A known Drive code, or `drive_error` for anything else. */
export const driveCodeOr = (c: string | null | undefined): DriveErrorCode => (isDriveCode(c) ? c : "drive_error");

/** Message of an arbitrary code from a failed call; unknown codes read as the generic Drive error. */
export const driveMessageOf = (code: string | null | undefined, quota: DriveQuota | null = null): string =>
  driveMessage(driveCodeOr(code), quota);

/** Outcome line of a Test press: tone + sentence (+ masked detail). */
export function testOutcome(r: DriveTest): {
  tone: "success" | "warning" | "danger";
  text: string;
  detail: string | null;
} {
  if (r.ok) return { tone: "success", text: t.connected.testOk(r.ms), detail: null };
  const code = r.code === "ok" ? "drive_error" : r.code;
  return {
    tone: WARNING_CODES.includes(code) ? "warning" : "danger",
    text: driveMessage(code, r.quota),
    detail: r.detail,
  };
}

/** Header line of /panel/backups ("Backups go to …"), or null while the status is not known. */
export function targetHeader(s: BackupStatus): string | null {
  if (s.target === "s3") return s.s3Bucket ? t.header.s3(s.s3Bucket) : t.header.s3NoBucket;
  const d = s.drive;
  if (!d.connected) return t.header.notConnected;
  if (!d.email || !d.quota) return t.header.driveNoEmail;
  const used = gb(d.quota.usage);
  return d.quota.limit === null
    ? t.header.driveUnlimited(d.email, used)
    : t.header.drive(d.email, used, gb(d.quota.limit));
}

/** Restore hint prefix of a Drive item: where to download it from (PLAN/10 §3.4). */
export const driveHintTitle = (file: string, folderPath: string): string => t.item.driveHint(file, folderPath);

/** Query the consent page returns to (`/dev/settings?drive=connected#backup`; `drive=error&error=<code>` on failure). */
export const DRIVE_RETURN_QUERY = "drive";
export const DRIVE_RETURN_VALUE = "connected";
export const DRIVE_ERROR_VALUE = "error";
/** Query keys Better Auth adds to the error URL; the card removes them after reading. */
export const LINK_ERROR_QUERY = ["error", "error_description"] as const;

/** True when the user returned from Google's consent page. */
export const returnedFromGoogle = (search: string): boolean =>
  new URLSearchParams(search).get(DRIVE_RETURN_QUERY) === DRIVE_RETURN_VALUE;

/** Names of unreadable settings for the key warning, comma separated. */
export const unreadableList = (keys: readonly string[]): string => keys.join(", ");

/** Message for a failed link-social callback (`?drive=error&error=<code>`); null when the URL holds no such failure. */
export function linkErrorOf(search: string): string | null {
  const p = new URLSearchParams(search);
  if (p.get(DRIVE_RETURN_QUERY) !== DRIVE_ERROR_VALUE) return null;
  const code = p.get("error") ?? "";
  const known = Object.hasOwn(t.connect.linkErrors, code);
  return t.connect.linkErrors[known ? (code as keyof typeof t.connect.linkErrors) : "generic"];
}

/** URL without the `?drive=…` marker (and Better Auth's error params), so a reload does not repeat the return. */
export function withoutReturnQuery(): string {
  const url = new URL(window.location.href);
  for (const key of [DRIVE_RETURN_QUERY, ...LINK_ERROR_QUERY]) url.searchParams.delete(key);
  return `${url.pathname}${url.search}${url.hash}`;
}
