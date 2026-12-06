import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { ROLES } from "../../shared/roles";
import { recordAudit } from "../audit.service";
import type { Db } from "../db/client";
import * as schema from "../db/schema";
import type { Env } from "../env";
import { log } from "../log.service";
import { syncUserRole } from "./access.service";
import { googleRefresh } from "./google.refresh";

/** What createAuth needs; `secret` is the instance data secret from secret.ts. */
export type AuthDeps = {
  db: Db;
  env: Pick<Env, "APP_BASE_URL" | "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET" | "SUPER_ADMIN_EMAILS">;
  secret: string;
};

/** Builds the Better Auth instance (Google only, open sign-in, role synced on every session). */
export function createAuth({ db, env, secret }: AuthDeps) {
  const superAdmins = env.SUPER_ADMIN_EMAILS;
  return betterAuth({
    baseURL: env.APP_BASE_URL,
    basePath: "/api/auth",
    secret,
    database: drizzleAdapter(db, { provider: "sqlite", schema }),
    socialProviders: {
      // Redirect URI registered in Google Cloud: `${APP_BASE_URL}/api/auth/callback/google`.
      // Normal sign-in keeps the default scopes; Drive backups add drive.file later through linkSocial (PLAN/10 N2).
      google: {
        clientId: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
        refreshAccessToken: googleRefresh(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET),
      },
    },
    // panel.db is in every backup, so OAuth tokens are encrypted with the data secret (PLAN/10 N4). Rows written
    // before 0.8.0 are plain and Better Auth passes values that do not look encrypted through unchanged.
    account: { encryptOAuthTokens: true },
    user: {
      additionalFields: {
        // input:false → clients cannot set it on sign-up/update; only the server changes roles.
        role: { type: [...ROLES], required: false, defaultValue: "user", input: false },
        // UI language (DECISIONS E3); null = follow the device. Only PATCH /api/me writes it.
        locale: { type: "string", required: false, input: false },
      },
    },
    databaseHooks: {
      user: {
        create: {
          after: async (created) => {
            recordAudit(db, { actorId: created.id, action: "auth.account_created", target: created.id });
            log.info(`[auth] user ${created.id} created`);
          },
        },
      },
      session: {
        create: {
          // Every session creation: sync role with SUPER_ADMIN_EMAILS before the session is issued.
          before: async (session) => {
            syncUserRole(db, session.userId, superAdmins);
          },
          after: async (session) => {
            recordAudit(db, { actorId: session.userId, action: "auth.sign_in" });
            log.info(`[auth] user ${session.userId} signed in`);
          },
        },
      },
    },
    // cloudflared sets CF-Connecting-IP to the visitor (and the panel only listens on loopback), so session
    // IPs and Better Auth's own rate limit see the real client instead of 127.0.0.1.
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip", "x-forwarded-for"] } },
    // OAuth callback errors land on the SPA login page as /login?error=<code>.
    onAPIError: { errorURL: `${env.APP_BASE_URL}/login` },
  });
}

/** The panel's Better Auth instance type. */
export type Auth = ReturnType<typeof createAuth>;
