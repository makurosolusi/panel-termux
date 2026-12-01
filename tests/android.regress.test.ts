// Review regressions with the REAL cache on (cacheMs > 0): last-known state, permanent SDK, fingerprint reads.
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertChildProcessOk, childProcessStatus, LAST_GOOD_MS } from "@/server/android/restriction.service";
import { type Db, openDb } from "@/server/db/client";
import { runMigrations } from "@/server/db/migrate";
import { createFakeAndroid } from "@/server/system/android.fake";

const SDK = "ro.build.version.sdk";
const SETTING = "persist.sys.fflag.override.settings_enable_monitor_phantom_procs";
const FP = "ro.build.fingerprint";
const CACHE_MS = 10_000;

const dir = mkdtempSync(join(tmpdir(), "panel-android-regress-"));
const dbs: Db[] = [];
afterAll(() => {
  for (const db of dbs) db.$client.close();
  rmSync(dir, { recursive: true, force: true });
});
function ctx(props: Record<string, string>) {
  const db = openDb(mkdtempSync(join(dir, "db-")));
  runMigrations(db);
  dbs.push(db);
  const android = createFakeAndroid(props);
  Object.assign(android, { cacheMs: CACHE_MS }); // the real adapter's behaviour: cached answers, memory
  const reads: string[] = [];
  const real = android.getprop;
  android.getprop = async (name) => {
    reads.push(name);
    return real(name);
  };
  return { db, android, system: { android }, reads };
}
let now = Date.now();
let clock: ReturnType<typeof spyOn<DateConstructor, "now">> | null = null;
afterEach(() => clock?.mockRestore());
/** Moves the clock `ms` forward from the previous call (first call: from now). */
const at = (ms: number) => {
  clock ??= spyOn(Date, "now");
  now += ms;
  clock.mockReturnValue(now);
};

describe("transient read failure (cache on)", () => {
  test("keeps the last known state for LAST_GOOD_MS, then becomes unknown", async () => {
    now = Date.now();
    clock = null;
    const c = ctx({ [SDK]: "36", [SETTING]: "true" });
    at(0);
    expect((await childProcessStatus(c)).state).toBe("required");
    c.android.failing = true;
    at(CACHE_MS + 1);
    expect((await childProcessStatus(c)).state).toBe("required"); // a hiccup: no resolve, no new alert
    at(LAST_GOOD_MS - CACHE_MS - 10);
    expect((await childProcessStatus(c, { fresh: true })).state).toBe("required");
    at(20);
    expect((await childProcessStatus(c, { fresh: true })).state).toBe("unknown");
  });

  test("never read before: truly unknown", async () => {
    const c = ctx({});
    c.android.failing = true;
    expect((await childProcessStatus(c)).state).toBe("unknown");
  });

  test("a good read after the failure replaces the memory", async () => {
    const c = ctx({ [SDK]: "36", [SETTING]: "true" });
    await childProcessStatus(c);
    c.android.props[SETTING] = "false";
    expect((await childProcessStatus(c, { fresh: true })).state).toBe("ok");
    c.android.failing = true;
    expect((await childProcessStatus(c, { fresh: true })).state).toBe("ok");
  });
});

describe("what is read (cache on)", () => {
  test("the SDK is read once, however often the state is re-checked", async () => {
    const c = ctx({ [SDK]: "36", [SETTING]: "false" });
    for (let i = 0; i < 3; i++) await childProcessStatus(c, { fresh: true });
    expect(c.reads.filter((r) => r === SDK)).toHaveLength(1);
  });

  test("a failed SDK read is retried (only a good read is kept)", async () => {
    const c = ctx({ [SDK]: "x" });
    expect((await childProcessStatus(c, { fresh: true })).state).toBe("unknown");
    c.android.props[SDK] = "36";
    expect((await childProcessStatus(c, { fresh: true })).sdk).toBe(36);
  });

  test.each([
    ["SDK 32, setting off", "32", "true", 1],
    ["SDK 32, setting on", "32", "false", 0],
    ["SDK 36, setting off", "36", "true", 0],
    ["SDK 30", "30", "true", 0],
  ])("fingerprint reads: %s", async (_n, sdk, setting, want) => {
    const c = ctx({ [SDK]: sdk, [SETTING]: setting });
    await childProcessStatus(c, { fresh: true });
    expect(c.reads.filter((r) => r === FP)).toHaveLength(want);
  });
});

describe("guard re-reads fresh before refusing (cache on)", () => {
  test("a fixed phone is not refused by a cached `required`", async () => {
    const c = ctx({ [SDK]: "36", [SETTING]: "true" });
    expect((await childProcessStatus(c)).state).toBe("required");
    c.android.props[SETTING] = "false"; // the owner just turned it on; the cache still says required
    expect((await childProcessStatus(c)).state).toBe("required");
    await expect(assertChildProcessOk(c)).resolves.toBeUndefined();
  });

  test("still off: refused after the fresh read", async () => {
    const c = ctx({ [SDK]: "36", [SETTING]: "true" });
    await expect(assertChildProcessOk(c)).rejects.toMatchObject({ status: 409 });
  });
});
