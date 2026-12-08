// Typed refusals of a site change (SiteRefusedReason): one clear fix per reason, in both locales.
import { describe, expect, test } from "bun:test";
import type { SiteRefusedReason } from "@/shared/site.types";
import { tSite } from "@/web/i18n/en.site";
import idPack from "@/web/i18n/id.pack";

const t = tSite.setup;
const idRefused = idPack["site.setup"].refused;
const reasons: SiteRefusedReason[] = ["unsupervised", "pm2_present", "foreign_service", "tools_missing"];

describe("typed refusals", () => {
  test("every reason has an English and an Indonesian text; the API toast uses the same text", () => {
    for (const r of reasons) {
      expect(t.refused[r].length).toBeGreaterThan(20);
      expect(idRefused[r].length).toBeGreaterThan(20);
      expect(idRefused[r]).not.toBe(t.refused[r]);
      expect(tSite.errorCodes[r as keyof typeof tSite.errorCodes]).toBe(t.refused[r]);
    }
  });

  test("each text names its fix; none still says Start pm2", () => {
    expect(t.refused.pm2_present).toContain("`panel service stop pm2`");
    expect(idRefused.pm2_present).toContain("`panel service stop pm2`");
    expect(t.refused.tools_missing).toContain("`pkg install util-linux`");
    expect(t.refused.foreign_service).toContain("Rename the site");
    expect(idRefused.foreign_service).toContain("Ganti nama situs");
    for (const r of reasons) expect(t.refused[r]).not.toMatch(/start pm2/i);
  });
});
