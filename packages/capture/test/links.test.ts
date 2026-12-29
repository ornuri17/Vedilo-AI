import { describe, expect, it } from "vitest";
import { isScrubbedPageId, linkTarget, pageIdFor } from "../src/index.ts";

const BASE = "https://site.test/docs/start";
const ORIGIN = "https://site.test";
// Token-shaped values built from parts, so the literal never sits in the diff as one string.
const JWT = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjMifQ", "c2lnbmF0dXJl"].join("."); // scrub:allow fake token for the test
const OPAQUE = ["k7Rq2", "Vn8Lp3Xw9Zc4Hb6Jm1Ty5Gd0FsQ8"].join(""); // scrub:allow fake token for the test

describe("linkTarget", () => {
  it("gives a same-origin link its path, resolved against the base, with no query or fragment", () => {
    expect(linkTarget("guide?x=1#part", BASE, ORIGIN)).toEqual({ kind: "page", page: "/docs/guide" });
    expect(linkTarget("../about", BASE, ORIGIN)).toEqual({ kind: "page", page: "/about" });
    expect(linkTarget("%2e%2e/about", BASE, ORIGIN)).toEqual({ kind: "page", page: "/about" });
    expect(linkTarget("https://site.test", BASE, ORIGIN)).toEqual({ kind: "page", page: "/" });
    expect(linkTarget("", BASE, ORIGIN)).toEqual({ kind: "page", page: "/docs/start" });
    expect(linkTarget("  /padded  ", BASE, ORIGIN)).toEqual({ kind: "page", page: "/padded" });
  });

  it("treats another scheme, host or port as another origin", () => {
    expect(linkTarget("http://site.test/a", BASE, ORIGIN)).toEqual({ kind: "external" });
    expect(linkTarget("https://site.test:8443/a", BASE, ORIGIN)).toEqual({ kind: "external" });
    expect(linkTarget("https://sub.site.test/a", BASE, ORIGIN)).toEqual({ kind: "external" });
  });

  it("keeps only the kind for mailto, tel and every other scheme", () => {
    expect(linkTarget("mailto:a@b.test", BASE, ORIGIN)).toEqual({ kind: "mailto" });
    expect(linkTarget("MAILTO:a@b.test", BASE, ORIGIN)).toEqual({ kind: "mailto" });
    expect(linkTarget("tel:+15550100", BASE, ORIGIN)).toEqual({ kind: "tel" });
    for (const href of ["javascript:void 0", "data:text/html,x", "ftp://site.test/f", "sms:123", "http://[bad"]) {
      expect(linkTarget(href, BASE, ORIGIN)).toEqual({ kind: "other" });
    }
    expect(linkTarget(null, BASE, ORIGIN)).toEqual({ kind: "other" });
  });
});

describe("pageIdFor", () => {
  it("scrubs a token, an email and a code in a path part, written or percent-encoded", () => {
    expect(pageIdFor(new URL(`https://site.test/reset/${OPAQUE}`))).toBe("/reset/[token]");
    expect(pageIdFor(new URL(`https://site.test/t/${JWT}/done`))).toBe("/t/[token]/done");
    expect(pageIdFor(new URL("https://site.test/u/a%40b.test"))).toBe("/u/[email]");
    expect(pageIdFor(new URL("https://site.test/verify/482913"))).toBe("/verify/[code]");
  });

  it("leaves a plain path as the URL parser wrote it", () => {
    expect(pageIdFor(new URL("https://site.test/caf%C3%A9/a%20b/"))).toBe("/caf%C3%A9/a%20b/");
    expect(pageIdFor(new URL("https://site.test/2026/12/notes"))).toBe("/2026/12/notes");
    expect(pageIdFor(new URL("https://site.test/bad%E0%A4%A"))).toBe("/bad%E0%A4%A");
  });

  it("re-encodes a scrubbed part so the id never holds a query or fragment mark", () => {
    expect(pageIdFor(new URL("https://site.test/x%3F482913%23y"))).toBe("/x%3F[code]%23y");
  });
});

describe("isScrubbedPageId", () => {
  it("flags an id that holds a scrub marker, since two pages can share it", () => {
    const first = pageIdFor(new URL("https://site.test/blog/top-10-tips-for-accessible-forms-in-2026"));
    const second = pageIdFor(new URL("https://site.test/blog/how-we-cut-load-times-by-40-percent-today"));
    expect(first).toBe("/blog/[token]");
    expect(second).toBe(first);
    expect(isScrubbedPageId(first)).toBe(true);
    expect(isScrubbedPageId(pageIdFor(new URL("https://site.test/orders/482913")))).toBe(true);
    expect(isScrubbedPageId(pageIdFor(new URL("https://site.test/u/a%40b.test")))).toBe(true);
    expect(isScrubbedPageId(pageIdFor(new URL("https://site.test/x%3F482913%23y")))).toBe(true);
  });

  it("leaves an id with no marker unflagged", () => {
    for (const id of ["/", "/about", "/2026/12/notes", "/blog/short-post-2026", "/caf%C3%A9/a%20b/", "/docs/%5Btoken%5D"]) {
      expect(isScrubbedPageId(id)).toBe(false);
    }
  });
});
