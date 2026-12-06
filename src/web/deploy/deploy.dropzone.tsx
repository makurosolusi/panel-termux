import { cn } from "cn";
import { UploadCloudIcon } from "lucide-react";
import { type DragEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { tDeploy } from "@/web/i18n/en.deploy";
import { ERROR_TOAST_MS } from "@/web/shared/api.action";
import { toast } from "@/web/shared/toast.lazy";
import { dragHasFiles, droppedFile } from "./deploy.drop";

/**
 * Drop target around the upload card content. A dropped file goes to `onFile`, the same handler as the picker.
 * While mounted, file drags that miss the zone are cancelled so the browser doesn't open the file in the tab.
 */
export function DropZone({
  disabled,
  onFile,
  children,
}: {
  disabled: boolean;
  onFile: (file: File) => void;
  children: ReactNode;
}) {
  const [over, setOver] = useState(false);
  const depth = useRef(0); // dragenter/leave also fire for children
  useEffect(() => {
    const stop = (e: globalThis.DragEvent) => dragHasFiles(e.dataTransfer) && e.preventDefault();
    window.addEventListener("dragover", stop);
    window.addEventListener("drop", stop);
    return () => {
      window.removeEventListener("dragover", stop);
      window.removeEventListener("drop", stop);
    };
  }, []);
  useEffect(() => {
    if (disabled) setOver(false);
  }, [disabled]);

  const accepts = (e: DragEvent) => !disabled && dragHasFiles(e.dataTransfer);
  return (
    <section
      aria-label={tDeploy.upload.dropLabel}
      className={cn(
        "relative flex flex-col gap-4 rounded-lg border bg-card p-4 text-sm",
        over && "border-dashed border-primary bg-primary/5",
      )}
      onDragEnter={(e) => {
        if (!accepts(e)) return;
        depth.current += 1;
        setOver(true);
      }}
      onDragOver={(e) => {
        if (!accepts(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(e) => {
        if (!accepts(e)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setOver(false);
      }}
      onDrop={(e) => {
        depth.current = 0;
        setOver(false);
        if (!accepts(e)) return;
        e.preventDefault();
        const dropped = droppedFile(e.dataTransfer);
        if ("error" in dropped) toast.error(dropped.error, { duration: ERROR_TOAST_MS });
        else onFile(dropped.file);
      }}
    >
      {children}
      {over && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 rounded-lg bg-card/80 font-medium text-primary">
          <UploadCloudIcon aria-hidden />
          {tDeploy.upload.dropHere}
        </div>
      )}
    </section>
  );
}
