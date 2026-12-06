import { ChevronDownIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { BackupTargetKind } from "@/shared/backup.types";
import { StatusBadge } from "@/web/components/status-badge";
import { Button } from "@/web/components/ui/button";
import { tBackupDrive } from "@/web/i18n/en.backup.drive";

const t = tBackupDrive.advanced;

/**
 * "Advanced: S3-compatible storage" of Settings → Backup (PLAN/10 §3.1): collapsed unless S3 is the destination,
 * with the button that switches the destination (the server sets Drive itself when Drive is connected).
 */
export function SettingsAdvanced({
  target,
  busy,
  onSwitch,
  children,
}: {
  target: BackupTargetKind;
  busy: boolean;
  onSwitch: (to: BackupTargetKind) => void;
  children: ReactNode;
}) {
  const s3 = target === "s3";
  return (
    <details open={s3} className="group/adv border-t">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-medium pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">{t.title}</span>
        {s3 && <StatusBadge tone="success" label={t.inUse} />}
        <ChevronDownIcon
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open/adv:rotate-180"
          aria-hidden
        />
      </summary>
      <div className="flex flex-col gap-3 px-4 pb-4">
        <p className="text-xs text-muted-foreground">{t.help}</p>
        <div className="divide-y">{children}</div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          disabled={busy}
          onClick={() => onSwitch(s3 ? "gdrive" : "s3")}
        >
          {s3 ? t.useDrive : t.useS3}
        </Button>
      </div>
    </details>
  );
}
