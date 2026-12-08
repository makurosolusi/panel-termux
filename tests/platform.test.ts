import { describe, expect, test } from "bun:test";
import { panelListenHost } from "../src/server/http/spa.serve";
import { isContainer } from "../src/shared/platform";

describe("isContainer", () => {
  test("true only for linux + PANEL_CONTAINER=1", () => {
    expect(isContainer("linux", { PANEL_CONTAINER: "1" })).toBe(true);
    expect(isContainer("termux", { PANEL_CONTAINER: "1" })).toBe(false);
    expect(isContainer("linux", {})).toBe(false);
    expect(isContainer("linux", { PANEL_CONTAINER: "0" })).toBe(false);
  });
});

describe("panelListenHost", () => {
  test("all interfaces in a container, loopback otherwise", () => {
    expect(panelListenHost(true)).toBe("0.0.0.0");
    expect(panelListenHost(false)).toBe("127.0.0.1");
  });
});
