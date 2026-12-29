// What the crawl's and the site run's request guards share (crawl.ts, run.ts; decision 0060).
//
// A browser follows a redirect without asking a route again: a route sees only a chain's first
// request, and a 3xx handed to the browser with `route.fulfill({ response })` lets every later hop
// through unchecked. So a guard fetches each request itself with redirects off, and either aborts a
// redirect (the crawl) or walks the chain here, one hop at a time, checking each hop before it is
// requested (the site run).

import type { APIRequestContext, APIResponse, BrowserContext, Route } from "playwright";

/** The most redirects a chain may follow; Chromium allows 20, and a test site needs far fewer. */
export const MAX_REDIRECTS = 10;

export function abort(route: Route): Promise<void> {
  return route.abort("blockedbyclient").catch(() => undefined);
}

/**
 * Refuses a navigation with 204 No Content, which a browser answers by staying on the document it
 * has: an aborted navigation would replace it with an error page.
 */
export function refuse(route: Route): Promise<void> {
  return route.fulfill({ status: 204 }).catch(() => undefined);
}

export function parse(raw: string, base?: URL | string): URL | undefined {
  try {
    return new URL(raw, base);
  } catch {
    return undefined;
  }
}

/** Lets a WebSocket connect only to `host` (the start URL's); every other one is closed. */
export function closeOtherHostSockets(context: BrowserContext, host: string): Promise<void> {
  return context.routeWebSocket(/.*/, (socket) => {
    const url = parse(socket.url());
    if (url && url.host === host) socket.connectToServer();
    else void socket.close().catch(() => undefined);
  });
}

/** The response's redirect target, resolved against the URL it answered, when it is a redirect. */
export function redirectTarget(response: APIResponse, from: string): URL | undefined | "unparsable" {
  const location = response.headers()["location"];
  if (response.status() < 300 || response.status() >= 400 || location === undefined) return undefined;
  return parse(location, from) ?? "unparsable";
}

export type Chain =
  | { kind: "response"; response: APIResponse }
  /** A hop's target failed `allowed`, didn't parse, or the chain was longer than MAX_REDIRECTS. */
  | { kind: "refused" }
  /** A hop's request failed. */
  | { kind: "error" };

/**
 * Requests the route's request and every redirect after it, one hop at a time with redirects off,
 * and returns the chain's last response. Each hop's target is checked with `allowed` before it is
 * requested, with the method a browser would use for it: GET after a 301, 302 or 303 (and no body),
 * the same method and body after a 307 or 308. The first hop goes through `route.fetch`, the later
 * ones through the context's own request, which is not routed and shares the context's cookies, so a
 * cookie a hop sets is sent on the next. The final response is the route's to fulfill: the document
 * keeps the first request's URL (decision 0060).
 */
export async function fetchChain(
  route: Route,
  request: APIRequestContext,
  allowed: (url: URL, method: string) => boolean,
  timeout: number,
): Promise<Chain> {
  const first = route.request();
  let url = first.url();
  let method = first.method();
  let body = first.postDataBuffer() ?? undefined;
  // The jar adds the cookies, and a GET hop carries no body, so neither header is copied.
  let headers = withoutHeaders(first.headers(), /^cookie$/i);
  let response: APIResponse;
  try {
    response = await route.fetch({ maxRedirects: 0, timeout });
  } catch {
    return { kind: "error" };
  }
  for (let hop = 0; ; hop += 1) {
    const target = redirectTarget(response, url);
    if (target === undefined) return { kind: "response", response };
    await response.dispose().catch(() => undefined);
    const status = response.status();
    if (status !== 307 && status !== 308) {
      method = method === "HEAD" ? "HEAD" : "GET";
      body = undefined;
      headers = withoutHeaders(headers, /^content-/i);
    }
    if (target === "unparsable" || hop >= MAX_REDIRECTS || !allowed(target, method)) return { kind: "refused" };
    url = target.href;
    try {
      response = await request.fetch(url, { method, headers, ...(body !== undefined ? { data: body } : {}), maxRedirects: 0, timeout });
    } catch {
      return { kind: "error" };
    }
  }
}

function withoutHeaders(headers: Record<string, string>, drop: RegExp): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !drop.test(name)));
}
