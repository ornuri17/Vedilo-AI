import { describe, expect, it } from "vitest";
import { linkFactSchema, pageTested, validateSiteResults, type Finding, type PageTest, type Rule, type RuleLookup, type SiteIssueCode, type SiteResults } from "../src/index.ts";

const rule: Rule = {
  id: "rule.site.example",
  version: 1,
  wcag: ["2.4.7"],
  appliesWhen: ["a page of the site"],
  preconditions: [],
  requiredEvidence: { suspected_failure: ["the pages disagree"], pass: ["the pages agree"] },
  acceptedImplementations: [],
  notThisRule: [],
  inconclusiveWhen: [],
  limitations: [],
  minEvidenceStrength: "dom",
};
const rules: RuleLookup = {
  get: (id, version) => (id === rule.id && version === rule.version ? rule : undefined),
  has: (id) => id === rule.id,
};

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "f1",
    runId: "site_1",
    flowId: "initial-state",
    stepId: "s1",
    rule: { id: rule.id, version: 1 },
    wcag: ["2.4.7"],
    verdict: "suspected_failure",
    evidenceStrength: "dom",
    ruleApplicationConfidence: 0.8,
    expected: "the same as on the other pages",
    observed: "different",
    evidence: [{ kind: "tree_diff", ref: "site/a.json" }],
    assumptions: [],
    limitations: [],
    severity: "moderate",
    pages: ["/", "/about"],
    ...overrides,
  };
}

function site(overrides: Partial<SiteResults> = {}): SiteResults {
  return {
    pages: [
      { id: "/", template: "t1", fetched: true },
      { id: "/about", template: "t1", fetched: true },
      { id: "/help", template: "t2", fetched: true },
      { id: "/private", fetched: false, notFetchedReason: "robots" },
      { id: "/page-101", fetched: false, notFetchedReason: "cap" },
    ],
    templates: [
      { id: "t1", representative: "/" },
      { id: "t2", representative: "/help" },
    ],
    findings: [finding()],
    coverage: { pagesFound: 5, pagesTested: 3, templates: 2 },
    ...overrides,
  };
}

function codes(input: unknown): SiteIssueCode[] {
  const result = validateSiteResults(input, rules);
  return result.ok ? [] : result.issues.map((issue) => issue.code);
}

describe("validateSiteResults", () => {
  it("accepts a valid site results object", () => {
    const result = validateSiteResults(site(), rules);
    expect(result).toMatchObject({ ok: true, value: { coverage: { pagesFound: 5, pagesTested: 3, templates: 2 } } });
    expect(result.ok && result.value.findings).toHaveLength(1);
  });

  it("accepts a site before templates are grouped", () => {
    const pages = [{ id: "/", fetched: true }, { id: "/a", fetched: true }];
    expect(codes(site({ pages, templates: [], findings: [], coverage: { pagesFound: 2, pagesTested: 2, templates: 0 } }))).toEqual([]);
  });

  it("rejects coverage counts that disagree with the page and template lists", () => {
    expect(codes(site({ coverage: { pagesFound: 3, pagesTested: 3, templates: 2 } }))).toEqual(["COVERAGE_COUNT_MISMATCH"]);
    expect(codes(site({ coverage: { pagesFound: 5, pagesTested: 5, templates: 2 } }))).toEqual(["COVERAGE_COUNT_MISMATCH"]);
    expect(codes(site({ coverage: { pagesFound: 5, pagesTested: 3, templates: 1 } }))).toEqual(["COVERAGE_COUNT_MISMATCH"]);
    const result = validateSiteResults(site({ coverage: { pagesFound: 4, pagesTested: 3, templates: 2 } }), rules);
    expect(result.ok ? [] : result.issues).toEqual([
      { code: "COVERAGE_COUNT_MISMATCH", path: "coverage.pagesFound", message: "pagesFound is 4, but there are 5 pages in the list" },
    ]);
  });

  it("rejects a page listed twice and a page id that isn't a bare path", () => {
    const pages = site().pages;
    expect(codes(site({ pages: [...pages, pages[0]!], coverage: { pagesFound: 6, pagesTested: 4, templates: 2 } }))).toEqual(["DUPLICATE_PAGE"]);
    for (const id of ["about", "/about?x=1", "/about#top", "https://site.test/about", "/a b"]) {
      expect(codes(site({ pages: [{ ...pages[0]!, id }, ...pages.slice(1)] }))).toContain("SCHEMA");
    }
  });

  it("requires a reason only on a page not fetched, and no template there", () => {
    const [root, about, help, robots, cap] = site().pages;
    expect(codes(site({ pages: [root!, about!, help!, { id: "/private", fetched: false }, cap!] }))).toEqual(["NOT_FETCHED_REASON"]);
    expect(codes(site({ pages: [{ ...root!, notFetchedReason: "cap" }, about!, help!, robots!, cap!] }))).toEqual(["NOT_FETCHED_REASON"]);
    expect(codes(site({ pages: [root!, about!, help!, { ...robots!, template: "t2" }, cap!] }))).toEqual(["NOT_FETCHED_TEMPLATE"]);
    expect(codes(site({ pages: [root!, about!, help!, { ...robots!, notFetchedReason: "timeout" as never }, cap!] }))).toEqual(["SCHEMA"]);
  });

  it("rejects a template no page names, a page naming an unknown template and a representative outside its template", () => {
    const [root, about, help, robots, cap] = site().pages;
    expect(codes(site({ pages: [root!, about!, { ...help!, template: "t9" }, robots!, cap!] }))).toEqual(["TEMPLATE_REPRESENTATIVE", "UNKNOWN_TEMPLATE"]);
    expect(codes(site({ templates: [{ id: "t1", representative: "/help" }, { id: "t2", representative: "/help" }] }))).toEqual(["TEMPLATE_REPRESENTATIVE"]);
    expect(codes(site({ templates: [{ id: "t1", representative: "/" }, { id: "t2", representative: "/private" }] }))).toEqual(["TEMPLATE_REPRESENTATIVE"]);
    expect(codes(site({ templates: [{ id: "t1", representative: "/" }, { id: "t1", representative: "/" }, { id: "t2", representative: "/help" }], coverage: { pagesFound: 5, pagesTested: 3, templates: 3 } }))).toEqual(["DUPLICATE_TEMPLATE"]);
  });

  it("checks each finding against its rule, and its pages against the page list", () => {
    expect(codes(site({ findings: [finding({ evidence: [] })] }))).toEqual(["NO_EVIDENCE"]);
    expect(codes(site({ findings: [finding({ pages: ["/", "/nowhere"] })] }))).toEqual(["FINDING_UNKNOWN_PAGE"]);
    expect(codes(site({ findings: [finding({ pages: ["/private"] })] }))).toEqual(["FINDING_UNKNOWN_PAGE"]);
    expect(codes(site({ findings: [finding(), finding()] }))).toEqual(["DUPLICATE_FINDING_ID"]);
    expect(codes(site({ findings: [finding({ pages: undefined })] }))).toEqual([]);
    const result = validateSiteResults(site({ findings: [finding({ evidence: [] })] }), rules);
    expect(result.ok ? [] : result.issues.map((issue) => issue.path)).toEqual(["findings.0.evidence"]);
  });

  it("rejects unknown keys and a missing part", () => {
    expect(codes({ ...site(), origin: "https://site.test" })).toEqual(["SCHEMA"]);
    const { coverage: _coverage, ...withoutCoverage } = site();
    expect(codes(withoutCoverage)).toEqual(["SCHEMA"]);
  });
});

describe("validateSiteResults on a site run (decision 0060)", () => {
  const completed = { id: "initial-state", scenario: "initial-state", status: "completed" } as const;
  const test = (plan: PageTest["plan"], extra: Partial<PageTest> = {}): PageTest => ({ plan, flows: plan === "none" ? [] : [completed], rules: [], testFailures: [], ...extra });
  const run = (overrides: Partial<SiteResults> = {}, tests: Record<string, PageTest> = {}): SiteResults => {
    const base = site(overrides);
    const plans: Record<string, PageTest> = { "/": test("any-view"), "/about": test("initial-state"), "/help": test("discovery"), ...tests };
    return { ...base, pages: base.pages.map((page) => (page.fetched ? { ...page, test: plans[page.id]! } : page)) };
  };
  const siteFinding = (overrides: Partial<Finding> = {}) => finding({ id: "s1", rule: { id: "rule.site.consistent-help", version: 1 }, wcag: ["3.2.6"], ...overrides });

  it("accepts the tests, the skipped pages, the ambiguous ids and the site findings of a run", () => {
    const failure = { runId: "site_1", flowId: "open-dialog-1", stepId: "s1", reason: "site_changed" as const, detail: "the approval is void", evidence: [] };
    const input = run({ siteFindings: [siteFinding()], skipped: [{ page: "/old", reason: "redirect", to: { kind: "external" } }], ambiguous: ["/blog/[token]"] }, {
      "/": test("any-view", {
        pattern: "pattern.views.any-view",
        noDiscoveryPlan: { kind: "question", code: "not-a-form", text: "What kind of view is it?" },
        flows: [completed, { id: "open-dialog-1", scenario: "open-dialog", status: "test_failure" }],
        rules: [{ id: "rule.keyboard.no-trap", version: 1 }],
        testFailures: [failure],
      }),
    });
    expect(codes(input)).toEqual([]);
  });

  it("gives a template's representative a full plan and every other page the initial state only", () => {
    expect(codes(run({}, { "/": test("initial-state") }))).toEqual(["PAGE_PLAN"]);
    expect(codes(run({}, { "/about": test("discovery") }))).toEqual(["PAGE_PLAN"]);
    expect(codes(run({}, { "/about": test("any-view") }))).toEqual(["PAGE_PLAN"]);
    // A page that didn't open again has no plan, wherever it is.
    expect(codes(run({ coverage: { pagesFound: 5, pagesTested: 1, templates: 2 } }, { "/": test("none"), "/about": test("none") }))).toEqual([]);
  });

  it("doesn't count a page with no plan as tested, and gives a page not fetched no test", () => {
    expect(codes(run({}, { "/about": test("none") }))).toEqual(["COVERAGE_COUNT_MISMATCH"]);
    expect(codes(run({ coverage: { pagesFound: 5, pagesTested: 2, templates: 2 } }, { "/about": test("none") }))).toEqual([]);
    const input = run();
    input.pages[3] = { ...input.pages[3]!, test: test("initial-state") };
    expect(codes(input)).toEqual(["NOT_FETCHED_TEST"]);
  });

  it("counts a page as tested only when at least one of its flows completed", () => {
    const failed = { id: "open-dialog-1", scenario: "open-dialog", status: "test_failure" } as const;
    const parked = { id: "keyboard-traversal", scenario: "keyboard-traversal", status: "parked" } as const;
    const untested = { "/about": test("initial-state", { flows: [{ ...completed, status: "test_failure" }] }), "/help": test("discovery", { flows: [failed, parked] }) };
    expect(codes(run({}, untested))).toEqual(["COVERAGE_COUNT_MISMATCH"]);
    expect(codes(run({ coverage: { pagesFound: 5, pagesTested: 1, templates: 2 } }, untested))).toEqual([]);
    expect(pageTested({ fetched: true, test: test("discovery", { flows: [failed, completed] }) })).toBe(true);
    // A crawl's page list has no tests yet: a fetched page counts, one not fetched never does.
    expect([pageTested({ fetched: true }), pageTested({ fetched: false })]).toEqual([true, false]);
  });

  it("caps a site finding at suspected, and checks its pages, evidence and id", () => {
    expect(codes(run({ siteFindings: [siteFinding({ verdict: "confirmed_failure" })] }))).toEqual(["SITE_FINDING"]);
    expect(codes(run({ siteFindings: [siteFinding({ evidence: [] })] }))).toEqual(["SITE_FINDING"]);
    const { pages: _pages, ...noPages } = siteFinding();
    expect(codes(run({ siteFindings: [noPages] }))).toEqual(["SITE_FINDING"]);
    expect(codes(run({ siteFindings: [siteFinding({ pages: ["/private"] })] }))).toEqual(["FINDING_UNKNOWN_PAGE"]);
    expect(codes(run({ siteFindings: [siteFinding({ id: "f1" })] }))).toEqual(["DUPLICATE_FINDING_ID"]);
  });

  it("refuses a skipped page with an unknown reason or an address", () => {
    expect(codes(run({ skipped: [{ page: "/x", reason: "gone" as never }] }))).toEqual(["SCHEMA"]);
    expect(codes(run({ skipped: [{ page: "/x", reason: "redirect", to: { kind: "external", url: "https://other.test/" } as never }] }))).toEqual(["SCHEMA"]);
  });
});

describe("linkFactSchema", () => {
  const fact = { key: "k1", name: "About", region: "navigation[Main]", position: 0, target: { kind: "page", page: "/about" } };

  it("accepts a page target and a kind-only target", () => {
    expect(linkFactSchema.safeParse(fact).success).toBe(true);
    for (const kind of ["external", "mailto", "tel", "other"]) {
      expect(linkFactSchema.safeParse({ ...fact, target: { kind } }).success).toBe(true);
    }
  });

  it("refuses a URL or an address on a kind-only target, and a page target that isn't a bare path", () => {
    expect(linkFactSchema.safeParse({ ...fact, target: { kind: "external", url: "https://other.test/" } }).success).toBe(false);
    expect(linkFactSchema.safeParse({ ...fact, target: { kind: "mailto", page: "/x" } }).success).toBe(false);
    expect(linkFactSchema.safeParse({ ...fact, target: { kind: "page", page: "https://site.test/about" } }).success).toBe(false);
    expect(linkFactSchema.safeParse({ ...fact, target: { kind: "page", page: "/about?ref=1" } }).success).toBe(false);
  });
});
