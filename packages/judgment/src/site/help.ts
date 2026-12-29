// 3.2.6 Consistent Help (decision 0043, point 6; decision 0044). A help mechanism is a mailto: or
// tel: link, or a link whose name is in the short English list below. Each one repeated on two or
// more pages is compared by its region and its place among the region's repeated links; the pages
// that put it somewhere else than most pages do deviate. No help recognised is inconclusive: the
// help may be a widget, a form or in another language, so a person checks.

import type { LinkFact } from "@ally-ai/shared";
import {
  PLACEHOLDER_SITE_RULES,
  cleanTarget,
  comparable,
  evidenceOfPages,
  inCrawlOrder,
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

/** Where each help link of a page is: its region and how many repeated links of that region come before it. */
function placesOf(site: SiteView): Map<string, { page: string; link: LinkFact; place: string }[]> {
  // region -> link identity -> pages it is on, to tell repeated links from ones of a single page.
  const seenOn = new Map<string, Map<string, Set<string>>>();
  for (const page of site.fetched) {
    for (const link of page.links) {
      const identity = linkIdentity(link);
      if (identity === undefined) continue;
      const inRegion = seenOn.get(link.region) ?? new Map<string, Set<string>>();
      seenOn.set(link.region, inRegion.set(identity, (inRegion.get(identity) ?? new Set()).add(page.id)));
    }
  }
  const repeated = (region: string, identity: string | undefined) =>
    identity !== undefined && (seenOn.get(region)?.get(identity)?.size ?? 0) >= 2;

  const places = new Map<string, { page: string; link: LinkFact; place: string }[]>();
  for (const page of site.fetched) {
    const before = new Map<string, number>();
    for (const link of page.links) {
      const identity = linkIdentity(link);
      if (isHelpLink(link) && identity !== undefined) {
        const place = `${link.region}, after ${before.get(link.region) ?? 0} repeated links`;
        places.set(identity, [...(places.get(identity) ?? []), { page: page.id, link, place }]);
      }
      if (repeated(link.region, identity)) before.set(link.region, (before.get(link.region) ?? 0) + 1);
    }
  }
  return places;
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

    for (const [identity, entries] of placesOf(site)) {
      // A page with the mechanism twice (header and footer) has both places in its value.
      const byPage = new Map<string, string[]>();
      for (const { page, place } of entries) byPage.set(page, [...(byPage.get(page) ?? []), place]);
      if (byPage.size < 2) continue;
      const values = inCrawlOrder(site, byPage.keys()).map((page) => ({ page, value: byPage.get(page)!.sort().join("; ") }));
      const { value, reference, deviating } = majority(values);
      const name = describe(entries[0]!.link);
      const subject = `the help mechanism ${identity}`;
      if (deviating.length === 0) {
        results.push(result({ verdict: "pass", subject, pages: values.map(({ page }) => page), observed: `${name} is in ${value} on every page that has it.`, evidence: evidenceOfPages(site, values.map(({ page }) => page)) }));
        continue;
      }
      const elsewhere = deviating.map((page) => `on ${page} it is in ${byPage.get(page)!.join("; ")}`).join("; ");
      results.push(result({
        verdict: "suspected_failure",
        subject,
        pages: deviating,
        observed: `${name} is in ${value} on most pages (first: ${reference}), but ${elsewhere}.`,
        evidence: evidenceOfPages(site, [...deviating, reference]),
      }));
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
