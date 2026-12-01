import { TriangleAlertIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { Button } from "@/web/components/ui/button";
import { tAndroid } from "@/web/i18n/en.android";
import { useMe } from "@/web/session/use-me";
import { apiErrorMessage } from "@/web/shared/api.client";
import { toast } from "@/web/shared/toast.lazy";
import { useChildProcess } from "./child-process.provider";
import { bannerVisible, checkChildProcess } from "./child-process.state";

const t = tAndroid.banner;
const Guide = lazy(() => import("./child-process.guide").then((m) => ({ default: m.ChildProcessGuide })));

/**
 * Danger banner while Android's "Disable child process restrictions" is off. Super admins only (never calls /api/dev
 * for others), not dismissable, polls so it disappears by itself once the check passes. The guide loads lazily.
 */
export function ChildProcessBanner() {
  const { role } = useMe();
  const shared = useChildProcess();
  const query = { data: shared.status, reload: shared.reload };
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  if (!bannerVisible(role, query.data)) return null;

  const recheck = async () => {
    setChecking(true);
    try {
      await checkChildProcess();
    } catch (e) {
      toast.error(apiErrorMessage(e, tAndroid.errorCodes));
    } finally {
      setChecking(false);
      query.reload(); // the GET answers from the cache the check just refreshed
    }
  };
  return (
    <aside
      role="alert"
      aria-label={t.title}
      className="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-lg border border-danger/25 bg-danger-subtle px-4 py-3 text-sm"
    >
      <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
      <div className="flex min-w-0 flex-1 basis-[calc(100%-1.75rem)] flex-col gap-1 sm:basis-0">
        <p className="font-medium">{t.title}</p>
        <p>{t.body}</p>
      </div>
      <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
        <Button size="sm" className="max-sm:flex-1" onClick={() => setOpen(true)}>
          {t.guide}
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="max-sm:flex-1"
          disabled={checking}
          onClick={() => void recheck()}
        >
          {checking ? t.checking : t.recheck}
        </Button>
      </div>
      <Suspense fallback={null}>
        {open && <Guide open={open} onOpenChange={setOpen} status={query.data} onChecked={query.reload} />}
      </Suspense>
    </aside>
  );
}
