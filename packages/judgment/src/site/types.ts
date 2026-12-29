// The contract of the site checks (decision 0043, point 6; decision 0044). A page check's `run`
// sees one page run (../types.ts); a site check sees every fetched page of a crawl with its link
// facts, so it can compare pages. Its verdict is capped at suspected_failure, in the type and again
// in judgeSite.

import { isScrubbedPageId } from "@ally-ai/capture";
import type { EvidenceRef, EvidenceStrength, LinkFact, Severity, SitePage } from "@ally-ai/shared";

/** A page of the crawl, in crawl order, with what was read from it when it was fetched. */
export interface SitePageInput {
  page: SitePage;
  /** A fetched page's link facts, in document order (capture's readLinks). Absent on a page not fetched. */
  links?: LinkFact[];
  /** A fetched page's evidence: refs to the scrubbed tree its links were read from. At least one on a fetched page. */
  evidence?: EvidenceRef[];
  /** True when the fetched page has a search landmark or a search box (a way to reach every page, 2.4.5). */
  search?: boolean;
}

export interface SiteInput {
  runId: string;
  /** Every page the crawl found, in crawl order. */
  pages: SitePageInput[];
  /** True when the page cap cut the crawl, so pages may be missing. */
  truncated: boolean;
}

/** A fetched page as the checks see it. */
export interface FetchedPage {
  id: string;
  links: LinkFact[];
  evidence: EvidenceRef[];
  search: boolean;
}

/** What every site check reads: the fetched pages in crawl order, every page found, and whether the crawl was cut. */
export interface SiteView {
  fetched: FetchedPage[];
  /** Every page found, fetched or not, in crawl order. */
  pages: SitePage[];
  /** The cap cut the crawl: the input said so, or a page was left unfetched for the cap. */
  truncated: boolean;
}

/** Never confirmed_failure: every site criterion is capped at suspected (decision 0043, point 6). */
export type SiteVerdict = "pass" | "suspected_failure" | "inconclusive";

/** One verdict a site check reached about one thing it compared across pages. */
export interface SiteCheckResult {
  ruleId: string;
  ruleVersion: number;
  criteria: string[];
  verdict: SiteVerdict;
  /** What was compared, such as "the links of banner/navigation[Main]"; one finding per rule and subject. */
  subject: string;
  /** For a failure, the pages that deviate from the majority; otherwise the pages compared. Never empty. */
  pages: string[];
  expected: string;
  observed: string;
  evidence: EvidenceRef[];
  assumptions: string[];
  /** 0..1: how sure the check is that the rule applies here. */
  confidence: number;
  strength: EvidenceStrength;
}

export interface SiteCheck {
  ruleId: string;
  ruleVersion: number;
  criterion: string;
  emits: SiteVerdict[];
  run(site: SiteView): SiteCheckResult[];
}

/** What a site rule gives its findings, until the rule exists in kb/rules. */
export interface SiteRuleStandIn {
  id: string;
  version: number;
  criterion: string;
  severity: Severity;
  limitations: string[];
}

/**
 * Placeholders for the four site rules, which K8 writes into kb/rules with their fixtures and spec
 * rows, and then replaces these with the loaded rules. Until then the checks are kept out of CHECKS
 * and the rule loader, and judgeSite checks each finding's shape here instead of validateFinding,
 * which needs the rule and a phase 1 criterion.
 */
export const PLACEHOLDER_SITE_RULES = {
  navigation: {
    id: "rule.site.consistent-navigation",
    version: 1,
    criterion: "3.2.3",
    severity: "moderate",
    limitations: [
      "Only links are compared, matched by where they go; a navigation of buttons, or a menu that opens, is not.",
      "Links in the main content and outside every landmark are page content and are not compared.",
    ],
  },
  identification: {
    id: "rule.site.consistent-identification",
    version: 1,
    criterion: "3.2.4",
    severity: "moderate",
    limitations: [
      "Only link names are compared, for links to one page in one landmark; other components with one function are not.",
      "Names are compared ignoring case, and links to another site, mailto: and tel: links have no target to match by.",
    ],
  },
  help: {
    id: "rule.site.consistent-help",
    version: 1,
    criterion: "3.2.6",
    severity: "moderate",
    limitations: [
      "Help is recognised only in mailto: and tel: links and in links with a name from a short English list; a chat widget, a help form or help in another language needs a person.",
    ],
  },
  ways: {
    id: "rule.site.multiple-ways",
    version: 1,
    criterion: "2.4.5",
    severity: "moderate",
    limitations: [
      "A search on any page counts as one way to every page; whether it finds the page is not tested.",
      "A page that is a step in a process, which the criterion exempts, is not recognised.",
    ],
  },
} as const satisfies Record<string, SiteRuleStandIn>;

/** Every check reads links by their region; this splits a region path into its landmark roles, outermost first. */
export function regionRoles(region: string): string[] {
  const roles: string[] = [];
  let depth = 0;
  let segment = "";
  for (const char of `${region}/`) {
    if (char === "[") depth += 1;
    if (char === "]") depth = Math.max(0, depth - 1);
    if (char === "/" && depth === 0) {
      roles.push(/^[a-z]+/.exec(segment)?.[0] ?? segment);
      segment = "";
      continue;
    }
    segment += char;
  }
  return roles;
}

/**
 * True for a region that holds page content: outside every landmark, or in main with no landmark of
 * its own inside it. Its links differ from page to page by design, so the consistency checks skip them.
 */
export function isContentRegion(region: string): boolean {
  if (region === "document") return true;
  return regionRoles(region).at(-1) === "main";
}

/** A link to a page of the site whose id has no scrub marker, so it can be matched by target. */
export function cleanTarget(link: LinkFact): string | undefined {
  return link.target.kind === "page" && !isScrubbedPageId(link.target.page) ? link.target.page : undefined;
}

/** A link to a page whose id holds a scrub marker: the id may stand for more than one page (decision 0043). */
export function scrubbedTarget(link: LinkFact): string | undefined {
  return link.target.kind === "page" && isScrubbedPageId(link.target.page) ? link.target.page : undefined;
}

/** A name as the checks compare it: lower case, whitespace collapsed. */
export const comparable = (name: string) => name.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * The value most pages share, and the pages that deviate from it. `values` are in crawl order; on a
 * tie the value of the first page in crawl order wins. `reference` is the first page with that value.
 */
export function majority(values: { page: string; value: string }[]): { value: string; reference: string; deviating: string[] } {
  const counts = new Map<string, number>();
  for (const { value } of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  const top = Math.max(...counts.values());
  const winner = values.find(({ value }) => counts.get(value) === top)!;
  return {
    value: winner.value,
    reference: winner.page,
    deviating: values.filter(({ value }) => value !== winner.value).map(({ page }) => page),
  };
}

/** The evidence of the given pages, each ref once, in the order given. */
export function evidenceOfPages(site: SiteView, pages: Iterable<string>): EvidenceRef[] {
  const byId = new Map(site.fetched.map((page) => [page.id, page]));
  const seen = new Set<string>();
  const refs: EvidenceRef[] = [];
  for (const id of pages) {
    for (const ref of byId.get(id)?.evidence ?? []) {
      const key = `${ref.kind}:${ref.ref}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push(ref);
    }
  }
  return refs;
}

/** Page ids sorted into crawl order. */
export function inCrawlOrder(site: SiteView, pages: Iterable<string>): string[] {
  const order = new Map(site.pages.map((page, index) => [page.id, index]));
  return [...new Set(pages)].sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity));
}

/** "/a, /b and 3 more": a short list of pages for an observed text. */
export function pageList(pages: string[], shown = 5): string {
  const head = pages.slice(0, shown);
  const rest = pages.length - head.length;
  if (rest > 0) return `${head.join(", ")} and ${rest} more`;
  if (head.length < 2) return head.join("");
  return `${head.slice(0, -1).join(", ")} and ${head.at(-1)}`;
}

/** The result every check gives when only one page was fetched: nothing to compare, never a pass. */
export function tooFewPages(rule: SiteRuleStandIn, site: SiteView, expected: string, confidence: number): SiteCheckResult {
  const pages = site.fetched.map((page) => page.id);
  return {
    ruleId: rule.id,
    ruleVersion: rule.version,
    criteria: [rule.criterion],
    verdict: "inconclusive",
    subject: "the site",
    pages,
    expected,
    observed: "Only one page was fetched, so there are no pages to compare; a person checks.",
    evidence: evidenceOfPages(site, pages),
    assumptions: [],
    confidence,
    strength: "dom",
  };
}
