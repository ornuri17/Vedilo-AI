// Builds the site report from site-results.json (decision 0061). Deterministic: the same results
// give the same bytes. Like the single-run report, it copies what the run recorded and adds no
// verdict of its own: findings are grouped by template, then by criteria, each listing its pages
// once; site-level findings stay apart and suspected; what each page got, the test failures and the
// pages left out are listed; and the criteria ledger is run over the rules each page ran. It reads
// the types and validator of @ally-ai/shared, never packages/site.

import { pageTested, validateSiteResults, type CoverageEntry, type Finding, type RuleLookup, type SitePage, type ValidSiteResults } from "@ally-ai/shared";
import { SEVERITY_RANK, compareCriterion, reportCriterion, reportFindingFields, resolveEvidence } from "./build.ts";
import { buildLedger, ledgerClause, type LedgerInput } from "./ledger.ts";
import { InputError } from "./read.ts";
import { STANDING_LINE, SITE_REPORT_FORMAT, siteReportSchema, type SiteReport, type SiteReportFinding } from "./schema.ts";
import { scrubReport } from "./scrub.ts";

export const SITE_REPORT_FILE = "site-report.json";
/** What the report says of every site-level finding. */
export const SITE_FINDINGS_NOTE = "Suspected only: these checks compare pages with each other, and a person decides whether each one is a failure.";
/** The reason a rule's entry is not tested when the page it ran on completed no flow. */
export const PAGE_NOT_COMPLETED = "no page that ran its rule completed a flow";

export interface SiteReportOptions {
  /** The rules the results are validated against and each page rule's criteria are read from. */
  rules: RuleLookup;
  /** The criteria list's statuses. With it the report carries the criteria ledger over every page's rules. */
  ledger?: LedgerInput;
  /** Whether an evidence reference names a file. Without it, every reference is listed as found. */
  evidenceExists?: (ref: string) => boolean;
}

type Group = SiteReport["siteFindings"][number];
type PageRow = SiteReport["pages"][number];

const VERDICT_RANK = { confirmed_failure: 0, suspected_failure: 1, inconclusive: 2 } as const;

/** "N of M pages tested, K templates" (decision 0043, point 8): pages, never "the site". */
export function siteCoverageLine(coverage: { pagesFound: number; pagesTested: number; templates: number }): string {
  return `${coverage.pagesTested} of ${coverage.pagesFound} pages tested, ${coverage.templates} template${coverage.templates === 1 ? "" : "s"}`;
}

function compareCriteriaLists(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === undefined || b[i] === undefined) return a.length - b.length;
    const diff = compareCriterion(a[i]!, b[i]!);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Failures before inconclusive results, then the most severe, then the most pages, then by rule and id. */
function compareSiteFindings(a: SiteReportFinding, b: SiteReportFinding): number {
  return (
    VERDICT_RANK[a.verdict] - VERDICT_RANK[b.verdict] ||
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    b.pages.length - a.pages.length ||
    a.rule.id.localeCompare(b.rule.id) ||
    a.id.localeCompare(b.id)
  );
}

/** Findings grouped by their criteria, in criterion order, each group sorted. */
function byCriteria(findings: readonly SiteReportFinding[]): Group[] {
  const groups = new Map<string, SiteReportFinding[]>();
  for (const finding of findings) {
    const key = finding.criteria.map((c) => c.id).join("+");
    groups.set(key, [...(groups.get(key) ?? []), finding]);
  }
  return [...groups.values()]
    .map((group) => ({ criteria: group[0]!.criteria, findings: [...group].sort(compareSiteFindings) }))
    .sort((a, b) => compareCriteriaLists(a.criteria.map((c) => c.id), b.criteria.map((c) => c.id)));
}

/** Why a fetched page counts as not tested, or undefined when it was tested. */
function notTestedReason(page: SitePage & { test: NonNullable<SitePage["test"]> }): PageRow["notTestedReason"] {
  if (pageTested(page)) return undefined;
  if (page.test.plan === "none" || page.test.flows.length === 0) return "no-plan";
  const failed = page.test.flows.some((flow) => flow.status === "test_failure");
  const parked = page.test.flows.some((flow) => flow.status === "parked");
  return failed && parked ? "test-failure-and-parked" : failed ? "test-failure" : "parked";
}

/**
 * The coverage entries of the site: one per page, rule and criterion of the rules the page ran
 * (`test.rules`). A tested page's entry has the strongest verdict among that page's findings of the
 * rule and criterion, or `pass`, which the ledger shows as "nothing found in what was tested", never
 * as a pass. A page that completed no flow gives `not_tested` entries. The site checks' findings give
 * none: their rules are placeholders (decision 0060), so no criterion reads as tested through them.
 */
function siteCoverage(site: ValidSiteResults, rules: RuleLookup, warnings: string[]): CoverageEntry[] {
  const onPage = new Map<string, Finding[]>();
  for (const finding of site.findings) for (const page of finding.pages ?? []) onPage.set(page, [...(onPage.get(page) ?? []), finding]);
  const unknown = new Set<string>();
  const entries: CoverageEntry[] = [];
  for (const page of site.pages) {
    if (!page.test) continue;
    const tested = pageTested(page);
    for (const ran of page.test.rules) {
      const rule = rules.get(ran.id, ran.version);
      if (!rule) {
        unknown.add(`${ran.id} version ${ran.version}`);
        continue;
      }
      for (const wcag of rule.wcag) {
        if (!tested) {
          entries.push({ wcag, ruleId: ran.id, scenario: page.id, outcome: "not_tested", findingIds: [], reason: PAGE_NOT_COMPLETED });
          continue;
        }
        const found = (onPage.get(page.id) ?? []).filter((finding) => finding.rule.id === ran.id && finding.wcag.includes(wcag));
        const strongest = [...found].sort((a, b) => VERDICT_RANK[a.verdict] - VERDICT_RANK[b.verdict])[0];
        entries.push({ wcag, ruleId: ran.id, scenario: page.id, outcome: strongest?.verdict ?? "pass", findingIds: found.map((finding) => finding.id) });
      }
    }
  }
  for (const rule of [...unknown].sort()) warnings.push(`rule ${rule} ran on a page but isn't in the rules, so the ledger doesn't count it`);
  return entries;
}

/**
 * The site report of a site-results.json. Throws an InputError when the results don't validate, or
 * when a fetched page has no test (a crawl's page list, not a site run's results).
 */
export function buildSiteReport(input: unknown, options: SiteReportOptions): SiteReport {
  const validation = validateSiteResults(input, options.rules);
  if (!validation.ok) {
    throw new InputError(`the site results don't validate: ${validation.issues.map((issue) => `${issue.code} at ${issue.path || "(file)"}: ${issue.message}`).join("; ")}`);
  }
  const site = validation.value;
  const untested = site.pages.filter((page) => page.fetched && page.test === undefined).map((page) => page.id);
  if (untested.length > 0) throw new InputError(`these are a crawl's pages, not a site run's results: no test is recorded for ${untested.join(", ")}`);

  const warnings: string[] = [];
  const exists = options.evidenceExists ?? (() => true);
  const pages = new Map(site.pages.map((page) => [page.id, page]));
  const toFinding = (finding: Finding, template: string | null): SiteReportFinding => {
    const { id, ...fields } = reportFindingFields(finding, resolveEvidence(exists, finding.evidence));
    return { id, template, pages: [...(finding.pages ?? [])], ...fields };
  };

  // Each finding goes to the template of its first page. The fold keeps a finding to one template,
  // so one that names pages of two is from elsewhere: it is kept under the first and a warning says so.
  const byTemplate = new Map<string, SiteReportFinding[]>();
  const unplaced: SiteReportFinding[] = [];
  for (const finding of site.findings) {
    const first = finding.pages?.[0];
    const template = first === undefined ? undefined : pages.get(first)?.template;
    if (template === undefined) {
      warnings.push(`finding ${finding.id} names no page with a template, so it is listed apart`);
      unplaced.push(toFinding(finding, null));
      continue;
    }
    const others = [...new Set((finding.pages ?? []).map((page) => pages.get(page)?.template).filter((id) => id !== template))];
    if (others.length > 0) warnings.push(`finding ${finding.id} names pages of templates ${template} and ${others.join(", ")}; it is listed under ${template}`);
    byTemplate.set(template, [...(byTemplate.get(template) ?? []), toFinding(finding, template)]);
  }
  unplaced.sort(compareSiteFindings);

  const templates: SiteReport["templates"] = site.templates.flatMap((template) => {
    const findings = byTemplate.get(template.id);
    if (!findings) return [];
    return [{ id: template.id, representative: template.representative, pages: site.pages.filter((page) => page.template === template.id).length, byCriterion: byCriteria(findings) }];
  });

  const siteFindings = byCriteria((site.siteFindings ?? []).map((finding) => toFinding(finding, null)));

  const rows: PageRow[] = [];
  const testFailures: SiteReport["testFailures"] = [];
  const representatives = new Set(site.templates.map((template) => template.representative));
  for (const page of site.pages) {
    if (!page.fetched || !page.test) continue;
    const test = page.test;
    const reason = notTestedReason({ ...page, test });
    const count = (status: "completed" | "parked" | "test_failure") => test.flows.filter((flow) => flow.status === status).length;
    rows.push({
      page: page.id,
      template: page.template ?? null,
      representative: representatives.has(page.id),
      plan: test.plan,
      ...(test.noDiscoveryPlan ? { noDiscoveryPlan: test.noDiscoveryPlan } : {}),
      flows: { completed: count("completed"), parked: count("parked"), testFailure: count("test_failure") },
      rules: test.rules,
      tested: reason === undefined,
      ...(reason !== undefined ? { notTestedReason: reason } : {}),
    });
    for (const failure of test.testFailures) {
      testFailures.push({ flowId: failure.flowId, stepId: failure.stepId, reason: failure.reason, detail: failure.detail, evidence: resolveEvidence(exists, failure.evidence), page: page.id });
    }
  }

  const notFetched = site.pages.flatMap((page) => (page.fetched || page.notFetchedReason === undefined ? [] : [{ page: page.id, reason: page.notFetchedReason }]));
  const capped = notFetched.some((page) => page.reason === "cap");
  const skipped = (site.skipped ?? []).map(({ page, reason }) => ({ page, reason }));
  const line = siteCoverageLine(site.coverage);

  const all = [...templates.flatMap((t) => t.byCriterion.flatMap((g) => g.findings)), ...unplaced];
  const confirmed = all.filter((finding) => finding.verdict === "confirmed_failure").length;
  const suspected = all.filter((finding) => finding.verdict === "suspected_failure").length;
  const inconclusive = all.length - confirmed - suspected;
  const siteSuspected = siteFindings.reduce((sum, group) => sum + group.findings.length, 0);
  const pagesNotTested = rows.filter((row) => !row.tested).length;

  const ledger = options.ledger ? buildLedger(options.ledger, siteCoverage(site, options.rules, warnings)) : undefined;
  const state = site.coverage.pagesTested === 0 ? "no_results" : confirmed + suspected + siteSuspected === 0 ? "no_failures" : "failures_found";
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const siteClause = siteSuspected === 0 ? "" : ` ${plural(siteSuspected, "site-level finding is", "site-level findings are")} suspected; a person decides.`;
  const capClause = capped ? ` The page cap stopped the crawl: ${plural(notFetched.filter((page) => page.reason === "cap").length, "page found was", "pages found were")} not fetched.` : "";
  const message =
    state === "no_results"
      ? "No page was tested, so this report holds no results. See what each page got and the test failures."
      : state === "no_failures"
        ? `No failures found in the pages tested. This is not a pass: ${plural(inconclusive, "check was", "checks were")} inconclusive and ${plural(pagesNotTested, "fetched page was", "fetched pages were")} not tested${ledger ? `; ${ledgerClause(ledger)}` : ""}.`
        : `${plural(confirmed + suspected, "failure", "failures")} found on the pages tested: ${confirmed} confirmed and ${suspected} suspected.${siteClause}`;

  const report: SiteReport = {
    format: SITE_REPORT_FORMAT,
    standingLine: STANDING_LINE,
    state,
    stateMessage: `${line}. ${message}${capClause}`,
    coverage: { ...site.coverage, line, capped, notFetched, skipped, ambiguous: [...(site.ambiguous ?? [])] },
    summary: {
      confirmed,
      suspected,
      inconclusive,
      siteSuspected,
      testFailures: testFailures.length,
      pagesFullPlan: rows.filter((row) => row.plan === "discovery" || row.plan === "any-view").length,
      pagesViewOnly: rows.filter((row) => row.plan === "initial-state").length,
      pagesNotTested,
    },
    templates,
    unplaced,
    siteFindings,
    pages: rows,
    testFailures,
    warnings,
    ...(ledger ? { ledger } : {}),
  };

  // Scrub last, then validate the scrubbed copy: what is checked is what is written.
  return siteReportSchema.parse(scrubReport(report));
}
