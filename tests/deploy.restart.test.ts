// restartApp and the codes of refused changes: always loaded from apps.json with a new process, or a coded error.
import { afterAll, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@/server/db/client";
import { runMigrations } from "@/server/db/migrate";
import { appsCall, restartApp } from "@/server/deploy/deploy.restart";
import type { SiteRow } from "@/server/deploy/deploy.steps";
import { StepError } from "@/server/sites/job.step";
import type { SiteCtx } from "@/server/sites/site.checks";
import { type AppsAdapter, SiteRefusedError, type SystemAdapters, SystemError } from "@/server/system/system.types";
import type { App } from "@/shared/panel.types";

const dir = mkdtempSync(join(tmpdir(), "panel-restart-"));
const db = openDb(dir);
runMigrations(db);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// test-only: an apps stub that knows `known` apps; load answers `loads`.
function ctxWith(known: string[], loads: App | null) {
  const apps = {
    list: mock(async () => known.map((name) => ({ name }) as App)),
    load: mock(async () => loads),
    control: mock(async () => ({ name: "x" }) as App),
    remove: mock(async () => true),
  };
  const system = {
    home: dir,
    apps: apps as unknown as AppsAdapter,
    cloudflared: { configPath: join(dir, "c.yml") },
  } as unknown as SystemAdapters;
  return { ctx: { db, secret: "s", system } as SiteCtx, apps };
}
const row = (over: Partial<SiteRow>) => ({ name: "shop", app: "shop", managed: false, ...over }) as SiteRow;

describe("restartApp", () => {
  test.each([
    [[], "app_started"],
    [["shop"], "app_restarted"],
  ] as const)("known %p → loaded fresh from its entry, %s", async (known, code) => {
    for (const managed of [true, false]) {
      const { ctx, apps } = ctxWith([...known], { name: "shop" } as App);
      expect(await restartApp(ctx, row({ managed }))).toEqual({ code, params: { name: "shop" } });
      expect(apps.load).toHaveBeenCalledWith("shop", true);
      expect(apps.control).not.toHaveBeenCalled();
      expect(apps.remove).not.toHaveBeenCalled();
    }
  });

  test("entry gone from apps.json → app_not_loaded", async () => {
    const err = await restartApp(ctxWith(["shop"], null).ctx, row({})).catch((e) => e);
    expect(err).toBeInstanceOf(StepError);
    expect(err).toMatchObject({ code: "app_not_loaded", params: { name: "shop" } });
  });
});

describe("appsCall", () => {
  const codeOf = (e: Error) => appsCall(() => Promise.reject(e)).catch((x) => x);

  test.each(["unsupervised", "pm2_present", "foreign_service", "tools_missing"] as const)(
    "refused: %s is the code",
    async (reason) => {
      expect(await codeOf(new SiteRefusedError(reason, "site-shop"))).toMatchObject({
        code: reason,
        params: { service: "site-shop" },
      });
    },
  );

  test("another system error → app_failed; anything else is rethrown", async () => {
    expect(await codeOf(new SystemError("sv failed"))).toMatchObject({ code: "app_failed", detail: "sv failed" });
    const bug = new TypeError("bug");
    expect(await codeOf(bug)).toBe(bug);
  });
});
