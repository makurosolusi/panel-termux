import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { symmetricEncrypt } from "better-auth/crypto";
import { applyPendingPanelRestore, keyCheckOf } from "@/server/backup/backup.panel.restore";
import { encryptSecret } from "@/server/crypto.service";
import { openDb } from "@/server/db/client";
import { runMigrations } from "@/server/db/migrate";

// test-only dummy keys
const KEY_A = "a".repeat(64);
const KEY_B = "b".repeat(64);
const root = mkdtempSync(join(tmpdir(), "panel-restore-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

const sha = (f: string) => new Bun.CryptoHasher("sha256").update(readFileSync(f)).digest("hex");
/** A data dir with a live panel.db (`live` marker row) and an optional staged one (`staged`). */
function setup(opts: { staged?: boolean; marker?: boolean; damage?: boolean; at?: string } = {}) {
  const dir = join(root, String(n++));
  const pending = join(dir, "restore-pending");
  mkdirSync(pending, { recursive: true });
  const mk = (file: string, tag: string) => {
    const db = new Database(file, { create: true });
    db.run("CREATE TABLE t (v TEXT)");
    db.run("INSERT INTO t VALUES (?)", [tag]);
    db.close();
  };
  mk(join(dir, "panel.db"), "live");
  writeFileSync(join(dir, "panel.db-wal"), "old wal");
  const staged = join(pending, "panel.db");
  mk(staged, "staged");
  const hash = sha(staged);
  if (opts.damage) writeFileSync(staged, "garbage");
  if (opts.staged === false) rmSync(staged);
  if (opts.marker !== false) {
    const m = { at: opts.at ?? new Date().toISOString(), runId: "r1", snapshot: "s", sha256: hash, actorId: "u1" };
    writeFileSync(
      join(pending, "pending.json"),
      JSON.stringify({ ...m, keyCheck: { ok: true, unreadable: [], driveReconnect: false } }),
    );
  }
  return { dir, hash };
}
const tag = (dir: string) => {
  const db = new Database(join(dir, "panel.db"), { readonly: true });
  try {
    return (db.query("SELECT v FROM t").get() as { v: string }).v;
  } finally {
    db.close();
  }
};

describe("applyPendingPanelRestore (boot side, crash-safe)", () => {
  test("committed staging: swapped in, old WAL dropped, staging removed", async () => {
    const { dir } = setup();
    expect((await applyPendingPanelRestore(dir))?.runId).toBe("r1");
    expect(tag(dir)).toBe("staged");
    expect(existsSync(join(dir, "panel.db-wal"))).toBe(false);
    expect(existsSync(join(dir, "restore-pending"))).toBe(false);
  });

  test("staging without a marker (crash before the commit point): live DB kept, staging removed", async () => {
    const { dir } = setup({ marker: false });
    expect(await applyPendingPanelRestore(dir)).toBeNull();
    expect(tag(dir)).toBe("live");
    expect(existsSync(join(dir, "restore-pending"))).toBe(false);
  });

  test("a damaged staged file is never swapped in", async () => {
    const { dir } = setup({ damage: true });
    expect(await applyPendingPanelRestore(dir)).toBeNull();
    expect(tag(dir)).toBe("live");
  });

  test("crash after the rename (marker left, staged gone, live = restored): finishes cleanly", async () => {
    const { dir } = setup();
    await applyPendingPanelRestore(dir);
    const again = setup({ staged: false });
    // put the restored DB in place as if the rename had happened, then rerun
    writeFileSync(join(again.dir, "panel.db"), readFileSync(join(dir, "panel.db")));
    const m = JSON.parse(readFileSync(join(again.dir, "restore-pending", "pending.json"), "utf8"));
    writeFileSync(
      join(again.dir, "restore-pending", "pending.json"),
      JSON.stringify({ ...m, sha256: sha(join(dir, "panel.db")) }),
    );
    expect((await applyPendingPanelRestore(again.dir))?.runId).toBe("r1");
    expect(existsSync(join(again.dir, "restore-pending"))).toBe(false);
  });

  test("a marker older than 10 minutes is ignored and removed; live DB kept (security review P3)", async () => {
    const { dir } = setup({ at: new Date(Date.now() - 11 * 60_000).toISOString() });
    expect(await applyPendingPanelRestore(dir)).toBeNull();
    expect(tag(dir)).toBe("live");
    expect(existsSync(join(dir, "restore-pending"))).toBe(false);
  });

  test("nothing pending → null, nothing touched", async () => {
    const dir = join(root, "empty");
    mkdirSync(dir);
    expect(await applyPendingPanelRestore(dir)).toBeNull();
  });
});

describe("keyCheckOf (data key of the backup vs this phone)", () => {
  test("secret settings and Google tokens encrypted with another key are reported, not silently broken", async () => {
    const dir = join(root, "keys");
    mkdirSync(dir);
    const db = openDb(dir);
    runMigrations(db);
    db.$client.run("INSERT INTO setting (key, value) VALUES ('alerts.telegram_bot_token', ?)", [
      encryptSecret(KEY_A, "123456:abc"),
    ]);
    db.$client.run("INSERT INTO user (id, name, email) VALUES ('u1', 'U', 'u@x.io')");
    const token = await symmetricEncrypt({ key: KEY_A, data: "1//refresh" });
    db.$client.run(
      "INSERT INTO account (id, account_id, provider_id, user_id, refresh_token) VALUES ('a1', 'g', 'google', 'u1', ?)",
      [token],
    );
    db.$client.close();
    const file = join(dir, "panel.db");
    expect(await keyCheckOf(file, KEY_A)).toEqual({ ok: true, unreadable: [], driveReconnect: false });
    expect(await keyCheckOf(file, KEY_B)).toEqual({
      ok: false,
      unreadable: ["alerts.telegram_bot_token"],
      driveReconnect: true,
    });
  });
});
