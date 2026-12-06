import { eq } from "drizzle-orm";
import { hasRole, type Role } from "../../shared/roles";
import { recordAudit } from "../audit.service";
import { assertFresh } from "../auth/role.guard";
import { backupRun } from "../db/schema";
import { ApiError } from "../routes/http.error";
import type { BackupConfig } from "./backup.config";
import { runTarget } from "./backup.restore";
import type { RunDeps } from "./backup.run";

/** Lifetime of an S3 presigned download URL. */
const PRESIGN_TTL_SEC = 15 * 60;

/** Who asks for a download (role rules F4: `secrets` = super_admin + fresh session). */
export type Downloader = { id: string; role: Role; session: { createdAt: Date } };

/** S3 → redirect to a presigned URL; Drive → stream through the panel (PLAN/10 N10, no presign on Drive). */
export type ItemDownload = { redirect: string } | { stream: ReadableStream<Uint8Array>; filename: string };

/**
 * Download of one uploaded item, audited as `backup.download`. 404 unknown, 410 pruned, 403/reauth for secrets,
 * 409 key_mismatch, 400 target_not_configured (the run's target is not set up now).
 */
export async function itemDownload(
  deps: RunDeps,
  config: () => BackupConfig,
  who: Downloader,
  id: string,
  rawIndex: string,
): Promise<ItemDownload> {
  const row = deps.db.select().from(backupRun).where(eq(backupRun.id, id)).get();
  if (!row) throw new ApiError(404, "not_found", `backup run ${id} not found`);
  const index = Number(rawIndex);
  const item = Number.isInteger(index) && index >= 0 ? row.items[index] : undefined;
  if (!item?.ok) throw new ApiError(404, "not_found", `backup run ${id} has no uploaded item ${rawIndex}`);
  if (item.kind === "secrets") {
    if (!hasRole(who.role, "super_admin")) throw new ApiError(403, "forbidden", "secrets need a super admin");
    assertFresh(who.session);
  }
  if (item.pruned) throw new ApiError(410, "pruned", `item ${rawIndex} of run ${id} was deleted by retention`);
  const cfg = config();
  if (row.target === "s3" && cfg.keyMismatch)
    throw new ApiError(409, "key_mismatch", "backup settings cannot be read with the data key");
  const target = runTarget(deps, cfg, row);
  const ref = { key: item.key, remoteId: item.remoteId, folderId: item.folderId };
  const out: ItemDownload = target.presign
    ? { redirect: target.presign(ref, PRESIGN_TTL_SEC) }
    : {
        stream: await target.open(ref).catch((e: unknown) => {
          throw new ApiError(502, "download_failed", target.describe(e));
        }),
        filename: item.key.split("/").pop() ?? "backup",
      };
  recordAudit(deps.db, { actorId: who.id, action: "backup.download", target: item.key, meta: { runId: id } });
  return out;
}
