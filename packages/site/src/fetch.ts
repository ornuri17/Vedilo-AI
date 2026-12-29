// The crawl's own requests for robots.txt and sitemaps, apart from the browser. Every hop stays on
// the site's origin: a redirect to another origin is never followed, so nothing is requested there.
// The body is read up to a byte cap and the rest is never read.

/** The token robots.txt groups are matched against, and the User-Agent of the crawl's own requests. */
export const CRAWLER_AGENT = "Ally-AI";

const MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT_MS = 10_000;

export type FetchOutcome =
  | { kind: "ok"; status: number; body: Buffer; truncated: boolean }
  /** network: no answer. off-origin: a redirect left the origin. redirects: more than five hops. refused: `allows` said no to a hop. */
  | { kind: "failed"; why: "network" | "off-origin" | "redirects" | "refused" };

export interface FetchOptions {
  /** The byte cap: the body is cut there. */
  maxBytes: number;
  /** Asked for every redirect hop's path; a hop it refuses is never requested. Defaults to allowing all. */
  allows?: (path: string) => boolean;
  timeoutMs?: number;
}

/** GETs a same-origin URL, following up to five same-origin redirects, and reads at most `maxBytes` of the body. */
export async function fetchCapped(url: URL, options: FetchOptions): Promise<FetchOutcome> {
  const origin = url.origin;
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let response: Response;
    try {
      response = await fetch(current, {
        redirect: "manual",
        headers: { "user-agent": CRAWLER_AGENT },
        signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
    } catch {
      return { kind: "failed", why: "network" };
    }
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location !== null) {
      await response.body?.cancel().catch(() => undefined);
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        return { kind: "failed", why: "network" };
      }
      if (next.origin !== origin) return { kind: "failed", why: "off-origin" };
      if (options.allows && !options.allows(next.pathname)) return { kind: "failed", why: "refused" };
      current = next;
      continue;
    }
    try {
      const { body, truncated } = await readCapped(response, options.maxBytes);
      return { kind: "ok", status: response.status, body, truncated };
    } catch {
      return { kind: "failed", why: "network" };
    }
  }
  return { kind: "failed", why: "redirects" };
}

async function readCapped(response: Response, maxBytes: number): Promise<{ body: Buffer; truncated: boolean }> {
  if (!response.body) return { body: Buffer.alloc(0), truncated: false };
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { body: Buffer.concat(chunks), truncated: false };
    const room = maxBytes - size;
    if (value.byteLength > room) {
      chunks.push(Buffer.from(value.subarray(0, room)));
      await reader.cancel().catch(() => undefined);
      return { body: Buffer.concat(chunks), truncated: true };
    }
    chunks.push(Buffer.from(value));
    size += value.byteLength;
  }
}
