import { runTermux, TermuxExecError } from "../exec/termux.exec";
import { type AndroidAdapter, SystemError } from "./system.types";

/** `getprop` answers in milliseconds; a hang means a broken phone, not a slow one. */
const GETPROP_TIMEOUT_MS = 3_000;
/** The setting changes only when the owner opens Developer options; the panel re-asks on demand (Check again). */
const GETPROP_CACHE_MS = 10_000;
const SYSTEM_GETPROP = "/system/bin/getprop";

/** Real Android properties through `/system/bin/getprop` (absolute: Termux's PATH does not have it). */
export function createTermuxAndroid(getprop = SYSTEM_GETPROP): AndroidAdapter {
  return {
    cacheMs: GETPROP_CACHE_MS,
    async getprop(name) {
      let r: Awaited<ReturnType<typeof runTermux>>;
      try {
        r = await runTermux(getprop, [name], { timeoutMs: GETPROP_TIMEOUT_MS });
      } catch (e) {
        if (!(e instanceof TermuxExecError)) throw e;
        throw new SystemError(`getprop ${name}: ${e.message}`, { cause: e });
      }
      if (r.code !== 0) throw new SystemError(`getprop ${name} exited ${r.code}`);
      return r.stdout.trim();
    },
  };
}
