import { InfoIcon } from "lucide-react";

/** Small (i) button that opens a plain-words explanation; works with tap, click and keyboard (native details). */
export function InfoTip({ label, text }: { label: string; text: string }) {
  return (
    <details className="group relative inline-block">
      <summary
        className="flex size-6 cursor-pointer list-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent pointer-coarse:size-11 [&::-webkit-details-marker]:hidden"
        aria-label={label}
        title={label}
      >
        <InfoIcon className="size-3.5" aria-hidden />
      </summary>
      {/* Phone: pinned to the 16 px gutters (top stays at its static spot) so it never causes horizontal scroll. */}
      <p className="fixed inset-x-4 z-20 mt-1 rounded-md sm:absolute sm:inset-x-auto sm:left-0 sm:w-64 border bg-popover p-3 text-xs font-normal text-popover-foreground shadow-md">
        {text}
      </p>
    </details>
  );
}
