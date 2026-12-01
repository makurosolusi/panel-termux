// sv opens "." before anything else and fails when it cannot be read, as "/" on Android (lab, step A7). Every caller
// gives it a readable folder.
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createTermuxRunit } from "@/server/system/runit.termux";
import { LAB } from "../scripts/phone-lab/runit-lab.emit";
import { adapter, installed, root, setup, svdir, teardown } from "./apps.runit.harness";
import { cleanShared, exe, stub } from "./service.scripts.harness";

const home = process.cwd();
const OPENS_DOT =
  'ls . >/dev/null 2>&1 || { echo "fatal: unable to open current directory: access denied"; exit 111; }';
let closed: string;
beforeEach(() => {
  setup();
  closed = join(root, "closed");
  mkdirSync(closed);
  rmSync(join(root, "usr/bin/sv"));
  exe(join(root, "usr/bin/sv"), `#!/bin/sh\n${OPENS_DOT}\nexec /bin/sh "$0.real" "$@"\n`);
  exe(join(root, "usr/bin/sv.real"), readFileSync(stub("sv"), "utf8").replace("%/usr/bin/sv}", "%/usr/bin/sv.real}"));
  chmodSync(closed, 0o100);
});
afterEach(async () => {
  process.chdir(home);
  chmodSync(closed, 0o700);
  await teardown();
});
afterAll(cleanShared);

// root may read everything
test.skipIf(process.getuid?.() === 0)("the lab's sv works from an unreadable folder", () => {
  const main = readFileSync(join(import.meta.dir, "../scripts/phone-lab/runit-lab.sh"), "utf8");
  const at = main.indexOf("lab_sv() (");
  const f = main
    .slice(at, main.indexOf("\n)\n", at) + 3)
    .replaceAll("/data/data/com.termux/files/usr/bin/sv", join(root, "usr/bin/sv"))
    .replaceAll(LAB, root);
  const r = Bun.spawnSync(["/bin/sh", "-c", `cd "$1" && shift && ${f}\nlab_sv down site-lab`, "sh", closed]);
  expect({ code: r.exitCode, out: r.stdout.toString() }).toEqual({ code: 0, out: "" });
});

test.skipIf(process.getuid?.() === 0)("the runit adapter's sv does not depend on the panel's folder", async () => {
  mkdirSync(join(svdir, "panel"));
  process.chdir(closed);
  await createTermuxRunit(join(root, "usr")).control("panel", "stop");
});

test.skipIf(process.getuid?.() === 0)("nor the apps adapter's", async () => {
  installed("run", "u");
  process.chdir(closed);
  expect(await adapter({ superviseMs: 500, stateMs: 500, pollMs: 10 }).control("blog", "stop")).toMatchObject({
    status: "stopped",
  });
});
