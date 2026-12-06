import type { DriveErrorCode } from "../../shared/backup.drive.types";
import type { BackupItemErrorCode } from "../../shared/backup.types";
import { TargetError } from "./backup.target";

// fetch-based Google Drive v3 client (PLAN/10 §5, §5.1). No SDK. Every failure becomes a DriveError built from the
// HTTP status + Google `reason` only: never from headers, never with a token or file contents in it (Rule 7).
// Facts checked 2026-12-06 against developers.google.com/workspace/drive/api/guides/manage-uploads, handle-errors and
// reference/rest/v3/files: resumable init = POST /upload/drive/v3/files?uploadType=resumable → 200 + Location; chunks
// in multiples of 256 KiB with `Content-Range: bytes a-b/total`; 308 + `Range: bytes=0-n` (no Range = nothing kept);
// status query = empty PUT `Content-Range: bytes */total`; 404 = session expired → restart; other 4xx → restart;
// 5xx → resume; 403 storageQuotaExceeded / userRateLimitExceeded / rateLimitExceeded, 429 rateLimitExceeded.

/** Google API origin (tests and fake mode pass their own). */
export const DRIVE_API_BASE = "https://www.googleapis.com";
/** Resumable chunk: 32 × 256 KiB (PLAN/10 N6). */
export const DRIVE_CHUNK_BYTES = 8 * 1024 * 1024;
const CHUNK_UNIT = 256 * 1024;
export const FOLDER_MIME = "application/vnd.google-apps.folder";
/** Per-chunk retry budget (PLAN/10 §5.1). */
const MAX_TRIES = 8;
const BACKOFF_FIRST_MS = 2000;
const BACKOFF_CAP_MS = 60_000;
const HTTP_RESUME = 308;
const HTTP_NOT_FOUND = 404;
const HTTP_UNAUTHORIZED = 401;
const HTTP_TOO_MANY = 429;
const HTTP_SERVER_ERROR = 500;
const ENABLE_URL_RE = /https:\/\/console\.(?:developers|cloud)\.google\.com\/[^\s"'<>]+/;

/** A coded Drive failure; `enableUrl` = Google's project-specific "enable the API" link when it sent one. */
export class DriveError extends TargetError {
  constructor(
    readonly code: DriveErrorCode,
    detail: string,
    readonly enableUrl: string | null = null,
  ) {
    super(itemCodeOf(code), `${code}: ${detail}`.slice(0, 300));
    this.name = "DriveError";
  }
}

function itemCodeOf(code: DriveErrorCode): BackupItemErrorCode {
  if (code === "drive_quota_low") return "quota_low";
  if (code === "drive_unreachable" || code === "drive_rate_limited") return "upload_failed";
  return "drive_error";
}

type GoogleErrorBody = {
  error?: {
    message?: string;
    status?: string;
    errors?: { reason?: string }[];
    details?: { reason?: string; metadata?: { activationUrl?: string } }[];
  };
};

/** Maps a failed Drive response to a DriveError (exported for tests). */
export async function driveErrorFrom(res: Response): Promise<DriveError> {
  const body = (await res.json().catch(() => ({}))) as GoogleErrorBody;
  const reasons = [
    ...(body.error?.errors ?? []).map((e) => e.reason),
    ...(body.error?.details ?? []).map((d) => d.reason),
    body.error?.status,
  ].filter((r): r is string => typeof r === "string");
  const has = (...r: string[]) => reasons.some((x) => r.includes(x));
  const detail = `HTTP ${res.status}${reasons.length ? ` ${reasons.join(",")}` : ""}`;
  if (has("accessNotConfigured", "SERVICE_DISABLED")) {
    const meta = body.error?.details?.find((d) => d.metadata?.activationUrl)?.metadata?.activationUrl;
    return new DriveError("drive_api_off", detail, meta ?? body.error?.message?.match(ENABLE_URL_RE)?.[0] ?? null);
  }
  if (has("storageQuotaExceeded")) return new DriveError("drive_quota_low", detail);
  if (res.status === HTTP_TOO_MANY || has("userRateLimitExceeded", "rateLimitExceeded"))
    return new DriveError("drive_rate_limited", detail);
  if (has("insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT", "insufficientScopes"))
    return new DriveError("drive_scope_missing", detail);
  if (res.status === HTTP_UNAUTHORIZED) return new DriveError("drive_access_revoked", detail);
  return new DriveError("drive_error", detail);
}

const unreachable = (e: unknown) =>
  e instanceof DriveError ? e : new DriveError("drive_unreachable", (e as Error)?.name ?? "network error");

/** What the client needs: fetch, a fresh access token per request, the API origin, and a sleep (tests: no wait). */
export type DriveHttp = {
  fetch: typeof fetch;
  token: () => Promise<string>;
  base?: string;
  sleep?: (ms: number) => Promise<unknown>;
  chunkBytes?: number;
};

/** File fields the panel reads. */
export type DriveFile = { id: string; size?: string; sha256Checksum?: string; webViewLink?: string };

/** Google Drive v3 calls used by the backup target and the connect flow. */
export function driveClient(http: DriveHttp) {
  const base = http.base ?? DRIVE_API_BASE;
  const sleep = http.sleep ?? ((ms: number) => Bun.sleep(ms));
  const chunk = http.chunkBytes ?? DRIVE_CHUNK_BYTES;
  if (chunk % CHUNK_UNIT !== 0) throw new Error(`drive chunk ${chunk} B is not a multiple of 256 KiB`);

  async function call(url: string, init: RequestInit = {}): Promise<Response> {
    const token = await http.token();
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${token}`);
    let res: Response;
    try {
      res = await http.fetch(url.startsWith("http") ? url : `${base}${url}`, { ...init, headers });
    } catch (e) {
      throw unreachable(e);
    }
    return res;
  }
  async function json<T>(url: string, init?: RequestInit): Promise<T> {
    const res = await call(url, init);
    if (!res.ok) throw await driveErrorFrom(res);
    return (await res.json()) as T;
  }
  const q = (s: string) => s.replaceAll("\\", "\\\\").replaceAll("'", "\\'");

  /** Next resume offset from a 308's Range header (`bytes=0-n` → n+1; none → 0). */
  const offsetOf = (res: Response) => {
    const m = res.headers.get("range")?.match(/bytes=0-(\d+)/);
    return m ? Number(m[1]) + 1 : 0;
  };

  /** Uploads `file` through one resumable session; resumes after drops; returns the file id. */
  async function uploadOnce(file: string, meta: object): Promise<string> {
    const size = Bun.file(file).size;
    const init = await call("/upload/drive/v3/files?uploadType=resumable&fields=id", {
      method: "POST",
      headers: {
        "content-type": "application/json; charset=UTF-8",
        "x-upload-content-type": "application/octet-stream",
        "x-upload-content-length": String(size),
      },
      body: JSON.stringify(meta),
    });
    if (!init.ok) throw await driveErrorFrom(init);
    const session = init.headers.get("location");
    if (!session) throw new DriveError("drive_error", "resumable init without Location");
    let offset = 0;
    let tries = 0;
    for (;;) {
      const end = Math.min(offset + chunk, size);
      let res: Response | null = null;
      try {
        res = await call(session, {
          method: "PUT",
          headers: { "content-range": size === 0 ? "bytes */0" : `bytes ${offset}-${end - 1}/${size}` },
          body: size === 0 ? new Uint8Array(0) : Bun.file(file).slice(offset, end),
        });
      } catch (e) {
        if (!(e instanceof DriveError) || e.code !== "drive_unreachable") throw e;
      }
      if (res && (res.status === 200 || res.status === 201)) return ((await res.json()) as DriveFile).id;
      if (res?.status === HTTP_RESUME) {
        offset = offsetOf(res);
        tries = 0;
        continue;
      }
      if (res && res.status < HTTP_SERVER_ERROR && res.status !== HTTP_TOO_MANY) throw await driveErrorFrom(res);
      // Drop, 5xx or 429: back off, ask how much Google has, go on from there.
      // ponytail: 8 tries per chunk with 2–60 s waits (~3.5 min); a longer outage fails the item, the next run retries.
      if (++tries >= MAX_TRIES)
        throw res ? await driveErrorFrom(res) : new DriveError("drive_unreachable", `no answer after ${tries} tries`);
      await sleep(Math.min(BACKOFF_FIRST_MS * 2 ** (tries - 1), BACKOFF_CAP_MS));
      const st = await call(session, { method: "PUT", headers: { "content-range": `bytes */${size}` } }).catch(
        () => null,
      );
      if (st && (st.status === 200 || st.status === 201)) return ((await st.json()) as DriveFile).id;
      if (st?.status === HTTP_RESUME) offset = offsetOf(st);
      else if (st && st.status < HTTP_SERVER_ERROR && st.status !== HTTP_TOO_MANY) throw await driveErrorFrom(st);
    }
  }

  return {
    /** Email of the account and its storage quota (`limit` absent = unlimited). */
    about: () =>
      json<{ user?: { emailAddress?: string }; storageQuota?: { limit?: string; usage?: string } }>(
        "/drive/v3/about?fields=user(emailAddress),storageQuota(limit,usage)",
      ),

    /** The folder `name` under `parent` (root when null) that this app made, created when missing. */
    async findOrCreateFolder(name: string, parent: string | null): Promise<DriveFile> {
      const where = `name = '${q(name)}' and mimeType = '${FOLDER_MIME}' and trashed = false and '${parent ?? "root"}' in parents`;
      const list = await json<{ files: DriveFile[] }>(
        `/drive/v3/files?spaces=drive&fields=files(id,webViewLink)&q=${encodeURIComponent(where)}`,
      );
      if (list.files[0]) return list.files[0];
      return json<DriveFile>("/drive/v3/files?fields=id,webViewLink", {
        method: "POST",
        headers: { "content-type": "application/json; charset=UTF-8" },
        body: JSON.stringify({ name, mimeType: FOLDER_MIME, ...(parent ? { parents: [parent] } : {}) }),
      });
    },

    /**
     * Resumable upload of `file` (PLAN/10 §5.1). A 404/4xx on the session (expired, restart asked) gets one new
     * session from byte 0, then the item fails. Returns the file's id, size and sha256Checksum as Drive reports them.
     */
    async upload(file: string, meta: { name: string; parents: string[]; appProperties?: Record<string, string> }) {
      let id: string;
      try {
        id = await uploadOnce(file, meta);
      } catch (e) {
        if (!(e instanceof DriveError) || e.code !== "drive_error") throw e;
        id = await uploadOnce(file, meta);
      }
      return json<DriveFile>(`/drive/v3/files/${encodeURIComponent(id)}?fields=id,size,sha256Checksum`);
    },

    /** Permanent delete of a file (no trash). false = Drive says it does not exist (404). */
    async remove(id: string): Promise<boolean> {
      const res = await call(`/drive/v3/files/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (res.ok) return true;
      if (res.status === HTTP_NOT_FOUND) return false;
      throw await driveErrorFrom(res);
    },

    /**
     * Moves a folder to the trash (security review P3): a permanent folder delete would also delete anything the
     * user put in it; the trash keeps that recoverable for 30 days. 404 = already gone.
     */
    async trash(id: string): Promise<void> {
      const res = await call(`/drive/v3/files/${encodeURIComponent(id)}?fields=id`, {
        method: "PATCH",
        headers: { "content-type": "application/json; charset=UTF-8" },
        body: JSON.stringify({ trashed: true }),
      });
      if (res.ok || res.status === HTTP_NOT_FOUND) return;
      throw await driveErrorFrom(res);
    },

    /** The file's bytes as a stream. */
    async media(id: string): Promise<ReadableStream<Uint8Array>> {
      const res = await call(`/drive/v3/files/${encodeURIComponent(id)}?alt=media`);
      if (!res.ok || !res.body) throw await driveErrorFrom(res);
      return res.body;
    },
  };
}

/** The Drive client API. */
export type DriveClient = ReturnType<typeof driveClient>;
