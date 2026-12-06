// Init step 9 "boot" (PLAN/07 §4.1 row 9, m4, m11): a Termux:Boot script that keeps Termux awake and starts runit
// (every service) after the phone powers on, then `termux-wake-lock` now (Android asks about the battery). A boot
// script that already starts the services (POCO: start-services) means nothing is written; an outdated one of ours is
// rewritten by the watchdog step (it runs in every mode). What keeps Termux:Boot from running it at all
// (github.com/termux/termux-boot README: the app must be opened once; Android's battery limits) is said as manual
// steps; doctor reports a boot that left no log line (boot.log.ts). Termux:Boot makes the file executable itself
// (BootReceiver.ensureFileReadableAndExecutable), so the mode is not a cause.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { childProcessStateOf } from "../server/android/restriction.service";
import { TermuxExecError } from "../server/exec/termux.exec";
import { writeAtomic } from "../server/sites/site.files";
import type { ChildProcessState } from "../shared/android.types";
import { BOOT_LOG_MAX_BYTES, BOOT_SCRIPT, bootLogPath } from "./boot.log";
import { type CliHost, type CliPaths, probePaths } from "./cli.host";
import { tr } from "./cli.locale";
import { ANDROID_APPS, BOOT_STARTS_SERVICES } from "./doctor.probe";
import { DROP_IN_NAME } from "./init.ssh";
import { defineStep, type PlanLine } from "./init.types";

export { BOOT_SCRIPT } from "./boot.log";

const CMD = "/system/bin/cmd";
const CMD_TIMEOUT_MS = 5000;
/** Limits inside the boot script: the wake lock only asks the Termux app, service-daemon only spawns runsvdir, the
 * watchdog waits at most ~10 s for runsvdir. */
const WAKE_LOCK_TIMEOUT_SEC = 10;
const DAEMON_TIMEOUT_SEC = 30;
const WATCHDOG_TIMEOUT_SEC = 60;
const docsHint = () => tr("see: panel docs android", "lihat: panel docs android");

/** The watchdog init installs next to the binary (init.watchdog.ts); the boot script runs it once. */
export const watchdogFile = (p: CliPaths) => join(p.panelDir, "panel-watchdog");

/**
 * Removes sshd's `down` file at boot when init set up key-only login (ported from server-termux's ensure-services):
 * an openssh upgrade puts the file back, and the next boot would leave the phone without ssh. Without our key-only
 * drop-in nothing is removed, so a password-login sshd is never turned on behind the user's back.
 */
const sshdBlock = (
  p: CliPaths,
) => `# an openssh upgrade puts sshd's down file back: keep ssh on when panel init set up key-only login
if [ -f "${join(p.prefix, "etc", "ssh", "sshd_config.d", DROP_IN_NAME)}" ]; then ${p.prefix}/bin/rm -f "${join(p.svdir, "sshd", "down")}"; fi
`;

/**
 * Boot script text: absolute tool paths (Termux:Boot starts it with a bare environment), SVDIR + LOGDIR (m4). It logs
 * one line per boot (boot.log.ts, read by doctor), then keeps Termux awake, keeps ssh on (sshdBlock), starts runit and
 * runs the watchdog once, each under `timeout` so nothing can hang the boot. Its comment is English for every locale:
 * a file on the phone, not CLI output.
 */
export const bootScript = (p: CliPaths) => {
  const bin = `${p.prefix}/bin`;
  return `#!${bin}/sh
# Written by panel init: when the phone boots, Termux is kept awake, runit starts every service and the panel
# watchdog checks once that runit is up. One line per boot goes to the log (panel doctor reads it).
LOG="${bootLogPath(p)}"
${bin}/mkdir -p "${p.logdir}"
if [ -f "$LOG" ] && [ "$(($(${bin}/wc -c < "$LOG")))" -gt ${BOOT_LOG_MAX_BYTES} ]; then ${bin}/mv -f "$LOG" "$LOG.1"; fi
echo "$(${bin}/date +%s) $(${bin}/date '+%F %T') boot: $(/system/bin/uptime 2>&1)" >> "$LOG"
${bin}/timeout -k 2 ${WAKE_LOCK_TIMEOUT_SEC} ${bin}/termux-wake-lock </dev/null >/dev/null 2>&1
export SVDIR="${p.svdir}" LOGDIR="${p.logdir}"
${sshdBlock(p)}${bin}/timeout -k 2 ${DAEMON_TIMEOUT_SEC} ${bin}/service-daemon start </dev/null >/dev/null 2>&1
W="${watchdogFile(p)}"
if [ -x "$W" ]; then ${bin}/timeout -k 2 ${WATCHDOG_TIMEOUT_SEC} "$W" </dev/null >/dev/null 2>&1; fi
exit 0
`;
};

/**
 * Comment lines of earlier shipped boot scripts (0.5.1; 0.6.0 up to 0.7.0): the rest of those scripts was the same.
 * A file equal to one of them, rendered with this phone's paths, is ours and outdated: init rewrites it (watchdog
 * step); anything else that is not the current text is left alone. A release that changes bootScript adds the
 * previous comment here (or the whole previous text when more than the comment changed).
 */
const OLD_BOOT_COMMENTS = [
  "# Ditulis oleh panel init: saat HP menyala, Termux dijaga tetap hidup dan runit menyalakan semua layanan.",
  "# Written by panel init: when the phone boots, Termux is kept awake and runit starts every service.",
];
const oldBootScript = (p: CliPaths, comment: string) =>
  `#!${p.prefix}/bin/sh
${comment}
${p.prefix}/bin/termux-wake-lock
export SVDIR="${p.svdir}" LOGDIR="${p.logdir}"
exec ${p.prefix}/bin/service-daemon start
`;

/** ~/.termux/boot/panel-termux: absent, the current text, a known older one of ours, or anything else. */
export function classifyBootScript(p: CliPaths): { file: string; kind: "missing" | "current" | "old" | "custom" } {
  const file = join(probePaths(p).bootDir, BOOT_SCRIPT);
  if (!existsSync(file)) return { file, kind: "missing" };
  const text = readFileSync(file, "utf8");
  if (text === bootScript(p)) return { file, kind: "current" };
  return { file, kind: OLD_BOOT_COMMENTS.some((c) => text === oldBootScript(p, c)) ? "old" : "custom" };
}

/** What step 9 found: boot scripts that start the services, and whether the Termux:Boot app is installed (null = unknown). */
export type BootState = { starters: string[]; app: boolean | null; restriction?: ChildProcessState };

const restrictionHint = () =>
  tr(
    "Android will kill the server: turn on Developer options → Disable child process restrictions (panel docs android)",
    "Android akan mematikan server: nyalakan Opsi pengembang → Disable child process restrictions (panel docs android)",
  );

/** Android starts no boot script of an app that was never opened (termux-boot README). */
const openBootOnce = () =>
  tr(
    "Open the Termux:Boot app once: until then Android does not run the boot script",
    "Buka aplikasi Termux:Boot sekali: sebelum itu Android tidak menjalankan skrip boot",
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
    else if (ctx.mode === "fresh") ctx.state.manual.push(openBootOnce());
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
