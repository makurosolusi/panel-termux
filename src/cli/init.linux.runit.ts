// Linux init step "runit": runsvdir runs as the invoking user under a systemd unit (panel-termux.service), supervising
// `<varDir>/service`; the panel and its sites are ordinary runit services from there on, as on Termux. Only the
// unit file, its enable and the daemon-reload need root.
import { mkdirSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import type { CliHost } from "./cli.host";
import { tr } from "./cli.locale";
import { CliExit } from "./cli.output";
import { asRoot, assertSafeUser, installRootFile } from "./init.linux.root";
import { daemonAlive, INIT_TIMING, type InitTiming, waitFor } from "./init.runit";
import { defineStep, INIT_EXIT, type InitContext, type PlanLine } from "./init.types";

/** systemd unit that keeps runsvdir alive. */
export const UNIT_NAME = "panel-termux.service";
export const UNIT_PATH = `/etc/systemd/system/${UNIT_NAME}`;
const SYSTEMD_RUN_DIR = "/run/systemd/system";
const SH = "/usr/bin/sh";

/** Characters that systemd would expand, split or quote inside Environment= and ExecStart= (specifiers, `$`, quotes). */
const UNSAFE_UNIT_PATH = /[\s%$"'\\]/;

/** Refuses a path the unit cannot carry verbatim (exit 1, before any file is written). */
function assertUnitSafePath(path: string): void {
  if (!UNSAFE_UNIT_PATH.test(path)) return;
  throw new CliExit(
    INIT_EXIT.failed,
    tr(
      `The path ${JSON.stringify(path)} has a space, quote, backslash, $ or % that the systemd unit cannot hold.`,
      `Path ${JSON.stringify(path)} punya spasi, kutip, backslash, $ atau % yang tidak bisa dimuat unit systemd.`,
    ),
    tr(
      "run init as a user whose home folder has a plain path",
      "jalankan init sebagai pengguna dengan folder home berpath biasa",
    ),
  );
}

/**
 * Unit text for `user`. systemd expands `$VAR` and turns `$$` into `$` in ExecStart, so the shell's `$$`, `$0`, `$1` are
 * written `$$$$`, `$$0`, `$$1`. The shell records its pid (it becomes runsvdir's through exec) for daemonAlive.
 * runsvdir is found through systemd's default PATH (Debian keeps it in /usr/bin or /usr/sbin by release).
 */
export function renderUnit(host: CliHost, user: string): string {
  assertSafeUser(user);
  const { home, varDir, svdir, logdir } = host.paths;
  for (const path of [home, varDir, svdir, logdir]) assertUnitSafePath(path);
  const pidFile = join(varDir, "run", "service-daemon.pid");
  return `[Unit]
Description=panel-termux runit supervisor (panel, sites, cloudflared)
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
User=${user}
Environment=HOME=${home}
Environment=SVDIR=${svdir}
Environment=LOGDIR=${logdir}
ExecStart=${SH} -c 'echo $$$$ > "$$0"; exec runsvdir -P "$$1"' ${pidFile} ${svdir}
Restart=always

[Install]
WantedBy=multi-user.target
`;
}

/** What the step found. `blocker` = why it cannot run here (no systemd / no /usr/bin/sh). */
export type LinuxRunitState = { blocker: string | null; unitSame: boolean; enabled: boolean; alive: boolean };

const ok = async (ctx: InitContext, tool: string, args: string[]) => (await ctx.host.exec(tool, args)).code === 0;

const fail = (what: string, code: number) =>
  new CliExit(
    INIT_EXIT.failed,
    tr(`${what} failed (code ${code}).`, `${what} gagal (kode ${code}).`),
    tr(`see: systemctl status ${UNIT_NAME}`, `lihat: systemctl status ${UNIT_NAME}`),
  );

async function blocker(ctx: InitContext): Promise<string | null> {
  if (!(await ok(ctx, "test", ["-d", SYSTEMD_RUN_DIR])))
    return tr(
      "This system does not run systemd (no /run/systemd/system)",
      "Sistem ini tidak memakai systemd (tidak ada /run/systemd/system)",
    );
  if (!(await ok(ctx, "test", ["-x", SH]))) return tr(`${SH} is missing`, `${SH} tidak ada`);
  return null;
}

/** Step "runit" for Linux with `timing` (tests shorten the waits). */
export const createLinuxRunitStep = (timing: InitTiming = INIT_TIMING) =>
  defineStep<LinuxRunitState>({
    id: "runit",
    async detect(ctx) {
      const why = await blocker(ctx);
      if (why) return { blocker: why, unitSame: false, enabled: false, alive: false };
      const cur = await ctx.host.exec("cat", [UNIT_PATH]);
      return {
        blocker: null,
        unitSame: cur.code === 0 && cur.stdout === renderUnit(ctx.host, userInfo().username),
        enabled: await ok(ctx, "systemctl", ["is-enabled", UNIT_NAME]),
        alive: daemonAlive(ctx.host),
      };
    },
    plan(ctx, s): PlanLine[] {
      if (s.blocker)
        return [
          {
            kind: "error",
            text: s.blocker,
            hint: tr(
              "panel on Linux needs Debian 12+ or Ubuntu 22.04+ with systemd",
              "panel di Linux butuh Debian 12+ atau Ubuntu 22.04+ dengan systemd",
            ),
            blocks: true,
          },
        ];
      const root: PlanLine[] =
        ctx.host.proc.uid === 0
          ? [
              {
                kind: "warning",
                text: tr(
                  "Running as root: the panel and every site will run as root",
                  "Berjalan sebagai root: panel dan semua situs akan berjalan sebagai root",
                ),
                hint: tr(
                  "a normal user is recommended; run init as that user",
                  "disarankan pengguna biasa; jalankan init sebagai pengguna itu",
                ),
              },
            ]
          : [];
      if (s.unitSame && s.enabled && s.alive) return root;
      return [
        ...root,
        {
          kind: "action",
          text: tr(
            `Setting up runit as the systemd service ${UNIT_NAME} (runs as you, starts at boot)`,
            `Menyiapkan runit sebagai layanan systemd ${UNIT_NAME} (jalan sebagai kamu, menyala saat boot)`,
          ),
        },
      ];
    },
    async apply(ctx, s) {
      const { varDir } = ctx.host.paths;
      for (const d of ["service", "log", "run", "tmp"]) mkdirSync(join(varDir, d), { recursive: true });
      if (!s.unitSame) {
        const rc = await installRootFile(ctx.host, renderUnit(ctx.host, userInfo().username), UNIT_PATH);
        if (rc !== 0) throw fail(`installing ${UNIT_PATH}`, rc);
        ctx.state.changed.push(UNIT_PATH);
        const reload = await asRoot(ctx.host, "systemctl", ["daemon-reload"]);
        if (reload.code !== 0) throw fail("systemctl daemon-reload", reload.code);
      }
      // a changed unit under a running daemon needs a restart to take effect; `enable --now` alone would not
      const restart = !s.unitSame && s.alive;
      const cmds = restart
        ? [
            ["enable", UNIT_NAME],
            ["restart", UNIT_NAME],
          ]
        : [["enable", "--now", UNIT_NAME]];
      for (const args of cmds) {
        const r = await asRoot(ctx.host, "systemctl", args);
        if (r.code !== 0) throw fail(`systemctl ${args.join(" ")}`, r.code);
      }
      if (!(await waitFor(() => daemonAlive(ctx.host), timing.daemonMs, timing.pollMs)))
        throw new CliExit(
          INIT_EXIT.needsUser,
          tr(`runit did not start under ${UNIT_NAME}.`, `runit tidak menyala di bawah ${UNIT_NAME}.`),
          tr(
            `see: journalctl -u ${UNIT_NAME}, then run: ${ctx.resumeCommand()}`,
            `lihat: journalctl -u ${UNIT_NAME}, lalu jalankan: ${ctx.resumeCommand()}`,
          ),
        );
      ctx.out.check("ok", tr("runit is running", "runit berjalan"));
    },
  });

/** Step "runit" for Linux. */
export const linuxRunitStep = createLinuxRunitStep();
