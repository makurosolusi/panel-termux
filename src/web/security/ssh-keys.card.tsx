import { KeyRoundIcon, Loader2Icon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import type { SshKeyEntry, SshKeysStatus } from "@/shared/ssh.keys.types";
import { ConfirmAction } from "@/web/components/confirm-action";
import { StatusBadge } from "@/web/components/status-badge";
import { Button } from "@/web/components/ui/button";
import { tSecurity } from "@/web/i18n/en.security";
import { ERROR_TOAST_MS } from "@/web/shared/api.action";
import { apiErrorMessage } from "@/web/shared/api.client";
import { toast } from "@/web/shared/toast.lazy";
import { useApiQuery } from "@/web/shared/use-api-query";
import { addSshKeys, isReauthRequired, markSshKeyMine, removeSshKey, SECURITY_ERROR_CODES } from "./security.api";
import { Notice, ReauthNotice } from "./security.notice";
import { keyName, removeRisk, SSH_KEYS_URL, shortFingerprint, sortedKeys } from "./ssh-keys.state";

const t = tSecurity.sshKeys;

/** One key: name, type, short fingerprint (full on hover/long-press), flags, maintainer hint and Remove. */
function KeyRow({
  status,
  k,
  onRemove,
  onMine,
}: {
  status: SshKeysStatus;
  k: SshKeyEntry;
  onRemove: (typed: string) => Promise<void>;
  onMine: () => Promise<void>;
}) {
  const name = keyName(k, t.noName);
  const risk = removeRisk(status, k);
  return (
    <li className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start">
      <div className="flex min-w-0 flex-1 gap-2">
        <KeyRoundIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-sm font-medium break-all">{name}</p>
          <p className="font-mono text-xs text-muted-foreground break-all" title={k.fingerprint}>
            {k.type} · {shortFingerprint(k.fingerprint)}
          </p>
          {(k.options || k.count > 1) && (
            <div className="flex flex-wrap gap-1.5">
              {k.options && <StatusBadge tone="neutral" label={t.options} />}
              {k.count > 1 && <StatusBadge tone="neutral" label={t.duplicate(k.count)} />}
            </div>
          )}
          {risk === "blockedLast" && <p className="text-xs text-muted-foreground">{t.lastKeyBlocked}</p>}
          {risk === "blocked" && <p className="text-xs text-muted-foreground">{t.lastUsableBlocked}</p>}
          {!k.usable && <p className="text-xs text-muted-foreground">{t.notUsable}</p>}
          {k.maintainer && (
            <div className="flex flex-col items-start gap-1">
              <p className="text-xs text-muted-foreground">{t.maintainer}</p>
              <Button variant="outline" size="sm" onClick={() => void onMine()}>
                {t.markMine}
              </Button>
            </div>
          )}
        </div>
      </div>
      <ConfirmAction
        tier="typed"
        typedValue={t.removeWord}
        destructive
        title={t.removeTitle}
        description={risk === "normal" ? t.removeBody(name, k.fingerprint) : t.removeLastBody(name, k.fingerprint)}
        confirmLabel={t.remove}
        codes={SECURITY_ERROR_CODES}
        onConfirm={(typed) => onRemove(typed ?? "")}
        trigger={
          <Button
            variant="outline"
            size="sm"
            className="self-start max-sm:ml-6"
            disabled={risk === "blocked" || risk === "blockedLast"}
          >
            <Trash2Icon aria-hidden />
            {t.remove}
          </Button>
        }
      />
    </li>
  );
}

/** "SSH keys" card inside Settings → Security: list ~/.ssh/authorized_keys, add (paste or https URL), remove. */
export function SshKeysCard() {
  const query = useApiQuery<SshKeysStatus>(SSH_KEYS_URL);
  const [source, setSource] = useState("");
  const [adding, setAdding] = useState(false);
  const [reauth, setReauth] = useState(false);
  const d = query.data;

  // A stale session is shown as "Sign in again" in the card; any other error is the caller's to show.
  const sensitive = async (action: () => Promise<unknown>): Promise<boolean> => {
    try {
      await action();
    } catch (err) {
      if (!isReauthRequired(err)) throw err;
      setReauth(true);
      return false;
    }
    setReauth(false);
    query.reload();
    return true;
  };

  const add = async () => {
    setAdding(true);
    try {
      let added = 0;
      const ok = await sensitive(async () => {
        added = (await addSshKeys(source)).added.length;
      });
      if (!ok) return;
      setSource("");
      toast.success(added > 0 ? t.added(added) : t.nothingAdded);
    } catch (err) {
      toast.error(apiErrorMessage(err, SECURITY_ERROR_CODES), { duration: ERROR_TOAST_MS });
    } finally {
      setAdding(false);
    }
  };

  const mine = (fp: string) => async () => {
    try {
      if (await sensitive(() => markSshKeyMine(fp))) toast.success(t.markedMine);
    } catch (err) {
      toast.error(apiErrorMessage(err, SECURITY_ERROR_CODES), { duration: ERROR_TOAST_MS });
    }
  };

  const remove = (fp: string) => async (typed: string) => {
    if (await sensitive(() => removeSshKey(fp, typed))) toast.success(t.removed);
  };

  return (
    <div id="ssh-keys" className="flex scroll-mt-20 flex-col gap-3 border-t px-4 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{t.title}</h3>
        {d && (
          <StatusBadge
            tone={d.keyOnly ? "success" : "neutral"}
            label={d.keyOnly ? t.keyOnly : t.passwordOn}
            className="max-w-full"
          />
        )}
      </div>
      <p className="text-sm text-muted-foreground">{t.description}</p>
      {d && <p className="text-xs text-muted-foreground">{d.keyOnly ? t.keyOnlyHelp : t.passwordOnHelp}</p>}
      {!d && <p className="text-sm text-muted-foreground">{query.error ? t.loadFailed : t.loading}</p>}
      {reauth && <ReauthNotice />}
      {d?.file === "symlink" && (
        <Notice tone="warning">
          <p>{t.symlink}</p>
        </Notice>
      )}
      {d?.file === "too_large" && (
        <Notice tone="warning">
          <p>{t.tooLarge}</p>
        </Notice>
      )}
      {d && (d.file === "ok" || d.file === "missing") && (
        <>
          {d.keys.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t.empty}</p>
          ) : (
            <ul className="flex flex-col divide-y">
              {sortedKeys(d.keys).map((k) => (
                <KeyRow
                  key={k.fingerprint}
                  status={d}
                  k={k}
                  onRemove={remove(k.fingerprint)}
                  onMine={mine(k.fingerprint)}
                />
              ))}
            </ul>
          )}
          {d.otherLines > 0 && <p className="text-xs text-muted-foreground">{t.otherLines(d.otherLines)}</p>}
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void add();
            }}
          >
            <label htmlFor="ssh-key-source" className="text-sm font-medium">
              {t.addLabel}
            </label>
            <textarea
              id="ssh-key-source"
              rows={3}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder={t.addPlaceholder}
              aria-describedby="ssh-key-source-help"
              className="min-h-20 w-full rounded-md border bg-transparent px-3 py-2 font-mono text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              value={source}
              onChange={(e) => setSource(e.target.value)}
            />
            <p id="ssh-key-source-help" className="text-xs text-muted-foreground">
              {t.addHelp} {t.backupNote}
            </p>
            <Button type="submit" size="sm" className="self-start" disabled={adding || source.trim() === ""}>
              {adding ? <Loader2Icon className="motion-safe:animate-spin" aria-hidden /> : <PlusIcon aria-hidden />}
              {adding ? t.adding : t.add}
            </Button>
          </form>
        </>
      )}
    </div>
  );
}
