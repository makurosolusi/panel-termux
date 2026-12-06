import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { Elysia } from "elysia";
import { createAuth } from "@/server/auth/auth.service";
import { type Db, openDb } from "@/server/db/client";
import { runMigrations } from "@/server/db/migrate";
import { auditLog, session, user } from "@/server/db/schema";
import { createSshKeysRoutes } from "@/server/routes/ssh.keys.routes";
import type { SshKeyAddResult, SshKeyRemoveResult, SshKeysStatus } from "@/shared/ssh.keys.types";

// test-only dummy values and public keys (private halves deleted)
const BASE = "https://panel.example.com";
const KEY = "c3".repeat(32);
const ED_B64 = "AAAAC3NzaC1lZDI1NTE5AAAAIDMfS9QnMcdg1nA15nt310e+V8EyzIk/DQZUb24T2GXo";
const ED = `ssh-ed25519 ${ED_B64} a@mac`;
const ED_FP = "SHA256:SUtt8ELqeS6JF9NPp+htE5umJdW12s424rKJ2mgi94c";
const RSA_B64 =
  "AAAAB3NzaC1yc2EAAAADAQABAAABAQDBY6MH/10c/YKMldCGnnHDGLVMBi5KdtjtXzXc6HPANQrpEGcDo5J2PT11w8S1ZwBcbKGRVSsdQAqMwxtAsr2hwz5HoelTwTDN03zyz19wDutBzDZCD3zSILcZzWI+fLiRZ4yMfOM6O6xJM9nJUll1Lv2oUM9ugNdmucKfDDsnynJ0Q8S/WxQyfEt5L0PV1Yqz+D0AbYtFoRZOjnQhMGCcF57asIU3TOmkTRvbPj/nLCJI3OztzF1GNq3FByNjzWv3RH61wr75me3mZzdJpfMKC/EOBf5wFoj0KW8WrZf9N4M2LYaVJZ35Oif5RGn5EAe5IlV9OD/kOkzH5YDMI3n/";
const RSA = `ssh-rsa ${RSA_B64} b@mac`;
const RSA_FP = "SHA256:OMypD44Y2jt2VdqnkVl3+G5cCvoIWBVTPba3RJBfFM8";
const env = {
  APP_BASE_URL: BASE,
  GOOGLE_CLIENT_ID: "cid",
  GOOGLE_CLIENT_SECRET: "csecret",
  SUPER_ADMIN_EMAILS: ["root@example.com"],
};

const dir = mkdtempSync(join(tmpdir(), "panel-ssh-routes-"));
const home = join(dir, "home");
const prefix = join(dir, "prefix");
const ak = join(home, ".ssh", "authorized_keys");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let db: Db;
let auth: ReturnType<typeof createAuth>;
let api: Elysia;

async function cookieFor(userId: string): Promise<{ cookie: string; id: string }> {
  const ctx = await auth.$context;
  const s = await ctx.internalAdapter.createSession(userId);
  if (!s) throw new Error(`createSession for ${userId} returned null`);
  const k = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(KEY),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(s.token));
  const signed = `${s.token}.${btoa(String.fromCharCode(...new Uint8Array(sig)))}`;
  return { cookie: `__Secure-better-auth.session_token=${encodeURIComponent(signed)}`, id: s.id };
}
const call = (method: string, path: string, cookie: string, body?: unknown) =>
  api.handle(
    new Request(`${BASE}/api/dev/security/ssh-keys${path}`, {
      method,
      headers: { origin: BASE, cookie, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  );
const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;
const audits = () =>
  db
    .select()
    .from(auditLog)
    .all()
    .filter((a) => a.action.startsWith("ssh."));

beforeAll(() => {
  mkdirSync(home, { recursive: true });
  db = openDb(dir);
  runMigrations(db);
  db.insert(user).values({ id: "root", email: "root@example.com", name: "Root", role: "super_admin" }).run();
  db.insert(user).values({ id: "adm", email: "adm@example.com", name: "Adm", role: "admin" }).run();
  auth = createAuth({ db, env, secret: KEY });
  api = new Elysia({ prefix: "/api" }).use(
    createSshKeysRoutes(auth, { db, home, prefix, fetch: globalThis.fetch }),
  ) as unknown as Elysia;
});
beforeEach(() => {
  db.delete(auditLog).run();
  mkdirSync(join(home, ".ssh"), { recursive: true });
  writeFileSync(ak, `# mine\n${ED}\n`);
});

describe("/api/dev/security/ssh-keys", () => {
  test("only super_admin: 401 signed out, 403 admin, on every route", async () => {
    const adm = (await cookieFor("adm")).cookie;
    for (const [m, p, body] of [
      ["GET", "", undefined],
      ["POST", "", { source: RSA }],
      ["POST", "/remove", { fingerprint: ED_FP, confirm: "remove" }],
    ] as const) {
      expect((await call(m, p, "", body)).status).toBe(401);
      expect((await call(m, p, adm, body)).status).toBe(403);
    }
    expect(readFileSync(ak, "utf8")).toBe(`# mine\n${ED}\n`);
    expect(audits()).toHaveLength(0);
  });

  test("GET lists fingerprints and comments, never the key text", async () => {
    const root = (await cookieFor("root")).cookie;
    const res = await call("GET", "", root);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(ED_B64);
    expect((JSON.parse(text) as SshKeysStatus).keys.map((k) => [k.fingerprint, k.comment])).toEqual([[ED_FP, "a@mac"]]);
  });

  test("add and remove need a fresh session", async () => {
    const { cookie, id } = await cookieFor("root");
    db.update(session)
      .set({ createdAt: new Date(Date.now() - 20 * 60_000) })
      .where(eq(session.id, id))
      .run();
    const add = await call("POST", "", cookie, { source: RSA });
    expect([add.status, await errorOf(add)]).toEqual([403, "reauth_required"]);
    const rm = await call("POST", "/remove", cookie, { fingerprint: ED_FP, confirm: "remove" });
    expect([rm.status, await errorOf(rm)]).toEqual([403, "reauth_required"]);
    expect(readFileSync(ak, "utf8")).toBe(`# mine\n${ED}\n`);
  });

  test("add → audited by fingerprint; remove needs the typed word; responses and logs carry no key text", async () => {
    const root = (await cookieFor("root")).cookie;
    const lines: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((...a: unknown[]) => void lines.push(a.join(" ")));
    const spyErr = spyOn(console, "error").mockImplementation((...a: unknown[]) => void lines.push(a.join(" ")));
    try {
      const add = await call("POST", "", root, { source: RSA });
      expect(add.status).toBe(200);
      const addText = await add.text();
      expect(addText).not.toContain(RSA_B64);
      expect((JSON.parse(addText) as SshKeyAddResult).added).toEqual([RSA_FP]);

      const bad = await call("POST", "/remove", root, { fingerprint: ED_FP, confirm: "REMOVE" });
      expect([bad.status, await errorOf(bad)]).toEqual([400, "confirm_mismatch"]);
      const rm = await call("POST", "/remove", root, { fingerprint: ED_FP, confirm: "hapus" });
      expect(rm.status).toBe(200);
      expect(((await rm.json()) as SshKeyRemoveResult).status.keys.map((k) => k.fingerprint)).toEqual([RSA_FP]);
    } finally {
      spy.mockRestore();
      spyErr.mockRestore();
    }
    expect(readFileSync(ak, "utf8")).toBe(`# mine\n${RSA}\n`);
    expect(audits().map((a) => [a.action, a.target])).toEqual([
      ["ssh.key_add", RSA_FP],
      ["ssh.key_remove", ED_FP],
    ]);
    const logged = lines.join("\n");
    expect(logged).toContain(RSA_FP);
    for (const secret of [RSA_B64, ED_B64, "b@mac", "a@mac"]) {
      expect(logged).not.toContain(secret);
      expect(JSON.stringify(audits())).not.toContain(secret);
    }
  });

  test("last key while key-only → 409 last_key, file unchanged", async () => {
    const root = (await cookieFor("root")).cookie;
    mkdirSync(join(prefix, "etc", "ssh"), { recursive: true });
    writeFileSync(join(prefix, "etc", "ssh", "sshd_config"), "PasswordAuthentication no\n");
    const res = await call("POST", "/remove", root, { fingerprint: ED_FP, confirm: "remove" });
    expect([res.status, await errorOf(res)]).toEqual([409, "last_key"]);
    expect(readFileSync(ak, "utf8")).toBe(`# mine\n${ED}\n`);
    rmSync(join(prefix, "etc"), { recursive: true });
  });
});
