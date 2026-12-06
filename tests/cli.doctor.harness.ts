// Shared setup of tests/cli.doctor.test.ts and tests/cli.doctor.output.test.ts (not a test file itself): fake hosts
// in a temp sandbox, doctor runners and file snapshots. Call doctorHarness() once at the top level of a test file.
import { afterAll, beforeEach } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CliHost, FakeScenarioName } from "@/cli/cli.host";
import { createFakeHost, type FakeHost } from "@/cli/cli.host.fake";
import { setCliLocale } from "@/cli/cli.locale";
import { createCliOut } from "@/cli/cli.output";
import { doctorCommand, runDoctor } from "@/cli/doctor.command";
import type { DoctorKey, DoctorReport } from "@/shared/doctor.types";

/** Registers the English-locale reset and sandbox cleanup; returns the helpers. */
export function doctorHarness() {
  const tmp = mkdtempSync(join(tmpdir(), "panel-cli-doctor-"));
  // The CLI locale is a module singleton: runDoctor/doctorCommand run in English unless a test says otherwise.
  const english = () => setCliLocale({ locale: "en", source: "default" });
  beforeEach(english);
  afterAll(() => {
    english();
    rmSync(tmp, { recursive: true, force: true });
  });
  let n = 0;

  /** Fake host in its own sandbox; `arrange` may place files first (the scenario keeps them). */
  function host(scenario: FakeScenarioName, arrange?: (root: string) => void): FakeHost {
    const root = join(tmp, String(n++));
    mkdirSync(root, { recursive: true });
    arrange?.(root);
    return createFakeHost(scenario, { root });
  }
  const root = (h: CliHost) => h.paths.home;
  const silent = createCliOut({ stdout: () => {}, stderr: () => {} });
  const doctor = (h: CliHost) => runDoctor(h, silent);
  const get = (r: DoctorReport, key: DoctorKey) => r.checks.find((c) => c.key === key);
  const stateOf = async (h: CliHost, key: DoctorKey) => get(await doctor(h), key)?.state;

  async function run(h: CliHost, json = false) {
    let stdout = "";
    let stderr = "";
    const out = createCliOut({ stdout: (s) => (stdout += s), stderr: (s) => (stderr += s) });
    const code = await doctorCommand({ values: { json }, positionals: [] }, { out, host: async () => h });
    return { code, stdout, stderr };
  }

  /** Every path under `dir` with size + mtime (a write or a new file changes it). */
  function snapshot(dir: string): string[] {
    return readdirSync(dir, { recursive: true, encoding: "utf8" })
      .map((rel) => {
        const s = statSync(join(dir, rel));
        return `${rel} ${s.isDirectory() ? "d" : s.size} ${s.mtimeMs}`;
      })
      .sort();
  }

  /** CliHost with some exec answers replaced. */
  const withExec = (h: CliHost, answer: (tool: string, args: readonly string[]) => unknown): CliHost => ({
    ...h,
    exec: async (tool, args = [], opts) => {
      const a = answer(tool, args);
      if (a instanceof Error) throw a;
      return (a as Awaited<ReturnType<CliHost["exec"]>>) ?? h.exec(tool, args, opts);
    },
  });
  return { tmp, english, host, root, silent, doctor, get, stateOf, run, snapshot, withExec };
}
