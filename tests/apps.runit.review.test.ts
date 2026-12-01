// runit apps adapter: odd cwd records, unreadable folders, missing util-linux, a held lock (re-review of W1).
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOCK_WAIT_SEC } from "@/server/system/service.script";
import {
  adapter,
  dir,
  failure,
  installed,
  log,
  reaped,
  root,
  setup,
  site,
  snapshot,
  supervise,
  svdir,
  teardown,
} from "./apps.runit.harness";
import { cleanShared, exe } from "./service.scripts.harness";

beforeEach(setup);
afterEach(teardown);
afterAll(cleanShared);

test.each(["dangling", "loop", "file", "below a file", "link to a folder"])(
  "recorded cwd is a %s: stop and remove use it only when it is a folder (M-a)",
  async (kind) => {
    installed("down", "d");
    const cwd = join(root, "odd");
    if (kind === "dangling") symlinkSync(join(root, "nowhere"), cwd);
    else if (kind === "loop") symlinkSync(cwd, cwd);
    else if (kind === "link to a folder") symlinkSync(site(), cwd);
    else writeFileSync(cwd, "");
    const recorded = kind === "below a file" ? join(cwd, "x") : cwd;
    writeFileSync(dir("cwd"), recorded);
    expect(await adapter().control("blog", "stop")).toMatchObject({ status: "stopped" });
    expect(reaped()).toEqual([kind === "link to a folder" ? cwd : dir()]);
    rmSync(dir("supervise"), { recursive: true });
    expect(await adapter().remove("blog")).toBe(true);
  },
);

test("broken apps.json and one folder that cannot be read: that site is unknown, the others stay (M-c)", async () => {
  installed();
  const other = join(svdir, "site-other");
  mkdirSync(other);
  writeFileSync(join(other, "run"), readFileSync(dir("run")));
  supervise("run", "u", other);
  writeFileSync(join(root, "sites", "apps.json"), "broken");
  chmodSync(dir("run"), 0o000);
  const list = await adapter().list();
  expect(list.map((a) => [a.name, a.status]).sort()).toEqual([
    ["blog", "unknown"],
    ["other", "online"],
  ]);
});

test.each(["flock", "setsid"])(
  "%s missing or not executable: start, restart, load and remove change nothing; stop ends the service, then says what it skipped (M-d)",
  async (tool) => {
    const path = join(root, "usr/bin", tool);
    const refused = async (...f: (() => Promise<unknown>)[]) => {
      const before = snapshot(root);
      for (const x of f) expect(await failure(x())).toMatchObject({ reason: "tools_missing" });
      expect([snapshot(root), log()]).toEqual([before, []]);
    };
    const a = adapter();
    rmSync(path);
    await refused(() => a.load("", "blog"));
    installed();
    const all = [
      () => a.control("blog", "start"),
      () => a.control("blog", "restart"),
      () => a.load("", "blog"),
      () => a.remove("blog"),
    ];
    await refused(...all);
    writeFileSync(path, "");
    chmodSync(path, 0o600);
    await refused(...all);
    expect(await a.list()).toMatchObject([{ status: "online" }]); // reading needs neither
    const stopped = await failure(a.control("blog", "stop"));
    expect(stopped).toMatchObject({ reason: "tools_missing" });
    expect(stopped.message).toContain("the service is down, but leftovers were not checked");
    expect(log()).toEqual(["-w 10 force-stop site-blog down=y"]);
    expect([existsSync(dir("down")), reaped()]).toEqual([true, []]);
    expect(await a.list()).toMatchObject([{ status: "stopped" }]);
  },
);

test("a lock that stays held is told apart from a process that survives reap (flock -E)", async () => {
  installed("down", "d");
  rmSync(join(root, "usr/bin/flock"));
  exe(join(root, "usr/bin/flock"), `#!/bin/sh\necho "$1 $2 $3 $4" > '${root}/flock'; exit 75\n`);
  const busy = await failure(adapter().control("blog", "stop"));
  expect(readFileSync(join(root, "flock"), "utf8")).toBe(`-w ${LOCK_WAIT_SEC} -E 75\n`);
  expect(busy.message).toContain("lock is still held");
  expect(existsSync(dir("down"))).toBe(true);
});
