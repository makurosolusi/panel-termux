import type { ChildProcessStatus } from "@/shared/android.types";
import type { Role } from "@/shared/roles";
import { tAndroid } from "@/web/i18n/en.android";
import { apiFetch, apiUrl } from "@/web/shared/api.client";
import { toast } from "@/web/shared/toast.lazy";

/** GET (cached) state; POST `${URL}/check` asks the phone now; POST `${URL}/confirm` is the manual confirmation. */
export const CHILD_PROCESS_URL = apiUrl("/api/dev", "/android/child-process");

/** The banner is for super admins only, and only while the setting is off (it disappears by itself afterwards). */
export const bannerVisible = (role: Role, status: ChildProcessStatus | undefined): boolean =>
  role === "super_admin" && status?.state === "required";

/** Asks the phone now ("Check again") and says in a toast whether it passed; failures toast the API error. */
export async function checkChildProcess(): Promise<ChildProcessStatus> {
  const status = await apiFetch<ChildProcessStatus>("POST", `${CHILD_PROCESS_URL}/check`);
  if (status.state === "required") toast.error(tAndroid.banner.stillOff);
  else toast.success(tAndroid.banner.passed);
  return status;
}

/** Confirms by hand (Android 12-13); the answer is the state afterwards. */
export const confirmChildProcess = (): Promise<ChildProcessStatus> =>
  apiFetch<ChildProcessStatus>("POST", `${CHILD_PROCESS_URL}/confirm`);
