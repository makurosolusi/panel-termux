import type { BackupVerifyInput } from "../../shared/backup.types";
import type { Auth } from "../auth/auth.service";
import { assertFresh, roleGuard } from "../auth/role.guard";
import { ApiError, parsePaging } from "../routes/http.error";
import { panelOnError } from "../routes/panel.routes";
import { connectDrive, disconnectDrive } from "./backup.drive.connect";
import { patchDriveState } from "./backup.drive.state";
import type { PanelRestoreBody } from "./backup.panel.restore";
import { type BackupDeps, backupServiceFor } from "./backup.service";

const HTTP_FOUND = 302;
const DRAFT_FIELDS = ["endpoint", "bucket", "region", "accessKeyId", "secretAccessKey", "prefix"] as const;

/** Only the known string fields of an optional verify draft (anything else is ignored). */
function draftOf(body: unknown): BackupVerifyInput {
  const src = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const out: BackupVerifyInput = {};
  for (const k of DRAFT_FIELDS) if (typeof src[k] === "string") out[k] = src[k];
  return out;
}

/** admin backup API at /panel/backups (mount under the /api prefix); applies its own admin guard. */
export function createBackupRoutes(deps: BackupDeps & { auth: Auth }) {
  const backup = backupServiceFor(deps);
  return roleGuard(deps.auth, "/panel/backups", "admin")
    .onError(panelOnError as never)
    .get("/status", () => backup.status())
    .get("/", ({ query }) => backup.list(parsePaging(query)))
    .post("/run", ({ user, status }) => {
      const missing = backup.missing();
      if (missing.length)
        return status(400, {
          error: "not_configured",
          message: `missing settings: ${missing.join(", ")}`,
          missing,
        });
      return status(202, backup.start("manual", user.id));
    })
    .get("/:id/items/:index/download", async ({ params, user, session, redirect }) => {
      const out = await backup.download({ id: user.id, role: user.role, session }, params.id, params.index);
      if ("redirect" in out) return redirect(out.redirect, HTTP_FOUND);
      // Drive: streamed through the panel (PLAN/10 N10); the name is a backup file name, no quotes in it.
      return new Response(out.stream, {
        headers: {
          "content-type": "application/octet-stream",
          "content-disposition": `attachment; filename="${out.filename.replaceAll('"', "")}"`,
          "cache-control": "no-store",
        },
      });
    })
    .post("/:id/items/:index/restore", async ({ params, user, status }) =>
      status(202, await backup.restores.start(user.id, params.id, params.index)),
    )
    .get("/restores", ({ query }) => backup.restores.list(parsePaging(query)))
    .delete("/restores/:id/database", async ({ params, user, body, status }) => {
      await backup.restores.drop(user.id, params.id, (body as { confirm?: unknown } | null)?.confirm);
      return status(204);
    });
}

/**
 * super_admin backup API at /dev/backup: S3 connection test (DECISIONS B7; body = optional unsaved draft), the Google
 * Drive card (PLAN/10 §3) and the whole-panel restore.
 */
export function createBackupDevRoutes(deps: BackupDeps & { auth: Auth }) {
  const backup = backupServiceFor(deps);
  return roleGuard(deps.auth, "/dev/backup", "super_admin")
    .onError(panelOnError as never)
    .post("/verify", ({ user, body }) => backup.verify(user.id, draftOf(body)))
    .get("/drive", () => backup.driveStatus())
    .post("/drive/connect", async ({ user, session }) => {
      assertFresh(session);
      await connectDrive(deps, user.id);
      return backup.driveStatus();
    })
    .post("/drive/test", ({ user }) => backup.testDrive(user.id))
    .post("/drive/disconnect", ({ user, status }) => {
      disconnectDrive(deps, user.id);
      return status(204);
    })
    .post("/drive/ack", ({ body, status }) => {
      const published = (body as { published?: unknown } | null)?.published;
      if (typeof published !== "boolean") throw new ApiError(400, "invalid_body", "published must be true or false");
      patchDriveState(deps.db, { publishedAck: published });
      return status(204);
    })
    .post("/runs/:id/restore-panel", async ({ params, user, session, body, status }) =>
      status(
        202,
        await backup.restorePanel(
          { id: user.id, role: user.role, session },
          params.id,
          (body ?? {}) as PanelRestoreBody,
        ),
      ),
    );
}
