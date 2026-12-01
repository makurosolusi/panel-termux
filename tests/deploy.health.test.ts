import { describe, expect, test } from "bun:test";
import { baselineOf, type HealthTarget, passes, waitHealthy } from "@/server/deploy/health.check";
import { StepError } from "@/server/sites/job.step";
import type { AppProc, AppsAdapter, NetAdapter } from "@/server/system/system.types";
import { FAST_TIMING } from "./deploy.fixture";

/** One app whose fields the test changes between reads; `jlists` counts reads. */
function fakeApps(init: Partial<AppProc>) {
  const proc = { name: "shop", status: "online", pid: 4242, restarts: 0, ...init } as AppProc;
  let jlists = 0;
  const onRead: ((n: number) => void)[] = [];
  const apps = {
    procs: async () => {
      jlists++;
      for (const f of onRead) f(jlists);
      return [proc];
    },
  } as unknown as AppsAdapter;
  return { apps, proc, onRead, jlists: () => jlists };
}
/** Port answering `codes` in turn (last one repeats); `hosts` records the Host header sent. */
function fakeNet(codes: (number | null)[], listening = true) {
  const hosts: (string | undefined)[] = [];
  let i = 0;
  const net: NetAdapter = {
    isListening: async () => listening,
    httpStatus: async (_port, _path, _t, host) => {
      hosts.push(host);
      return codes[Math.min(i++, codes.length - 1)] ?? null;
    },
  };
  return { net, hosts };
}
const target = (o: Partial<HealthTarget> = {}): HealthTarget => ({
  app: "shop",
  port: 3100,
  path: "/api/health",
  expect: "lt500",
  timeoutMs: 200,
  host: "shop.example.test",
  ...o,
});
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof StepError) return { code: e.code, params: e.params };
    throw e;
  }
  throw new Error("expected a StepError");
};

describe("expect rules", () => {
  test.each([
    [200, "lt500", true],
    [404, "lt500", true],
    [502, "lt500", false],
    [null, "lt500", false],
    [302, "2xx3xx", true],
    [404, "2xx3xx", false],
    [199, "2xx3xx", false],
  ] as const)("%p with %s → %p", (code, expect_, ok) => expect(passes(code, expect_)).toBe(ok));
});

describe("waitHealthy", () => {
  test("healthy: two passing probes + same pid twice, Host header sent", async () => {
    const { apps } = fakeApps({});
    const { net, hosts } = fakeNet([200]);
    const out = await waitHealthy({ apps, net }, target(), { pid: 4242, restarts: 0 }, FAST_TIMING);
    expect(out).toMatchObject({ code: "healthy", params: { status: 200, path: "/api/health" } });
    expect(hosts.every((h) => h === "shop.example.test")).toBe(true);
  });

  test("baseline without pid takes the first valid one", async () => {
    const { apps } = fakeApps({ pid: 77 });
    const out = await waitHealthy({ apps, net: fakeNet([200]).net }, target(), { pid: null, restarts: 0 }, FAST_TIMING);
    expect(out.code).toBe("healthy");
  });

  test("online without pid while something answers → app_no_pid, never healthy", async () => {
    const { apps } = fakeApps({ pid: null });
    const r = await fails(waitHealthy({ apps, net: fakeNet([200]).net }, target(), null, FAST_TIMING));
    expect(r).toEqual({ code: "app_no_pid", params: { name: "shop" } });
  });

  test("port refused until the deadline → health_timeout last=refused", async () => {
    const { apps } = fakeApps({});
    const r = await fails(waitHealthy({ apps, net: fakeNet([200], false).net }, target(), null, FAST_TIMING));
    expect(r).toMatchObject({ code: "health_timeout", params: { last: "refused", path: "/api/health" } });
  });

  test("answers 502 → health_timeout with the last status", async () => {
    const { apps } = fakeApps({});
    const r = await fails(waitHealthy({ apps, net: fakeNet([502]).net }, target(), null, FAST_TIMING));
    expect(r).toMatchObject({ code: "health_timeout", params: { last: 502 } });
  });

  test("no answer → last=no_answer; 404 fails 2xx3xx", async () => {
    const { apps } = fakeApps({});
    expect(await fails(waitHealthy({ apps, net: fakeNet([null]).net }, target(), null, FAST_TIMING))).toMatchObject({
      params: { last: "no_answer" },
    });
    const r = await fails(
      waitHealthy({ apps, net: fakeNet([404]).net }, target({ expect: "2xx3xx" }), null, FAST_TIMING),
    );
    expect(r).toMatchObject({ code: "health_timeout", params: { last: 404 } });
  });

  test("the app crashed during the settle window → app_unstable", async () => {
    const f = fakeApps({});
    f.onRead.push((n) => {
      if (n >= 2) f.proc.restarts = 1;
    });
    const r = await fails(
      waitHealthy({ apps: f.apps, net: fakeNet([200]).net }, target(), { pid: 4242, restarts: 0 }, FAST_TIMING),
    );
    expect(r).toEqual({ code: "app_unstable", params: { restarts: 1 } });
  });

  test("pid changed since the baseline → app_unstable", async () => {
    const { apps } = fakeApps({ pid: 5000 });
    const r = await fails(
      waitHealthy({ apps, net: fakeNet([200]).net }, target(), { pid: 4242, restarts: 0 }, FAST_TIMING),
    );
    expect(r.code).toBe("app_unstable");
  });

  test("crashed at a periodic read → app_unstable even before the port answers", async () => {
    const { apps } = fakeApps({ status: "launching", pid: null, restarts: 1 });
    const r = await fails(
      waitHealthy({ apps, net: fakeNet([null], false).net }, target({ timeoutMs: 1000 }), null, FAST_TIMING),
    );
    expect(r).toEqual({ code: "app_unstable", params: { restarts: 1 } });
  });

  test("a failed answer after the settle window resets the streak (flapping app)", async () => {
    const { apps } = fakeApps({});
    const { net } = fakeNet([200, 200, 500, 500, 200, 200, 200]);
    const out = await waitHealthy({ apps, net }, target({ timeoutMs: 1000 }), { pid: 4242, restarts: 0 }, FAST_TIMING);
    expect(out.code).toBe("healthy");
  });

  test("baselineOf reads pid/restarts; unknown app → null", async () => {
    const { apps } = fakeApps({ pid: 9, restarts: 3 });
    expect(await baselineOf(apps, "shop")).toEqual({ pid: 9, restarts: 3 });
    expect(await baselineOf(apps, "nope")).toBeNull();
  });
});
