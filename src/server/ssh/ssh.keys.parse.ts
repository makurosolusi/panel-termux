// SSH public-key parsing shared by `panel init --ssh-key` (PLAN/07 K22) and the panel's authorized_keys manager:
// key lines, fingerprints, and byte-preserving edits of authorized_keys. Never logs or returns key text by itself.
import { createHash } from "node:crypto";

/** Key types accepted at the start of a source line (K22); a source line starting with options is refused. */
export const KEY_TYPES = new Set([
  "ssh-ed25519",
  "ssh-rsa",
  "ecdsa-sha2-nistp256",
  "ecdsa-sha2-nistp384",
  "ecdsa-sha2-nistp521",
  "sk-ssh-ed25519@openssh.com",
  "sk-ecdsa-sha2-nistp256@openssh.com",
]);

/** One public key: `type base64 [comment]`; `id` = `type base64` (duplicate check), `fingerprint` as ssh-keygen -l. */
export type PublicKey = { type: string; id: string; line: string; fingerprint: string };

/** SHA256 fingerprint of a key blob, exactly as `ssh-keygen -l` prints it. */
export const fingerprintOf = (blob: Buffer) =>
  `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/, "")}`;

/** Shape of a fingerprint as fingerprintOf prints it (43 base64 characters, no padding). */
export const FINGERPRINT_RE = /^SHA256:[A-Za-z0-9+/]{43}$/;

/** Parses one `type base64 [comment]` line; null when it is not a well-formed public key (blob must name its type). */
export function parseKey(line: string): PublicKey | null {
  const [type = "", b64 = ""] = line.trim().split(/\s+/);
  if (!KEY_TYPES.has(type) || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null;
  const blob = Buffer.from(b64, "base64");
  const len = blob.length >= 4 ? blob.readUInt32BE(0) : -1;
  if (len !== type.length || blob.subarray(4, 4 + len).toString("latin1") !== type) return null;
  return { type, id: `${type} ${b64}`, line: line.trim(), fingerprint: fingerprintOf(blob) };
}

/** Why a key source was refused: a private key, a line that is not a key (1-based number), or no key at all. */
export class KeyListError extends Error {
  constructor(
    readonly reason: "private_key" | "not_a_key" | "no_key",
    readonly lineNo?: number,
  ) {
    super(`key list refused: ${reason}${lineNo ? ` (line ${lineNo})` : ""}`);
  }
}

/** Every key of a source text, duplicates dropped (blank and `#` lines skipped); throws KeyListError otherwise. */
export function parseKeyList(text: string): PublicKey[] {
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) throw new KeyListError("private_key");
  const keys: PublicKey[] = [];
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const key = parseKey(line);
    if (!key) throw new KeyListError("not_a_key", i + 1);
    if (!keys.some((k) => k.id === key.id)) keys.push(key);
  }
  if (keys.length === 0) throw new KeyListError("no_key");
  return keys;
}

/**
 * One key line of authorized_keys: 0-based line index, key, comment, whether options precede the type, and whether
 * the line can open a login shell from anywhere (see loginOptionsOk).
 */
export type AuthorizedEntry = { index: number; key: PublicKey; comment: string; options: boolean; login: boolean };

/**
 * True when the options field still allows an interactive login from anywhere: no `command=` (forced command),
 * no `from=` (may not match the owner's network), no `no-pty`, and no `restrict` unless `permit-pty` is given.
 */
export function loginOptionsOk(options: string): boolean {
  const names = [...options.matchAll(/(?:^|,)\s*([A-Za-z-]+)/g)].map((m) => (m[1] ?? "").toLowerCase());
  if (names.some((n) => n === "command" || n === "from" || n === "no-pty")) return false;
  return !names.includes("restrict") || names.includes("permit-pty");
}

/** Length of the leading options field (sshd rules: up to unquoted whitespace, `\"` escapes inside quotes). */
function optionsLength(line: string): number {
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "\\" && quoted) i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && (c === " " || c === "\t")) return i;
  }
  return line.length;
}

/**
 * Key lines of an authorized_keys text plus the count of other non-comment lines (kept untouched by every edit).
 * Lines split on `\n`; a trailing `\r` (CRLF file) is ignored for parsing only.
 */
export function parseAuthorizedKeys(text: string): { entries: AuthorizedEntry[]; otherLines: number } {
  const entries: AuthorizedEntry[] = [];
  let otherLines = 0;
  for (const [index, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const first = line.split(/\s+/, 1)[0] ?? "";
    const options = !KEY_TYPES.has(first);
    const optText = options ? line.slice(0, optionsLength(line)) : "";
    const rest = options ? line.slice(optText.length).trim() : line;
    const key = parseKey(rest);
    if (!key) {
      otherLines++;
      continue;
    }
    const comment = rest.split(/\s+/).slice(2).join(" ");
    entries.push({ index, key, comment, options, login: loginOptionsOk(optText) });
  }
  return { entries, otherLines };
}

/** `type base64` of every key already in authorized_keys (options before the type are allowed there). */
export const existingKeyIds = (text: string): Set<string> =>
  new Set(parseAuthorizedKeys(text).entries.map((e) => e.key.id));

/** authorized_keys after adding `keys`: old bytes kept, a missing final newline added first, one line per key. */
export function appendKeys(existing: string, keys: readonly PublicKey[]): string {
  const head = existing === "" || existing.endsWith("\n") ? existing : `${existing}\n`;
  return head + keys.map((k) => `${k.line}\n`).join("");
}

/** authorized_keys without every key line of `fingerprint` (duplicates too); all other lines kept byte for byte. */
export function removeKeyLines(text: string, fingerprint: string): { text: string; removed: number } {
  const drop = new Set(
    parseAuthorizedKeys(text)
      .entries.filter((e) => e.key.fingerprint === fingerprint)
      .map((e) => e.index),
  );
  if (drop.size === 0) return { text, removed: 0 };
  const kept = text.split("\n").filter((_, i) => !drop.has(i));
  return { text: kept.join("\n"), removed: drop.size };
}
