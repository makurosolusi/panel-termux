// Step 3a `ssh` (PLAN/07 §4.1, K22, C26, E12): only with `--ssh-key <https-url|file|->`. Adds public keys to
// ~/.ssh/authorized_keys (no duplicates, tmp + rename), a key-only sshd drop-in when the config allows one, and
// starts sshd under runit, right after runit and before the risky steps, so ssh works again early on a wiped phone.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import { basename, join } from "node:path";
import { DROP_IN_NAME } from "../server/ssh/sshd.keyonly";
import { probePaths } from "./cli.host";
import { tr } from "./cli.locale";
import { CliExit } from "./cli.output";
import { INIT_TIMING, type InitTiming, sv } from "./init.runit";
import { appendKeys, existingKeyIds, type PublicKey, parseKey } from "./init.ssh.keys";
import { loadKeys } from "./init.ssh.source";
import { defineStep, INIT_EXIT, type InitContext, type PlanLine } from "./init.types";

/** Termux sshd's port (openssh package default). */
export const SSHD_PORT = 8022;
/** Our drop-in (K22); written only when absent and sshd_config includes sshd_config.d. */
export { DROP_IN_NAME };

// File comment in English for every locale: a config file on the phone, not CLI output.
const DROP_IN = "# panel init --ssh-key: sign-in with a key only (PLAN/07 K22)\nPasswordAuthentication no\n";

/** Paths of the step, from the host's HOME/PREFIX/SVDIR. */
export function sshPaths(ctx: InitContext) {
  const { home, prefix, svdir } = ctx.host.paths;
  const etc = join(prefix, "etc", "ssh");
  return {
    sshDir: join(home, ".ssh"),
    authorizedKeys: join(home, ".ssh", "authorized_keys"),
    sshdConfig: join(etc, "sshd_config"),
    dropInDir: join(etc, "sshd_config.d"),
    dropIn: join(etc, "sshd_config.d", DROP_IN_NAME),
    hostKey: join(etc, "ssh_host_ed25519_key.pub"),
    service: join(svdir, "sshd"),
    down: join(svdir, "sshd", "down"),
  };
}

/**
 * Drop-in decision (K22, E12): `write` only when ours is absent, sshd_config includes sshd_config.d and nobody set
 * PasswordAuthentication; sshd_config itself is never edited. `no-config` = openssh not installed yet (decided again
 * before apply, after the package step).
 */
export type DropIn = "write" | "exists" | "user-set" | "no-include" | "no-config";
const readOr = (f: string) => (existsSync(f) ? readFileSync(f, "utf8") : "");
const SETS_PASSWORD = /^\s*PasswordAuthentication\s/im;

/** Reads sshd_config (+ its drop-ins) to decide the key-only drop-in. */
export function dropInDecision(p: ReturnType<typeof sshPaths>): DropIn {
  if (existsSync(p.dropIn)) return "exists";
  if (!existsSync(p.sshdConfig)) return "no-config";
  const config = readFileSync(p.sshdConfig, "utf8");
  const others = existsSync(p.dropInDir) ? readdirSync(p.dropInDir).map((f) => readOr(join(p.dropInDir, f))) : [];
  if ([config, ...others].some((t) => SETS_PASSWORD.test(t))) return "user-set";
  return /^\s*Include\s+\S*sshd_config\.d\//im.test(config) ? "write" : "no-include";
}

/**
 * What detect found. `upgrade` = step left for a later run (K21: upgrade never touches ssh). `manual` = pids of the
 * sshd started by hand (not under runit, e.g. from ~/.bashrc) on the configured port: `sv up` would crash-loop. More
 * than one pid = ambiguous, all are listed. `down` = the package's `down` file: runit would not start sshd at boot.
 */
export type SshState =
  | { upgrade: true }
  | {
      upgrade: false;
      keys: PublicKey[];
      add: PublicKey[];
      dropIn: DropIn;
      down: boolean;
      running: boolean;
      manual: number[];
    };

/**
 * Ports of sshd_config: every uncommented `Port` line, else the Termux default. Known limit: `Include` drop-ins
 * (sshd_config.d/*.conf) are not read for ports.
 */
const configuredPorts = (p: ReturnType<typeof sshPaths>): number[] => {
  const ports = [...readOr(p.sshdConfig).matchAll(/^\s*Port\s+(\d+)/gim)].map((m) => Number(m[1]));
  return ports.length > 0 ? ports : [SSHD_PORT];
};

/** Ports given on an sshd command line: `-p N`, `-pN`, `-o Port=N`, `-oPort=N` (they override the config). */
const cmdlinePorts = (cmdline: readonly string[]): number[] => {
  const ports: number[] = [];
  for (let i = 1; i < cmdline.length; i++) {
    const a = cmdline[i] ?? "";
    const v = a === "-p" || a === "-o" ? cmdline[++i] : /^-[po]./.test(a) ? a.slice(2) : undefined;
    const m = /^(?:Port\s*=\s*)?(\d+)$/i.exec(v ?? "");
    if (m) ports.push(Number(m[1]));
  }
  return ports;
};

/**
 * Our own listening sshd processes outside runit on a configured port (only asked when runit's sshd is not
 * running). Session children ("sshd: user@pts/0") are no listeners; ports on the command line override the config,
 * and a listener on ANY of the ports counts.
 */
const manualSshd = (ctx: InitContext, p: ReturnType<typeof sshPaths>): number[] => {
  const wanted = configuredPorts(p);
  return ctx.host.proc
    .list()
    .filter((q) => q.uid === ctx.host.proc.uid && basename(q.exe) === "sshd" && !q.cmdline[0]?.startsWith("sshd:"))
    .filter((q) => {
      const own = cmdlinePorts(q.cmdline);
      return (own.length > 0 ? own : wanted).some((n) => wanted.includes(n));
    })
    .map((q) => q.pid);
};

/**
 * True when sshd starts at boot (runit supervises a running sshd and there is no `down` file), or no sshd runs at
 * all, neither supervised nor by hand (nobody uses SSH; same rule as doctor). False = `init` prints how to enable it.
 */
export async function sshBootReady(ctx: InitContext): Promise<boolean> {
  const p = sshPaths(ctx);
  if (await svRunning(ctx, p)) return !existsSync(p.down);
  return manualSshd(ctx, p).length === 0;
}

const svRunning = async (ctx: InitContext, p: ReturnType<typeof sshPaths>): Promise<boolean> =>
  existsSync(p.service) && existsSync(probePaths(ctx.host.paths).sv)
    ? (await ctx.host.exec("sv", ["status", "sshd"])).stdout.startsWith("run:")
    : false;

const detect = async (ctx: InitContext): Promise<SshState> => {
  const src = ctx.args.sshKey;
  if (ctx.mode === "upgrade" || src === null) return { upgrade: true };
  const keys = await loadKeys(ctx, src);
  const p = sshPaths(ctx);
  const have = existingKeyIds(readOr(p.authorizedKeys));
  const running = await svRunning(ctx, p);
  return {
    upgrade: false,
    keys,
    add: keys.filter((k) => !have.has(k.id)),
    dropIn: dropInDecision(p),
    down: existsSync(p.down),
    running,
    manual: running ? [] : manualSshd(ctx, p),
  };
};

const BOOT_ACTION = () =>
  tr(
    "Make SSH start when the phone boots (remove the sshd down file)",
    "Buat SSH menyala saat HP hidup (hapus file down milik sshd)",
  );

const plan = (ctx: InitContext, s: SshState): PlanLine[] => {
  if (s.upgrade)
    return ctx.args.sshKey === null
      ? []
      : [
          {
            kind: "warning",
            text: tr("SSH is skipped during an upgrade", "SSH dilewati saat upgrade"),
            hint: tr(
              `run panel init --ssh-key ${ctx.args.sshKey} again after the upgrade`,
              `jalankan lagi panel init --ssh-key ${ctx.args.sshKey} setelah upgrade`,
            ),
          },
        ];
  const lines: PlanLine[] = [];
  if (s.add.length > 0) {
    const fps = s.add.map((k) => k.fingerprint).join(", ");
    lines.push({
      kind: "action",
      text: tr(
        `Add ${s.add.length} SSH ${s.add.length === 1 ? "key" : "keys"} to ~/.ssh/authorized_keys: ${fps}`,
        `Tambah ${s.add.length} kunci SSH ke ~/.ssh/authorized_keys: ${fps}`,
      ),
    });
  } else
    lines.push({
      kind: "ok",
      text: tr(`SSH keys already registered (${s.keys.length})`, `Kunci SSH sudah terdaftar (${s.keys.length})`),
    });
  if (s.dropIn === "write" || s.dropIn === "no-config")
    lines.push({
      kind: "action",
      text: tr("Turn off SSH password login (keys only)", "Matikan masuk SSH dengan kata sandi (hanya kunci)"),
    });
  if (s.manual.length > 0) {
    const pids = s.manual.join(", ");
    lines.push({
      kind: "warning",
      text: tr(
        `SSH was started by hand (pid ${pids}), not through runit; left as is`,
        `SSH sudah dinyalakan manual (pid ${pids}), bukan lewat runit; dibiarkan`,
      ),
      hint: tr(
        `to put it under runit now: kill ${s.manual.join(" ")}, then panel service start sshd`,
        `agar ikut runit sekarang: kill ${s.manual.join(" ")}, lalu panel service start sshd`,
      ),
    });
    if (s.down) lines.push({ kind: "action", text: BOOT_ACTION() });
  } else if (!s.running)
    lines.push({ kind: "action", text: tr(`Start SSH (port ${SSHD_PORT})`, `Nyalakan SSH (port ${SSHD_PORT})`) });
  else if (s.down) lines.push({ kind: "action", text: BOOT_ACTION() });
  return lines;
};

/** Writes authorized_keys via tmp + rename (700 dir, 600 file); returns the touched paths. */
function writeKeys(p: ReturnType<typeof sshPaths>, add: readonly PublicKey[]): string[] {
  const changed: string[] = [];
  if (!existsSync(p.sshDir)) {
    mkdirSync(p.sshDir, { mode: 0o700 });
    chmodSync(p.sshDir, 0o700); // mkdir's mode is masked by umask
    changed.push(p.sshDir);
  }
  const tmp = `${p.authorizedKeys}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, appendKeys(readOr(p.authorizedKeys), add), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, p.authorizedKeys);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw new Error(`write ${p.authorizedKeys} failed: ${(e as Error).message}`, { cause: e });
  }
  return [...changed, p.authorizedKeys];
}

const apply = async (ctx: InitContext, s: SshState, timing: InitTiming): Promise<void> => {
  if (s.upgrade) return;
  const { out, state } = ctx;
  const p = sshPaths(ctx);
  if (s.add.length > 0) {
    for (const k of s.add) out.line(`  ${k.fingerprint} (${k.type})`);
    const n = s.add.length;
    if (
      ctx.canAsk &&
      !(await ctx.prompt.confirm(tr(`Add these ${n} ${n === 1 ? "key" : "keys"}?`, `Tambahkan ${n} kunci ini?`), true))
    ) {
      out.line(tr("  SSH skipped: the keys were not added.", "  SSH dilewati: kunci tidak ditambahkan."));
      state.manual.push(
        tr(
          `SSH is not set up: run ${ctx.resumeCommand()} --ssh-key <the right key> again`,
          `SSH belum disiapkan: jalankan lagi ${ctx.resumeCommand()} --ssh-key <kunci yang benar>`,
        ),
      );
      return;
    }
    state.changed.push(...writeKeys(p, s.add));
  }
  if (s.dropIn === "write") {
    mkdirSync(p.dropInDir, { recursive: true });
    writeFileSync(p.dropIn, DROP_IN, { mode: 0o644 });
    state.changed.push(p.dropIn);
    if (s.running || s.manual.length > 0)
      state.manual.push(
        tr(
          "SSH: key-only login applies after sshd restarts (panel service restart sshd)",
          "SSH: masuk hanya dengan kunci berlaku setelah sshd dinyalakan ulang (panel service restart sshd)",
        ),
      );
  } else if (s.dropIn === "no-include" || s.dropIn === "user-set") {
    out.check(
      "info",
      tr(
        "sshd settings not changed (password sign-in is set in sshd_config)",
        "Pengaturan sshd tidak diubah (masuk dengan kata sandi diatur sshd_config)",
      ),
    );
  }
  // `down` goes whenever sshd should be managed: with it runit never starts sshd at boot, `sv up` says "normally
  // down" and a rerun would call SSH complete. A manual sshd is left running (sv up would crash-loop on its port).
  if (s.manual.length === 0 && !s.running && !existsSync(p.service))
    throw new CliExit(
      INIT_EXIT.failed,
      tr(`The sshd service is missing at ${p.service}.`, `Layanan sshd tidak ada di ${p.service}.`),
      tr("install it: pkg install openssh", "pasang: pkg install openssh"),
    );
  if (s.down && existsSync(p.service)) {
    rmSync(p.down, { force: true });
    state.changed.push(p.down);
  }
  if (s.manual.length > 0)
    state.manual.push(
      tr(
        `SSH runs by hand (pid ${s.manual.join(", ")}); to put it under runit: kill ${s.manual.join(" ")}, then panel service start sshd`,
        `SSH berjalan manual (pid ${s.manual.join(", ")}); agar ikut runit: kill ${s.manual.join(" ")}, lalu panel service start sshd`,
      ),
    );
  else if (!s.running) await sv(ctx, ["up", "sshd"], timing); // retried: runsv may not supervise a just-installed folder yet
  const host = existsSync(p.hostKey) ? parseKey(readFileSync(p.hostKey, "utf8")) : null;
  out.check(
    host ? "ok" : "warning",
    host
      ? tr(`Phone (host) fingerprint: ${host.fingerprint}`, `Sidik jari HP (host): ${host.fingerprint}`)
      : tr(
          "No phone fingerprint yet (the sshd host key is not created yet)",
          "Sidik jari HP belum ada (kunci host sshd belum dibuat)",
        ),
  );
  // ponytail: IP is not guessed (K22: no `ip` on POCO, Tailscale vs Wi-Fi differ); the user reads it off the phone
  const user = userInfo().username;
  out.line(
    tr(
      `  Connect from a computer: ssh -p ${SSHD_PORT} ${user}@<phone IP: see Tailscale/Wi-Fi>`,
      `  Masuk dari komputer: ssh -p ${SSHD_PORT} ${user}@<IP HP: lihat Tailscale/Wi-Fi>`,
    ),
  );
};

/** Step 3a with `timing` (tests shorten the `sv` retry). */
export const createSshStep = (timing: InitTiming = INIT_TIMING) =>
  defineStep<SshState>({
    id: "ssh",
    detect,
    plan,
    apply: (ctx, s) => apply(ctx, s, timing),
  });

/** Step 3a: SSH access from `--ssh-key` (K22, C26). */
export const sshStep = createSshStep();
