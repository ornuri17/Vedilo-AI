// robots.txt for the crawl (decision 0043, point 3), read as RFC 9309 says: the groups whose
// user-agent matches the crawler's token, or the `*` groups when none does; the longest matching
// rule wins and an allow wins a tie; `*` matches any run of characters and a final `$` the end.
// A missing file (4xx) allows everything. A file that can't be read (5xx, no answer, a redirect off
// the origin) disallows everything, as the RFC requires for an unreachable file. `Sitemap:` lines
// are kept for sitemap.ts.

import { CRAWLER_AGENT, fetchCapped } from "./fetch.ts";

/** RFC 9309 asks a crawler to parse at least 500 KiB; anything after it is ignored. */
export const MAX_ROBOTS_BYTES = 500 * 1024;

/** found: the file was read. none: there is no file (4xx), so all is allowed. unreachable: it couldn't be read, so nothing is. */
export type RobotsSource = "found" | "none" | "unreachable";

export interface Robots {
  source: RobotsSource;
  /** True when the crawler may request this path: a URL's pathname and query (its `search`), as the URL parser writes them. */
  allows(path: string): boolean;
  /** The `Sitemap:` URLs, as written; sitemap.ts keeps those of the site's origin. */
  sitemaps: string[];
}

interface RobotsRule {
  allow: boolean;
  /** The pattern's length in octets, which decides between two matching rules. */
  length: number;
  pattern: RegExp;
}

export interface ParsedRobots {
  rules: RobotsRule[];
  sitemaps: string[];
}

/** Parses a robots.txt for the given user-agent token: only the rules of the groups that apply to it. */
export function parseRobots(text: string, agent: string = CRAWLER_AGENT): ParsedRobots {
  const token = agent.toLowerCase();
  const sitemaps: string[] = [];
  const own: RobotsRule[] = [];
  const star: RobotsRule[] = [];
  let ownGroupFound = false;

  // The group being read: which agents it names, and whether a rule has ended its user-agent lines.
  let names: string[] = [];
  let inRules = false;
  let target: RobotsRule[] | undefined;
  const startGroup = () => {
    const mine = names.some((name) => productToken(name) === token);
    if (mine) ownGroupFound = true;
    target = mine ? own : names.includes("*") ? star : undefined;
  };

  for (const rawLine of text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "sitemap") {
      if (value) sitemaps.push(value);
      continue;
    }
    if (key === "user-agent") {
      if (inRules) {
        names = [];
        inRules = false;
      }
      names.push(value.toLowerCase());
      startGroup();
      continue;
    }
    if (key !== "allow" && key !== "disallow") continue;
    inRules = true;
    if (!target || value === "") continue; // a rule outside any group, or an empty one, says nothing
    const pattern = normalizePath(value);
    target.push({ allow: key === "allow", length: Buffer.byteLength(pattern), pattern: patternRegExp(pattern) });
  }
  // A crawler obeys its own groups when there are any, otherwise the `*` groups (RFC 9309, 2.2.1).
  return { rules: ownGroupFound ? own : star, sitemaps };
}

/** The product token at the start of a user-agent value: "ally-ai/1.0" names "ally-ai". */
function productToken(name: string): string {
  return /^[a-z_-]+/.exec(name)?.[0] ?? name;
}

/** True when the rules allow the path: the longest matching rule decides, an allow wins a tie. */
export function allowedBy(rules: RobotsRule[], path: string): boolean {
  if (path === "/robots.txt") return true;
  const subject = normalizePath(path);
  let best: RobotsRule | undefined;
  for (const rule of rules) {
    if (!rule.pattern.test(subject)) continue;
    if (!best || rule.length > best.length || (rule.length === best.length && rule.allow)) best = rule;
  }
  return best?.allow ?? true;
}

/**
 * A path in the one form rules and URLs are compared in: characters outside ASCII and spaces
 * percent-encoded as UTF-8, hex digits upper case, and an encoded unreserved character decoded.
 */
export function normalizePath(path: string): string {
  const encoded = path.replace(/[^\x21-\x7e]/gu, (char) => {
    try {
      return encodeURIComponent(char);
    } catch {
      return "%EF%BF%BD"; // a lone surrogate: the replacement character, as a browser writes it
    }
  });
  return encoded.replace(/%([0-9a-fA-F]{2})/g, (_, hex: string) => {
    const char = String.fromCharCode(Number.parseInt(hex, 16));
    return /[A-Za-z0-9\-._~]/.test(char) ? char : `%${hex.toUpperCase()}`;
  });
}

function patternRegExp(pattern: string): RegExp {
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const source = body
    .split("*")
    .map((piece) => piece.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}${anchored ? "$" : ""}`);
}

export interface RobotsFetchOptions {
  agent?: string;
  timeoutMs?: number;
}

/** Fetches and reads the origin's robots.txt. Never requests anything off the origin. */
export async function fetchRobots(origin: string, options: RobotsFetchOptions = {}): Promise<Robots> {
  const outcome = await fetchCapped(new URL("/robots.txt", origin), { maxBytes: MAX_ROBOTS_BYTES, ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) });
  if (outcome.kind === "failed" || outcome.status >= 500) return { source: "unreachable", allows: () => false, sitemaps: [] };
  if (outcome.status >= 400) return { source: "none", allows: () => true, sitemaps: [] };
  if (outcome.status < 200 || outcome.status >= 300) return { source: "unreachable", allows: () => false, sitemaps: [] };
  const parsed = parseRobots(outcome.body.toString("utf8"), options.agent);
  return { source: "found", allows: (path) => allowedBy(parsed.rules, path), sitemaps: parsed.sitemaps };
}
