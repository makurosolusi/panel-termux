import type { Integration } from "@/shared/site.types";
import { tSite } from "@/web/i18n/en.site";
import { UndoRow } from "./setup.undo";

const t = tSite.setup;

/** Bottom of the Setup card (PLAN/06 §4.1): "Changes by the panel … Undo change" in <details>; nothing without one. */
export function SetupActions({
  integration,
  onChange,
  focusCard,
}: {
  integration: Integration;
  onChange: () => void;
  /** The Setup card: focus lands there once undo removed the button that was pressed. */
  focusCard: () => HTMLElement | null;
}) {
  const backups = integration.lastFixes ?? [];
  if (!backups.length) return null;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted-foreground pointer-coarse:py-3">{t.more}</summary>
      <div className="mt-2 flex flex-col items-start gap-2 pl-4">
        {backups.map((b) => (
          <UndoRow key={b.id} backup={b} onChange={onChange} focusCard={focusCard} />
        ))}
      </div>
    </details>
  );
}
