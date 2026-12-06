import type { BackupTargetKind } from "../../shared/backup.types";
import type { Db } from "../db/client";
import { FAKE_DRIVE_TOKEN } from "../system/drive.fake";
import type { OfflineClients } from "../system/external.clients";
import type { BackupConfig } from "./backup.config";
import { type DriveClient, DriveError, driveClient } from "./backup.drive.client";
import { patchDriveState, readDriveState } from "./backup.drive.state";
import { driveTarget } from "./backup.drive.target";
import { type DriveTokenFn, withTestingHint } from "./backup.drive.token";
import { type BackupTarget, s3Target } from "./backup.target";

/** How Drive is reached: token source, fetch and API origin (tests: fake Drive; fake mode: offline fetch). */
export type DriveDeps = {
  token?: DriveTokenFn;
  fetch?: typeof fetch;
  base?: string;
  sleep?: (ms: number) => Promise<unknown>;
  chunkBytes?: number;
};

/** What picking a target needs. */
export type TargetDeps = { db: Db; system: { offline?: OfflineClients }; drive?: DriveDeps };

/**
 * Drive client for the stored connection of `accountId`/`userId`. Fake mode uses the offline Drive and a fixed
 * token. Token failures are recorded as the connection's last error.
 */
export function driveClientFor(deps: TargetDeps, accountId: string, userId: string): DriveClient {
  const offline = deps.system.offline;
  const tokenFn = offline ? async () => FAKE_DRIVE_TOKEN : deps.drive?.token;
  return driveClient({
    fetch: offline?.driveFetch ?? deps.drive?.fetch ?? fetch,
    base: deps.drive?.base,
    sleep: deps.drive?.sleep,
    chunkBytes: deps.drive?.chunkBytes,
    token: async () => {
      if (!tokenFn) throw new DriveError("drive_not_connected", "no Google token source");
      try {
        return await tokenFn(accountId, userId);
      } catch (e) {
        const err = withTestingHint(e, readDriveState(deps.db).connectedAt);
        if (err instanceof DriveError)
          patchDriveState(deps.db, {
            error: { code: err.code, detail: err.message, enableUrl: null, at: new Date().toISOString() },
          });
        throw err;
      }
    },
  });
}

/**
 * The target of `kind` built from the config, or null when that target is not configured now (runs written to a
 * target that is gone cannot be read or pruned: `target_not_configured`). `run` names the Drive run folder.
 */
export function targetFor(
  deps: TargetDeps,
  cfg: BackupConfig,
  kind: BackupTargetKind,
  run?: { id: string; folder: string },
): BackupTarget | null {
  if (kind === "s3") return cfg.s3 ? s3Target(deps.system.offline, cfg.s3) : null;
  const g = cfg.gdrive;
  if (!g) return null;
  return driveTarget({
    db: deps.db,
    client: driveClientFor(deps, g.accountId, g.userId),
    accountId: g.accountId,
    hostFolderId: g.folderId,
    runFolder: run?.folder,
    runId: run?.id,
  });
}
