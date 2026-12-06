// Download of a public-key list from an https URL (e.g. https://github.com/<account>.keys), shared by
// `panel init --ssh-key <url>` and the panel's "Add key from URL". Redirects must stay on https.

/** How long one key-list download may take. */
export const KEY_FETCH_TIMEOUT_MS = 15_000;
/** Largest key list accepted (a GitHub .keys page is a few hundred bytes per key); also caps pasted text. */
export const MAX_KEY_SOURCE_CHARS = 100_000;

/** Looks like a URL (any scheme), as opposed to pasted key text or a file path. */
export const isUrlLike = (src: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(src.trim());

/** Why a download failed; `detail` is the HTTP status or the network error message (never key text). */
export class KeyFetchError extends Error {
  constructor(
    readonly reason: "not_https" | "redirect_not_https" | "http_status" | "network" | "too_large",
    readonly detail = "",
  ) {
    super(`key list download refused: ${reason}${detail ? ` (${detail})` : ""}`);
  }
}

/** The fetch a download uses (the CLI host's or the panel's, a fake in tests). */
export type KeyFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Text of the key list at `url`; throws KeyFetchError when it is not https, fails, or is too large. */
export async function fetchKeyList(fetchFn: KeyFetch, url: string): Promise<string> {
  if (!/^https:\/\//i.test(url)) throw new KeyFetchError("not_https");
  let res: Response;
  try {
    res = await fetchFn(url, { signal: AbortSignal.timeout(KEY_FETCH_TIMEOUT_MS) });
  } catch (e) {
    throw new KeyFetchError("network", (e as Error).message);
  }
  // fetch follows redirects: a hop to http:// would hand us keys anyone on the path could have swapped
  if (!/^https:\/\//i.test(res.url || url)) throw new KeyFetchError("redirect_not_https");
  if (!res.ok) throw new KeyFetchError("http_status", String(res.status));
  const text = await res.text();
  if (text.length > MAX_KEY_SOURCE_CHARS) throw new KeyFetchError("too_large");
  return text;
}
