// "Disable child process restrictions" (Developer options): the check, its manual confirmation and the guard that
// refuses new sites while it is off. Without the setting Android SIGKILLs Termux's children (runsvdir, sites, sshd).
import { eq } from "drizzle-orm";
import { CHILD_PROCESS_REQUIRED, type ChildProcessState, type ChildProcessStatus } from "../../shared/android.types";
import { recordAudit } from "../audit.service";
import type { Db } from "../db/client";
import { appMeta } from "../db/schema";
import { log } from "../log.service";
import { ApiError } from "../routes/http.error";
import type { AndroidAdapter, SystemAdapters } from "../system/system.types";

/** Android 12 (API 31) introduced the phantom process killer; below it nothing to turn on. */
const FIRST_RESTRICTED_SDK = 31;
/** Up to Android 13 the owner may use `adb ... device_config`, which the property does not show; from 14 it must. */
const LAST_CONFIRMABLE_SDK = 33;
const SDK_PROP = "ro.build.version.sdk";
const FINGERPRINT_PROP = "ro.build.fingerprint";
/** Property that reads "false" while Developer options → "Disable child process restrictions" is on. */
const SETTING_PROP = "persist.sys.fflag.override.settings_enable_monitor_phantom_procs";
/** app_meta key of the confirmed build fingerprint; another build (an OS update) makes it lapse. */
export const CONFIRM_KEY = "android.child_process_confirmed";

type Ctx = { db: Db; system: Pick<SystemAdapters, "android"> };
type Raw = { sdk: number | null; setting: string | null; fingerprint: string | null };

const cache = new WeakMap<AndroidAdapter, { at: number; raw: Promise<Raw> }>();
/** The SDK of a phone never changes while the panel runs: kept after the first good read (real adapters only). */
const sdkOf = new WeakMap<AndroidAdapter, number>();
/** Last answer that was not `unknown`, reused while the phone cannot be read (a hiccup must not flap the problem). */
const lastGood = new WeakMap<AndroidAdapter, { at: number; raw: Raw }>();
/** How long a failed read keeps the last good answer before the state becomes `unknown`. */
export const LAST_GOOD_MS = 10 * 60_000;

const orNull = (p: Promise<string>, what: string): Promise<string | null> =>
  p.catch((e: unknown) => {
    log.warn(`[android] ${what} unreadable: ${(e as Error).message}`);
    return null;
  });

async function readRaw(a: AndroidAdapter): Promise<Raw> {
  let sdk = sdkOf.get(a) ?? null;
  if (sdk === null) {
    const sdkText = await orNull(a.getprop(SDK_PROP), SDK_PROP);
    sdk = sdkText !== null && /^\d+$/.test(sdkText) ? Number(sdkText) : null;
    if (sdk !== null && a.cacheMs > 0) sdkOf.set(a, sdk);
  }
  if (sdk === null || sdk < FIRST_RESTRICTED_SDK) return { sdk, setting: null, fingerprint: null };
  const setting = await orNull(a.getprop(SETTING_PROP), SETTING_PROP);
  // The fingerprint only matters for a manual confirmation: SDK 31-33 with the setting not seen on.
  const fingerprint =
    setting !== null && setting !== "false" && sdk <= LAST_CONFIRMABLE_SDK
      ? await orNull(a.getprop(FINGERPRINT_PROP), FINGERPRINT_PROP)
      : null;
  return { sdk, setting, fingerprint };
}

const isUnknown = (r: Raw) => r.sdk === null || (r.sdk >= FIRST_RESTRICTED_SDK && r.setting === null);

async function readWithMemory(a: AndroidAdapter): Promise<Raw> {
  const r = await readRaw(a);
  if (a.cacheMs <= 0) return r; // fakes forget at once, so a test sees what it set
  const prev = lastGood.get(a);
  if (!isUnknown(r)) {
    lastGood.set(a, { at: Date.now(), raw: r });
    return r;
  }
  return prev && Date.now() - prev.at < LAST_GOOD_MS ? prev.raw : r;
}

function raw(a: AndroidAdapter, fresh: boolean): Promise<Raw> {
  const hit = cache.get(a);
  if (!fresh && hit && Date.now() - hit.at < a.cacheMs) return hit.raw;
  const entry = { at: Date.now(), raw: readWithMemory(a) };
  cache.set(a, entry);
  return entry.raw;
}

/** Pure decision from what the phone said; `confirmedFingerprint` = what the owner confirmed (app_meta), if any. */
export function decide(r: Raw, confirmedFingerprint: string | null): ChildProcessStatus {
  const base = { sdk: r.sdk, confirmable: false };
  if (r.sdk === null || r.setting === null)
    return r.sdk !== null && r.sdk < FIRST_RESTRICTED_SDK
      ? { ...base, state: "not_applicable" }
      : { ...base, state: "unknown" };
  if (r.sdk < FIRST_RESTRICTED_SDK) return { ...base, state: "not_applicable" };
  if (r.setting === "false") return { ...base, state: "ok" };
  const confirmable = r.sdk <= LAST_CONFIRMABLE_SDK;
  const confirmed = confirmable && confirmedFingerprint !== null && r.fingerprint === confirmedFingerprint;
  return { sdk: r.sdk, confirmable, state: confirmed ? "confirmed" : "required" };
}

const confirmedFingerprint = (db: Db): string | null =>
  db.select({ v: appMeta.value }).from(appMeta).where(eq(appMeta.key, CONFIRM_KEY)).get()?.v ?? null;

/** Current state; answers are cached for `android.cacheMs`, `fresh` (the "Check again" button) asks the phone now. */
export async function childProcessStatus(ctx: Ctx, opts: { fresh?: boolean } = {}): Promise<ChildProcessStatus> {
  return decide(await raw(ctx.system.android, opts.fresh === true), confirmedFingerprint(ctx.db));
}

/** State straight from the phone without a database (`panel init`, no manual confirmation); always asks now. */
export async function childProcessStateOf(android: AndroidAdapter): Promise<ChildProcessState> {
  return decide(await raw(android, true), null).state;
}

/** Whether the setting must still be turned on (the only state that blocks anything). */
export const isRequired = (state: ChildProcessState): boolean => state === "required";

const REQUIRED_MESSAGE =
  "Android stops Termux's background processes until Developer options → Disable child process restrictions is on. Turn it on (Sites → Setup shows the steps), press Check again, then retry.";

/** 409 `child_process_restrictions_required` while the setting is off; `unknown` and `confirmed` pass. */
export async function assertChildProcessOk(ctx: Ctx): Promise<void> {
  let s = await childProcessStatus(ctx);
  // Never refuse on a cached answer: the owner may have fixed the phone seconds ago.
  if (isRequired(s.state)) s = await childProcessStatus(ctx, { fresh: true });
  if (isRequired(s.state))
    throw new ApiError(409, CHILD_PROCESS_REQUIRED, REQUIRED_MESSAGE, { state: s.state, sdk: s.sdk });
}

/**
 * POST …/confirm (super admin): remembers the current build fingerprint as "turned on by hand". Only while the
 * check says `required` on Android 12-13 (the property decides from 14), and only when the build can be named.
 */
export async function confirmChildProcess(ctx: Ctx, actorId: string): Promise<ChildProcessStatus> {
  const s = await childProcessStatus(ctx, { fresh: true });
  if (s.state !== "required" || !s.confirmable)
    throw new ApiError(
      409,
      "not_confirmable",
      "a manual confirmation is only accepted on Android 12-13 while the check fails",
      {
        state: s.state,
        sdk: s.sdk,
      },
    );
  const fingerprint = (await raw(ctx.system.android, false)).fingerprint;
  if (!fingerprint) throw new ApiError(409, "fingerprint_unknown", "the phone did not report its build fingerprint");
  ctx.db
    .insert(appMeta)
    .values({ key: CONFIRM_KEY, value: fingerprint })
    .onConflictDoUpdate({ target: appMeta.key, set: { value: fingerprint } })
    .run();
  recordAudit(ctx.db, { actorId, action: "android.child_process_confirm", meta: { sdk: s.sdk } });
  return childProcessStatus(ctx);
}
