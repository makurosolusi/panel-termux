import { PlusIcon, XIcon } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { Button } from "@/web/components/ui/button";
import { Input } from "@/web/components/ui/input";
import { tSiteDetail } from "@/web/i18n/en.site-detail";
import { PasteSummary, useRowPaste } from "./env.paste-notice";
import { type EnvDraft, type EnvRow, envRowErrors, newEnvRow, RESERVED_ENV_KEYS } from "./env.rows";
import { SecretInput } from "./env.secret-input";

const t = tSiteDetail.env;
/** Stable stand-ins for a draft without saved keys (the wizard), so "the draft is unchanged" is a reference check. */
const NO_VALUES: Record<string, string> = {};
const NO_KEYS: ReadonlySet<string> = new Set();

/**
 * Editable KEY/value rows with per-row validation; `existing` keys count as duplicates, `locked` keys are refused.
 * Pasting a whole .env (several lines, or KEY=VALUE into a Name field) fills the rows, with a summary and Undo.
 */
export function EnvRowsEditor({
  rows,
  existing,
  locked,
  onChange,
  actions,
  draft,
  onDraft,
}: {
  /** Extra buttons next to "Add variable" (the wizard's "Paste .env"). */
  actions?: ReactNode;
  rows: EnvRow[];
  existing?: readonly string[];
  locked?: readonly string[];
  onChange: (rows: EnvRow[]) => void;
  /** The whole draft (with `onDraft`), so a pasted key already saved on the site becomes a replacement; else paste only touches `rows`. */
  draft?: EnvDraft;
  onDraft?: (draft: EnvDraft) => void;
}) {
  const errors = envRowErrors(rows, existing, locked);
  const root = useRef<HTMLDivElement>(null);
  const { onPaste, undo, notice } = useRowPaste({
    current: draft ?? { replaced: NO_VALUES, unset: NO_KEYS, rows },
    commit: (d) => (onDraft ? onDraft(d) : onChange(d.rows)),
    existing,
    locked: locked ?? RESERVED_ENV_KEYS,
    root,
  });
  const edit = onChange;
  const update = (rowId: number, patch: Partial<EnvRow>) =>
    edit(rows.map((r) => (r.id === rowId ? { ...r, ...patch } : r)));
  return (
    <div ref={root} className="flex flex-col gap-2 [&>button]:self-start">
      {rows.map((r, i) => {
        const err = errors[i];
        return (
          <div key={r.id} className="flex flex-col gap-1">
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id={`env-key-${r.id}`}
                aria-label={t.keyLabel(i + 1)}
                aria-invalid={err ? true : undefined}
                aria-describedby={err ? `env-error-${r.id}` : undefined}
                placeholder={t.key}
                className="font-mono sm:w-48"
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                value={r.key}
                onChange={(e) => update(r.id, { key: e.target.value })}
                onPaste={onPaste(r.id, "key")}
              />
              <div className="flex flex-1 gap-2">
                <SecretInput
                  id={`env-value-${r.id}`}
                  label={`${t.value} ${r.key}`}
                  placeholder={t.value}
                  value={r.value}
                  onChange={(value) => update(r.id, { value })}
                  onPaste={onPaste(r.id, "value")}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t.remove(r.key)}
                  onClick={() => edit(rows.filter((x) => x.id !== r.id))}
                >
                  <XIcon aria-hidden />
                </Button>
              </div>
            </div>
            {err && (
              <p id={`env-error-${r.id}`} className="text-xs text-danger">
                {t.errors[err]}
              </p>
            )}
          </div>
        );
      })}
      <PasteSummary notice={notice} onUndo={undo} />
      <div className="flex flex-wrap gap-2 self-start">
        <Button type="button" variant="outline" size="sm" data-env-add onClick={() => edit([...rows, newEnvRow()])}>
          <PlusIcon aria-hidden />
          {t.add}
        </Button>
        {actions}
      </div>
    </div>
  );
}
