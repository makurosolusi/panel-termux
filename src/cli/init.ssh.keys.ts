// Public-key parsing for step 3a `ssh` (PLAN/07 K22): the shared parser (server/ssh) with the CLI's error messages.
import { KeyListError, type PublicKey, parseKeyList } from "../server/ssh/ssh.keys.parse";
import { tr } from "./cli.locale";
import { CliExit } from "./cli.output";
import { INIT_EXIT } from "./init.types";

export {
  appendKeys,
  existingKeyIds,
  type PublicKey,
  parseKey,
} from "../server/ssh/ssh.keys.parse";

/** Every key of a source text (blank and `#` lines skipped); any other line is an error naming its number, not its text. */
export function parseKeys(text: string, source: string): PublicKey[] {
  try {
    return parseKeyList(text);
  } catch (e) {
    if (!(e instanceof KeyListError)) throw e;
    if (e.reason === "private_key")
      throw new CliExit(
        INIT_EXIT.failed,
        tr(`${source} holds a PRIVATE key, not a public key.`, `${source} berisi kunci PRIVAT, bukan kunci publik.`),
        tr("use the .pub file", "pakai file .pub"),
      );
    if (e.reason === "no_key")
      throw new CliExit(INIT_EXIT.failed, tr(`${source} holds no public key.`, `${source} tidak berisi kunci publik.`));
    throw new CliExit(
      INIT_EXIT.failed,
      tr(
        `${source} line ${e.lineNo} is not an SSH public key (it must start with ssh-ed25519, ssh-rsa, ecdsa-sha2-… or sk-…).`,
        `${source} baris ${e.lineNo} bukan kunci publik SSH (harus diawali ssh-ed25519, ssh-rsa, ecdsa-sha2-… atau sk-…).`,
      ),
      tr(
        "lines that start with options such as command= are not accepted",
        "baris yang diawali opsi seperti command= tidak diterima",
      ),
    );
  }
}
