import { tSiteDetail } from "@/web/i18n/en.site-detail";
import type { DraftPasteResult } from "./env.paste-rows";

const t = tSiteDetail.paste;
const SHOWN_SKIPS = 3;
/** Longest key shown in a summary or preview (valid keys go up to 128 characters). */
export const SHOWN_KEY_CHARS = 40;

/** What a skipped or previewed line is called: its key (capped), or "line N" when it has none (invalid lines). */
export const pasteLabel = (key: string, line: number): string =>
  key === "" ? t.line(line) : key.length > SHOWN_KEY_CHARS ? `${key.slice(0, SHOWN_KEY_CHARS)}…` : key;

/** One line for a screen reader and the eye, e.g. "12 variables added, 1 replaced, 2 skipped: PORT (set by the panel), line 7 (invalid)". Never contains values or invalid text. */
export function summarizePaste(r: Pick<DraftPasteResult, "added" | "replaced" | "skipped">): string {
  const items = r.skipped.map((s) => t.rows.item(pasteLabel(s.key, s.line), t.rows.reasons[s.reason]));
  const list = [
    ...items.slice(0, SHOWN_SKIPS),
    ...(items.length > SHOWN_SKIPS ? [t.rows.more(items.length - SHOWN_SKIPS)] : []),
  ];
  const parts = [
    r.added > 0 && t.rows.added(r.added),
    r.replaced > 0 && t.rows.replaced(r.replaced),
    items.length > 0 && t.rows.skipped(items.length, list.join(", ")),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : t.rows.nothing;
}
