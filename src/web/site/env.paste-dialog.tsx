import { type ReactElement, useState } from "react";
import { DataTable } from "@/web/components/data-table";
import { Button } from "@/web/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/web/components/ui/dialog";
import { tSiteDetail } from "@/web/i18n/en.site-detail";
import { useReturnFocus } from "@/web/shared/focus.return";
import { type PasteEntry, parseEnvPaste, pasteApplicable } from "./env.paste";
import { pasteLabel } from "./env.paste-summary";

const p = tSiteDetail.paste;

/** Masked value with its problems below (no own column: an empty cell left a stray " · " on phone cards). */
const PasteValue = ({ entry: e }: { entry: PasteEntry }) => (
  <>
    {e.action === "skip" ? "–" : p.masked(e.value.length)}
    {e.problems.length > 0 && <span className="block">{e.problems.map((x) => p.problems[x]).join(" ")}</span>}
  </>
);

/** "Tempel .env": textarea → masked preview with per-line problems → hands the parsed entries to `onApply`. */
export function EnvPasteDialog({
  trigger,
  onApply,
  note = p.note,
  ...ctx
}: {
  trigger: ReactElement;
  existing: readonly string[];
  locked: readonly string[];
  entry: readonly string[];
  /** Footer note: what "apply" does not do yet (it differs between the wizard and the detail page). */
  note?: string;
  onApply: (entries: PasteEntry[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const returnFocus = useReturnFocus(open);
  const [text, setText] = useState("");
  const entries = parseEnvPaste(text, ctx);
  const apply = () => {
    onApply(entries);
    setOpen(false);
    setText("");
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" onCloseAutoFocus={returnFocus}>
        <DialogHeader>
          <DialogTitle>{p.title}</DialogTitle>
          <DialogDescription>
            {p.body} {p.body2}
          </DialogDescription>
        </DialogHeader>
        <textarea
          aria-label={p.label}
          rows={6}
          autoComplete="off"
          spellCheck={false}
          className="min-h-28 w-full rounded-md border bg-transparent px-3 py-2 font-mono text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        {text.trim() !== "" && (
          <DataTable<PasteEntry>
            label={p.preview}
            rows={entries}
            rowKey={(e) => String(e.line)}
            rowTone={(e) => (e.action === "skip" ? "danger" : e.problems.length > 0 ? "warning" : undefined)}
            empty={<p className="text-sm text-muted-foreground">{p.nothing}</p>}
            columns={[
              {
                key: "key",
                header: p.cols.key,
                mobile: "title",
                cell: (e) => <code>{pasteLabel(e.key, e.line)}</code>,
              },
              { key: "action", header: p.cols.action, mobile: "badge", cell: (e) => p.actions[e.action] },
              { key: "value", header: p.cols.value, cell: (e) => <PasteValue entry={e} /> },
            ]}
          />
        )}
        <p className="text-xs text-muted-foreground">{note}</p>
        <DialogFooter className="sticky bottom-0 -mx-6 -mb-6 border-t bg-background px-6 pt-3 pb-6">
          <Button type="button" disabled={pasteApplicable(entries) === 0} onClick={apply}>
            {p.apply}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
