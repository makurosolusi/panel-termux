import { eq } from "drizzle-orm";
import type { CloudflareVerify, CloudflareVerifyCode } from "../../shared/dev.types";
import { recordAudit } from "../audit.service";
import type { Db } from "../db/client";
import { dnsRecord } from "../db/schema";
import { log } from "../log.service";
import { getSetting, KeyMismatchError } from "../settings.service";
import { type CfClient, type CfClientOptions, CloudflareApiError, createCfClient } from "./cloudflare.client";
import { DnsConflictError, DnsNotConfiguredError, type SiteDnsProvider } from "./dns.types";

export { createFakeDnsProvider } from "./dns.fake";
export type { DnsInspect, SiteDnsProvider } from "./dns.types";

/** Comment set on every record the panel creates (visible in the Cloudflare dashboard). */
export const MANAGED_COMMENT = "managed by panel-termux";
const ZONE_CACHE_MS = 60_000;
const ZONES_PER_PAGE = 50; // API maximum for GET /zones
const HTTP_NOT_FOUND = 404;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const CF_CODE_INVALID_TOKEN = 1000; // "Invalid API Token" / authentication error
const ACCOUNT_TOKEN_PREFIX = "cfat_";

/** Thrown by the account verify path when the token sees no zones (needs Zone:Read); mapped to `no_zones`. */
class NoZonesError extends Error {}

/** Thrown when none of the token's zones is a suffix of the hostname. */
export class DnsZoneNotFoundError extends Error {}

/** db + data secret (to read the encrypted token); the rest is for tests. */
export type DnsProviderDeps = { db: Db; secret: string } & CfClientOptions;

type Zone = { id: string; name: string };
type CfRecord = { id: string; type: string; name: string; content: string };

/** CNAME target of a tunnel. */
export const tunnelTarget = (tunnelId: string) => `${tunnelId}.cfargotunnel.com`;

/** Coded token check behind POST /dev/cloudflare/verify; `draftToken` tests a token before it is saved. */
export type CloudflareVerifier = { verifyToken(draftToken?: string): Promise<CloudflareVerify> };

/** Cloudflare-backed DnsProvider. Reads the token on every call so a /dev change applies without restart. */
export function createDnsProvider(deps: DnsProviderDeps): Required<SiteDnsProvider> & CloudflareVerifier {
  const { db, secret } = deps;
  let zoneCache: { token: string; at: number; zones: Zone[] } | null = null;

  type Session = { cf: CfClient; token: string };
  function session(): Session {
    const token = getSetting({ db, secret }, "cloudflare.api_token");
    if (!token) throw new DnsNotConfiguredError("Cloudflare API token is not set (/dev settings)");
    return { cf: createCfClient(token, deps), token };
  }

  async function zones({ cf, token }: Session): Promise<Zone[]> {
    if (zoneCache && zoneCache.token === token && Date.now() - zoneCache.at < ZONE_CACHE_MS) return zoneCache.zones;
    const all: Zone[] = [];
    for (let page = 1, pages = 1; page <= pages; page++) {
      const r = await cf.request<Zone[]>("list zones", "GET", `/zones?per_page=${ZONES_PER_PAGE}&page=${page}`);
      all.push(...r.result.map(({ id, name }) => ({ id, name: name.toLowerCase() })));
      pages = r.result_info?.total_pages ?? 1;
    }
    zoneCache = { token, at: Date.now(), zones: all };
    return all;
  }

  /** Zone whose name is the longest suffix of hostname (label-aligned). */
  async function zoneFor(s: Session, hostname: string): Promise<Zone> {
    const match = (await zones(s))
      .filter((z) => hostname === z.name || hostname.endsWith(`.${z.name}`))
      .sort((a, b) => b.name.length - a.name.length)[0];
    if (!match) throw new DnsZoneNotFoundError(`no Cloudflare zone accessible to the token matches ${hostname}`);
    return match;
  }

  const rowOf = (hostname: string) => db.select().from(dnsRecord).where(eq(dnsRecord.hostname, hostname)).get();

  async function lookup(s: Session, hostname: string) {
    const zone = await zoneFor(s, hostname);
    const path = `/zones/${zone.id}/dns_records?name.exact=${encodeURIComponent(hostname)}`;
    const existing = (await s.cf.request<CfRecord[]>(`list records ${hostname}`, "GET", path)).result;
    const row = rowOf(hostname);
    const mine = row && existing.length === 1 && existing[0]?.id === row.recordId ? existing[0] : undefined;
    return { zone, existing, mine };
  }
  const sameTunnel = (existing: CfRecord[], target: string) =>
    existing.length === 1 && existing[0]?.type === "CNAME" && existing[0].content === target;

  /** Account-owned tokens (cfat_) verify only on the account endpoint, user tokens only on /user/tokens/verify. */
  async function verifyStatus({ cf, token }: Session): Promise<{ result: { status: string } }> {
    const verify = (path: string) => cf.request<{ status: string }>("verify token", "GET", path);
    const viaAccount = async () => {
      let accountId = getSetting({ db, secret }, "cloudflare.account_id");
      if (!accountId) {
        // Optional setting: take the account from the first zone the token can read.
        const z = await cf.request<{ account?: { id?: string } }[]>("find account", "GET", "/zones?per_page=1");
        if (z.result.length === 0)
          throw new NoZonesError("token is active but has access to no zones (needs Zone:Read)");
        accountId = z.result[0]?.account?.id ?? null;
      }
      if (!accountId) throw new Error("account token needs the Cloudflare account ID (Settings > Cloudflare)");
      return verify(`/accounts/${accountId}/tokens/verify`);
    };
    const viaUser = () => verify("/user/tokens/verify");
    const [first, second] = token.startsWith(ACCOUNT_TOKEN_PREFIX) ? [viaAccount, viaUser] : [viaUser, viaAccount];
    try {
      return await first();
    } catch (e) {
      // Legacy tokens carry no prefix, so one auth failure on the guessed endpoint retries on the other.
      const authFailure =
        e instanceof CloudflareApiError &&
        (e.status === HTTP_UNAUTHORIZED || e.status === HTTP_FORBIDDEN || e.cfCode === CF_CODE_INVALID_TOKEN);
      if (!authFailure) throw e;
      return await second().catch((e2: unknown) => {
        // The first refusal names the real cause; the guessed fallback is only a second chance, kept as cause.
        e.cause = e2;
        throw e;
      });
    }
  }

  async function verifyToken(draftToken?: string): Promise<CloudflareVerify> {
    const res = (ok: boolean, code: CloudflareVerifyCode, zones: number | null, detail: string) =>
      ({ ok, code, zones, detail }) satisfies CloudflareVerify;
    let token: string | null;
    try {
      token = draftToken ?? getSetting({ db, secret }, "cloudflare.api_token");
    } catch (e) {
      if (e instanceof KeyMismatchError) return res(false, "key_mismatch", null, e.message);
      throw e;
    }
    if (!token) return res(false, "not_set", null, "Cloudflare API token is not set (/dev settings)");
    const s = { cf: createCfClient(token, deps), token };
    try {
      const r = await verifyStatus(s);
      if (r.result.status !== "active") return res(false, "inactive", null, `token status is ${r.result.status}`);
      zoneCache = null; // the cache is keyed by token, so a draft only costs the saved token one refetch
      const n = (await zones(s)).length;
      if (n === 0) return res(false, "no_zones", 0, "token is active but has access to no zones (needs Zone:Read)");
      return res(true, "ok", n, `token is active; ${n} zone(s) accessible`);
    } catch (e) {
      if (e instanceof NoZonesError) return res(false, "no_zones", 0, e.message);
      // Client errors carry operation + Cloudflare code, never the token; redact anyway in case a proxy echoes it.
      return res(false, "api_error", null, (e as Error).message.replaceAll(token, "[redacted]"));
    }
  }

  return {
    verifyToken,

    async verify() {
      const r = await verifyToken();
      return { ok: r.ok, message: r.detail ?? r.code };
    },

    async inspect(rawHostname, tunnelId) {
      const hostname = rawHostname.trim().toLowerCase();
      const { existing, mine } = await lookup(session(), hostname);
      if (existing.length === 0) return "absent";
      if (mine?.type === "CNAME") return "owned";
      return sameTunnel(existing, tunnelTarget(tunnelId)) ? "same_tunnel" : "conflict";
    },

    async ensureTunnelCname(rawHostname: string, tunnelId: string, actorId: string | null = null) {
      const hostname = rawHostname.trim().toLowerCase();
      const target = tunnelTarget(tunnelId);
      const s = session();
      const { cf } = s;
      const { zone, existing, mine } = await lookup(s, hostname);

      if (existing.length > 0) {
        if (mine?.type !== "CNAME") {
          // A hand-made CNAME to this same tunnel already routes the hostname: use it, never own it.
          if (sameTunnel(existing, target))
            return { recordId: existing[0]?.id as string, created: false, owned: false };
          throw new DnsConflictError(`DNS record for ${hostname} already exists and was not created by the panel`);
        }
        if (mine.content !== target) {
          // Panel-owned record pointing at an old tunnel: repoint it.
          await cf.request(`update record ${hostname}`, "PATCH", `/zones/${zone.id}/dns_records/${mine.id}`, {
            content: target,
            proxied: true,
          });
          log.info(`[dns] repointed ${hostname} to tunnel ${tunnelId}`);
        }
        return { recordId: mine.id, created: false, owned: true };
      }

      const created = await cf.request<CfRecord>(`create record ${hostname}`, "POST", `/zones/${zone.id}/dns_records`, {
        type: "CNAME",
        name: hostname,
        content: target,
        proxied: true,
        ttl: 1, // 1 = automatic (required value for proxied records)
        comment: MANAGED_COMMENT,
      });
      const recordId = created.result.id;
      db.insert(dnsRecord)
        .values({ hostname, zoneId: zone.id, recordId })
        .onConflictDoUpdate({ target: dnsRecord.hostname, set: { zoneId: zone.id, recordId } })
        .run();
      recordAudit(db, { actorId, action: "dns.create", target: hostname, meta: { zoneId: zone.id, recordId } });
      log.info(`[dns] created CNAME ${hostname} -> tunnel ${tunnelId}`);
      return { recordId, created: true, owned: true };
    },

    async deleteManaged(rawHostname: string, actorId: string | null = null) {
      const hostname = rawHostname.trim().toLowerCase();
      const row = rowOf(hostname);
      if (!row) return; // not panel-owned: never touch it
      const { cf } = session();
      try {
        await cf.request(`delete record ${hostname}`, "DELETE", `/zones/${row.zoneId}/dns_records/${row.recordId}`);
      } catch (e) {
        if (!(e instanceof CloudflareApiError && e.status === HTTP_NOT_FOUND)) throw e;
        log.warn(`[dns] record for ${hostname} already gone in Cloudflare; dropping ownership row`);
      }
      db.delete(dnsRecord).where(eq(dnsRecord.hostname, hostname)).run();
      recordAudit(db, { actorId, action: "dns.delete", target: hostname, meta: { zoneId: row.zoneId } });
      log.info(`[dns] deleted CNAME ${hostname}`);
    },
  };
}
