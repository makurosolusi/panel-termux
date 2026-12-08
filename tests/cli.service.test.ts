import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeHost, type FakeHost } from "@/cli/cli.host.fake";
import { setCliLocale } from "@/cli/cli.locale";
import { runCli } from "@/cli/cli.main";
import { CliExit, createCliOut } from "@/cli/cli.output";
import { runService } from "@/cli/service.command";

const roots: string[] = [];
beforeEach(() => setCliLocale({ locale: "en", source: "default" }));
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function setup(opts: { tty?: boolean; answers?: boolean[]; scenario?: "ready" | "fresh" | "nosv" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "cli-service-"));
  roots.push(root);
  const host = createFakeHost(opts.scenario ?? "ready", { root, tty: opts.tty ?? false, answers: opts.answers ?? [] });
  mkdirSync(join(host.paths.svdir, "site-blog"), { recursive: true });
  return host;
}

async function run(host: FakeHost, argv: string[], knobs = { healthMs: 60, pollMs: 5 }) {
  let stdout = "";
  let stderr = "";
  const out = createCliOut({ stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) });
  const positionals = argv.filter((a) => !a.startsWith("-"));
  const values = Object.fromEntries(argv.filter((a) => a.startsWith("--")).map((a) => [a.slice(2), true]));
  const n = argv.indexOf("-n");
  if (n >= 0) {
    values.n = argv[n + 1] as never;
    positionals.splice(positionals.indexOf(argv[n + 1] as string), 1);
  }
  let code: number;
  try {
    code = await runService({ values, positionals }, { out, host: async () => host }, knobs);
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    out.fail(e.message, e.hint);
    code = e.code;
  }
  return { code, stdout, stderr, all: stdout + stderr };
}

const svCalls = (host: FakeHost) =>
  host.records.filter((c) => c.kind === "exec" && c.argv[0] === "sv").map((c) => c.argv);

describe("panel service status", () => {
  test("lists every service folder with state and pid, and runsvdir", async () => {
    const r = await run(setup(), ["status"]);
    expect(r.stdout).toMatch(/SERVICE\s+STATE\s+PID\s+UPTIME/);
    expect(r.stdout).toMatch(/^panel\s+run\s+\d+/m);
    expect(r.stdout).toContain("cloudflared");
    expect(r.stdout).toContain("site-blog");
    expect(r.stdout).toContain("runsvdir: running");
  });

  test("a wanted service that is down gives exit 1; one with a down file does not", async () => {
    const host = setup();
    // site-blog has no supervise/stat in the fake: not running, no down file = wanted
    expect((await run(host, ["status"])).code).toBe(1);
    writeFileSync(join(host.paths.svdir, "site-blog", "down"), "");
    expect((await run(host, ["status"])).code).toBe(0);
  });

  test("one name filters; an unknown name exits 2 and lists the valid ones", async () => {
    const host = setup();
    const one = await run(host, ["status", "panel"]);
    expect(one.stdout).not.toContain("cloudflared");
    const bad = await run(host, ["status", "nope"]);
    expect(bad.code).toBe(2);
    expect(bad.all).toContain("Unknown service: nope");
    expect(bad.all).toContain("valid names: ");
    expect(bad.all).toContain("site-blog");
  });
});

describe("panel service start/stop/restart", () => {
  test("unknown name exits 2 and runs no sv", async () => {
    const host = setup();
    const r = await run(host, ["start", "nope"]);
    expect(r.code).toBe(2);
    expect(r.all).toContain("panel, ");
    expect(svCalls(host)).toEqual([]);
  });

  test("start and stop need a name", async () => {
    const host = setup();
    expect((await run(host, ["start"])).code).toBe(2);
    expect((await run(host, ["stop"])).code).toBe(2);
  });

  test("stop panel without a terminal and without --yes is refused with the exact command", async () => {
    const host = setup();
    const r = await run(host, ["stop", "panel"]);
    expect(r.code).toBe(3);
    expect(r.all).toContain("panel service stop panel --yes");
    expect(svCalls(host)).toEqual([]);
  });

  test("stop panel on a terminal asks; no cancels (4), yes stops", async () => {
    const no = setup({ tty: true, answers: [false] });
    expect((await run(no, ["stop", "panel"])).code).toBe(4);
    expect(svCalls(no)).toEqual([]);
    const yes = setup({ tty: true, answers: [true] });
    expect((await run(yes, ["stop", "panel"])).code).toBe(0);
    expect(svCalls(yes)).toEqual([["sv", "-w", "130", "down", "panel"]]);
  });

  test("--yes skips the question; stopping a site never asks", async () => {
    const host = setup();
    expect((await run(host, ["stop", "panel", "--yes"])).code).toBe(0);
    expect((await run(host, ["stop", "site-blog"])).code).toBe(0);
    expect(svCalls(host)).toEqual([
      ["sv", "-w", "130", "down", "panel"],
      ["sv", "down", "site-blog"],
    ]);
  });

  test("all covers sites, cloudflared and postgres, not panel or sshd", async () => {
    const host = setup();
    mkdirSync(join(host.paths.svdir, "sshd"), { recursive: true });
    expect((await run(host, ["start", "all"])).code).toBe(0);
    expect(
      svCalls(host)
        .map((a) => a.at(-1))
        .sort(),
    ).toEqual(["cloudflared", "postgres", "site-blog"]);
    expect((await run(host, ["stop", "all"])).code).toBe(3);
  });

  test("restart defaults to panel and waits until /api/health answers", async () => {
    const host = setup();
    let asked = 0;
    host.health = async () => (++asked >= 3 ? { version: "1.0.0" } : null);
    const r = await run(host, ["restart"]);
    expect(r.code).toBe(0);
    expect(svCalls(host)).toEqual([["sv", "-w", "130", "restart", "panel"]]);
    expect(asked).toBe(3);
    expect(r.stdout).toContain("The panel is running and answers");
  });

  test("restart panel exits 1 when /api/health never answers", async () => {
    const host = setup();
    host.health = async () => null;
    const r = await run(host, ["restart", "panel"]);
    expect(r.code).toBe(1);
    expect(r.all).toContain("does not answer on port");
    expect(r.all).toContain("panel service logs panel");
  });

  test("restart of a site does not wait for the panel", async () => {
    const host = setup();
    host.health = async () => {
      throw new Error("must not be asked");
    };
    expect((await run(host, ["restart", "site-blog"])).code).toBe(0);
  });

  test("a failing sv gives exit 1 with its message", async () => {
    const host = setup();
    mkdirSync(join(host.paths.svdir, "ghost"));
    host.exec = async () => ({ code: 1, stdout: "", stderr: "fail: ghost: runsv not running" }) as never;
    const r = await run(host, ["restart", "ghost"]);
    expect(r.code).toBe(1);
    expect(r.all).toContain("runsv not running");
  });
});

describe("panel service logs", () => {
  const logFile = (host: FakeHost, name: string) => join(host.paths.logdir, "sv", name, "current");
  const write = (host: FakeHost, name: string, count: number) => {
    mkdirSync(join(host.paths.logdir, "sv", name), { recursive: true });
    writeFileSync(logFile(host, name), `${Array.from({ length: count }, (_, i) => `line ${i + 1}`).join("\n")}\n`);
  };

  test("defaults to the panel and the last 50 lines", async () => {
    const host = setup();
    write(host, "panel", 80);
    const lines = (await run(host, ["logs"])).stdout.trimEnd().split("\n");
    expect(lines).toHaveLength(50);
    expect(lines[0]).toBe("line 31");
    expect(lines.at(-1)).toBe("line 80");
  });

  test("-n N and a named service", async () => {
    const host = setup();
    write(host, "site-blog", 10);
    const r = await run(host, ["logs", "site-blog", "-n", "3"]);
    expect(r.stdout).toBe("line 8\nline 9\nline 10\n");
    expect((await run(host, ["logs", "-n", "0"])).code).toBe(2);
  });

  test("-f follows through tail -f", async () => {
    const host = setup();
    write(host, "panel", 2);
    const r = await run(host, ["logs", "--follow"]);
    expect(r.code).toBe(0);
    expect(host.records.find((c) => c.kind === "run")?.argv).toEqual([
      "tail",
      "-n",
      "50",
      "-f",
      logFile(host, "panel"),
    ]);
  });

  test("a missing log says so, an unknown service exits 2", async () => {
    const host = setup();
    const r = await run(host, ["logs", "site-blog"]);
    expect(r.code).toBe(1);
    expect(r.all).toContain("There is no log for site-blog yet");
    expect((await run(host, ["logs", "nope"])).code).toBe(2);
  });
});

describe("panel service dispatch", () => {
  test("install is `panel init` with the same flags", async () => {
    const host = setup({ scenario: "fresh" });
    let stdout = "";
    const out = createCliOut({ stdout: (t) => (stdout += t), stderr: (t) => (stdout += t) });
    const viaService = await runCli(["service", "install", "--dry-run"], { out, host: async () => host, env: {} });
    const direct = await runCli(["init", "--dry-run"], { out, host: async () => host, env: {} });
    expect(viaService).toBe(direct);
    expect(stdout).toContain("init");
  });

  test("a missing or unknown subcommand exits 2", async () => {
    const host = setup();
    expect((await run(host, [])).code).toBe(2);
    expect((await run(host, ["bogus"])).all).toContain("Unknown subcommand: bogus");
  });

  test("runCli parses -f, -n and --yes for service", async () => {
    const host = setup();
    let stdout = "";
    const out = createCliOut({ stdout: (t) => (stdout += t), stderr: (t) => (stdout += t) });
    expect(await runCli(["service", "logs", "-n", "5"], { out, host: async () => host, env: {} })).toBe(1);
    expect(await runCli(["service", "stop", "panel", "-y"], { out, host: async () => host, env: {} })).toBe(0);
    expect(await runCli(["service", "--help"], { out, host: async () => host, env: {} })).toBe(0);
    expect(stdout).toContain("Usage: panel service");
  });
});

describe("panel service without runit", () => {
  const noSv = (o: { tty?: boolean; answers?: boolean[] } = {}) => setup({ ...o, scenario: "nosv" });
  const initSpy = () => {
    const calls: unknown[] = [];
    return {
      calls,
      init: async (a: unknown) => {
        calls.push(a);
        return 0;
      },
    };
  };

  test("no terminal and no --yes: exact command, exit 1, init not run", async () => {
    const host = noSv();
    const r = await run(host, ["status"]);
    expect(r.code).toBe(1);
    expect(r.all).toContain("runit is required");
    expect(r.all).toContain("panel init");
    expect(svCalls(host)).toEqual([]);
  });

  test("on a terminal it asks (default yes) and runs init on yes", async () => {
    const host = noSv({ tty: true, answers: [true] });
    const spy = initSpy();
    const asked: string[] = [];
    const confirm = host.tty.confirm;
    host.tty.confirm = async (q, d) => {
      asked.push(q);
      return confirm(q, d);
    };
    const r = await run(host, ["restart", "panel"], { healthMs: 10, pollMs: 5, init: spy.init } as never);
    expect(r.code).toBe(0);
    expect(asked[0]).toContain("runit is required. Install it now with `panel init`?");
    expect(spy.calls).toHaveLength(1);
  });

  test("answering no exits 1 without running init", async () => {
    const host = noSv({ tty: true, answers: [false] });
    const spy = initSpy();
    const r = await run(host, ["logs"], { healthMs: 10, pollMs: 5, init: spy.init } as never);
    expect(r.code).toBe(1);
    expect(spy.calls).toHaveLength(0);
  });

  test("--yes runs init without asking", async () => {
    const host = noSv();
    const spy = initSpy();
    const r = await run(host, ["start", "panel", "--yes"], { healthMs: 10, pollMs: 5, init: spy.init } as never);
    expect(r.code).toBe(0);
    expect(spy.calls).toEqual([{ values: { yes: true }, positionals: [] }]);
  });
});
