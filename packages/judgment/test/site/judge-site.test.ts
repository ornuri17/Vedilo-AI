// The site checks on synthetic pages (decision 0044): link facts built here, no browser. A base
// site is consistent, with search and a help link on every page; each case changes one thing.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findingSchema, type LinkFact, type LinkTarget } from "@ally-ai/shared";
import { HELP_LINK_NAMES, PLACEHOLDER_SITE_RULES, SITE_CHECKS, isHelpLink, judgeSite, siteView, type SiteCheck, type SitePageInput } from "../../src/index.ts";

type Link = [name: string, target: string];
type Regions = Record<string, Link[]>;

const targetOf = (target: string): LinkTarget => {
  if (target === "mailto:" || target === "tel:") return { kind: target.slice(0, -1) as "mailto" | "tel" };
  if (target === "external" || target === "other") return { kind: target };
  return { kind: "page", page: target };
};

/** A fetched page: its regions in document order, each with its links in order. */
function page(id: string, regions: Regions, options: { search?: boolean } = {}): SitePageInput {
  const links: LinkFact[] = Object.entries(regions).flatMap(([region, list]) =>
    list.map(([name, target], position) => ({ key: `${id}:${region}:${position}`, name, region, position, target: targetOf(target) })),
  );
  return { page: { id, fetched: true }, links, evidence: [{ kind: "tree_diff", ref: `site/tree${id === "/" ? "/home" : id}.json` }], search: options.search ?? true };
}

const NAV = "banner/navigation[Main]";
const NAV_LINKS: Link[] = [["Home", "/"], ["Pricing", "/pricing"], ["Docs", "/docs"], ["About", "/about"]];
const FOOTER: Link[] = [["Privacy", "/privacy"], ["Contact us", "mailto:"]];
const CONTENT: Record<string, Link[]> = {
  "/": [["See our plans", "/pricing"], ["Read the docs", "/docs"]],
  "/pricing": [["Compare plans", "/docs"]],
  "/docs": [["Getting started", "/about"]],
  "/about": [["Back to the start", "/"]],
};
const IDS = Object.keys(CONTENT);

/** The consistent site, with one page's regions replaced or one region of every page changed. */
function site(change: (id: string, regions: Regions) => Regions = (_, regions) => regions): SitePageInput[] {
  return IDS.map((id) => page(id, change(id, { [NAV]: NAV_LINKS, main: CONTENT[id]!, contentinfo: FOOTER })));
}

const judged = (pages: SitePageInput[], truncated = false) => judgeSite({ runId: "site-run", pages, truncated });
const failing = (pages: SitePageInput[], truncated = false) =>
  judged(pages, truncated).findings.filter((finding) => finding.verdict === "suspected_failure").map((finding) => ({ wcag: finding.wcag, pages: finding.pages }));
const verdictsFor = (pages: SitePageInput[], criterion: string, truncated = false) =>
  judged(pages, truncated).results.filter((result) => result.criteria.includes(criterion)).map((result) => result.verdict);

describe("judgeSite", () => {
  it("gives a consistent site no finding and no failing verdict, and a pass for each criterion", () => {
    const { findings, results } = judged(site());
    expect(findings).toEqual([]);
    expect(new Set(results.map((result) => result.verdict))).toEqual(new Set(["pass"]));
    for (const criterion of ["2.4.5", "3.2.3", "3.2.4", "3.2.6"]) expect(verdictsFor(site(), criterion)).toContain("pass");
  });

  it("gives a one-page site inconclusive for each criterion, never a pass", () => {
    const { findings, results } = judged([page("/", { [NAV]: NAV_LINKS, contentinfo: FOOTER })]);
    expect(results.map((result) => [result.criteria[0], result.verdict])).toEqual([
      ["3.2.3", "inconclusive"], ["3.2.4", "inconclusive"], ["3.2.6", "inconclusive"], ["2.4.5", "inconclusive"],
    ]);
    expect(findings.map((finding) => finding.verdict)).toEqual(["inconclusive", "inconclusive", "inconclusive", "inconclusive"]);
    expect(findings[0]!.observed).toMatch(/a person checks/);
  });

  it("gives 3.2.6 only for a help link that moves to another landmark on one page", () => {
    const pages = site((id, regions) => (id === "/docs" ? { banner: [["Contact us", "mailto:"]], ...regions, contentinfo: [["Privacy", "/privacy"]] } : regions));
    expect(failing(pages)).toEqual([{ wcag: ["3.2.6"], pages: ["/docs"] }]);
    const finding = judged(pages).findings[0]!;
    expect(finding.observed).toMatch(/"Contact us" \(a mailto: link\) is in contentinfo on most pages \(first: \/\), but on \/docs it is in banner/);
  });

  it("gives 3.2.6 only for a help link that moves inside the navigation on one page", () => {
    const withHelp: Link[] = [...NAV_LINKS, ["Help", "/help"]];
    const pages = site((id, regions) => ({ ...regions, [NAV]: id === "/pricing" ? [["Help", "/help"], ...NAV_LINKS] : withHelp }));
    expect(failing(pages)).toEqual([{ wcag: ["3.2.6"], pages: ["/pricing"] }]);
  });

  it("lets a page have its help in the main content as well, without firing 3.2.6", () => {
    const pages = site((id, regions) => (id === "/docs" ? { ...regions, main: [...regions.main!, ["Contact us", "/contact"], ["Email support", "mailto:"]], contentinfo: [...FOOTER, ["Contact us", "/contact"]] } : { ...regions, contentinfo: [...FOOTER, ["Contact us", "/contact"]] }));
    expect(failing(pages)).toEqual([]);
    expect(verdictsFor(pages, "3.2.6")).toEqual(["pass", "pass"]);
  });

  it("gives 3.2.6 inconclusive, not a failure, for a page that has its help only in the main content", () => {
    const pages = site((id, regions) => (id === "/docs" ? { ...regions, main: [...regions.main!, ["Contact us", "mailto:"]], contentinfo: [["Privacy", "/privacy"]] } : regions));
    expect(failing(pages)).toEqual([]);
    const finding = judged(pages).findings.find((item) => item.wcag.includes("3.2.6"))!;
    expect(finding).toMatchObject({ verdict: "inconclusive", pages: ["/docs"] });
    expect(finding.observed).toMatch(/only in the main content on \/docs, and in contentinfo on \/;.*a person checks/);
  });

  it("lets a page lack a navigation link before the help link without firing 3.2.6", () => {
    const withHelp: Link[] = [...NAV_LINKS, ["Help", "/help"]];
    const pages = site((id, regions) => ({ ...regions, [NAV]: id === "/about" ? withHelp.filter(([, target]) => target !== "/about") : id === "/pricing" ? withHelp.filter(([, target]) => target !== "/pricing") : withHelp }));
    expect(failing(pages)).toEqual([]);
    expect(verdictsFor(pages, "3.2.6")).toContain("pass");
  });

  it("names the link the help mechanism moved past when it changes order inside a landmark", () => {
    const withHelp: Link[] = [...NAV_LINKS.slice(0, 3), ["Help", "/help"], NAV_LINKS[3]!];
    const pages = site((id, regions) => ({ ...regions, [NAV]: id === "/docs" ? [...NAV_LINKS.slice(0, 2), ["Help", "/help"], ...NAV_LINKS.slice(2)] : withHelp }));
    expect(failing(pages)).toEqual([{ wcag: ["3.2.6"], pages: ["/docs"] }]);
    expect(judged(pages).findings[0]!.observed).toBe(`"Help" (to /help) is in ${NAV} on most pages (first: /), but on /docs it comes before "Docs" (to /docs) in ${NAV}, not after it as on /.`);
  });

  it("lets a page drop or add one of two links to a target without firing 3.2.4, and still fires on a rename", () => {
    const banner = (links: Link[]): Regions => ({ banner: links, [NAV]: NAV_LINKS, main: [], contentinfo: FOOTER });
    const both: Link[] = [["Acme", "/"], ["Home", "/"]];
    const dropped = IDS.map((id) => page(id, banner(id === "/docs" ? [["Acme", "/"]] : both)));
    expect(failing(dropped)).toEqual([]);
    const added = IDS.map((id) => page(id, banner(id === "/docs" ? both : [["Acme", "/"]])));
    expect(failing(added)).toEqual([]);
    const renamed = IDS.map((id) => page(id, banner(id === "/docs" ? [["Acme", "/"], ["Start", "/"]] : both)));
    expect(failing(renamed)).toEqual([{ wcag: ["3.2.4"], pages: ["/docs"] }]);
  });

  it("gives 3.2.4 only, not 3.2.3, for a navigation item renamed on one page", () => {
    const renamed = NAV_LINKS.map(([name, target]): Link => (target === "/pricing" ? ["Plans", target] : [name, target]));
    const pages = site((id, regions) => (id === "/about" ? { ...regions, [NAV]: renamed } : regions));
    expect(failing(pages)).toEqual([{ wcag: ["3.2.4"], pages: ["/about"] }]);
    expect(judged(pages).findings[0]!.observed).toBe(`In ${NAV}, the link to /pricing is named "Pricing" on most pages (first: /), but "Plans" on /about.`);
  });

  it("gives 3.2.3 only for the navigation links in a different order on one page", () => {
    const reordered: Link[] = [NAV_LINKS[0]!, NAV_LINKS[2]!, NAV_LINKS[1]!, NAV_LINKS[3]!];
    const pages = site((id, regions) => (id === "/docs" ? { ...regions, [NAV]: reordered } : regions));
    expect(failing(pages)).toEqual([{ wcag: ["3.2.3"], pages: ["/docs"] }]);
    expect(judged(pages).findings[0]!.observed).toMatch(/On \/: "Home" \(\/\), "Pricing" \(\/pricing\), "Docs" \(\/docs\), "About" \(\/about\)\. On \/docs: "Home" \(\/\), "Docs" \(\/docs\), "Pricing" \(\/pricing\)/);
  });

  it("lets a page add or drop a navigation link without firing 3.2.3, and ignores names and case", () => {
    const pages = site((id, regions) => {
      if (id === "/docs") return { ...regions, [NAV]: [...NAV_LINKS.slice(0, 2), ["API", "/api"], ...NAV_LINKS.slice(2)] };
      if (id === "/about") return { ...regions, [NAV]: NAV_LINKS.filter(([, target]) => target !== "/docs").map(([name, target]): Link => [name.toUpperCase(), target]) };
      return regions;
    });
    expect(failing(pages)).toEqual([]);
  });

  it("names the second page on a tie of two pages, since the first in crawl order wins", () => {
    const pages = site((id, regions) => (id === "/pricing" ? { ...regions, [NAV]: [...NAV_LINKS].reverse() } : regions)).slice(0, 2);
    expect(failing(pages)).toEqual([{ wcag: ["3.2.3"], pages: ["/pricing"] }]);
  });

  it("never compares the main content or links outside every landmark", () => {
    const pages = site((id, regions) => ({ ...regions, main: id === "/docs" ? [["B", "/b"], ["A", "/a"]] : [["A", "/a"], ["Other name", "/b"]], document: id === "/" ? [["X", "/x"], ["Y", "/y"]] : [["Y", "/y"], ["X", "/x"]] }));
    expect(failing(pages)).toEqual([]);
  });

  it("gives 3.2.6 inconclusive, never a pass, when no help mechanism is recognised", () => {
    const pages = site((_, regions) => ({ ...regions, contentinfo: [["Privacy", "/privacy"]] }));
    expect(verdictsFor(pages, "3.2.6")).toEqual(["inconclusive"]);
    const finding = judged(pages).findings.find((item) => item.wcag.includes("3.2.6"))!;
    expect(finding).toMatchObject({ verdict: "inconclusive", pages: IDS });
    expect(finding.observed).toMatch(/No help mechanism was recognised.*a person to check/);
    expect(failing(pages)).toEqual([]);
  });

  it("recognises mailto: and tel: links and the generic English names, whole and ignoring case", () => {
    const link = (name: string, target: string): LinkFact => ({ key: "k", name, region: "contentinfo", position: 0, target: targetOf(target) });
    expect(isHelpLink(link("Email", "mailto:"))).toBe(true);
    expect(isHelpLink(link("Call", "tel:"))).toBe(true);
    expect(isHelpLink(link("Help Center", "external"))).toBe(true);
    expect(isHelpLink(link(" Need help? ", "/help"))).toBe(true);
    expect(isHelpLink(link("Helpful tips", "/tips"))).toBe(false);
    expect(HELP_LINK_NAMES.every((name) => name === name.toLowerCase())).toBe(true);
  });

  describe("2.4.5", () => {
    // No search; /hidden is linked only from the content of /about.
    const noSearch = () => [...site((id, regions) => (id === "/about" ? { ...regions, main: [...regions.main!, ["A hidden page", "/hidden"]] } : regions)), page("/hidden", { [NAV]: NAV_LINKS, contentinfo: FOOTER })]
      .map((input) => ({ ...input, search: false }));

    it("gives 2.4.5 only for a page reachable by one way only", () => {
      expect(failing(noSearch())).toEqual([{ wcag: ["2.4.5"], pages: ["/hidden"] }]);
      const finding = judged(noSearch()).findings[0]!;
      expect(finding.observed).toBe("/hidden can be reached in 1 way (a link in the content on /about), counting the links of all 5 pages fetched; no page has a search.");
      expect(finding.assumptions).toContain("The page is not a step in a process, which 2.4.5 exempts.");
    });

    it("gives 2.4.5 inconclusive, and no failure, for a crawl the cap cut", () => {
      expect(verdictsFor(noSearch(), "2.4.5", true)).toEqual(["inconclusive"]);
      expect(failing(noSearch(), true)).toEqual([]);
      const cut = [...noSearch(), { page: { id: "/more", fetched: false, notFetchedReason: "cap" as const } }];
      expect(verdictsFor(cut, "2.4.5")).toEqual(["inconclusive"]);
    });

    it("is inconclusive, not a failure, for a page with one way when robots.txt kept a page from the crawl", () => {
      const pages = [...noSearch(), { page: { id: "/private", fetched: false, notFetchedReason: "robots" as const } }];
      expect(failing(pages)).toEqual([]);
      expect(judged(pages).results.find((result) => result.subject === "the ways to /hidden")!.verdict).toBe("inconclusive");
    });

    it("counts a page that links to all pages from its content as its own way", () => {
      const index = page("/site-map", { [NAV]: NAV_LINKS, main: [...IDS, "/hidden"].map((id): Link => [`Page ${id}`, id]) }, { search: false });
      expect(failing([...noSearch(), index])).toEqual([{ wcag: ["2.4.5"], pages: ["/site-map"] }]);
    });

    it("counts search as a way to every page", () => {
      expect(failing(noSearch().map((input, index) => (index === 0 ? { ...input, search: true } : input)))).toEqual([]);
    });
  });

  describe("an id with a scrub marker", () => {
    it("never matches links for 3.2.4: different names are inconclusive", () => {
      const pages = site((id, regions) => ({ ...regions, [NAV]: [...NAV_LINKS, [id === "/docs" ? "How we cut load times" : "Top 10 tips", "/blog/[token]"]] }));
      expect(failing(pages)).toEqual([]);
      expect(judged(pages).results.find((result) => result.subject === `links to /blog/[token] in ${NAV}`)!.verdict).toBe("inconclusive");
    });

    it("is inconclusive for 2.4.5 for a page with such an id, and is never counted as a way", () => {
      const pages = [...site(), page("/orders/[code]", { [NAV]: NAV_LINKS })];
      const result = judged(pages).results.find((item) => item.subject === "the ways to /orders/[code]")!;
      expect(result.verdict).toBe("inconclusive");
      expect(failing(pages)).toEqual([]);
    });

    it("leaves a help link to such an id inconclusive for 3.2.6", () => {
      const pages = site((_, regions) => ({ ...regions, contentinfo: [["Privacy", "/privacy"], ["Help", "/help/[token]"]] }));
      expect(verdictsFor(pages, "3.2.6")).toEqual(["inconclusive"]);
    });
  });

  it("never returns a verdict above suspected, and every finding is valid with pages and evidence", () => {
    const cases = [
      site(),
      site((id, regions) => (id === "/docs" ? { ...regions, [NAV]: [...NAV_LINKS].reverse().map(([, target]): Link => ["Renamed", target]), contentinfo: [] } : regions)),
      site((_, regions) => ({ [NAV]: regions[NAV]! })),
      [page("/", {})],
    ];
    for (const pages of cases) {
      for (const truncated of [false, true]) {
        const { findings, results } = judged(pages, truncated);
        for (const result of results) expect(["pass", "suspected_failure", "inconclusive"]).toContain(result.verdict);
        for (const finding of findings) {
          expect(findingSchema.safeParse(finding).success).toBe(true);
          expect(finding.verdict).not.toBe("confirmed_failure");
          expect(finding.evidence.length).toBeGreaterThan(0);
          expect(finding.pages!.length).toBeGreaterThan(0);
          expect(Object.values(PLACEHOLDER_SITE_RULES).map((rule) => rule.id)).toContain(finding.rule.id);
        }
      }
    }
  });

  it("refuses a check that returns confirmed_failure", () => {
    const [first] = SITE_CHECKS;
    const overreaching: SiteCheck = {
      ...first!,
      emits: ["pass", "suspected_failure", "inconclusive", "confirmed_failure" as "pass"],
      run: (view) => first!.run(view).map((result) => ({ ...result, verdict: "confirmed_failure" as "pass" })),
    };
    expect(() => judgeSite({ runId: "r", pages: site(), truncated: false, checks: [overreaching] })).toThrow(/capped at suspected_failure/);
  });

  it("refuses a fetched page with no evidence, and a page listed twice", () => {
    expect(() => siteView({ runId: "r", pages: [{ ...page("/", {}), evidence: [] }], truncated: false })).toThrow(/no evidence/);
    expect(() => siteView({ runId: "r", pages: [page("/", {}), page("/", {})], truncated: false })).toThrow(/listed twice/);
  });
});

describe("the site check source", () => {
  const dir = fileURLToPath(new URL("../../src/site/", import.meta.url));
  for (const file of readdirSync(dir)) {
    it(`${file} names no product or customer`, () => {
      expect(/brightlane|monday/i.test(readFileSync(join(dir, file), "utf8"))).toBe(false);
    });
  }
});
