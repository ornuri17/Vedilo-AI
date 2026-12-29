// Templates from structures written in the test: layouts made up for the behaviour under test, never
// copied from fixtures. Each layout takes its text as an argument, so one layout can be written with
// other text.

import { describe, expect, it } from "vitest";
import { validateSiteResults, type A11yNode, type A11ySnapshot, type RuleLookup, type SitePage } from "@ally-ai/shared";
import { fingerprintOf, groupTemplates, HEADING_SIMILARITY_THRESHOLD, pageStructure, templateSimilarity, type PageStructure } from "../src/index.ts";

interface El {
  role: string;
  name?: string;
  level?: number;
  children?: El[];
}
const el = (role: string, name: string, children: El[] = [], level?: number): El => ({ role, name, children, ...(level !== undefined ? { level } : {}) });
const h = (level: number, name: string): El => el("heading", name, [el("StaticText", name)], level);
const link = (name: string): El => el("link", name, [el("StaticText", name)]);

/** A snapshot of `body` under a root, with keys in document order. */
function snapshotOf(body: El[]): A11ySnapshot {
  const nodes: Record<string, A11yNode> = {};
  const order: string[] = [];
  const add = (spec: El, parent: string | undefined): string => {
    const key = `n${order.length}`;
    order.push(key);
    const node: A11yNode = {
      key,
      role: spec.role,
      name: spec.name ?? "",
      description: "",
      nameSource: spec.name ? "contents" : "none",
      states: {},
      relations: { labelledBy: [], describedBy: [], errorMessage: [], controls: [] },
      children: [],
      treePath: spec.role,
      ...(parent !== undefined ? { parent } : {}),
      ...(spec.level !== undefined ? { level: spec.level } : {}),
    };
    nodes[key] = node;
    node.children = (spec.children ?? []).map((child) => add(child, key));
    return key;
  };
  const rootKey = add({ role: "RootWebArea", name: "", children: body }, undefined);
  return { url: "https://test.invalid/", takenAt: "2026-12-29T00:00:00.000Z", viewport: { width: 1280, height: 800 }, scroll: { x: 0, y: 0 }, focusedKey: rootKey, rootKey, nodes, order };
}

interface Text {
  title: string;
  sections: string[];
  nav?: string[];
}

/** An article: a header with a menu and a search, a title and sections of one level, a footer. */
function article(text: Text, extra: { aside?: boolean; subsections?: boolean; form?: boolean } = {}): El[] {
  return [
    el("banner", "", [el("navigation", "Main", (text.nav ?? ["Home", "Blog", "About"]).map(link)), el("search", "", [el("searchbox", "Search"), el("button", "Go")])]),
    el("main", "", [
      h(1, text.title),
      ...text.sections.flatMap((section) => [
        h(2, section),
        el("paragraph", "", [el("StaticText", `${section} body text`), link(`More on ${section}`)]),
        ...(extra.subsections ? [h(3, `${section} detail`), el("paragraph", "", [el("StaticText", "detail")])] : []),
      ]),
      // An unnamed form is no landmark, so its controls are main's.
      ...(extra.form ? [el("form", "", [el("textbox", "Your comment"), el("button", "Post")])] : []),
    ]),
    ...(extra.aside ? [el("complementary", "Related", [link("Another article")])] : []),
    el("contentinfo", "", [link("Privacy"), link("Contact")]),
  ];
}

/** A sign-in page: no menu, no search, a form in main and a footer. */
function signIn(title: string): El[] {
  return [
    el("main", "", [h(1, title), el("form", title, [el("textbox", "Email"), el("textbox", "Password"), el("checkbox", "Remember me"), el("button", title)])]),
    el("contentinfo", "", [link("Privacy")]),
  ];
}

const structureOf = (body: El[]): PageStructure => pageStructure(snapshotOf(body));

/** Fetched pages in crawl order, each with its structure, as the crawl returns them. */
function site(bodies: Record<string, El[]>): { pages: SitePage[]; structures: Record<string, PageStructure> } {
  const pages = Object.keys(bodies).map((id): SitePage => ({ id, fetched: true }));
  const structures = Object.fromEntries(Object.entries(bodies).map(([id, body]) => [id, structureOf(body)]));
  return { pages, structures };
}

const templateOf = (pages: SitePage[]) => Object.fromEntries(pages.map((page) => [page.id, page.template]));

const AN_ARTICLE: Text = { title: "Writing alt text", sections: ["Why", "How", "Examples"] };
const OTHER_ARTICLE: Text = { title: "Keyboard traps", sections: ["What they are", "Finding them", "Fixing them", "Testing again", "Summary"], nav: ["Start", "Posts", "Team"] };

describe("pageStructure", () => {
  it("reads landmarks as role paths, headings by level and controls by role, each in its landmark", () => {
    const structure = structureOf([
      el("banner", "", [el("navigation", "Main", [link("Home")])]),
      el("main", "", [h(1, "Title"), el("heading", "No level"), el("button", "Save")]),
      link("Outside"),
    ]);
    expect(structure).toEqual({
      landmarks: ["banner", "banner/navigation", "main"],
      headings: [
        { region: "main", level: 1 },
        { region: "main", level: 2 }, // a heading that states no level is level 2, as ARIA says
      ],
      controls: [
        { region: "banner/navigation", role: "link" },
        { region: "main", role: "button" },
        { region: "document", role: "link" },
      ],
    });
  });

  it("counts a region or a form as a landmark only when it is named, and never keeps the name", () => {
    const structure = structureOf([el("region", "Cookie choices", [el("button", "Accept")]), el("region", ""), el("form", ""), el("form", "Newsletter")]);
    expect(structure.landmarks).toEqual(["region", "form"]);
    expect(structure.controls).toEqual([{ region: "region", role: "button" }]);
  });

  it("holds no name, text or URL, in the structure or the fingerprint", () => {
    const secret = ["Quokka", "Zephyr"];
    const url = "https://elsewhere.test/a?b=1";
    const body = article({ title: `${secret[0]} title`, sections: [`${secret[1]} part`, url], nav: [`${secret[0]} menu`, "user@example.test"] });
    const structure = structureOf(body);
    const written = JSON.stringify([structure, fingerprintOf(structure)]);
    for (const text of [...secret, "elsewhere", "http", "example", "@", "?b=1", "body text", "detail"]) expect(written).not.toContain(text);
  });
});

describe("groupTemplates", () => {
  it("puts the same layout with different text in one template", () => {
    const { pages, structures } = site({ "/a": article(AN_ARTICLE), "/b": article(OTHER_ARTICLE) });
    expect(groupTemplates(pages, structures)).toEqual([{ id: "t1", representative: "/a" }]);
    expect(templateOf(pages)).toEqual({ "/a": "t1", "/b": "t1" });
  });

  it("puts a different layout in another template", () => {
    const { pages, structures } = site({ "/a": article(AN_ARTICLE), "/login": signIn("Sign in"), "/b": article(OTHER_ARTICLE) });
    expect(groupTemplates(pages, structures)).toEqual([
      { id: "t1", representative: "/a" },
      { id: "t2", representative: "/login" },
    ]);
    expect(templateOf(pages)).toEqual({ "/a": "t1", "/login": "t2", "/b": "t1" });
  });

  it("starts a new template for a page with an extra landmark, whatever the rest", () => {
    const { pages, structures } = site({ "/a": article(AN_ARTICLE), "/b": article(OTHER_ARTICLE, { aside: true }) });
    expect(templateSimilarity(fingerprintOf(structures["/b"]!), fingerprintOf(structures["/a"]!))).toBeUndefined();
    expect(groupTemplates(pages, structures).map((template) => template.representative)).toEqual(["/a", "/b"]);
  });

  it("starts a new template for a page that adds a heading level to a short outline", () => {
    const plain = fingerprintOf(structureOf(article(AN_ARTICLE)));
    const nested = fingerprintOf(structureOf(article(OTHER_ARTICLE, { subsections: true })));
    // main|h1, main|h2, ^h1, h1>h2 shared; main|h3, h2>h3, h3>h2 only in the nested one: 4 of 7.
    expect(plain.outline).toEqual(["^h1", "h1>h2", "main|h1", "main|h2"]);
    expect(nested.outline).toHaveLength(7);
    expect(templateSimilarity(nested, plain)).toBeUndefined();
    const { pages, structures } = site({ "/a": article(AN_ARTICLE), "/b": article(OTHER_ARTICLE, { subsections: true }) });
    expect(groupTemplates(pages, structures)).toHaveLength(2);
  });

  it("keeps a page whose outline is exactly at the threshold: one new change of level, no new level", () => {
    const outline = (levels: number[]) => fingerprintOf(structureOf([el("main", "", levels.map((level) => h(level, "x")))]));
    // ^h1, h1>h2, main|h1, main|h2 shared, and h2>h1 new: 4 of 5.
    expect(templateSimilarity(outline([1, 2, 1]), outline([1, 2]))).toBe(HEADING_SIMILARITY_THRESHOLD);
  });

  it("keeps a page in the template when one change of level is new in a long outline", () => {
    // A documentation page: headings of levels 1 to 4 in main, and level 2 in the aside and footer.
    const docs = (title: string, extraJump: boolean): El[] => [
      el("banner", "", [el("navigation", "", [link("Docs")])]),
      el("main", "", [h(1, title), h(2, "a"), h(3, "b"), h(4, "c"), h(2, "d"), h(3, "e"), ...(extraJump ? [h(2, "f"), h(4, "g")] : [])]),
      el("complementary", "", [h(2, "On this page"), link("Top")]),
      el("contentinfo", "", [h(2, "Links"), link("Home")]),
    ];
    const base = fingerprintOf(structureOf(docs("Install", false)));
    const jump = fingerprintOf(structureOf(docs("Configure", true)));
    // 12 features (6 levels by landmark, the first level, 5 changes), and the second page adds h2>h4: 12 of 13.
    expect(base.outline).toHaveLength(12);
    expect(jump.outline.filter((feature) => !base.outline.includes(feature))).toEqual(["h2>h4"]);
    const similarity = templateSimilarity(jump, base);
    expect(similarity).toBeCloseTo(12 / 13);
    expect(similarity!).toBeGreaterThanOrEqual(HEADING_SIMILARITY_THRESHOLD);
  });

  it("starts a new template for a page with a control role its representative lacks in that landmark, not for one with fewer", () => {
    const { pages, structures } = site({
      "/a": article(AN_ARTICLE),
      "/b": article(OTHER_ARTICLE, { form: true }), // a comment form: a textbox and a button in main
      "/c": article({ title: "Short", sections: ["Only"] }),
      "/d": article(AN_ARTICLE, { form: true }),
    });
    expect(groupTemplates(pages, structures)).toEqual([
      { id: "t1", representative: "/a" },
      { id: "t2", representative: "/b" },
    ]);
    expect(templateOf(pages)).toEqual({ "/a": "t1", "/b": "t2", "/c": "t1", "/d": "t2" });
  });

  it("puts a page in the template of a representative with more control roles", () => {
    const { pages, structures } = site({ "/a": article(AN_ARTICLE, { form: true }), "/b": article(OTHER_ARTICLE) });
    expect(groupTemplates(pages, structures)).toEqual([{ id: "t1", representative: "/a" }]);
    expect(templateOf(pages)).toEqual({ "/a": "t1", "/b": "t1" });
  });

  it("compares control roles landmark by landmark", () => {
    // A button in main where the representative has its only button in the search.
    const representative = fingerprintOf(structureOf(article(AN_ARTICLE)));
    const page = fingerprintOf(structureOf(article(AN_ARTICLE).map((part) => (part.role === "main" ? { ...part, children: [...part.children!, el("button", "Share")] } : part))));
    expect(representative.controls).toContain("banner/search|button");
    expect(templateSimilarity(page, representative)).toBeUndefined();
  });

  it("joins the most similar template, and the earliest on a tie", () => {
    const main = (levels: number[]): El[] => [el("main", "", levels.map((level) => h(level, "x")))];
    // t1: 1,2,3 (6 features). t2: 1,2,3,4 (8, so 6 of 8 from t1). 1,2,3,4,3 is 6 of 9 from t1 and 8 of 9
    // from t2; 1,2,3,2,3 is 6 of 7 from t1 and 6 of 9 from t2.
    const { pages, structures } = site({ "/one": main([1, 2, 3]), "/two": main([1, 2, 3, 4]), "/three": main([1, 2, 3, 4, 3]), "/four": main([1, 2, 3, 2, 3]) });
    expect(fingerprintOf(structures["/two"]!).outline).toHaveLength(8);
    expect(templateSimilarity(fingerprintOf(structures["/two"]!), fingerprintOf(structures["/one"]!))).toBeUndefined();
    groupTemplates(pages, structures);
    expect(templateOf(pages)).toEqual({ "/one": "t1", "/two": "t2", "/three": "t2", "/four": "t1" });

    // Two templates the page is equally close to (6 of 7 each), 6 of 8 from each other: it joins the earlier.
    const tied = site({ "/x": [...main([1, 2, 3]), h(3, "after")], "/y": [h(1, "before"), ...main([1, 2, 3])], "/z": main([1, 2, 3]) });
    const [x, y, z] = ["/x", "/y", "/z"].map((id) => fingerprintOf(tied.structures[id]!));
    expect(templateSimilarity(y!, x!)).toBeUndefined();
    expect(templateSimilarity(z!, x!)).toBe(templateSimilarity(z!, y!));
    groupTemplates(tied.pages, tied.structures);
    expect(templateOf(tied.pages)).toEqual({ "/x": "t1", "/y": "t2", "/z": "t1" });
  });

  it("makes each template's first page in crawl order its representative, and gives the same result on a second run and with other text", () => {
    const layout = (text: Text) => ({
      "/": signIn(text.title),
      "/posts/1": article(text),
      "/posts/2": article({ ...text, sections: text.sections.slice(0, 2) }),
      "/login": signIn(`${text.title} again`),
      "/posts/3": article(text, { subsections: true }),
    });
    const first = site(layout(AN_ARTICLE));
    const templates = groupTemplates(first.pages, first.structures);
    expect(templates).toEqual([
      { id: "t1", representative: "/" },
      { id: "t2", representative: "/posts/1" },
      { id: "t3", representative: "/posts/3" },
    ]);
    const firstPages = structuredClone(first.pages);
    expect(groupTemplates(first.pages, first.structures)).toEqual(templates);
    expect(first.pages).toEqual(firstPages);

    // The same pages with other text: the same number of sections, every name changed.
    const retexted = site(layout({ title: "Keyboard traps", sections: ["What", "Where", "Fixes"], nav: ["Start", "Posts", "Team"] }));
    expect(groupTemplates(retexted.pages, retexted.structures)).toEqual(templates);
    expect(retexted.pages).toEqual(firstPages);
    expect(retexted.structures).toEqual(first.structures);
  });

  it("gives a page not fetched no template, and refuses a fetched page with no structure", () => {
    const pages: SitePage[] = [
      { id: "/", fetched: true },
      { id: "/capped", fetched: false, notFetchedReason: "cap", template: "stale" },
      { id: "/private", fetched: false, notFetchedReason: "robots" },
    ];
    const templates = groupTemplates(pages, { "/": structureOf(article(AN_ARTICLE)) });
    expect(pages).toEqual([
      { id: "/", fetched: true, template: "t1" },
      { id: "/capped", fetched: false, notFetchedReason: "cap" },
      { id: "/private", fetched: false, notFetchedReason: "robots" },
    ]);
    const rules: RuleLookup = { get: () => undefined, has: () => false };
    const results = { pages, templates, findings: [], coverage: { pagesFound: 3, pagesTested: 1, templates: 1 } };
    expect(validateSiteResults(results, rules).ok).toBe(true);
    expect(() => groupTemplates([{ id: "/b", fetched: true }], {})).toThrow(/no structure/);
  });
});
