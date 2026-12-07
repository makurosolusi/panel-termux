// Linux init step "packages": runit, util-linux (flock/setsid) and PostgreSQL from the distro, cloudflared from the
// official Cloudflare apt repo (https://pkg.cloudflare.com/index.html, "Any Debian Based Distribution"). Installs only
// what is missing, so a rerun changes nothing. No hold on cloudflared: unlike Termux, the signed repo may upgrade it.
import { tr } from "./cli.locale";
import { CliExit } from "./cli.output";
import { dpkgState } from "./doctor.probe";
import { installRootFile, runAsRoot, sudoBlocker } from "./init.linux.root";
import { defineStep, INIT_EXIT, type InitContext, type PlanLine } from "./init.types";

/** Cloudflare's apt repo: signing key (binary gpg), keyring path and sources entry. */
export const CLOUDFLARE_KEY_URL = "https://pkg.cloudflare.com/cloudflare-main.gpg";
export const CLOUDFLARE_KEYRING = "/usr/share/keyrings/cloudflare-main.gpg";
export const CLOUDFLARE_LIST = "/etc/apt/sources.list.d/cloudflared.list";
export const CLOUDFLARE_LIST_LINE = `deb [signed-by=${CLOUDFLARE_KEYRING}] https://pkg.cloudflare.com/cloudflared any main\n`;

/** What the step found: distro packages missing, and whether cloudflared (with its repo) is wanted/ready. */
export type LinuxPackagesState = {
  /** Why root commands cannot run (no sudo, or it asks for a password); null = they can. */
  blocker: string | null;
  missing: string[];
  cloudflared: boolean;
  keyring: boolean;
  list: boolean;
};

const fileExists = async (ctx: InitContext, file: string) => (await ctx.host.exec("test", ["-f", file])).code === 0;

const fail = (what: string, code: number) =>
  new CliExit(
    INIT_EXIT.failed,
    tr(`${what} failed (code ${code}).`, `${what} gagal (kode ${code}).`),
    tr("see the message above; panel docs packages", "lihat pesan di atas; panel docs packages"),
  );

/** `apt-get <args>` as root with visible output; non-zero exit stops init. */
async function apt(ctx: InitContext, args: string[]): Promise<void> {
  const rc = await runAsRoot(ctx.host, "env", ["DEBIAN_FRONTEND=noninteractive", "apt-get", ...args], { lcAllC: true });
  if (rc !== 0) throw fail(`apt-get ${args[0]}`, rc);
}

/** Downloads the Cloudflare signing key (the fetch is HTTPS, K19) and installs keyring and sources entry as root. */
async function addCloudflareRepo(ctx: InitContext, s: LinuxPackagesState): Promise<void> {
  if (!s.keyring) {
    const res = await ctx.host.fetch(CLOUDFLARE_KEY_URL);
    if (!res.ok) throw fail(`download of ${CLOUDFLARE_KEY_URL} (HTTP ${res.status})`, res.status);
    const rc = await installRootFile(ctx.host, new Uint8Array(await res.arrayBuffer()), CLOUDFLARE_KEYRING);
    if (rc !== 0) throw fail("installing the Cloudflare keyring", rc);
  }
  if (!s.list) {
    const rc = await installRootFile(ctx.host, CLOUDFLARE_LIST_LINE, CLOUDFLARE_LIST);
    if (rc !== 0) throw fail("adding the cloudflared apt source", rc);
  }
}

/** Step "packages" for Linux. */
export const linuxPackagesStep = defineStep<LinuxPackagesState>({
  id: "packages",
  async detect(ctx) {
    const blocker = await sudoBlocker(ctx.host);
    if (blocker) return { blocker, missing: [], cloudflared: false, keyring: false, list: false };
    const want = ["runit", "util-linux", ...(ctx.args.skip.has("postgres") ? [] : ["postgresql"])];
    const missing: string[] = [];
    for (const n of want) if ((await dpkgState(ctx.host, n)) !== "installed") missing.push(n);
    const cloudflared = !ctx.args.skip.has("tunnel") && (await dpkgState(ctx.host, "cloudflared")) !== "installed";
    return {
      blocker: null,
      missing,
      cloudflared,
      keyring: cloudflared && (await fileExists(ctx, CLOUDFLARE_KEYRING)),
      list: cloudflared && (await fileExists(ctx, CLOUDFLARE_LIST)),
    };
  },
  plan(_ctx, s): PlanLine[] {
    if (s.blocker)
      return [
        {
          kind: "error",
          text: tr(
            `Root access is needed for apt and systemd, but ${s.blocker}`,
            `Akses root dibutuhkan untuk apt dan systemd, tetapi ${s.blocker}`,
          ),
          hint: tr(
            "set up passwordless sudo, run `sudo -v` first in a terminal, or run init as root",
            "siapkan sudo tanpa kata sandi, jalankan `sudo -v` dulu di terminal, atau jalankan init sebagai root",
          ),
          blocks: true,
        },
      ];
    const lines: PlanLine[] = [];
    if (s.missing.length > 0)
      lines.push({
        kind: "action",
        text: tr(`Installing with apt: ${s.missing.join(", ")}`, `Memasang dengan apt: ${s.missing.join(", ")}`),
      });
    if (s.cloudflared)
      lines.push({
        kind: "action",
        text: tr(
          "Installing cloudflared from the official Cloudflare apt repository",
          "Memasang cloudflared dari repositori apt resmi Cloudflare",
        ),
      });
    return lines;
  },
  async apply(ctx, s) {
    if (s.missing.length > 0) {
      await apt(ctx, ["update"]);
      await apt(ctx, ["install", "-y", "--no-install-recommends", ...s.missing]);
    }
    if (s.cloudflared) {
      await addCloudflareRepo(ctx, s);
      await apt(ctx, ["update"]);
      await apt(ctx, ["install", "-y", "--no-install-recommends", "cloudflared"]);
    }
    ctx.host.resetSystem();
    ctx.out.check("ok", tr("Packages installed", "Paket terpasang"));
  },
});
