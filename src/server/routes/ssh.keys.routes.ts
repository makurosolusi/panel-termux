import type { SshKeyRemoveConfirm } from "../../shared/ssh.keys.types";
import type { Auth } from "../auth/auth.service";
import { assertFresh, roleGuard } from "../auth/role.guard";
import { addSshKeys, markKeyMine, removeSshKey, type SshKeysDeps, sshKeysStatus } from "../ssh/ssh.keys.service";
import { ApiError } from "./http.error";
import { panelOnError } from "./panel.routes";

/** Words the owner may type to remove a key, one per UI locale (SshKeyRemoveInput). */
const REMOVE_CONFIRM: ReadonlySet<unknown> = new Set<SshKeyRemoveConfirm>(["remove", "hapus"]);

const field = (body: unknown, name: string): unknown =>
  typeof body === "object" && body !== null ? (body as Record<string, unknown>)[name] : undefined;

/** super_admin SSH key manager under /dev/security/ssh-keys: list; add and remove need a fresh session. */
export function createSshKeysRoutes(auth: Auth, deps: SshKeysDeps) {
  return roleGuard(auth, "/dev", "super_admin")
    .onError(panelOnError as never)
    .get("/security/ssh-keys", () => sshKeysStatus(deps))
    .post("/security/ssh-keys", ({ body, user, session }) => {
      assertFresh(session);
      const source = field(body, "source");
      if (typeof source !== "string") throw new ApiError(400, "no_key", "paste a public key or an https URL");
      return addSshKeys(deps, user.id, source);
    })
    .post("/security/ssh-keys/mine", ({ body, user, session }) => {
      assertFresh(session);
      const fingerprint = field(body, "fingerprint");
      return markKeyMine(deps, user.id, typeof fingerprint === "string" ? fingerprint : "");
    })
    .post("/security/ssh-keys/remove", ({ body, user, session }) => {
      assertFresh(session);
      if (!REMOVE_CONFIRM.has(field(body, "confirm")))
        throw new ApiError(400, "confirm_mismatch", 'type "remove" to confirm');
      const fingerprint = field(body, "fingerprint");
      return removeSshKey(deps, user.id, typeof fingerprint === "string" ? fingerprint : "");
    });
}
