import { describe, expect, it } from "vitest";
import { linkFactSchema, validateSiteResults, type Finding, type Rule, type RuleLookup, type SiteIssueCode, type SiteResults } from "../src/index.ts";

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
