// The page list of a site (decision 0043, points 2 and 3): robots.txt first, then the sitemaps,
// then breadth-first from the start URL through the links of each page, one page at a time, within
// the start URL's exact origin, with Playwright and Chromium.
//
//   - A page is its same-origin path (`pageIdFor`): the query and fragment are dropped, so a page is
//     requested by its path alone, and each page is requested once.
//   - Every request the browser makes goes through `context.route`. One to another origin is aborted.
//     A navigation the crawl didn't start, or one to a path robots.txt disallows, is refused with a
//     204, so the page keeps its document. A browser follows a redirect without asking the route
//     again, so the route fetches each request itself with redirects off: a page's redirect becomes a
//     link the crawl may follow, and a subresource's redirect is aborted.
//   - Each page is opened in a new tab of one browser context, which is closed before the next page.
//   - A link to another origin is `external` (readLinks), never followed. The crawl reads each page
//     link's raw href over CDP, as readLinks does, only to request it; it never reaches the result.
//   - `maxPages` is 100 at most. The pages found beyond it are listed as not fetched, reason `cap`.
//   - A page id with a scrub marker can stand for several paths. The first path found is fetched; when
//     another path gives the same id, the id is listed in `ambiguous` (decision 0043).
//   - Only a loopback start URL is crawled (decision 0040, point 6).

import { chromium, type Browser, type BrowserContext, type CDPSession, type Page, type Route } from "playwright";
import { captureTree, linkTarget, pageIdFor, readLinks, type CapturedTree } from "@ally-ai/capture";
import type { LinkFact, LinkTarget, SitePage } from "@ally-ai/shared";
import { fetchRobots, type Robots, type RobotsSource } from "./robots.ts";
import { readSitemaps, type SitemapSummary } from "./sitemap.ts";

/** The most pages a crawl fetches; a caller may only lower it. */
export const MAX_PAGES = 100;
const DEFAULT_NAVIGATION_TIMEOUT_MS = 15_000;

export interface CrawlOptions {
  /** At most MAX_PAGES; a higher value is treated as MAX_PAGES. */
  maxPages?: number;
  /** A Chromium browser to crawl with. When absent, the crawl launches one and closes it. */
  browser?: Browser;
  /** The limit for each page's load and each request, in ms. */
  navigationTimeoutMs?: number;
}

/**
 * Why a page that was found is in neither the fetched nor the not-fetched pages (those reasons are only
 * cap and robots, decision 0043): it redirected, it isn't an HTML document, or it didn't load.
 */
export type SkipReason = "redirect" | "not-html" | "load-failed";

export interface SkippedPage {
  page: string;
  reason: SkipReason;
  /** On a redirect: where it went, as a link target, with no URL of another origin. */
  to?: LinkTarget;
}

export interface CrawlResult {
  /** The start URL's page id. */
  start: string;
  /** Every page found, in crawl order: fetched, or not fetched with the reason (cap or robots). */
  pages: SitePage[];
  /** Each fetched page's links, by page id, from readLinks. */
  links: Record<string, LinkFact[]>;
  /** True when the page cap left a found page not fetched. */
  capped: boolean;
  /** Page ids with a scrub marker that stood for more than one path; only the first path was fetched. */
  ambiguous: string[];
  /** Pages found that are not in `pages`, with the reason. */
  skipped: SkippedPage[];
  robots: RobotsSource;
  sitemap: SitemapSummary;
}

/** True for an http(s) URL on a loopback host: localhost, 127.x.x.x or [::1]. */
export function isLoopbackUrl(url: URL): boolean {
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname;
  return host === "localhost" || host === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(host);
}

/** The page cap for a caller's value: MAX_PAGES at most, and a whole number of at least 1. */
export function pageCap(maxPages: number | undefined): number {
  if (maxPages === undefined) return MAX_PAGES;
  if (Number.isNaN(maxPages)) throw new RangeError("maxPages must be a number");
  if (maxPages < 1) throw new RangeError("maxPages must be at least 1");
  return Math.min(Math.floor(maxPages), MAX_PAGES);
}

type Status = "queued" | "fetched" | "robots" | "cap" | "skipped";

interface Entry {
  id: string;
  /** The path the page is requested by. Kept in memory only: for a scrubbed id it is the raw path. */
  path: string;
  status: Status;
}

/** What the route saw of the crawl's own navigation. */
interface Navigation {
  /** The page opened for this navigation; a page opened for each, so an aborted load leaves nothing behind. */
  page: Page;
  path: string;
  outcome?: { kind: "redirect"; to: URL | undefined } | { kind: "not-html" };
}

/**
 * Lists a site's pages from a loopback start URL, in crawl order, with each fetched page's links.
 * Throws, before any request, for a start URL that isn't loopback or a `maxPages` below 1.
 */
export async function crawl(startUrl: string, options: CrawlOptions = {}): Promise<CrawlResult> {
  let start: URL;
  try {
    start = new URL(startUrl);
  } catch {
    throw new Error("crawl: the start URL doesn't parse");
  }
  if (!isLoopbackUrl(start)) throw new Error("crawl: only a loopback start URL (localhost, 127.x.x.x, [::1]) is crawled for now (decision 0040, point 6)");
  const maxPages = pageCap(options.maxPages);
  const timeout = options.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS;
  const origin = start.origin;

  const robots = await fetchRobots(origin, { timeoutMs: timeout });
  const sitemap = await readSitemaps(origin, { named: robots.sitemaps, allows: robots.allows, timeoutMs: timeout });

  const browser = options.browser ?? (await chromium.launch());
  try {
    return await crawlPages({ browser, origin, start, maxPages, timeout, robots, sitemapUrls: sitemap.urls, sitemap: sitemap.summary });
  } finally {
    if (!options.browser) await browser.close();
  }
}

interface CrawlSetup {
  browser: Browser;
  origin: string;
  start: URL;
  maxPages: number;
  timeout: number;
  robots: Robots;
  sitemapUrls: URL[];
  sitemap: SitemapSummary;
}

async function crawlPages(setup: CrawlSetup): Promise<CrawlResult> {
  const { origin, robots, maxPages, timeout } = setup;
  const entries = new Map<string, Entry>(); // in the order found, which is the crawl order
  const queue: Entry[] = [];
  const ambiguous = new Set<string>();
  const skipped: SkippedPage[] = [];
  const links: Record<string, LinkFact[]> = {};
  let capped = false;

  const found = (url: URL) => {
    const id = pageIdFor(url);
    const existing = entries.get(id);
    if (existing) {
      if (existing.path !== url.pathname) ambiguous.add(id);
      return;
    }
    const entry: Entry = { id, path: url.pathname, status: robots.allows(url.pathname) ? "queued" : "robots" };
    entries.set(id, entry);
    if (entry.status === "queued") queue.push(entry);
  };

  const context = await setup.browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
  try {
    let current: Navigation | undefined;
    await guard(context, { origin, robots, timeout, current: () => current });

    found(setup.start);
    let sitemapAdded = false;
    let requested = 0;
    for (;;) {
      if (queue.length === 0 && !sitemapAdded) {
        // A page found only in a sitemap comes after every page reached through links from the start.
        sitemapAdded = true;
        setup.sitemapUrls.forEach(found);
        continue;
      }
      const entry = queue.shift();
      if (!entry) break;
      if (requested >= maxPages) {
        entry.status = "cap";
        capped = true;
        continue;
      }
      requested++;
      const page = await context.newPage();
      page.setDefaultNavigationTimeout(timeout);
      current = { page, path: entry.path };
      const visit = await visitPage(`${origin}${entry.path}`, origin, current, timeout);
      current = undefined;
      // The visit's page, and any popup it opened (whose requests were refused), go before the next.
      await Promise.all(context.pages().map((open) => open.close().catch(() => undefined)));
      if (visit.kind === "skipped") {
        entry.status = "skipped";
        skipped.push({ page: entry.id, reason: visit.reason, ...(visit.reason === "redirect" ? { to: visit.to ? linkTarget(visit.to.href, origin, origin) : { kind: "other" } } : {}) });
        if (visit.to && visit.to.origin === origin) found(visit.to);
        continue;
      }
      entry.status = "fetched";
      links[entry.id] = visit.links;
      visit.next.forEach(found);
    }
  } finally {
    await context.close().catch(() => undefined);
  }

  const pages: SitePage[] = [];
  for (const entry of entries.values()) {
    if (entry.status === "fetched") pages.push({ id: entry.id, fetched: true });
    else if (entry.status === "cap" || entry.status === "robots") pages.push({ id: entry.id, fetched: false, notFetchedReason: entry.status });
  }
  return { start: pageIdFor(setup.start), pages, links, capped, ambiguous: [...ambiguous], skipped, robots: robots.source, sitemap: setup.sitemap };
}

interface GuardSetup {
  origin: string;
  robots: Robots;
  timeout: number;
  current: () => Navigation | undefined;
}

/** Routes every request of the context: see the file's head for what is aborted and why. */
async function guard(context: BrowserContext, setup: GuardSetup): Promise<void> {
  const { origin, robots } = setup;
  await context.routeWebSocket(/.*/, (socket) => {
    const url = parse(socket.url());
    if (url && url.host === new URL(origin).host) socket.connectToServer();
    else void socket.close().catch(() => undefined);
  });
  await context.route("**/*", async (route: Route) => {
    const request = route.request();
    const url = parse(request.url());
    if (!url || url.origin !== origin) return abort(route);
    const navigation = request.isNavigationRequest();
    let ours: Navigation | undefined;
    if (navigation) {
      // Only the crawl navigates a page's top frame; a frame may load a page robots.txt allows.
      const frame = request.frame();
      const current = setup.current();
      if (!current || frame.page() !== current.page || !robots.allows(url.pathname)) return refuse(route);
      if (frame === current.page.mainFrame()) {
        if (current.outcome || url.pathname !== current.path) return refuse(route);
        ours = current;
      }
    }
    let response;
    try {
      response = await route.fetch({ maxRedirects: 0, timeout: setup.timeout });
    } catch {
      return abort(route);
    }
    const status = response.status();
    const location = response.headers()["location"];
    if (status >= 300 && status < 400 && location !== undefined) {
      if (ours) ours.outcome = { kind: "redirect", to: parse(location, url) };
      return abort(route);
    }
    const type = response.headers()["content-type"];
    if (ours && type !== undefined && !/^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(type)) {
      ours.outcome = { kind: "not-html" };
      return abort(route);
    }
    return route.fulfill({ response }).catch(() => undefined);
  });
}

function abort(route: Route): Promise<void> {
  return route.abort("blockedbyclient").catch(() => undefined);
}

/**
 * Refuses a navigation with 204 No Content, which a browser answers by staying on the document it
 * has: an aborted navigation would replace it with an error page before its links are read.
 */
function refuse(route: Route): Promise<void> {
  return route.fulfill({ status: 204 }).catch(() => undefined);
}

function parse(raw: string, base?: URL): URL | undefined {
  try {
    return new URL(raw, base);
  } catch {
    return undefined;
  }
}

type Visit =
  | { kind: "fetched"; links: LinkFact[]; next: URL[] }
  | { kind: "skipped"; reason: SkipReason; to?: URL };

async function visitPage(url: string, origin: string, navigation: Navigation, timeout: number): Promise<Visit> {
  const { page } = navigation;
  let loaded = true;
  try {
    // Committed, then complete. Playwright's own wait for "load" never ends once the page has tried
    // a navigation of its own, even one the route refused, so the document's state is read instead.
    await page.goto(url, { waitUntil: "commit" });
    loaded = await documentComplete(page, timeout);
  } catch {
    loaded = false;
  }
  const outcome = navigation.outcome;
  if (outcome?.kind === "redirect") return { kind: "skipped", reason: "redirect", ...(outcome.to ? { to: outcome.to } : {}) };
  if (outcome?.kind === "not-html") return { kind: "skipped", reason: "not-html" };
  if (!loaded) return { kind: "skipped", reason: "load-failed" };
  try {
    const tree = await captureTree(page);
    const facts = await readLinks(page, tree, { origin });
    return { kind: "fetched", links: facts, next: await pageLinkUrls(page, tree, facts, origin) };
  } catch {
    return { kind: "skipped", reason: "load-failed" };
  }
}

/**
 * The URLs of the page's same-origin links, in document order, to request them. readLinks keeps no
 * raw href, and a scrubbed page id is not a path the site has, so each href is read again over CDP,
 * as readLinks reads it (DOM.describeNode, no page script). The URLs stay in the crawl's memory.
 */
async function pageLinkUrls(page: Page, tree: CapturedTree, facts: LinkFact[], origin: string): Promise<URL[]> {
  const pageLinks = facts.filter((fact) => fact.target.kind === "page");
  if (pageLinks.length === 0) return [];
  const cdp = await page.context().newCDPSession(page);
  try {
    const base = (await baseUrl(cdp, tree)) ?? page.url();
    const urls: URL[] = [];
    for (const fact of pageLinks) {
      const href = await hrefOf(cdp, tree.backendIdForKey.get(fact.key));
      const url = href === null ? undefined : parse(href.trim(), parse(base));
      if (url && url.origin === origin) urls.push(url);
    }
    return urls;
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

const POLL_MS = 50;

/**
 * Waits until the top document's readyState is "complete", read in an isolated world over CDP so no
 * page script can change what is read. False when the time runs out first.
 */
async function documentComplete(page: Page, timeout: number): Promise<boolean> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { frameTree } = await cdp.send("Page.getFrameTree");
    const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "ally-site-crawl" });
    const deadline = Date.now() + timeout;
    for (;;) {
      const { result } = await cdp.send("Runtime.evaluate", { expression: "document.readyState", contextId: executionContextId, returnByValue: true });
      if (result.value === "complete") return true;
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

async function baseUrl(cdp: CDPSession, tree: CapturedTree): Promise<string | undefined> {
  const rootId = tree.backendIdForKey.get(tree.snapshot.rootKey);
  if (rootId === undefined) return undefined;
  const described = await cdp.send("DOM.describeNode", { backendNodeId: rootId }).catch(() => undefined);
  return described?.node.baseURL || undefined;
}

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
