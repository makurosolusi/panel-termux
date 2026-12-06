// ~/.ssh/authorized_keys manager behind Settings → Security: list, add (pasted or https URL), remove by fingerprint.
// Writes are tmp + rename (700 dir, 600 file) after a timestamped backup; other lines are kept byte for byte. Logs and
// audit rows carry fingerprints only, never key text or comments.
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import {
  MAINTAINER_KEY_FINGERPRINT,
  type SshKeyAddResult,
  type SshKeyEntry,
  type SshKeyRemoveResult,
  type SshKeysFileState,
  type SshKeysStatus,
} from "../../shared/ssh.keys.types";
import { recordAudit } from "../audit.service";
import type { Db } from "../db/client";
import { appMeta } from "../db/schema";
import { log } from "../log.service";
import { ApiError } from "../routes/http.error";
import { fetchKeyList, isUrlLike, type KeyFetch, KeyFetchError, MAX_KEY_SOURCE_CHARS } from "./ssh.keys.fetch";
import {
  appendKeys,
  FINGERPRINT_RE,
  KeyListError,
  type PublicKey,
  parseAuthorizedKeys,
  parseKeyList,
  removeKeyLines,
} from "./ssh.keys.parse";
import { sshdKeyOnly } from "./sshd.keyonly";

/** Largest authorized_keys the panel reads or edits (thousands of keys); a bigger file is left to the terminal. */
export const MAX_AUTHORIZED_KEYS_BYTES = 1024 * 1024;
/** Backup copies of the previous file kept in ~/.ssh (oldest removed first). */
export const KEEP_BACKUPS = 5;
/** Name prefix of those copies: `authorized_keys.panel-bak-<UTC time>`. */
export const BACKUP_PREFIX = "authorized_keys.panel-bak-";

/** Where the manager works: HOME (for ~/.ssh) and Termux `$PREFIX` (sshd config); a sandbox in fake mode. */
export type SshKeysDeps = { db: Db; home: string; prefix: string; fetch: KeyFetch };

const paths = (home: string) => {
  const sshDir = join(home, ".ssh");
  return { sshDir, file: join(sshDir, "authorized_keys") };
};

/** File state before reading: symlinks (of ~/.ssh or the file) and oversized files are refused. */
function fileState(home: string): SshKeysFileState {
  const { sshDir, file } = paths(home);
  if (existsSync(sshDir) && lstatSync(sshDir).isSymbolicLink()) return "symlink";
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw new Error(`stat ${file} failed: ${(e as Error).message}`, { cause: e });
  }
  if (st.isSymbolicLink()) return "symlink";
  return st.size > MAX_AUTHORIZED_KEYS_BYTES ? "too_large" : "ok";
}

/** Entries of a text, one per fingerprint in file order. */
function entriesOf(text: string, mine: boolean): { keys: SshKeyEntry[]; otherLines: number } {
  const { entries, otherLines } = parseAuthorizedKeys(text);
  const byFp = new Map<string, SshKeyEntry>();
  for (const e of entries) {
    const fp = e.key.fingerprint;
    const had = byFp.get(fp);
    if (had) {
      had.count++;
      had.options ||= e.options;
      had.usable ||= e.login;
      continue;
    }
    byFp.set(fp, {
      type: e.key.type,
      fingerprint: fp,
      comment: e.comment,
      options: e.options,
      count: 1,
      maintainer: fp === MAINTAINER_KEY_FINGERPRINT && !mine,
      usable: e.login,
    });
  }
  return { keys: [...byFp.values()], otherLines };
}

const MINE_META_KEY = `ssh_key_mine:${MAINTAINER_KEY_FINGERPRINT}`;
const isMine = (db: Db): boolean => db.select().from(appMeta).where(eq(appMeta.key, MINE_META_KEY)).get() !== undefined;

/** Current text for an edit; ApiError 409 when the file is a symlink or too large. */
function readForEdit(home: string): { state: SshKeysFileState; text: string } {
  const state = fileState(home);
  if (state === "symlink")
    throw new ApiError(409, "ssh_keys_symlink", "~/.ssh/authorized_keys is a symlink; change it in a terminal");
  if (state === "too_large")
    throw new ApiError(409, "ssh_keys_too_large", "~/.ssh/authorized_keys is too large; change it in a terminal");
  return { state, text: state === "missing" ? "" : readFileSync(paths(home).file, "utf8") };
}

/** Status for GET: keys (no key text), file state, key-only sshd. */
export function sshKeysStatus({ db, home, prefix }: Pick<SshKeysDeps, "db" | "home" | "prefix">): SshKeysStatus {
  const file = fileState(home);
  const keyOnly = sshdKeyOnly(prefix);
  if (file !== "ok") return { file, keyOnly, keys: [], otherLines: 0 };
  return { file, keyOnly, ...entriesOf(readFileSync(paths(home).file, "utf8"), isMine(db)) };
}

/** Utc stamp for a backup name, sortable as text. */
const stamp = (now: Date) => now.toISOString().replace(/[-:]/g, "").replace(".", "");

/** Copies the current file to a timestamped backup (600) and keeps the newest KEEP_BACKUPS copies. */
function backup(sshDir: string, file: string, now: Date): void {
  const copy = join(sshDir, `${BACKUP_PREFIX}${stamp(now)}`);
  copyFileSync(file, copy);
  chmodSync(copy, 0o600);
  const old = readdirSync(sshDir)
    .filter((f) => f.startsWith(BACKUP_PREFIX))
    .sort()
    .slice(0, -KEEP_BACKUPS);
  for (const f of old) rmSync(join(sshDir, f), { force: true });
}

/** Writes `text` atomically (backup of the old file first, 700 dir, 600 file). */
function writeAtomic(home: string, text: string, existed: boolean, now: Date): void {
  const { sshDir, file } = paths(home);
  if (!existsSync(sshDir)) {
    mkdirSync(sshDir, { mode: 0o700 });
    chmodSync(sshDir, 0o700); // mkdir's mode is masked by umask
  }
  if (existed) backup(sshDir, file, now);
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, text, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw new Error(`write ${file} failed: ${(e as Error).message}`, { cause: e });
  }
}

/** Keys of the pasted text or https URL; ApiError 400/502 naming why (never echoing the text). */
async function keysOf(fetch: KeyFetch, source: string): Promise<PublicKey[]> {
  const src = source.trim();
  if (src === "") throw new ApiError(400, "no_key", "paste a public key or an https URL");
  if (src.length > MAX_KEY_SOURCE_CHARS) throw new ApiError(400, "source_too_large", "the text is too large");
  let text = src;
  if (isUrlLike(src)) {
    try {
      text = await fetchKeyList(fetch, src);
    } catch (e) {
      if (!(e instanceof KeyFetchError)) throw e;
      if (e.reason === "not_https") throw new ApiError(400, "not_https", "only https:// addresses are accepted");
      if (e.reason === "redirect_not_https")
        throw new ApiError(400, "redirect_not_https", "the address redirected to one that is not https");
      if (e.reason === "too_large") throw new ApiError(400, "source_too_large", "the address returned too much text");
      throw new ApiError(502, "fetch_failed", `could not download the keys: ${e.detail}`);
    }
  }
  try {
    return parseKeyList(text);
  } catch (e) {
    if (!(e instanceof KeyListError)) throw e;
    if (e.reason === "private_key") throw new ApiError(400, "private_key", "that is a private key; use the .pub file");
    if (e.reason === "no_key") throw new ApiError(400, "no_key", "no public key found");
    throw new ApiError(400, "not_a_key", `line ${e.lineNo} is not an SSH public key`, { line: e.lineNo });
  }
}

/** Adds the keys of `source` that are not present yet; audits and logs one fingerprint per added key. */
export async function addSshKeys(
  deps: SshKeysDeps,
  actorId: string,
  source: string,
  now = new Date(),
): Promise<SshKeyAddResult> {
  const keys = await keysOf(deps.fetch, source);
  const how = isUrlLike(source) ? "url" : "paste";
  // read after the download, then edit synchronously: no other request can interleave between read and rename
  const { state, text } = readForEdit(deps.home);
  const have = new Set(parseAuthorizedKeys(text).entries.map((e) => e.key.id));
  const add = keys.filter((k) => !have.has(k.id));
  if (add.length > 0) writeAtomic(deps.home, appendKeys(text, add), state === "ok", now);
  for (const k of add) {
    recordAudit(deps.db, { actorId, action: "ssh.key_add", target: k.fingerprint, meta: { source: how } });
    log.info(`[ssh] user ${actorId} added SSH key ${k.fingerprint} (${how})`);
  }
  return { added: add.map((k) => k.fingerprint), skipped: keys.length - add.length, status: sshKeysStatus(deps) };
}

/**
 * Removes every line of `fingerprint`. While sshd is key-only it refuses to remove a usable key (SshKeyEntry.usable,
 * the flagged shipped key included) when no other usable key would remain; removing an unusable key never reduces access, so it is always allowed.
 * Audited, fingerprint only.
 */
export function removeSshKey(
  deps: SshKeysDeps,
  actorId: string,
  fingerprint: string,
  now = new Date(),
): SshKeyRemoveResult {
  if (!FINGERPRINT_RE.test(fingerprint)) throw new ApiError(400, "bad_fingerprint", "not a SHA256 fingerprint");
  const { state, text } = readForEdit(deps.home);
  const next = removeKeyLines(text, fingerprint);
  if (state === "missing" || next.removed === 0) throw new ApiError(404, "key_not_found", "no such key");
  const before = entriesOf(text, isMine(deps.db)).keys;
  const removingUsable = before.some((k) => k.fingerprint === fingerprint && k.usable);
  const usableLeft = before.filter((k) => k.usable && k.fingerprint !== fingerprint).length;
  if (removingUsable && usableLeft === 0 && sshdKeyOnly(deps.prefix)) {
    const others = before.length - 1;
    throw others === 0
      ? new ApiError(409, "last_key", "this is the last key and SSH accepts keys only; add another key first")
      : new ApiError(
          409,
          "last_usable_key",
          "the other keys cannot open a shell (limited by command=, from=, no-pty or restrict) " +
            "and SSH accepts keys only; add another key first",
          { others },
        );
  }
  writeAtomic(deps.home, next.text, true, now);
  recordAudit(deps.db, { actorId, action: "ssh.key_remove", target: fingerprint, meta: { lines: next.removed } });
  log.info(`[ssh] user ${actorId} removed SSH key ${fingerprint} (${next.removed} line(s))`);
  return { removed: next.removed, status: sshKeysStatus(deps) };
}

/** Hides the "shipped by server-termux" hint: stores the flagged key's fingerprint in app_meta and audits it. */
export function markKeyMine(deps: SshKeysDeps, actorId: string, fingerprint: string): SshKeysStatus {
  if (fingerprint !== MAINTAINER_KEY_FINGERPRINT)
    throw new ApiError(400, "bad_fingerprint", "only the flagged key can be marked as yours");
  deps.db.transaction((tx) => {
    tx.insert(appMeta).values({ key: MINE_META_KEY, value: "1" }).onConflictDoNothing().run();
    recordAudit(tx as unknown as Db, { actorId, action: "ssh.key_mine", target: fingerprint });
  });
  log.info(`[ssh] user ${actorId} marked SSH key ${fingerprint} as theirs`);
  return sshKeysStatus(deps);
}
