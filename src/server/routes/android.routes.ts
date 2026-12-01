import { Elysia } from "elysia";
import { childProcessStatus, confirmChildProcess } from "../android/restriction.service";
import type { Auth } from "../auth/auth.service";
import { roleGuard } from "../auth/role.guard";
import type { Db } from "../db/client";
import type { SystemAdapters } from "../system/system.types";
import { panelOnError } from "./panel.routes";

/**
 * super_admin API under /dev/android/child-process: GET = the state (cached), POST /check = ask the phone now,
 * POST /confirm = the owner confirms by hand (Android 12-13 only).
 */
export function createAndroidRoutes({ auth, db, system }: { auth: Auth; db: Db; system: SystemAdapters }) {
  const ctx = { db, system };
  // Read-only state for admins: the shell disables Create/Adopt/Deploy with the reason from this one source.
  const readOnly = roleGuard(auth, "/panel", "admin")
    .onError(panelOnError as never)
    .get("/android/child-process", () => childProcessStatus(ctx));
  const superOnly = roleGuard(auth, "/dev", "super_admin")
    .onError(panelOnError as never)
    .get("/android/child-process", () => childProcessStatus(ctx))
    .post("/android/child-process/check", () => childProcessStatus(ctx, { fresh: true }))
    .post("/android/child-process/confirm", ({ user }) => confirmChildProcess(ctx, user.id));
  return new Elysia().use(superOnly).use(readOnly);
}
