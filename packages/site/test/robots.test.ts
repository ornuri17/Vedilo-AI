import { afterEach, describe, expect, it } from "vitest";
import { allowedBy, fetchRobots, normalizePath, parseRobots } from "../src/index.ts";
import { serve, type TestServer } from "./server.ts";

const allows = (text: string, path: string, agent?: string) => allowedBy(parseRobots(text, agent).rules, path);

describe("parseRobots and allowedBy", () => {
  it("applies the * group's Disallow by prefix, and allows what no rule matches", () => {
    const text = "User-agent: *\nDisallow: /private\n";
    expect(allows(text, "/private")).toBe(false);
    expect(allows(text, "/private/a")).toBe(false);
    expect(allows(text, "/privately")).toBe(false);
    expect(allows(text, "/public")).toBe(true);
    expect(allows(text, "/")).toBe(true);
  });

  it("uses only the crawler's own groups when one names it, matched without case and by product token", () => {
    const text = "User-agent: *\nDisallow: /\n\nUser-agent: ally-ai/2.0\nDisallow: /mine\n";
    expect(allows(text, "/anything")).toBe(true);
    expect(allows(text, "/mine")).toBe(false);
    expect(allows(text, "/anything", "Other-Bot")).toBe(false);
  });

  it("combines every group that names the crawler, including a group that names several agents", () => {
    const text = "User-agent: Ally-AI\nDisallow: /a\n\nUser-agent: other\nUser-agent: ALLY-AI\nDisallow: /b\n\nUser-agent: other\nDisallow: /c\n";
    expect(allows(text, "/a")).toBe(false);
    expect(allows(text, "/b")).toBe(false);
    expect(allows(text, "/c")).toBe(true);
  });

  it("lets the longest rule win, and an allow win a tie", () => {
    const text = "User-agent: *\nDisallow: /docs\nAllow: /docs/public\nAllow: /same\nDisallow: /same\n";
    expect(allows(text, "/docs/secret")).toBe(false);
    expect(allows(text, "/docs/public/page")).toBe(true);
    expect(allows(text, "/same")).toBe(true);
  });

  it("reads * as any run and a final $ as the end", () => {
    const text = "User-agent: *\nDisallow: /*.pdf$\nDisallow: /tmp*/cache\n";
    expect(allows(text, "/files/a.pdf")).toBe(false);
    expect(allows(text, "/files/a.pdf/more")).toBe(true);
    expect(allows(text, "/tmp-1/cache/x")).toBe(false);
    expect(allows(text, "/tmp-1/other")).toBe(true);
  });

  it("ignores an empty Disallow, comments, rules before any group and unknown lines, and keeps Sitemap lines", () => {
    const text = "\uFEFFDisallow: /early\n# comment\nUser-agent: * # everyone\nCrawl-delay: 5\nDisallow:\nDisallow: /x\nSitemap: http://127.0.0.1:1/s.xml\n";
    const parsed = parseRobots(text);
    expect(allowedBy(parsed.rules, "/early")).toBe(true);
    expect(allowedBy(parsed.rules, "/")).toBe(true);
    expect(allowedBy(parsed.rules, "/x")).toBe(false);
    expect(parsed.sitemaps).toEqual(["http://127.0.0.1:1/s.xml"]);
  });

  it("compares rules and paths with percent-encoding normalised, and always allows /robots.txt", () => {
    const text = "User-agent: *\nDisallow: /caf%c3%a9\nDisallow: /%7Euser\nDisallow: /robots.txt\nDisallow: /über\n";
    expect(allows(text, "/caf%C3%A9/menu")).toBe(false);
    expect(allows(text, "/~user")).toBe(false);
    expect(allows(text, new URL("http://127.0.0.1/über/x").pathname)).toBe(false);
    expect(allows(text, "/robots.txt")).toBe(true);
    expect(normalizePath("/a%2fb%7e c")).toBe("/a%2Fb~%20c");
  });
});

describe("fetchRobots", () => {
  const servers: TestServer[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
  });

  it("reads the file: rules and sitemaps", async () => {
    const site = await serve({ "/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /no\nSitemap: /map.xml\n" } });
    servers.push(site);
    const robots = await fetchRobots(site.origin);
    expect(robots.source).toBe("found");
    expect(robots.allows("/no/x")).toBe(false);
    expect(robots.allows("/yes")).toBe(true);
    expect(robots.sitemaps).toEqual(["/map.xml"]);
  });

  it("allows everything when there is no file, and nothing when it can't be read", async () => {
    const none = await serve({});
    const broken = await serve({ "/robots.txt": { status: 503, body: "busy" } });
    servers.push(none, broken);
    const missing = await fetchRobots(none.origin);
    expect(missing.source).toBe("none");
    expect(missing.allows("/anything")).toBe(true);
    const unreachable = await fetchRobots(broken.origin);
    expect(unreachable.source).toBe("unreachable");
    expect(unreachable.allows("/")).toBe(false);
  });

  it("follows a same-origin redirect, never one to another origin", async () => {
    const other = await serve({ "/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow:\n" } });
    const site = await serve({
      "/robots.txt": { status: 301, headers: { location: "/real-robots.txt" } },
      "/real-robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /moved\n" },
    });
    const away = await serve({ "/robots.txt": { status: 302, headers: { location: `${other.origin}/robots.txt` } } });
    servers.push(other, site, away);
    expect((await fetchRobots(site.origin)).allows("/moved")).toBe(false);
    const offOrigin = await fetchRobots(away.origin);
    expect(offOrigin.source).toBe("unreachable");
    expect(other.log).toEqual([]);
  });
});
