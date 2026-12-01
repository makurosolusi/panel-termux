// Init step 9 "boot" (PLAN/07 §4.1 row 9, m4, m11): a Termux:Boot script that keeps Termux awake and starts runit
// (every service) after the phone powers on, then `termux-wake-lock` now (Android asks about the battery). A boot
// script that already starts the services (POCO: start-services) means nothing is written.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { childProcessStateOf } from "../server/android/restriction.service";
import { TermuxExecError } from "../server/exec/termux.exec";
import { writeAtomic } from "../server/sites/site.files";
import type { ChildProcessState } from "../shared/android.types";
import { type CliHost, type CliPaths, probePaths } from "./cli.host";
import { tr } from "./cli.locale";
import { ANDROID_APPS, BOOT_STARTS_SERVICES } from "./doctor.probe";
import { defineStep, type PlanLine } from "./init.types";

/** File name init writes under ~/.termux/boot. */
export const BOOT_SCRIPT = "panel-termux";
const CMD = "/system/bin/cmd";
const CMD_TIMEOUT_MS = 5000;
const docsHint = () => tr("see: panel docs android", "lihat: panel docs android");

/**
 * Boot script text: absolute tool paths (Termux:Boot starts it with a bare environment), SVDIR + LOGDIR (m4). Its
 * comment is English for every locale: a file on the phone, not CLI output.
 */
export const bootScript = (p: CliPaths) =>
  `#!${p.prefix}/bin/sh
# Written by panel init: when the phone boots, Termux is kept awake and runit starts every service.
${p.prefix}/bin/termux-wake-lock
export SVDIR="${p.svdir}" LOGDIR="${p.logdir}"
exec ${p.prefix}/bin/service-daemon start
`;

/** What step 9 found: boot scripts that start the services, and whether the Termux:Boot app is installed (null = unknown). */
export type BootState = { starters: string[]; app: boolean | null; restriction?: ChildProcessState };

const restrictionHint = () =>
  tr(
    "Android will kill the server: turn on Developer options → Disable child process restrictions (panel docs android)",
    "Android akan mematikan server: nyalakan Opsi pengembang → Disable child process restrictions (panel docs android)",
  );

async function bootApp(host: CliHost): Promise<boolean | null> {
  try {
    const r = await host.exec(CMD, ["package", "list", "packages", ANDROID_APPS.boot], { timeoutMs: CMD_TIMEOUT_MS });
    return r.code === 0 ? r.stdout.split("\n").some((l) => l.trim() === `package:${ANDROID_APPS.boot}`) : null;
  } catch (e) {
    if (e instanceof TermuxExecError) return null; // no `cmd` / timeout: unknown, doctor says the same
    throw e;
  }
}

function starters(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .filter((n) => statSync(join(dir, n)).isFile() && BOOT_STARTS_SERVICES.test(readFileSync(join(dir, n), "utf8")));
}

/** Step 9 (§4.1). */
export const bootStep = defineStep<BootState>({
  id: "boot",
  detect: async (ctx) => ({
    starters: starters(probePaths(ctx.host.paths).bootDir),
    app: await bootApp(ctx.host),
    restriction: await childProcessStateOf(ctx.host.system().android),
  }),
  plan(_ctx, s) {
    const lines: PlanLine[] = [];
    if (s.starters.length === 0)
      lines.push({
        kind: "action",
        text: tr(
          "Starting everything automatically when the phone boots (Termux:Boot); the phone will ask about battery use: choose Allow",
          "Menyalakan semua otomatis setelah HP menyala (Termux:Boot); HP akan menanyakan izin baterai: pilih Izinkan",
        ),
      });
    if (s.app === false)
      lines.push({
        kind: "warning",
        text: tr("The Termux:Boot app is not installed", "Aplikasi Termux:Boot belum terpasang"),
        hint: docsHint(),
      });
    if (s.restriction === "required") lines.push({ kind: "warning", text: restrictionHint(), hint: docsHint() });
    return lines;
  },
  async apply(ctx, s) {
    const dir = probePaths(ctx.host.paths).bootDir;
    const file = join(dir, BOOT_SCRIPT);
    mkdirSync(dir, { recursive: true });
    writeAtomic(file, bootScript(ctx.host.paths), { mode: 0o755 });
    ctx.state.changed.push(file);
    ctx.out.line(
      tr(
        "The phone will ask about battery use for Termux: choose Allow.",
        "HP akan menanyakan izin baterai untuk Termux: pilih Izinkan.",
      ),
    );
    const rc = await ctx.host.run("termux-wake-lock", [], { stdio: "ignore" });
    if (rc !== 0)
      ctx.out.check(
        "warning",
        tr(`termux-wake-lock failed (code ${rc})`, `termux-wake-lock gagal (kode ${rc})`),
        docsHint(),
      );
    if (s.app === false)
      ctx.state.manual.push(
        tr(
          "Install the Termux:Boot app from the same source as Termux (F-Droid), then open it once",
          "Pasang aplikasi Termux:Boot dari sumber yang sama dengan Termux (F-Droid), lalu buka sekali",
        ),
      );
    if (s.restriction === "required") ctx.state.manual.push(restrictionHint());
    // Battery optimisation is an Android setting init cannot change (m11); said once, on a new phone.
    if (ctx.mode === "fresh")
      ctx.state.manual.push(
        tr(
          "Turn off battery restrictions for Termux and Termux:Boot (Settings → Apps → Termux → Battery → Unrestricted); guide: panel docs android",
          "Matikan pembatasan baterai untuk Termux dan Termux:Boot (Pengaturan → Aplikasi → Termux → Baterai → Tidak dibatasi); panduan: panel docs android",
        ),
      );
  },
});
