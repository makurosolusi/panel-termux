import { CheckIcon, ExternalLinkIcon, Loader2Icon } from "lucide-react";
import { useState } from "react";
import type { DriveStatus } from "@/shared/backup.drive.types";
import { CopyButton } from "@/web/components/copy-button";
import { Button } from "@/web/components/ui/button";
import { tBackupDrive } from "@/web/i18n/en.backup.drive";
import { ERROR_TOAST_MS } from "@/web/shared/api.action";
import { apiErrorMessage } from "@/web/shared/api.client";
import { toast } from "@/web/shared/toast.lazy";
import { ackPublished, testDrive } from "./backup.drive.api";
import { brandingValues, GOOGLE_BRANDING_URL } from "./backup.drive.branding";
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

/** The Branding fields of Google's console with one copy button each (values from the address of this panel). */
function BrandingFields() {
  const b = t.two.branding;
  const v = brandingValues(window.location.origin);
  const rows = [
    [b.appName, v.appName],
    [b.home, v.home],
    [b.privacy, v.privacy],
    [b.terms, v.terms],
    [b.domain, v.domain],
  ] as const;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs font-medium">{t.two.brandingTitle}</p>
      <dl className="flex flex-col gap-1">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-center gap-2 text-xs">
            <dt className="w-40 shrink-0 text-muted-foreground">{label}</dt>
            <dd className="min-w-0 flex-1 break-all font-mono">{value}</dd>
            <CopyButton value={value} label={b.copy(label)} />
          </div>
        ))}
      </dl>
      <p className="text-xs text-muted-foreground">{b.emails}</p>
      <div>
        <CloudLink href={GOOGLE_BRANDING_URL} label={b.open} />
      </div>
    </div>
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
          <BrandingFields />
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
