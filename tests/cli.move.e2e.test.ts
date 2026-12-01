// `panel move-sites` against the REAL runit apps adapter (the same createRunitApps the panel uses, through
// createTermuxHost().system()), a stub `sv` and a fake runsvdir, with a POCO-shaped ecosystem: a grun ./app site, a php
// site with a string `args`, pm2's keeper and the panel-termux:apps block at the end that loads apps.json.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { createTermuxHost } from "@/cli/cli.host";
import { createCliOut } from "@/cli/cli.output";
import { createMoveCommand, type MoveHooks } from "@/cli/move.command";
import { REAL_PROBE } from "@/cli/move.steps";
import { root, runsvdir, setup, dir as siteDir, supervise, svdir, teardown } from "./apps.runit.harness";
import { cleanShared } from "./service.scripts.harness";

const PORT_A = 39005; // test-only ports
const PORT_B = 39006;
const SECRET = "e2e-secret-value-test-only";
// the block of PLAN/debate/03 (E11), as POCO's ecosystem ends
const BLOCK = `
// >>> panel-termux:apps v1 (managed by Panel Termux)
{
  const fs = require("fs");
  const path = require("path");
  const cfg = module.exports;
  const list = Array.isArray(cfg) ? cfg : cfg && Array.isArray(cfg.apps) ? cfg.apps : null;
  if (list) {
    let panel = [];
    try {
      const raw = require("./apps.json");
      panel = Array.isArray(raw) ? raw.filter((a) => a && typeof a.name === "string" && fs.existsSync(path.resolve(a.cwd || __dirname, a.script || ""))) : [];
    } catch (e) {
      console.error("[ecosystem] apps.json skipped");
    }
    const names = new Set(list.map((a) => a && a.name));
    for (const a of panel) if (!names.has(a.name)) list.push(a);
    if (!(list.length > 0) && !names.has("pm2-guard")) list.push({ name: "pm2-guard", script: "/x/sleep", args: "infinity", interpreter: "none", autorestart: true });
  }
}
// <<< panel-termux:apps
`;
const ecosystem = (r: string) => `const SITES = "${r}/sites";
const site = (name) => ({ name, cwd: \`\${SITES}/\${name}\`, script: "${r}/bin/grun", args: "./app", interpreter: "none", exp_backoff_restart_delay: 1000 });
module.exports = { apps: [
  site("makuro-solusi"),
  { name: "adminneo", cwd: SITES + "/adminneo", script: "${r}/bin/php", args: "-d memory_limit=64M -S 127.0.0.1:${PORT_B} index.php", interpreter: "none", exp_backoff_restart_delay: 1000, env: { TOKEN: "${SECRET}" } },
] };
${BLOCK}`;

const listeners: Server[] = [];
const listen = (port: number) =>
  new Promise<void>((done) => {
    const s = createServer().listen(port, "127.0.0.1", () => done());
    listeners.push(s);
  });
const closeAll = async () => {
  await Promise.all(listeners.splice(0).map((s) => new Promise((d) => s.close(d))));
};

const saved = { ...process.env };
let home: string;
beforeEach(async () => {
  setup();
  home = root;
  Object.assign(process.env, { HOME: root, SVDIR: svdir });
  for (const [from, to] of [
    ["start", "up"],
    ["force-stop", "down"],
  ] as const) {
    mkdirSync(join(root, "tpl", to), { recursive: true });
    for (const f of ["stat", "status", "pid"]) copyFileSync(join(root, "tpl", from, f), join(root, "tpl", to, f));
  }
  for (const n of ["makuro-solusi", "adminneo"]) {
    mkdirSync(join(root, "sites", n), { recursive: true });
    writeFileSync(join(root, "sites", n, "app"), "#!/bin/sh\n");
  }
  writeFileSync(join(root, "sites/makuro-solusi/.env"), `PORT=${PORT_A}\n`); // the binary's own port
  for (const f of ["grun", "php"]) writeFileSync(join(root, "usr/bin", f), "#!/bin/sh\n", { mode: 0o755 });
  mkdirSync(join(root, "bin"), { recursive: true });
  for (const f of ["grun", "php"]) writeFileSync(join(root, "bin", f), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(join(root, "sites/adminneo/index.php"), "<?php\n");
  writeFileSync(join(root, "sites/ecosystem.config.js"), ecosystem(root));
  writeFileSync(join(root, "sites/apps.json"), "[]\n");
  // residue of the pm2 days: its home with a stale socket file, a dump, logs, and older backups
  mkdirSync(join(root, ".pm2", "logs"), { recursive: true });
  writeFileSync(join(root, ".pm2", "dump.pm2"), "[]");
  writeFileSync(join(root, ".pm2", "module_conf.json"), "{}");
  writeFileSync(join(root, "sites/ecosystem.config.js.bak"), "old");
  writeFileSync(join(root, "sites/apps.json.bak"), "[]");
  const stale = createServer().listen(join(root, ".pm2", "rpc.sock"));
  await new Promise((d) => stale.once("listening", d));
  await new Promise((d) => stale.close(d)); // the socket file stays behind, refusing
  for (const name of ["pm2", "panel"]) {
    mkdirSync(join(svdir, name), { recursive: true });
    writeFileSync(join(svdir, name, "run"), "#!/bin/sh\n");
    supervise("run", "u", join(svdir, name));
  }
  mkdirSync(join(root, "usr/var/run"), { recursive: true });
  writeFileSync(join(root, "usr/var/run/service-daemon.pid"), `${process.pid}\n`);
  runsvdir();
  await listen(PORT_A); // pm2's apps hold their ports
  await listen(PORT_B);
});
afterEach(async () => {
  await closeAll();
  for (const k of ["HOME", "SVDIR"]) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  await teardown();
});
afterAll(cleanShared);

async function move(flags: Record<string, boolean>, hooks: MoveHooks = {}) {
  const lines: string[] = [];
  const out = createCliOut({ stdout: (t) => lines.push(t), stderr: (t) => lines.push(t) });
  const cmd = createMoveCommand({ timing: { stopMs: 2000, verifyMs: 100, pollMs: 20 }, ...hooks });
  const code = await cmd({ values: flags, positionals: [] }, { out, host: async () => createTermuxHost() });
  return { code, text: lines.join("") };
}
/** pm2's apps die with pm2; the sites' own listeners come up once started. */
const sim = (): MoveHooks => ({
  afterStep: async (s) => {
    if (s === "pm2-down") await closeAll();
    if (s === "start") await Promise.all([listen(PORT_A), listen(PORT_B)]);
  },
});

describe("move-sites with the real runit adapter", () => {
  test("a POCO-shaped ecosystem moves: services written by the real adapter, pm2 down, panel back, residue ignored", async () => {
    const r = await move({ apply: true }, sim());
    expect(r.text).not.toContain(SECRET);
    expect(r.code).toBe(0);
    const apps = JSON.parse(readFileSync(join(home, "sites/apps.json"), "utf8")) as {
      name: string;
      args: string[];
      env?: object;
    }[];
    expect(apps.map((a) => a.name)).toEqual(["makuro-solusi", "adminneo"]);
    expect(apps[1]?.args).toEqual(["-d", "memory_limit=64M", "-S", `127.0.0.1:${PORT_B}`, "index.php"]);
    expect(statSync(join(home, "sites/apps.json")).mode & 0o777).toBe(0o600);
    for (const n of ["makuro-solusi", "adminneo"]) {
      const d = join(svdir, `site-${n}`);
      expect(readFileSync(join(d, "run"), "utf8")).toContain("panel-termux:site v1");
      expect(existsSync(join(d, "down"))).toBe(false); // started
      expect(existsSync(join(d, "unstarted"))).toBe(false);
    }
    expect(readFileSync(join(svdir, "site-adminneo", "run"), "utf8")).toContain("memory_limit=64M");
    expect(existsSync(join(svdir, "pm2", "down"))).toBe(true);
    expect(readFileSync(join(root, "calls"), "utf8")).toMatch(/down panel[\s\S]*force-stop pm2[\s\S]*up panel/);
  });

  test("a failure in verify rolls back with the real adapter: sites down, pm2 and the panel up, apps.json as before", async () => {
    const hooks = sim();
    const r = await move(
      { apply: true },
      {
        afterStep: async (s) => {
          await hooks.afterStep?.(s);
          if (s === "verify") {
            await closeAll(); // the stub `sv` kills nothing: the sites' listeners end as their processes would
            throw new Error("injected");
          }
        },
      },
    );
    expect(r.code).toBe(1);
    expect(r.text).toContain("Rolled back");
    expect(readFileSync(join(home, "sites/apps.json"), "utf8")).toBe("[]\n");
    for (const n of ["makuro-solusi", "adminneo"]) expect(existsSync(join(svdir, `site-${n}`, "down"))).toBe(true);
    expect(existsSync(join(svdir, "pm2", "down"))).toBe(false);
    expect(readFileSync(join(svdir, "pm2", "supervise", "stat"), "utf8")).toStartWith("run");
    expect(readFileSync(join(svdir, "panel", "supervise", "stat"), "utf8")).toStartWith("run");
  });

  test("an orphan of pm2 on a port that is only in .env aborts before any change", async () => {
    // no closeAll in the hook: pm2's apps outlive the stop
    const r = await move({ apply: true });
    expect(r.code).toBe(1);
    expect(r.text).toContain("still running");
    expect(readFileSync(join(home, "sites/apps.json"), "utf8")).toBe("[]\n");
    expect(existsSync(siteDir())).toBe(false);
  });

  test("the real probe sees a refusing stale socket as dead and a listening port as taken", async () => {
    expect(await REAL_PROBE.socketDead(join(home, ".pm2", "rpc.sock"))).toBe(true);
    expect(await REAL_PROBE.portFree(PORT_A)).toBe(false);
    await closeAll();
    expect(await REAL_PROBE.portFree(PORT_A)).toBe(true);
  });
});
