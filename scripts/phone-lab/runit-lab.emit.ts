// Emits the scripts under test for runit-lab.sh, with the lab's prefix, HOME and SVDIR:
//   bun scripts/phone-lab/runit-lab.emit.ts <new folder>
// Refuses when anything emitted names a path of the real server. Runs on the computer; the folder is copied to the phone.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { serviceFiles } from "../../src/server/system/service.script";

export const LAB = "/data/data/com.termux/files/home/sites-lab4";
const FILES = "/data/data/com.termux/files";
const REAL = [`${FILES}/usr/var/service`, `${FILES}/usr/var/log`, "home/sites/"];

/** Every emitted file by relative path. */
export function labFiles(): Record<string, string> {
  const prefix = `${LAB}/usr`;
  const shipped = (name: string) => readFileSync(join(import.meta.dir, "../../deploy", name), "utf8");
  const swap = (text: string, from: string, to: string) => {
    if (text.split(from).length !== 2) throw new Error(`expected exactly one ${JSON.stringify(from)}`);
    return text.replace(from, () => to);
  };
  const site = serviceFiles(
    // values that need quoting, checked by the app itself
    { name: "lab", cwd: `${LAB}/www`, script: "app", args: [], env: { LAB_VALUE: 'a\'b $(c) "d"' } },
    {
      prefix,
      home: `${LAB}/home`,
      svdir: `${prefix}/var/service`,
      logDir: `${prefix}/var/log/sv/site-lab`,
      argv: [`${LAB}/bin/site-lab`, "app"],
    },
  );
  const logRun = swap(shipped("sv/log/run"), `${FILES}/usr/var/log`, `${prefix}/var/log`);
  const out: Record<string, string> = {
    "panel-watchdog": swap(shipped("watchdog/panel-watchdog"), `TERMUX=${FILES}\n`, `TERMUX=${LAB}\n`),
    "panel/finish": shipped("sv/panel/finish"),
    "panel/log/run": logRun,
    "cloudflared/log/run": logRun,
  };
  for (const f of site) if ("data" in f) out[`site-lab/${f.path}`] = f.data;
  for (const [path, text] of Object.entries(out))
    for (const real of REAL) if (text.includes(real)) throw new Error(`${path} names ${real} of the real server`);
  return out;
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (!dir || existsSync(dir)) throw new Error("usage: bun runit-lab.emit.ts <folder that does not exist>");
  for (const [path, text] of Object.entries(labFiles())) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text, { mode: 0o700 });
  }
}
