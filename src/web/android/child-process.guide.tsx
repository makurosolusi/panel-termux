import { Loader2Icon } from "lucide-react";
import { useState } from "react";
import type { ChildProcessStatus } from "@/shared/android.types";
import { Button } from "@/web/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/web/components/ui/dialog";
import { tAndroid } from "@/web/i18n/en.android";
import { apiErrorMessage } from "@/web/shared/api.client";
import { toast } from "@/web/shared/toast.lazy";
import { checkChildProcess, confirmChildProcess } from "./child-process.state";

const t = tAndroid;

/** Step-by-step guide (Developer options), "Check again", and the manual confirmation where Android allows it. */
export function ChildProcessGuide({
  open,
  onOpenChange,
  status,
  onChecked,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  status: ChildProcessStatus | undefined;
  onChecked: () => void;
}) {
  const [busy, setBusy] = useState(false);
  // `ok` = success toast; the check toasts its own verdict (passed / still off)
  const run = async (action: () => Promise<ChildProcessStatus>, ok?: string) => {
    setBusy(true);
    try {
      await action();
      if (ok) toast.success(ok);
      onChecked();
    } catch (e) {
      toast.error(apiErrorMessage(e, t.errorCodes));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t.guide.title}</DialogTitle>
          <DialogDescription>{t.guide.description}</DialogDescription>
        </DialogHeader>
        <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
          {t.guide.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <p className="text-xs text-muted-foreground">{t.guide.afterUpdate}</p>
        {status?.confirmable && (
          <div className="flex flex-col items-start gap-2 rounded-md border p-3 text-sm">
            <p className="font-medium">{t.guide.confirmTitle}</p>
            <p className="text-muted-foreground">{t.guide.confirmBody}</p>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void run(confirmChildProcess, t.guide.confirmed)}
            >
              {t.guide.confirm}
            </Button>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t.guide.close}
          </Button>
          <Button disabled={busy} onClick={() => void run(checkChildProcess)}>
            {busy && <Loader2Icon className="motion-safe:animate-spin" aria-hidden />}
            {busy ? t.banner.checking : t.banner.recheck}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
