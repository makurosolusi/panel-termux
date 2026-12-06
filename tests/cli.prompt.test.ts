import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCliLocale } from "@/cli/cli.locale";
import { askTerminal, type ByteSource, openTty, readAnswer, readLine } from "@/cli/cli.prompt";

/** ByteSource over `text` (string = UTF-8, numbers = raw bytes); records how many bytes were consumed. */
function bytes(...parts: (string | number)[]) {
  const all = parts.flatMap((p) => (typeof p === "string" ? [...Buffer.from(p)] : [p]));
  let i = 0;
  const next: ByteSource = () => (i < all.length ? (all[i++] as number) : null);
  return { next, consumed: () => i };
}

describe("readAnswer (raw mode)", () => {
  test("Enter ends the answer; Backspace erases one character, also a multibyte one", () => {
    expect(readAnswer(bytes("abc", 127, "d", 13).next, null)).toBe("abd");
    expect(readAnswer(bytes("xé", 127, 127, "y", 10).next, null)).toBe("y");
    expect(readAnswer(bytes(127, 8, "ok", 13).next, null)).toBe("ok");
  });

  test("echo shows typed bytes and erases on Backspace", () => {
    const shown: string[] = [];
    readAnswer(bytes("ab", 127, 13).next, (b) => shown.push(Buffer.from(b).toString()));
    expect(shown.join("")).toBe("ab\b \b");
  });

  test("Ctrl-C throws exit 130 with a message in the CLI locale", () => {
    setCliLocale({ locale: "en", source: "default" });
    expect(() => readAnswer(bytes("ab", 3).next, null)).toThrow(
      expect.objectContaining({ code: 130, message: "Cancelled (Ctrl-C)." }),
    );
    setCliLocale({ locale: "id", source: "flag" });
    try {
      expect(() => readAnswer(bytes(3).next, null)).toThrow("Dibatalkan (Ctrl-C).");
    } finally {
      setCliLocale({ locale: "en", source: "default" });
    }
  });

  test("Ctrl-D on an empty line and end of input = null; control bytes are ignored", () => {
    expect(readAnswer(bytes(4).next, null)).toBeNull();
    expect(readAnswer(bytes("ab").next, null)).toBeNull();
    expect(readAnswer(bytes("a", 4, 27, "b", 13).next, null)).toBe("ab");
  });
});

describe("readLine (stdin, --ssh-key -)", () => {
  test("returns one line without its newline and consumes nothing after it", () => {
    const src = bytes("ssh-ed25519 AAAA key\r\nrest");
    expect(readLine(src.next)).toBe("ssh-ed25519 AAAA key");
    expect(src.consumed()).toBe("ssh-ed25519 AAAA key\r\n".length);
  });

  test("last line without newline is returned; empty input = null", () => {
    expect(readLine(bytes("abc").next)).toBe("abc");
    expect(readLine(bytes().next)).toBeNull();
    expect(readLine(bytes("\n").next)).toBe("");
  });
});

describe("openTty", () => {
  test("a missing terminal device = null (no terminal), other errors throw with the path", () => {
    expect(openTty("/nonexistent/panel-tty")).toBeNull();
    expect(() => openTty(tmpdir())).toThrow(tmpdir());
  });
});

describe("askTerminal", () => {
  test("a device that is not a terminal: raw mode fails, the fd is released once (no leak)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "panel-cli-prompt-"));
    const file = join(dir, "not-a-tty");
    writeFileSync(file, "");
    const openFds = () => readdirSync("/dev/fd").length;
    const before = openFds();
    expect(() => askTerminal("Q?", false, file)).toThrow(/setRawMode/);
    await Bun.sleep(50); // ReadStream.destroy() closes asynchronously
    expect(openFds()).toBe(before);
    expect(readFileSync(file, "utf8")).toBe("Q? "); // no newline: raw mode never started
    rmSync(dir, { recursive: true, force: true });
  });

  // `script` gives the child a real terminal; Linux and BSD spell it differently
  const hasScript = Bun.which("script") !== null;
  test.skipIf(!hasScript)(
    "kill -INT during a question ends the process despite init's SIGINT listener (0.9.1)",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "panel-cli-prompt-"));
      const [pidFile, after, helper] = ["pid", "after", "helper.ts"].map((f) => join(dir, f)) as [
        string,
        string,
        string,
      ];
      writeFileSync(
        helper,
        `import { writeFileSync } from "node:fs";
import { askTerminal } from ${JSON.stringify(join(import.meta.dir, "..", "src", "cli", "cli.prompt.ts"))};
process.on("SIGINT", () => {}); // like init's listener: a JS handler, so the default action is off
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
askTerminal("Q?", false);
writeFileSync(${JSON.stringify(after)}, "answered");
`,
      );
      const cmd = `${process.execPath} ${helper}`;
      const term = process.platform === "linux" ? `script -qec '${cmd}' /dev/null` : `script -q /dev/null ${cmd}`;
      // stdin: a pipe that stays open (EOF would type ^D; a Bun pipe is a socket, which script rejects)
      const child = Bun.spawn(["sh", "-c", `sleep 5 | ${term}`], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      });
      let pid = 0;
      for (let i = 0; i < 100 && pid === 0; i++) {
        await Bun.sleep(50);
        pid = Number(existsSync(pidFile) ? readFileSync(pidFile, "utf8") : 0);
      }
      expect(pid).toBeGreaterThan(0);
      await Bun.sleep(200); // into the blocking read
      process.kill(pid, "SIGINT");
      await Bun.sleep(1000);
      const alive = (() => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false; // ESRCH: gone
        }
      })();
      if (alive) process.kill(pid, "SIGTERM");
      child.kill();
      await child.exited;
      expect(alive).toBe(false);
      expect(existsSync(after)).toBe(false);
      rmSync(dir, { recursive: true, force: true });
    },
    15_000,
  );
});
