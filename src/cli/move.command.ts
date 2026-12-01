// `panel move-sites [--apply | --rollback]` (PLAN/11 §6): the one-off move of the sites from pm2 to runit. Without a flag it
// only prints what it would do. --apply backs up, converts the ecosystem strictly, stops pm2 through its runit service,
// proves the sockets and ports are free, writes apps.json (600), starts the services and verifies them; a failure in any
// step rolls everything back by itself. Works while pm2 is hung (pm2 is never called). Secrets are never printed.
import { readFileSync } from "node:fs";
import type { AppsAdapter } from "../server/system/system.types";
import { tr } from "./cli.locale";
import type { Command } from "./cli.main";
import { CliExit, type CliOut } from "./cli.output";
import { convertAll, type MovedEntry, MoveError, readEcosystemApps } from "./move.convert";
import {
  backup,
  MOVE_TIMING,
  type MovePaths,
  type MoveProbe,
  type MoveTiming,
  movePaths,
  panelDown,
  panelUp,
  pm2Down,
  preflight,
  REAL_PROBE,
  restore,
  stopPm2,
  verifySites,
  writeApps,
} from "./move.steps";

/** The apply steps in order; `afterStep` (tests) runs after each and may throw. */
export const MOVE_STEPS = [
  "backup",
  "panel-down",
  "pm2-down",
  "pm2-stop",
  "apps-json",
  "start",
  "verify",
  "panel-up",
] as const;
export type MoveStep = (typeof MOVE_STEPS)[number];

/** Seams for tests; production uses the defaults. */
export type MoveHooks = {
  afterStep?: (step: MoveStep) => void | Promise<void>;
  apps?: Pick<AppsAdapter, "load">;
  probe?: MoveProbe;
  timing?: MoveTiming;
};

const FAILED = 1;
const USAGE = 2;

function readList(file: string): unknown[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new MoveError(`${file} cannot be read (${(e as NodeJS.ErrnoException).code})`);
  }
  try {
    const v: unknown = JSON.parse(text);
    if (Array.isArray(v)) return v;
  } catch {
    // fall through: the parser's message quotes the text
  }
  throw new MoveError("apps.json is not a JSON list");
}

/** `panel move-sites` with test seams. */
export function createMoveCommand(h: MoveHooks = {}): Command {
  const probe = h.probe ?? REAL_PROBE;
  const timing = h.timing ?? MOVE_TIMING;
  return async (args, { out: rawOut, host: getHost }) => {
    const out = safeOut(rawOut);
    const apply = args.values.apply === true;
    const rollback = args.values.rollback === true;
    if (apply && rollback)
      throw new CliExit(
        USAGE,
        tr("Use --apply or --rollback, not both.", "Pakai --apply atau --rollback, jangan keduanya."),
      );
    const host = await getHost();
    const p: MovePaths = movePaths(host);
    const fail = (e: unknown) => {
      out.fail(e instanceof MoveError ? e.message : `${(e as Error).name}: ${(e as Error).message}`);
      return FAILED;
    };
    const back = async (why: string): Promise<number> => {
      out.fail(why);
      try {
        await restore(host, p, probe, timing);
        out.check("ok", tr("Rolled back: pm2 runs the sites again.", "Dikembalikan: pm2 menjalankan lagi situs."));
      } catch (e) {
        out.fail(
          `${tr("The rollback failed", "Rollback gagal")}: ${(e as Error).message}`,
          tr(
            "fix that, then run: panel move-sites --rollback",
            "perbaiki itu, lalu jalankan: panel move-sites --rollback",
          ),
        );
      }
      return FAILED;
    };

    // A dropped ssh session must not stop a move half way (SIGHUP), nor a closed pipe break the output (safeOut).
    const ignore = () => {};
    if (apply || rollback) process.on("SIGHUP", ignore);
    try {
      return await run();
    } finally {
      process.off("SIGHUP", ignore);
    }

    async function run(): Promise<number> {
      if (rollback) {
        try {
          readFileSync(`${p.backup}/state.json`);
        } catch {
          return fail(new MoveError(tr("There is no move to roll back.", "Tidak ada pemindahan untuk dikembalikan.")));
        }
        try {
          await restore(host, p, probe, timing);
        } catch (e) {
          return fail(e);
        }
        out.check("ok", tr("Rolled back: pm2 runs the sites again.", "Dikembalikan: pm2 menjalankan lagi situs."));
        return 0;
      }

      let entries: MovedEntry[];
      try {
        entries = convertAll(await readEcosystemApps(p.ecosystem), readList(p.appsJson));
      } catch (e) {
        return fail(e);
      }
      out.line(tr(`Sites to move to runit (${entries.length}):`, `Situs yang dipindah ke runit (${entries.length}):`));
      for (const e of entries) out.line(`  ${e.name}  ${e.cwd}  ${e.script}  env: ${Object.keys(e.env ?? {}).length}`);
      if (!apply) {
        out.line(
          tr(
            "Nothing was changed. To move: panel move-sites --apply",
            "Tidak ada yang diubah. Untuk memindah: panel move-sites --apply",
          ),
        );
        return 0;
      }

      let panelWasUp: boolean;
      try {
        preflight(host, entries); // before anything is stopped
        panelWasUp = (await host.system().runit.supervise("panel"))?.state === "run";
        backup(p, panelWasUp);
      } catch (e) {
        return fail(e);
      }
      const step = async (s: MoveStep, f: () => void | Promise<void>) => {
        await f();
        await h.afterStep?.(s);
        out.check("ok", s);
      };
      try {
        await h.afterStep?.("backup");
        out.check("ok", `backup ${p.backup}`);
        await step("panel-down", () => (panelWasUp ? panelDown(host, timing) : undefined));
        await step("pm2-down", () => pm2Down(p));
        await step("pm2-stop", () => stopPm2(host, p, probe, entries, timing));
        await step("apps-json", () => writeApps(p, entries));
        const apps = h.apps ?? host.system().apps;
        await step("start", async () => {
          for (const e of entries)
            if (!(await apps.load(e.name))) throw new MoveError(`site-${e.name} was not loaded: it has no entry`);
        });
        await step("verify", () => verifySites(host, entries, probe, timing));
        // the old panel (if it ran) goes up before `panel init`, so init sees it serving and keeps it as panel.prev
        await step("panel-up", () => (panelWasUp ? panelUp(host, timing) : undefined));
      } catch (e) {
        return back(e instanceof MoveError ? e.message : `${(e as Error).name}: ${(e as Error).message}`);
      }
      out.check(
        "ok",
        tr(
          "The sites run under runit. pm2 stays stopped (down); remove it by hand after a soak.",
          "Situs berjalan di bawah runit. pm2 tetap mati (down); hapus manual setelah masa uji.",
        ),
      );
      return 0;
    }
  };
}

/** `out` that never throws: a closed ssh pipe must not end a move (or its rollback) half way. */
function safeOut(out: CliOut): CliOut {
  const guarded = Object.entries(out).map(([k, f]) => [
    k,
    (...a: unknown[]) => {
      try {
        return (f as (...x: unknown[]) => unknown)(...a);
      } catch {
        return undefined; // nothing left to tell
      }
    },
  ]);
  return Object.fromEntries(guarded) as CliOut;
}

/** Dispatcher entry. */
export const moveCommand = createMoveCommand();
