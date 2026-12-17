// State of the paste summary + Undo: valid only while the draft is still the one the paste produced.
import { tSiteDetail } from "@/web/i18n/en.site-detail";
import { type DraftPasteResult, smartPaste } from "./env.paste-rows";
import { summarizePaste } from "./env.paste-summary";
import type { EnvDraft } from "./env.rows";

/** Summary line, the draft to restore on Undo (null: nothing changed or already undone) and the draft the paste left. */
export type PasteNotice = { text: string; before: EnvDraft | null; after: EnvDraft };

const sameDraft = (a: EnvDraft, b: EnvDraft): boolean =>
  a.rows === b.rows && a.replaced === b.replaced && a.unset === b.unset;

/** Runs a paste on the draft; the notice's Undo restores the draft as it was. */
export function runPaste(
  draft: EnvDraft,
  text: string,
  opts: { targetId?: number; existing?: readonly string[]; locked: readonly string[] },
): { draft: EnvDraft; notice: PasteNotice } {
  const result: DraftPasteResult = smartPaste(draft, text, opts);
  const applied = result.draft !== draft;
  return {
    draft: result.draft,
    notice: { text: summarizePaste(result), before: applied ? draft : null, after: result.draft },
  };
}

/** The notice, or null once the draft changed from outside (an edit, Save, Discard, the dialog): Undo would restore stale rows. */
export const liveNotice = (notice: PasteNotice | null, current: EnvDraft): PasteNotice | null =>
  notice && sameDraft(notice.after, current) ? notice : null;

/** Undo: the draft to put back, and the "undone" notice that goes with it. */
export function undoPaste(notice: PasteNotice): { draft: EnvDraft; notice: PasteNotice } | null {
  if (!notice.before) return null;
  return {
    draft: notice.before,
    notice: { text: tSiteDetail.paste.rows.undone, before: null, after: notice.before },
  };
}
