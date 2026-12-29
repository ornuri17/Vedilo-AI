import { describe, expect, it } from "vitest";
import { main, type Output } from "../src/cli.ts";
import type { SiteRun, SiteRunOptions } from "../src/index.ts";

function harness() {
  const lines: { out: string[]; err: string[] } = { out: [], err: [] };
  const output: Output = { out: (line) => lines.out.push(line), err: (line) => lines.err.push(line) };
  const calls: { url: string; options: SiteRunOptions }[] = [];
  const run = async (url: string, options: SiteRunOptions): Promise<SiteRun> => {
    calls.push({ url, options });
    const results = {
      pages: [
        { id: "/", template: "t1", fetched: true, test: { plan: "any-view" as const, flows: [], rules: [], testFailures: [] } },
        { id: "/b", fetched: false, notFetchedReason: "cap" as const },
      ],
      templates: [{ id: "t1", representative: "/" }],
      findings: [],
      coverage: { pagesFound: 2, pagesTested: 1, templates: 1 },
      siteFindings: [],
    };
    return { results, file: `${options.out}/site-results.json`, crawl: {} as SiteRun["crawl"] };
  };
  return { lines, output, calls, run };
}

describe("npm run site", () => {
  it("refuses a URL that isn't loopback before the run starts", async () => {
    for (const url of ["https://example.com/", "http://10.0.0.1/", "file:///etc/passwd", "http://user:pw@127.0.0.1/", "not a url"]) {
      const { lines, output, calls, run } = harness();
      expect(await main([url], output, run)).toBe(2);
      expect(calls).toEqual([]);
      expect(lines.err.join("\n")).toMatch(/refusing/);
    }
  });

  it("refuses a missing URL, an extra argument and a bad page cap", async () => {
    for (const argv of [[], ["http://127.0.0.1:1/", "http://127.0.0.1:2/"], ["http://127.0.0.1:1/", "--max-pages", "0"], ["http://127.0.0.1:1/", "--max-pages", "ten"], ["http://127.0.0.1:1/", "--nope"]]) {
      const { output, calls, run } = harness();
      expect(await main(argv, output, run)).toBe(2);
      expect(calls).toEqual([]);
    }
  });

  it("runs a loopback site and prints the coverage line", async () => {
    const { lines, output, calls, run } = harness();
    expect(await main(["http://127.0.0.1:4100/", "--out", "/tmp/site-run", "--max-pages", "20"], output, run)).toBe(0);
    expect(calls).toEqual([{ url: "http://127.0.0.1:4100/", options: { out: "/tmp/site-run", maxPages: 20 } }]);
    expect(lines.out).toEqual(["Wrote /tmp/site-run/site-results.json: 1 of 2 pages tested, 1 template; 0 findings, 0 site findings, 0 test failures."]);
  });

  it("exits 2 with the reason when the run refuses", async () => {
    const { lines, output } = harness();
    const refuse = async (): Promise<SiteRun> => {
      throw new Error("runSite: /tmp already exists, and a run folder is never overwritten\nstack");
    };
    expect(await main(["http://127.0.0.1:4100/", "--out", "/tmp"], output, refuse)).toBe(2);
    expect(lines.err).toEqual(["runSite: /tmp already exists, and a run folder is never overwritten"]);
  });
});
