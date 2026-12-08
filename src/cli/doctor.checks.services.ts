// Service checks of `panel doctor` (split from doctor.checks.ts): one row per runit service of the probe.
import type { DoctorBootstrapKey, DoctorCheck, DoctorState } from "../shared/doctor.types";
import { tr } from "./cli.locale";
import { group, make, reinstall } from "./doctor.checks.base";
import type { DoctorProbe } from "./doctor.probe";

/** State and next step when a runit service is down (postgres has a start button in the UI). */
const SVC_DOWN: Record<keyof DoctorProbe["services"], [DoctorState, () => string]> = {
  panel: ["error", () => tr("run: panel service start panel", "jalankan: panel service start panel")],
  cloudflared: [
    "error",
    () =>
      tr(
        "run: panel service start cloudflared (panel docs cloudflare)",
        "jalankan: panel service start cloudflared (panel docs cloudflare)",
      ),
  ],
  postgres: [
    "warning",
    () => tr("open the Services page, press Start postgres", "buka halaman Layanan, tekan Jalankan postgres"),
  ],
};

/**
 * The safe way out when services run without their runsv (POCO 2026-11-29): a new runsvdir would make their new
 * runsv crash-loop (port, postmaster.pid, agent socket in use), so reboot instead; never kill sshd (the way in).
 * Shared by doctor and init.
 */
export const orphanFix = (): string =>
  tr(
    "reboot the phone: the Termux:Boot script starts every service under runit again. Before that, turn on Developer options → Disable child process restrictions and set Termux, Termux:Boot and Termux:API battery to Unrestricted with Autostart on. Until the reboot, do not open new Termux sessions or interactive ssh logins (each login shell runs service-daemon start from $PREFIX/etc/profile.d/start-services.sh) and do not run service-daemon or sv by hand",
    "nyalakan ulang HP: skrip Termux:Boot menyalakan lagi semua layanan lewat runit. Sebelumnya, nyalakan Opsi pengembang → Disable child process restrictions dan atur baterai Termux, Termux:Boot, dan Termux:API ke Tanpa batasan dengan Autostart menyala. Sampai HP dinyalakan ulang, jangan buka sesi Termux baru atau login ssh interaktif (tiap login shell menjalankan service-daemon start dari $PREFIX/etc/profile.d/start-services.sh) dan jangan jalankan service-daemon atau sv secara manual",
  );

/** Next step when Android killed runit's processes (doctor's runit and Android rows). */
export const childRestrictionsFix = (): string =>
  tr(
    "turn on Developer options → Disable child process restrictions, then reboot the phone (panel docs android)",
    "nyalakan Opsi pengembang → Disable child process restrictions, lalu nyalakan ulang HP (panel docs android)",
  );

/** Label of the orphan row (doctor) and of init's refusal: which services run or sit without runsv. */
export function unsupervisedLabel(list: DoctorProbe["unsupervised"]): string {
  const orphans = list.filter((u) => u.orphan).map((u) => u.name);
  const names = list.map((u) => u.name).join(", ");
  return orphans.length > 0
    ? tr(
        `Services run without runit (Android stopped their runsv): ${orphans.join(", ")}`,
        `Layanan berjalan tanpa runit (Android menghentikan runsv-nya): ${orphans.join(", ")}`,
      )
    : tr(
        `runit no longer supervises: ${names} (Android stopped their runsv)`,
        `runit tidak lagi mengawasi: ${names} (Android menghentikan runsv-nya)`,
      );
}

/** runit row: a runsvdir killed after it started (or orphans) names the Android setting, never "reopen Termux". */
function daemonCheck(p: DoctorProbe): DoctorCheck {
  if (p.daemonAlive) return make("layanan", "service_daemon", "ok", tr("runit is running", "runit berjalan"));
  if (p.daemonKilled)
    return make(
      "layanan",
      "service_daemon",
      "error",
      tr(
        "runit (service-daemon) was stopped by Android after it started",
        "runit (service-daemon) dihentikan Android setelah menyala",
      ),
      // with orphans the services_unsupervised row carries the whole safe fix
      p.unsupervised.some((u) => u.orphan) ? null : childRestrictionsFix(),
    );
  // stopped on purpose, or a reboot without Termux:Boot: every `stat` is stale then, nothing outlived runsvdir
  return make(
    "layanan",
    "service_daemon",
    "error",
    tr("runit (service-daemon) is not running", "runit (service-daemon) tidak berjalan"),
    tr(
      "reopen Termux; if it stays down, see panel docs android",
      "buka ulang Termux; bila tetap mati, lihat panel docs android",
    ),
  );
}

/**
 * Whether the missing runsv are Android's doing (services_unsupervised row): an orphan outlived its runsv, or runsvdir
 * runs and still lacks one. With runsvdir simply not running every `supervise/stat` is stale (it survives a reboot
 * and `service-daemon stop`), so that is the runit row's business, not this one.
 */
export const runsvKilled = (p: DoctorProbe): boolean => p.daemonAlive || p.unsupervised.some((u) => u.orphan);

/** Checks of the `layanan` group: one row per runit service in the probe. */
export function serviceChecks(p: DoctorProbe): DoctorCheck[] {
  const l = group("layanan");
  const daemon = daemonCheck(p);
  const killed = runsvKilled(p);
  const svc = (key: DoctorBootstrapKey, name: keyof DoctorProbe["services"]) => {
    const s = p.services[name];
    const [state, hint] = SVC_DOWN[name];
    if (s === null)
      return make(
        "layanan",
        key,
        state,
        tr(`The ${name} service is not set up in runit`, `Layanan ${name} belum dipasang di runit`),
        reinstall(),
      );
    // runit not running and nothing orphaned: a plain "not running", the runit row's hint starts it again
    if (s.state === "unsupervised" && !killed)
      return make("layanan", key, state, tr(`${name} is not running`, `${name} tidak berjalan`), daemon.hint);
    // runsv gone: `stat` still says "run" (the 0.6.2 false green); the services_unsupervised row has the fix
    if (s.state === "unsupervised")
      return make(
        "layanan",
        key,
        "error",
        s.pid !== null
          ? tr(`${name} runs without runit (no runsv)`, `${name} berjalan tanpa runit (tanpa runsv)`)
          : tr(`${name} is not supervised by runit (no runsv)`, `${name} tidak diawasi runit (tanpa runsv)`),
      );
    return l(key, s.state === "run", tr(`${name} is running`, `${name} berjalan`), [
      state,
      tr(`${name} is not running`, `${name} tidak berjalan`),
      hint(),
    ]);
  };
  const out = [
    daemon,
    ...(killed && p.unsupervised.length > 0
      ? [make("layanan", "services_unsupervised", "error", unsupervisedLabel(p.unsupervised), orphanFix())]
      : []),
    svc("svc_panel", "panel"),
    l("pm2_present", !p.pm2Present, tr("pm2 does not supervise sites", "pm2 tidak mengawasi situs"), [
      "error",
      tr(
        "pm2 still runs here: the sites would start twice and the panel starts none",
        "pm2 masih berjalan di sini: situs akan menyala dua kali dan panel tidak menyalakan satu pun",
      ),
      tr("run: panel move-sites (then panel docs pm2)", "jalankan: panel move-sites (lalu panel docs pm2)"),
    ]),
    l(
      "sites_supervised",
      p.sites.unsupervised.length === 0,
      tr(`Sites run under runit (${p.sites.total})`, `Situs berjalan di bawah runit (${p.sites.total})`),
      [
        "error",
        tr(
          `Sites without runit (no runsv): ${p.sites.unsupervised.join(", ")}`,
          `Situs tanpa runit (tanpa runsv): ${p.sites.unsupervised.join(", ")}`,
        ),
        orphanFix(),
      ],
    ),
    svc("svc_cloudflared", "cloudflared"),
    svc("svc_postgres", "postgres"),
  ];
  if (p.packages.cloudflared === "installed") {
    // D5: the package ships `down`; with a configured tunnel that means every site is offline after a reboot.
    out.push(
      l(
        "cloudflared_down_file",
        !p.cfDownFile,
        tr("cloudflared starts automatically", "cloudflared menyala otomatis"),
        [
          p.cfConfig !== null ? "error" : "warning",
          tr(
            "cloudflared does not start automatically (there is a down file)",
            "cloudflared tidak menyala otomatis (ada file down)",
          ),
          tr(
            "usually caused by pkg upgrade; follow panel docs packages",
            "biasanya akibat pkg upgrade; ikuti panel docs packages",
          ),
        ],
      ),
    );
    if (p.cfRunScript !== null)
      out.push(
        l(
          "cloudflared_run_script",
          !p.cfRunScript.includes("--token-file"),
          tr("The cloudflared run script uses the local tunnel", "Run script cloudflared memakai tunnel lokal"),
          [
            "warning",
            tr(
              "The cloudflared run script is still the package template",
              "Run script cloudflared masih template paket",
            ),
            "panel docs packages",
          ],
        ),
      );
  }
  // SSH is optional: only checked when sshd is in use (runit runs it, or the user started one by hand), else the
  // package's default `down` file would warn on every phone that never used SSH. A warning, not an error: the panel
  // keeps running, but after a reboot the user loses their way in.
  // An orphaned sshd (runsv gone) is the services_unsupervised row's business, not a boot setting.
  if ((p.sshd.supervised || p.sshd.manual) && !p.unsupervised.some((u) => u.name === "sshd"))
    out.push(
      l(
        "sshd_boot",
        p.sshd.supervised && !p.sshd.down,
        tr("sshd starts automatically when the phone boots", "sshd menyala otomatis saat HP hidup"),
        [
          "warning",
          p.sshd.down
            ? tr(
                "sshd will not start when the phone boots (the sshd service has a down file)",
                "sshd tidak menyala saat HP hidup (layanan sshd punya file down)",
              )
            : tr(
                "sshd runs by hand, not under runit: it will not start when the phone boots",
                "sshd berjalan manual, bukan lewat runit: tidak menyala saat HP hidup",
              ),
          tr(
            "run: panel init --ssh-key <key file, https URL or -> (removes the down file, puts sshd under runit)",
            "jalankan: panel init --ssh-key <file kunci, URL https atau -> (menghapus file down, sshd ikut runit)",
          ),
        ],
      ),
    );
  if (p.packages.postgresql === "installed")
    out.push(
      l("postgres_initdb", p.pgDataMajor !== null, tr("PostgreSQL data exists", "Data PostgreSQL sudah dibuat"), [
        "warning",
        tr("PostgreSQL data has not been created yet (initdb)", "Data PostgreSQL belum dibuat (initdb)"),
        reinstall(),
      ]),
    );
  return out;
}
