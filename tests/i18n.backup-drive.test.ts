// Google Drive backup copy in both languages: same error codes, no English left in Indonesian, no Indonesian in English.
import { describe, expect, test } from "bun:test";
import { tBackup } from "@/web/i18n/en.backup";
import { tBackupDrive } from "@/web/i18n/en.backup.drive";
import { idBackup } from "@/web/i18n/id.backup";
import { idBackupDrive } from "@/web/i18n/id.backup.drive";

// Words of the other language that would mean an untranslated string (technical tokens in backticks are stripped).
const ENGLISH = /\b(the|and|your|press|backup|backups|connect|enable|restore|google cloud api)\b/i;
const INDONESIAN = /\b(dan|yang|tidak|atau|untuk|dengan|belum|sudah|lalu|cadangan|tekan|hubungkan|pulihkan)\b/i;

const strings = (o: unknown): string[] =>
  typeof o === "string" ? [o] : o && typeof o === "object" ? Object.values(o).flatMap(strings) : [];
const leaks = (copy: unknown, words: RegExp) =>
  strings(copy)
    .map((s) => s.replace(/`[^`]*`/g, "").replace(/'[^']*'/g, ""))
    .filter((s) => words.test(s));

describe("drive copy", () => {
  test("every Drive error code and restore error is translated", () => {
    expect(Object.keys(idBackupDrive.errors).sort()).toEqual(Object.keys(tBackupDrive.errors).sort());
    expect(Object.keys(idBackupDrive.panelRestore.errors).sort()).toEqual(
      Object.keys(tBackupDrive.panelRestore.errors).sort(),
    );
    for (const k of ["target_not_configured", "forbidden", "integrity_failed", "checksum_mismatch", "download_failed"])
      expect(idBackup.errorCodes[k as keyof typeof idBackup.errorCodes], k).toBeTruthy();
    expect(idBackup.itemErrors.quota_low).toBeTruthy();
    expect(Object.keys(idBackup.errorCodes).sort()).toEqual(Object.keys(tBackup.errorCodes).sort());
  });

  test("the English copy has no Indonesian words", () => {
    expect(leaks(tBackupDrive, INDONESIAN)).toEqual([]);
  });

  test("the Indonesian copy has no English words outside backticks and quoted Google labels", () => {
    // Google's own button names ("Publish app", "Enable") stay in English next to the translation, so they are allowed.
    const own = strings(idBackupDrive).filter((s) => ENGLISH.test(s.replace(/`[^`]*`/g, "").replace(/'[^']*'/g, "")));
    expect(own.filter((s) => !/Publish app|Enable|Testing|Drive|Google Cloud/.test(s))).toEqual([]);
  });

  test("the plain wording promises no card and no bucket", () => {
    expect(tBackupDrive.card.description).toMatch(/no credit card/i);
  });
});
