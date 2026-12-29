// Sitemaps for the crawl (decision 0043, point 3): the ones named by `Sitemap:` lines in robots.txt,
// and /sitemap.xml. Parsed in code, with no XML library: only the <loc> of the root's own namespace
// prefix is read, so an <image:loc> is not a page. A sitemap index is followed one level; an index
// named by an index is not read. Every file is cut at a byte cap and the URLs at a count cap. URLs of
// another origin are dropped and never requested, and so are sitemaps of another origin.

import { fetchCapped } from "./fetch.ts";

/** Each sitemap file is read up to this many bytes. */
export const MAX_SITEMAP_BYTES = 2 * 1024 * 1024;
/** At most this many sitemap files are read, indexes included. */
export const MAX_SITEMAP_FILES = 20;
/** At most this many page URLs are kept from all the sitemaps together. */
export const MAX_SITEMAP_URLS = 10_000;

export interface ParsedSitemap {
  kind: "urlset" | "index" | "unknown";
  /** The <loc> values in document order, entities decoded, trimmed. */
  locs: string[];
}

/** Parses a sitemap or a sitemap index. Anything that is neither gives `unknown` with no locs. */
export function parseSitemap(xml: string): ParsedSitemap {
  const text = xml.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const root = /<(?:([A-Za-z_][\w.-]*):)?(urlset|sitemapindex)[\s>/]/.exec(text);
  if (!root) return { kind: "unknown", locs: [] };
  const prefix = root[1] ? `${escapeRegExp(root[1])}:` : "";
  const loc = new RegExp(`<${prefix}loc(?:\\s[^>]*)?>([\\s\\S]*?)</${prefix}loc\\s*>`, "g");
  const locs: string[] = [];
  for (const match of text.slice(root.index).matchAll(loc)) {
    const value = decodeXml(unwrapCdata(match[1]!)).trim();
    if (value) locs.push(value);
  }
  return { kind: root[2] === "urlset" ? "urlset" : "index", locs };
}

function unwrapCdata(text: string): string {
  return text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (whole, entity: string) => {
    if (entity.startsWith("#")) {
      const code = entity[1] === "x" ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[entity] ?? whole;
  });
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface SitemapSummary {
  /** Sitemap files read, indexes included. */
  files: number;
  /** Same-origin page URLs kept. */
  urls: number;
  /** Named sitemaps not read: another origin, disallowed, gzip, an index inside an index, over the file cap, or no answer. */
  skipped: number;
  /** URLs of another origin, dropped. */
  dropped: number;
  /** True when a file was cut at the byte cap or the URLs at the count cap. */
  truncated: boolean;
}

export interface SitemapRead {
  /** Same-origin page URLs, in the order the sitemaps list them, each once. */
  urls: URL[];
  summary: SitemapSummary;
}

export interface SitemapOptions {
  /** The `Sitemap:` lines of robots.txt, as written. */
  named?: string[];
  /** robots.txt: asked for /sitemap.xml (a guess, not a sitemap the site named) and for every redirect hop. */
  allows?: (path: string) => boolean;
  timeoutMs?: number;
}

/** Reads the site's sitemaps and returns their same-origin page URLs. Never requests anything off the origin. */
export async function readSitemaps(origin: string, options: SitemapOptions = {}): Promise<SitemapRead> {
  const allows = options.allows ?? (() => true);
  const summary: SitemapSummary = { files: 0, urls: 0, skipped: 0, dropped: 0, truncated: false };
  const urls: URL[] = [];
  const seenUrls = new Set<string>();
  const seenFiles = new Set<string>();

  // The sitemaps named in robots.txt are the site's own invitation; /sitemap.xml is only a guess,
  // so it is read only when robots.txt allows it.
  const top: URL[] = [];
  for (const raw of options.named ?? []) {
    const url = sameOrigin(raw, origin);
    if (url) top.push(url);
    else summary.skipped++;
  }
  const guess = new URL("/sitemap.xml", origin);
  if (!top.some((url) => url.href === guess.href) && allows(guess.pathname)) top.push(guess);

  const read = async (url: URL): Promise<ParsedSitemap | undefined> => {
    if (seenFiles.has(url.href)) return undefined;
    seenFiles.add(url.href);
    if (summary.files >= MAX_SITEMAP_FILES) {
      summary.skipped++;
      return undefined;
    }
    const outcome = await fetchCapped(url, { maxBytes: MAX_SITEMAP_BYTES, allows, ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) });
    if (outcome.kind === "failed" || outcome.status < 200 || outcome.status >= 300) {
      // A missing /sitemap.xml that nobody named is not a skipped sitemap: there is none.
      if (url.href !== guess.href || outcome.kind === "failed") summary.skipped++;
      return undefined;
    }
    if (outcome.body[0] === 0x1f && outcome.body[1] === 0x8b) {
      summary.skipped++; // gzip, which the crawl doesn't unpack
      return undefined;
    }
    summary.files++;
    if (outcome.truncated) summary.truncated = true;
    return parseSitemap(outcome.body.toString("utf8"));
  };

  const keep = (locs: string[]) => {
    for (const loc of locs) {
      const url = sameOrigin(loc, origin);
      if (!url) {
        summary.dropped++;
        continue;
      }
      url.hash = "";
      url.search = "";
      if (seenUrls.has(url.href)) continue;
      if (urls.length >= MAX_SITEMAP_URLS) {
        summary.truncated = true;
        return;
      }
      seenUrls.add(url.href);
      urls.push(url);
    }
  };

  for (const url of top) {
    const parsed = await read(url);
    if (!parsed) continue;
    if (parsed.kind === "urlset") {
      keep(parsed.locs);
      continue;
    }
    if (parsed.kind !== "index") continue;
    for (const loc of parsed.locs) {
      const child = sameOrigin(loc, origin);
      if (!child) {
        summary.skipped++;
        continue;
      }
      const nested = await read(child);
      if (nested?.kind === "urlset") keep(nested.locs);
      else if (nested?.kind === "index") summary.skipped++; // an index inside an index: one level only
    }
  }
  summary.urls = urls.length;
  return { urls, summary };
}

/** The URL when it parses, is http(s) and is of the origin; undefined otherwise. */
function sameOrigin(raw: string, origin: string): URL | undefined {
  try {
    const url = new URL(raw);
    if ((url.protocol === "http:" || url.protocol === "https:") && url.origin === origin) return url;
  } catch {
    // not a URL: dropped
  }
  return undefined;
}
