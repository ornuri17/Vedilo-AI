// 2.4.5 Multiple Ways (decision 0043, point 6; decision 0044). Each fetched page needs two or more
// ways to reach it: a navigation link on another page, search, a page that links to all pages, or a
// link in the content of another page. Each link counts as one way only: a link outside the main
// content is navigation; a link in the content is "a page that links to all pages" when its page
// links to every other page from its content, and a content link otherwise. A link to a page id
// with a scrub marker never counts, and a crawl the cap cut is inconclusive: a page not seen may
// link to any page.

import { isScrubbedPageId } from "@ally-ai/capture";
import {
  PLACEHOLDER_SITE_RULES,
  evidenceOfPages,
  isContentRegion,
  pageList,
  regionRoles,
  tooFewPages,
  type FetchedPage,
  type SiteCheck,
  type SiteCheckResult,
  type SiteView,
} from "./types.ts";

const RULE = PLACEHOLDER_SITE_RULES.ways;
const CONFIDENCE = 0.7;
const EXPECTED = "Every page can be reached in at least two ways: navigation links, search, a page that links to all pages, or links in the content of other pages.";
const ASSUMPTIONS = ["The page is not a step in a process, which 2.4.5 exempts.", "A search on any page of the site searches the whole site."];

type Way = "navigation" | "search" | "all-pages" | "content";
const WAY_TEXT: Record<Way, string> = {
  navigation: "a navigation link",
  search: "search",
  "all-pages": "a page that links to all pages",
  content: "a link in the content",
};

/**
 * Whether a page links to every other page of the list from its content: "yes"; "maybe" when it
 * does only if an id with a scrub marker stands for the page of the list; "no" otherwise.
 */
function linksToAll(page: FetchedPage, site: SiteView): "yes" | "maybe" | "no" {
  const targets = new Set(page.links.flatMap((link) => (isContentRegion(link.region) && link.target.kind === "page" ? [link.target.page] : [])));
  const others = site.pages.filter((other) => other.id !== page.id);
  if (!others.every((other) => targets.has(other.id))) return "no";
  return others.some((other) => isScrubbedPageId(other.id)) ? "maybe" : "yes";
}

export const multipleWays: SiteCheck = {
  ruleId: RULE.id,
  ruleVersion: RULE.version,
  criterion: RULE.criterion,
  emits: ["pass", "suspected_failure", "inconclusive"],
  run(site) {
    if (site.fetched.length < 2) return [tooFewPages(RULE, site, EXPECTED, CONFIDENCE)];
    const result = (over: Pick<SiteCheckResult, "verdict" | "subject" | "pages" | "observed" | "evidence">): SiteCheckResult => ({
      ruleId: RULE.id, ruleVersion: RULE.version, criteria: [RULE.criterion], expected: EXPECTED, assumptions: ASSUMPTIONS, confidence: CONFIDENCE, strength: "dom", ...over,
    });
    const all = site.fetched.map((page) => page.id);
    if (site.truncated) {
      return [result({
        verdict: "inconclusive",
        subject: "the site",
        pages: all,
        observed: `The page cap cut the crawl after ${all.length} pages, so pages that weren't fetched may link to any page; a person checks.`,
        evidence: evidenceOfPages(site, all),
      })];
    }

    const index = new Map(site.fetched.map((page) => [page.id, linksToAll(page, site)]));
    const searchOn = site.fetched.find((page) => page.search || page.links.some((link) => regionRoles(link.region).includes("search")));
    const unfetched = site.pages.filter((page) => !page.fetched).map((page) => page.id);

    return site.fetched.map((target): SiteCheckResult => {
      const subject = `the ways to ${target.id}`;
      if (isScrubbedPageId(target.id)) {
        return result({
          verdict: "inconclusive",
          subject,
          pages: [target.id],
          observed: `${target.id} has a scrub marker in its id and may stand for more than one page, so links to it can't be counted; a person checks.`,
          evidence: evidenceOfPages(site, [target.id]),
        });
      }
      // The ways there are for sure (fewest) and if every "maybe" index page is one (most), each with a page it was seen on.
      const fewest = new Map<Way, string>();
      const most = new Map<Way, string>();
      const add = (way: Way, from: string, into: Map<Way, string>[]) => {
        for (const ways of into) if (!ways.has(way)) ways.set(way, from);
      };
      if (searchOn) add("search", searchOn.id, [fewest, most]);
      for (const source of site.fetched) {
        if (source.id === target.id) continue;
        for (const link of source.links) {
          if (link.target.kind !== "page" || link.target.page !== target.id) continue;
          if (!isContentRegion(link.region)) add("navigation", source.id, [fewest, most]);
          else if (index.get(source.id) === "yes") add("all-pages", source.id, [fewest, most]);
          else if (index.get(source.id) === "no") add("content", source.id, [fewest, most]);
          else {
            add("content", source.id, [fewest]);
            add("all-pages", source.id, [most]);
          }
        }
      }
      const found = [...fewest].map(([way, from]) => (way === "search" ? `search (on ${from})` : `${WAY_TEXT[way]} on ${from}`));
      const ways = found.length === 0 ? "no way" : `${found.length} way${found.length === 1 ? "" : "s"} (${found.join("; ")})`;
      const linking = [...new Set([...most.values()])];
      if (fewest.size >= 2) {
        return result({ verdict: "pass", subject, pages: [target.id], observed: `${target.id} can be reached in ${ways}.`, evidence: evidenceOfPages(site, [target.id, ...linking]) });
      }
      if (most.size >= 2 || unfetched.length > 0) {
        const why = most.size >= 2
          ? "a page that may link to all pages counts as a second way only if an id with a scrub marker stands for one page"
          : `robots.txt kept ${pageList(unfetched)} from the crawl, and a page not fetched may link to it`;
        return result({ verdict: "inconclusive", subject, pages: [target.id], observed: `${target.id} can be reached in ${ways}, but ${why}; a person checks.`, evidence: evidenceOfPages(site, [target.id, ...linking]) });
      }
      return result({
        verdict: "suspected_failure",
        subject,
        pages: [target.id],
        observed: `${target.id} can be reached in ${ways}, counting the links of all ${all.length} pages fetched${searchOn ? "" : "; no page has a search"}.`,
        evidence: evidenceOfPages(site, [target.id, ...linking]),
      });
    });
  },
};
