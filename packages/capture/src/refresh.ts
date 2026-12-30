// The meta refresh in the view facts (decision #172): the `content` of each `meta http-equiv="refresh"`
// is parsed here, in Node, as the HTML standard's "shared declarative refresh steps" parse it, and
// only its delay, whether it redirects or reloads, and whether it stays on the page's origin are kept.
// The content and the URL in it are never stored.

import type { MetaRefreshFacts, RefreshFacts } from "@ally-ai/shared";

/** What the browser reads in one meta refresh's content, or null when it can't parse it and so ignores it. */
export interface ParsedRefresh {
  /** The whole seconds, which is what the standard keeps. */
  delaySeconds: number;
  /** The delay with its fraction, which Chromium keeps and compares when it picks one of several. */
  exactSeconds: number;
  /** The URL it goes to, resolved against the page's base URL; absent when the content names none. */
  url?: URL;
}

const WHITESPACE = /[\t\n\f\r ]/;
const DIGIT = /[0-9]/;

/** Parses a meta refresh's content as the HTML standard does: "300; url=/next", "0", "5, 'page.html'". */
export function parseRefresh(content: string, baseUrl: string): ParsedRefresh | null {
  let at = 0;
  const skipWhitespace = () => {
    while (at < content.length && WHITESPACE.test(content[at]!)) at++;
  };
  skipWhitespace();
  const start = at;
  while (at < content.length && DIGIT.test(content[at]!)) at++;
  const digits = content.slice(start, at);
  if (digits === "" && content[at] !== ".") return null;
  const delaySeconds = digits === "" ? 0 : Number(digits);
  // A fraction is allowed. The delay drops it; the exact delay keeps it (and reads "1.2.3" as 1).
  while (at < content.length && (DIGIT.test(content[at]!) || content[at] === ".")) at++;
  const withFraction = Number(content.slice(start, at));
  const exactSeconds = Number.isFinite(withFraction) ? withFraction : delaySeconds;
  if (at >= content.length) return { delaySeconds, exactSeconds };
  if (content[at] !== ";" && content[at] !== "," && !WHITESPACE.test(content[at]!)) return null;
  skipWhitespace();
  if (content[at] === ";" || content[at] === ",") at++;
  skipWhitespace();
  if (at >= content.length) return { delaySeconds, exactSeconds };
  let rest = content.slice(at);
  // An optional "url=", in any case, with whitespace around the "=".
  const prefix = /^url[\t\n\f\r ]*=[\t\n\f\r ]*/i.exec(rest);
  if (prefix) rest = rest.slice(prefix[0].length);
  const quote = rest[0] === '"' || rest[0] === "'" ? rest[0] : null;
  if (quote) {
    rest = rest.slice(1);
    const end = rest.indexOf(quote);
    if (end >= 0) rest = rest.slice(0, end);
  }
  // A URL that doesn't parse makes the browser ignore the whole refresh.
  const url = URL.parse(rest, baseUrl);
  return url ? { delaySeconds, exactSeconds, url } : null;
}

const withoutFragment = (url: URL) => {
  const copy = new URL(url.href);
  copy.hash = "";
  return copy.href;
};

/**
 * The refresh facts from the contents of the page's meta refresh elements, in document order. Of
 * those that parse, Chromium acts on the soonest, and on a tie on the last in document order: its
 * refresh scheduler keeps a refresh only until one that is as soon or sooner arrives. So a long
 * refresh before a short one can't hide the short one. The others count as ignored.
 */
export function refreshFacts(contents: string[], pageUrl: string, baseUrl: string): RefreshFacts {
  let acted: ParsedRefresh | undefined;
  for (const content of contents) {
    const parsed = parseRefresh(content, baseUrl);
    if (parsed && (!acted || parsed.exactSeconds <= acted.exactSeconds)) acted = parsed;
  }
  if (!acted) return { ignored: contents.length };
  const page = URL.parse(pageUrl);
  const reload = !acted.url || (page !== null && withoutFragment(acted.url) === withoutFragment(page));
  const meta: MetaRefreshFacts = {
    delaySeconds: acted.delaySeconds,
    kind: reload ? "reload" : "redirect",
    sameOrigin: reload || (page !== null && acted.url!.origin === page.origin && acted.url!.origin !== "null"),
  };
  return { meta, ignored: contents.length - 1 };
}
