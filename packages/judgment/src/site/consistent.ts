// 3.2.3 Consistent Navigation and 3.2.4 Consistent Identification (decision 0043, point 6; decision
// 0044). Both compare the links of each landmark outside the main content, the parts of a page that
// repeat, and match links by their target page, never by name: so a renamed link is a 3.2.4 finding
// and never a 3.2.3 one. Help links are left to 3.2.6 by 3.2.3. A target id with a scrub marker may
// stand for more than one page, so it never matches links; where a verdict would need it, the
// result is inconclusive.

import { isScrubbedPageId } from "@ally-ai/capture";
import type { LinkFact } from "@ally-ai/shared";
import { isHelpLink } from "./help.ts";
import {
  PLACEHOLDER_SITE_RULES,
  cleanTarget,
  comparable,
  evidenceOfPages,
  isContentRegion,
  majority,
  pageList,
  scrubbedTarget,
  tooFewPages,
  type SiteCheck,
  type SiteCheckResult,
  type SiteRuleStandIn,
  type SiteView,
} from "./types.ts";

/** The links of each region outside the main content, per fetched page that has links there, in crawl order. */
function regionLinks(site: SiteView): Map<string, { page: string; links: LinkFact[] }[]> {
  const regions = new Map<string, { page: string; links: LinkFact[] }[]>();
  for (const page of site.fetched) {
    const own = new Map<string, LinkFact[]>();
    for (const link of page.links) {
      if (isContentRegion(link.region)) continue;
      own.set(link.region, [...(own.get(link.region) ?? []), link]);
    }
    for (const [region, links] of own) regions.set(region, [...(regions.get(region) ?? []), { page: page.id, links }]);
  }
  return regions;
}

function resultFor(rule: SiteRuleStandIn, expected: string, confidence: number) {
  return (over: Pick<SiteCheckResult, "verdict" | "subject" | "pages" | "observed" | "evidence">): SiteCheckResult => ({
    ruleId: rule.id, ruleVersion: rule.version, criteria: [rule.criterion], expected, assumptions: [], confidence, strength: "dom", ...over,
  });
}

const NAV = PLACEHOLDER_SITE_RULES.navigation;
const NAV_EXPECTED = "Links repeated in a landmark on several pages come in the same relative order on each.";

export const consistentNavigation: SiteCheck = {
  ruleId: NAV.id,
  ruleVersion: NAV.version,
  criterion: NAV.criterion,
  emits: ["pass", "suspected_failure", "inconclusive"],
  run(site) {
    if (site.fetched.length < 2) return [tooFewPages(NAV, site, NAV_EXPECTED, 0.7)];
    const result = resultFor(NAV, NAV_EXPECTED, 0.7);
    const results: SiteCheckResult[] = [];

    for (const [region, entries] of regionLinks(site)) {
      // Each page's targets in this region, at their first place, help links left to 3.2.6.
      const orders = entries.map(({ page, links }) => {
        const first = new Map<string, { index: number; name: string }>();
        links.filter((link) => !isHelpLink(link)).forEach((link, index) => {
          const target = cleanTarget(link);
          if (target !== undefined && !first.has(target)) first.set(target, { index, name: link.name });
        });
        return { page, first };
      });
      const onPages = new Map<string, number>();
      for (const { first } of orders) for (const target of first.keys()) onPages.set(target, (onPages.get(target) ?? 0) + 1);
      const repeated = [...onPages].filter(([, count]) => count >= 2).map(([target]) => target).sort();

      // Every pair of repeated targets two or more pages both have: which comes first, on most pages.
      const deviating = new Set<string>();
      const compared = new Set<string>();
      let reference: string | undefined;
      for (let a = 0; a < repeated.length; a++) {
        for (let b = a + 1; b < repeated.length; b++) {
          const values = orders
            .filter(({ first }) => first.has(repeated[a]!) && first.has(repeated[b]!))
            .map(({ page, first }) => ({ page, value: first.get(repeated[a]!)!.index < first.get(repeated[b]!)!.index ? "a" : "b" }));
          if (values.length < 2) continue;
          values.forEach(({ page }) => compared.add(page));
          const pair = majority(values);
          if (pair.deviating.length > 0) reference ??= pair.reference;
          pair.deviating.forEach((page) => deviating.add(page));
        }
      }
      const ambiguous = entries.filter(({ links }) => links.some((link) => !isHelpLink(link) && scrubbedTarget(link) !== undefined)).map(({ page }) => page);
      if (compared.size === 0 && ambiguous.length < 2) continue;

      const subject = `the links of ${region}`;
      const sequence = (page: string) => {
        const { first } = orders.find((order) => order.page === page)!;
        return [...first].filter(([target]) => repeated.includes(target)).sort(([, x], [, y]) => x.index - y.index).map(([target, { name }]) => `"${name}" (${target})`).join(", ");
      };
      if (deviating.size > 0) {
        const pages = orders.map(({ page }) => page).filter((page) => deviating.has(page));
        results.push(result({
          verdict: "suspected_failure",
          subject,
          pages,
          observed: `In ${region}, the repeated links come in a different order on ${pageList(pages)} than on most pages. On ${reference}: ${sequence(reference!)}. ${pages.slice(0, 3).map((page) => `On ${page}: ${sequence(page)}.`).join(" ")}`,
          evidence: evidenceOfPages(site, [...pages, reference!]),
        }));
      } else if (ambiguous.length >= 2) {
        results.push(result({
          verdict: "inconclusive",
          subject,
          pages: ambiguous,
          observed: `In ${region}, links on ${pageList(ambiguous)} go to a page id with a scrub marker, which may stand for more than one page, so their order can't be compared; a person checks.`,
          evidence: evidenceOfPages(site, ambiguous),
        }));
      } else {
        const pages = orders.map(({ page }) => page).filter((page) => compared.has(page));
        results.push(result({ verdict: "pass", subject, pages, observed: `In ${region}, the repeated links come in the same relative order on ${pageList(pages)}.`, evidence: evidenceOfPages(site, pages) }));
      }
    }
    return results.length > 0 ? results : [noRepeatedLinks(result, site, "the order of the navigation can't be compared")];
  },
};

const ID = PLACEHOLDER_SITE_RULES.identification;
const ID_EXPECTED = "Links to one page in a landmark repeated on several pages have the same name on each.";

export const consistentIdentification: SiteCheck = {
  ruleId: ID.id,
  ruleVersion: ID.version,
  criterion: ID.criterion,
  emits: ["pass", "suspected_failure", "inconclusive"],
  run(site) {
    if (site.fetched.length < 2) return [tooFewPages(ID, site, ID_EXPECTED, 0.7)];
    const result = resultFor(ID, ID_EXPECTED, 0.7);
    const results: SiteCheckResult[] = [];

    for (const [region, entries] of regionLinks(site)) {
      // target -> page -> the names its links to that target have there.
      const names = new Map<string, Map<string, Set<string>>>();
      for (const { page, links } of entries) {
        for (const link of links) {
          const target = cleanTarget(link) ?? scrubbedTarget(link);
          if (target === undefined) continue;
          const byPage = names.get(target) ?? new Map<string, Set<string>>();
          names.set(target, byPage.set(page, (byPage.get(page) ?? new Set()).add(link.name)));
        }
      }
      for (const [target, byPage] of names) {
        if (byPage.size < 2) continue;
        const named = (page: string) => [...byPage.get(page)!].map((name) => `"${name}"`).join(" and ");
        const namesOn = new Map([...byPage].map(([page, set]) => [page, new Set([...set].map(comparable))]));
        const { reference } = majority([...namesOn].map(([page, set]) => ({ page, value: [...set].sort().join("\n") })));
        // A page deviates only for a rename: it uses a name the reference page doesn't and lacks one
        // the reference page uses. Dropping or adding one of two links to the target (a logo and a
        // "Home" link) keeps the names the target has, so it is consistent, as 3.2.3 lets links come and go.
        const usual = namesOn.get(reference)!;
        const deviating = [...namesOn]
          .filter(([, set]) => [...set].some((name) => !usual.has(name)) && [...usual].some((name) => !set.has(name)))
          .map(([page]) => page);
        const pages = [...namesOn.keys()];
        const subject = `links to ${target} in ${region}`;
        if (isScrubbedPageId(target)) {
          if (deviating.length === 0) continue;
          results.push(result({
            verdict: "inconclusive",
            subject,
            pages,
            observed: `In ${region}, links to ${target} have different names on different pages, but the id has a scrub marker and may stand for more than one page; a person checks.`,
            evidence: evidenceOfPages(site, pages),
          }));
        } else if (deviating.length > 0) {
          results.push(result({
            verdict: "suspected_failure",
            subject,
            pages: deviating,
            observed: `In ${region}, the link to ${target} is named ${named(reference)} on most pages (first: ${reference}), but ${deviating.slice(0, 3).map((page) => `${named(page)} on ${page}`).join(", ")}${deviating.length > 3 ? ` and differently on ${deviating.length - 3} more` : ""}.`,
            evidence: evidenceOfPages(site, [...deviating, reference]),
          }));
        } else {
          results.push(result({ verdict: "pass", subject, pages, observed: `In ${region}, the link to ${target} is named ${named(reference)} on most pages (first: ${reference}), and no page of ${pageList(pages)} gives it a name in place of those.`, evidence: evidenceOfPages(site, pages) }));
        }
      }
    }
    return results.length > 0 ? results : [noRepeatedLinks(result, site, "link names can't be compared")];
  },
};

function noRepeatedLinks(result: ReturnType<typeof resultFor>, site: SiteView, consequence: string): SiteCheckResult {
  const pages = site.fetched.map((page) => page.id);
  return result({
    verdict: "inconclusive",
    subject: "the site",
    pages,
    observed: `No landmark outside the main content holds links to the same page on two or more pages, so ${consequence}; a person checks.`,
    evidence: evidenceOfPages(site, pages),
  });
}
