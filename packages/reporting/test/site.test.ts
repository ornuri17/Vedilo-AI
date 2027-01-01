import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { CriterionStatusRow } from "@vedilo/shared";
import {
  CLEAN_RESULT,
  InputError,
  NO_COVERAGE,
  PAGE_NOT_COMPLETED,
  SITE_FINDINGS_HEADING,
  SITE_FINDINGS_NOTE,
  SITE_PLAN_WORDS,
  TEST_FAILURES_HEADING,
  buildSiteReport,
  renderSiteHtml,
  siteReportSchema,
  type LedgerInput,
  type SiteReport,
} from "../src/index.ts";
import { T1_DEFECT_PAGES, expectStructure, repoLedger, repoRules, ruleLimitations, siteResults, tempDir, writeFile } from "./helpers.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const rules = repoRules();

/** The results as site-results.json holds them: through JSON, so no field is `undefined`. */
const results = (edit: (site: ReturnType<typeof siteResults>) => void = () => {}) => {
  const site = siteResults();
  edit(site);
  return JSON.parse(JSON.stringify(site)) as unknown;
};
/** The site report of the results, with the repo's criteria ledger unless `ledger` is null. */
const report = (input = results(), ledger: LedgerInput | null = repoLedger()) => buildSiteReport(input, { rules, ...(ledger ? { ledger } : {}) });
const findingsOf = (site: SiteReport) => site.templates.flatMap((template) => template.byCriterion.flatMap((group) => group.findings));
const text = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("findings by template, then by criterion", () => {
  it("gives a defect on 50 pages of one template and 1 of the other 2 groups, the 50 pages once each, no page twice", () => {
    const site = report();
    expect(site.templates.map((template) => template.id)).toEqual(["t1", "t2"]);
    const [t1, t2] = site.templates;
    expect(t1!.byCriterion.map((group) => group.criteria.map((c) => c.id))).toEqual([["4.1.2"]]);
    expect(t1!.byCriterion[0]!.findings).toHaveLength(1);
    expect(t1!.byCriterion[0]!.findings[0]!.pages).toEqual(T1_DEFECT_PAGES);
    expect(t1!.pages).toBe(51);
    expect(t2!.byCriterion[0]!.findings[0]!.pages).toEqual(["/about"]);
    const listed = findingsOf(site).flatMap((finding) => finding.pages);
    expect(listed).toHaveLength(51);
    expect(new Set(listed).size).toBe(51);
    expect(site.summary).toMatchObject({ confirmed: 2, suspected: 0, inconclusive: 0 });
  });

  it("renders each page of a finding once in the HTML", () => {
    const html = renderSiteHtml(report());
    const findings = html.slice(html.indexOf(`<h2 id="findings">`), html.indexOf(`<section aria-labelledby="site-findings">`));
    for (const page of T1_DEFECT_PAGES) expect(findings.split(`<li><code>${page}</code></li>`).length - 1).toBe(1);
    expect(html).toContain("Template t1: 51 pages, first page /");
    expect(html).toContain("Template t2: 1 page, first page /about");
    expect(html.match(/<article class="block"/g)).toHaveLength(4); // 2 findings, 1 site-level, 1 test failure
  });

  it("groups a finding of two criteria under both, apart from a finding of one", () => {
    const site = report(
      results((s) => {
        const extra = { ...s.findings[0]!, id: "site-t1-label", rule: { id: "rule.forms.label-present", version: 1 }, wcag: ["1.3.1", "3.3.2"], limitations: ruleLimitations("rule.forms.label-present"), pages: ["/p/3"] };
        s.findings.push(extra);
      }),
    );
    expect(site.templates[0]!.byCriterion.map((group) => group.criteria.map((c) => c.id).join("+"))).toEqual(["1.3.1+3.3.2", "4.1.2"]);
  });

  it("lists a finding that names no page apart, with a warning, instead of dropping it", () => {
    const site = report(results((s) => void delete (s.findings[1] as { pages?: string[] }).pages));
    expect(site.unplaced.map((finding) => finding.id)).toEqual(["site-t2-logo"]);
    expect(site.warnings).toEqual(["finding site-t2-logo names no page with a template, so it is listed apart"]);
    expect(renderSiteHtml(site)).toContain("Findings that name no page");
  });
});

describe("site-level findings", () => {
  it("are a separate group, suspected, with a person deciding", () => {
    const site = report();
    expect(site.siteFindings.map((group) => group.criteria.map((c) => c.id))).toEqual([["3.2.4"]]);
    const [finding] = site.siteFindings[0]!.findings;
    expect(finding).toMatchObject({ id: "site-324", verdict: "suspected_failure", template: null, pages: ["/", "/about"] });
    expect(findingsOf(site).map((f) => f.id)).not.toContain("site-324");
    expect(site.summary.siteSuspected).toBe(1);
    expect(site.stateMessage).toContain("1 site-level finding is suspected; a person decides.");
    const html = renderSiteHtml(site);
    expect(html).toContain(SITE_FINDINGS_HEADING);
    expect(html).toContain(SITE_FINDINGS_NOTE);
    expect(SITE_FINDINGS_HEADING).toMatch(/suspected, a person decides/);
  });

  it("are refused as confirmed by the schema", () => {
    const site = report();
    const forged = structuredClone(site);
    forged.siteFindings[0]!.findings[0]!.verdict = "confirmed_failure";
    expect(siteReportSchema.safeParse(forged).success).toBe(false);
  });
});

describe("what each page got", () => {
  it("shows the full plan, the view-only rules and a page with no completed flow", () => {
    const site = report();
    const row = (page: string) => site.pages.find((entry) => entry.page === page)!;
    expect(row("/")).toMatchObject({ plan: "discovery", representative: true, tested: true });
    expect(row("/p/1")).toMatchObject({ plan: "initial-state", representative: false, tested: true, rules: [{ id: "rule.forms.label-present", version: 1 }, { id: "rule.controls.accessible-name", version: 1 }, { id: "rule.controls.role-exposed", version: 1 }, { id: "rule.reading.meaningful-sequence", version: 1 }, { id: "rule.labels.descriptive", version: 1 }] });
    expect(row("/p/50")).toMatchObject({ tested: false, notTestedReason: "test-failure" });
    expect(row("/about")).toMatchObject({ plan: "any-view", noDiscoveryPlan: { kind: "reason", code: "no_match" } });
    expect(site.summary).toMatchObject({ pagesFullPlan: 2, pagesViewOnly: 50, pagesNotTested: 1, testFailures: 1 });

    const html = renderSiteHtml(site);
    const pageRow = (page: string) => html.match(new RegExp(`<tr><th scope="row"><code>${page.replace(/\//g, "\\/")}</code></th>.*?</tr>`))![0];
    expect(pageRow("/p/1")).toContain(SITE_PLAN_WORDS["initial-state"]);
    expect(pageRow("/")).toContain(SITE_PLAN_WORDS.discovery);
    expect(pageRow("/about")).toContain("Discovery&#39;s reason: no pattern entry matched the view");
    expect(pageRow("/p/50")).toContain("Not tested: every flow ended in a test failure");
  });

  it("never shows a test failure as a finding", () => {
    const site = report();
    expect(site.testFailures).toEqual([
      { flowId: "initial-state", stepId: "s0", reason: "environment_error", detail: "the page didn't settle in time", evidence: [{ found: true, kind: "trace_step", ref: "page-051/trace_step/initial-state-s0-trace.json" }], page: "/p/50" },
    ]);
    const all = [...findingsOf(site), ...site.unplaced, ...site.siteFindings.flatMap((group) => group.findings)];
    expect(all.flatMap((finding) => finding.pages)).not.toContain("/p/50");
    const html = renderSiteHtml(site);
    const failures = html.slice(html.indexOf(`<h2 id="test-failures">`), html.indexOf(`<section aria-labelledby="pages-covered">`));
    expect(failures).toContain(TEST_FAILURES_HEADING.replace(/'/g, "&#39;"));
    expect(failures).toContain("Environment error at initial-state, step s0");
    const findings = html.slice(html.indexOf(`<h2 id="findings">`), html.indexOf(`<section aria-labelledby="site-findings">`));
    expect(findings).not.toContain("/p/50");
    expect(findings).not.toContain("settle in time");
  });

  it("says why each page wasn't tested: parked, no plan, or both a test failure and parked", () => {
    const site = report(
      results((s) => {
        type Tested = { test: { plan: string; flows: { id: string; scenario: string; status: string }[]; rules: unknown[] } };
        const [a, b, c] = [s.pages[10], s.pages[11], s.pages[12]] as Tested[] as [Tested, Tested, Tested];
        a.test.flows = [{ id: "initial-state", scenario: "initial-state", status: "parked" }];
        b.test = { ...b.test, plan: "none", flows: [], rules: [] };
        c.test.flows = [{ id: "initial-state", scenario: "initial-state", status: "parked" }, { id: "initial-state-pointer-1", scenario: "initial-state", status: "test_failure" }];
        s.findings[0]!.pages = T1_DEFECT_PAGES.filter((page) => !["/p/10", "/p/11", "/p/12"].includes(page));
        s.coverage.pagesTested -= 3;
      }),
    );
    expect(site.pages.slice(10, 13).map((row) => row.notTestedReason)).toEqual(["parked", "no-plan", "test-failure-and-parked"]);
  });
});

describe("the coverage line and the pages left out", () => {
  it("says N of M pages tested, K templates from coverage, lists the pages not fetched with the reason, and says the cap cut the crawl", () => {
    const site = report();
    expect(site.coverage).toMatchObject({ pagesFound: 55, pagesTested: 51, templates: 2, line: "51 of 55 pages tested, 2 templates", capped: true });
    expect(site.coverage.notFetched).toEqual([{ page: "/p/51", reason: "cap" }, { page: "/p/52", reason: "cap" }, { page: "/private", reason: "robots" }]);
    expect(site.coverage.skipped).toEqual([{ page: "/old", reason: "redirect" }]);
    expect(site.coverage.ambiguous).toEqual(["/reset/[token]"]);
    expect(site.stateMessage).toMatch(/^51 of 55 pages tested, 2 templates\. /);
    expect(site.stateMessage).toContain("The page cap stopped the crawl: 2 pages found were not fetched.");

    const html = renderSiteHtml(site);
    expect(html).toContain("<title>Site accessibility report: 51 of 55 pages tested, 2 templates, 2 failures found</title>");
    expect(html).toContain("<tr><th scope=\"row\"><code>/p/51</code></th><td>The page cap was reached before it was fetched.</td></tr>");
    expect(html).toContain("<tr><th scope=\"row\"><code>/private</code></th><td>robots.txt disallows it.</td></tr>");
    expect(html).toContain("<tr><th scope=\"row\"><code>/old</code></th><td>It redirects to another address.</td></tr>");
    expect(html).toContain("<li><code>/reset/[token]</code></li>");
    expect(html).toContain("The page cap stopped the crawl: 2 pages found were not fetched, so this report doesn&#39;t cover them.");
  });

  it("says nothing of a cap when only robots.txt kept pages out", () => {
    const site = report(
      results((s) => {
        s.pages = s.pages.filter((page) => !("notFetchedReason" in page) || page.notFetchedReason !== "cap");
        s.coverage.pagesFound -= 2;
      }),
    );
    expect(site.coverage.capped).toBe(false);
    expect(site.stateMessage).not.toMatch(/cap/);
    expect(renderSiteHtml(site)).not.toMatch(/page cap stopped/);
  });

  it("never speaks of the site as a whole, and a clean result is never a pass", () => {
    const clean = report(results((s) => ((s.findings = []), (s.siteFindings = []))));
    expect(clean.state).toBe("no_failures");
    expect(clean.stateMessage).toMatch(/^51 of 55 pages tested, 2 templates\. No failures found in the pages tested\. This is not a pass: /);
    for (const site of [clean, report()]) {
      // The ledger rows hold the criteria list's own words (a person reason names "the site's owner"), so it is left out here.
      const html = renderSiteHtml(site);
      const words = text(html.slice(0, html.indexOf(`<section aria-labelledby="ledger">`)) + html.slice(html.indexOf(`<section aria-labelledby="warnings">`)));
      expect(words).not.toMatch(/the site|site passed|whole site|entire site/i);
      expect(words.replace(/(not|never) an? pass(es)?|not passes/gi, "")).not.toMatch(/\bpass/i);
    }
  });

  it("has no results when no page was tested", () => {
    const site = report(
      results((s) => {
        for (const page of s.pages) if ("test" in page && page.test) page.test.flows = page.test.flows.map((flow) => ({ ...flow, status: "test_failure" as const }));
        s.findings = [];
        s.siteFindings = [];
        s.coverage.pagesTested = 0;
      }),
    );
    expect(site.state).toBe("no_results");
    expect(site.summary.pagesNotTested).toBe(52);
  });
});

describe("the criteria ledger over the pages", () => {
  const status = (site: SiteReport, id: string) => site.ledger!.rows.find((row) => row.id === id)!;

  it("counts a criterion as tested when a tested page ran its rule, and never shows a pass", () => {
    const site = report();
    expect(status(site, "4.1.2")).toMatchObject({ status: "settled" });
    expect(status(site, "4.1.2").reason).toMatch(/found a failure/);
    expect(status(site, "1.3.2")).toMatchObject({ status: "settled", reason: CLEAN_RESULT });
    expect(site.ledger!.rows.map((row) => row.status)).not.toContain("pass");
  });

  it("shows a criterion no page tested as not tested", () => {
    // 2.4.3 has a rule but no page ran it; 2.1.1's rule ran only on "/", here a page that completed no flow.
    const site = report(
      results((s) => {
        const home = s.pages[0] as { test: { flows: { status: string }[] } };
        home.test.flows = home.test.flows.map((flow) => ({ ...flow, status: "test_failure" }));
        s.findings[0]!.pages = T1_DEFECT_PAGES.slice(1);
        s.siteFindings = [];
        s.coverage.pagesTested -= 1;
      }),
    );
    expect(status(site, "2.4.3")).toMatchObject({ status: "not tested in this run", reason: NO_COVERAGE });
    expect(status(site, "2.1.1")).toMatchObject({ status: "not tested in this run", reason: `Not tested in this run: ${PAGE_NOT_COMPLETED}.` });
    const html = renderSiteHtml(site);
    expect(html).toMatch(/<tr><th scope="row">2\.4\.3<\/th><td>Focus Order<\/td><td>A<\/td><td>Not tested in this run<\/td><td>Not tested<\/td>/);
  });

  it("never shows a pass for a criterion only the site checks covered", () => {
    // With the repo's list, 3.2.4 has no rule yet; with a list that calls it settled, still not tested.
    expect(status(report(), "3.2.4").status).toBe("not built yet");
    const base = repoLedger();
    const settled: LedgerInput = { ...base, statuses: base.statuses.map((row): CriterionStatusRow => (row.criterion.id === "3.2.4" ? { ...row, status: "settled", ruleIds: ["rule.site.consistent-identification"] } : row)) };
    const row = status(report(results(), settled), "3.2.4");
    expect(row).toMatchObject({ status: "not tested in this run", reason: NO_COVERAGE });
    expect(row.reason).not.toBe(CLEAN_RESULT);
  });

  it("is left out without the criteria list", () => {
    expect(report(results(), null).ledger).toBeUndefined();
  });
});

describe("the HTML", () => {
  it("is deterministic: the same results give the same bytes", () => {
    expect(renderSiteHtml(report())).toBe(renderSiteHtml(report()));
    expect(JSON.stringify(report())).toBe(JSON.stringify(report()));
  });

  it("has the report page structure: one h1, ordered headings, captions, th scopes, self-contained", () => {
    expectStructure(renderSiteHtml(report()));
    expectStructure(renderSiteHtml(report(results((s) => ((s.findings = []), (s.siteFindings = []))), null)));
  });

  it("links evidence under the run's evidence folder, and marks a missing file", () => {
    const site = buildSiteReport(results(), { rules, evidenceExists: (ref) => ref.startsWith("page-001/") });
    const html = renderSiteHtml(site, "..");
    expect(html).toContain('href="../evidence/page-001/tree_diff/initial-state-s1-after.json"');
    expect(html).toContain("Evidence file not found: page-051/trace_step/initial-state-s0-trace.json");
  });

  it("scrubs what came from the page: an email in a finding and a token in a test failure detail", () => {
    const token = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join(""); // scrub:allow fake token for the test
    const site = report(
      results((s) => {
        s.findings[0]!.observed = "link named after jane.doe@example.test has no name";
        (s.pages[50] as { test: { testFailures: { detail: string }[] } }).test.testFailures[0]!.detail = `the page asked for ${token}`;
      }),
    );
    const html = renderSiteHtml(site);
    for (const out of [html, JSON.stringify(site)]) {
      expect(out).not.toContain("jane.doe@example.test");
      expect(out).not.toContain(token);
    }
  });

});

describe("input", () => {
  it("refuses results that don't validate", () => {
    expect(() => report(results((s) => (s.coverage.pagesTested = 3)))).toThrow(InputError);
    expect(() => report(results((s) => (s.coverage.pagesTested = 3)))).toThrow(/COVERAGE_COUNT_MISMATCH/);
  });

  it("refuses a crawl's page list, which has no tests", () => {
    const crawl = results((s) => {
      for (const page of s.pages) delete (page as { test?: unknown }).test;
      s.findings = [];
      s.siteFindings = [];
      s.coverage.pagesTested = 52;
    });
    expect(() => report(crawl)).toThrow(/a crawl's pages, not a site run's results/);
  });
});

describe("npm run report -- --site", () => {
  it("writes site-report.json and site-report.html next to site-results.json", () => {
    const dir = tempDir();
    writeFile(dir, "site-results.json", results());
    writeFile(dir, "evidence/page-001/tree_diff/initial-state-s1-after.json", "{}");
    execFileSync("npx", ["tsx", join(ROOT, "packages", "reporting", "src", "cli.ts"), "--site", join(dir, "site-results.json")], { cwd: ROOT, stdio: "pipe" });
    const written = JSON.parse(readFileSync(join(dir, "site-report.json"), "utf8"));
    expect(siteReportSchema.safeParse(written).success).toBe(true);
    expect(written.coverage.line).toBe("51 of 55 pages tested, 2 templates");
    expect(written.ledger.total).toBe(55);
    const html = readFileSync(join(dir, "site-report.html"), "utf8");
    expect(html).toContain('href="evidence/page-001/tree_diff/initial-state-s1-after.json"');
    expect(html).toContain("Evidence file not found: page-001/tree_diff/links.json");
    expect(existsSync(join(dir, "report.json"))).toBe(false);
  }, 30_000);

  it("exits 1 on site results that don't validate", () => {
    const dir = tempDir();
    writeFile(dir, "site-results.json", { pages: [] });
    expect(() => execFileSync("npx", ["tsx", join(ROOT, "packages", "reporting", "src", "cli.ts"), "--site", join(dir, "site-results.json")], { cwd: ROOT, stdio: "pipe" })).toThrow();
  }, 30_000);
});

describe("agnostic", () => {
  it("the site report code names no customer and doesn't import packages/site", () => {
    const sources = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? sources(join(dir, name)) : [join(dir, name)]));
    const src = join(ROOT, "packages", "reporting", "src");
    for (const file of sources(src)) {
      const code = readFileSync(file, "utf8");
      expect(code).not.toMatch(/brightlane/i);
      expect(code).not.toMatch(/from "(@vedilo\/site|[^"]*packages\/site)/);
    }
  });
});
