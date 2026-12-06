// SSH authorized-keys manager contract (Settings → Security, super_admin). Responses never carry key text.

/** State of ~/.ssh/authorized_keys: readable, absent, a symlink (refused), or over the size cap (refused). */
export type SshKeysFileState = "ok" | "missing" | "symlink" | "too_large";

/** One key of authorized_keys (duplicate lines of the same key are one entry with `count` > 1). */
export type SshKeyEntry = {
  type: string;
  /** SHA256 fingerprint as `ssh-keygen -l` prints it. */
  fingerprint: string;
  comment: string;
  /** The line starts with options (`from=`, `command=` …). */
  options: boolean;
  count: number;
  /** The key shipped by server-termux 0.2.2 and earlier, not yet marked "mine": the card shows a neutral hint. */
  maintainer: boolean;
  /**
   * Counts for the last-key guard: at least one line without `command=`, `from=`, `no-pty` or `restrict` (without
   * `permit-pty`). The `maintainer` flag never affects it.
   */
  usable: boolean;
};

/** GET /api/dev/security/ssh-keys. */
export type SshKeysStatus = {
  file: SshKeysFileState;
  /** sshd accepts keys only (password sign-in off): the last key cannot be removed. */
  keyOnly: boolean;
  keys: SshKeyEntry[];
  /** Lines that are neither keys nor comments; kept as they are. */
  otherLines: number;
};

/** POST …/ssh-keys: pasted key lines, or one https URL such as https://github.com/<account>.keys. */
export type SshKeyAddInput = { source: string };
/** Result of an add: fingerprints added, keys already present, and the new status. */
export type SshKeyAddResult = { added: string[]; skipped: number; status: SshKeysStatus };

/** Words the owner may type to remove a key, one per UI locale. */
export type SshKeyRemoveConfirm = "remove" | "hapus";
/** POST …/ssh-keys/remove. */
export type SshKeyRemoveInput = { fingerprint: string; confirm: SshKeyRemoveConfirm };
/** Result of a remove: how many lines went, and the new status. */
export type SshKeyRemoveResult = { removed: number; status: SshKeysStatus };

/** Fingerprint of the server-termux maintainer key that old setups left on phones. */
export const MAINTAINER_KEY_FINGERPRINT = "SHA256:bGxOit3pqW9XXs+LI1Nyijnpff++9bSFZ8mrQqSm9iw";
