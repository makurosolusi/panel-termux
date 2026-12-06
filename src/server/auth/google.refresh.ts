import { refreshAccessToken } from "better-auth/oauth2";

// Better Auth's getAccessToken turns every refresh failure into one FAILED_TO_GET_ACCESS_TOKEN error. Drive backups
// need to tell "Google revoked the grant" (invalid_grant: Reconnect / still in Testing) from "no internet", so the
// Google provider gets this refresh function, which records the kind of the last failure before rethrowing.

/** Google's token endpoint (same as Better Auth's built-in Google provider). */
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

/** Kind of a failed refresh: the grant is gone, the endpoint was not reachable, or anything else. */
export type RefreshFailure = "invalid_grant" | "unreachable" | "other";

let last: { at: number; kind: RefreshFailure } | null = null;

/** Kind of the newest refresh failure at or after `since` (ms), else null. */
export function refreshFailureSince(since: number): RefreshFailure | null {
  return last && last.at >= since ? last.kind : null;
}

/** Classifies a refresh error: better-fetch's error object carries Google's `error`; a thrown TypeError = network. */
export function classifyRefreshError(e: unknown): RefreshFailure {
  if ((e as { error?: unknown })?.error === "invalid_grant") return "invalid_grant";
  if (e instanceof TypeError || (e as { name?: string })?.name === "TypeError") return "unreachable";
  return "other";
}

/**
 * `refreshAccessToken` option of Better Auth's Google provider. ponytail: one process-wide "last failure" slot; fine
 * while backup runs are serialized by the run lock, a per-account map if refreshes ever run in parallel.
 */
export function googleRefresh(clientId: string, clientSecret: string, tokenEndpoint = GOOGLE_TOKEN_URL) {
  return async (refreshToken: string) => {
    try {
      return await refreshAccessToken({ refreshToken, options: { clientId, clientSecret }, tokenEndpoint });
    } catch (e) {
      last = { at: Date.now(), kind: classifyRefreshError(e) };
      throw e;
    }
  };
}
