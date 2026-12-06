// "Not available on this phone" states of the live metrics blocks, rendered to static markup.
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { LiveMetrics } from "@/shared/metrics.types";
import { tMetrics } from "@/web/i18n/en.metrics";
import { DatabaseServer } from "@/web/panel/databases.server";
import { TopConsumers, VitalTiles } from "@/web/panel/vitals";

const NOT_AVAILABLE = tMetrics.notAvailable;
const count = (html: string, s: string) => html.split(s).length - 1;

/** What the server sends when the phone can read none of the sections. */
const nothing: LiveMetrics = {
  sampledAt: "2026-12-06T10:00:00.000Z",
  battery: null,
  cpu: null,
  topProcesses: [],
  tunnel: null,
  postgres: null,
  unavailable: ["battery", "cpu", "processes", "tunnel", "postgres"],
};

describe("unavailable sections", () => {
  test("every live tile says not available instead of 0", () => {
    const html = renderToStaticMarkup(createElement(VitalTiles, { m: nothing }));
    // processor, load, uptime, battery power, internet traffic
    expect(count(html, NOT_AVAILABLE)).toBe(5);
    expect(html).not.toContain(">0%<");
  });

  test("a section listed as unavailable wins over stale data", () => {
    const html = renderToStaticMarkup(
      createElement(VitalTiles, {
        m: {
          ...nothing,
          unavailable: ["tunnel"],
          tunnel: { totalRequests: 1, requestErrors: 0, haConnections: 4, responses: {}, reqPerMin: 3, errPerMin: 0 },
        },
      }),
    );
    expect(html).not.toContain(tMetrics.vitals.tunnelUnit);
  });

  test("top consumers and the database server summary", () => {
    expect(renderToStaticMarkup(createElement(TopConsumers, { list: [], unavailable: true }))).toContain(NOT_AVAILABLE);
    expect(renderToStaticMarkup(createElement(TopConsumers, { list: [], unavailable: false }))).toContain(
      tMetrics.top.empty,
    );
    expect(renderToStaticMarkup(createElement(DatabaseServer, { live: nothing }))).toContain(NOT_AVAILABLE);
  });
});
