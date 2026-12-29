// Link facts for site coverage (decision 0043). The snapshot hides every link target (snapshot.ts
// keeps an href only when it is a fragment, and writes "[url]" otherwise), so a crawl and the 3.2.x
// comparisons read targets here, apart from the tree:
//
//   - a same-origin link is a page id: its path, with the query and fragment dropped, scrubbed;
//   - an http(s) link to another origin is `external`, a mailto: link `mailto` and a tel: link `tel`,
//     with no URL or address kept;
//   - no href, an href that doesn't parse, or any other scheme (javascript:, data:, ftp:…) is `other`.
//
// Each link is keyed by its node's semantic key and placed in its landmark region. The href is read
// over CDP (DOM.describeNode), so no page script runs and no event is sent. A result holds only the
// classified, scrubbed target. The raw href leaves this file in one place, `readLinkHrefs`, for the
// site crawl to request the page a link names; it is never put in a result.

import type { CDPSession, Page } from "playwright";
import type { A11ySnapshot, LinkFact, LinkTarget } from "@ally-ai/shared";
import { cdpSession } from "./cdp.ts";
import { normalizeLabel } from "./keys.ts";
import { scrubText } from "./scrub.ts";
import type { CapturedTree } from "./snapshot.ts";

/** Roles that are landmarks. region and form only when named, as ARIA says. */
const LANDMARKS = new Set(["banner", "main", "contentinfo", "navigation", "complementary", "search"]);
const NAMED_LANDMARKS = new Set(["region", "form"]);
const NO_REGION = "document";

/** True for a landmark role: region and form only when the node has a name, as ARIA says. */
export function isLandmark(role: string, named: boolean): boolean {
  return LANDMARKS.has(role) || (NAMED_LANDMARKS.has(role) && named);
}

/**
 * The page id of a same-origin URL: its path, with no query or fragment. Each path part is scrubbed
 * as written and decoded, so a token or an email that is percent-encoded is caught too; a part that
 * holds one is replaced by the scrubbed text.
 */
export function pageIdFor(url: URL): string {
  const parts = url.pathname.split("/").map((part) => {
    const decoded = safeDecode(part);
    const scrubbed = scrubText(decoded);
    if (scrubbed === decoded && scrubText(part) === part) return part;
    return encodeURIComponent(scrubbed).replace(/%5B/g, "[").replace(/%5D/g, "]");
  });
  const path = parts.join("/");
  return path.startsWith("/") ? path : `/${path}`;
}

/** The markers scrubText writes in place of a token, an email or a code. */
const SCRUB_MARKER = /\[(?:token|email|code)\]/;

/**
 * True when a page id holds a scrub marker, so it may stand for many pages: two long slugs with a
 * digit both become `/blog/[token]`, and two order numbers both become `/orders/[code]`. Such an id
 * is ambiguous (decision 0043): the crawl must not merge pages on it without saying so, and the site
 * rules must not match links by it; there the result is `inconclusive`, never a finding. A path that
 * holds a bracketed marker as written counts too, which errs toward `inconclusive`.
 */
export function isScrubbedPageId(id: string): boolean {
  return SCRUB_MARKER.test(id);
}

function safeDecode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** An href resolved against `base`, as a link is followed; undefined when it doesn't parse. */
export function linkUrl(href: string, base: string): URL | undefined {
  try {
    return new URL(href.trim(), base);
  } catch {
    return undefined;
  }
}

/** Classifies an href, resolved against `base`, for a page of `origin`. Keeps no URL or address. */
export function linkTarget(href: string | null, base: string, origin: string): LinkTarget {
  const url = href === null ? undefined : linkUrl(href, base);
  if (!url) return { kind: "other" };
  if (url.protocol === "mailto:") return { kind: "mailto" };
  if (url.protocol === "tel:") return { kind: "tel" };
  if (url.protocol !== "http:" && url.protocol !== "https:") return { kind: "other" };
  if (url.origin !== origin) return { kind: "external" };
  return { kind: "page", page: pageIdFor(url) };
}

/** Each node's landmark region, as LinkFact.region describes it. `order` lists parents before children. */
export function regionsOf(snapshot: A11ySnapshot): Map<string, string> {
  const regions = new Map<string, string>();
  const seen = new Map<string, number>();
  for (const key of snapshot.order) {
    const node = snapshot.nodes[key]!;
    const parentRegion = node.parent !== undefined ? regions.get(node.parent) ?? NO_REGION : NO_REGION;
    const name = scrubText(normalizeLabel(node.name, false));
    const landmark = isLandmark(node.role, name !== "");
    if (!landmark) {
      regions.set(key, parentRegion);
      continue;
    }
    const segment = name ? `${node.role}[${name}]` : node.role;
    const path = parentRegion === NO_REGION ? segment : `${parentRegion}/${segment}`;
    const count = (seen.get(path) ?? 0) + 1;
    seen.set(path, count);
    regions.set(key, count === 1 ? path : `${path}#${count}`);
  }
  return regions;
}

/** The node's href attribute (or xlink:href, on SVG), read over CDP; null when it has none or is gone. */
async function hrefOf(cdp: CDPSession, backendNodeId: number | undefined): Promise<string | null> {
  if (backendNodeId === undefined) return null;
  try {
    const { node } = await cdp.send("DOM.describeNode", { backendNodeId });
    const attributes = node.attributes ?? [];
    for (let index = 0; index + 1 < attributes.length; index += 2) {
      if (attributes[index] === "href" || attributes[index] === "xlink:href") return attributes[index + 1]!;
    }
    return null;
  } catch {
    return null; // the node went away between the tree read and now
  }
}

/** The document's base URL (it follows a <base href>), or the page's URL when CDP doesn't give one. */
async function baseOf(cdp: CDPSession, tree: CapturedTree, page: Page): Promise<string> {
  const rootId = tree.backendIdForKey.get(tree.snapshot.rootKey);
  if (rootId !== undefined) {
    const described = await cdp.send("DOM.describeNode", { backendNodeId: rootId }).catch(() => undefined);
    const baseURL = described?.node.baseURL;
    if (baseURL) return baseURL;
  }
  return page.url();
}

/**
 * The raw hrefs of a page's links, by link key, and the document's base URL. Internal to the site
 * crawl, which needs a link's own path to request it (a scrubbed page id is not one): keep it in
 * memory and off every result. `linkFacts` classifies the same read, so the crawl follows exactly
 * the target it records.
 */
export interface LinkHrefs {
  base: string;
  /** Each link's href, or null when it has none, keyed by link key, in document order. */
  hrefs: Map<string, string | null>;
}

/** Reads the href of every link of the captured tree over CDP. See `LinkHrefs`: never put it in a result. */
export async function readLinkHrefs(page: Page, tree: CapturedTree): Promise<LinkHrefs> {
  const { snapshot } = tree;
  const keys = snapshot.order.filter((key) => snapshot.nodes[key]!.role === "link");
  if (keys.length === 0) return { base: page.url(), hrefs: new Map() };
  const cdp = await cdpSession(page);
  const base = await baseOf(cdp, tree, page);
  const hrefs = await Promise.all(keys.map((key) => hrefOf(cdp, tree.backendIdForKey.get(key))));
  return { base, hrefs: new Map(keys.map((key, index) => [key, hrefs[index]!])) };
}

/** The link facts of a tree, classified from its hrefs (`readLinkHrefs`) for a page of `origin`. */
export function linkFacts(tree: CapturedTree, links: LinkHrefs, origin: string): LinkFact[] {
  const { snapshot } = tree;
  const regions = regionsOf(snapshot);
  const positions = new Map<string, number>();
  return [...links.hrefs].map(([key, href]) => {
    const region = regions.get(key) ?? NO_REGION;
    const position = positions.get(region) ?? 0;
    positions.set(region, position + 1);
    return {
      key,
      name: scrubText(normalizeLabel(snapshot.nodes[key]!.name, false)),
      region,
      position,
      target: linkTarget(href, links.base, origin),
    };
  });
}

export interface ReadLinksOptions {
  /** The site's origin, or any URL of it (`https://site.test/` too). Defaults to the page's own origin. */
  origin?: string;
}

/**
 * Reads every link of the captured tree, in document order: its semantic key, its scrubbed name, its
 * landmark region and place there, and its classified, scrubbed target. Read-only: it sends no event,
 * moves no focus and runs no page script.
 */
export async function readLinks(page: Page, tree: CapturedTree, options: ReadLinksOptions = {}): Promise<LinkFact[]> {
  const links = await readLinkHrefs(page, tree);
  if (links.hrefs.size === 0) return [];
  return linkFacts(tree, links, new URL(options.origin ?? page.url()).origin);
}
