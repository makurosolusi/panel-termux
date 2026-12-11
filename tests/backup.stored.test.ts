import { describe, expect, test } from "bun:test";
import { type DriveUsage, driveForecast, driveUsage } from "@/server/backup/backup.stored";
import type { backupRun } from "@/server/db/schema";

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const DAY = 86_400_000;
const NOW = new Date("2026-12-11T12:00:00Z"); // test-only fixed clock

describe("driveForecast", () => {
  const usage = (o: Partial<DriveUsage> = {}): DriveUsage => ({
    panelBytes: 50 * MB,
    perDayBytes: 7 * MB,
    olderBytes: 0,
    ...o,
  });

  test("fits: days is null, steady = per day x retention", () => {
    const f = driveForecast(usage(), { limit: 15 * GB, usage: 2 * GB }, 14);
    expect(f).toEqual({ steadyBytes: 98 * MB, daysToGuard: null, warn: false });
  });

  test("crosses the guard: returns the days to reach it", () => {
    // headroom = 0.9 * 100 MB - 80 MB = 10 MB; grow = 98 - 50 = 48 MB > headroom; 10 MB / 7 MB per day -> 2 days
    const f = driveForecast(usage(), { limit: 100 * MB, usage: 80 * MB }, 14);
    expect(f?.daysToGuard).toBe(2);
    expect(f?.warn).toBe(true);
  });

  test("already past the guard: 0 days", () => {
    expect(driveForecast(usage(), { limit: 100 * MB, usage: 95 * MB }, 14)?.daysToGuard).toBe(0);
  });

  test("warns above 70% usage even when the backups fit", () => {
    const f = driveForecast(usage(), { limit: 100 * GB, usage: 71 * GB }, 14);
    expect(f?.daysToGuard).toBeNull();
    expect(f?.warn).toBe(true);
    expect(driveForecast(usage(), { limit: 100 * GB, usage: 69 * GB }, 14)?.warn).toBe(false);
  });

  test("a crossing 30 or more days away does not warn", () => {
    // headroom 90 - 50 = 40 MB, grow 48 MB, 40 / 1 MB per day = 40 days
    const f = driveForecast(
      usage({ perDayBytes: 1 * MB, olderBytes: 0, panelBytes: 0 }),
      { limit: 100 * MB, usage: 50 * MB },
      48,
    );
    expect(f?.daysToGuard).toBe(40);
    expect(f?.warn).toBe(false);
  });

  test("null without a limit or without Drive history", () => {
    expect(driveForecast(usage(), { limit: null, usage: 2 * GB }, 14)).toBeNull();
    expect(driveForecast(null, { limit: 15 * GB, usage: 2 * GB }, 14)).toBeNull();
  });
});

describe("driveUsage", () => {
  const run = (target: string, daysAgo: number, sizes: number[], pruned = false) =>
    ({
      target,
      startedAt: new Date(NOW.getTime() - daysAgo * DAY),
      items: sizes.map((sizeBytes) => ({ ok: true, pruned, sizeBytes })),
    }) as unknown as typeof backupRun.$inferSelect;

  test("null when no run went to Drive", () => {
    expect(driveUsage([run("s3", 1, [10])], NOW, 14)).toBeNull();
  });

  test("live bytes, daily rate over the last 7 days, bytes past the retention cutoff", () => {
    const u = driveUsage(
      [
        run("gdrive", 20, [1000]),
        run("gdrive", 4, [700]),
        run("gdrive", 2, [700]),
        run("gdrive", 1, [700], true),
        run("s3", 1, [9999]),
      ],
      NOW,
      14,
    );
    expect(u?.panelBytes).toBe(2400); // the pruned run is not live
    expect(u?.olderBytes).toBe(1000); // only the 20-day-old run is past the 14-day cutoff
    expect(u?.perDayBytes).toBe(2100 / 4); // 3 runs in 7 days, the first 4 days ago
  });

  test("a single fresh run still gives a rate of at least 1 byte a day", () => {
    expect(driveUsage([run("gdrive", 0, [700])], NOW, 14)?.perDayBytes).toBe(700);
    expect(driveUsage([run("gdrive", 0, [])], NOW, 14)?.perDayBytes).toBe(1);
  });
});
