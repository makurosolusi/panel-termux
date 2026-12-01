// Deploy guard regressions: what counts as a first deploy, the chunk/complete path, and the fresh re-read.
import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { childProcessStatus } from "@/server/android/restriction.service";
import { deploy, job } from "@/server/db/schema";
import type { FakeAndroid } from "@/server/system/android.fake";
import { AppsUnavailableError } from "@/server/system/system.types";
import type { ChunkReceived, UploadState } from "@/shared/deploy.types";
import { bin, chunks, deployHarness } from "./deploy.fixture";

const SETTING = "persist.sys.fflag.override.settings_enable_monitor_phantom_procs";
const CODE = "child_process_restrictions_required";
const h = deployHarness();
const { call, put, json } = h;
const android = h.system.android as FakeAndroid;
const off = () => {
  android.props[SETTING] = "true";
};
const on = () => {
  android.props[SETTING] = "false";
};
const start = (site: string, sizeBytes = 100) =>
  call("POST", `/sites/${site}/uploads`, { sizeBytes, fileName: "app-v1" });
const errorOf = async (res: Response) => ((await res.json()) as { error?: string }).error;
let n = 0;
const site = (o: { managed?: boolean } = {}) => {
  const name = `s${n++}`;
  return { name, ...h.addSite(name, o) };
};

describe("which sites count as a first deploy (setting off)", () => {
  test("a managed site that never ran is refused", async () => {
    off();
    const s = site();
    const res = await start(s.name);
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe(CODE);
  });

  test.each<[string, (s: { dir: string; name: string }) => void, { managed: boolean }]>([
    ["adopted site without a binary (stopped)", () => {}, { managed: false }],
    [
      "managed site with a binary",
      (s: { dir: string; name: string }) => writeFileSync(join(s.dir, "app"), "x"),
      { managed: true },
    ],
    [
      "managed site with only app.prev",
      (s: { dir: string; name: string }) => writeFileSync(join(s.dir, "app.prev"), "x"),
      { managed: true },
    ],
    [
      "managed site with a deploy in its history",
      (s: { dir: string; name: string }) => {
        const jobId = `j-${s.name}`;
        h.db
          .insert(job)
          .values({
            id: jobId,
            kind: "site.deploy",
            target: s.name,
            status: "succeeded",
            steps: [],
            startedAt: new Date(),
          })
          .run();
        h.db
          .insert(deploy)
          .values({
            id: `d-${s.name}`,
            siteName: s.name,
            kind: "deploy",
            status: "succeeded",
            sha256: "0".repeat(64),
            sizeBytes: 1,
            runtime: "native",
            jobId,
            at: new Date(),
          })
          .run();
      },
      { managed: true },
    ],
  ])("%s is existing: never refused", async (_n, arrange, o) => {
    off();
    const s = site(o);
    arrange(s);
    const res = await start(s.name);
    expect(await errorOf(res.clone())).not.toBe(CODE);
    expect(res.status).toBe(201);
    await call("DELETE", `/uploads/${((await res.json()) as UploadState).uploadId}`);
  });

  test("redeploy with pm2 down is not refused", async () => {
    off();
    const s = site();
    writeFileSync(join(s.dir, "app"), "x");
    const real = h.system.apps.procs;
    h.system.apps.procs = async () => {
      throw new AppsUnavailableError("service_down");
    };
    try {
      const res = await start(s.name);
      expect(await errorOf(res.clone())).not.toBe(CODE);
    } finally {
      h.system.apps.procs = real;
    }
  });
});

describe("chunk/complete path and the fresh re-read", () => {
  test("complete is refused for a first deploy when the setting went off after the upload started", async () => {
    on();
    const s = site();
    const data = bin(1);
    const { uploadId } = await json<UploadState>(await start(s.name, data.length), 201);
    for (const [i, c] of chunks(data).entries()) await json<ChunkReceived>(await put(uploadId, i, c));
    off();
    const res = await call("POST", `/uploads/${uploadId}/complete`);
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe(CODE);
    on();
  });

  test("a cached `required` never refuses a fixed phone (real cache on)", async () => {
    Object.assign(android, { cacheMs: 60_000 });
    try {
      off();
      const ctx = { db: h.db, system: h.system };
      expect((await childProcessStatus(ctx, { fresh: true })).state).toBe("required");
      on(); // fixed seconds ago; the cached answer still says required
      const s = site();
      const res = await start(s.name);
      expect(await errorOf(res.clone())).not.toBe(CODE);
      expect(res.status).toBe(201);
      await call("DELETE", `/uploads/${((await res.json()) as UploadState).uploadId}`);
    } finally {
      Object.assign(android, { cacheMs: 0 });
      mkdirSync(h.dir, { recursive: true });
    }
  });
});
