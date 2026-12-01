// Android "Disable child process restrictions" (Developer options): without it Android SIGKILLs Termux children
// (runsvdir, runsv, sites, sshd). Shared by the server check, the API, the monitor and the web.

/**
 * `ok` = the setting is on; `required` = it is off; `confirmed` = the owner confirmed it by hand (Android 12-13 only,
 * tied to the build fingerprint); `not_applicable` = Android below 12; `unknown` = the phone could not be asked.
 */
export type ChildProcessState = "ok" | "required" | "confirmed" | "not_applicable" | "unknown";

/** GET /api/dev/android/child-process; `confirmable` = a manual confirmation is accepted (SDK 31-33 only). */
export type ChildProcessStatus = { state: ChildProcessState; sdk: number | null; confirmable: boolean };

/** 409 code of site create/adopt/first deploy while the state is `required`. */
export const CHILD_PROCESS_REQUIRED = "child_process_restrictions_required";
