// Site coverage (decision 0043): the pages a crawl found, the links on them and the shape of
// site-results.json. A page is its same-origin path, with no query or fragment, scrubbed. A link
// to another origin is a kind only, never a URL, and a mailto: or tel: link never keeps its address.
// Capture reads links (packages/capture/src/links.ts); the crawl, the templates, the site checks
// and the site report all read these types.

import { z } from "zod";
import { nonEmptyString, type Equals } from "./schema-helpers.ts";
import type { RuleLookup } from "./rule.ts";
import { SCENARIOS } from "./scenarios.ts";
import type { Finding, TestFailure } from "./types.ts";
import { findingSchema, pageIdSchema, testFailureSchema, validateFinding, type IssueCode, type ValidationIssue, type ValidFinding } from "./validate.ts";

/** Why a page that was found was not fetched: the page cap was reached, or robots.txt disallows it. */
export const NOT_FETCHED_REASONS = ["cap", "robots"] as const;
export type NotFetchedReason = (typeof NOT_FETCHED_REASONS)[number];

export interface SitePage {
  /** The page's same-origin path: query and fragment dropped, scrubbed. "/" for the origin's root. */
  id: string;
  /** The id of the page's template. Absent until templates are grouped, and on a page not fetched. */
  template?: string;
  fetched: boolean;
  /** Only on a page not fetched, and required there. */
  notFetchedReason?: NotFetchedReason;
  /** What a site run tested the page with (decision 0060). Only on a fetched page; absent before a run. */
  test?: PageTest;
}

/**
 * The plan a fetched page got in a site run (decision 0043, point 5). `discovery`: its template's
 * representative, planned by discovery. `any-view`: a representative discovery gave a question or a
 * reason for, so it got the flows of the entries every view gets. `initial-state`: every other page of
 * a template, the view as loaded only. `none`: no plan could be made, since the page didn't open
 * again; its test failures say why, and it doesn't count as tested.
 */
export const PAGE_PLANS = ["discovery", "any-view", "initial-state", "none"] as const;
export type PagePlan = (typeof PAGE_PLANS)[number];

export interface PageTest {
  plan: PagePlan;
  /** The pattern entry the plan's target names; absent for `none`. */
  pattern?: string;
  /** On an `any-view` page: discovery's question or reason, scrubbed, so no page is planned less in silence. */
  noDiscoveryPlan?: { kind: "question" | "reason"; code: string; text: string };
  /** Each flow of the plan and how it ended. */
  flows: { id: string; scenario: (typeof SCENARIOS)[number]; status: "completed" | "test_failure" | "parked" }[];
  /** The rules the plan's expectations name, each once, in plan order: the rules that ran on the page. */
  rules: { id: string; version: number }[];
  /** Flows that couldn't complete. A test failure is never a finding. */
  testFailures: TestFailure[];
}

/**
 * Why a page the crawl found is neither fetched nor not fetched (those reasons are only cap and
 * robots): it redirected, it isn't an HTML document, or it didn't load.
 */
export const SKIP_REASONS = ["redirect", "not-html", "load-failed"] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

/** Where a link goes: a page of the site, or only the kind of target, with no URL or address. */
export const LINK_TARGET_KINDS = ["page", "external", "mailto", "tel", "other"] as const;
export type LinkTargetKind = (typeof LINK_TARGET_KINDS)[number];
export type LinkTarget =
  | { kind: "page"; page: string }
  /** external: an http(s) link to another origin. other: no href, or a scheme that is not http(s), mailto or tel. */
  | { kind: Exclude<LinkTargetKind, "page"> };

/** One link on a page, keyed by the snapshot's semantic key. */
export interface LinkFact {
  /** The link node's semantic key in the page's snapshot. */
  key: string;
  /** The link's accessible name, whitespace collapsed, scrubbed. */
  name: string;
  /**
   * The landmark the link is in: the path of its landmark ancestors, such as "banner/navigation[Main]",
   * each landmark with its name and, when the same role and name come twice, "#2" and on. "document"
   * when it is in no landmark.
   */
  region: string;
  /** The link's place among the links of its region, in document order, from 0. */
  position: number;
  target: LinkTarget;
}

export interface SiteTemplate {
  id: string;
  /** The first page of the template in crawl order; it gets the full plan (decision 0043, point 5). */
  representative: string;
}

/** "N of M pages tested, K templates" (decision 0043, point 8). */
export interface SiteCoverage {
  /** Every page found, fetched or not. */
  pagesFound: number;
  /** The pages fetched and tested (pageTested): a page none of whose flows completed was fetched but not tested. */
  pagesTested: number;
  templates: number;
}

/**
 * Whether a page counts as tested: fetched, and, once a site run tested it, with at least one flow
 * that completed. A page whose every flow ended in a test failure, or was parked, or that got no plan,
 * was not tested, so "not tested" is never counted as a pass (decision 0060). A crawl's page list has
 * no tests yet, and there every fetched page counts.
 */
export function pageTested(page: Pick<SitePage, "fetched" | "test">): boolean {
  if (!page.fetched) return false;
  return page.test === undefined || page.test.flows.some((flow) => flow.status === "completed");
}

/** The shape of site-results.json. */
export interface SiteResults {
  /** In crawl order. */
  pages: SitePage[];
  templates: SiteTemplate[];
  findings: Finding[];
  coverage: SiteCoverage;
  /**
   * The findings of the site checks (judgeSite), which already name their pages. Their rules are
   * placeholders until K8 writes them into kb/rules, and their criteria aren't phase 1 criteria yet,
   * so validateFinding can't check them: they are kept apart from `findings` and checked for shape,
   * evidence, confidence and the suspected cap only (decision 0060).
   */
  siteFindings?: Finding[];
  /** Pages the crawl found that are neither fetched nor not fetched, with the reason (decision 0050). */
  skipped?: { page: string; reason: SkipReason; to?: LinkTarget }[];
  /** Page ids with a scrub marker that stood for more than one path; only the first was fetched. */
  ambiguous?: string[];
}

const count = z.number().int().nonnegative();

export const pageTestSchema = z.strictObject({
  plan: z.enum(PAGE_PLANS),
  pattern: nonEmptyString.optional(),
  noDiscoveryPlan: z.strictObject({ kind: z.enum(["question", "reason"]), code: nonEmptyString, text: nonEmptyString }).optional(),
  flows: z.array(z.strictObject({ id: nonEmptyString, scenario: z.enum(SCENARIOS), status: z.enum(["completed", "test_failure", "parked"]) })),
  rules: z.array(z.strictObject({ id: nonEmptyString, version: z.number().int().positive() })),
  testFailures: z.array(testFailureSchema),
});

export const sitePageSchema = z.strictObject({
  id: pageIdSchema,
  template: nonEmptyString.optional(),
  fetched: z.boolean(),
  notFetchedReason: z.enum(NOT_FETCHED_REASONS).optional(),
  test: pageTestSchema.optional(),
});

export const linkTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("page"), page: pageIdSchema }),
  z.strictObject({ kind: z.enum(["external", "mailto", "tel", "other"]) }),
]);

export const linkFactSchema = z.strictObject({
  key: nonEmptyString,
  name: z.string(),
  region: nonEmptyString,
  position: count,
  target: linkTargetSchema,
});

export const siteTemplateSchema = z.strictObject({ id: nonEmptyString, representative: pageIdSchema });

export const skippedPageSchema = z.strictObject({ page: pageIdSchema, reason: z.enum(SKIP_REASONS), to: linkTargetSchema.optional() });

export const siteResultsSchema = z.strictObject({
  pages: z.array(sitePageSchema),
  templates: z.array(siteTemplateSchema),
  // Each finding is checked against its rule by validateFinding, so here only its presence.
  findings: z.array(z.unknown()),
  coverage: z.strictObject({ pagesFound: count, pagesTested: count, templates: count }),
  siteFindings: z.array(findingSchema).optional(),
  skipped: z.array(skippedPageSchema).optional(),
  ambiguous: z.array(pageIdSchema).optional(),
});

// The schemas must describe exactly the contract types; this fails to compile if they drift apart.
const schemasMatchTypes: [
  Equals<z.infer<typeof sitePageSchema>, SitePage>,
  Equals<z.infer<typeof linkFactSchema>, LinkFact>,
  Equals<z.infer<typeof siteTemplateSchema>, SiteTemplate>,
  Equals<z.infer<typeof siteResultsSchema>["coverage"], SiteCoverage>,
  Equals<z.infer<typeof pageTestSchema>, PageTest>,
  Equals<z.infer<typeof skippedPageSchema>, NonNullable<SiteResults["skipped"]>[number]>,
] = [true, true, true, true, true, true];
void schemasMatchTypes;

/** Site-level codes, plus the codes validateFinding gives for a finding of the site. */
export type SiteIssueCode =
  | IssueCode
  | "DUPLICATE_PAGE"
  | "NOT_FETCHED_REASON"
  | "NOT_FETCHED_TEMPLATE"
  | "UNKNOWN_TEMPLATE"
  | "TEMPLATE_REPRESENTATIVE"
  | "DUPLICATE_TEMPLATE"
  | "FINDING_UNKNOWN_PAGE"
  | "COVERAGE_COUNT_MISMATCH"
  | "NOT_FETCHED_TEST"
  | "PAGE_PLAN"
  | "SITE_FINDING";

export interface SiteIssue extends Omit<ValidationIssue, "code"> {
  code: SiteIssueCode;
}

export type ValidSiteResults = Omit<SiteResults, "findings"> & { findings: ValidFinding[] };
export type SiteValidation = { ok: true; value: ValidSiteResults } | { ok: false; issues: SiteIssue[] };

/**
 * Validates a site results object: its shape, each finding against its rule, and the links between
 * them. Page ids are unique; a page not fetched says why and has no template, a fetched one gives no
 * reason; every template named exists and its representative is a fetched page of it; a finding's
 * pages are fetched pages of the list; and the coverage counts agree with the page and template lists.
 * A site run's additions (decision 0060): only a fetched page has a test; a template's representative
 * has a full plan (discovery or any-view) and every other page the initial state, or none when the
 * page didn't open; a page with no completed flow isn't counted as tested (pageTested); a site
 * finding names fetched pages, is never above suspected_failure and has an id no other finding has.
 */
export function validateSiteResults(input: unknown, rules: RuleLookup): SiteValidation {
  const parsed = siteResultsSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) => ({ code: "SCHEMA", path: issue.path.map(String).join("."), message: issue.message })),
    };
  }
  const site = parsed.data;
  const issues: SiteIssue[] = [];
  const add = (code: SiteIssueCode, path: string, message: string) => issues.push({ code, path, message });

  const pages = new Map<string, SitePage>();
  site.pages.forEach((page, index) => {
    if (pages.has(page.id)) add("DUPLICATE_PAGE", `pages.${index}.id`, `page ${page.id} is listed twice`);
    pages.set(page.id, page);
    if (page.fetched && page.notFetchedReason !== undefined) {
      add("NOT_FETCHED_REASON", `pages.${index}.notFetchedReason`, `page ${page.id} was fetched, so it has no reason for not being fetched`);
    }
    if (!page.fetched && page.notFetchedReason === undefined) {
      add("NOT_FETCHED_REASON", `pages.${index}.notFetchedReason`, `page ${page.id} was not fetched and must say why (cap or robots)`);
    }
    if (!page.fetched && page.template !== undefined) {
      add("NOT_FETCHED_TEMPLATE", `pages.${index}.template`, `page ${page.id} was not fetched, so it has no template`);
    }
    if (!page.fetched && page.test !== undefined) {
      add("NOT_FETCHED_TEST", `pages.${index}.test`, `page ${page.id} was not fetched, so it wasn't tested`);
    }
  });

  const templates = new Set<string>();
  site.templates.forEach((template, index) => {
    if (templates.has(template.id)) add("DUPLICATE_TEMPLATE", `templates.${index}.id`, `template ${template.id} is listed twice`);
    templates.add(template.id);
    const representative = pages.get(template.representative);
    if (!representative?.fetched || representative.template !== template.id) {
      add("TEMPLATE_REPRESENTATIVE", `templates.${index}.representative`, `${template.representative} is not a fetched page of template ${template.id}`);
    }
  });
  const representatives = new Set(site.templates.map((template) => template.representative));
  site.pages.forEach((page, index) => {
    if (page.template !== undefined && !templates.has(page.template)) {
      add("UNKNOWN_TEMPLATE", `pages.${index}.template`, `page ${page.id} names template ${page.template}, which is not in the list`);
    }
    const plan = page.test?.plan;
    if (plan === undefined || plan === "none") return;
    const representative = representatives.has(page.id);
    if (representative && plan === "initial-state") {
      add("PAGE_PLAN", `pages.${index}.test.plan`, `page ${page.id} represents its template, so it gets a full plan, not the initial state only`);
    }
    if (!representative && plan !== "initial-state") {
      add("PAGE_PLAN", `pages.${index}.test.plan`, `page ${page.id} doesn't represent a template, so it gets the initial state only, not ${plan}`);
    }
  });

  const findings: ValidFinding[] = [];
  const findingIds = new Set<string>();
  site.findings.forEach((raw, index) => {
    const result = validateFinding(raw, rules);
    if (!result.ok) {
      issues.push(...result.issues.map((issue) => ({ ...issue, path: `findings.${index}${issue.path ? `.${issue.path}` : ""}` })));
      return;
    }
    const finding = result.value;
    if (findingIds.has(finding.id)) add("DUPLICATE_FINDING_ID", `findings.${index}.id`, `finding id ${finding.id} is used twice`);
    findingIds.add(finding.id);
    finding.pages?.forEach((id, pageIndex) => {
      if (!pages.get(id)?.fetched) add("FINDING_UNKNOWN_PAGE", `findings.${index}.pages.${pageIndex}`, `${id} is not a fetched page of this site`);
    });
    findings.push(finding);
  });
  site.siteFindings?.forEach((finding, index) => {
    const at = `siteFindings.${index}`;
    if (findingIds.has(finding.id)) add("DUPLICATE_FINDING_ID", `${at}.id`, `finding id ${finding.id} is used twice`);
    findingIds.add(finding.id);
    if (finding.evidence.length === 0) add("SITE_FINDING", `${at}.evidence`, "a finding must reference at least one EvidenceRef");
    if (!(finding.ruleApplicationConfidence >= 0 && finding.ruleApplicationConfidence <= 1)) add("SITE_FINDING", `${at}.ruleApplicationConfidence`, "must be between 0 and 1");
    if (finding.verdict === "confirmed_failure") add("SITE_FINDING", `${at}.verdict`, "site findings are capped at suspected_failure");
    if (finding.pages === undefined) add("SITE_FINDING", `${at}.pages`, "a site finding names the pages it is about");
    finding.pages?.forEach((id, pageIndex) => {
      if (!pages.get(id)?.fetched) add("FINDING_UNKNOWN_PAGE", `${at}.pages.${pageIndex}`, `${id} is not a fetched page of this site`);
    });
  });

  const tested = site.pages.filter(pageTested).length;
  const counts: [keyof SiteCoverage, number, string][] = [
    ["pagesFound", site.pages.length, "pages in the list"],
    ["pagesTested", tested, "fetched pages tested"],
    ["templates", site.templates.length, "templates"],
  ];
  for (const [field, actual, what] of counts) {
    if (site.coverage[field] !== actual) {
      add("COVERAGE_COUNT_MISMATCH", `coverage.${field}`, `${field} is ${site.coverage[field]}, but there are ${actual} ${what}`);
    }
  }

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, value: { ...site, findings } };
}
