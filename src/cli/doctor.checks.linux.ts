// Bootstrap checks of `panel doctor` on plain Linux (Debian/Ubuntu + systemd): the Termux/Android rows are dropped, the
// panel/tunnel/service rows are the shared ones. systemd runs runsvdir (unit panel-termux) as the invoking user.
import type { DoctorBootstrapKey, DoctorCheck, DoctorState } from "../shared/doctor.types";
import { tr } from "./cli.locale";
import { group, make } from "./doctor.checks.base";
import { panelChecks, tunnelChecks } from "./doctor.checks.panel";
import { serviceChecks } from "./doctor.checks.services";
import { type DoctorProbe, type PackageState, SYSTEMD_UNIT } from "./doctor.probe";

const SUPPORTED_ARCH = ["arm64", "x64"];
const MB = 1024 * 1024;
const DISK_ERROR_BYTES = 400 * MB;
const DISK_WARN_BYTES = 1024 * MB;
const gb = (bytes: number) => `${(bytes / 1024 / MB).toFixed(1)} GB`;
/** Rows of the shared service group that only make sense under Termux (Android killer, termux-services daemon, sshd). */
const TERMUX_ONLY = new Set(["service_daemon", "services_unsupervised", "sshd_boot", "postgres_initdb"]);

function packageChecks(p: DoctorProbe, runit: PackageState): DoctorCheck[] {
  const k = group("paket");
  const apt = (key: DoctorBootstrapKey, name: string, s: PackageState, state: DoctorState) =>
    k(key, s === "installed", name, [
      state,
      s === "broken"
        ? tr(`${name} is installed incompletely`, `${name} terpasang tidak lengkap`)
        : tr(`${name} is not installed`, `${name} belum terpasang`),
      tr(`run: sudo apt-get install -y ${name}`, `jalankan: sudo apt-get install -y ${name}`),
    ]);
  return [
    apt("pkg_runit", "runit", runit, "error"),
    apt("pkg_util_linux", "util-linux", p.packages["util-linux"], "error"),
    apt("pkg_postgresql", "postgresql", p.packages.postgresql, "warning"),
    apt("pkg_cloudflared", "cloudflared", p.packages.cloudflared, "error"),
  ];
}

function systemdChecks(l: NonNullable<DoctorProbe["linux"]>): DoctorCheck[] {
  const g = group("layanan");
  const unit = SYSTEMD_UNIT;
  const out: DoctorCheck[] = [];
  if (l.enabled === "nobus")
    out.push(
      make(
        "layanan",
        "systemd_unit",
        "warning",
        tr(
          `systemd unit ${unit} cannot be checked (no system bus)`,
          `unit systemd ${unit} tidak bisa dicek (tidak ada system bus)`,
        ),
        tr(
          "systemctl cannot reach the system bus; install and start dbus (sudo apt-get install -y dbus)",
          "systemctl tidak bisa menjangkau system bus; pasang dan jalankan dbus (sudo apt-get install -y dbus)",
        ),
      ),
    );
  else if (l.enabled === null)
    out.push(
      make(
        "layanan",
        "systemd_unit",
        "info",
        tr("systemd cannot be checked (no systemctl)", "systemd tidak bisa dicek (tidak ada systemctl)"),
      ),
    );
  else
    out.push(
      g(
        "systemd_unit",
        l.enabled === "enabled",
        tr(`systemd unit ${unit} is enabled`, `unit systemd ${unit} aktif saat boot`),
        [
          "error",
          l.enabled === "missing"
            ? tr(`The systemd unit ${unit} is not installed`, `Unit systemd ${unit} belum terpasang`)
            : tr(`The systemd unit ${unit} is not enabled`, `Unit systemd ${unit} belum diaktifkan saat boot`),
          l.enabled === "missing"
            ? tr("run: panel init", "jalankan: panel init")
            : tr(`run: sudo systemctl enable ${unit}`, `jalankan: sudo systemctl enable ${unit}`),
        ],
      ),
    );
  if (l.active === null)
    out.push(
      make(
        "layanan",
        "systemd_active",
        "info",
        l.enabled === "nobus"
          ? tr(
              `${unit} state cannot be read (no system bus)`,
              `status ${unit} tidak bisa dibaca (tidak ada system bus)`,
            )
          : tr(`${unit} state cannot be read (no systemctl)`, `status ${unit} tidak bisa dibaca (tidak ada systemctl)`),
      ),
    );
  else
    out.push(
      g(
        "systemd_active",
        l.active,
        tr(`${unit} is running (runit under systemd)`, `${unit} berjalan (runit di bawah systemd)`),
        [
          "error",
          tr(`The systemd unit ${unit} is not running`, `Unit systemd ${unit} tidak berjalan`),
          tr(`run: sudo systemctl start ${unit}`, `jalankan: sudo systemctl start ${unit}`),
        ],
      ),
    );
  out.push(
    g("running_as_root", !l.root, tr("Running as a normal user", "Berjalan sebagai user biasa"), [
      "warning",
      tr(
        "Running as root: the panel and its sites would run with full system access",
        "Berjalan sebagai root: panel dan situsnya berjalan dengan akses penuh ke sistem",
      ),
      tr(
        "use a normal user for the panel (create one with: adduser panel)",
        "pakai user biasa untuk panel (buat dengan: adduser panel)",
      ),
    ]),
  );
  return out;
}

/** Bootstrap checks for a plain-Linux probe (`p.linux` set), in print order. */
export function linuxChecks(p: DoctorProbe): DoctorCheck[] {
  const l = p.linux;
  if (!l) throw new Error("doctor: linux checks need the linux probe facts");
  const k = group("paket");
  const free = p.freeBytes;
  return [
    k("arch_supported", SUPPORTED_ARCH.includes(p.arch), tr(`Architecture ${p.arch}`, `Arsitektur ${p.arch}`), [
      "error",
      tr(
        `Architecture ${p.arch} is not supported (arm64 or x64)`,
        `Arsitektur ${p.arch} tidak didukung (arm64 atau x64)`,
      ),
      null,
      { arch: p.arch },
    ]),
    free === null
      ? make("paket", "disk_free", "info", tr("Free space cannot be read", "Ruang kosong tidak bisa dibaca"))
      : k("disk_free", free >= DISK_WARN_BYTES, tr(`Free space ${gb(free)}`, `Ruang kosong ${gb(free)}`), [
          free < DISK_ERROR_BYTES ? "error" : "warning",
          tr(`Only ${gb(free)} of free space left`, `Ruang kosong tinggal ${gb(free)}`),
          tr("free up at least 1 GB of disk space", "kosongkan ruang disk minimal 1 GB"),
        ]),
    ...packageChecks(p, l.runit),
    ...(p.container ? [] : systemdChecks(l)),
    ...serviceChecks(p).filter((c) => !TERMUX_ONLY.has(c.key)),
    ...panelChecks(p),
    ...tunnelChecks(p),
    make(
      "manual",
      "cloudflare_access",
      "info",
      tr(
        "Cloudflare Access for /dev is checked in Administration → Set up Panel Termux (panel docs cloudflare)",
        "Cloudflare Access untuk /dev dicek di Administrasi → Penyiapan (panel docs cloudflare)",
      ),
    ),
  ];
}
