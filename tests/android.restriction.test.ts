// Android "Disable child process restrictions": state matrix, fingerprint lapse, getprop timeout/failure.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childProcessStatus, confirmChildProcess } from "@/server/android/restriction.service";
import { type Db, openDb } from "@/server/db/client";
import { runMigrations } from "@/server/db/migrate";
import { user } from "@/server/db/schema";
import { ApiError } from "@/server/routes/http.error";
import { createFakeAndroid } from "@/server/system/android.fake";
import { createTermuxAndroid } from "@/server/system/android.termux";
import type { ChildProcessState } from "@/shared/android.types";

const SDK = "ro.build.version.sdk";
const SETTING = "persist.sys.fflag.override.settings_enable_monitor_phantom_procs";
const FP = "ro.build.fingerprint";

const dir = mkdtempSync(join(tmpdir(), "panel-android-"));
const dbs: Db[] = [];
afterAll(() => {
  for (const db of dbs) db.$client.close();
  rmSync(dir, { recursive: true, force: true });
});
function ctx(props: Record<string, string>) {
  const db = openDb(mkdtempSync(join(dir, "db-")));
  runMigrations(db);
  db.insert(user).values({ id: "u1", email: "u1@x.io", name: "u1", role: "super_admin" }).run(); // audit FK
  dbs.push(db);
  const android = createFakeAndroid(props);
  return { db, android, system: { android } };
}
const stateOf = async (props: Record<string, string>): Promise<ChildProcessState> =>
  (await childProcessStatus(ctx(props))).state;

describe("state matrix", () => {
  test.each<[string, Record<string, string>, ChildProcessState]>([
    ["SDK 30 → not_applicable (no property needed)", { [SDK]: "30", [SETTING]: "" }, "not_applicable"],
    ["SDK 36 + property false → ok", { [SDK]: "36", [SETTING]: "false" }, "ok"],
    ["SDK 31 + property false → ok", { [SDK]: "31", [SETTING]: "false" }, "ok"],
    ["SDK 36 + property true → required", { [SDK]: "36", [SETTING]: "true" }, "required"],
    ["SDK 36 + property empty → required", { [SDK]: "36", [SETTING]: "" }, "required"],
    ["SDK 34 + garbage → required", { [SDK]: "34", [SETTING]: "FALSE" }, "required"],
    ["unparsable SDK → unknown", { [SDK]: "abc" }, "unknown"],
    ["empty SDK → unknown", { [SDK]: "" }, "unknown"],
  ])("%s", async (_name, props, want) => {
    expect(await stateOf(props)).toBe(want);
  });

  test("getprop failure → unknown, never required", async () => {
    const c = ctx({});
    c.android.failing = true;
    expect(await childProcessStatus(c)).toEqual({ state: "unknown", sdk: null, confirmable: false });
  });

  test("the setting property failing on a restricted SDK → unknown", async () => {
    const c = ctx({});
    const real = c.android.getprop;
    c.android.getprop = async (name) => {
      if (name === SETTING) throw new Error("boom");
      return real(name);
    };
    expect((await childProcessStatus(c)).state).toBe("unknown");
  });

  test("confirmable only on SDK 31-33", async () => {
    expect((await childProcessStatus(ctx({ [SDK]: "33", [SETTING]: "" }))).confirmable).toBe(true);
    expect((await childProcessStatus(ctx({ [SDK]: "34", [SETTING]: "" }))).confirmable).toBe(false);
  });
});

describe("manual confirmation", () => {
  const props = { [SDK]: "32", [SETTING]: "", [FP]: "build/one" };

  test("SDK 31-33: confirm → confirmed; an OS update (new fingerprint) makes it lapse", async () => {
    const c = ctx(props);
    expect((await confirmChildProcess(c, "u1")).state).toBe("confirmed");
    expect((await childProcessStatus(c)).state).toBe("confirmed");
    c.android.props[FP] = "build/two";
    expect((await childProcessStatus(c)).state).toBe("required");
  });

  test("the property turning true wins over a stale confirmation", async () => {
    const c = ctx(props);
    await confirmChildProcess(c, "u1");
    c.android.props[SETTING] = "false";
    expect((await childProcessStatus(c)).state).toBe("ok");
  });

  test("SDK >= 34: refused, the property decides", async () => {
    const c = ctx({ ...props, [SDK]: "34" });
    await expect(confirmChildProcess(c, "u1")).rejects.toMatchObject({ status: 409, code: "not_confirmable" });
    expect((await childProcessStatus(c)).state).toBe("required");
  });

  test("not required (already ok) and unknown fingerprint are refused", async () => {
    await expect(confirmChildProcess(ctx({ ...props, [SETTING]: "false" }), "u1")).rejects.toBeInstanceOf(ApiError);
    const c = ctx({ ...props, [FP]: "" });
    await expect(confirmChildProcess(c, "u1")).rejects.toMatchObject({ code: "fingerprint_unknown" });
  });
});

describe("cache", () => {
  test("a cached answer is reused until `fresh`", async () => {
    const c = ctx({ [SDK]: "36", [SETTING]: "true" });
    Object.assign(c.android, { cacheMs: 60_000 });
    expect((await childProcessStatus(c)).state).toBe("required");
    c.android.props[SETTING] = "false";
    expect((await childProcessStatus(c)).state).toBe("required");
    expect((await childProcessStatus(c, { fresh: true })).state).toBe("ok");
    expect((await childProcessStatus(c)).state).toBe("ok");
  });
});

describe("termux getprop adapter", () => {
  const script = (name: string, body: string) => {
    const file = join(dir, name);
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
    return file;
  };

  test("trims the value", async () => {
    expect(await createTermuxAndroid(script("ok.sh", 'echo "v-$1"')).getprop("x")).toBe("v-x");
  });

  test("non-zero exit, missing binary and timeout all throw a SystemError naming the property", async () => {
    await expect(createTermuxAndroid(script("fail.sh", "exit 3")).getprop("x")).rejects.toThrow(/getprop x exited 3/);
    await expect(createTermuxAndroid(join(dir, "missing")).getprop("x")).rejects.toThrow(/getprop x/);
    await expect(createTermuxAndroid(script("hang.sh", "exec sleep 30")).getprop("x")).rejects.toThrow(/timed out/);
  }, 10_000);

  test("a hanging getprop makes the state unknown", async () => {
    const db = openDb(mkdtempSync(join(dir, "db-")));
    runMigrations(db);
    dbs.push(db);
    const android = createTermuxAndroid(script("hang2.sh", "exec sleep 30"));
    expect((await childProcessStatus({ db, system: { android } })).state).toBe("unknown");
  }, 10_000);
});
