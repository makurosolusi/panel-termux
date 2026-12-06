import type { Db } from "../db/client";
import { type DriveClient, DriveError } from "./backup.drive.client";
import { patchDriveState } from "./backup.drive.state";
import type { BackupTarget, PutResult, TargetQuota } from "./backup.target";

/** Quota guard (PLAN/10 N8, owner Q7): skip an item that would push usage above this share of the limit. */
export const DRIVE_QUOTA_GUARD = 0.9;
/** Root folder in the user's Drive; one subfolder per panel host (PLAN/10 N5). */
export const DRIVE_ROOT_FOLDER = "Panel Termux backups";

const GB = 1024 ** 3;
const gb = (n: number) => `${(n / GB).toFixed(1)} GB`;

/** What one Drive target instance writes into: the host folder, and the run folder name (runs only). */
export type DriveTargetOpts = { db: Db; client: DriveClient; hostFolderId: string; runFolder?: string; runId?: string };

/**
 * Google Drive target (PLAN/10 §6). The run folder is made on the first upload; quota is read once per instance
 * and then counted locally. Every Drive failure is written to the connection state (last error → problem
 * `backup_target_error`); the first upload of a run clears the previous run's error.
 */
export function driveTarget(o: DriveTargetOpts): BackupTarget {
  const { client, db } = o;
  let folder: Promise<string> | null = null;
  let quota: TargetQuota | null | undefined;
  let fresh = true;

  const record = <T>(p: Promise<T>): Promise<T> =>
    p.catch((e: unknown) => {
      if (e instanceof DriveError)
        patchDriveState(db, {
          error: { code: e.code, detail: e.message, enableUrl: e.enableUrl, at: new Date().toISOString() },
        });
      throw e;
    });

  async function readQuota(): Promise<TargetQuota | null> {
    const a = await client.about();
    const q = a.storageQuota;
    const value = q ? { limit: q.limit ? Number(q.limit) : null, usage: Number(q.usage ?? 0) } : null;
    patchDriveState(db, { quota: value && { ...value, at: new Date().toISOString() } });
    return value;
  }

  async function put(key: string, file: string): Promise<PutResult> {
    if (fresh) {
      fresh = false;
      patchDriveState(db, { error: null });
    }
    const size = Bun.file(file).size;
    if (quota === undefined) quota = await readQuota();
    if (quota?.limit && quota.usage + size > DRIVE_QUOTA_GUARD * quota.limit)
      throw new DriveError(
        "drive_quota_low",
        `${gb(quota.usage)} of ${gb(quota.limit)} used; ${key.split("/").pop()} (${gb(size)}) skipped`,
      );
    folder ??= client
      .findOrCreateFolder(o.runFolder ?? "run", o.hostFolderId)
      .then((f) => f.id)
      .catch((e: unknown) => {
        folder = null; // the next item tries again
        throw e;
      });
    const folderId = await folder;
    const name = key.split("/").pop() ?? key;
    const f = await client.upload(file, {
      name,
      parents: [folderId],
      appProperties: { panelRunId: o.runId ?? "", file: name },
    });
    if (quota) quota.usage += size;
    return { size: Number(f.size ?? -1), remoteId: f.id, folderId, sha256: f.sha256Checksum ?? null };
  }

  const need = (id: string | null | undefined, key: string) => {
    if (!id) throw new DriveError("drive_error", `no Drive file id recorded for ${key.split("/").pop()}`);
    return id;
  };

  return {
    kind: "gdrive",
    put: (key, file) => record(put(key, file)),
    remove: (ref) => record(client.remove(need(ref.remoteId, ref.key))),
    removeFolder: (id) => record(client.remove(id)),
    download: (ref, dest) =>
      record(
        client.media(need(ref.remoteId, ref.key)).then(async (s) => void (await Bun.write(dest, new Response(s)))),
      ),
    open: (ref) => record(client.media(need(ref.remoteId, ref.key))),
    quota: () => record(readQuota()),
    describe: (e) => (e instanceof Error ? e.message : String(e)).slice(0, 300),
    // drive.file can always delete what the app made; nothing to stop retention for.
    isDenied: () => false,
  };
}
