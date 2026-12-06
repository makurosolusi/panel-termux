import { cn } from "cn";
import { ArchiveIcon, CheckIcon, ExternalLinkIcon, Loader2Icon, PlugZapIcon, UnplugIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { DriveStatus, DriveTest } from "@/shared/backup.drive.types";
import type { BackupTargetKind } from "@/shared/backup.types";
import { ConfirmAction } from "@/web/components/confirm-action";
import { TONE_CLASS } from "@/web/components/status.tone";
import { StatusBadge } from "@/web/components/status-badge";
import { Button } from "@/web/components/ui/button";
import { devUrl } from "@/web/dev/dev.api";
import { tBackupDrive } from "@/web/i18n/en.backup.drive";
import { isReauthRequired } from "@/web/security/security.api";
import { Notice, ReauthNotice } from "@/web/security/security.notice";
import { ERROR_TOAST_MS, runApiAction } from "@/web/shared/api.action";
import { apiErrorMessage } from "@/web/shared/api.client";
import { formatDate } from "@/web/shared/format";
import { toast } from "@/web/shared/toast.lazy";
import { useApiQuery } from "@/web/shared/use-api-query";
import { BACKUP_ERROR_CODES, startBackupRun } from "./backup.api";
import { connectDrive, disconnectDrive, driveCodeOf, startDriveLink, testDrive } from "./backup.drive.api";
import {
  DRIVE_RETURN_QUERY,
  type DriveCardState,
  type DriveFix,
  driveCardState,
  driveCodeOr,
  driveMessage,
  driveMessageOf,
  FIX_FOR,
  LINK_ERROR_QUERY,
  linkErrorOf,
  PAUSING_CODES,
  returnedFromGoogle,
  storageLine,
  testOutcome,
  WARNING_CODES,
} from "./backup.drive.state";
import { DriveSteps } from "./backup.drive.steps";

const t = tBackupDrive;
const tt = t.connected;

/** URL without the `?drive=…` marker (and Better Auth's error params), so a reload does not repeat the return. */
function withoutReturnQuery(): string {
  const url = new URL(window.location.href);
  for (const key of [DRIVE_RETURN_QUERY, ...LINK_ERROR_QUERY]) url.searchParams.delete(key);
  return `${url.pathname}${url.search}${url.hash}`;
}

function Details({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">{tt.detail}</summary>
      <code className="mt-1 block font-mono break-all">{text}</code>
    </details>
  );
}

/**
 * Google Drive card of Settings → Backup (PLAN/10 §3.1): not connected (two steps + Connect), connected (storage,
 * Test, Open folder, Back up now, Disconnect) and needs attention (one red line with one fix button).
 * `onChanged` lets the page reload its settings (the server sets `backup.target` on connect).
 */
export function DriveCard({ target, onChanged }: { target: BackupTargetKind; onChanged: () => void }) {
  const query = useApiQuery<DriveStatus>(devUrl("/backup/drive"));
  const { reload } = query;
  const [busy, setBusy] = useState<"connect" | "test" | "run" | null>(null);
  const [test, setTest] = useState<ReturnType<typeof testOutcome> | null>(null);
  const [problem, setProblem] = useState<{ code: string | null; reauth: boolean } | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [justConnected, setJustConnected] = useState(false);
  const finishing = useRef(false);

  const refresh = () => {
    reload();
    onChanged();
  };

  // Back from Google's consent page: finish the connection once, then drop the marker from the address.
  useEffect(() => {
    if (finishing.current) return;
    const failed = linkErrorOf(window.location.search);
    if (failed || returnedFromGoogle(window.location.search)) {
      document.getElementById("drive-card")?.scrollIntoView({ block: "start" });
    }
    if (failed) {
      finishing.current = true;
      setLinkError(failed);
      window.history.replaceState(null, "", withoutReturnQuery());
      return;
    }
    if (!returnedFromGoogle(window.location.search)) return;
    finishing.current = true;
    setBusy("connect");
    connectDrive()
      .then(() => {
        toast.success(t.connect.connected);
        setProblem(null);
        setJustConnected(true);
      })
      .catch((err: unknown) => setProblem({ code: driveCodeOf(err), reauth: isReauthRequired(err) }))
      .finally(() => {
        window.history.replaceState(null, "", withoutReturnQuery());
        setBusy(null);
        reload();
        onChanged();
      });
  }, [reload, onChanged]); // the `finishing` ref keeps it to one run

  const connect = async () => {
    setBusy("connect");
    setProblem(null);
    setLinkError(null);
    setJustConnected(false);
    try {
      await startDriveLink(); // the browser leaves for Google; nothing below runs on success
    } catch {
      toast.error(t.connect.startFailed, { duration: ERROR_TOAST_MS });
      setBusy(null);
    }
  };
  const runTest = async () => {
    setBusy("test");
    try {
      const r: DriveTest = await testDrive();
      setTest(testOutcome(r));
      reload();
    } catch (err) {
      setTest({ tone: "danger", text: apiErrorMessage(err), detail: null });
    } finally {
      setBusy(null);
    }
  };
  const backupNow = async () => {
    setBusy("run");
    await runApiAction(startBackupRun, tBackupDrive.actions.backupNow, BACKUP_ERROR_CODES);
    setBusy(null);
  };

  const d = query.data;
  const state: DriveCardState | null = d ? driveCardState(d) : null;
  const fix = (kind: DriveFix, drive: DriveStatus) => {
    const label = {
      enableApi: t.actions.enableApi,
      audience: t.actions.audience,
      storage: t.actions.storage,
      backupNow: t.actions.backupNow,
      connect: t.connect.button,
      reconnect: t.connect.reconnect,
    } as const;
    if (kind === "none") return null;
    const link = { enableApi: drive.enableApiUrl, audience: drive.audienceUrl, storage: drive.storageUrl } as const;
    if (kind === "enableApi" || kind === "audience" || kind === "storage")
      return (
        <Button asChild size="sm" variant="outline">
          <a href={link[kind]} target="_blank" rel="noreferrer">
            <ExternalLinkIcon aria-hidden />
            {label[kind]}
          </a>
        </Button>
      );
    return (
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy !== null}
        onClick={() => void (kind === "backupNow" ? backupNow() : connect())}
      >
        {label[kind]}
      </Button>
    );
  };

  return (
    <div id="drive-card" className="flex flex-col gap-3 border-t px-4 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{t.card.title}</h3>
        <StatusBadge
          tone={target === "gdrive" ? "success" : "neutral"}
          label={target === "gdrive" ? t.card.inUse : t.card.notInUse}
        />
      </div>
      <p className="text-sm text-muted-foreground">{t.card.description}</p>
      {!d && <p className="text-sm text-muted-foreground">{query.error ? t.card.loadFailed : t.card.loading}</p>}
      {busy === "connect" && finishing.current && (
        <p role="status" className="flex items-center gap-2 text-sm">
          <Loader2Icon className="size-4 motion-safe:animate-spin" aria-hidden />
          {t.connect.working}
        </p>
      )}
      {linkError && (
        <Notice tone="danger" alert>
          <p>{linkError}</p>
        </Notice>
      )}
      {justConnected && d?.connected && (
        <p
          role="status"
          className={cn("flex items-center gap-2 rounded-md border px-3 py-2 text-sm", TONE_CLASS.success)}
        >
          <CheckIcon className="size-4 shrink-0" aria-hidden />
          {t.connect.connectedBanner}
        </p>
      )}
      {problem?.reauth && <ReauthNotice message={t.connect.reauth} />}
      {problem && !problem.reauth && (
        <Notice tone="danger" alert actions={d ? fix(FIX_FOR[driveCodeOr(problem.code)], d) : null}>
          <p>{driveMessageOf(problem.code, d?.quota ?? null)}</p>
        </Notice>
      )}
      {d && state === "notConnected" && (
        <>
          <DriveSteps drive={d} onChanged={reload} />
          <div className="flex flex-col items-start gap-1.5">
            <Button type="button" size="sm" disabled={busy !== null} onClick={() => void connect()}>
              {busy === "connect" ? (
                <Loader2Icon className="motion-safe:animate-spin" aria-hidden />
              ) : (
                <PlugZapIcon aria-hidden />
              )}
              {busy === "connect" ? t.connect.connecting : t.connect.button}
            </Button>
            <p className="text-xs text-muted-foreground">{t.connect.note}</p>
          </div>
        </>
      )}
      {d && state === "attention" && d.error && (
        <Notice tone={WARNING_CODES.includes(d.error) ? "warning" : "danger"} alert actions={fix(FIX_FOR[d.error], d)}>
          <p>{driveMessage(d.error, d.quota)}</p>
          {PAUSING_CODES.includes(d.error) && <p className="text-xs text-muted-foreground">{t.paused}</p>}
          <Details text={d.errorDetail} />
        </Notice>
      )}
      {d && (state === "connected" || (state === "attention" && d.connected)) && (
        <div className="flex flex-col gap-2">
          <p className="text-sm">
            {d.connectedBy
              ? tt.summary(d.email ?? "", d.connectedBy.name, d.connectedAt ? formatDate(d.connectedAt) : "")
              : tt.summaryNoName(d.email ?? "", d.connectedAt ? formatDate(d.connectedAt) : "")}
          </p>
          {storageLine(d.quota) && <p className="text-xs text-muted-foreground">{storageLine(d.quota)}</p>}
          <p className="text-xs text-muted-foreground">
            {tt.folder} <code className="font-mono">{d.folderPath}</code>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => void runTest()}>
              {busy === "test" ? (
                <Loader2Icon className="motion-safe:animate-spin" aria-hidden />
              ) : (
                <PlugZapIcon aria-hidden />
              )}
              {busy === "test" ? tt.testing : tt.test}
            </Button>
            {d.folderUrl && (
              <Button asChild variant="outline" size="sm">
                <a href={d.folderUrl} target="_blank" rel="noreferrer">
                  <ExternalLinkIcon aria-hidden />
                  {tt.openFolder}
                </a>
              </Button>
            )}
            <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => void backupNow()}>
              <ArchiveIcon aria-hidden />
              {t.actions.backupNow}
            </Button>
            <ConfirmAction
              title={tt.disconnectTitle}
              description={tt.disconnectBody}
              confirmLabel={tt.disconnectButton}
              destructive
              successToast={tt.disconnected}
              onConfirm={async () => {
                await disconnectDrive();
                setTest(null);
                refresh();
              }}
              trigger={
                <Button type="button" variant="ghost" size="sm" disabled={busy !== null}>
                  <UnplugIcon aria-hidden />
                  {tt.disconnect}
                </Button>
              }
            />
          </div>
          <div role="status" className="empty:hidden">
            {test && (
              <div className={cn("flex flex-col gap-1.5 rounded-md border px-3 py-2 text-sm", TONE_CLASS[test.tone])}>
                <p>{test.text}</p>
                <Details text={test.detail} />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
