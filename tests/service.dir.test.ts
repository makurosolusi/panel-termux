// Service folder install (PLAN/11 §3.1): never visible without `down` or half built, whatever step a crash hits.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { cleanSiteLeftovers } from "@/server/system/apps.runit";
import { changedFiles, installServiceDir, updateServiceFiles } from "@/server/system/service.dir";
import { cleanAll, cleanShared, live, stub, tempDir } from "./service.scripts.harness";

afterEach(cleanAll);
afterAll(cleanShared);
const FILES = ["reap", "finish", "log/run", "run"].map((path) => ({ path, mode: 0o700, data: `data of ${path}\n` }));
const OPTS = { down: true, mode: 0o700 };
const read = (...p: string[]) => readFileSync(join(...p), "utf8");
const mode = (...p: string[]) => lstatSync(join(...p)).mode & 0o777;
const complete = (dir: string) => {
  for (const f of FILES) expect([read(dir, f.path), mode(dir, f.path)]).toEqual([f.data, 0o700]);
  expect(existsSync(join(dir, "down"))).toBe(true);
};

describe("installServiceDir", () => {
  test("writes every file, down included; folders and files get their modes whatever the umask", () => {
    const svdir = tempDir("sv");
    const old = process.umask(0o777);
    try {
      installServiceDir(svdir, "site-blog", FILES, OPTS);
    } finally {
      process.umask(old);
    }
    const dir = join(svdir, "site-blog");
    complete(dir);
    expect([mode(dir), mode(dir, "log")]).toEqual([0o700, 0o700]);
    expect(readdirSync(svdir)).toEqual(["site-blog"]);
  });

  test("a symlinked log/run, no down, 755 by default (panel init)", () => {
    const svdir = tempDir("sv");
    const files = [
      { path: "run", mode: 0o755, data: "x" },
      { path: "log/run", link: "/share/svlogger" },
    ];
    installServiceDir(svdir, "panel", files, { down: false });
    const dir = join(svdir, "panel");
    expect(readdirSync(dir).sort()).toEqual(["log", "run"]);
    expect([readlinkSync(join(dir, "log/run")), mode(dir), mode(dir, "run")]).toEqual([
      "/share/svlogger",
      0o755,
      0o755,
    ]);
  });

  test("an existing folder is never replaced; a failure leaves no dot folder and no contents in the error", () => {
    const svdir = tempDir("sv");
    mkdirSync(join(svdir, "site-blog"));
    writeFileSync(join(svdir, "site-blog", "run"), "mine");
    const secret = [{ path: "run", mode: 0o700, data: "export K='s3cr3t'\n" }]; // test-only
    let err: Error | undefined;
    try {
      installServiceDir(svdir, "site-blog", secret, OPTS);
    } catch (e) {
      err = e as Error;
    }
    expect(err?.message).toContain("install runit service");
    expect(`${err?.message} ${(err?.cause as Error | undefined)?.message}`).not.toContain("s3cr3t");
    expect(read(svdir, "site-blog", "run")).toBe("mine");
    expect(readdirSync(svdir)).toEqual(["site-blog"]);
  });

  test("SIGKILL before every file system change: absent or complete with down; the next install repairs it", async () => {
    const crash = async (svdir: string, at: number) => {
      const p = Bun.spawn([process.execPath, "test", "./tests/fixtures/service.crash.ts"], {
        cwd: join(import.meta.dir, ".."),
        env: { ...process.env, CRASH_AT: String(at), CRASH_SVDIR: svdir },
        stdout: "ignore",
        stderr: "ignore",
      });
      await p.exited;
      return existsSync(join(svdir, "steps"));
    };
    const all = tempDir("sv");
    expect(await crash(all, 0)).toBe(true);
    const steps = Number(read(all, "steps"));
    expect(steps).toBeGreaterThan(20);
    let visible = 0;
    const check = async (at: number) => {
      const svdir = tempDir("sv");
      expect(await crash(svdir, at)).toBe(false);
      const dir = join(svdir, "site-blog");
      const tmp = join(svdir, ".site-blog.new");
      if (existsSync(dir)) {
        visible++;
        complete(dir);
      } else {
        // `down` comes before anything runsv could start
        if (existsSync(join(tmp, "run"))) expect(existsSync(join(tmp, "down"))).toBe(true);
        installServiceDir(svdir, "site-blog", FILES, OPTS);
        complete(dir);
      }
      cleanSiteLeftovers(svdir);
      expect(readdirSync(svdir)).toEqual(["site-blog"]);
    };
    const ats = Array.from({ length: steps }, (_, i) => i + 1);
    while (ats.length > 0) await Promise.all(ats.splice(0, 4).map(check));
    expect(visible).toBe(2); // before the open and the fsync of $SVDIR, both after the rename
  }, 120_000);
});

describe("updateServiceFiles", () => {
  test("writes only files whose bytes differ", () => {
    const svdir = tempDir("sv");
    installServiceDir(svdir, "site-blog", FILES, OPTS);
    const dir = join(svdir, "site-blog");
    const inos = () => FILES.map((f) => lstatSync(join(dir, f.path)).ino);
    const before = inos();
    updateServiceFiles(dir, FILES);
    expect([changedFiles(dir, FILES), inos()]).toEqual([[], before]);
    const next = FILES.map((f) => (f.path === "run" ? { ...f, data: "new\n" } : f));
    expect(changedFiles(dir, next).map((f) => f.path)).toEqual(["run"]);
    updateServiceFiles(dir, next);
    expect([read(dir, "run"), mode(dir, "run"), inos().slice(0, 3)]).toEqual(["new\n", 0o700, before.slice(0, 3)]);
    expect(readdirSync(dir).filter((f) => f.startsWith("."))).toEqual([]);
  });
});

describe("cleanSiteLeftovers", () => {
  test("removes only our dot folders without a live runsv", () => {
    const svdir = tempDir("sv");
    const keep = ["site-blog", "panel", ".other.new", ".site-blog", ".site-UP.new", ".site-live.removed"];
    for (const d of [...keep, ".site-blog.new", ".site-old.removed"]) mkdirSync(join(svdir, d));
    writeFileSync(join(svdir, ".site-file.new"), "");
    const sup = join(svdir, ".site-live.removed", "supervise");
    mkdirSync(sup);
    Bun.spawnSync(["mkfifo", join(sup, "ok")]);
    const fd = openSync(join(sup, "ok"), constants.O_RDONLY | constants.O_NONBLOCK); // what runsv does
    try {
      cleanSiteLeftovers(svdir);
      expect(readdirSync(svdir).sort()).toEqual([...keep, ".site-file.new"].sort());
    } finally {
      closeSync(fd);
    }
    cleanSiteLeftovers(svdir);
    expect(readdirSync(svdir)).not.toContain(".site-live.removed");
    chmodSync(svdir, 0o700);
  });
});

describe("the harness", () => {
  test("an operation still running at cleanup never settles afterwards, so nothing fails between tests (M1)", async () => {
    const seen: string[] = [];
    live(Bun.sleep(50).then(() => Promise.reject(new Error("late")))).then(
      () => seen.push("resolved"),
      () => seen.push("rejected"),
    );
    await cleanAll();
    await Bun.sleep(100);
    expect(seen).toEqual([]);
  });

  test("cleanShared removes the shared stubs (M2)", () => {
    const path = stub("setsid");
    expect(existsSync(path)).toBe(true);
    cleanShared();
    expect(existsSync(dirname(path))).toBe(false);
  });
});
