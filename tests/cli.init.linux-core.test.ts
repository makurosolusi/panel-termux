import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostPlatform, probePaths } from "@/cli/cli.host";
import { createFakeHost, type FakeHostOptions } from "@/cli/cli.host.fake";
import { createCliOut } from "@/cli/cli.output";
import { binaryStep } from "@/cli/init.binary";
import { INIT_STEPS, initStepsFor, runInit } from "@/cli/init.command";
import { LINUX_INIT_STEPS } from "@/cli/init.linux";
import { acquireLock, isUnfinished, setUnfinished } from "@/cli/init.lock";
import { stepTitle } from "@/cli/init.types";
import { releaseAsset } from "@/cli/init.verify";

const tmp = mkdtempSync(join(tmpdir(), "panel-cli-linux-core-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const setTag = (tag: string) => Reflect.set(globalThis, "__PANEL_RELEASE_TAG__", tag);
afterEach(() => Reflect.deleteProperty(globalThis, "__PANEL_RELEASE_TAG__"));

const SELF = "\x7fELF linux panel build\n"; // test-only bytes of "this binary"
const HASH = new Bun.CryptoHasher("sha256").update(SELF).digest("hex");
let n = 0;

function host(platform: "linux" | "termux", opts: FakeHostOptions = {}) {
  const root = join(tmp, String(n++));
  mkdirSync(root, { recursive: true });
  const selfPath = join(root, "panel-termux");
  writeFileSync(selfPath, SELF, { mode: 0o755 });
  return createFakeHost("fresh", { root, tty: false, answers: [], selfPath, platform, ...opts });
}

async function init(h: ReturnType<typeof host>, flags: Record<string, boolean | string> = {}) {
  const text: string[] = [];
  const out = createCliOut({ stdout: (t) => text.push(t), stderr: (t) => text.push(t) });
  const values = { yes: true, "dry-run": false, "skip-verify": false, ...flags };
  let code: number;
  try {
    code = await runInit({ values, positionals: [] }, { out, host: async () => h }, { steps: [binaryStep] });
  } catch (e) {
    const err = e as { code?: number; message: string };
    if (typeof err.code !== "number") throw e;
    code = err.code;
    text.push(err.message);
  }
  return { code, text: text.join("") };
}

describe("platform of a host", () => {
  test("the fake follows its path layout; the step list follows the platform", () => {
    expect(hostPlatform(host("linux"))).toBe("linux");
    expect(hostPlatform(host("termux"))).toBe("termux");
    expect(initStepsFor(host("linux"))).toBe(LINUX_INIT_STEPS);
    expect(initStepsFor(host("termux"))).toBe(INIT_STEPS);
  });

  test("step title is neutral", () => {
    expect(stepTitle("packages", "linux")).toBe("system packages");
    expect(stepTitle("packages")).toBe("Termux packages");
  });
});

describe("arch and flags", () => {
  test("x64 is allowed on linux, refused on termux (exit 1)", async () => {
    const linux = host("linux");
    linux.arch = "x64";
    expect((await init(linux, { "dry-run": true })).code).toBe(0);
    const termux = host("termux");
    termux.arch = "x64";
    const r = await init(termux, { "dry-run": true });
    expect(r.code).toBe(1);
    expect(r.text).toContain("arm64");
  });

  test("another arch is refused on linux too", async () => {
    const h = host("linux");
    h.arch = "ia32";
    expect((await init(h, { "dry-run": true })).code).toBe(1);
  });

  test("--ssh-key on linux is a usage error (exit 2); on termux it is accepted", async () => {
    expect((await init(host("linux"), { "dry-run": true, "ssh-key": "-" })).code).toBe(2);
    expect((await init(host("termux"), { "dry-run": true, "ssh-key": "-" })).code).not.toBe(2);
  });
});

describe("lock, command link, release asset", () => {
  test("lock and unfinished marker live in paths.tmpDir", () => {
    const h = host("linux");
    expect(h.paths.tmpDir).not.toBe(join(h.paths.prefix, "tmp"));
    const release = acquireLock(h);
    expect(existsSync(join(h.paths.tmpDir, "panel-init.lock"))).toBe(true);
    release();
    expect(existsSync(join(h.paths.tmpDir, "panel-init.lock"))).toBe(false);
    setUnfinished(h, true);
    expect(existsSync(join(h.paths.tmpDir, "panel-init.unfinished"))).toBe(true);
    expect(isUnfinished(h)).toBe(true);
  });

  test("binary step links panel in paths.binDir (created when missing), not in prefix/bin", async () => {
    const h = host("linux");
    const link = join(h.paths.binDir, "panel");
    expect(existsSync(h.paths.binDir)).toBe(false);
    const r = await init(h);
    expect(r.code).toBe(0);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe(probePaths(h.paths).binary);
    expect(existsSync(join(h.paths.prefix, "bin", "panel"))).toBe(false);
  });

  test("asset name per platform and arch", () => {
    const linux = host("linux");
    expect(releaseAsset(linux)).toBe("panel-linux-arm64");
    linux.arch = "x64";
    expect(releaseAsset(linux)).toBe("panel-linux-x64");
    expect(releaseAsset(host("termux"))).toBe("panel");
  });

  test("self check on linux x64 matches the panel-linux-x64 line of SHA256SUMS", async () => {
    setTag("v9.9.9");
    const sums = `${"a".repeat(64)}  panel\n${HASH}  panel-linux-x64\n`; // only the linux line matches
    const h = host("linux", { fetch: async () => new Response(sums) });
    h.arch = "x64";
    process.env.PANEL_DEV_INSTALL = "1"; // a compiled binary is required otherwise (bun test is not one)
    try {
      const r = await init(h);
      expect(r.text).toContain("matches SHA256SUMS");
      expect(r.code).toBe(0);
    } finally {
      delete process.env.PANEL_DEV_INSTALL;
    }
  });
});
