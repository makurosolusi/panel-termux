// Domains named in a request body, and the no-tunnel rule for them.
import { ApiError } from "../routes/http.error";
import { noTunnel, type SiteCtx } from "./site.checks";

const lower = (h: unknown) => (typeof h === "string" ? h.trim().toLowerCase() : h);

/** Raw domains of a body: `hostnames[]`, or `hostname` + `extraHostnames[]`, trimmed and lowercased. */
export const hostsIn = (b: Record<string, unknown>): unknown[] =>
  Array.isArray(b.hostnames)
    ? b.hostnames.map(lower)
    : [lower(b.hostname), ...(Array.isArray(b.extraHostnames) ? b.extraHostnames.map(lower) : [])];

/** 400 `no_tunnel` when the panel runs without a Cloudflare tunnel: domains need one. */
export function refuseWithoutTunnel(ctx: SiteCtx): void {
  if (noTunnel(ctx)) {
    throw new ApiError(
      400,
      "no_tunnel",
      "this panel runs without a Cloudflare tunnel: sites get a local port, no domain",
    );
  }
}

/** Domains of a create/check body; without a tunnel there are none, and sending one is a 400 `no_tunnel`. */
export function hostsFor(ctx: SiteCtx, b: Record<string, unknown>): unknown[] {
  const sent = hostsIn(b);
  if (!noTunnel(ctx)) return sent;
  if (sent.some((h) => h !== undefined && h !== "")) refuseWithoutTunnel(ctx);
  return [];
}
