// In-UI integration fixes through the API on the fake `broken_apps` scenario (PLAN/06 §9, §10 criteria 1–4, 7).
import { describe, expect, spyOn, test } from "bun:test";
import { appendFileSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createApiHandler } from "@/server/http/api.handler";
import { ApiError } from "@/server/routes/http.error";
import { listFixBackups } from "@/server/sites/fix.backup";
import type { FixPreview, FixResult } from "@/shared/fix.types";
import type { Integration } from "@/shared/site.types";
import { siteHarness } from "./site.harness";

const h = siteHarness({ fake: { integration: "broken_apps" } });
const { appsJson: file, call, json } = h;
const KEY = "apps_json_rebuild";

const integration = async () => json<Integration>(await call("POST", "/integration/verify"));
const preview = async () => json<FixPreview>(await call("POST", `/integration/fixes/${KEY}/preview`));
const expectOf = (p: FixPreview) => Object.fromEntries(p.files.map((f) => [f.path, f.sha]));
const apply = async (status = 200) =>
  json<FixResult>(await call("POST", `/integration/fixes/${KEY}`, { expect: expectOf(await preview()) }), status);
const audit = (action: string) =>
  h.db.$client.query("SELECT target, meta FROM audit_log WHERE action = ? ORDER BY rowid").all(action) as {
    target: string;
    meta: string;
  }[];

describe("integration fixes API", () => {
  let original: Buffer;

  test("roles and CSRF: user 403, no X-Requested-With 403; the removed pm2 restart is 404", async () => {
    original = readFileSync(file);
    const path = `/integration/fixes/${KEY}/preview`;
    expect((await call("POST", path, undefined, h.userCookie)).status).toBe(403);
    // The CSRF guard wraps the routes in createApiHandler (as in production).
    const res = await createApiHandler(h.api, { appBaseUrl: "http://localhost" })(
      new Request(`http://localhost/api/panel${path}`, {
        method: "POST",
        headers: { origin: "http://localhost", cookie: h.admin },
      }),
    );
    expect(res.status).toBe(403);
    expect((await call("POST", "/integration/pm2/restart")).status).toBe(404);
  });

  test("card: one error, one fix", async () => {
    const i = await integration();
    expect(i.checks?.filter((c) => c.state === "error").map((c) => c.key)).toEqual(["apps_json"]);
    expect(i.ready).toBe(false);
    expect(i.fixes).toEqual([{ key: KEY, checks: ["apps_json"], available: true }]);
    expect(i.lastFixes).toEqual([]);
  });

  test("preview writes nothing; unknown and removed keys 404", async () => {
    const mtime = statSync(file).mtimeMs;
    const p = await preview();
    const sha = new Bun.CryptoHasher("sha256").update(original).digest("hex");
    expect(p.files).toMatchObject([{ file: "apps_json", path: file, sha }]);
    expect(statSync(file).mtimeMs).toBe(mtime);
    expect(existsSync(join(h.dir, "fix-backups"))).toBe(false);
    for (const key of ["nope", "ecosystem_block", "pm2_auto_exit"])
      expect(await json(await call("POST", `/integration/fixes/${key}/preview`), 404)).toMatchObject({
        error: "not_found",
      });
  });

  test("busy: a site job or a backup → 409 busy, nothing written", async () => {
    const busy = spyOn(h.api.decorator.backup, "busy").mockReturnValue(true);
    try {
      expect(await apply(409)).toMatchObject({ error: "busy" });
    } finally {
      busy.mockRestore();
    }
    const idle = spyOn(h.api.decorator.siteJobs, "assertIdle").mockImplementation(() => {
      throw new ApiError(409, "busy", "another site job is running");
    });
    try {
      expect(await apply(409)).toMatchObject({ error: "busy" });
    } finally {
      idle.mockRestore();
    }
    expect(readFileSync(file).equals(original)).toBe(true);
  });

  test("file edited between preview and apply → 409 changed, file untouched", async () => {
    const p = await preview();
    appendFileSync(file, "edited on the phone\n");
    const edited = readFileSync(file);
    const r = await call("POST", `/integration/fixes/${KEY}`, { expect: expectOf(p) });
    expect(await json(r, 409)).toMatchObject({ error: "changed" });
    expect(readFileSync(file).equals(edited)).toBe(true);
    writeFileSync(file, original);
  });

  test("apply: mode 600, backup, no service touched, audit without content; a second apply is unchanged", async () => {
    const { apps, runit } = h.system;
    const spies = [spyOn(apps, "control"), spyOn(apps, "remove"), spyOn(apps, "load"), spyOn(runit, "control")];
    let r: FixResult;
    try {
      r = await apply();
      for (const s of spies) expect(s).not.toHaveBeenCalled();
    } finally {
      for (const s of spies) s.mockRestore();
    }
    expect(r).toMatchObject({ key: KEY, outcome: "applied" });
    expect(r).not.toHaveProperty("restart");
    expect(readFileSync(file, "utf8")).toBe("[]\n");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const [backup] = listFixBackups(h.dir, "apps_json");
    expect(readFileSync(backup?.path as string).equals(original)).toBe(true);
    expect(r.integration.ready).toBe(true);
    expect(r.integration.lastFixes).toMatchObject([{ id: backup?.id, file: "apps_json", changedSince: false }]);
    const [row] = audit("integration.fix");
    expect(JSON.parse(row?.meta as string)).toMatchObject({ key: KEY, outcome: "applied", backupId: backup?.id });
    expect(row?.meta).not.toContain("demo-api");
    const mtime = statSync(file).mtimeMs;
    const again = await json<FixResult>(await call("POST", `/integration/fixes/${KEY}`, { expect: {} }));
    expect(again.outcome).toBe("unchanged");
    expect(statSync(file).mtimeMs).toBe(mtime);
  });

  test("restore: bad ids 404; edited file needs force; restore puts the original back byte for byte", async () => {
    for (const id of ["..%2F..%2Fsecret", "apps_json.20261127-000000-deadbeef", "pm2_run.x"])
      expect(await json(await call("POST", `/integration/backups/${id}/restore`, {}), 404)).toMatchObject({
        error: "not_found",
      });
    const backup = listFixBackups(h.dir, "apps_json")[0]?.id as string;
    const fixed = readFileSync(file);
    appendFileSync(file, "\n");
    expect((await integration()).lastFixes?.map((b) => [b.file, b.changedSince])).toEqual([["apps_json", true]]);
    const r409 = await call("POST", `/integration/backups/${backup}/restore`, {});
    expect(await json(r409, 409)).toMatchObject({ error: "changed_since" });
    writeFileSync(file, fixed);
    const r = await json<FixResult>(await call("POST", `/integration/backups/${backup}/restore`, {}));
    expect(r).toMatchObject({ key: "restore", outcome: "restored" });
    expect(readFileSync(file).equals(original)).toBe(true);
    // Undo of the undo: the fixed file was backed up too.
    expect(r.integration.lastFixes).toMatchObject([{ file: "apps_json", changedSince: false }]);
    expect(JSON.parse(audit("integration.restore")[0]?.meta as string)).toMatchObject({
      backupId: backup,
      forced: false,
    });
  });

  test("sites_dir_create: makes the folder and apps.json; outside HOME it is refused", async () => {
    rmSync(join(h.home, "sites"), { recursive: true });
    const i = await integration();
    expect(i.fixes).toEqual([{ key: "sites_dir_create", checks: ["sites_dir", "apps_json"], available: true }]);
    const r = await json<FixResult>(await call("POST", "/integration/fixes/sites_dir_create", { expect: {} }));
    expect(r.integration.ready).toBe(true);
    expect(statSync(join(h.home, "sites")).mode & 0o777).toBe(0o700);
    expect(readFileSync(file, "utf8")).toBe("[]\n");
    h.db.$client.run("INSERT INTO setting (key, value, updated_at) VALUES ('sites.dir', '/nonexistent/x', 0)");
    try {
      expect((await integration()).fixes).toMatchObject([{ available: false, reason: "sites_dir_outside_home" }]);
    } finally {
      h.db.$client.run("DELETE FROM setting WHERE key = 'sites.dir'");
    }
  });
});
