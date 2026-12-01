// Shared harness of the move-sites tests: a fake phone whose pm2, sites, ports and `sv` are a small state machine, so
// every step can be checked, failed and rolled back without a process.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CliHost, CliPaths } from "@/cli/cli.host";
import { createFakeHost } from "@/cli/cli.host.fake";
import { createCliOut } from "@/cli/cli.output";
import { createMoveCommand, type MoveHooks } from "@/cli/move.command";
import type { MoveProbe } from "@/cli/move.steps";
import { portOfEntry } from "@/cli/move.steps";
import { initSandbox } from "./cli.init.harness";

export const { fresh } = initSandbox();
// test-only: a value that must never appear in any output
export const SECRET = "s3cret-test-only-value";
/** POCO-shaped ecosystem inside `root`; makuro's port is only in its .env (the binary reads it itself). */
export const ecosystemFor = (root: string) => `module.exports = { apps: [
  { name: "pm2-guard", script: "/usr/bin/sleep", args: "infinity", interpreter: "none" },
  { name: "makuro-solusi", cwd: "${root}/sites/makuro-solusi", script: "${root}/bin/grun", args: "./app", interpreter: "none",
    exp_backoff_restart_delay: 1000, env: { SECRET_TOKEN: "${SECRET}" } },
  { name: "adminneo", cwd: "${root}/sites/adminneo", script: "${root}/bin/php", args: ["-S", "127.0.0.1:3006"], interpreter: "none" },
] };
`;

export type Phone = ReturnType<typeof phone>;

/** A phone with pm2 running two sites. `ecosystem` replaces the shipped one. */
export function phone(o: { ecosystem?: string; apps?: string | null } = {}) {
  const root = fresh();
  const st = {
    panelUp: true,
    loadReturnsNull: false,
    stuckPanel: false,
    leftoverPort: null as number | null, // an orphan of pm2 that keeps its port after the stop
    cwdBusy: new Set<string>(),
    pm2Alive: true,
    bound: new Set([3005, 3006]),
    pm2Ports: [3005, 3006],
    sites: new Map<string, number>(), // service name → pid
    stuckPm2: false,
    stuckPorts: new Set<number>(),
    nextPid: 100,
    events: [] as string[],
    execs: [] as string[],
    violations: [] as string[],
  };
  const host0 = createFakeHost("ready", {
    root,
    tty: false,
    answers: [],
    execAnswers: (tool, args) => {
      st.execs.push([tool, ...args].join(" "));
      if (tool !== "sv") return undefined;
      const [, , action, svc] = args as [string, string, string, string]; // sv -w 10 <action> <service>
      st.events.push(`sv ${action} ${svc}`);
      if (action === "down" && svc === "panel" && !st.stuckPanel) st.panelUp = false;
      if (action === "up" && svc === "panel") st.panelUp = true;
      if (action === "force-stop" && svc === "pm2" && !st.stuckPm2) {
        st.pm2Alive = false;
        for (const p of st.pm2Ports) if (p !== st.leftoverPort) st.bound.delete(p);
      }
      if (action === "force-stop" && svc.startsWith("site-")) {
        st.sites.delete(svc);
        for (const p of portsOf(paths)) if (!st.stuckPorts.has(p)) st.bound.delete(p);
      }
      if (action === "up" && svc === "pm2") {
        if (!st.pm2Alive && st.bound.size > 0) st.violations.push(`pm2 up while ports ${[...st.bound]} are held`);
        st.pm2Alive = true;
        for (const p of st.pm2Ports) st.bound.add(p);
      }
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  const base = host0.system(); // before pm2 is set up: the fake sandbox seeding must not see it
  const paths: CliPaths = host0.paths;
  const sites = join(paths.home, "sites");
  mkdirSync(sites, { recursive: true });
  for (const d of ["bin", "usr/bin", "sites/makuro-solusi", "sites/adminneo"])
    mkdirSync(join(root, d), { recursive: true });
  for (const f of ["bin/grun", "bin/php", "usr/bin/flock", "usr/bin/setsid"])
    writeFileSync(join(root, f), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(join(root, "sites/makuro-solusi/.env"), "PORT=3005\n");
  mkdirSync(join(paths.svdir, "pm2"), { recursive: true });
  writeFileSync(join(paths.svdir, "pm2", "run"), "#!/bin/sh\nexec pm2-runtime\n");
  mkdirSync(join(paths.home, ".pm2"), { recursive: true });
  writeFileSync(join(paths.home, ".pm2", "module_conf.json"), "{}\n");
  writeFileSync(join(sites, "ecosystem.config.js"), o.ecosystem ?? ecosystemFor(root));
  if (o.apps === null)
    rmSync(join(sites, "apps.json"), { force: true }); // the fake sandbox seeds one
  else writeFileSync(join(sites, "apps.json"), o.apps ?? "[]\n");
  const host: CliHost = {
    ...host0,
    system: () => ({
      ...base,
      runit: {
        ...base.runit,
        supervise: async (name: string) => {
          if (name === "panel")
            return st.panelUp
              ? { state: "run" as const, pid: 5, wantUp: true }
              : { state: "down" as const, pid: null, wantUp: false };
          if (name === "pm2")
            return st.pm2Alive
              ? { state: "run" as const, pid: 7, wantUp: true }
              : { state: "down" as const, pid: null, wantUp: false };
          const pid = st.sites.get(name);
          return pid === undefined ? null : { state: "run" as const, pid, wantUp: true };
        },
      },
    }),
  } as CliHost;
  const probe: MoveProbe = {
    portFree: async (p) => !st.bound.has(p),
    socketDead: async () => !st.pm2Alive,
    pm2Alive: () => st.pm2Alive,
    cwdFree: (d) => !st.cwdBusy.has(d),
  };
  const fail = { load: null as string | null };
  const apps = {
    load: async (name: string) => {
      st.events.push(`load ${name}`);
      if (fail.load === name) throw new Error("start failed");
      const dir = join(paths.svdir, `site-${name}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "run"), "#!/bin/sh\n");
      st.sites.set(`site-${name}`, st.nextPid++);
      const entry = (JSON.parse(readFileSync(join(sites, "apps.json"), "utf8")) as { name: string }[]).find(
        (e) => e.name === name,
      );
      const port = entry ? portOfEntry(entry as never) : null;
      if (port !== null) st.bound.add(port);
      return st.loadReturnsNull ? null : { name };
    },
  } as unknown as MoveHooks["apps"];
  return { root, st, host, paths, sites, probe, apps, fail, backup: join(paths.panelDir, "move-sites-backup") };
}

function portsOf(paths: CliPaths): number[] {
  try {
    const list = JSON.parse(readFileSync(join(paths.home, "sites", "apps.json"), "utf8")) as never[];
    return list.flatMap((e) => portOfEntry(e) ?? []);
  } catch {
    return [];
  }
}

/** Runs `panel move-sites` with `flags`; returns exit code and everything printed. */
export async function move(p: Phone, flags: Record<string, boolean>, hooks: MoveHooks = {}) {
  const lines: string[] = [];
  const out = createCliOut({ stdout: (t) => lines.push(t), stderr: (t) => lines.push(t) });
  const cmd = createMoveCommand({
    apps: p.apps,
    probe: p.probe,
    timing: { stopMs: 60, verifyMs: 20, pollMs: 5 },
    ...hooks,
  });
  const code = await cmd({ values: flags, positionals: [] }, { out, host: async () => p.host });
  return { code, text: lines.join("") };
}
