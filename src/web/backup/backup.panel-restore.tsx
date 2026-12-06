import { HistoryIcon } from "lucide-react";
import { useState } from "react";
import type { PanelRestoreKeyCheck } from "@/shared/backup.drive.types";
import type { BackupRun } from "@/shared/backup.types";
import { CodeText } from "@/web/components/code-text";
import { ConfirmAction } from "@/web/components/confirm-action";
import { Button } from "@/web/components/ui/button";
import { tBackup } from "@/web/i18n/en.backup";
import { tBackupDrive } from "@/web/i18n/en.backup.drive";
import { RestartOverlay } from "@/web/panel/restart.overlay";
import { AJAX_HEADERS } from "@/web/shared/api.client";
import { formatDateTime } from "@/web/shared/format";
import { toast } from "@/web/shared/toast.lazy";
import { BACKUP_ERROR_CODES } from "./backup.api";
import { PanelRestoreError, restorePanel } from "./backup.drive.api";
import { unreadableList } from "./backup.drive.state";

const t = tBackupDrive.panelRestore;
const CODES = { ...BACKUP_ERROR_CODES, ...t.errors };
const KEY_MISMATCH = "key_mismatch";

/** The running panel's boot id, so the overlay can tell when the restarted panel answers (null when unreadable). */
async function currentBootId(): Promise<string | null> {
  try {
    const res = await fetch("/api/health", { headers: AJAX_HEADERS, credentials: "same-origin", cache: "no-store" });
    const body = (await res.json()) as { bootId?: unknown };
    return typeof body.bootId === "string" ? body.bootId : null;
  } catch {
    return null; // overlay then treats any answer with a boot id as "back"; still safe, the page reloads
  }
}

/**
 * "Restore panel.db" on a run's panel item (super admin): typed panel address, plain warning about the restart and the
 * data key; a key mismatch asks a second time ("Restore anyway") before anything is changed. After the 202 the panel
 * restarts, so the restart overlay waits for it and the page reloads.
 */
export function PanelRestoreButton({ run, host }: { run: BackupRun; host: string }) {
  const [mismatch, setMismatch] = useState<{ typed: string; check: PanelRestoreKeyCheck } | null>(null);
  const [restart, setRestart] = useState<string | null>(null);
  const when = formatDateTime(run.startedAt);

  const start = async (typed: string, accept: boolean) => {
    const bootId = await currentBootId();
    try {
      await restorePanel(run.id, typed, accept);
    } catch (err) {
      if (err instanceof PanelRestoreError && err.code === KEY_MISMATCH && err.keyCheck && !accept) {
        setMismatch({ typed, check: err.keyCheck });
        return; // closes the first dialog; the second one asks again
      }
      throw err;
    }
    setMismatch(null);
    toast.success(t.started);
    setRestart(bootId ?? "");
  };

  return (
    <>
      <ConfirmAction
        tier="typed"
        typedValue={host}
        destructive
        title={t.title}
        description={
          <>
            <p>{t.body(when)}</p>
            <p>{t.signedOut}</p>
            <p>{t.otherDrive}</p>
            <p>
              <CodeText>{t.keyWarning}</CodeText>
            </p>
          </>
        }
        confirmLabel={t.confirm}
        codes={CODES}
        onConfirm={(typed) => start(typed ?? host, false)}
        trigger={
          <Button variant="outline" size="sm" aria-label={`${t.button} (${tBackup.kinds.panel}, ${when})`}>
            <HistoryIcon aria-hidden />
            {t.button}
          </Button>
        }
      />
      {mismatch && (
        <ConfirmAction
          open
          onOpenChange={(open) => !open && setMismatch(null)}
          destructive
          title={t.keyMismatchTitle}
          description={
            <>
              <p>{t.keyMismatchBody(unreadableList(mismatch.check.unreadable))}</p>
              {mismatch.check.driveReconnect && <p>{t.driveReconnect}</p>}
            </>
          }
          confirmLabel={t.continueAnyway}
          codes={CODES}
          onConfirm={() => start(mismatch.typed, true)}
        />
      )}
      {restart !== null && (
        <RestartOverlay
          restart={{ deferred: true, service: "panel", bootId: restart, oldPid: null }}
          onDone={() => window.location.reload()}
        />
      )}
    </>
  );
}
