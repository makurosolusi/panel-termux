// Setup card follow-ups in the UI: the "Check again" count matches "Fix all (n)" (QA fix-07 MAJOR-N1), the supervisor
// row says what to do.
import { describe, expect, test } from "bun:test";
import type { Integration, IntegrationCheck } from "@/shared/site.types";
import { applicableFixes, checkText, remainingProblems, visibleChecks } from "@/web/site/site.adopt";

// test-only fixtures
const check = (
  key: IntegrationCheck["key"],
  state: IntegrationCheck["state"],
  params: IntegrationCheck["params"] = {},
): IntegrationCheck => ({ key, state, params, detail: null });
const integration = (over: Partial<Integration>) =>
  ({ issues: [], checks: [], lastFixes: [], ...over }) as unknown as Integration;

describe("'Check again' count matches 'Fix all (n)' (MAJOR-N1)", () => {
  const fixes = [{ key: "apps_json_rebuild" as const, checks: ["apps_json" as const], available: true as const }];
  test("a warning with a fix counts, an optional warning without one doesn't", () => {
    const i = integration({
      checks: [check("apps_json", "warning"), check("cloudflare_token", "warning")],
      fixes,
    });
    expect(applicableFixes(i)).toHaveLength(1);
    expect(remainingProblems(i)).toBe(1);
  });

  test("after the fixes the same source says nothing is left", () => {
    const i = integration({ checks: [check("sites_dir", "ok"), check("apps_json", "ok")], fixes: [] });
    expect(remainingProblems(i)).toBe(0);
  });

  test("an error without a fix still counts", () => {
    expect(remainingProblems(integration({ checks: [check("tunnel", "error")], fixes: [] }))).toBe(1);
  });

  test("entries without a binary hide behind a broken apps.json: one row per problem", () => {
    const i = integration({
      checks: [check("apps_json", "error", { reason: "invalid" }), check("apps_entries_runnable", "warning")],
      fixes: [],
    });
    expect(visibleChecks(i).map((c) => c.key)).toEqual(["apps_json"]);
  });
});

describe("supervisor row", () => {
  const text = (reason: string) => checkText(check("supervisor", "error", { reason }));
  test("each reason names its fix command in Termux", () => {
    expect(text("tools_missing")).toContain("`pkg install util-linux`");
    expect(text("tools_missing")).toContain("`pkg install util-linux`");
    expect(text("no_runsvdir")).toContain("Reboot the phone");
    expect(checkText(check("supervisor", "ok"))).toBe("The site supervisor (runit) is running");
  });
});
