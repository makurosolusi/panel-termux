// Public /privacy + /terms contact endpoint, the Branding values of the Drive card and the link-social error handling.
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Elysia } from "elysia";
import { openDb } from "@/server/db/client";
import { runMigrations } from "@/server/db/migrate";
import { user } from "@/server/db/schema";
import { createLegalRoutes } from "@/server/routes/legal.routes";
import { validateContact } from "@/server/settings.registry";
import { setSetting } from "@/server/settings.service";
import { brandingValues, registrableDomain } from "@/web/backup/backup.drive.branding";
import { linkErrorOf } from "@/web/backup/backup.drive.state";
import { tBackupDrive } from "@/web/i18n/en.backup.drive";
import { tLegal } from "@/web/i18n/en.legal";

function legalApi(contact: string | null) {
  const db = openDb(mkdtempSync(join(tmpdir(), "legal-")));
  runMigrations(db);
  db.insert(user).values({ id: "root", email: "root@example.com", name: "Root", role: "super_admin" }).run();
  if (contact !== null) setSetting({ db, secret: SECRET }, "legal.contact", contact, "root");
  return new Elysia({ prefix: "/api" }).use(createLegalRoutes(db));
}
const SECRET = "0123456789abcdef".repeat(4); // test-only

describe("GET /api/legal", () => {
  test("set → the stored contact, public", async () => {
    const res = await legalApi("owner@example.com").handle(new Request("http://localhost/api/legal"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ contact: "owner@example.com" });
  });

  test("empty by default → null; never falls back to an admin email", async () => {
    const res = await legalApi(null).handle(new Request("http://localhost/api/legal"));
    expect(await res.json()).toEqual({ contact: null });
  });
});

describe("legal.contact validation", () => {
  test.each(["a@example.com", "https://example.com/contact", "http://example.com"])("accepts %s", (v) => {
    expect(validateContact(v)).toBeNull();
  });
  test.each(["", "nope", "javascript:alert(1)", "https://u:p@example.com", `a@${"x".repeat(200)}.com`])(
    "rejects %p",
    (v) => {
      expect(validateContact(v)).not.toBeNull();
    },
  );
});

describe("legal copy", () => {
  test("the English policy names the drive.file scope and its limit", () => {
    expect(JSON.stringify(tLegal.privacy)).toContain("drive.file");
    expect(tLegal.privacy.sections.length).toBeGreaterThan(0);
  });
});

describe("Branding values", () => {
  test("home, privacy, terms and authorized domain come from the panel address", () => {
    expect(brandingValues("https://panel.example.com/")).toEqual({
      appName: "Panel Termux",
      home: "https://panel.example.com",
      privacy: "https://panel.example.com/privacy",
      terms: "https://panel.example.com/terms",
      domain: "example.com",
    });
  });

  test.each([
    ["panel.example.com", "example.com"],
    ["example.com", "example.com"],
    ["a.b.example.co.id", "example.co.id"],
    ["panel.example.id", "example.id"],
    ["localhost", "localhost"],
    ["192.168.1.5", "192.168.1.5"],
  ])("registrableDomain(%s) = %s", (host, expected) => {
    expect(registrableDomain(host)).toBe(expected);
  });
});

describe("link-social return", () => {
  const msgs = tBackupDrive.connect.linkErrors;

  test("email_does_not_match shows the same-account fix with the incognito tip", () => {
    const m = linkErrorOf("?drive=error&error=email_does_not_match");
    expect(m).toBe(msgs.email_does_not_match);
    expect(m).toContain("same Google account");
    expect(m).toContain("incognito");
  });

  test("known and unknown codes each map to a plain message; error_description is never shown", () => {
    expect(linkErrorOf("?drive=error&error=access_denied")).toBe(msgs.access_denied);
    expect(linkErrorOf("?drive=error&error=whatever&error_description=<b>x</b>")).toBe(msgs.generic);
    expect(linkErrorOf("?drive=error")).toBe(msgs.generic);
  });

  test("no failure when the marker is absent or the connect succeeded", () => {
    expect(linkErrorOf("")).toBeNull();
    expect(linkErrorOf("?drive=connected")).toBeNull();
    expect(linkErrorOf("?error=email_does_not_match")).toBeNull();
  });
});
