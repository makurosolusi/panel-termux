import type { Auth } from "../auth/auth.service";
import { refreshFailureSince } from "../auth/google.refresh";
import { DriveError } from "./backup.drive.client";

/** Fresh Google access token for a Better Auth account (refreshed when needed). Throws DriveError. */
export type DriveTokenFn = (accountId: string, userId: string) => Promise<string>;

const DAY_MS = 86_400_000;
/** Google drops refresh tokens of apps in Testing after 7 days (R&D 11 §3.3); ±1 day for clocks and timing. */
const TESTING_EXPIRY_MIN_DAYS = 6;
const TESTING_EXPIRY_MAX_DAYS = 8;

/**
 * Tokens through Better Auth (PLAN/10 N3): `auth.api.getAccessToken` refreshes and stores the token; the panel keeps
 * no copy. A failed refresh is classified by google.refresh (invalid_grant → access revoked, network → unreachable).
 */
export function driveTokenFor(auth: Auth): DriveTokenFn {
  return async (accountId, userId) => {
    const t0 = Date.now();
    let token: string | undefined;
    try {
      token = (await auth.api.getAccessToken({ body: { accountId, userId } }))?.accessToken;
    } catch (e) {
      const kind = refreshFailureSince(t0);
      const code = (e as { body?: { code?: string } })?.body?.code ?? "";
      if (kind === "unreachable") throw new DriveError("drive_unreachable", "token refresh: network error");
      if (kind === "invalid_grant") throw new DriveError("drive_access_revoked", "token refresh: invalid_grant");
      if (code === "ACCOUNT_NOT_FOUND") throw new DriveError("drive_access_revoked", "Google account unlinked");
      throw new DriveError("drive_error", `token: ${code || (e as Error)?.name || "failed"}`);
    }
    if (!token) throw new DriveError("drive_no_refresh_token", "no access token stored");
    return token;
  };
}

/**
 * `drive_access_revoked` 6–8 days after connecting is almost always an app still in Testing (PLAN/10 §5): that case
 * gets its own code with the "Publish app" fix.
 */
export function withTestingHint(e: unknown, connectedAt: string | undefined, now = Date.now()): unknown {
  if (!(e instanceof DriveError) || e.code !== "drive_access_revoked" || !connectedAt) return e;
  const days = (now - Date.parse(connectedAt)) / DAY_MS;
  return days >= TESTING_EXPIRY_MIN_DAYS && days <= TESTING_EXPIRY_MAX_DAYS
    ? new DriveError("drive_testing_expired", `${e.message} (${Math.floor(days)} days after connecting)`)
    : e;
}
