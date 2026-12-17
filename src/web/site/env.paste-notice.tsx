import { type ClipboardEvent, type RefObject, useEffect, useRef, useState } from "react";
import { Button } from "@/web/components/ui/button";
import { tSiteDetail } from "@/web/i18n/en.site-detail";
import { wantsSmartPaste } from "./env.paste-rows";
import { liveNotice, type PasteNotice, runPaste, undoPaste } from "./env.paste-undo";
import type { EnvDraft } from "./env.rows";

const t = tSiteDetail.paste.rows;

/** Smart paste for the row inputs: intercepts pasted .env text, shows a summary, and offers Undo while it is still valid. */
export function useRowPaste(opts: {
  current: EnvDraft;
  commit: (draft: EnvDraft) => void;
  existing?: readonly string[];
  locked: readonly string[];
  root: RefObject<HTMLElement | null>;
}) {
  const { current, commit, existing, locked, root } = opts;
  const [notice, setNotice] = useState<PasteNotice | null>(null);
  const focusFirst = useRef<{ rowId: number | null } | null>(null);

  // The pasted-into blank row is gone: put focus on the first pasted row's Name, or on "Add variable".
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per paste, which always sets a new notice
  useEffect(() => {
    const want = focusFirst.current;
    focusFirst.current = null;
    const el = root.current;
    if (!want || !el || el.contains(document.activeElement)) return;
    el.querySelector<HTMLElement>(want.rowId === null ? "[data-env-add]" : `#env-key-${want.rowId}`)?.focus();
  }, [notice]);

  const onPaste = (rowId: number, field: "key" | "value") => (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text");
    if (!wantsSmartPaste(field, text)) return;
    e.preventDefault();
    const run = runPaste(current, text, { targetId: rowId, existing, locked });
    if (run.draft !== current) {
      commit(run.draft);
      const oldIds = new Set(current.rows.map((r) => r.id));
      focusFirst.current = { rowId: run.draft.rows.find((r) => !oldIds.has(r.id))?.id ?? null };
    }
    setNotice(run.notice);
  };
  const undo = () => {
    const back = notice && undoPaste(notice);
    if (!back) return;
    commit(back.draft);
    setNotice(back.notice);
  };
  return { onPaste, undo, notice: liveNotice(notice, current) };
}

/** Always-mounted polite live region (so the announcement is read) with the paste summary and Undo. */
export function PasteSummary({ notice, onUndo }: { notice: PasteNotice | null; onUndo: () => void }) {
  return (
    <div role="status" aria-live="polite" className="text-xs text-muted-foreground">
      {notice && (
        <p className="flex flex-wrap items-center gap-2">
          <span>{notice.text}</span>
          {notice.before && (
            <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={onUndo}>
              {t.undo}
            </Button>
          )}
        </p>
      )}
    </div>
  );
}
