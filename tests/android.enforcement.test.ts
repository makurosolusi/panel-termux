// Server-side enforcement through the real routes: create/adopt/first deploy refused while required, everything
// else allowed; unknown never blocks; only super admins read or confirm the state.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { HEALTH_TIMING } from "@/server/deploy/health.check";
import type { FakeAndroid } from "@/server/system/android.fake";
import type { ChildProcessStatus } from "@/shared/android.types";
import type { Integration, SiteDetail } from "@/shared/site.types";
import { fakeElf, GLIBC_LINKER } from "./deploy.fixture";
import { siteHarness } from "./site.harness";

const SETTING = "persist.sys.fflag.override.settings_enable_monitor_phantom_procs";
const CODE = "child_process_restrictions_required";

const h = siteHarness();
const { call, json, system, startJob, home } = h;
const root = () => h.root; // the cookie exists only after the harness's beforeAll
const savedTiming = { ...HEALTH_TIMING };
const realNet = { ...system.net };
beforeAll(() => {
  Object.assign(HEALTH_TIMING, { pollMs: 5, procsEveryMs: 40, settleMs: 10, probeTimeoutMs: 50 });
  system.net.isListening = async (p) => p === 3005 || realNet.isListening(p);
  system.net.httpStatus = async (p, ...rest) => (p === 3005 ? 200 : realNet.httpStatus(p, ...rest));
  writeFileSync(join(home, "sites", "makuro-solusi", "app"), fakeElf({ interp: GLIBC_LINKER }));
});
afterAll(() => Object.assign(HEALTH_TIMING, savedTiming));
const android = system.android as FakeAndroid;
const errorOf = async (res: Response) => ((await res.json()) as { error?: string }).error;
const required = () => {
  android.props[SETTING] = "true";
};
const reset = () => {
  android.failing = false;
  android.props["ro.build.version.sdk"] = "36";
  android.props[SETTING] = "false";
};
const create = (name: string, port: number) =>
  call("POST", "/sites", { name, hostname: `${name}.example.test`, port, database: false });

describe("while required", () => {
  test("create, adopt and the first deploy are refused with 409 and a fix in the message", async () => {
    reset();
    await call("POST", "/integration/verify"); // creates apps.json, so the deploy blocker is not "integration"
    await startJob("POST", "/sites", { name: "alpha", hostname: "alpha.example.test", port: 3101, database: false });
    required();
    const res = await create("beta", 3102);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: CODE, message: expect.stringContaining("Disable child process") });
    expect(
      await json(await call("POST", "/sites/adopt", { hostname: "solusi.contoh.test", app: "makuro-solusi" }), 409),
    ).toMatchObject({ error: CODE });
    // alpha has no binary and is not online: its first deploy is refused
    expect(await json(await call("POST", "/sites/alpha/uploads", { sizeBytes: 1 }), 409)).toMatchObject({
      error: CODE,
    });
    expect((await json<SiteDetail>(await call("GET", "/sites/alpha"))).deployBlocker).toBe("child_process");
  });

  test("restart, env edit, rollback, integration, redeploy and delete stay allowed", async () => {
    reset();
    const adopted = await json<SiteDetail>(
      await call("POST", "/sites/adopt", { hostname: "solusi.contoh.test", app: "makuro-solusi", name: "solusi" }),
      201,
    );
    required();
    expect((await startJob("POST", "/sites/solusi/restart")).status).toBe("succeeded");
    expect((await call("PUT", "/sites/solusi/env", { set: { A: "1" } })).status).not.toBe(409);
    expect(await errorOf(await call("POST", "/sites/solusi/rollback"))).toBe("no_previous");
    expect((await call("GET", "/integration")).status).toBe(200);
    // redeploy: a binary exists (or pm2 already runs it), so the upload starts
    writeFileSync(join(adopted.dir, "app"), "x");
    expect(await errorOf(await call("POST", "/sites/solusi/uploads", { sizeBytes: 1 }))).not.toBe(CODE);
    expect((await startJob("DELETE", "/sites/solusi")).status).toBe("succeeded");
  });

  test("the setup row is an error, with the sdk", async () => {
    required();
    const i = await json<Integration>(await call("POST", "/integration/verify"));
    expect(i.checks?.find((c) => c.key === "child_process_restrictions")).toMatchObject({
      state: "error",
      params: { sdk: 36 },
    });
    expect(i.ready).toBe(true); // the row is mandatory in the UI, but never changes pm2 readiness
  });
});

describe("states that never block", () => {
  test.each([
    ["ok", "site-ok", 3111, () => reset()],
    ["unknown (getprop fails)", "site-unknown", 3112, () => Object.assign(android, { failing: true })],
    [
      "not_applicable (SDK 30)",
      "site-na",
      3113,
      () => Object.assign(android.props, { "ro.build.version.sdk": "30", [SETTING]: "" }),
    ],
  ] as const)("%s", async (_n, name, port, arrange) => {
    reset();
    arrange();
    const res = await create(name, port);
    expect(await errorOf(res.clone())).not.toBe(CODE);
    expect(res.status).toBe(202);
    await h.waitJob(((await res.json()) as { jobId: string }).jobId);
    reset();
  });

  test("unknown shows a warning row, not an error", async () => {
    reset();
    android.failing = true;
    const i = await json<Integration>(await call("POST", "/integration/verify"));
    expect(i.checks?.find((c) => c.key === "child_process_restrictions")?.state).toBe("warning");
    reset();
  });

  test("SDK < 31 has no row at all", async () => {
    reset();
    android.props["ro.build.version.sdk"] = "30";
    const i = await json<Integration>(await call("POST", "/integration/verify"));
    expect(i.checks?.some((c) => c.key === "child_process_restrictions")).toBe(false);
    reset();
  });
});

describe("status + confirm endpoints", () => {
  const url = "/android/child-process";

  test("only super admins: 401 anon, 403 user and admin", async () => {
    for (const [method, path] of [
      ["GET", url],
      ["POST", `${url}/check`],
      ["POST", `${url}/confirm`],
    ] as const) {
      expect((await call(method, path, undefined, "", "dev")).status).toBe(401);
      expect((await call(method, path, undefined, h.userCookie, "dev")).status).toBe(403);
      expect((await call(method, path, undefined, h.admin, "dev")).status).toBe(403);
    }
  });

  test("super admin reads, re-checks and confirms (Android 12-13 only); a new build lapses it", async () => {
    reset();
    expect(await json<ChildProcessStatus>(await call("GET", url, undefined, root(), "dev"))).toEqual({
      state: "ok",
      sdk: 36,
      confirmable: false,
    });
    required();
    expect((await json<ChildProcessStatus>(await call("POST", `${url}/check`, undefined, root(), "dev"))).state).toBe(
      "required",
    );
    expect(await json(await call("POST", `${url}/confirm`, undefined, root(), "dev"), 409)).toMatchObject({
      error: "not_confirmable",
    });
    android.props["ro.build.version.sdk"] = "33";
    expect((await json<ChildProcessStatus>(await call("POST", `${url}/confirm`, undefined, root(), "dev"))).state).toBe(
      "confirmed",
    );
    const made = await create("delta", 3120); // confirmed does not block
    expect(made.status).toBe(202);
    await h.waitJob(((await made.json()) as { jobId: string }).jobId);
    android.props["ro.build.fingerprint"] = "another/build";
    expect((await json<ChildProcessStatus>(await call("GET", url, undefined, root(), "dev"))).state).toBe("required");
    expect((await create("eps", 3121)).status).toBe(409);
    reset();
    android.props["ro.build.fingerprint"] = "fake/panel/fake:16/BP1A/1:user/release-keys";
  });
});

describe("review regressions", () => {
  test("a stale cached Setup row never refuses a first deploy once the phone is fixed", async () => {
    reset();
    await call("POST", "/integration/verify"); // apps.json exists, so no other row fails
    await startJob("POST", "/sites", { name: "zeta", hostname: "zeta.example.test", port: 3140, database: false });
    required();
    const cached = await json<Integration>(await call("POST", "/integration/verify")); // caches the error row
    expect(cached.checks?.find((c) => c.key === "child_process_restrictions")?.state).toBe("error");
    reset(); // the owner turned it on; the integration cache (30 s) still holds the error row
    const res = await call("POST", "/sites/zeta/uploads", { sizeBytes: 1 });
    expect(await errorOf(res.clone())).not.toBe("integration_required");
    expect(res.status).toBe(201);
  });

  test("a fixed phone creates a site even when the guard's cache said required (real cache on)", async () => {
    reset();
    Object.assign(android, { cacheMs: 60_000 });
    try {
      required();
      expect(
        (await json<ChildProcessStatus>(await call("POST", "/android/child-process/check", undefined, root(), "dev")))
          .state,
      ).toBe("required");
      reset();
      const res = await create("eta", 3141);
      expect(await errorOf(res.clone())).not.toBe(CODE);
      expect(res.status).toBe(202);
      await h.waitJob(((await res.json()) as { jobId: string }).jobId);
    } finally {
      Object.assign(android, { cacheMs: 0 });
    }
  });

  test("backup and login stay allowed while required; admins read the shared state, users cannot", async () => {
    required();
    expect(await errorOf(await call("POST", "/backups/run"))).not.toBe(CODE);
    expect((await call("GET", "me", undefined, h.admin, "")).status).toBe(200);
    expect(
      (await json<ChildProcessStatus>(await call("GET", "/android/child-process", undefined, h.admin))).state,
    ).toBe("required");
    expect((await call("GET", "/android/child-process", undefined, h.userCookie)).status).toBe(403);
    expect((await call("GET", "/android/child-process", undefined, "")).status).toBe(401);
    reset();
  });
});
