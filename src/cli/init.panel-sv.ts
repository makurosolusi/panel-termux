// Init step 6 "panel-sv" (PLAN/07 §4.1 row 6, E18, C23): the panel's runit folder from the embedded
// deploy/sv/panel/run. An existing run script is replaced only when it is a known old template (kept as
// run.bak-<version>, also in upgrade mode); a custom one only gets a warning. On an existing install it also adds the
// panel's `finish` (back-off, PLAN/11 §7) and swaps the package's svlogger link in log/run for ours, for the panel
// and for a cloudflared folder whose run script is ours (by rename, never through the link into the package file).
import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
// @ts-expect-error TS2307: as below.
import PANEL_FINISH from "../../deploy/sv/panel/finish" with { type: "text" };
// @ts-expect-error TS2307: Bun embeds the shipped run script as text (`type: "text"`); tsc has no module for it.
import PANEL_RUN from "../../deploy/sv/panel/run" with { type: "text" };
import { writeAtomic } from "../server/sites/site.files";
import { tr } from "./cli.locale";
import { installServiceDir, logRun, renderTemplate, svloggerPath } from "./init.runit";
import { defineStep, type InitContext, type PlanLine } from "./init.types";

/** Current template (embedded at build). */
export const PANEL_RUN_TEMPLATE = PANEL_RUN as string;

/**
 * md5 of earlier shipped deploy/sv/panel/run versions → version label used in `run.bak-<label>` (E18). A release
 * that changes the template adds the previous template's md5 here (`git show <tag>:deploy/sv/panel/run | md5`).
 */
export const OLD_PANEL_RUN_MD5: Readonly<Record<string, string>> = {
  "17778486c486a7ba2f48f02e78d08f1f": "0.5.0", // 0.3.0, 0.4.0, 0.5.0 (install-phone.sh; sha256 6587514f…), what POCO runs
};

/** md5 hex of `data`. */
export const md5 = (data: string | Uint8Array) => new Bun.CryptoHasher("md5").update(data).digest("hex");

/** What step 6 found: no folder, our current run script, a known old one (`oldVersion`), or anything else. */
export type PanelSvState = {
  dir: string;
  kind: "missing" | "current" | "old" | "custom";
  oldVersion?: string;
  /** The panel folder has no `finish` yet. */
  finishMissing?: boolean;
  /** `log/run` files that are still the package's svlogger link (panel, and cloudflared when its run is ours). */
  logLinks?: string[];
};

/** Marker our cloudflared run script carries (init.tunnel.service.ts); a hand-made or package one is left alone. */
const CF_OURS = "panel init: tunnel";

/** `<dir>/log/run` when it is the package's svlogger link. */
function loggerLink(ctx: InitContext, dir: string): string[] {
  const log = join(dir, "log", "run");
  if (lstatSync(log, { throwIfNoEntry: false })?.isSymbolicLink() !== true) return [];
  return resolve(dirname(log), readlinkSync(log)) === svloggerPath(ctx.host) ? [log] : [];
}

function extras(ctx: InitContext, dir: string): Pick<PanelSvState, "finishMissing" | "logLinks"> {
  const cf = join(ctx.host.paths.svdir, "cloudflared");
  const cfRun = join(cf, "run");
  const cfOurs = existsSync(cfRun) && readFileSync(cfRun, "utf8").includes(CF_OURS);
  return {
    finishMissing: !existsSync(join(dir, "finish")),
    logLinks: [...loggerLink(ctx, dir), ...(cfOurs ? loggerLink(ctx, cf) : [])],
  };
}

/** Run script of this host (Termux: the template itself). */
const panelRun = (ctx: InitContext) => renderTemplate(PANEL_RUN_TEMPLATE, ctx.host);

/** Reads `$SVDIR/panel/run` and classifies it. */
export function classifyPanelRun(ctx: InitContext): PanelSvState {
  const dir = join(ctx.host.paths.svdir, "panel");
  const run = join(dir, "run");
  if (!existsSync(dir)) return { dir, kind: "missing" };
  if (!existsSync(run)) return { dir, kind: "custom" };
  const bytes = readFileSync(run);
  if (bytes.equals(Buffer.from(panelRun(ctx)))) return { dir, kind: "current", ...extras(ctx, dir) };
  const oldVersion = OLD_PANEL_RUN_MD5[md5(bytes)];
  return oldVersion ? { dir, kind: "old", oldVersion, ...extras(ctx, dir) } : { dir, kind: "custom" };
}

/** Step 6 (§4.1). */
export const panelSvStep = defineStep<PanelSvState>({
  id: "panel-sv",
  detect: async (ctx) => classifyPanelRun(ctx),
  plan(ctx, s): PlanLine[] {
    const run = join(s.dir, "run");
    const more: PlanLine[] =
      s.finishMissing || s.logLinks?.length
        ? [
            {
              kind: "action",
              text: tr(
                "Adding the panel service back-off (finish) and its own log/run (replaces the package's svlogger link)",
                "Menambah back-off layanan panel (finish) dan log/run sendiri (mengganti link svlogger paket)",
              ),
            },
          ]
        : [];
    if (s.kind === "old")
      return [
        ...more,
        {
          kind: "action",
          text: tr(
            `Updating the panel service run script (the old one is kept as run.bak-${s.oldVersion})`,
            `Memperbarui run script layanan panel (yang lama disimpan sebagai run.bak-${s.oldVersion})`,
          ),
        },
      ];
    if (s.kind === "custom")
      return [
        {
          kind: "warning",
          text: tr(
            `The panel service run script (${run}) was not made by the panel; left unchanged`,
            `Run script layanan panel (${run}) bukan buatan panel; tidak diubah`,
          ),
          hint: tr(
            `if the panel does not start, move the folder ${s.dir} away and run panel init again`,
            `bila panel tidak menyala, pindahkan folder ${s.dir} lalu jalankan lagi panel init`,
          ),
        },
      ];
    if (s.kind === "current") return more;
    // C23: upgrade mode only refreshes a known old run script; a missing service is reported for the next run.
    if (ctx.mode === "upgrade")
      return [
        {
          kind: "warning",
          text: tr("The panel service is not installed in runit yet", "Layanan panel belum dipasang di runit"),
        },
      ];
    return [
      {
        kind: "action",
        text: tr(
          "Installing the panel service in runit (starts automatically when the phone boots)",
          "Memasang layanan panel di runit (menyala otomatis setelah HP hidup)",
        ),
      },
    ];
  },
  async apply(ctx, s) {
    if (s.kind === "missing") {
      // `down` until step 10 checked .env and starts it, so runsv never starts a half-configured panel.
      installServiceDir(ctx, "panel", panelRun(ctx), true, [
        { path: "finish", mode: 0o755, data: renderTemplate(PANEL_FINISH as string, ctx.host) },
        { path: "log/run", mode: 0o755, data: logRun(ctx.host) },
      ]);
      ctx.out.check(
        "ok",
        tr(
          "Panel service installed in runit (it starts at the last step)",
          "Layanan panel terpasang di runit (menyala di langkah terakhir)",
        ),
      );
      return;
    }
    if (s.finishMissing) {
      writeAtomic(join(s.dir, "finish"), renderTemplate(PANEL_FINISH as string, ctx.host), { mode: 0o755 });
      ctx.state.changed.push(join(s.dir, "finish"));
    }
    for (const log of s.logLinks ?? []) {
      writeAtomic(log, logRun(ctx.host), { mode: 0o755 }); // rename: the link's target (a package file) stays untouched
      ctx.state.changed.push(log);
    }
    if (s.kind !== "old") return;
    const run = join(s.dir, "run");
    const bak = `${run}.bak-${s.oldVersion}`;
    writeAtomic(bak, readFileSync(run), { mode: 0o755 });
    writeAtomic(run, panelRun(ctx), { mode: 0o755 });
    ctx.state.changed.push(run, bak);
    ctx.out.check(
      "ok",
      tr(
        `Panel service run script updated; the old one: ${bak}`,
        `Run script layanan panel diperbarui; yang lama: ${bak}`,
      ),
    );
  },
});
