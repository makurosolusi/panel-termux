import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyRefreshError } from "@/server/auth/google.refresh";
import { DriveError, driveClient, driveErrorFrom } from "@/server/backup/backup.drive.client";
import { withTestingHint } from "@/server/backup/backup.drive.token";
import { createFakeDrive } from "@/server/system/drive.fake";

// test-only dummy values
const TOKEN = "ya29.test-only-access-token";
const KIB = 1024;
const CHUNK = 256 * KIB;
const dir = mkdtempSync(join(tmpdir(), "panel-drive-client-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const fileOf = (name: string, size: number) => {
  const bytes = new Uint8Array(size).map((_, i) => (i * 7 + 3) % 251);
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return { path, bytes };
};
const setup = (opts: Parameters<typeof createFakeDrive>[0] = { token: TOKEN }) => {
  const fake = createFakeDrive(opts);
  const sleeps: number[] = [];
  const client = driveClient({
    fetch: fake.fetch,
    token: async () => TOKEN,
    chunkBytes: CHUNK,
    sleep: async (ms) => void sleeps.push(ms),
  });
  return { fake, client, sleeps };
};
const chunkStarts = (fake: ReturnType<typeof createFakeDrive>) =>
  fake.requests
    .filter((r) => r.method === "PUT" && r.range && !r.range.includes("*"))
    .map((r) => Number(r.range?.match(/bytes (\d+)-/)?.[1]));

describe("resumable upload", () => {
  test("sends 256 KiB-multiple chunks and stores the file byte-exact with its sha256", async () => {
    const { fake, client } = setup();
    const { path, bytes } = fileOf("a.bin", CHUNK * 4 + 1234);
    const f = await client.upload(path, { name: "a.bin", parents: ["root"] });
    expect(chunkStarts(fake)).toEqual([0, CHUNK, 2 * CHUNK, 3 * CHUNK, 4 * CHUNK]);
    expect(fake.files.get(f.id)?.body).toEqual(bytes);
    expect(f.size).toBe(String(bytes.length));
    expect(f.sha256Checksum).toBe(new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
  });

  test("a dropped connection resumes at Range+1 after asking the status (no restart from zero)", async () => {
    const { fake, client, sleeps } = setup();
    const { path, bytes } = fileOf("b.bin", CHUNK * 3);
    fake.faults.dropAfterBytes = 1000; // first chunk: Google keeps 1000 bytes, then the line drops
    const f = await client.upload(path, { name: "b.bin", parents: ["root"] });
    expect(fake.files.get(f.id)?.body).toEqual(bytes);
    expect(chunkStarts(fake)).toEqual([0, 1000, 1000 + CHUNK, 1000 + 2 * CHUNK]);
    expect(fake.requests.some((r) => r.range === `bytes */${bytes.length}`)).toBe(true);
    expect(sleeps).toEqual([2000]);
  });

  test("503 and 429 back off (2 s, 4 s, …) and resume", async () => {
    const { fake, client, sleeps } = setup();
    const { path, bytes } = fileOf("c.bin", CHUNK + 10);
    fake.faults.fail503 = 1;
    fake.faults.rate429 = 1;
    const f = await client.upload(path, { name: "c.bin", parents: ["root"] });
    expect(fake.files.get(f.id)?.body).toEqual(bytes);
    expect(sleeps).toEqual([2000, 4000]);
  });

  test("an expired session (404) restarts once with a new session from byte 0", async () => {
    const { fake, client } = setup();
    const { path, bytes } = fileOf("d.bin", CHUNK * 2);
    fake.faults.sessionGone = true;
    const f = await client.upload(path, { name: "d.bin", parents: ["root"] });
    expect(fake.files.get(f.id)?.body).toEqual(bytes);
    expect(fake.requests.filter((r) => r.method === "POST" && r.path.startsWith("/upload")).length).toBe(2);
  });

  test("an empty file uploads", async () => {
    const { fake, client } = setup();
    const { path } = fileOf("e.bin", 0);
    const f = await client.upload(path, { name: "e.bin", parents: ["root"] });
    expect(fake.files.get(f.id)?.body.length).toBe(0);
  });

  test("a lasting outage fails with drive_unreachable after the retry budget", async () => {
    const { fake, sleeps } = setup();
    const { path } = fileOf("f.bin", CHUNK);
    const dead = driveClient({
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request(input, init);
        if (req.method === "PUT") throw new TypeError("fetch failed"); // every chunk and status query drops
        return fake.fetch(req);
      }) as typeof fetch,
      token: async () => TOKEN,
      chunkBytes: CHUNK,
      sleep: async (ms) => void sleeps.push(ms),
    });
    const err = await dead.upload(path, { name: "f.bin", parents: ["root"] }).catch((e) => e);
    expect(err).toBeInstanceOf(DriveError);
    expect((err as DriveError).code).toBe("drive_unreachable");
    expect(sleeps.at(-1)).toBe(60_000);
  });

  test("works over a real HTTP connection too (fake Drive behind Bun.serve)", async () => {
    const fake = createFakeDrive({ token: TOKEN });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: fake.handle });
    try {
      const client = driveClient({
        fetch,
        token: async () => TOKEN,
        base: `http://127.0.0.1:${server.port}`,
        chunkBytes: CHUNK,
      });
      const { path, bytes } = fileOf("g.bin", CHUNK + 5);
      const f = await client.upload(path, { name: "g.bin", parents: ["root"] });
      expect(fake.files.get(f.id)?.body).toEqual(bytes);
    } finally {
      server.stop(true);
    }
  });
});

describe("error mapping (PLAN/10 §5)", () => {
  test("API off carries Google's enable link; quota, rate limit and scope map to their codes", async () => {
    const { fake, client } = setup();
    fake.faults.apiOff = true;
    const off = (await client.about().catch((e) => e)) as DriveError;
    expect(off.code).toBe("drive_api_off");
    expect(off.enableUrl).toBe(
      "https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=123",
    );
    fake.faults.apiOff = false;
    fake.faults.quotaExceeded = true;
    const { path } = fileOf("q.bin", 10);
    expect(((await client.upload(path, { name: "q", parents: ["root"] }).catch((e) => e)) as DriveError).code).toBe(
      "drive_quota_low",
    );
    const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    const svc = {
      error: {
        status: "PERMISSION_DENIED",
        details: [
          { reason: "SERVICE_DISABLED", metadata: { activationUrl: "https://console.developers.google.com/x" } },
        ],
      },
    };
    expect((await driveErrorFrom(res(403, svc))).enableUrl).toBe("https://console.developers.google.com/x");
    expect((await driveErrorFrom(res(429, {}))).code).toBe("drive_rate_limited");
    expect((await driveErrorFrom(res(403, { error: { errors: [{ reason: "userRateLimitExceeded" }] } }))).code).toBe(
      "drive_rate_limited",
    );
    expect((await driveErrorFrom(res(403, { error: { errors: [{ reason: "insufficientPermissions" }] } }))).code).toBe(
      "drive_scope_missing",
    );
    expect((await driveErrorFrom(res(401, {}))).code).toBe("drive_access_revoked");
    expect((await driveErrorFrom(res(500, { error: { message: TOKEN } }))).message).not.toContain(TOKEN);
  });

  test("a wrong token is never echoed in the error", async () => {
    const fake = createFakeDrive({ token: "other" });
    const client = driveClient({ fetch: fake.fetch, token: async () => TOKEN });
    const err = (await client.about().catch((e) => e)) as DriveError;
    expect(err.code).toBe("drive_access_revoked");
    expect(err.message).not.toContain(TOKEN);
  });

  test("invalid_grant 6–8 days after connecting = still in Testing; later = access revoked", () => {
    const revoked = new DriveError("drive_access_revoked", "token refresh: invalid_grant");
    const day = 86_400_000;
    const at = "2026-12-01T00:00:00.000Z";
    const t = Date.parse(at);
    expect((withTestingHint(revoked, at, t + 7 * day) as DriveError).code).toBe("drive_testing_expired");
    expect((withTestingHint(revoked, at, t + 30 * day) as DriveError).code).toBe("drive_access_revoked");
    expect((withTestingHint(revoked, undefined, t) as DriveError).code).toBe("drive_access_revoked");
  });

  test("refresh failures are classified from better-fetch's error shape", () => {
    expect(classifyRefreshError({ status: 400, error: "invalid_grant" })).toBe("invalid_grant");
    expect(classifyRefreshError(new TypeError("fetch failed"))).toBe("unreachable");
    expect(classifyRefreshError({ status: 500 })).toBe("other");
  });
});
