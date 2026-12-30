// The meta refresh parser (decision #172) against the HTML standard's declarative refresh steps.

import { describe, expect, it } from "vitest";
import { parseRefresh, refreshFacts } from "../src/refresh.ts";

const BASE = "https://refresh.test/dir/page";
const parsed = (content: string) => {
  const result = parseRefresh(content, BASE);
  return result && { delaySeconds: result.delaySeconds, url: result.url?.href };
};

describe("parseRefresh", () => {
  it("reads the delay, with or without a URL", () => {
    expect(parsed("300")).toEqual({ delaySeconds: 300, url: undefined });
    expect(parsed("  5  ")).toEqual({ delaySeconds: 5, url: undefined });
    expect(parsed("0; url=/next")).toEqual({ delaySeconds: 0, url: "https://refresh.test/next" });
    expect(parsed("5,next")).toEqual({ delaySeconds: 5, url: "https://refresh.test/dir/next" });
    expect(parsed("5 URL = 'other.html'")).toEqual({ delaySeconds: 5, url: "https://refresh.test/dir/other.html" });
    expect(parsed('5;url="a b.html" trailing')).toEqual({ delaySeconds: 5, url: "https://refresh.test/dir/a%20b.html" });
    expect(parsed("72000;url=https://elsewhere.test/")).toEqual({ delaySeconds: 72000, url: "https://elsewhere.test/" });
  });

  it("keeps the whole seconds of a fraction, and takes a bare fraction as 0", () => {
    expect(parsed("2.9; url=/x")).toEqual({ delaySeconds: 2, url: "https://refresh.test/x" });
    expect(parsed(".5")).toEqual({ delaySeconds: 0, url: undefined });
  });

  it("returns null for what the browser ignores", () => {
    for (const content of ["", "soon", "-5", "5x; url=/next", "url=/next", "5; url=http://[bad"]) expect(parseRefresh(content, BASE), content).toBeNull();
  });
});

describe("refreshFacts", () => {
  it("tells a redirect from a reload, and the same origin from another, keeping no URL", () => {
    expect(refreshFacts(["300; url=/next?token=x"], BASE, BASE)).toEqual({ meta: { delaySeconds: 300, kind: "redirect", sameOrigin: true }, ignored: 0 });
    expect(refreshFacts(["30; url=https://elsewhere.test/"], BASE, BASE)).toEqual({ meta: { delaySeconds: 30, kind: "redirect", sameOrigin: false }, ignored: 0 });
    expect(refreshFacts(["600"], BASE, BASE).meta).toEqual({ delaySeconds: 600, kind: "reload", sameOrigin: true });
    expect(refreshFacts(["600; url=page#top"], `${BASE}#start`, BASE).meta).toEqual({ delaySeconds: 600, kind: "reload", sameOrigin: true });
    expect(refreshFacts(["600; url=page?again"], BASE, BASE).meta?.kind).toBe("redirect");
  });

  it("keeps the delay's fraction for comparing", () => {
    expect(parseRefresh("2.9; url=/x", BASE)?.exactSeconds).toBe(2.9);
    expect(parseRefresh(".5", BASE)?.exactSeconds).toBe(0.5);
    expect(parseRefresh("1.2.3", BASE)?.exactSeconds).toBe(1);
  });

  it("acts on the soonest one that parses, the last on a tie, and counts the others as ignored", () => {
    expect(refreshFacts(["later", "10", "20; url=/x"], BASE, BASE)).toEqual({ meta: { delaySeconds: 10, kind: "reload", sameOrigin: true }, ignored: 2 });
    // A long refresh before a short one doesn't hide it.
    expect(refreshFacts(["86400; url=https://elsewhere.test/", "1; url=/next"], BASE, BASE)).toEqual({ meta: { delaySeconds: 1, kind: "redirect", sameOrigin: true }, ignored: 1 });
    expect(refreshFacts(["1; url=/next", "5; url=https://elsewhere.test/"], BASE, BASE).meta).toEqual({ delaySeconds: 1, kind: "redirect", sameOrigin: true });
    expect(refreshFacts(["1; url=https://elsewhere.test/", "1; url=/next"], BASE, BASE).meta?.sameOrigin).toBe(true);
    expect(refreshFacts(["1; url=/next", "1; url=https://elsewhere.test/"], BASE, BASE).meta?.sameOrigin).toBe(false);
    // The fraction decides between delays with the same whole seconds.
    expect(refreshFacts(["1.2; url=/next", "1.5; url=https://elsewhere.test/"], BASE, BASE).meta?.sameOrigin).toBe(true);
    expect(refreshFacts(["later"], BASE, BASE)).toEqual({ ignored: 1 });
    expect(refreshFacts([], BASE, BASE)).toEqual({ ignored: 0 });
  });
});
