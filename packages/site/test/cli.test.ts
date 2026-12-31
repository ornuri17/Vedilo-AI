import { describe, expect, it } from "vitest";
import { main, type Output } from "../src/cli.ts";
import { defaultRunId, type SiteRun, type SiteRunOptions } from "../src/index.ts";

type Coverage = SiteRun["results"]["coverage"];

function harness(coverage: Coverage = { pagesFound: 2, pagesTested: 1, templates: 1 }) {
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
      coverage,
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
    expect(calls).toEqual([{ url: "http://127.0.0.1:4100/", options: { out: "/tmp/site-run", maxPages: 20, runId: expect.stringMatching(/^site-/) } }]);
    expect(lines.out).toEqual(["Wrote /tmp/site-run/site-results.json: 1 of 2 pages tested, 1 template; 0 findings, 0 site findings, 0 test failures."]);
    expect(lines.err).toEqual([]);
  });

  it("names the default folder after the run id it passes on", async () => {
    const { output, calls, run } = harness();
    expect(await main(["http://127.0.0.1:4100/"], output, run)).toBe(0);
    const { out, runId } = calls[0]!.options;
    expect(runId).toMatch(/^site-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}$/);
    expect(out!.split(/[\\/]/).slice(-2)).toEqual(["runs", runId]);
  });

  it("exits 1 when pages were found and none tested, and 0 when some were or none were found", async () => {
    const cases: { coverage: Coverage; code: number; line: string }[] = [
      { coverage: { pagesFound: 8, pagesTested: 0, templates: 1 }, code: 1, line: "0 of 8 pages tested, 1 template" },
      { coverage: { pagesFound: 8, pagesTested: 1, templates: 1 }, code: 0, line: "1 of 8 pages tested, 1 template" },
      { coverage: { pagesFound: 8, pagesTested: 8, templates: 2 }, code: 0, line: "8 of 8 pages tested, 2 templates" },
      { coverage: { pagesFound: 0, pagesTested: 0, templates: 0 }, code: 0, line: "0 of 0 pages tested, 0 templates" },
    ];
    for (const { coverage, code, line } of cases) {
      const { lines, output, run } = harness(coverage);
      expect(await main(["http://127.0.0.1:4100/", "--out", "/tmp/site-run"], output, run)).toBe(code);
      expect(lines.out).toEqual([expect.stringContaining(`: ${line}; `)]);
      expect(lines.err).toEqual(code === 1 ? [`No page of the ${coverage.pagesFound} found was tested: their test failures say why.`] : []);
    }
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

describe("defaultRunId", () => {
  // Every second of a day, and days that fill each part with its most digits.
  const days = ["2026-12-31", "2027-01-01", "2099-11-28", "1999-09-09"];
  const times = days.flatMap((day) => Array.from({ length: 24 * 60 * 60 }, (_, second) => new Date(Date.parse(`${day}T00:00:00Z`) + second * 1000)));

  it("holds no run of six digits at any time of day, and sorts as the times do", () => {
    const ids = times.map((time) => defaultRunId(time));
    expect(ids.filter((id) => /\d{6}/.test(id))).toEqual([]);
    expect(ids.filter((id) => !/^site-[\d-]+$/.test(id))).toEqual([]);
    // One id per second, in the order of the times.
    expect(new Set(ids).size).toBe(ids.length);
    const inTimeOrder = times.map((time, n) => [time.getTime(), ids[n]!] as const).sort(([a], [b]) => a - b).map(([, id]) => id);
    expect(inTimeOrder).toEqual([...inTimeOrder].sort());
  });

  it("writes the UTC time to the second", () => {
    expect(defaultRunId(new Date("2026-12-31T14:30:05.123Z"))).toBe("site-2026-12-31-14-30-05");
  });
});
