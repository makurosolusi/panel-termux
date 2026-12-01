// runit service folders: built under a dot name (runsvdir skips those), then renamed, so a half-built folder is never
// supervised (PLAN/07 §4.2, PLAN/11 §3.1). Shared by `panel init` and the site services.
import { chmodSync, mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fsyncPath, readTextOrNull, writeAtomic, writeFileSynced } from "../sites/site.files";

/** A file of a service folder (path relative to it); `link` = a symlink target instead of contents. */
export type ServiceFile = { path: string; mode: number; data: string } | { path: string; link: string };

/** `down` is written first, so the folder never exists without it; `mode` of the folder and its subfolders. */
export type ServiceDirOptions = { down: boolean; mode?: number };

const FILE_MODE = 0o600;

/** Temp name of service `name` while it is built. */
export const buildDir = (svdir: string, name: string) => join(svdir, `.${name}.new`);

/** Installs `<svdir>/<name>`, which must not exist. A crash leaves at most the dot folder, replaced by the next call. */
export function installServiceDir(
  svdir: string,
  name: string,
  files: readonly ServiceFile[],
  { down, mode = 0o755 }: ServiceDirOptions,
): void {
  const target = join(svdir, name);
  const tmp = buildDir(svdir, name);
  try {
    rmSync(tmp, { recursive: true, force: true }); // left over by an interrupted run
    const dirs = new Set([tmp, ...files.map((f) => dirname(join(tmp, f.path)))]);
    for (const d of dirs) {
      mkdirSync(d, { recursive: true });
      chmodSync(d, mode); // mkdir's mode is masked by umask
    }
    if (down) writeFileSynced(join(tmp, "down"), "", FILE_MODE);
    for (const f of files) {
      const path = join(tmp, f.path);
      if ("link" in f) symlinkSync(f.link, path);
      else writeFileSynced(path, f.data, f.mode);
    }
    for (const d of [...dirs].reverse()) fsyncPath(d);
    renameSync(tmp, target);
    fsyncPath(svdir);
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    throw new Error(`install runit service ${target}: ${(e as Error).message}`, { cause: e });
  }
}

/** The files of an installed folder whose bytes differ from `files`. */
export const changedFiles = (dir: string, files: readonly ServiceFile[]) =>
  files.filter((f) => "data" in f && readTextOrNull(join(dir, f.path)) !== f.data);

/** Rewrites (each atomically) the files of an installed folder whose bytes differ. */
export function updateServiceFiles(dir: string, files: readonly ServiceFile[]): void {
  for (const f of changedFiles(dir, files)) if ("data" in f) writeAtomic(join(dir, f.path), f.data, { mode: f.mode });
}
