// Sites without a Cloudflare tunnel: marker ~/panel/.skip-tunnel + no tunnel → local ports only, no domain.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { job, site, siteHostname } from "@/server/db/schema";
import type { Integration, Job, JobStep, SiteCheckResult } from "@/shared/site.types";
import { TUNNEL_SKIP_MARKER } from "@/shared/tunnel.skip";
import { siteHarness } from "./site.harness";

const h = siteHarness();
const { home, cfg, call, json, startJob } = h;
const marker = join(home, "panel", TUNNEL_SKIP_MARKER);
const codes = (j: Job) => Object.fromEntries(j.steps.map((s) => [s.key, s.code]));
const keys = (i: Integration) => i.checks?.map((c) => c.key);
const savedCfg = readFileSync(cfg, "utf8");

beforeAll(() => {
  mkdirSync(join(home, "panel"), { recursive: true });
});
afterAll(() => rmSync(marker, { force: true }));

describe("integration", () => {
  test("marker + no config.yml → ready, no tunnel/cloudflare_token rows, port range offered", async () => {
    writeFileSync(marker, "");
    rmSync(cfg);
    const i = await json<Integration>(await call("POST", "/integration/verify"));
    expect(i.ready).toBe(true);
    expect(keys(i)).not.toContain("tunnel");
    expect(keys(i)).not.toContain("cloudflare_token");
    expect(i.noTunnel).toEqual({ portRange: [3001, 3999] });
  });

  test("no marker + no config.yml → not ready (tunnel error), no noTunnel", async () => {
    rmSync(marker);
    const i = await json<Integration>(await call("POST", "/integration/verify"));
    expect(i.ready).toBe(false);
    expect(i.checks?.find((c) => c.key === "tunnel")?.state).toBe("error");
    expect(i.noTunnel).toBeUndefined();
  });

  test("marker + a real tunnel → normal checks (the tunnel wins)", async () => {
    writeFileSync(marker, "");
    writeFileSync(cfg, savedCfg);
    const i = await json<Integration>(await call("POST", "/integration/verify"));
    expect(i.ready).toBe(true);
    expect(keys(i)).toContain("tunnel");
    expect(keys(i)).toContain("cloudflare_token");
    expect(i.noTunnel).toBeUndefined();
  });
});

describe("create / delete / recovery without a tunnel", () => {
  beforeAll(() => {
    writeFileSync(marker, "");
    rmSync(cfg);
  });

  test("check without hostname is ok; a hostname is a 400 no_tunnel", async () => {
    const ok = await json<SiteCheckResult>(await call("POST", "/sites/check", { name: "solo" }));
    expect(ok).toMatchObject({ ok: true, issues: [] });
    expect(
      await json(await call("POST", "/sites/check", { name: "solo", hostname: "a.example.test" }), 400),
    ).toMatchObject({ error: "no_tunnel" });
  });

  test("create without hostname: only the local steps, no hostname row, config.yml untouched", async () => {
    expect(
      await json(await call("POST", "/sites", { name: "solo", hostname: "a.example.test", database: false }), 400),
    ).toMatchObject({ error: "no_tunnel" });
    expect(
      await json(
        await call("POST", "/sites", { name: "solo", extraHostnames: ["b.example.test"], database: false }),
        400,
      ),
    ).toMatchObject({ error: "no_tunnel" });
    const j = await startJob("POST", "/sites", { name: "solo", database: false });
    expect(j).toMatchObject({ kind: "site.create", target: "solo", status: "succeeded", error: null });
    expect(j.steps.map((s) => s.key)).toEqual(["validate", "folder", "database", "env_write"]);
    expect(h.db.select().from(site).where(eq(site.name, "solo")).get()).toMatchObject({ port: 3002 });
    expect(h.db.select().from(siteHostname).all()).toEqual([]);
    expect(existsSync(cfg)).toBe(false);
    expect(readFileSync(join(home, "sites", "solo", ".env"), "utf8")).toContain("PORT=3002");
  });

  test("delete of a no-domain site: ingress step skipped, no config.yml needed", async () => {
    const j = await startJob("DELETE", "/sites/solo?confirm=solo");
    expect(j.status).toBe("succeeded");
    expect(codes(j).ingress).toBe("ingress_unchanged");
    expect(h.db.select().from(site).where(eq(site.name, "solo")).get()).toBeUndefined();
    expect(existsSync(join(home, "sites", "solo"))).toBe(false);
  });

  test("interrupted create of a no-domain site is cleaned up without config.yml", async () => {
    const dir = join(home, "sites", "half");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".env"), "PORT=3050\n");
    const step = (key: string, status: JobStep["status"]): JobStep => ({
      key,
      status,
      code: null,
      params: {},
      detail: null,
      log: [],
      startedAt: null,
      finishedAt: null,
    });
    const at = new Date();
    h.db
      .insert(job)
      .values({
        id: "cut-nt",
        kind: "site.create",
        target: "half",
        status: "interrupted",
        steps: [step("validate", "done"), step("folder", "done"), step("env_write", "running")],
        input: { name: "half", hostnames: [], port: 3050, database: false },
        startedAt: at,
        finishedAt: at,
      })
      .run();
    const res = await call("POST", "/jobs/cut-nt/recover");
    const c = await h.waitJob((await json<{ jobId: string }>(res, 202)).jobId);
    expect(c).toMatchObject({ kind: "job.cleanup", target: "half", status: "succeeded" });
    expect(existsSync(dir)).toBe(false);
  });
});

describe("a no-domain site later gets a domain", () => {
  test("hostname.add is a 400 no_tunnel while the tunnel is skipped, not a late ingress_config_missing", async () => {
    writeFileSync(marker, "");
    rmSync(cfg, { force: true });
    expect((await startJob("POST", "/sites", { name: "later", database: false })).status).toBe("succeeded");
    expect(
      await json(await call("POST", "/sites/later/hostnames", { hostnames: ["l.example.test"] }), 400),
    ).toMatchObject({ error: "no_tunnel" });
  });

  test("after tunnel login (marker gone, config.yml back) hostname.add writes the rule and the row", async () => {
    rmSync(marker);
    writeFileSync(cfg, savedCfg);
    const j = await startJob("POST", "/sites/later/hostnames", { hostnames: ["l.example.test"] });
    expect(j.status).toBe("succeeded");
    expect(readFileSync(cfg, "utf8")).toContain("hostname: l.example.test");
    expect(h.db.select().from(siteHostname).all()).toMatchObject([{ siteName: "later", hostname: "l.example.test" }]);
  });
});
