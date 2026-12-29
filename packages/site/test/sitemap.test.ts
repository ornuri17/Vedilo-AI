import { afterEach, describe, expect, it } from "vitest";
import { MAX_SITEMAP_BYTES, parseSitemap, readSitemaps } from "../src/index.ts";
import { serve, type TestServer } from "./server.ts";

const urlset = (locs: string[]) => `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${locs.map((loc) => `<url><loc>${loc}</loc></url>`).join("")}</urlset>`;
const index = (locs: string[]) => `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${locs.map((loc) => `<sitemap><loc>${loc}</loc></sitemap>`).join("")}</sitemapindex>`;

describe("parseSitemap", () => {
  it("reads the locs of a urlset and an index, decoding entities and CDATA", () => {
    expect(parseSitemap(urlset(["http://127.0.0.1/a?x=1&amp;y=2", " http://127.0.0.1/b "]))).toEqual({ kind: "urlset", locs: ["http://127.0.0.1/a?x=1&y=2", "http://127.0.0.1/b"] });
    expect(parseSitemap(index(["http://127.0.0.1/s1.xml"]))).toEqual({ kind: "index", locs: ["http://127.0.0.1/s1.xml"] });
    expect(parseSitemap("<urlset><url><loc><![CDATA[http://127.0.0.1/c&d]]></loc></url><url><loc>http://127.0.0.1/&#x65;&#102;</loc></url></urlset>").locs).toEqual(["http://127.0.0.1/c&d", "http://127.0.0.1/ef"]);
  });

  it("reads only the root's own loc, not an image's, and nothing in a comment", () => {
    const xml = `<sm:urlset xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
      <!-- <sm:url><sm:loc>http://127.0.0.1/commented</sm:loc></sm:url> -->
      <sm:url><sm:loc>http://127.0.0.1/page</sm:loc><image:image><image:loc>http://127.0.0.1/pic.png</image:loc></image:image></sm:url>
      <url><loc>http://127.0.0.1/unprefixed</loc></url>
    </sm:urlset>`;
    expect(parseSitemap(xml)).toEqual({ kind: "urlset", locs: ["http://127.0.0.1/page"] });
  });

  it("gives unknown for anything that is not a sitemap", () => {
    expect(parseSitemap("<html><body><loc>http://127.0.0.1/x</loc></body></html>")).toEqual({ kind: "unknown", locs: [] });
    expect(parseSitemap("")).toEqual({ kind: "unknown", locs: [] });
  });
});

describe("readSitemaps", () => {
  const servers: TestServer[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
  });
  const paths = (urls: URL[]) => urls.map((url) => url.pathname);

  it("reads /sitemap.xml, follows an index one level, drops other origins and never requests them", async () => {
    const other = await serve({ "/s.xml": urlset([]) });
    const site = await serve((origin) => ({
      "/sitemap.xml": index([`${origin}/pages.xml`, `${origin}/nested.xml`, `${other.origin}/s.xml`]),
      "/pages.xml": urlset([`${origin}/one`, `${origin}/two?ref=map#x`, `${origin}/one`, `${other.origin}/elsewhere`]),
      "/nested.xml": index([`${origin}/deeper.xml`]),
      "/deeper.xml": urlset([`${origin}/too-deep`]),
    }));
    servers.push(other, site);
    const read = await readSitemaps(site.origin);
    expect(paths(read.urls)).toEqual(["/one", "/two"]);
    expect(read.urls.every((url) => url.search === "" && url.hash === "")).toBe(true);
    expect(read.summary).toMatchObject({ files: 3, urls: 2, dropped: 1, truncated: false });
    expect(read.summary.skipped).toBe(2); // the other origin's sitemap and the index inside an index
    expect(site.paths()).not.toContain("/deeper.xml");
    expect(other.log).toEqual([]);
  });

  it("reads the sitemaps robots.txt names, and /sitemap.xml only when robots allows it", async () => {
    const site = await serve((origin) => ({
      "/maps/main.xml": urlset([`${origin}/named`]),
      "/sitemap.xml": urlset([`${origin}/guessed`]),
    }));
    servers.push(site);
    const read = await readSitemaps(site.origin, { named: [`${site.origin}/maps/main.xml`, "not a url"], allows: (path) => path !== "/sitemap.xml" });
    expect(paths(read.urls)).toEqual(["/named"]);
    expect(site.paths()).toEqual(["/maps/main.xml"]);
  });

  it("finds nothing, with nothing skipped, when no sitemap is published", async () => {
    const site = await serve({});
    servers.push(site);
    const read = await readSitemaps(site.origin);
    expect(read.urls).toEqual([]);
    expect(read.summary).toEqual({ files: 0, urls: 0, skipped: 0, dropped: 0, truncated: false });
  });

  it("cuts a file at the byte cap and says so", async () => {
    const locs = Array.from({ length: 9_000 }, (_, n) => `http://127.0.0.1:1/${"long-path-".repeat(25)}${n}`); // under the URL cap, over the byte cap
    const site = await serve((origin) => ({ "/sitemap.xml": urlset(locs.map((loc) => loc.replace("http://127.0.0.1:1", origin))) }));
    servers.push(site);
    expect(urlset(locs).length).toBeGreaterThan(MAX_SITEMAP_BYTES);
    const read = await readSitemaps(site.origin);
    expect(read.summary.truncated).toBe(true);
    expect(read.urls.length).toBeGreaterThan(0);
    expect(read.urls.length).toBeLessThan(locs.length);
  });
});
