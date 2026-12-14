// The phone-DNS flag survives storage: insertTick/insertCheck -> lastChecksPerHost -> buildDomains; old rows read false.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@/server/db/client";
import { runMigrations } from "@/server/db/migrate";
import * as h from "@/server/monitor/monitor.history";
import { buildDomains } from "@/server/panel/domain.health";
import { problem } from "@/server/panel/overview.rules";
import { countBadge } from "@/web/panel/overview.state";

const root = mkdtempSync(join(tmpdir(), "panel-dns-store-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const T0 = Date.parse("2026-12-14T00:00:00Z"); // test-only fixed clock
const sample = (at: number): h.MetricSampleRow => ({
  at,
  batteryPct: 80,
  load5: 1,
  problemsDanger: 0,
  problemsWarning: 0,
});
const rule = (hostname: string) => ({ hostname, service: "http://127.0.0.1:3001", port: 3001 });

test("dns true round-trips; a row written without it (NULL) reads false", () => {
  const db = openDb(mkdtempSync(join(root, "d-")));
  runMigrations(db);
  h.insertTick(db, sample(T0), [
    { hostname: "old.test", at: T0, status: null, ms: null, localStatus: 200 }, // like a pre-0012 row: dns NULL
    { hostname: "new.test", at: T0, status: null, ms: null, localStatus: 200, dns: true },
  ]);
  h.insertCheck(db, { hostname: "manual.test", at: T0, status: null, ms: null, localStatus: 200, dns: true });
  const checks = h.lastChecksPerHost(db, 5);
  const dns = (host: string) => buildDomains([rule(host)], [], checks, null)[0]?.health.dns;
  expect(dns("new.test")).toBe(true);
  expect(dns("manual.test")).toBe(true);
  expect(dns("old.test")).toBe(false);
  db.$client.close();
});

test("count card: a phone-DNS warning is 'to check', a real unreachable is still 'down'", () => {
  const dnsWarn = problem("domain_unreachable", "a.test", "warning", { dns: true, local: 200 });
  const real = problem("domain_unreachable", "b.test", "danger", { dns: false, local: null });
  expect(countBadge(["domain"], [dnsWarn])).toEqual({ tone: "warning", text: "1 to check" });
  expect(countBadge(["domain"], [real])).toEqual({ tone: "danger", text: "1 down" });
});
