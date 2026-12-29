// Site coverage (decision 0043): the pages a crawl found, the links on them and the shape of
// site-results.json. A page is its same-origin path, with no query or fragment, scrubbed. A link
// to another origin is a kind only, never a URL, and a mailto: or tel: link never keeps its address.
// Capture reads links (packages/capture/src/links.ts); the crawl, the templates, the site checks
// and the site report all read these types.

import { z } from "zod";
import type { RuleLookup } from "./rule.ts";
import type { Finding } from "./types.ts";
import { pageIdSchema, validateFinding, type IssueCode, type ValidationIssue, type ValidFinding } from "./validate.ts";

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
}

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
  /** The pages fetched and tested. */
  pagesTested: number;
  templates: number;
}

/** The shape of site-results.json. */
export interface SiteResults {
  /** In crawl order. */
  pages: SitePage[];
  templates: SiteTemplate[];
  findings: Finding[];
  coverage: SiteCoverage;
}

const nonEmptyString = z.string().refine((value) => value.trim().length > 0, "must not be empty");
const count = z.number().int().nonnegative();

export const sitePageSchema = z.strictObject({
  id: pageIdSchema,
  template: nonEmptyString.optional(),
  fetched: z.boolean(),
  notFetchedReason: z.enum(NOT_FETCHED_REASONS).optional(),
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

export const siteResultsSchema = z.strictObject({
  pages: z.array(sitePageSchema),
  templates: z.array(siteTemplateSchema),
  // Each finding is checked against its rule by validateFinding, so here only its presence.
  findings: z.array(z.unknown()),
  coverage: z.strictObject({ pagesFound: count, pagesTested: count, templates: count }),
});

// The schemas must describe exactly the contract types; this fails to compile if they drift apart.
type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const schemasMatchTypes: [
  Equals<z.infer<typeof sitePageSchema>, SitePage>,
  Equals<z.infer<typeof linkFactSchema>, LinkFact>,
  Equals<z.infer<typeof siteTemplateSchema>, SiteTemplate>,
  Equals<z.infer<typeof siteResultsSchema>["coverage"], SiteCoverage>,
] = [true, true, true, true];
void schemasMatchTypes;

/** Site-level codes, plus the codes validateFinding gives for a finding of the site. */
export type SiteIssueCode =
  | IssueCode
  | "DUPLICATE_PAGE"
  | "NOT_FETCHED_REASON"
  | "UNKNOWN_TEMPLATE"
  | "TEMPLATE_REPRESENTATIVE"
  | "DUPLICATE_TEMPLATE"
  | "FINDING_UNKNOWN_PAGE"
  | "COVERAGE_COUNT_MISMATCH";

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
      add("UNKNOWN_TEMPLATE", `pages.${index}.template`, `page ${page.id} was not fetched, so it has no template`);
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
  site.pages.forEach((page, index) => {
    if (page.template !== undefined && !templates.has(page.template)) {
      add("UNKNOWN_TEMPLATE", `pages.${index}.template`, `page ${page.id} names template ${page.template}, which is not in the list`);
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

  const fetched = site.pages.filter((page) => page.fetched).length;
  const counts: [keyof SiteCoverage, number, string][] = [
    ["pagesFound", site.pages.length, "pages in the list"],
    ["pagesTested", fetched, "fetched pages"],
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
