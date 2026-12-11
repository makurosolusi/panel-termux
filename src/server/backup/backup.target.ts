import { createWriteStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { S3Client } from "bun";
import type { BackupItemErrorCode, BackupTargetKind } from "../../shared/backup.types";
import { type OfflineClients, s3ClientFor } from "../system/external.clients";
import { describeS3Error, type S3Config, s3ErrorCode } from "./backup.config";

/** Where an uploaded item lives: the logical key (S3 object key / Drive display path) and, on Drive, the file id. */
export type RemoteRef = {
  key: string;
  remoteId?: string | null;
  folderId?: string | null;
  /** Better Auth account that wrote the Drive file (0.8.0); a 404 under another account is not "already gone". */
  accountId?: string | null;
  /** Stored size, a hint for the quota bookkeeping after a delete. */
  sizeBytes?: number | null;
};

/** The RemoteRef of a stored item. */
export const refOf = (i: RemoteRef): RemoteRef => ({
  key: i.key,
  remoteId: i.remoteId,
  folderId: i.folderId,
  accountId: i.accountId,
});

/**
 * Streams `body` to `dest`, failing as soon as more than `maxBytes` arrive (security review P3: a tampered or wrong
 * remote file cannot fill the phone before the sha256 check). No cap when `maxBytes` is undefined.
 */
export async function writeCapped(body: ReadableStream<Uint8Array>, dest: string, maxBytes?: number): Promise<void> {
  let n = 0;
  const cap = new Transform({
    transform(chunk: Buffer, _enc, done) {
      n += chunk.length;
      if (maxBytes !== undefined && n > maxBytes) done(new Error(`download is over the expected ${maxBytes} B`));
      else done(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(body as never), cap, createWriteStream(dest, { mode: 0o600 }));
}

/** What the target reports after an upload; `sha256` only when the store computes one (Drive `sha256Checksum`). */
export type PutResult = {
  size: number;
  remoteId: string | null;
  folderId: string | null;
  accountId?: string | null;
  sha256: string | null;
};

/** Storage quota in bytes; `limit` null = unlimited. */
export type TargetQuota = { limit: number | null; usage: number };

/** A failure that already knows its item error code (e.g. `quota_low`); message is masked. */
export class TargetError extends Error {
  constructor(
    readonly itemCode: BackupItemErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "TargetError";
  }
}

/**
 * Where a run writes, reads and deletes items (PLAN/10 §6). One instance per run or request. Implementations never
 * put credentials into error text: `describe` is the only way an error reaches logs and rows.
 */
export type BackupTarget = {
  kind: BackupTargetKind;
  /** Uploads the local `file` as `key`; throws on failure. */
  put(key: string, file: string): Promise<PutResult>;
  /** Deletes an item; an item that is already gone counts as deleted on Drive. */
  remove(ref: RemoteRef): Promise<void>;
  /** Moves the run folder to the Drive trash once all its items are gone (Drive); no-op on S3. */
  removeFolder(folderId: string): Promise<void>;
  /** Writes the item's bytes to `dest`; fails past `maxBytes`. */
  download(ref: RemoteRef, dest: string, maxBytes?: number): Promise<void>;
  /** Streams the item for the download proxy (Drive); S3 uses `presign`. */
  open(ref: RemoteRef): Promise<ReadableStream<Uint8Array>>;
  /** Presigned GET URL (S3 only). */
  presign?(ref: RemoteRef, expiresInSec: number): string;
  /** Quota before the run; null = no quota known (S3). */
  quota(): Promise<TargetQuota | null>;
  /** Masked one-line text of an error from this target. */
  describe(e: unknown): string;
  /** The store refused a delete for lack of rights: retention stops (K21). */
  isDenied(e: unknown): boolean;
};

/** S3/R2 target: today's behavior unchanged (write + stat, delete by key, presigned download). */
export function s3Target(offline: OfflineClients | undefined, s3: S3Config): BackupTarget {
  const client = s3ClientFor(offline, s3);
  return {
    kind: "s3",
    async put(key, file) {
      await client.write(key, Bun.file(file));
      const { size } = await client.stat(key);
      return { size, remoteId: null, folderId: null, sha256: null };
    },
    remove: (ref) => client.delete(ref.key),
    removeFolder: async () => {},
    download: (ref, dest, maxBytes) => writeCapped(client.file(ref.key).stream(), dest, maxBytes),
    open: async (ref) => client.file(ref.key).stream(),
    // Signing is local (no request), so it uses Bun's client even in fake mode, as before 0.8.0.
    presign: (ref, expiresIn) => new S3Client(s3).presign(ref.key, { expiresIn, method: "GET" }),
    quota: async () => null,
    describe: (e) => describeS3Error(e, s3),
    isDenied: (e) => s3ErrorCode(e) === "AccessDenied",
  };
}
