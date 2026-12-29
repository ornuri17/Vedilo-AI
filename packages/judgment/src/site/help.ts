// 3.2.6 Consistent Help (decision 0043, point 6; decision 0044). A help mechanism is a mailto: or
// tel: link, or a link whose name is in the short English list below. Each one on two or more pages
// is compared by the landmarks outside the main content it is in, and, pair by pair, by whether it
// comes before or after each other link both pages have there; the pages that differ from most
// pages deviate. No help recognised is inconclusive: the help may be a widget, a form or in another
// language, so a person checks.

import type { LinkFact } from "@ally-ai/shared";
import {
  PLACEHOLDER_SITE_RULES,
  cleanTarget,
  comparable,
  evidenceOfPages,
  inCrawlOrder,
  isContentRegion,
  majority,
  pageList,
  scrubbedTarget,
  tooFewPages,
  type SiteCheck,
  type SiteCheckResult,
  type SiteView,
} from "./types.ts";

const RULE = PLACEHOLDER_SITE_RULES.help;
const CONFIDENCE = 0.6;
const EXPECTED = "A help mechanism repeated on several pages is in the same place relative to the other page content on each.";

/** Generic English names of help links, compared whole, ignoring case and end punctuation. A documented limit: English only. */
export const HELP_LINK_NAMES: readonly string[] = [
  "help", "get help", "need help", "help center", "help centre", "help & support", "help and support",
  "support", "support center", "support centre", "customer support", "customer service", "customer care",
  "contact", "contact us", "contact support",
  "faq", "faqs", "frequently asked questions",
  "chat", "live chat", "chat with us",
];
const HELP_NAMES = new Set(HELP_LINK_NAMES);

/** True when the link is a help mechanism: a mailto: or tel: link, or one named as help. */
export function isHelpLink(link: LinkFact): boolean {
  if (link.target.kind === "mailto" || link.target.kind === "tel") return true;
  return HELP_NAMES.has(comparable(link.name).replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, ""));
}

/**
 * Which link this is across pages: its target page, or, for a link with no page to go by, its kind
 * and name. Undefined for a page id with a scrub marker, which never matches links (decision 0043).
 */
export function linkIdentity(link: LinkFact): string | undefined {
  if (scrubbedTarget(link) !== undefined) return undefined;
  const page = cleanTarget(link);
  return page !== undefined ? `page ${page}` : `${link.target.kind} "${comparable(link.name)}"`;
}

function describe(link: LinkFact): string {
  const name = `"${link.name}"`;
  switch (link.target.kind) {
    case "page": return `${name} (to ${link.target.page})`;
    case "mailto": return `${name} (a mailto: link)`;
    case "tel": return `${name} (a tel: link)`;
    case "external": return `${name} (to another site)`;
    case "other": return `${name} (a link with no page target)`;
  }
}

/** A page's links by region and identity, each at the index (in the page's links) of its first link there. */
type FirstLinks = Map<string, Map<string, number>>;

function firstLinksOf(links: LinkFact[]): FirstLinks {
  const regions: FirstLinks = new Map();
  links.forEach((link, index) => {
    const identity = linkIdentity(link);
    if (identity === undefined) return;
    const inRegion = regions.get(link.region) ?? new Map<string, number>();
    regions.set(link.region, inRegion);
    if (!inRegion.has(identity)) inRegion.set(identity, index);
  });
  return regions;
}

/** Each help mechanism, as its first link seen, and the pages it is on. */
function helpMechanisms(site: SiteView): Map<string, { link: LinkFact; pages: Set<string> }> {
  const help = new Map<string, { link: LinkFact; pages: Set<string> }>();
  for (const page of site.fetched) {
    for (const link of page.links) {
      const identity = linkIdentity(link);
      if (identity === undefined || !isHelpLink(link)) continue;
      const entry = help.get(identity) ?? { link, pages: new Set<string>() };
      help.set(identity, entry);
      entry.pages.add(page.id);
    }
  }
  return help;
}

export const consistentHelp: SiteCheck = {
  ruleId: RULE.id,
  ruleVersion: RULE.version,
  criterion: RULE.criterion,
  emits: ["pass", "suspected_failure", "inconclusive"],
  run(site) {
    if (site.fetched.length < 2) return [tooFewPages(RULE, site, EXPECTED, CONFIDENCE)];
    const result = (over: Pick<SiteCheckResult, "verdict" | "subject" | "pages" | "observed" | "evidence">): SiteCheckResult => ({
      ruleId: RULE.id, ruleVersion: RULE.version, criteria: [RULE.criterion], expected: EXPECTED, assumptions: [], confidence: CONFIDENCE, strength: "dom", ...over,
    });
    const results: SiteCheckResult[] = [];
    const firstLinks = new Map(site.fetched.map((page) => [page.id, firstLinksOf(page.links)]));
    const linksOf = new Map(site.fetched.map((page) => [page.id, page.links]));
    const at = (page: string, region: string, identity: string) => firstLinks.get(page)!.get(region)?.get(identity);

    for (const [identity, { link, pages: on }] of helpMechanisms(site)) {
      if (on.size < 2) continue;
      const name = describe(link);
      const subject = `the help mechanism ${identity}`;
      // Only the parts of a page that repeat are compared, as by 3.2.3 and 3.2.4. Help in the main
      // content as well is extra help, which 3.2.6 allows; help only there is left to a person.
      const placed = inCrawlOrder(site, on).map((page) => ({
        page,
        regions: [...firstLinks.get(page)!].filter(([region, links]) => !isContentRegion(region) && links.has(identity)).map(([region]) => region).sort().join("; "),
      }));
      const repeated = placed.filter(({ regions }) => regions !== "");
      const contentOnly = placed.filter(({ regions }) => regions === "").map(({ page }) => page);

      if (repeated.length >= 2) {
        const { value, reference, deviating: moved } = majority(repeated.map(({ page, regions }) => ({ page, value: regions })));
        // On the pages with the usual landmarks, pair by pair as by 3.2.3: does the mechanism come
        // before or after each other link of the landmark that two or more of them have? So a link
        // one page adds or lacks never moves it; only the order of what both pages have does.
        const usual = repeated.filter(({ regions }) => regions === value).map(({ page }) => page);
        const reordered = new Map<string, string>();
        for (const region of value.split("; ")) {
          const others = new Set(usual.flatMap((page) => [...firstLinks.get(page)!.get(region)!.keys()]));
          others.delete(identity);
          for (const other of [...others].sort()) {
            const values = usual
              .filter((page) => at(page, region, other) !== undefined)
              .map((page) => ({ page, value: at(page, region, identity)! < at(page, region, other)! ? "before" : "after" }));
            if (values.length < 2) continue;
            const pair = majority(values);
            for (const page of pair.deviating) {
              if (reordered.has(page)) continue;
              const neighbour = describe(linksOf.get(page)![at(page, region, other)!]!);
              reordered.set(page, `on ${page} it comes ${pair.value === "before" ? "after" : "before"} ${neighbour} in ${region}, not ${pair.value} it as on ${pair.reference}`);
            }
          }
        }
        const deviating = inCrawlOrder(site, [...moved, ...reordered.keys()]);
        if (deviating.length === 0) {
          const pages = repeated.map(({ page }) => page);
          results.push(result({ verdict: "pass", subject, pages, observed: `${name} is in ${value}, in the same order relative to the repeated links there, on every page that has it there.`, evidence: evidenceOfPages(site, pages) }));
        } else {
          const regionsOf = new Map(repeated.map(({ page, regions }) => [page, regions]));
          const elsewhere = deviating.map((page) => reordered.get(page) ?? `on ${page} it is in ${regionsOf.get(page)}`).join("; ");
          results.push(result({
            verdict: "suspected_failure",
            subject,
            pages: deviating,
            observed: `${name} is in ${value} on most pages (first: ${reference}), but ${elsewhere}.`,
            evidence: evidenceOfPages(site, [...deviating, reference]),
          }));
        }
      }
      if (contentOnly.length > 0) {
        const other = repeated[0];
        results.push(result({
          verdict: "inconclusive",
          subject: `${subject} in the main content`,
          pages: contentOnly,
          observed: `${name} is only in the main content on ${pageList(contentOnly)}${other !== undefined ? `, and in ${other.regions} on ${other.page}` : ""}; the main content differs from page to page and isn't compared, so a person checks.`,
          evidence: evidenceOfPages(site, other !== undefined ? [...contentOnly, other.page] : contentOnly),
        }));
      }
    }

    const ambiguous = site.fetched.filter((page) => page.links.some((link) => isHelpLink(link) && scrubbedTarget(link) !== undefined)).map((page) => page.id);
    if (ambiguous.length > 0) {
      results.push(result({
        verdict: "inconclusive",
        subject: "help links to an ambiguous page id",
        pages: ambiguous,
        observed: `A help link on ${pageList(ambiguous)} goes to a page id with a scrub marker, which may stand for more than one page, so it can't be matched across pages; a person checks.`,
        evidence: evidenceOfPages(site, ambiguous),
      }));
    }
    if (results.length > 0) return results;

    const all = site.fetched.map((page) => page.id);
    const recognised = site.fetched.some((page) => page.links.some(isHelpLink));
    results.push(result({
      verdict: "inconclusive",
      subject: "the site",
      pages: all,
      observed: recognised
        ? "Each help link recognised is on one page only, so there is nothing to compare; help in a widget, a form or another language isn't recognised, so a person checks."
        : "No help mechanism was recognised on any page: only mailto: and tel: links and a short English list of link names are, so help in a widget, a form or another language needs a person to check.",
      evidence: evidenceOfPages(site, all),
    }));
    return results;
  },
};
