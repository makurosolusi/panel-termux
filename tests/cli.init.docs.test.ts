// Behaviour ported from the retired server-termux installer: on-phone guides (init step "docs"), sshd's down file at
// boot, and doctor's glibc-runner row.
import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { CliPaths } from "@/cli/cli.host";
import { createCliOut } from "@/cli/cli.output";
import { runDoctor } from "@/cli/doctor.command";
import { bootScript } from "@/cli/init.boot";
import { docsStep, isKnownOld, PHONE_DOCS } from "@/cli/init.docs";
import { DROP_IN_NAME } from "@/cli/init.ssh";
import { init, initSandbox, snapshot } from "./cli.init.harness";

const { fresh, host } = initSandbox();
// test-only: server-termux 0.3.0's files/home/CLAUDE.md, as install.sh rendered it with `sed s/@NAME@/$NAME/g`
const OLD_CLAUDE = readFileSync(join(import.meta.dir, "fixtures/server-termux/CLAUDE.md"), "utf8");
const rendered = (name: string) => OLD_CLAUDE.replaceAll("@NAME@", name);

describe("docs step", () => {
  test("fresh phone: every guide and the AGENTS.md link are written; a rerun changes nothing", async () => {
    const h = host("fresh");
    const r = await init(h, { yes: true }, [docsStep]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Writing the guides for people and AI agents on this phone");
    for (const [doc, text] of Object.entries(PHONE_DOCS))
      expect(readFileSync(join(h.paths.home, doc), "utf8")).toBe(text);
    expect(readlinkSync(join(h.paths.home, "AGENTS.md"))).toBe("CLAUDE.md");
    const mtimes = () => Object.keys(PHONE_DOCS).map((d) => statSync(join(h.paths.home, d)).mtimeMs);
    const before = mtimes();
    expect((await init(h, { yes: true }, [docsStep])).stdout).toContain("Nothing needs to change.");
    expect(mtimes()).toEqual(before);
  });

  test("an edited guide and an existing AGENTS.md are the user's: left alone", async () => {
    const h = host("fresh");
    mkdirSync(h.paths.home, { recursive: true });
    writeFileSync(join(h.paths.home, "CLAUDE.md"), "my own rules\n");
    writeFileSync(join(h.paths.home, "AGENTS.md"), "other agent rules\n");
    expect((await init(h, { yes: true }, [docsStep])).code).toBe(0);
    expect(readFileSync(join(h.paths.home, "CLAUDE.md"), "utf8")).toBe("my own rules\n");
    expect(readFileSync(join(h.paths.home, "AGENTS.md"), "utf8")).toBe("other agent rules\n");
    expect(readFileSync(join(h.paths.home, "README.md"), "utf8")).toBe(PHONE_DOCS["README.md"] as string);
  });

  test("an unedited server-termux copy is replaced, whatever the phone's name; an edited one is kept", async () => {
    expect(isKnownOld("CLAUDE.md", rendered("poco2"))).toBe(true);
    expect(isKnownOld("CLAUDE.md", rendered("my-phone-7"))).toBe(true);
    expect(isKnownOld("CLAUDE.md", `${rendered("poco2")}\n- my note\n`)).toBe(false);
    expect(isKnownOld("README.md", rendered("poco2"))).toBe(false); // hashes are per guide
    // upgrade mode too: the step runs in every mode
    const h = host("upgrade");
    mkdirSync(h.paths.home, { recursive: true });
    writeFileSync(join(h.paths.home, "CLAUDE.md"), rendered("poco2"));
    expect((await init(h, { yes: true }, [docsStep])).code).toBe(0);
    expect(readFileSync(join(h.paths.home, "CLAUDE.md"), "utf8")).toBe(PHONE_DOCS["CLAUDE.md"] as string);
  });

  test("--dry-run plans the guides and writes nothing", async () => {
    const h = host("fresh");
    mkdirSync(h.paths.home, { recursive: true });
    const before = snapshot(h.paths.home);
    const r = await init(h, { "dry-run": true }, [docsStep]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("~/CLAUDE.md");
    expect(snapshot(h.paths.home)).toEqual(before);
  });
});

describe("boot script keeps ssh on (server-termux ensure-services)", () => {
  function world(dropIn: boolean) {
    const root = fresh();
    const paths: CliPaths = {
      home: join(root, "home"),
      prefix: join(root, "usr"),
      varDir: join(root, "usr/var"),
      tmpDir: join(root, "usr/tmp"),
      binDir: join(root, "usr/bin"),
      svdir: join(root, "usr/var/service"),
      logdir: join(root, "usr/var/log"),
      panelDir: join(root, "home/panel"),
    };
    const bin = join(paths.prefix, "bin");
    mkdirSync(bin, { recursive: true });
    for (const t of ["timeout", "termux-wake-lock", "service-daemon"]) {
      writeFileSync(join(bin, t), "#!/bin/sh\nexit 0\n");
      chmodSync(join(bin, t), 0o755);
    }
    for (const t of ["date", "mkdir", "wc", "mv", "rm"]) symlinkSync(Bun.which(t) as string, join(bin, t));
    mkdirSync(join(paths.svdir, "sshd"), { recursive: true });
    writeFileSync(join(paths.svdir, "sshd", "down"), "");
    if (dropIn) {
      mkdirSync(join(paths.prefix, "etc/ssh/sshd_config.d"), { recursive: true });
      writeFileSync(join(paths.prefix, "etc/ssh/sshd_config.d", DROP_IN_NAME), "PasswordAuthentication no\n");
    }
    writeFileSync(join(root, "boot.sh"), bootScript(paths));
    const code = Bun.spawnSync(["/bin/sh", join(root, "boot.sh")], { env: {} }).exitCode;
    return { code, down: existsSync(join(paths.svdir, "sshd", "down")) };
  }

  test("key-only login set up by init: the down file an openssh upgrade put back is removed", () => {
    expect(world(true)).toEqual({ code: 0, down: false });
  });

  test("no key-only drop-in: sshd's down file stays (no password-login sshd behind the user's back)", () => {
    expect(world(false)).toEqual({ code: 0, down: true });
  });
});

describe("doctor: glibc-runner", () => {
  const silent = createCliOut({ stdout: () => {}, stderr: () => {} });
  async function row(arrange: (h: ReturnType<typeof host>) => void) {
    const h = host("ready");
    h.system(); // the fake system seeds its sandbox first (its demo tools include grun)
    rmSync(join(h.paths.prefix, "bin", "grun"), { force: true });
    arrange(h);
    return (await runDoctor(h, silent)).checks.find((c) => c.key === "pkg_glibc_runner");
  }
  const grunSite = (h: ReturnType<typeof host>) => {
    mkdirSync(join(h.paths.svdir, "site-blog"), { recursive: true });
    writeFileSync(join(h.paths.svdir, "site-blog", "run"), `#!/bin/sh\nexec ${h.paths.prefix}/bin/grun ./app\n`);
  };

  test("no glibc site and no grun: info with the install line", async () => {
    const c = await row(() => {});
    expect(c?.state).toBe("info");
    expect(c?.hint).toBe("run: pkg install glibc-repo && apt update && pkg install glibc-runner");
  });

  test("a site runs through grun but grun is missing: warning naming the site", async () => {
    const c = await row(grunSite);
    expect(c?.state).toBe("warning");
    expect(c?.label).toContain("site-blog cannot run");
  });

  test("grun installed: ok", async () => {
    const c = await row((h) => {
      grunSite(h);
      mkdirSync(join(h.paths.prefix, "bin"), { recursive: true });
      writeFileSync(join(h.paths.prefix, "bin", "grun"), "");
    });
    expect(c?.state).toBe("ok");
  });
});
