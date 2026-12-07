import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { createFakeHost, type FakeHost } from "@/cli/cli.host.fake";
import { createCliOut } from "@/cli/cli.output";
import { parseInitArgs } from "@/cli/init.command";
import {
  CLOUDFLARE_KEY_URL,
  CLOUDFLARE_KEYRING,
  CLOUDFLARE_LIST,
  CLOUDFLARE_LIST_LINE,
  linuxPackagesStep,
} from "@/cli/init.linux.packages";
import { linuxPostgresStep } from "@/cli/init.linux.postgres";
import { createLinuxRunitStep, renderUnit, UNIT_PATH } from "@/cli/init.linux.runit";
import { PANEL_RUN_TEMPLATE } from "@/cli/init.panel-sv";
import { renderTemplate, SERVICE_LOG_RUN } from "@/cli/init.runit";
import type { InitContext, InitMode, InitStep, ModeDecision } from "@/cli/init.types";

const USER = userInfo().username;
const KEY = new Uint8Array([1, 2, 3, 250]); // test-only: stands in for the binary gpg key
const FAST = { daemonMs: 50, svMs: 50, healthMs: 50, pollMs: 5 };

/** A tiny Debian: installed packages, root-owned files, systemd units, PostgreSQL roles and databases. */
function linuxBox(opts: { systemd?: boolean } = {}) {
  const installed = new Set<string>();
  const files = new Map<string, string>([["/usr/bin/sh", ""]]);
  if (opts.systemd !== false) files.set("/run/systemd/system", "");
  const enabled = new Set<string>();
  const roles = new Set<string>(["postgres"]);
  const dbs = new Set<string>(["postgres"]);
  const ok = { code: 0, stdout: "", stderr: "" };
  const no = { code: 1, stdout: "", stderr: "" };
  const h: FakeHost = createFakeHost("fresh", {
    platform: "linux",
    fetch: async (url) => (url === CLOUDFLARE_KEY_URL ? new Response(KEY) : new Response("", { status: 404 })),
    execAnswers(tool, args) {
      if (tool === "dpkg" && args[0] === "-s")
        return installed.has(args[1] ?? "")
          ? { ...ok, stdout: `Package: ${args[1]}\nStatus: install ok installed\n` }
          : no;
      if (tool === "test") return files.has(args[1] ?? "") ? ok : no;
      if (tool === "cat") return files.has(args[0] ?? "") ? { ...ok, stdout: files.get(args[0] ?? "") ?? "" } : no;
      if (tool === "systemctl") return enabled.has(args[1] ?? "") ? ok : no; // is-enabled / is-active
      if (tool !== "sudo") return undefined;
      const [, cmd, ...rest] = args;
      if (cmd === "install") files.set(rest[3] as string, readFileSync(rest[2] as string, "latin1"));
      if (cmd === "systemctl" && rest[0] === "enable") {
        enabled.add(rest.at(-1) as string);
        if (rest.at(-1) === "panel-termux.service") writeDaemonPid(h);
      }
      if (cmd === "runuser") {
        const sql = rest.at(-1) ?? "";
        const name = /'([^']+)'/.exec(sql)?.[1] ?? "";
        if (rest.includes("psql")) {
          const set = sql.includes("pg_roles") ? roles : dbs;
          return { ...ok, stdout: set.has(name) ? "1\n" : "" };
        }
        if (rest.includes("createuser")) roles.add(rest.at(-1) as string);
        if (rest.includes("createdb")) dbs.add(rest.at(-1) as string);
      }
      return ok;
    },
  });
  h.proc.uid = 1000;
  const run = h.run;
  h.run = async (tool, args = [], o) => {
    const i = args.indexOf("apt-get");
    if (i >= 0 && args[i + 1] === "install")
      for (const n of args.slice(i + 2)) if (!n.startsWith("-")) installed.add(n);
    return run(tool, args, o);
  };
  return { h, installed, files, roles, dbs };
}

function writeDaemonPid(h: FakeHost) {
  const dir = join(h.paths.varDir, "run");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "service-daemon.pid"), "900\n"); // FAKE_DAEMON_PID: alive while the file exists
}

function ctxOf(h: FakeHost, mode: InitMode = "fresh"): InitContext {
  return {
    host: h,
    args: parseInitArgs({ yes: true }),
    mode,
    decision: { mode } as ModeDecision,
    out: createCliOut({ stdout: () => undefined, stderr: () => undefined }),
    tty: false,
    canAsk: false,
    prompt: h.tty,
    state: { changed: [], manual: [] },
    confirmRisky: async () => true,
    guardSigint: (fn) => fn(),
    resumeCommand: () => "panel init",
  };
}

async function plan(step: InitStep, ctx: InitContext) {
  const s = await step.detect(ctx);
  return { s, lines: step.plan(ctx, s) };
}
const argvs = (h: FakeHost) => h.records.map((r) => r.argv.join(" "));

describe("renderTemplate", () => {
  test("Termux layout returns the template byte for byte", () => {
    const h = createFakeHost("fresh");
    expect(renderTemplate(PANEL_RUN_TEMPLATE, h)).toBe(PANEL_RUN_TEMPLATE);
    expect(renderTemplate(SERVICE_LOG_RUN, h)).toBe(SERVICE_LOG_RUN);
  });

  test("Linux layout swaps shebang, home and log dir for the host's", () => {
    const h = createFakeHost("fresh", { platform: "linux" });
    const run = renderTemplate(PANEL_RUN_TEMPLATE, h);
    expect(run).toContain(`#!${h.paths.prefix}/bin/sh\n`);
    expect(run).toContain(`\${HOME:-${h.paths.home}}/panel`);
    const log = renderTemplate(SERVICE_LOG_RUN, h);
    expect(log).toContain(`\${LOGDIR:-${h.paths.logdir}}/sv/`);
    expect(`${run}${log}`).not.toContain("com.termux");
  });
});

describe("linux packages step", () => {
  test("installs distro packages, then cloudflared from the signed Cloudflare repo; rerun changes nothing", async () => {
    const { h, installed, files } = linuxBox();
    const ctx = ctxOf(h);
    const first = await plan(linuxPackagesStep, ctx);
    expect(first.lines.map((l) => l.kind)).toEqual(["action", "action"]);
    await linuxPackagesStep.apply(ctx, first.s);

    const cmds = argvs(h).filter((c) => c.startsWith("sudo -n"));
    expect(cmds).toContain("sudo -n env DEBIAN_FRONTEND=noninteractive apt-get update");
    expect(cmds).toContain(
      "sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends runit util-linux postgresql",
    );
    expect(cmds).toContain(
      "sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends cloudflared",
    );
    expect(h.records.some((r) => r.kind === "fetch" && r.argv[0] === CLOUDFLARE_KEY_URL)).toBe(true);
    expect(files.get(CLOUDFLARE_KEYRING)).toBe(Buffer.from(KEY).toString("latin1"));
    expect(files.get(CLOUDFLARE_LIST)).toBe(CLOUDFLARE_LIST_LINE);
    expect(CLOUDFLARE_LIST_LINE).toBe(
      "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main\n",
    );
    expect([...installed].sort()).toEqual(["cloudflared", "postgresql", "runit", "util-linux"]);

    h.records.length = 0;
    expect((await plan(linuxPackagesStep, ctx)).lines).toEqual([]);
    expect(argvs(h).some((c) => c.includes("apt-get"))).toBe(false);
  });

  test("as root there is no sudo; --skip postgres and tunnel leave those out", async () => {
    const { h } = linuxBox();
    h.proc.uid = 0;
    const ctx = { ...ctxOf(h), args: parseInitArgs({ yes: true, skip: ["postgres", "tunnel"] }) };
    const { s } = await plan(linuxPackagesStep, ctx);
    expect(s).toEqual({ missing: ["runit", "util-linux"], cloudflared: false, keyring: false, list: false });
    await linuxPackagesStep.apply(ctx, s);
    expect(argvs(h)).toContain(
      "env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends runit util-linux",
    );
    expect(argvs(h).some((c) => c.startsWith("sudo"))).toBe(false);
  });
});

describe("linux runit step", () => {
  const step = createLinuxRunitStep(FAST);

  test("unit text: user, env, escaped ExecStart, restart policy", () => {
    const h = createFakeHost("fresh", { platform: "linux" });
    const { varDir, svdir, home, logdir } = h.paths;
    const unit = renderUnit(h, "alice");
    expect(unit).toContain("User=alice\n");
    expect(unit).toContain(`Environment=HOME=${home}\nEnvironment=SVDIR=${svdir}\nEnvironment=LOGDIR=${logdir}\n`);
    expect(unit).toContain(
      `ExecStart=/usr/bin/sh -c 'echo $$$$ > "$$0"; exec runsvdir -P "$$1"' ${varDir}/run/service-daemon.pid ${svdir}\n`,
    );
    expect(unit).toContain("Restart=always\n");
    expect(unit).toContain("After=network-online.target postgresql.service\n");
    expect(unit).toContain("WantedBy=multi-user.target\n");
  });

  test("installs the unit via sudo install, reloads, enables --now; rerun is a no-op", async () => {
    const { h, files } = linuxBox();
    const ctx = ctxOf(h);
    const first = await plan(step, ctx);
    expect(first.lines.map((l) => l.kind)).toEqual(["action"]);
    await step.apply(ctx, first.s);

    const cmds = argvs(h).filter((c) => c.startsWith("sudo -n"));
    expect(cmds.find((c) => c.startsWith("sudo -n install -m 644 "))?.endsWith(` ${UNIT_PATH}`)).toBe(true);
    expect(cmds.indexOf("sudo -n systemctl daemon-reload")).toBeGreaterThan(-1);
    expect(cmds.at(-1)).toBe("sudo -n systemctl enable --now panel-termux.service");
    expect(files.get(UNIT_PATH)).toBe(renderUnit(h, USER));
    expect(ctx.state.changed).toEqual([UNIT_PATH]);

    h.records.length = 0;
    expect((await plan(step, ctx)).lines).toEqual([]);
    expect(argvs(h).some((c) => c.startsWith("sudo"))).toBe(false);
  });

  test("a changed unit under a live daemon is rewritten and restarted", async () => {
    const { h, files } = linuxBox();
    const ctx = ctxOf(h);
    await step.apply(ctx, (await plan(step, ctx)).s);
    files.set(UNIT_PATH, "[Service]\nUser=old\n");
    h.records.length = 0;
    const again = await plan(step, ctx);
    expect(again.lines.map((l) => l.kind)).toEqual(["action"]);
    await step.apply(ctx, again.s);
    expect(argvs(h)).toContain("sudo -n systemctl restart panel-termux.service");
  });

  test("no systemd: blocking error, nothing installed", async () => {
    const { h } = linuxBox({ systemd: false });
    const { lines } = await plan(step, ctxOf(h));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: "error", blocks: true });
    expect(lines[0]?.text).toContain("systemd");
  });
});

describe("linux postgres step", () => {
  test("enables the service, creates role and database of the user; rerun is a no-op", async () => {
    const { h, roles, dbs } = linuxBox();
    const ctx = ctxOf(h);
    const first = await plan(linuxPostgresStep, ctx);
    expect(first.lines.map((l) => l.kind)).toEqual(["action", "action", "action"]);
    await linuxPostgresStep.apply(ctx, first.s);
    const cmds = argvs(h);
    expect(cmds).toContain("sudo -n systemctl enable --now postgresql");
    expect(cmds).toContain(`sudo -n runuser -u postgres -- createuser --superuser ${USER}`);
    expect(cmds).toContain(`sudo -n runuser -u postgres -- createdb -O ${USER} ${USER}`);
    expect(roles.has(USER)).toBe(true);
    expect(dbs.has(USER)).toBe(true);

    h.records.length = 0;
    expect((await plan(linuxPostgresStep, ctx)).lines).toEqual([]);
    expect(argvs(h).some((c) => c.includes("createuser") || c.includes("createdb"))).toBe(false);
  });
});
