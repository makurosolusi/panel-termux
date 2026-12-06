import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { MAINTAINER_KEY_FINGERPRINT, type SshKeyEntry, type SshKeysStatus } from "@/shared/ssh.keys.types";
import { tSecurity } from "@/web/i18n/en.security";
import { keyName, removeRisk, shortFingerprint, sortedKeys } from "@/web/security/ssh-keys.state";

// test-only fingerprints
const key = (fingerprint: string, over: Partial<SshKeyEntry> = {}): SshKeyEntry => ({
  type: "ssh-ed25519",
  fingerprint,
  comment: "me@laptop",
  options: false,
  count: 1,
  maintainer: false,
  usable: true,
  ...over,
});
const A = key("SHA256:SUtt8ELqeS6JF9NPp+htE5umJdW12s424rKJ2mgi94c");
const B = key(MAINTAINER_KEY_FINGERPRINT, { maintainer: true, comment: "" });
const LIMITED = key("SHA256:limitedlimitedlimitedlimitedlimitedlimited12", { options: true, usable: false });
const status = (keys: SshKeyEntry[], keyOnly: boolean): SshKeysStatus => ({ file: "ok", keyOnly, keys, otherLines: 0 });

describe("ssh keys card helpers", () => {
  test("remove risk: last key is blocked while key-only, a warning otherwise", () => {
    expect(removeRisk(status([A], true), A)).toBe("blockedLast");
    expect(removeRisk(status([A], false), A)).toBe("last");
    // limited keys don't count as a way in; the flagged key does
    expect(removeRisk(status([A, LIMITED], true), A)).toBe("blocked");
    expect(removeRisk(status([A, LIMITED], false), A)).toBe("last");
    expect(removeRisk(status([B], true), B)).toBe("blockedLast");
    expect(removeRisk(status([A, B, LIMITED], true), B)).toBe("normal");
    expect(removeRisk(status([A, B, LIMITED], true), LIMITED)).toBe("normal");
    expect(removeRisk(status([A, { ...LIMITED, usable: true }], true), A)).toBe("normal");
  });

  test("short fingerprint, name fallback, file order", () => {
    expect(shortFingerprint(A.fingerprint)).toBe("SHA256:SUtt8ELqeS6J…");
    expect(shortFingerprint("SHA256:abc")).toBe("SHA256:abc");
    expect(keyName(A, "(none)")).toBe("me@laptop");
    expect(keyName(B, "(none)")).toBe("(none)");
    expect(sortedKeys([A, B]).map((k) => k.fingerprint)).toEqual([A.fingerprint, B.fingerprint]);
  });

  test("every error code the server sends has copy (id parity: i18n.parity); the confirm word matches the server", () => {
    const service = readFileSync("src/server/ssh/ssh.keys.service.ts", "utf8");
    const routes = readFileSync("src/server/routes/ssh.keys.routes.ts", "utf8");
    const codes = [...`${service}\n${routes}`.matchAll(/new ApiError\(\s*\d+,\s*"([a-z_]+)"/g)].map(
      (m) => m[1] as string,
    );
    expect(codes.length).toBeGreaterThan(8);
    for (const c of codes) {
      expect(tSecurity.errorCodes).toHaveProperty(c);
    }
    expect(routes).toContain(`"${tSecurity.sshKeys.removeWord}"`);
  });
});
