// apps.json rebuild (R&D/07 #7), fake DNS without a token (QA fix-04 MAJOR-3), restart without a folder (N9).
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { site } from "@/server/db/schema";
import { panelAppEntry } from "@/server/deploy/run.script";
import { setSetting } from "@/server/settings.service";
import { listFixBackups } from "@/server/sites/fix.backup";
import type { FixPreview, FixResult } from "@/shared/fix.types";
import type { Integration, Job } from "@/shared/site.types";
import { siteHarness } from "./site.harness";

const SECRET = "0123456789abcdef".repeat(4); // test-only: the harness secret

/** A managed site row whose folder has `files` (e.g. run + app). */
function addSite(h: ReturnType<typeof siteHarness>, name: string, port: number, files: string[]): string {
  const dir = join(h.home, "sites", name);
  mkdirSync(dir, { recursive: true });
  for (const f of files) writeFileSync(join(dir, f), "#!/bin/sh\n");
  h.db.insert(site).values({ name, port, runtime: "native", managed: true, dir }).run();
  return dir;
}

const h = siteHarness({ fake: { integration: "poco" } });
const audit = (action: string) =>
  h.db.$client.query("SELECT meta FROM audit_log WHERE action = ?").all(action) as { meta: string }[];

describe("apps_json_rebuild", () => {
  test("corrupt apps.json → one fix; rebuilt from runnable managed sites; backup; undo puts the bytes back", async () => {
    const blog = addSite(h, "blog", 3101, ["run", "app"]);
    addSite(h, "draft", 3102, ["run"]); // no binary yet: left out (D5)
    const broken = '[{"name": "blog", "env": {"DATABASE_URL": "postgresql://u:hunter2pass@127.0.0.1/b"}'; // test-only
    writeFileSync(h.appsJson, broken);
    const i = await h.json<Integration>(await h.call("POST", "/integration/verify"));
    expect(i.checks?.find((c) => c.key === "apps_json")).toMatchObject({
      state: "error",
      params: { reason: "invalid" },
    });
    expect(i.fixes?.[0]).toEqual({ key: "apps_json_rebuild", checks: ["apps_json"], available: true });

    const p = await h.json<FixPreview>(await h.call("POST", "/integration/fixes/apps_json_rebuild/preview"));
    expect(p.effects).toMatchObject({ addApps: ["blog"], fromBackup: false });
    expect(p.files[0]).toMatchObject({ file: "apps_json", path: h.appsJson });
    expect(JSON.stringify(p.files[0]?.changes)).not.toContain("hunter2pass");

    const expect_ = Object.fromEntries(p.files.map((f) => [f.path, f.sha]));
    const r = await h.json<FixResult>(
      await h.call("POST", "/integration/fixes/apps_json_rebuild", { expect: expect_ }),
    );
    expect(r.outcome).toBe("applied");
    expect(JSON.parse(readFileSync(h.appsJson, "utf8"))).toEqual([panelAppEntry("blog", blog)]);
    expect(r.integration.checks?.find((c) => c.key === "apps_json")?.state).toBe("ok");
    const [backup] = listFixBackups(h.dir, "apps_json");
    expect(readFileSync(backup?.path as string, "utf8")).toBe(broken);
    expect(r.integration.lastFixes?.[0]).toMatchObject({ file: "apps_json", affectedSites: ["blog"] });
    expect(audit("integration.fix").at(-1)?.meta).not.toContain("hunter2pass");

    const back = await h.json<FixResult>(await h.call("POST", `/integration/backups/${backup?.id}/restore`, {}));
    expect(back.outcome).toBe("restored");
    expect(readFileSync(h.appsJson, "utf8")).toBe(broken);
    // apps.json.bak parses: its entries (an adopted one with an env) are kept, the missing managed site is added
    const adopted = { name: "hand", cwd: h.home, script: "./x", env: { API_TOKEN: "hunter2pass" } }; // test-only
    writeFileSync(`${h.appsJson}.bak`, JSON.stringify([adopted]));
    const p2 = await h.json<FixPreview>(await h.call("POST", "/integration/fixes/apps_json_rebuild/preview"));
    expect(p2.effects).toEqual({ addApps: ["hand", "blog"], fromBackup: true, dir: null });
    const shown = JSON.stringify(p2.files);
    expect(shown).toContain("API_TOKEN");
    expect(shown).not.toContain("hunter2pass");
    const body = { expect: { [h.appsJson]: p2.files[0]?.sha } };
    await h.json(await h.call("POST", "/integration/fixes/apps_json_rebuild", body));
    expect(JSON.parse(readFileSync(h.appsJson, "utf8"))).toEqual([adopted, panelAppEntry("blog", blog)]);
    expect(statSync(h.appsJson).mode & 0o777).toBe(0o600);
    // an .bak that is not valid itself is no source
    writeFileSync(h.appsJson, broken);
    writeFileSync(`${h.appsJson}.bak`, JSON.stringify([{ ...adopted, watch: true }]));
    const p3 = await h.json<FixPreview>(await h.call("POST", "/integration/fixes/apps_json_rebuild/preview"));
    expect(p3.effects).toMatchObject({ addApps: ["blog"], fromBackup: false });
    writeFileSync(h.appsJson, "[]\n");
  });
});

const dnsH = siteHarness({ fake: { integration: "poco", offline: true }, defaultDns: true });

describe("fake DNS without a token", () => {
  const create = (name: string, hostname: string) =>
    dnsH.startJob("POST", "/sites", { name, hostname, database: false });
  const dnsStep = (j: Job) => j.steps.find((s) => s.key === "dns");

  test("no token: dnsMode cloudflared; out-of-zone name → dns_wrong_zone skipped; in-zone → dns_routed", async () => {
    const i = await dnsH.json<Integration>(await dnsH.call("GET", "/integration"));
    expect(i.dnsMode).toBe("cloudflared");
    const out = await create("warung", "warung.lain.org");
    expect(dnsStep(out)).toMatchObject({ status: "skipped", code: "dns_wrong_zone" });
    expect(out.status).toBe("succeeded");
    expect(dnsStep(await create("kedai", "kedai.contoh.com"))).toMatchObject({ code: "dns_routed" });
  });

  test("token set → dnsMode token and the offline fake creates the record", async () => {
    setSetting({ db: dnsH.db, secret: SECRET }, "cloudflare.api_token", "x".repeat(40), "s1"); // test-only
    const i = await dnsH.json<Integration>(await dnsH.call("POST", "/integration/verify"));
    expect(i.dnsMode).toBe("token");
    expect(dnsStep(await create("toko", "toko.lain.org"))).toMatchObject({ code: "dns_created" });
  });
});

describe("broken apps.json is not 'no sites yet' (N10)", () => {
  const n10 = siteHarness({ fake: { integration: "poco" } });
  test("the binary row is not a pass over nothing", async () => {
    writeFileSync(n10.appsJson, "{ not json");
    const i = await n10.json<Integration>(await n10.call("POST", "/integration/verify"));
    expect(i.checks?.some((c) => c.key === "apps_entries_runnable")).toBe(false);
  });
});

describe("site.restart without its folder (N9)", () => {
  test("fails at app_restart naming the folder, not 60 s later in health", async () => {
    const dir = addSite(h, "hilang", 3199, ["run", "app"]);
    rmSync(dir, { recursive: true });
    const j = await h.startJob("POST", "/sites/hilang/restart");
    expect(j.steps.find((s) => s.key === "app_restart")).toMatchObject({
      status: "failed",
      code: "restart_no_folder",
      params: { path: dir },
    });
  });
});
