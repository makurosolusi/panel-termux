// Starting core services from the panel removes their runit `down` file (PLAN/06 F8, §6.1).
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { openDb } from "@/server/db/client";
import { runMigrations } from "@/server/db/migrate";
import { auditLog, user } from "@/server/db/schema";
import type { MonitorService } from "@/server/monitor/monitor.service";
import { createPanelService } from "@/server/panel/panel.service";
import { createFakeSystem } from "@/server/system/system.fake";

const dir = mkdtempSync(join(tmpdir(), "panel-service-start-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("controlService start", () => {
  test("postgres start deletes `down`, then starts (audited); crond start keeps its down file", async () => {
    const db = openDb(dir);
    runMigrations(db);
    db.insert(user).values({ id: "a1", email: "admin@contoh.test", name: "Admin" }).run(); // test-only
    const home = join(dir, "home");
    const system = createFakeSystem({ home });
    const restarted: string[] = [];
    const monitor = { noteIntentionalRestart: ({ name }) => restarted.push(name), patch: () => {} } as Pick<
      MonitorService,
      "noteIntentionalRestart" | "patch"
    > as MonitorService;
    const panel = createPanelService({
      db,
      secret: "s".repeat(32), // test-only
      system,
      monitor,
      jobs: { active: () => null, isLocked: () => false },
      backup: { busy: () => false },
    });
    const down = (name: string) => join(home, "usr", "var", "service", name, "down");
    for (const name of ["postgres", "crond"]) {
      mkdirSync(join(down(name), ".."), { recursive: true });
      writeFileSync(down(name), "");
    }
    await system.runit.control("postgres", "stop");
    expect(await panel.controlService("a1", "postgres", "start")).toMatchObject({ name: "postgres", state: "run" });
    await panel.controlService("a1", "crond", "start");
    expect(["postgres", "crond"].map((n) => existsSync(down(n)))).toEqual([false, true]);
    expect(restarted).toEqual(["postgres", "crond"]);
    const audits = db.select().from(auditLog).where(eq(auditLog.action, "service.start")).all();
    expect(audits.map((a) => `${a.actorId}:${a.target}`)).toEqual(["a1:postgres", "a1:crond"]);
    // restart never touches the down file
    writeFileSync(down("postgres"), "");
    await panel.controlService("a1", "postgres", "restart");
    expect(existsSync(down("postgres"))).toBe(true);
    db.$client.close();
  });
});
