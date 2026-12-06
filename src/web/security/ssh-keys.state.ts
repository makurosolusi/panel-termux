// Pure helpers of the SSH keys card (Settings → Security): what to warn about and how to show a key.
import type { SshKeyEntry, SshKeysStatus } from "@/shared/ssh.keys.types";

/** URL of the key manager (super_admin; add/remove need a fresh session). */
export const SSH_KEYS_URL = "/api/dev/security/ssh-keys";

/**
 * How a remove dialog warns (same rule as the server): `blocked` = sshd is key-only and this is the last usable key
 * (`blockedLast` when it is the last key at all), `last` = last usable key while passwords still work.
 */
export type RemoveRisk = "blockedLast" | "blocked" | "last" | "normal";

/** Risk of removing `key` from `status`. */
export function removeRisk(status: SshKeysStatus, key: SshKeyEntry): RemoveRisk {
  const usableLeft = status.keys.filter((k) => k.usable && k.fingerprint !== key.fingerprint).length;
  if (!key.usable || usableLeft > 0) return "normal";
  if (!status.keyOnly) return "last";
  return status.keys.length === 1 ? "blockedLast" : "blocked";
}

/** Fingerprint shortened for a row on a phone: `SHA256:` + the first 12 characters + `…`; full in the title. */
export const shortFingerprint = (fp: string): string => (fp.length > 19 ? `${fp.slice(0, 19)}…` : fp);

/** The key's comment, or `fallback` when it has none. */
export const keyName = (key: SshKeyEntry, fallback: string): string => key.comment.trim() || fallback;

/** Maintainer keys first (they need action), then file order. */
export const sortedKeys = (keys: readonly SshKeyEntry[]): SshKeyEntry[] =>
  [...keys].sort((a, b) => Number(b.maintainer) - Number(a.maintainer));
