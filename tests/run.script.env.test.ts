import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runScriptText } from "@/server/deploy/run.script";
import { envText, updateEnv } from "@/server/sites/env.file";

const sandbox = mkdtempSync(join(tmpdir(), "run-env-"));
afterAll(() => rmSync(sandbox, { recursive: true, force: true }));

// test-only: values the panel can write, with shapes that stress sh (and Bun's loader)
const TRICKY: [string, string][] = [
  ["PORT", "4001"],
  ["DATABASE_URL", "postgres://u:p%40ss@localhost:5432/db?sslmode=disable"],
  ["_pe_v", "shadow2"],
  ["SPACES", "a b  c"],
  ["LEAD", "  padded  "],
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal ${PATH} is the point of this value
  ["DOLLAR", "$HOME and ${PATH} and $"],
  ["BACKSLASH_DOLLAR", "a\\$b"],
  ["BACKSLASH", "C:\\dir\\new"],
  ["DQ", 'say "hi"'],
  ["SQ", "it's $fine"],
  ["BACKTICK", "`id` $(id)"],
  ["EQUALS", "a=b=c"],
  ["HASH", "x # not a comment"],
  ["UNICODE", "héllo ✓ 日本"],
  ["EMPTY", ""],
  ["STAR", "*?[a]"],
  ["_UNDER", "ok"],
  ["v", "shadow"],
];

const LOADED = TRICKY.filter(([k]) => !k.startsWith("_pe_"));

let n = 0;
/** Runs the generated script (`shell`) over `envFile` with `/usr/bin/env` as the app; returns what the app saw. */
function runWith(shell: string, envFile: string | null, runtime: "native" = "native"): Record<string, string> {
  const dir = join(sandbox, `s${n++}`);
  Bun.spawnSync(["mkdir", dir]);
  if (envFile !== null) writeFileSync(join(dir, ".env"), envFile);
  writeFileSync(join(dir, "run"), runScriptText(runtime, "/bin"), { mode: 0o755 });
  writeFileSync(join(dir, "app"), "#!/bin/sh\nexec /usr/bin/env\n");
  chmodSync(join(dir, "app"), 0o755);
  const p = Bun.spawnSync([shell, "./run"], { cwd: dir, env: { PATH: "/usr/bin:/bin", KEEP: "1" } });
  expect(p.exitCode).toBe(0);
  const out: Record<string, string> = {};
  for (const kv of p.stdout.toString().split("\n")) {
    const i = kv.indexOf("=");
    if (i > 0) out[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return out;
}

const shells = ["/bin/sh", "/bin/dash"].filter((s) => existsSync(s));

describe("run script exports ./.env", () => {
  for (const shell of shells) {
    test(`${shell}: every value the panel writes arrives byte-identical`, () => {
      const seen = runWith(shell, envText(TRICKY));
      for (const [k, v] of LOADED) expect(seen[k]).toBe(v);
      expect(seen._pe_v).toBeUndefined(); // reserved prefix: skipped, never clobbers the loader
      expect(seen.KEEP).toBe("1");
    });

    test(`${shell}: same values as Bun's own loader`, async () => {
      const dir = join(sandbox, `bun${n++}`);
      await Bun.write(join(dir, ".env"), envText(TRICKY));
      const keys = LOADED.map(([k]) => k);
      await Bun.write(
        join(dir, "p.ts"),
        `process.stdout.write(JSON.stringify(${JSON.stringify(keys)}.map((k) => process.env[k])));`,
      );
      const p = Bun.spawnSync([process.execPath, "p.ts"], { cwd: dir, env: { PATH: process.env.PATH, HOME: "/h" } });
      const viaBun = JSON.parse(p.stdout.toString()) as string[];
      const seen = runWith(shell, envText(TRICKY));
      expect(keys.map((k) => seen[k])).toEqual(viaBun);
    });

    test(`${shell}: comments, blanks, bad keys, export prefix, no trailing newline, updateEnv output`, () => {
      const text = updateEnv(
        "# c\n\n1BAD=x\nBA-D=y\nnoequals\nexport EXP=1\nA=old # tail\nQ = z\n",
        { B: "two words" },
        [],
      );
      const seen = runWith(shell, text.trimEnd());
      expect(seen.EXP).toBe("1");
      expect(seen.A).toBe("old");
      expect(seen.B).toBe("two words");
      expect(seen["1BAD"]).toBeUndefined();
      expect(seen["BA-D"]).toBeUndefined();
    });

    test(`${shell}: CR, closing quote, spaces around =, export tab, _pe_ keys`, () => {
      const seen = runWith(
        shell,
        "A1='x'\r\nA2='x' # c\nA3=\"x\" \nA4=x\r\nQ = z\nexport\tT=t\n_pe_k=bad\n_pe_o=bad\nLAST=ok\n",
      );
      expect([seen.A1, seen.A2, seen.A3, seen.A4, seen.Q, seen.T, seen.LAST]).toEqual([
        "x",
        "x",
        "x",
        "x",
        "z",
        "t",
        "ok",
      ]);
      expect(seen._pe_k).toBeUndefined();
      expect(seen._pe_o).toBeUndefined();
    });

    test(`${shell}: missing .env just execs`, () => {
      expect(runWith(shell, null).KEEP).toBe("1");
    });
  }

  test("grun script has the same loader before its exec", () => {
    const t = runScriptText("grun", "/p");
    expect(t.indexOf("done < ./.env")).toBeLessThan(t.indexOf('exec /p/bin/grun ./app "$@"'));
  });
});
