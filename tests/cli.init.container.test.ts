import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probePaths } from "@/cli/cli.host";
import { createFakeHost, type FakeHost } from "@/cli/cli.host.fake";
import { createCliOut } from "@/cli/cli.output";
import { captureContainerEnv, containerEnvValues } from "@/cli/env.container";
import { initStepsFor, parseInitArgs } from "@/cli/init.command";
import { CONTAINER_INIT_STEPS, containerRunitStep } from "@/cli/init.container";
import { type EnvStepState, envStep } from "@/cli/init.env";
import { tunnelStep } from "@/cli/init.tunnel";
import type { InitContext, InitStep, ModeDecision } from "@/cli/init.types";

const tmp = mkdtempSync(join(tmpdir(), "panel-cli-init-container-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;

// test-only values; the secret is a sentinel searched for in every output
const SECRET = "TEST-ONLY-sentinel-0123456789abcdefXYZ";
const CONTAINER_ENV = {
  APP_BASE_URL: "https://panel.contoh.com",
  SUPER_ADMIN_EMAILS: "admin@contoh.com",
  GOOGLE_CLIENT_ID: "1234-abcd.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: SECRET,
};

function setup(opts: { container?: boolean; skip?: string[] } = {}) {
  const root = join(tmp, String(n++));
  mkdirSync(root, { recursive: true });
  const host: FakeHost = createFakeHost("fresh", {
    root,
    platform: "linux",
    container: opts.container ?? true,
    tty: false,
    answers: [],
  });
  const output: string[] = [];
  const ctx: InitContext = {
    host,
    args: parseInitArgs({ yes: true, skip: opts.skip }),
    mode: "fresh",
    decision: { mode: "fresh" } as ModeDecision,
    out: createCliOut({ stdout: (t) => output.push(t), stderr: (t) => output.push(t) }),
    tty: false,
    canAsk: false,
    prompt: host.tty,
    state: { changed: [], manual: [] },
    confirmRisky: async () => true,
    guardSigint: (fn) => fn(),
    resumeCommand: () => "panel init",
  };
  mkdirSync(host.paths.panelDir, { recursive: true }); // the binary step makes it first
  return { host, ctx, output, envFile: probePaths(host.paths).envFile };
}

const plan = async (step: InitStep, ctx: InitContext) => step.plan(ctx, await step.detect(ctx));
const writeDaemonPid = (h: FakeHost) => {
  mkdirSync(join(h.paths.varDir, "run"), { recursive: true });
  writeFileSync(probePaths(h.paths).daemonPid, "900\n"); // FAKE_DAEMON_PID: alive while the file exists
};

beforeEach(() => captureContainerEnv({}));

describe("container step list", () => {
  test("has no packages, systemd, boot, watchdog or ssh step", () => {
    const ids = initStepsFor(setup().host).map((s) => s.id);
    expect(ids).toEqual(CONTAINER_INIT_STEPS.map((s) => s.id));
    expect(ids).toEqual(["binary", "env", "runit", "postgres", "panel-sv", "sites", "docs", "tunnel", "start"]);
  });

  test("a plain linux host keeps the full linux list", () => {
    const h = setup({ container: false }).host;
    expect(initStepsFor(h).map((s) => s.id)).toContain("packages");
  });
});

describe("container runit step", () => {
  test("blocks while the entrypoint's runsvdir is not alive", async () => {
    const { ctx } = setup();
    const lines = await plan(containerRunitStep, ctx);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.blocks).toBe(true);
    expect(lines[0]?.kind).toBe("error");
  });

  test("installs the postgres service down until initdb; the second plan is empty", async () => {
    const { host, ctx } = setup();
    writeDaemonPid(host);
    const s = await containerRunitStep.detect(ctx);
    expect(containerRunitStep.plan(ctx, s).map((l) => l.kind)).toEqual(["action"]);
    await containerRunitStep.apply(ctx, s);
    const dir = join(host.paths.svdir, "postgres");
    const run = readFileSync(join(dir, "run"), "utf8");
    expect(run).toContain(`exec ${host.paths.prefix}/bin/postgres -D ${host.paths.prefix}/var/lib/postgresql`);
    expect(statSync(join(dir, "run")).mode & 0o111).not.toBe(0);
    expect(existsSync(join(dir, "down"))).toBe(true);
    expect(statSync(join(host.paths.varDir, "lib", "postgresql")).mode & 0o777).toBe(0o700);
    expect(await plan(containerRunitStep, ctx)).toEqual([]);
  });

  test("no down file once the cluster exists", async () => {
    const { host, ctx } = setup();
    writeDaemonPid(host);
    const pg = probePaths(host.paths).pgVersion;
    mkdirSync(join(pg, ".."), { recursive: true });
    writeFileSync(pg, "16\n");
    await containerRunitStep.apply(ctx, await containerRunitStep.detect(ctx));
    expect(existsSync(join(host.paths.svdir, "postgres", "down"))).toBe(false);
  });

  test("--skip postgres plans nothing and writes nothing", async () => {
    const { host, ctx } = setup({ skip: ["postgres"] });
    writeDaemonPid(host);
    expect(await plan(containerRunitStep, ctx)).toEqual([]);
    expect(existsSync(join(host.paths.svdir, "postgres"))).toBe(false);
  });
});

describe("container env step", () => {
  test("writes the four values to .env mode 600 and never prints one", async () => {
    const { ctx, output, envFile } = setup();
    captureContainerEnv(CONTAINER_ENV);
    const s = (await envStep.detect(ctx)) as EnvStepState;
    const lines = envStep.plan(ctx, s);
    expect(lines.some((l) => l.kind === "action")).toBe(true);
    expect(lines.some((l) => l.kind === "error")).toBe(false);
    await envStep.apply(ctx, s);
    const text = readFileSync(envFile, "utf8");
    for (const [k, v] of Object.entries(CONTAINER_ENV)) expect(text).toContain(`${k}=${v}`);
    expect(statSync(envFile).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(lines) + output.join("")).not.toContain(SECRET);
    expect(await plan(envStep, ctx)).toEqual([]);
  });

  test("a differing value in .env is replaced by the container's", async () => {
    const { ctx, envFile } = setup();
    captureContainerEnv(CONTAINER_ENV);
    await envStep.apply(ctx, await envStep.detect(ctx));
    captureContainerEnv({ ...CONTAINER_ENV, GOOGLE_CLIENT_SECRET: `${SECRET}-new`, PORT: "3300" });
    const s = (await envStep.detect(ctx)) as EnvStepState;
    expect(Object.keys(s.sync).sort()).toEqual(["GOOGLE_CLIENT_SECRET", "PORT"]);
    await envStep.apply(ctx, s);
    const text = readFileSync(envFile, "utf8");
    expect(text).toContain(`GOOGLE_CLIENT_SECRET=${SECRET}-new`);
    expect(text).not.toContain(`GOOGLE_CLIENT_SECRET=${SECRET}\n`);
    expect(text).toContain("PORT=3300");
  });

  test("envSynced is set only when the container values differ from .env", async () => {
    const { ctx } = setup();
    captureContainerEnv(CONTAINER_ENV);
    await envStep.apply(ctx, await envStep.detect(ctx));
    expect(ctx.state.envSynced).toBe(true);
    ctx.state.envSynced = undefined; // a later run: .env already matches the container
    await envStep.detect(ctx);
    expect(ctx.state.envSynced).toBeUndefined();
    const { ctx: plain } = setup({ container: false });
    await envStep.detect(plain);
    expect(plain.state.envSynced).toBeUndefined();
  });

  test("empty container values are ignored", () => {
    captureContainerEnv({ ...CONTAINER_ENV, GOOGLE_CLIENT_ID: "", PORT: "  " });
    expect(containerEnvValues().GOOGLE_CLIENT_ID).toBeUndefined();
    expect(containerEnvValues().PORT).toBeUndefined();
    expect(containerEnvValues().APP_BASE_URL).toBe(CONTAINER_ENV.APP_BASE_URL);
  });

  test("a non-container host ignores captured values", async () => {
    const { ctx } = setup({ container: false });
    captureContainerEnv(CONTAINER_ENV);
    const s = (await envStep.detect(ctx)) as EnvStepState;
    expect(s.sync).toEqual({});
    expect(s.missing.length).toBe(4);
  });

  test("a value .env cannot hold fails by name, not by value", async () => {
    const { ctx } = setup();
    captureContainerEnv({ ...CONTAINER_ENV, GOOGLE_CLIENT_SECRET: `${SECRET}\nmore` });
    const err = await envStep.detect(ctx).catch((e: Error) => e);
    expect((err as Error).message).toContain("GOOGLE_CLIENT_SECRET");
    expect((err as Error).message).not.toContain(SECRET);
  });
});

describe("container tunnel step", () => {
  test("an address without a public https host names the stack environment, not ~/panel/.env", async () => {
    const { ctx, envFile } = setup();
    writeFileSync(envFile, "APP_BASE_URL=http://localhost:3299\n");
    const err = await tunnelStep.apply(ctx, await tunnelStep.detect(ctx)).catch((e: Error) => e);
    const e = err as Error & { hint?: string };
    expect(e.message).toContain("no public https hostname");
    expect(e.message).not.toContain("not in ~/panel/.env");
    expect(e.hint).toContain("PANEL_INIT_ARGS=--skip tunnel");
    expect(e.hint).toContain("stack environment");
  });
});
