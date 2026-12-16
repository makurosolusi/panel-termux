import { describe, expect, test } from "bun:test";
import { tSite } from "@/web/i18n/en.site";
import { localAddress } from "@/web/site/site.card";
import {
  checkRequest,
  createBody,
  createPlan,
  EMPTY_SITE_FORM,
  type SiteForm,
  targetReady,
} from "@/web/site/site.check";

// test-only fixtures
const noDomain = (over: Partial<SiteForm> = {}): SiteForm => ({
  ...EMPTY_SITE_FORM,
  name: " blog ",
  hostnames: [""],
  port: "3001",
  ...over,
});
const OK = { ok: true, issues: [] };

describe("sites without a Cloudflare tunnel", () => {
  test("the check request needs only name and port, and sends no hostname", () => {
    const req = checkRequest(noDomain(), true);
    expect(req).toEqual({ name: "blog", port: 3001, database: false });
    expect(req).not.toHaveProperty("hostname");
    expect(checkRequest(noDomain({ name: " " }), true)).toBeNull();
    expect(checkRequest(noDomain({ port: "x" }), true)).toBeNull();
  });

  test("with a tunnel an empty domain still blocks the check", () => {
    expect(checkRequest(noDomain())).toBeNull();
    expect(checkRequest(noDomain(), false)).toBeNull();
    expect(targetReady(noDomain(), OK, false)).toBe(false);
  });

  test("step 1 is ready without a domain once the check passed", () => {
    expect(targetReady(noDomain(), OK, false, true)).toBe(true);
    expect(targetReady(noDomain(), OK, true, true)).toBe(false);
    expect(targetReady(noDomain(), undefined, false, true)).toBe(false);
  });

  test("the create body has no hostname fields", () => {
    const body = createBody(noDomain());
    expect(body).toEqual({ name: "blog", port: 3001, database: false });
    expect(body).not.toHaveProperty("hostname");
    expect(body).not.toHaveProperty("extraHostnames");
  });

  test("the plan drops the four domain steps; with a domain it keeps all eight", () => {
    const plan = createPlan(createBody(noDomain({ database: true })), "unknown");
    expect(plan).toEqual([
      "Recheck the name, domain and port",
      "Create the folder ~/sites/blog",
      "Create the blog database and its role",
      "Write .env (PORT and DATABASE_URL)",
    ]);
    expect(createPlan({ name: "blog", hostname: "a.contoh.com", database: false }, "token")).toHaveLength(8);
  });

  test("copy: port hint names the range, the ready line and the error code exist", () => {
    expect(tSite.wizard.noTunnelHint(3000, 3099)).toContain("Pick a port from 3000-3099.");
    expect(tSite.wizard.noTunnelHint(3000, 3099)).toContain("127.0.0.1:3000-3099:3000-3099");
    expect(tSite.errorCodes.no_tunnel).toContain("without a Cloudflare tunnel");
  });

  test("a site without a domain shows its local address", () => {
    expect(localAddress(3005)).toBe("127.0.0.1:3005");
  });

  test("a domain typed before the integration loaded is dropped once noTunnel is known", () => {
    const typed = noDomain({ hostnames: ["Blog.contoh.com", "b.contoh.com"] });
    const req = checkRequest(typed, true);
    expect(req).toEqual({ name: "blog", port: 3001, database: false });
    expect(req).not.toHaveProperty("hostname");
    expect(req).not.toHaveProperty("extraHostnames");
    const body = createBody(typed, true);
    expect(body).toEqual({ name: "blog", port: 3001, database: false });
    expect(createBody(typed).hostname).toBe("blog.contoh.com");
  });
});
