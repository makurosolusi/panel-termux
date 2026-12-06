// Values to paste into Google's Branding page before "Publish app" is allowed (PLAN/10 §3.3).

/** App name shown on Google's consent page. */
export const GOOGLE_APP_NAME = "Panel Termux";

/** Second-level labels under a two-letter country code (`co.id`, `com.au`), where the registrable domain has 3 labels. */
const SECOND_LEVEL = new Set(["co", "com", "or", "org", "ac", "go", "net", "web", "my", "sch", "gov", "edu"]);

/**
 * Registrable domain of `hostname` ("panel.example.com" → "example.com", "a.b.co.id" → "b.co.id"). An IP address or a
 * single-label host is returned as is. ponytail: heuristic, not the public suffix list; add that list if an odd suffix shows up.
 */
export function registrableDomain(hostname: string): string {
  const labels = hostname.split(".");
  if (labels.length <= 2 || /^[\d.]+$/.test(hostname)) return hostname;
  const [tld, sld] = [labels.at(-1) as string, labels.at(-2) as string];
  return labels.slice(tld.length === 2 && SECOND_LEVEL.has(sld) ? -3 : -2).join(".");
}

/** The pasteable Branding values for the panel at `baseUrl` (APP_BASE_URL). */
export function brandingValues(baseUrl: string): {
  appName: string;
  home: string;
  privacy: string;
  terms: string;
  domain: string;
} {
  const { origin, hostname } = new URL(baseUrl);
  return {
    appName: GOOGLE_APP_NAME,
    home: origin,
    privacy: `${origin}/privacy`,
    terms: `${origin}/terms`,
    domain: registrableDomain(hostname),
  };
}

/** Google Auth Platform → Branding (the page Publish app waits for). */
export const GOOGLE_BRANDING_URL = "https://console.cloud.google.com/auth/branding";
