// Whether Termux sshd only accepts keys: `panel init --ssh-key`'s drop-in (PLAN/07 K22) or a config that turns
// password sign-in off. Shared by init (writes the drop-in), the boot script and the authorized_keys manager.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** `panel init --ssh-key`'s drop-in in `$PREFIX/etc/ssh/sshd_config.d` (K22). */
export const DROP_IN_NAME = "10-key-only.conf";

const readOr = (f: string) => (existsSync(f) ? readFileSync(f, "utf8") : "");
const PASSWORD_OFF = /^\s*PasswordAuthentication\s+no\b/im;
const PUBLICKEY_ONLY = /^\s*AuthenticationMethods\s+publickey\s*$/im;

/**
 * True when sshd under `prefix` signs in with keys only: our drop-in exists, or sshd_config or any drop-in turns
 * password sign-in off. ponytail: a `no` anywhere wins even where sshd's first-match rule would pick an earlier `yes`;
 * this errs toward "key-only", i.e. toward refusing to remove the last key. Parse Include order if that ever blocks someone.
 */
export function sshdKeyOnly(prefix: string): boolean {
  const etc = join(prefix, "etc", "ssh");
  const dropInDir = join(etc, "sshd_config.d");
  if (existsSync(join(dropInDir, DROP_IN_NAME))) return true;
  const dropIns = existsSync(dropInDir) ? readdirSync(dropInDir).map((f) => readOr(join(dropInDir, f))) : [];
  return [readOr(join(etc, "sshd_config")), ...dropIns].some((t) => PASSWORD_OFF.test(t) || PUBLICKEY_ONLY.test(t));
}
