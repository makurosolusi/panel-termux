// In-memory Google Drive v3 (the endpoints the backup target uses) as a fetch function: the panel's fake mode hands it
// to the Drive client (D-W9-4: no outside calls) and tests drive it with fault switches. Same wire format as
// developers.google.com/workspace/drive/api/guides/manage-uploads (resumable 308 + Range). ponytail: memory only, so
// fake-mode Drive files are gone after a restart; a folder-backed store like .fake-s3 if QA needs that.

/** Token the panel's fake mode hands its offline Drive (no Google call, D-W9-4). */
export const FAKE_DRIVE_TOKEN = "fake-drive-token";

const FOLDER_MIME = "application/vnd.google-apps.folder";
const GB = 1024 ** 3;

type FakeFile = {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  body: Uint8Array<ArrayBuffer>;
  trashed: boolean;
};
type Session = { meta: { name: string; parents?: string[] }; total: number; got: Uint8Array[]; size: number };

/** Fault switches; counters count down per matching request. */
export type DriveFaults = {
  /** Store only the first N bytes of the next chunk, then fail like a dropped connection. */
  dropAfterBytes?: number;
  /** Answer the next N chunk PUTs with 503. */
  fail503?: number;
  /** Answer the next N chunk PUTs with 429 rateLimitExceeded. */
  rate429?: number;
  /** The next chunk PUT finds its session expired (404). */
  sessionGone?: boolean;
  /** Every call: 403 accessNotConfigured with an enable link in the message. */
  apiOff?: boolean;
  /** Uploads: 403 storageQuotaExceeded. */
  quotaExceeded?: boolean;
  /** Reported sha256Checksum is wrong (mismatch test). */
  badSha?: boolean;
  /** Bytes added to the reported usage (quota guard tests). */
  extraUsage?: number;
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const gErr = (status: number, reason: string, message = reason) =>
  json({ error: { code: status, message, errors: [{ reason, domain: "global" }] } }, status);
const hex = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");

/** Fake Drive; `token` = the bearer it accepts. `limit` null = unlimited storage. */
export function createFakeDrive(opts: { token: string; limit?: number | null; usage?: number; email?: string }) {
  const files = new Map<string, FakeFile>();
  const sessions = new Map<string, Session>();
  const faults: DriveFaults = {};
  const requests: { method: string; path: string; range: string | null }[] = [];
  let seq = 0;
  const nextId = () => `f${(++seq).toString(36)}${crypto.randomUUID().slice(0, 8)}`;
  const used = () =>
    (opts.usage ?? 0) + (faults.extraUsage ?? 0) + [...files.values()].reduce((n, f) => n + f.body.length, 0);
  const limit = opts.limit === undefined ? 15 * GB : opts.limit;

  async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const p = url.pathname;
    requests.push({ method: req.method, path: p, range: req.headers.get("content-range") });
    if (req.headers.get("authorization") !== `Bearer ${opts.token}`)
      return gErr(401, "authError", "Invalid Credentials");
    if (faults.apiOff)
      return gErr(
        403,
        "accessNotConfigured",
        "Google Drive API has not been used in project 123 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=123 then retry.",
      );
    if (p === "/drive/v3/about")
      return json({
        user: { emailAddress: opts.email ?? "owner@example.com" },
        storageQuota: { ...(limit === null ? {} : { limit: String(limit) }), usage: String(used()) },
      });
    if (p === "/drive/v3/files" && req.method === "GET") {
      const q = url.searchParams.get("q") ?? "";
      const name = q.match(/name = '((?:[^'\\]|\\.)*)'/)?.[1]?.replace(/\\(.)/g, "$1");
      const parent = q.match(/'([^']+)' in parents/)?.[1];
      const hits = [...files.values()].filter(
        (f) => !f.trashed && f.name === name && f.mimeType === FOLDER_MIME && f.parents.includes(parent ?? "root"),
      );
      return json({ files: hits.map((f) => ({ id: f.id, webViewLink: `https://drive.example/${f.id}` })) });
    }
    if (p === "/drive/v3/files" && req.method === "POST") {
      const m = (await req.json()) as { name: string; mimeType: string; parents?: string[] };
      const f = {
        id: nextId(),
        name: m.name,
        mimeType: m.mimeType,
        parents: m.parents ?? ["root"],
        body: new Uint8Array(),
        trashed: false,
      };
      files.set(f.id, f);
      return json({ id: f.id, webViewLink: `https://drive.example/${f.id}` });
    }
    if (p === "/upload/drive/v3/files" && req.method === "POST") {
      if (faults.quotaExceeded)
        return gErr(403, "storageQuotaExceeded", "The user's Drive storage quota has been exceeded.");
      const id = crypto.randomUUID();
      const total = Number(req.headers.get("x-upload-content-length") ?? -1);
      sessions.set(id, { meta: (await req.json()) as Session["meta"], total, got: [], size: 0 });
      return new Response(null, {
        headers: { location: `${url.origin}/upload/drive/v3/files?uploadType=resumable&upload_id=${id}` },
      });
    }
    if (p === "/upload/drive/v3/files" && req.method === "PUT") {
      const s = sessions.get(url.searchParams.get("upload_id") ?? "");
      if (!s || faults.sessionGone) {
        faults.sessionGone = false;
        return gErr(404, "notFound", "upload session expired");
      }
      const range = req.headers.get("content-range") ?? "";
      const status = /^bytes \*\//.test(range);
      const body = new Uint8Array(await req.arrayBuffer());
      if (!status && faults.fail503 && faults.fail503-- > 0) return gErr(503, "backendError");
      if (!status && faults.rate429 && faults.rate429-- > 0) return gErr(429, "rateLimitExceeded");
      if (!status) {
        const start = Number(range.match(/^bytes (\d+)-/)?.[1] ?? 0);
        if (start !== s.size) return gErr(400, "badRequest", `chunk starts at ${start}, have ${s.size}`);
        if (faults.dropAfterBytes !== undefined) {
          s.got.push(body.slice(0, faults.dropAfterBytes));
          s.size += Math.min(body.length, faults.dropAfterBytes);
          faults.dropAfterBytes = undefined;
          throw new TypeError("fetch failed: connection reset");
        }
        s.got.push(body);
        s.size += body.length;
      }
      if (s.size < s.total)
        return new Response(null, { status: 308, headers: s.size ? { range: `bytes=0-${s.size - 1}` } : {} });
      const all = new Uint8Array(s.size);
      let o = 0;
      for (const c of s.got) {
        all.set(c, o);
        o += c.length;
      }
      const f = {
        id: nextId(),
        name: s.meta.name,
        mimeType: "application/octet-stream",
        parents: s.meta.parents ?? ["root"],
        body: all,
        trashed: false,
      };
      files.set(f.id, f);
      sessions.delete(url.searchParams.get("upload_id") ?? "");
      return json({ id: f.id }, 200);
    }
    const fileId = p.match(/^\/drive\/v3\/files\/([^/]+)$/)?.[1];
    const f = fileId ? files.get(decodeURIComponent(fileId)) : undefined;
    if (fileId && req.method === "DELETE") {
      if (!f) return gErr(404, "notFound", "File not found");
      for (const c of [...files.values()]) if (c.parents.includes(f.id)) files.delete(c.id);
      files.delete(f.id);
      return new Response(null, { status: 204 });
    }
    if (fileId && req.method === "PATCH") {
      if (!f) return gErr(404, "notFound", "File not found");
      const m = (await req.json()) as { trashed?: boolean };
      if (m.trashed !== undefined) f.trashed = m.trashed;
      return json({ id: f.id });
    }
    if (fileId && req.method === "GET") {
      if (!f) return gErr(404, "notFound", "File not found");
      if (url.searchParams.get("alt") === "media") return new Response(f.body);
      return json({
        id: f.id,
        size: String(f.body.length),
        sha256Checksum: faults.badSha ? "0".repeat(64) : hex(f.body),
      });
    }
    return gErr(400, "badRequest", `fake drive: ${req.method} ${p} not implemented`);
  }

  return {
    files,
    faults,
    requests,
    /** fetch-compatible entry (Drive client `fetch`). */
    fetch: ((input: RequestInfo | URL, init?: RequestInit) => handle(new Request(input, init))) as typeof fetch,
    handle,
  };
}

/** The fake Drive of the panel's fake mode (one per process, accepts the fixed fake token). */
export type FakeDrive = ReturnType<typeof createFakeDrive>;
