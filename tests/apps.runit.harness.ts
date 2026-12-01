// Harness of the runit apps adapter tests: a fake runsvdir/runsv (ok FIFO, stat, status) and a stub `sv`.
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createRunitApps } from "@/server/system/apps.runit";
import { createTermuxRunit } from "@/server/system/runit.termux";
import { SERVICE_HEADER } from "@/server/system/service.script";
import type { AppsAdapter } from "@/server/system/system.types";
import { cleanAll, live, stub, tempDir } from "./service.scripts.harness";

type State = "run" | "finish" | "down";
export const PID = 4321; // test-only: a number in the fake supervise files, never signalled
/** `supervise/status`: start (TAI64), want = byte 17. */
export function statusBytes(want: string, agoSec = 100): Buffer {
  const b = Buffer.alloc(20);
  b.writeBigUInt64BE(2n ** 62n + 10n + BigInt(Math.floor(Date.now() / 1000) - agoSec), 0);
  b[17] = want.charCodeAt(0);
  return b;
}

export let root: string;
export let svdir: string;
export let fds: Map<string, number>;
const savedPrefix = process.env.PREFIX;
export const site = (...p: string[]) => join(root, "sites", "blog", ...p);
export const dir = (...p: string[]) => join(svdir, "site-blog", ...p);
export const log = () =>
  existsSync(join(root, "calls")) ? readFileSync(join(root, "calls"), "utf8").trim().split("\n") : [];
export const entry = (x: object = {}) => ({ name: "blog", cwd: site(), script: "./run", ...x });
export const apps = (...e: unknown[]) => writeFileSync(join(root, "sites", "apps.json"), JSON.stringify(e));

/** What runsv keeps: `ok` (read end held open here), stat, pid, status. */
export function supervise(state: State, want: "u" | "d", folder = dir()) {
  const sup = join(folder, "supervise");
  mkdirSync(sup, { recursive: true });
  if (!existsSync(join(sup, "ok"))) Bun.spawnSync(["mkfifo", join(sup, "ok")]);
  const bySlash = folder.split("/").pop() as string;
  if (!fds.has(bySlash)) fds.set(bySlash, openSync(join(sup, "ok"), constants.O_RDONLY | constants.O_NONBLOCK));
  writeFileSync(join(sup, "stat"), `${state}${state !== "down" && want === "d" ? ", want down" : ""}\n`);
  writeFileSync(join(sup, "pid"), state === "run" ? `${PID}\n` : "");
  writeFileSync(join(sup, "status"), statusBytes(want));
}
/** Android kills runsv: nobody reads `ok` any more. */
export function killRunsv(name = "site-blog") {
  closeSync(fds.get(name) as number);
  fds.delete(name);
}
/** runsvdir: gives every new service folder a runsv, which honours `down`. */
export function runsvdir() {
  const t = setInterval(() => {
    for (const n of existsSync(svdir) ? readdirSync(svdir) : [])
      if (n.startsWith("site-") && existsSync(join(svdir, n, "run")) && !existsSync(join(svdir, n, "supervise"))) {
        writeFileSync(join(root, "down-at-start"), String(existsSync(join(svdir, n, "down"))));
        supervise(existsSync(join(svdir, n, "down")) ? "down" : "run", "d", join(svdir, n));
      }
  }, 10);
  stops.push(() => clearInterval(t));
}
export const stops: (() => void)[] = [];

/** Configures the stub `sv`: after `delay` s the service is in the wanted state (or `to`, for start), exit code `rc`. */
export function stubSv({ rc = 0, delay = 0, works = true, after = ":", to = "run" as State } = {}) {
  for (const [name, stat, want] of [
    ["start", to, "u"],
    ["force-stop", "down", "d"],
  ] as const) {
    mkdirSync(join(root, "tpl", name), { recursive: true });
    writeFileSync(join(root, "tpl", name, "stat"), `${stat}\n`);
    writeFileSync(join(root, "tpl", name, "status"), statusBytes(want, 0));
    writeFileSync(join(root, "tpl", name, "pid"), name === "start" ? `${PID + 1}\n` : "");
  }
  writeFileSync(join(root, "sv.conf"), `rc=${rc} delay=${delay} works=${works} after='${after}'\n`);
}

/** A generated folder in the given state, without going through load. */
export function installed(state: State = "run", want: "u" | "d" = "u", text = `#!/x/sh\n${SERVICE_HEADER}\n`) {
  mkdirSync(dir("log"), { recursive: true });
  writeFileSync(dir("run"), text);
  writeFileSync(dir("cwd"), site());
  // what the adapter runs after a stop: records its argument, exits as reap.rc says
  writeFileSync(
    dir("reap"),
    `echo "$1" >> '${root}/reaped'; rc=0; [ -f reap.rc ] && read -r rc < reap.rc; exit "$rc"\n`,
  );
  if (want === "d") writeFileSync(dir("down"), "");
  supervise(state, want);
}
export const TIMING = { superviseMs: 4000, stateMs: 4000, pollMs: 10 };
export const reaped = () =>
  existsSync(join(root, "reaped")) ? readFileSync(join(root, "reaped"), "utf8").trim().split("\n") : [];
export const adapter = (timing = TIMING): AppsAdapter => {
  const prefix = join(root, "usr");
  const a = createRunitApps({
    runit: createTermuxRunit(prefix, join(root, "proc")),
    appsJson: () => join(root, "sites", "apps.json"),
    prefix,
    home: root,
    procRoot: join(root, "proc"),
    timing,
  });
  return {
    list: () => live(a.list()),
    procs: () => live(a.procs()),
    control: (...x) => live(a.control(...x)),
    readLog: (...x) => live(a.readLog(...x)),
    load: (...x) => live(a.load(...x)),
    remove: (...x) => live(a.remove(...x)),
    refusal: (name) => a.refusal(name),
    supervisor: () => a.supervisor(),
  };
};
export const failure = async (p: Promise<unknown>): Promise<Error> => {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error("did not fail");
};
/** Every path under `d` with its kind and contents, to prove nothing was written. */
export const snapshot = (d: string): string[] =>
  readdirSync(d, { withFileTypes: true, recursive: true })
    .map((e) => join(e.parentPath, e.name))
    .sort()
    .map((p) => `${p} ${lstatSync(p).mtimeMs} ${lstatSync(p).isFile() ? readFileSync(p, "utf8") : ""}`);

/** beforeEach/afterEach of the test files. */
export function setup() {
  root = tempDir("apps");
  svdir = join(root, "usr/var/service");
  fds = new Map();
  for (const d of [svdir, join(root, "usr/bin"), site(), join(root, "proc")]) mkdirSync(d, { recursive: true });
  symlinkSync(stub("sv"), join(root, "usr/bin/sv"));
  symlinkSync(stub("setsid"), join(root, "usr/bin/setsid"));
  symlinkSync(stub("flock"), join(root, "usr/bin/flock"));
  symlinkSync("/bin/sh", join(root, "usr/bin/sh"));
  writeFileSync(site("run"), "#!/bin/sh\nexec ./app\n");
  apps(entry());
  process.env.PREFIX = join(root, "usr");
  stubSv();
}
export async function teardown() {
  for (const s of stops.splice(0)) s();
  for (const fd of fds.values()) closeSync(fd);
  fds.clear();
  if (savedPrefix === undefined) delete process.env.PREFIX;
  else process.env.PREFIX = savedPrefix;
  await cleanAll();
}
