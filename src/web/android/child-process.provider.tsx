import { createContext, type ReactNode, useContext, useMemo } from "react";
import type { ChildProcessStatus } from "@/shared/android.types";
import { hasRole } from "@/shared/roles";
import { PANEL_REFRESH_MS, panelUrl } from "@/web/panel/panel.api";
import { useMe } from "@/web/session/use-me";
import { useApiQuery } from "@/web/shared/use-api-query";

type Shared = { status: ChildProcessStatus | undefined; reload: () => void };
const Ctx = createContext<Shared>({ status: undefined, reload: () => {} });

/** The ONE source of Android's child process state for the whole shell: banner, Create/Adopt/wizard and deploy. */
export function ChildProcessProvider({ children }: { children: ReactNode }) {
  const isAdmin = hasRole(useMe().role, "admin");
  const q = useApiQuery<ChildProcessStatus>(panelUrl("/android/child-process"), PANEL_REFRESH_MS, {
    enabled: isAdmin,
    initial: isAdmin,
  });
  const value = useMemo(() => ({ status: q.data, reload: q.reload }), [q.data, q.reload]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Shared state; `required` = the setting is off, so create/adopt/first deploy must be disabled with the reason. */
export function useChildProcess(): Shared & { required: boolean } {
  const v = useContext(Ctx);
  return { ...v, required: v.status?.state === "required" };
}
