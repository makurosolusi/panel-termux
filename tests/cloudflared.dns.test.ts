// A phone-side DNS failure must not read as a tunnel failure: probe flag, verdict and copy (en + id).
import { describe, expect, test } from "bun:test";
import { probeHttps } from "@/server/system/cloudflared.termux";
import { problemCopy } from "@/shared/problem.copy";
import { detail } from "@/shared/problem.copy.en";
import { domainVerdict } from "@/web/panel/panel.status-key";

const failWith = (code?: string): typeof fetch =>
  (async () => {
    throw Object.assign(new TypeError("Unable to connect"), { code });
  }) as unknown as typeof fetch;

describe("probeHttps", () => {
  test.each(["ENOTFOUND", "EAI_AGAIN"])("%s is reported as dns", async (code) => {
    expect(await probeHttps("x.test", 50, failWith(code))).toEqual({ status: null, ms: null, dns: true });
  });
  test("other errors stay a plain failure", async () => {
    expect(await probeHttps("x.test", 50, failWith("ConnectionRefused"))).toEqual({ status: null, ms: null });
    expect(await probeHttps("x.test", 50, failWith())).toEqual({ status: null, ms: null });
  });
});

const params = (over: Record<string, number | boolean | null>) => ({ failures: 3, status: null, port: 3001, ...over });

describe("copy", () => {
  const dnsParams = params({ local: 200, dns: true });
  test("en names DNS and does not blame the tunnel", () => {
    const text = detail({ code: "domain_unreachable", target: "x", params: dnsParams });
    expect(text).toContain("DNS");
    expect(text).toContain("one.one.one.one");
    expect(text).not.toContain("problem is in the tunnel");
  });
  test("id says it in Indonesian", () => {
    const text = problemCopy("id").detail({ code: "domain_unreachable", target: "x", params: dnsParams });
    expect(text).toContain("DNS");
    expect(text).toContain("one.one.one.one");
  });
  test("non-DNS failures and a failing app keep the old wording", () => {
    const old = (p: ReturnType<typeof params>) => detail({ code: "domain_unreachable", target: "x", params: p });
    expect(old(params({ local: 200, dns: false }))).toContain("problem is in the tunnel");
    expect(old(params({ local: 502, dns: true }))).toContain("problem is in the tunnel");
    expect(old(params({ local: 200, dns: true, status: 530 }))).toContain("cloudflared tunnel");
  });
});

describe("domainVerdict", () => {
  const h = { status: null, ms: null, checkedAt: "2026-12-14T00:00:00Z", failures: 3 };
  test("dns + app answering is an unstable warning, not unhealthy", () => {
    expect(domainVerdict({ ...h, local: 200, dns: true })).toMatchObject({ key: "unstable" });
  });
  test("without dns, or with the app failing, it stays unhealthy", () => {
    expect(domainVerdict({ ...h, local: 200 }).key).toBe("unhealthy");
    expect(domainVerdict({ ...h, local: 502, dns: true }).key).toBe("unhealthy");
  });
});
