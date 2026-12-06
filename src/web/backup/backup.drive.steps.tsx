import { CheckIcon, ExternalLinkIcon, Loader2Icon } from "lucide-react";
import { useState } from "react";
import type { DriveStatus } from "@/shared/backup.drive.types";
import { Button } from "@/web/components/ui/button";
import { tBackupDrive } from "@/web/i18n/en.backup.drive";
import { ERROR_TOAST_MS } from "@/web/shared/api.action";
import { apiErrorMessage } from "@/web/shared/api.client";
import { toast } from "@/web/shared/toast.lazy";
import { ackPublished, testDrive } from "./backup.drive.api";
import { driveMessageOf } from "./backup.drive.state";

const t = tBackupDrive.steps;

/** A link styled as an outline button that opens Google Cloud in a new tab. */
function CloudLink({ href, label }: { href: string; label: string }) {
  return (
    <Button asChild variant="outline" size="sm">
      <a href={href} target="_blank" rel="noreferrer">
        <ExternalLinkIcon aria-hidden />
        {label}
      </a>
    </Button>
  );
}

/**
 * The two one-time Google Cloud steps (PLAN/10 §3.3). Step 1 has a Check that runs the Drive test; before the first
 * connect there is no token to test with, so it says to press Connect (which checks the same thing).
 */
export function DriveSteps({ drive, onChanged }: { drive: DriveStatus; onChanged: () => void }) {
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [acking, setAcking] = useState(false);

  const check = async () => {
    setChecking(true);
    try {
      const r = await testDrive();
      if (r.ok) setResult({ ok: true, text: t.one.done });
      else if (r.code === "drive_not_connected") setResult({ ok: false, text: t.one.connectFirst });
      else setResult({ ok: false, text: driveMessageOf(r.code, r.quota) });
    } catch (err) {
      setResult({ ok: false, text: apiErrorMessage(err) });
    } finally {
      setChecking(false);
    }
  };

  const ack = async (published: boolean) => {
    setAcking(true);
    try {
      await ackPublished(published);
      onChanged();
    } catch (err) {
      toast.error(apiErrorMessage(err), { duration: ERROR_TOAST_MS });
    } finally {
      setAcking(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">{t.intro}</p>
      <ol className="flex flex-col gap-3">
        <li className="flex flex-col gap-2 rounded-md border bg-background px-3 py-3">
          <p className="text-sm font-medium">{t.one.title}</p>
          <p className="text-xs text-muted-foreground">{t.one.body}</p>
          <div className="flex flex-wrap items-center gap-2">
            <CloudLink href={drive.enableApiUrl} label={t.one.open} />
            <Button type="button" variant="outline" size="sm" disabled={checking} onClick={() => void check()}>
              {checking ? <Loader2Icon className="motion-safe:animate-spin" aria-hidden /> : <CheckIcon aria-hidden />}
              {t.one.check}
            </Button>
          </div>
          <p
            role="status"
            className={result?.ok ? "text-xs text-success" : "text-xs text-muted-foreground empty:hidden"}
          >
            {result?.text}
          </p>
        </li>
        <li className="flex flex-col gap-2 rounded-md border bg-background px-3 py-3">
          <p className="text-sm font-medium">{t.two.title}</p>
          <p className="text-xs text-muted-foreground">{t.two.body}</p>
          <div className="flex flex-wrap items-center gap-2">
            <CloudLink href={drive.audienceUrl} label={t.two.open} />
            {drive.publishedAck ? (
              <>
                <span className="inline-flex items-center gap-1 text-xs text-success">
                  <CheckIcon className="size-3.5" aria-hidden />
                  {t.two.acked}
                </span>
                <Button type="button" variant="ghost" size="sm" disabled={acking} onClick={() => void ack(false)}>
                  {t.two.undo}
                </Button>
              </>
            ) : (
              <Button type="button" variant="outline" size="sm" disabled={acking} onClick={() => void ack(true)}>
                <CheckIcon aria-hidden />
                {t.two.ack}
              </Button>
            )}
          </div>
        </li>
      </ol>
    </div>
  );
}
