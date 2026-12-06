import {
  DRIVE_FILE_SCOPE,
  type DriveStatus,
  type DriveTest,
  type PanelRestoreKeyCheck,
  type PanelRestoreStarted,
} from "@/shared/backup.drive.types";
import { devFetch, devUrl } from "@/web/dev/dev.api";
import { AJAX_HEADERS, ApiError, errorFromResponse, failedResponse } from "@/web/shared/api.client";
import { DRIVE_ERROR_VALUE, DRIVE_RETURN_QUERY, DRIVE_RETURN_VALUE } from "./backup.drive.state";

/** Where Google sends the browser back to after the consent page; the card finishes the connection from the query. */
const DRIVE_CALLBACK = `/dev/settings?${DRIVE_RETURN_QUERY}=${DRIVE_RETURN_VALUE}#backup`;

/** Where Better Auth sends the browser when the link fails (adds `&error=<code>`); the card shows the reason. */
const DRIVE_ERROR_CALLBACK = `/dev/settings?${DRIVE_RETURN_QUERY}=${DRIVE_ERROR_VALUE}#backup`;

const driveUrl = (path = "") => devUrl(`/backup/drive${path}`);

/** GET /api/dev/backup/drive (super_admin). */
export const getDriveStatus = () => devFetch<DriveStatus>("GET", driveUrl());
/** POST …/connect: finishes the connection after Google's consent page (403 `reauth_required` on a stale session). */
export const connectDrive = () => devFetch<DriveStatus>("POST", driveUrl("/connect"));
/** POST …/test: 200 also when the test failed (read `code`). */
export const testDrive = () => devFetch<DriveTest>("POST", driveUrl("/test"));
/** POST …/disconnect (204). */
export const disconnectDrive = () => devFetch<void>("POST", driveUrl("/disconnect"));
/** POST …/ack: remembers that step 2 "Publish app" was done. */
export const ackPublished = (published: boolean) => devFetch<void>("POST", driveUrl("/ack"), { published });

/** Starts Google's consent page for Drive (offline access, always asking, so a refresh token comes back). */
export async function startDriveLink(): Promise<void> {
  const { authClient } = await import("@/web/auth/auth.client"); // lazy, like reauthenticate()
  const { error } = await authClient.linkSocial({
    provider: "google",
    scopes: [DRIVE_FILE_SCOPE],
    callbackURL: DRIVE_CALLBACK,
    errorCallbackURL: DRIVE_ERROR_CALLBACK,
    additionalParams: { access_type: "offline", prompt: "consent" },
  });
  if (error) throw new ApiError("network", null, error.code ?? null, error.message ?? null);
}

/** The Drive error code of a failed connect/test call (the server answers 400 with the code as `error`). */
export const driveCodeOf = (err: unknown): string | null => (err instanceof ApiError ? err.code : null);

/** A failed restore-panel call: the ApiError plus the data key check the server sends with 409 `key_mismatch`. */
export class PanelRestoreError extends ApiError {
  constructor(
    base: ApiError,
    readonly keyCheck: PanelRestoreKeyCheck | null,
  ) {
    super(base.kind, base.status, base.code, base.serverMessage, { cause: base });
  }
}

/** POST /api/dev/backup/runs/:id/restore-panel; apiFetch drops the error body, so this reads `keyCheck` itself. */
export async function restorePanel(
  runId: string,
  confirm: string,
  acceptKeyMismatch: boolean,
): Promise<PanelRestoreStarted> {
  let res: Response;
  try {
    res = await fetch(devUrl(`/backup/runs/${encodeURIComponent(runId)}/restore-panel`), {
      method: "POST",
      credentials: "same-origin",
      headers: { ...AJAX_HEADERS, "content-type": "application/json" },
      body: JSON.stringify({ confirm, acceptKeyMismatch }),
    });
  } catch (cause) {
    throw new ApiError("network", null, null, null, { cause });
  }
  const body: unknown = await res.json().catch(() => null); // proxy error page → no body
  if (res.ok && body) return body as PanelRestoreStarted;
  failedResponse(res.status, body); // navigation only (Access reload, /login); never for reauth_required
  const keyCheck = (body as { keyCheck?: PanelRestoreKeyCheck } | null)?.keyCheck ?? null;
  throw new PanelRestoreError(errorFromResponse(res.status, body), keyCheck);
}
