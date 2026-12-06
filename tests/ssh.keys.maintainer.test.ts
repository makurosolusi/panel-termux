// The maintainer key flag in the last-key guard. No valid key line can be made for the real maintainer fingerprint,
// so this file swaps the constant for a test key's fingerprint (module mock; kept apart from ssh.keys.test.ts).
import { afterAll, expect, mock, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as real from "@/shared/ssh.keys.types";

// test-only public keys (private halves deleted)
const ED = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDMfS9QnMcdg1nA15nt310e+V8EyzIk/DQZUb24T2GXo a@mac";
const ED_FP = "SHA256:SUtt8ELqeS6JF9NPp+htE5umJdW12s424rKJ2mgi94c";
const RSA_LINE =
  "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQDBY6MH/10c/YKMldCGnnHDGLVMBi5KdtjtXzXc6HPANQrpEGcDo5J2PT11w8S1ZwBcbKGRVSsdQAqMwxtAsr2hwz5HoelTwTDN03zyz19wDutBzDZCD3zSILcZzWI+fLiRZ4yMfOM6O6xJM9nJUll1Lv2oUM9ugNdmucKfDDsnynJ0Q8S/WxQyfEt5L0PV1Yqz+D0AbYtFoRZOjnQhMGCcF57asIU3TOmkTRvbPj/nLCJI3OztzF1GNq3FByNjzWv3RH61wr75me3mZzdJpfMKC/EOBf5wFoj0KW8WrZf9N4M2LYaVJZ35Oif5RGn5EAe5IlV9OD/kOkzH5YDMI3n/ old-maintainer";
const RSA_FP = "SHA256:OMypD44Y2jt2VdqnkVl3+G5cCvoIWBVTPba3RJBfFM8";
mock.module("@/shared/ssh.keys.types", () => ({ ...real, MAINTAINER_KEY_FINGERPRINT: RSA_FP }));

const tmp = mkdtempSync(join(tmpdir(), "panel-ssh-maint-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

test("key-only: the flagged key counts for the guard; marking it mine hides the flag, audited", async () => {
  const { openDb } = await import("@/server/db/client");
  const { runMigrations } = await import("@/server/db/migrate");
  const { auditLog, user } = await import("@/server/db/schema");
  const { ApiError } = await import("@/server/routes/http.error");
  const { markKeyMine, removeSshKey, sshKeysStatus } = await import("@/server/ssh/ssh.keys.service");
  const { DROP_IN_NAME } = await import("@/server/ssh/sshd.keyonly");
  const db = openDb(tmp);
  runMigrations(db);
  db.insert(user).values({ id: "root", email: "root@example.com", name: "Root", role: "super_admin" }).run();
  const home = join(tmp, "home");
  const prefix = join(tmp, "prefix");
  mkdirSync(join(home, ".ssh"), { recursive: true });
  mkdirSync(join(prefix, "etc", "ssh", "sshd_config.d"), { recursive: true });
  writeFileSync(join(prefix, "etc", "ssh", "sshd_config.d", DROP_IN_NAME), "PasswordAuthentication no\n");
  const ak = join(home, ".ssh", "authorized_keys");
  const deps = { db, home, prefix, fetch };
  const code = (f: () => unknown) => {
    try {
      f();
    } catch (e) {
      return e instanceof ApiError ? e.code : String(e);
    }
    return "";
  };

  // flagged key is the only key: refused
  writeFileSync(ak, `${RSA_LINE}\n`);
  expect(sshKeysStatus(deps).keys.map((k) => [k.fingerprint, k.maintainer, k.usable])).toEqual([[RSA_FP, true, true]]);
  expect(code(() => removeSshKey(deps, "root", RSA_FP))).toBe("last_key");
  // flagged key is the last usable one (the other is limited): refused too
  writeFileSync(ak, `restrict ${ED}\n${RSA_LINE}\n`);
  expect(code(() => removeSshKey(deps, "root", RSA_FP))).toBe("last_usable_key");
  // the flagged key is not the last usable one: allowed
  writeFileSync(ak, `${ED}\n${RSA_LINE}\n`);
  expect(code(() => markKeyMine(deps, "root", ED_FP))).toBe("bad_fingerprint");
  expect(markKeyMine(deps, "root", RSA_FP).keys.map((k) => [k.fingerprint, k.maintainer, k.usable])).toEqual([
    [ED_FP, false, true],
    [RSA_FP, false, true],
  ]);
  expect(
    db
      .select()
      .from(auditLog)
      .all()
      .map((a) => [a.action, a.target]),
  ).toEqual([["ssh.key_mine", RSA_FP]]);
  expect(removeSshKey(deps, "root", RSA_FP).removed).toBe(1);
});
