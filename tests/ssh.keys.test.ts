import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { type Db, openDb } from "@/server/db/client";
import { runMigrations } from "@/server/db/migrate";
import { auditLog, user } from "@/server/db/schema";
import { ApiError } from "@/server/routes/http.error";
import { fetchKeyList, type KeyFetchError } from "@/server/ssh/ssh.keys.fetch";
import { loginOptionsOk, parseAuthorizedKeys, parseKey, removeKeyLines } from "@/server/ssh/ssh.keys.parse";
import {
  addSshKeys,
  BACKUP_PREFIX,
  KEEP_BACKUPS,
  MAX_AUTHORIZED_KEYS_BYTES,
  removeSshKey,
  sshKeysStatus,
} from "@/server/ssh/ssh.keys.service";
import { DROP_IN_NAME, sshdKeyOnly } from "@/server/ssh/sshd.keyonly";

// test-only public keys (private halves deleted); fingerprints as printed by `ssh-keygen -lf`
const ED_B64 = "AAAAC3NzaC1lZDI1NTE5AAAAIDMfS9QnMcdg1nA15nt310e+V8EyzIk/DQZUb24T2GXo";
const ED = `ssh-ed25519 ${ED_B64} a@mac`;
const ED_FP = "SHA256:SUtt8ELqeS6JF9NPp+htE5umJdW12s424rKJ2mgi94c";
/** A structurally valid ed25519 public key line made from `seed` (test-only, no private half exists). */
function fakeKey(seed: number, comment = `k${seed}`): { line: string; fp: string } {
  const type = Buffer.from("ssh-ed25519");
  const blob = Buffer.alloc(4 + type.length + 4 + 32);
  blob.writeUInt32BE(type.length, 0);
  type.copy(blob, 4);
  blob.writeUInt32BE(32, 4 + type.length);
  blob.fill(seed, 8 + type.length);
  const line = `ssh-ed25519 ${blob.toString("base64")} ${comment}`;
  return { line, fp: (parseKey(line) as { fingerprint: string }).fingerprint };
}

/** A Response whose final URL (after redirects) is `url`; `url` is a read-only getter on real responses. */
const withUrl = (r: Response, url: string) => Object.defineProperty(r, "url", { value: url });

const tmp = mkdtempSync(join(tmpdir(), "panel-ssh-keys-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const db: Db = openDb(tmp);
runMigrations(db);
db.insert(user).values({ id: "root", email: "root@example.com", name: "Root", role: "super_admin" }).run();

let n = 0;
let home = "";
let prefix = "";
const deps = (fetch: typeof globalThis.fetch = globalThis.fetch) => ({ db, home, prefix, fetch });
const akFile = () => join(home, ".ssh", "authorized_keys");
const writeAk = (text: string) => {
  mkdirSync(join(home, ".ssh"), { recursive: true });
  writeFileSync(akFile(), text);
};
const keyOnly = () => {
  mkdirSync(join(prefix, "etc", "ssh", "sshd_config.d"), { recursive: true });
  writeFileSync(join(prefix, "etc", "ssh", "sshd_config.d", DROP_IN_NAME), "PasswordAuthentication no\n");
};
const apiCode = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    throw e;
  }
  return "no error";
};

beforeEach(() => {
  home = join(tmp, `h${n}`);
  prefix = join(tmp, `p${n++}`);
  mkdirSync(home, { recursive: true });
  db.delete(auditLog).run();
});

describe("authorized_keys parser", () => {
  test("options (quoted spaces too), comments, CRLF and unknown lines", () => {
    const k = fakeKey(1);
    const text = `# mine\r\n${ED}\r\ncommand="echo a b",no-pty ${k.line}\r\ngarbage line\r\n\r\n`;
    const { entries, otherLines } = parseAuthorizedKeys(text);
    expect(otherLines).toBe(1);
    expect(entries.map((e) => [e.index, e.key.fingerprint, e.comment, e.options])).toEqual([
      [1, ED_FP, "a@mac", false],
      [2, k.fp, "k1", true],
    ]);
  });

  test("remove keeps every other byte (CRLF, comments, options, unknown lines, missing final newline)", () => {
    const k = fakeKey(2);
    const text = `# keep me \r\n${ED}\r\nfrom="1.2.3.4" ${k.line}\r\nweird\r\n${ED} dup`;
    const out = removeKeyLines(text, ED_FP);
    expect(out.removed).toBe(2);
    expect(out.text).toBe(`# keep me \r\nfrom="1.2.3.4" ${k.line}\r\nweird\r`);
    expect(removeKeyLines(text, fakeKey(9).fp)).toEqual({ text, removed: 0 });
  });
});

describe("key list download", () => {
  const res = (body: string, url: string, status = 200) => withUrl(new Response(body, { status }), url);
  test("https only, redirect must stay https, HTTP errors and size cap", async () => {
    const code = async (p: Promise<unknown>) => p.then(() => "ok").catch((e: KeyFetchError) => e.reason);
    expect(await code(fetchKeyList(async () => res(ED, ""), "http://x/k"))).toBe("not_https");
    expect(await code(fetchKeyList(async () => res(ED, "http://y/k"), "https://x/k"))).toBe("redirect_not_https");
    expect(await code(fetchKeyList(async () => res("", "https://x/k", 404), "https://x/k"))).toBe("http_status");
    expect(await code(fetchKeyList(async () => res("a".repeat(100_001), "https://x/k"), "https://x/k"))).toBe(
      "too_large",
    );
    expect(await fetchKeyList(async () => res(ED, "https://x/k"), "https://x/k")).toBe(ED);
  });
});

describe("ssh keys service", () => {
  test("missing file: empty status; add creates ~/.ssh 700 and the file 600, no backup", async () => {
    expect(sshKeysStatus(deps())).toEqual({ file: "missing", keyOnly: false, keys: [], otherLines: 0 });
    const r = await addSshKeys(deps(), "root", `${ED}\n${ED}\n`);
    expect(r.added).toEqual([ED_FP]);
    expect(statSync(join(home, ".ssh")).mode & 0o777).toBe(0o700);
    expect(statSync(akFile()).mode & 0o777).toBe(0o600);
    expect(readFileSync(akFile(), "utf8")).toBe(`${ED}\n`);
    expect(readdirSync(join(home, ".ssh")).filter((f) => f.startsWith(BACKUP_PREFIX))).toEqual([]);
  });

  test("add: old bytes kept, final newline added, duplicates skipped, backup made, audit has fingerprint only", async () => {
    const k = fakeKey(3, "laptop");
    writeAk(`# note\r\n${ED}`);
    const r = await addSshKeys(deps(), "root", `${ED}\n${k.line}`);
    expect(r).toMatchObject({ added: [k.fp], skipped: 1 });
    expect(readFileSync(akFile(), "utf8")).toBe(`# note\r\n${ED}\n${k.line}\n`);
    const baks = readdirSync(join(home, ".ssh")).filter((f) => f.startsWith(BACKUP_PREFIX));
    expect(baks).toHaveLength(1);
    expect(readFileSync(join(home, ".ssh", baks[0] as string), "utf8")).toBe(`# note\r\n${ED}`);
    const rows = db.select().from(auditLog).where(eq(auditLog.action, "ssh.key_add")).all();
    expect(rows.map((a) => [a.target, a.meta])).toEqual([[k.fp, { source: "paste" }]]);
    expect(JSON.stringify(rows)).not.toContain("laptop");
    expect(JSON.stringify(r)).not.toContain(k.line.split(" ")[1] as string);
  });

  test("add refuses private keys, option lines and non-keys without echoing them", async () => {
    const code = (src: string) => addSshKeys(deps(), "root", src).catch((e: ApiError) => [e.code, e.message]);
    expect(await code("-----BEGIN OPENSSH PRIVATE KEY-----\nsecretstuff\n")).toEqual([
      "private_key",
      "that is a private key; use the .pub file",
    ]);
    const bad = await code(`${ED}\nno-pty ${ED}`);
    expect(bad).toEqual(["not_a_key", "line 2 is not an SSH public key"]);
    expect(await code("   ")).toEqual(["no_key", "paste a public key or an https URL"]);
    expect(await code("ftp://x/keys")).toEqual(["not_https", "only https:// addresses are accepted"]);
  });

  test("add from https URL uses the fetch and audits source url", async () => {
    const fake = (async () => withUrl(new Response(`${ED}\n`), "https://github.com/x.keys")) as unknown as typeof fetch;
    const r = await addSshKeys(deps(fake), "root", "https://github.com/x.keys");
    expect(r.added).toEqual([ED_FP]);
    expect(db.select().from(auditLog).get()?.meta).toEqual({ source: "url" });
  });

  test("list: one entry per fingerprint with count, options flag and maintainer flag", () => {
    const k = fakeKey(4);
    writeAk(`${ED}\nno-pty ${ED} again\n${k.line}\njunk\n`);
    const s = sshKeysStatus(deps());
    expect(s.otherLines).toBe(1);
    expect(s.keys).toEqual([
      {
        type: "ssh-ed25519",
        fingerprint: ED_FP,
        comment: "a@mac",
        options: true,
        count: 2,
        maintainer: false,
        usable: true,
      },
      {
        type: "ssh-ed25519",
        fingerprint: k.fp,
        comment: "k4",
        options: false,
        count: 1,
        maintainer: false,
        usable: true,
      },
    ]);
  });

  test("remove: all duplicate lines go, other lines byte for byte, audited; unknown fingerprint 404", () => {
    const k = fakeKey(5);
    writeAk(`# c\r\n${ED}\r\n${k.line}\r\n${ED}\r\n`);
    const r = removeSshKey(deps(), "root", ED_FP);
    expect(r.removed).toBe(2);
    expect(readFileSync(akFile(), "utf8")).toBe(`# c\r\n${k.line}\r\n`);
    expect(statSync(akFile()).mode & 0o777).toBe(0o600);
    const row = db.select().from(auditLog).where(eq(auditLog.action, "ssh.key_remove")).get();
    expect([row?.target, row?.meta]).toEqual([ED_FP, { lines: 2 }]);
    expect(apiCode(() => removeSshKey(deps(), "root", ED_FP))).toBe("key_not_found");
    expect(apiCode(() => removeSshKey(deps(), "root", "nope"))).toBe("bad_fingerprint");
  });

  test("last key: refused while key-only (drop-in or PasswordAuthentication no), allowed otherwise", () => {
    writeAk(`${ED}\n`);
    keyOnly();
    expect(sshKeysStatus(deps()).keyOnly).toBe(true);
    expect(apiCode(() => removeSshKey(deps(), "root", ED_FP))).toBe("last_key");
    expect(readFileSync(akFile(), "utf8")).toBe(`${ED}\n`);
    rmSync(join(prefix, "etc", "ssh", "sshd_config.d", DROP_IN_NAME));
    writeFileSync(join(prefix, "etc", "ssh", "sshd_config"), "Include x/sshd_config.d/*.conf\nPrintMotd yes\n");
    expect(sshdKeyOnly(prefix)).toBe(false);
    writeFileSync(join(prefix, "etc", "ssh", "sshd_config.d", "20-mine.conf"), "  PasswordAuthentication no\n");
    expect(sshdKeyOnly(prefix)).toBe(true);
    rmSync(join(prefix, "etc", "ssh", "sshd_config.d", "20-mine.conf"));
    expect(removeSshKey(deps(), "root", ED_FP).removed).toBe(1);
    expect(readFileSync(akFile(), "utf8")).toBe("");
  });

  test("last USABLE key: maintainer and command=/from=/no-pty/restrict keys don't count while key-only", () => {
    keyOnly();
    const lim = fakeKey(20);
    for (const opts of ['command="ls"', 'from="10.0.0.0/8"', "no-pty", "restrict"]) {
      writeAk(`${ED}\n${opts} ${lim.line}\n`);
      expect(sshKeysStatus(deps()).keys.map((k) => k.usable)).toEqual([true, false]);
      expect(apiCode(() => removeSshKey(deps(), "root", ED_FP))).toBe("last_usable_key");
      // removing the limited key never reduces access
      expect(removeSshKey(deps(), "root", lim.fp).removed).toBe(1);
    }
    writeAk(`${ED}\nrestrict,permit-pty ${lim.line}\n`);
    expect(sshKeysStatus(deps()).keys.map((k) => k.usable)).toEqual([true, true]);
    expect(removeSshKey(deps(), "root", ED_FP).removed).toBe(1);
  });

  test("login options: harmless options keep a key usable, case does not matter", () => {
    expect(loginOptionsOk("")).toBe(true);
    expect(loginOptionsOk('environment="A=1",no-agent-forwarding')).toBe(true);
    expect(loginOptionsOk('Command="x"')).toBe(false);
    expect(loginOptionsOk('no-port-forwarding,from="1.2.3.4"')).toBe(false);
  });

  test("symlinked authorized_keys or ~/.ssh: listed as symlink, edits refused, target untouched", async () => {
    const target = join(tmp, `target-${n}`);
    writeFileSync(target, `${ED}\n`);
    mkdirSync(join(home, ".ssh"));
    symlinkSync(target, akFile());
    expect(sshKeysStatus(deps()).file).toBe("symlink");
    expect(apiCode(() => removeSshKey(deps(), "root", ED_FP))).toBe("ssh_keys_symlink");
    expect(await addSshKeys(deps(), "root", fakeKey(6).line).catch((e: ApiError) => e.code)).toBe("ssh_keys_symlink");
    expect(readFileSync(target, "utf8")).toBe(`${ED}\n`);
    const home2 = join(tmp, `h-link-${n}`);
    mkdirSync(home2);
    symlinkSync(join(home, ".ssh"), join(home2, ".ssh"));
    expect(sshKeysStatus({ db, home: home2, prefix }).file).toBe("symlink");
  });

  test("file over the cap: listed as too_large, edits refused", () => {
    writeAk(`${ED}\n${"#".repeat(MAX_AUTHORIZED_KEYS_BYTES)}\n`);
    expect(sshKeysStatus(deps())).toMatchObject({ file: "too_large", keys: [] });
    expect(apiCode(() => removeSshKey(deps(), "root", ED_FP))).toBe("ssh_keys_too_large");
  });

  test(`backups: at most ${KEEP_BACKUPS} copies, oldest removed first`, async () => {
    writeAk(`${ED}\n`);
    for (let i = 0; i < KEEP_BACKUPS + 2; i++)
      await addSshKeys(deps(), "root", fakeKey(10 + i).line, new Date(Date.UTC(2026, 0, 1, 0, 0, i)));
    const baks = readdirSync(join(home, ".ssh"))
      .filter((f) => f.startsWith(BACKUP_PREFIX))
      .sort();
    expect(baks).toHaveLength(KEEP_BACKUPS);
    expect(baks[0]).toBe(`${BACKUP_PREFIX}20260101T000002000Z`);
    expect(existsSync(`${akFile()}.tmp-${process.pid}`)).toBe(false);
  });
});
