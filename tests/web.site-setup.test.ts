// Setup card with in-UI fixes (PLAN/06 §4): rows, fix buttons, dialog copy, diff, apply run, undo text.
import { afterAll, afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { FixAvailability, FixBackup, FixPreview } from "@/shared/fix.types";
import type { Integration, IntegrationCheck, IntegrationCheckKey } from "@/shared/site.types";
import { tSite } from "@/web/i18n/en.site";
import { joinNames } from "@/web/i18n/en.site.setup";
import { ApiError } from "@/web/shared/api.client";
import { toast } from "@/web/shared/toast.lazy";
import { fixDialogTitle } from "@/web/site/fix.dialog";
import { diffLines } from "@/web/site/fix.diff";
import { undoDescription, undoForce } from "@/web/site/setup.undo";
import {
  applicableFixes,
  checkText,
  fixSummary,
  previewTitle,
  rowBlocked,
  rowFix,
  setupNeeded,
  visibleChecks,
} from "@/web/site/site.adopt";
import { applyFixes, fixErrorMessage, fixExpect, toastFixRun, toastSiteError } from "@/web/site/site.api";

const t = tSite.setup;

// test-only fixtures
const chk = (key: IntegrationCheckKey, state: IntegrationCheck["state"] = "ok", params = {}): IntegrationCheck => ({
  key,
  state,
  params,
  detail: null,
});
const integration = (checks: IntegrationCheck[], fixes?: FixAvailability[], over: Partial<Integration> = {}) =>
  ({
    ready: false,
    checks,
    fixes,
    lastFixes: [],
    appsJsonExists: true,
    tunnelId: "t",
    cloudflareTokenSet: true,
    issues: ["x"],
    ...over,
  }) as Integration;
const REBUILD: FixAvailability = { key: "apps_json_rebuild", checks: ["apps_json"], available: true };
const CREATE: FixAvailability = { key: "sites_dir_create", checks: ["sites_dir"], available: true };
const preview = (over: Partial<FixPreview> = {}): FixPreview => ({
  key: "apps_json_rebuild",
  files: [{ file: "apps_json", path: "/s/apps.json", sha: "abc", changes: [] }],
  effects: { addApps: [], fromBackup: false, dir: null },
  ...over,
});
const backup = (over: Partial<FixBackup> = {}): FixBackup => ({
  id: "apps_json.20261127-101500-0123abcd",
  file: "apps_json",
  at: "2026-11-27T10:15:00Z",
  changedSince: false,
  affectedSites: [],
  ...over,
});

const realFetch = globalThis.fetch;
const success = spyOn(toast, "success").mockImplementation(() => 1);
const warning = spyOn(toast, "warning").mockImplementation(() => 1);
const error = spyOn(toast, "error").mockImplementation(() => 1);
afterAll(() => {
  for (const s of [success, warning, error]) s.mockRestore();
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const s of [success, warning, error]) s.mockClear();
});

describe("checklist rows", () => {
  test("Fix per row and 'Fix all (2)' in checklist order", () => {
    const i = integration([chk("sites_dir", "error"), chk("tunnel")], [CREATE, REBUILD]);
    expect(applicableFixes(i)).toEqual(["sites_dir_create"]); // apps_json hides behind the missing folder
    const j = integration([chk("sites_dir"), chk("apps_json", "error", { reason: "invalid" })], [CREATE, REBUILD]);
    expect(applicableFixes(j)).toEqual(["apps_json_rebuild"]);
    expect(rowFix(j, chk("apps_json", "error"))).toBe("apps_json_rebuild");
    expect(rowFix(j, chk("sites_dir"))).toBeNull();
    expect(t.fixAll(2)).toBe("Fix all (2)");
  });

  test("the panel can't create the folder → plain reason, no button", () => {
    const i = integration(
      [chk("sites_dir", "error")],
      [{ ...CREATE, available: false, reason: "sites_dir_outside_home" }],
    );
    expect(applicableFixes(i)).toEqual([]);
    expect(rowBlocked(i, chk("sites_dir", "error"))).toBe("sites_dir_outside_home");
    expect(t.unfixable.sites_dir_outside_home).toContain("outside the Termux home folder");
  });

  test("one root cause = one row: no folder hides apps.json, a broken apps.json hides its entries", () => {
    const noDir = integration([chk("sites_dir", "error"), chk("apps_json", "error"), chk("supervisor")]);
    expect(
      visibleChecks(noDir)
        .filter((c) => c.state !== "ok")
        .map((c) => c.key),
    ).toEqual(["sites_dir"]);
    const broken = integration([chk("sites_dir"), chk("apps_json", "error"), chk("apps_entries_runnable", "warning")]);
    expect(
      visibleChecks(broken)
        .filter((c) => c.state !== "ok")
        .map((c) => c.key),
    ).toEqual(["apps_json"]);
  });

  test("Setup stays open while the supervisor fails and collapses when everything is ok", () => {
    const bad = integration([chk("supervisor", "error", { reason: "no_runsvdir" })]);
    expect(setupNeeded(bad)).toBe(true);
    expect(checkText(chk("supervisor", "error", { reason: "no_runsvdir" }))).toContain("Reboot the phone");
    expect(setupNeeded(integration([chk("supervisor")], [], { ready: true, issues: [] }))).toBe(false);
  });

  test("a broken apps.json row says Fix, not ssh; the invalid-key case is named in the row text", () => {
    const text = checkText(chk("apps_json", "error", { reason: "invalid" }));
    expect(text).toContain("Press Fix");
    expect(text).toContain("key the panel doesn't know");
    expect(text).not.toMatch(/ssh/i);
  });
});

describe("fix dialog", () => {
  test("title: the fix's own question, or 'Fix n items at once?'", () => {
    expect(fixDialogTitle(["apps_json_rebuild"])).toBe("Rebuild apps.json?");
    expect(fixDialogTitle(["sites_dir_create", "apps_json_rebuild"])).toBe("Fix 2 items at once?");
  });

  test("summary: folder line, rebuild from the last good copy or from the site list", () => {
    expect(
      fixSummary(preview({ key: "sites_dir_create", files: [], effects: { ...preview().effects, dir: "~/s" } })),
    ).toEqual(["The panel creates the folder `~/s` for your sites, along with `apps.json`."]);
    expect(fixSummary(preview({ effects: { addApps: [], fromBackup: true, dir: null } }))[0]).toContain(
      "apps.json.bak",
    );
    expect(previewTitle(preview())).toBe("Rebuild apps.json?");
  });

  test("diff lines: file order, added lines numbered after their anchor, removal first", () => {
    const lines = diffLines([
      { kind: "add", afterLine: 10, lines: ["{", "}"] },
      { kind: "remove", line: 4, text: '"old"' },
    ]);
    expect(lines).toEqual([
      { sign: "-", line: 4, text: '"old"' },
      { sign: "+", line: 11, text: "{" },
      { sign: "+", line: 12, text: "}" },
    ]);
  });

  test("apply expects path → sha of the preview", () =>
    expect(fixExpect(preview())).toEqual({ "/s/apps.json": "abc" }));
});

describe("apply run", () => {
  /** Fetch stub answering each call with the next [status, body]; records "METHOD url body". */
  const stub = (answers: [number, unknown][]) => {
    const calls: string[] = [];
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push(`${init?.method} ${String(url)} ${init?.body ?? ""}`);
      const [status, body] = answers.shift() ?? [500, {}];
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    return calls;
  };
  const ok = { key: "sites_dir_create", outcome: "applied", integration: integration([]) };

  test("fixes run one by one with their expect; success toast counts them", async () => {
    const calls = stub([
      [200, ok],
      [200, { ...ok, key: "apps_json_rebuild" }],
    ]);
    const run = await applyFixes([preview({ key: "sites_dir_create" }), preview({ files: [] })]);
    expect(run).toMatchObject({ done: 2, error: null });
    expect(calls).toEqual([
      'POST /api/panel/integration/fixes/sites_dir_create {"expect":{"/s/apps.json":"abc"}}',
      'POST /api/panel/integration/fixes/apps_json_rebuild {"expect":{}}',
    ]);
    toastFixRun(run);
    expect(success).toHaveBeenCalledWith("2 items fixed. The checks ran again.");
  });

  test("stops at the first failure; the error reads from the fix copy", async () => {
    const calls = stub([[409, { error: "changed", message: "x" }]]);
    const run = await applyFixes([preview(), preview({ key: "sites_dir_create" })]);
    expect(run.done).toBe(0);
    expect(calls).toHaveLength(1);
    toastFixRun(run);
    const toastEl = error.mock.calls[0]?.[0] as unknown as { props: { children: string } };
    expect(toastEl.props.children).toBe(t.errors.changed);
    expect(success).not.toHaveBeenCalled();
    expect(warning).not.toHaveBeenCalled();
  });

  test("422 not_fixable names the server's reason; an unknown reason falls back to the generic copy", async () => {
    stub([[422, { error: "not_fixable", message: "x", reason: "sites_dir_outside_home" }]]);
    const run = await applyFixes([preview()]);
    expect(fixErrorMessage(run.error)).toBe(`${t.unfixable.sites_dir_outside_home} ${t.unfixableElsewhere}`);
    expect(fixErrorMessage(new ApiError("client", 422, "not_fixable", null, undefined, "from_the_future"))).toBe(
      t.errors.not_fixable,
    );
  });

  test("a refused site action toasts the reason's own text with a fix and no Start button", () => {
    for (const reason of ["unsupervised", "pm2_present", "foreign_service", "tools_missing"] as const) {
      error.mockClear();
      toastSiteError(new ApiError("client", 409, reason, null));
      const el = error.mock.calls[0]?.[0] as unknown as { props: { children: string } };
      const opts = error.mock.calls[0]?.[1] as { action?: unknown } | undefined;
      expect(el.props.children).toBe(t.refused[reason]);
      expect(opts?.action).toBeUndefined();
      expect(t.refused[reason]).not.toContain("sv up");
    }
  });
});

describe("undo", () => {
  test("undo names the managed sites that can't start after a reboot; a later edit adds the warning", () => {
    expect(undoDescription(backup({ affectedSites: ["blog", "shop"] }))).toBe(
      "`apps.json` goes back to its old, broken content, so blog and shop can't start again after the phone restarts. Nothing stops right now.",
    );
    expect(undoDescription(backup())).toBe(t.undoBody.apps_json);
    expect(undoDescription(backup({ changedSince: true }))).toBe(`${t.undoBody.apps_json} ${t.undoChanged}`);
  });

  test("joinNames", () => {
    expect(joinNames([])).toBe("");
    expect(joinNames(["a"])).toBe("a");
    expect(joinNames(["a", "b", "c"])).toBe("a, b, and c");
  });

  test("undo forces once a 409 changed_since was seen, even while the cached check still says false", () => {
    expect(undoForce(backup(), false)).toBe(false);
    expect(undoForce(backup(), true)).toBe(true);
    expect(undoForce(backup({ changedSince: true }), false)).toBe(true);
  });
});
