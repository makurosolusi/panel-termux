// Pure part of the deploy drop zone: which single file (if any) a drop carries.
import { tDeploy } from "@/web/i18n/en.deploy";

const t = tDeploy.upload;

/** The slice of DataTransfer that matters here (items expose folders, files the content). */
export type DropData = {
  files: ArrayLike<File>;
  items?: ArrayLike<{ kind: string; webkitGetAsEntry?: () => { isDirectory: boolean } | null }>;
};

/** Exactly one plain file → it; nothing, several files or a folder → an English error message. */
export function droppedFile(data: DropData): { file: File } | { error: string } {
  const items = Array.from(data.items ?? []).filter((i) => i.kind === "file");
  const count = Math.max(items.length, data.files.length);
  if (count === 0) return { error: t.dropNone };
  if (count > 1) return { error: t.dropMany };
  if (items[0]?.webkitGetAsEntry?.()?.isDirectory || !data.files[0]) return { error: t.dropFolder };
  return { file: data.files[0] };
}

/** True while a drag carries files (not text or links), so other drags stay untouched. */
export function dragHasFiles(data: { types: ArrayLike<string> } | null): boolean {
  return Array.from(data?.types ?? []).includes("Files");
}
