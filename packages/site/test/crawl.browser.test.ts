import { chromium, type Browser } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { crawl, groupTemplates, MAX_PAGES, pageCap, type CrawlResult } from "../src/index.ts";
import { linksPage, serve, type Site, type TestServer } from "./server.ts";

let browser: Browser;
beforeAll(async () => (browser = await chromium.launch()));
afterAll(async () => browser?.close());

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});
async function site(pages: Site | ((origin: string) => Site)): Promise<TestServer> {
  const server = await serve(pages);
  servers.push(server);
  return server;
}

const ids = (result: CrawlResult, filter: (page: CrawlResult["pages"][number]) => boolean = () => true) => result.pages.filter(filter).map((page) => page.id);
const fetched = (result: CrawlResult) => ids(result, (page) => page.fetched);
/** The page paths the browser asked for: robots.txt and sitemaps are the crawl's own requests. */
const pageRequests = (server: TestServer) => server.paths().filter((path) => path !== "/robots.txt" && path !== "/sitemap.xml");

// Token-shaped values built from parts, so the literal never sits in the diff as one string.
const TOKEN = ["Zx9", "Qp4LmN7rT2vW8yB3cD6fH1jK5sA0gE"].join(""); // scrub:allow fake token for the test
const QUERY_TOKEN = ["abc", "DEF123ghi456JKL789mno012PQR345st"].join(""); // scrub:allow fake token for the test

describe("crawl", () => {
  it("never requests a link to another loopback origin, and records it as external with no URL", async () => {
    const other = await site({ "/": linksPage([]), "/x": linksPage([]) });
    const home = await site({ "/": linksPage(["/a", `${other.origin}/x`]), "/a": linksPage(["/"]) });
    const result = await crawl(`${home.origin}/`, { browser });
    expect(fetched(result)).toEqual(["/", "/a"]);
    expect(other.log).toEqual([]);
    expect(result.links["/"]!.map((link) => link.target)).toEqual([{ kind: "page", page: "/a" }, { kind: "external" }]);
    expect(JSON.stringify(result)).not.toContain(other.origin);
    expect(JSON.stringify(result)).not.toContain(`:${new URL(other.origin).port}`);
  });

  it("aborts a redirect to another origin and requests nothing there", async () => {
    const other = await site({ "/landing": linksPage([]) });
    const home = await site({
      "/": linksPage(["/away", "/old"]),
      "/away": { status: 302, headers: { location: `${other.origin}/landing` } },
      "/old": { status: 301, headers: { location: "/new" } },
      "/new": linksPage([]),
    });
    const result = await crawl(`${home.origin}/`, { browser });
    expect(other.log).toEqual([]);
    expect(fetched(result)).toEqual(["/", "/new"]);
    expect(result.skipped).toEqual([
      { page: "/away", reason: "redirect", to: { kind: "external" } },
      { page: "/old", reason: "redirect", to: { kind: "page", page: "/new" } },
    ]);
    expect(pageRequests(home).filter((path) => path === "/new")).toHaveLength(1);
  });

  it("stops at 100 pages: the 101st is never requested, and the rest are listed as cap", async () => {
    const pages: Site = { "/": linksPage(Array.from({ length: 149 }, (_, n) => `/p${n + 1}`)) };
    for (let n = 1; n < 150; n++) pages[`/p${n}`] = linksPage(["/"]);
    const home = await site(pages);

    const result = await crawl(`${home.origin}/`, { browser });
    expect(result.capped).toBe(true);
    expect(result.pages).toHaveLength(150);
    expect(fetched(result)).toHaveLength(100);
    expect(ids(result, (page) => page.notFetchedReason === "cap")).toEqual(Array.from({ length: 50 }, (_, n) => `/p${n + 100}`));
    const requested = pageRequests(home);
    expect(requested).toHaveLength(100);
    expect(requested).not.toContain("/p100"); // the 101st page in crawl order
    expect(requested).toContain("/p99");
  });

  it("fetches maxPages when a caller lowers the cap, and treats a higher cap as 100", async () => {
    const pages: Site = { "/": linksPage(Array.from({ length: 149 }, (_, n) => `/p${n + 1}`)) };
    for (let n = 1; n < 150; n++) pages[`/p${n}`] = linksPage([]);
    const home = await site(pages);
    const ten = await crawl(`${home.origin}/`, { browser, maxPages: 10 });
    expect(fetched(ten)).toEqual(["/", ...Array.from({ length: 9 }, (_, n) => `/p${n + 1}`)]);
    expect(ten.capped).toBe(true);
    const high = await crawl(`${home.origin}/`, { browser, maxPages: 500 });
    expect(fetched(high)).toHaveLength(MAX_PAGES);
    expect(pageCap(500)).toBe(100);
    expect(() => pageCap(0)).toThrow(RangeError);
  });

  it("says the cap didn't cut a crawl that found fewer pages", async () => {
    const home = await site({ "/": linksPage(["/a"]), "/a": linksPage([]) });
    const result = await crawl(`${home.origin}/`, { browser, maxPages: 2 });
    expect(result.capped).toBe(false);
    expect(ids(result, (page) => !page.fetched)).toEqual([]);
  });

  it("never requests a path robots.txt disallows, and lists it as robots", async () => {
    const home = await site({
      "/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /private\n" },
      "/": linksPage(["/private/report", "/public", "/private"]),
      "/public": linksPage(["/private/other"]),
      "/private": linksPage([]),
      "/private/report": linksPage([]),
      "/private/other": linksPage([]),
    });
    const result = await crawl(`${home.origin}/`, { browser });
    expect(result.robots).toBe("found");
    expect(result.pages).toEqual([
      { id: "/", fetched: true },
      { id: "/private/report", fetched: false, notFetchedReason: "robots" },
      { id: "/public", fetched: true },
      { id: "/private", fetched: false, notFetchedReason: "robots" },
      { id: "/private/other", fetched: false, notFetchedReason: "robots" },
    ]);
    expect(home.paths().filter((path) => path.startsWith("/private"))).toEqual([]);
    expect(home.paths()[0]).toBe("/robots.txt");
  });

  it("finds a page linked only from the sitemap, and drops a sitemap URL of another origin", async () => {
    const other = await site({ "/elsewhere": linksPage([]) });
    const home = await site((origin) => ({
      "/robots.txt": { type: "text/plain", body: `User-agent: *\nDisallow:\nSitemap: ${origin}/maps/index.xml\n` },
      "/maps/index.xml": { type: "application/xml", body: `<sitemapindex><sitemap><loc>${origin}/maps/pages.xml</loc></sitemap></sitemapindex>` },
      "/maps/pages.xml": { type: "application/xml", body: `<urlset><url><loc>${origin}/</loc></url><url><loc>${origin}/hidden</loc></url><url><loc>${other.origin}/elsewhere</loc></url></urlset>` },
      "/": linksPage(["/a"]),
      "/a": linksPage([]),
      "/hidden": linksPage(["/from-hidden"]),
      "/from-hidden": linksPage([]),
    }));
    const result = await crawl(`${home.origin}/`, { browser });
    expect(fetched(result)).toEqual(["/", "/a", "/hidden", "/from-hidden"]);
    expect(result.sitemap).toMatchObject({ files: 2, urls: 2, dropped: 1 });
    expect(other.log).toEqual([]);
  });

  it("lists a sitemap page the cap left out as cap", async () => {
    const home = await site((origin) => ({
      "/sitemap.xml": { type: "application/xml", body: `<urlset><url><loc>${origin}/only-in-map</loc></url></urlset>` },
      "/": linksPage(["/a"]),
      "/a": linksPage([]),
    }));
    const result = await crawl(`${home.origin}/`, { browser, maxPages: 2 });
    expect(result.pages).toEqual([
      { id: "/", fetched: true },
      { id: "/a", fetched: true },
      { id: "/only-in-map", fetched: false, notFetchedReason: "cap" },
    ]);
    expect(result.capped).toBe(true);
    expect(home.paths()).not.toContain("/only-in-map");
  });

  it("refuses a start URL that isn't loopback before any request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const newContext = vi.fn();
    const fake = { newContext } as unknown as Browser;
    try {
      for (const url of ["https://example.com/", "http://127.0.0.1.nip.io/", "http://10.0.0.1/", "file:///etc/hosts", "not a url"]) {
        await expect(crawl(url, { browser: fake })).rejects.toThrow(/loopback|parse/);
      }
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(newContext).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("crawls in the same order every time and fetches no page twice", async () => {
    const home = await site({
      "/": linksPage(["/b", "/a", "/b#part", "/c?x=1", "/a"]),
      "/a": linksPage(["/d", "/", "/c"]),
      "/b": linksPage(["/e", "/a"]),
      "/c": linksPage(["/c?y=2", "/d"]),
      "/d": linksPage([]),
      "/e": linksPage(["/d", "/b"]),
    });
    const first = await crawl(`${home.origin}/`, { browser });
    const firstRequests = pageRequests(home);
    home.log.length = 0;
    const second = await crawl(`${home.origin}/`, { browser });
    expect(fetched(first)).toEqual(["/", "/b", "/a", "/c", "/e", "/d"]);
    expect(second.pages).toEqual(first.pages);
    expect(firstRequests).toEqual(["/", "/b", "/a", "/c", "/e", "/d"]);
    expect(pageRequests(home)).toEqual(firstRequests);
    expect(home.log.some((entry) => entry.includes("?"))).toBe(false);
  });

  it("keeps no query or token in the result, and records an id that stands for more than one page", async () => {
    const home = await site({
      "/": linksPage([`/reset/${TOKEN}?code=${QUERY_TOKEN}`, "/orders/1234567", "/orders/7654321", `/search?q=${QUERY_TOKEN}`]),
      [`/reset/${TOKEN}`]: linksPage([]),
      "/orders/1234567": linksPage([]),
      "/orders/7654321": linksPage([]),
      "/search": linksPage([]),
    });
    const result = await crawl(`${home.origin}/?session=${QUERY_TOKEN}`, { browser });
    expect(fetched(result)).toEqual(["/", "/reset/[token]", "/orders/[code]", "/search"]);
    expect(result.ambiguous).toEqual(["/orders/[code]"]);
    expect(pageRequests(home)).toEqual(["/", `/reset/${TOKEN}`, "/orders/1234567", "/search"]);
    const text = JSON.stringify(result);
    for (const secret of [TOKEN, QUERY_TOKEN, "1234567", "7654321", "?", "session"]) expect(text).not.toContain(secret);
  });

  it("lists a page that isn't HTML or doesn't load as skipped, not as a page", async () => {
    const home = await site({
      "/": linksPage(["/file.pdf", "/gone", "/a"]),
      "/file.pdf": { type: "application/pdf", body: "%PDF-1.4" },
      "/gone": { status: 404, body: linksPage([], "Not found") },
      "/a": linksPage([]),
    });
    const result = await crawl(`${home.origin}/`, { browser });
    expect(fetched(result)).toEqual(["/", "/gone", "/a"]); // a 404 page is a page: it was fetched
    expect(result.skipped).toEqual([{ page: "/file.pdf", reason: "not-html" }]);
  });

  it("aborts a navigation the page starts itself", async () => {
    const home = await site({
      "/": `<!doctype html><html lang="en"><head><title>Home</title></head><body><a href="/a">A</a><script>location.href = "/elsewhere";</script></body></html>`,
      "/a": linksPage([]),
      "/elsewhere": linksPage([]),
    });
    const result = await crawl(`${home.origin}/`, { browser });
    expect(fetched(result)).toEqual(["/", "/a"]);
    expect(home.paths()).not.toContain("/elsewhere");
  });

  it("requests a page that reloads itself or changes its own query once, and never with a query", async () => {
    const script = (code: string, links: string[] = []) =>
      `<!doctype html><html lang="en"><head><title>Page</title></head><body><main>${links.map((href) => `<a href="${href}">Link</a>`).join("")}</main><script>${code}</script></body></html>`;
    const home = await site({
      "/": linksPage(["/reload", "/query", "/timer", "/replace"]),
      "/reload": script("location.reload();", ["/after-reload"]),
      "/query": script('location.search = "?t=1";', ["/after-query"]),
      "/timer": script('setTimeout(() => { location.search = "?t=" + Date.now(); }, 0);', ["/after-timer"]),
      "/replace": script('location.replace("/replace?lang=en");'),
      "/after-reload": linksPage([]),
      "/after-query": linksPage([]),
      "/after-timer": linksPage([]),
    });
    const result = await crawl(`${home.origin}/`, { browser });
    const order = ["/", "/reload", "/query", "/timer", "/replace", "/after-reload", "/after-query", "/after-timer"];
    expect(fetched(result)).toEqual(order);
    expect(pageRequests(home)).toEqual(order);
    expect(home.log.some((entry) => entry.includes("?"))).toBe(false);
  });

  it("requests no subresource on a path robots.txt disallows", async () => {
    const home = await site({
      "/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /private\nDisallow: /*?secret\n" },
      "/": `<!doctype html><html lang="en"><head><title>Home</title><link rel="stylesheet" href="/private/style.css"></head><body><main><a href="/private/x">X</a><img src="/private/x" alt="x"><img src="/pic?secret=1" alt="pic"><iframe src="/private/frame" title="frame"></iframe></main><script>fetch("/private/y").catch(() => {}); fetch("/open").catch(() => {});</script></body></html>`,
      "/private/x": linksPage([]),
      "/private/y": linksPage([]),
      "/private/frame": linksPage([]),
      "/private/style.css": { type: "text/css", body: "" },
      "/pic": { type: "image/png", body: "" },
      "/open": { type: "text/plain", body: "ok" },
    });
    const result = await crawl(`${home.origin}/`, { browser });
    expect(result.pages).toEqual([
      { id: "/", fetched: true },
      { id: "/private/x", fetched: false, notFetchedReason: "robots" },
    ]);
    expect(home.paths().filter((path) => path.startsWith("/private"))).toEqual([]);
    expect(home.log.some((entry) => entry.includes("secret"))).toBe(false);
    expect(home.paths()).toContain("/open"); // an allowed subresource still loads
  });
});

describe("crawl and templates", () => {
  /** An article page: a header menu, a title, sections and a footer. */
  const articlePage = (title: string, sections: string[]) =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><header><nav aria-label="Main"><a href="/">Home</a> <a href="/posts/one">One</a> <a href="/posts/two">Two</a> <a href="/posts/three">Three</a> <a href="/login">Sign in</a></nav></header><main><h1>${title}</h1>${sections
      .map((section) => `<h2>${section}</h2><p>${section} is about <a href="/posts/one">reading</a>.</p>`)
      .join("")}</main><footer><a href="/">Home</a></footer></body></html>`;
  /** A sign-in page: no menu, a form and no footer. */
  const signInPage = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in</title></head><body><main><h1>Sign in</h1><form aria-label="Sign in"><label>Email <input type="email"></label><label>Password <input type="password"></label><button>Sign in</button></form><p><a href="/">Back</a></p></main></body></html>`;

  it("groups 3 pages of one layout and 1 of another into 2 templates, each led by its first page in crawl order", async () => {
    // Pages of one layout with different text and section counts, and a sign-in page; the cap leaves
    // out the second sign-in page, which gets no template.
    const swapped = await site({
      "/": articlePage("Welcome to the garden", ["Seeds", "Water"]),
      "/posts/one": signInPage,
      "/posts/two": articlePage("Pruning roses", ["When"]),
      "/posts/three": articlePage("Composting", ["Bins", "Greens", "Browns", "Turning"]),
      "/login": signInPage,
    });
    const crawled = await crawl(`${swapped.origin}/`, { browser, maxPages: 4 });
    expect(fetched(crawled)).toEqual(["/", "/posts/one", "/posts/two", "/posts/three"]);
    expect(Object.keys(crawled.structures)).toEqual(fetched(crawled));
    const templates = groupTemplates(crawled.pages, crawled.structures);
    expect(templates).toEqual([
      { id: "t1", representative: "/" },
      { id: "t2", representative: "/posts/one" },
    ]);
    expect(crawled.pages).toEqual([
      { id: "/", fetched: true, template: "t1" },
      { id: "/posts/one", fetched: true, template: "t2" },
      { id: "/posts/two", fetched: true, template: "t1" },
      { id: "/posts/three", fetched: true, template: "t1" },
      { id: "/login", fetched: false, notFetchedReason: "cap" },
    ]);
    // Each page was requested once: the structure comes from the tree the links were read from.
    expect(pageRequests(swapped)).toEqual(["/", "/posts/one", "/posts/two", "/posts/three"]);
  });

  it("reads a page's structure from the browser's tree, with no text, name or URL in it", async () => {
    const home = await site({ "/": articlePage("Planting tomatoes", ["Soil", "Sun"]), "/login": signInPage });
    const result = await crawl(`${home.origin}/`, { browser, maxPages: 1 });
    expect(result.structures["/"]).toEqual({
      landmarks: ["banner", "banner/navigation", "main", "contentinfo"],
      headings: [
        { region: "main", level: 1 },
        { region: "main", level: 2 },
        { region: "main", level: 2 },
      ],
      controls: [
        ...Array.from({ length: 5 }, () => ({ region: "banner/navigation", role: "link" })),
        { region: "main", role: "link" },
        { region: "main", role: "link" },
        { region: "contentinfo", role: "link" },
      ],
    });
    const written = JSON.stringify(result.structures);
    for (const text of ["Planting", "tomatoes", "Soil", "Home", "Main", "posts", "/login", "127.0.0.1", "http"]) expect(written).not.toContain(text);
  });
});
