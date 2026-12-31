// The link context reader (decision #192) on pages built in the test, then the 2.4.4 check over what
// it reads: the card's conditions end to end, and the benchmark fixture pages, read only (nothing in
// fixtures/ is edited). The rule isn't in kb/rules yet, so it is defined here.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixturePageIds, lockedPageIds } from "../../shared/test/fixture-pages.ts";
import type { Environment, LinkContextEntry, LinkContextFacts, Observation, Rule } from "@ally-ai/shared";
import { linkPurpose } from "../../judgment/src/checks/link-purpose.ts";
import { captureTree, MAX_LINKS, MemoryEvidenceStore, observeViewFacts, readLinkContext, sentenceAround, type ObserveContext } from "../src/index.ts";
import { launch, openHtml } from "./helpers.ts";

const RULE: Rule = {
  id: "rule.links.purpose-in-context", version: 1, wcag: ["2.4.4"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { suspected_failure: ["same-name links to different places that their context doesn't tell apart"], pass: ["their context tells them apart"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["the target or context is unknown"], limitations: ["test rule"], minEvidenceStrength: "dom",
};
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "link-context-test", viewport: { width: 1280, height: 800 }, locale: "en-US", timezone: "UTC", featureFlags: [] };
const contextFor = (id: string): ObserveContext => ({ runId: `run_${id}`, flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore(`run_${id}`), environment: ENVIRONMENT, steps: 0 });

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => browser?.close());

async function on<T>(html: string, read: (page: Page) => Promise<T>): Promise<T> {
  const { page, close } = await openHtml(browser, html);
  try {
    return await read(page);
  } finally {
    await close();
  }
}
const factsOf = (html: string) => on(html, async (page) => (await readLinkContext(page, await captureTree(page)))!);
const byName = (facts: LinkContextFacts, name: string) => facts.links.filter((link) => link.name === name);
const one = (facts: LinkContextFacts, name: string): LinkContextEntry => {
  const [link, ...more] = byName(facts, name);
  if (!link || more.length > 0) throw new Error(`expected one link "${name}", found ${more.length + (link ? 1 : 0)}`);
  return link;
};
/** The view facts probe on `html`, judged by the 2.4.4 check: each result's verdict, by link name in order. */
const verdictsOn = (html: string) =>
  on(html, async (page) => {
    const { observation } = await observeViewFacts(page, contextFor("built"), { resampleMs: 0 });
    return linkPurpose.run([observation], RULE).map((entry) => entry.verdict);
  });

describe("readLinkContext", () => {
  it("gives each link's target class and where it goes as numbers, and keeps no URL", async () => {
    const facts = await factsOf(`<main>
      <a href="/a?id=1&token=abc#x">One</a> <a href="/a?id=2">Two</a> <a href="/a?id=1&token=abc#x">Three</a>
      <a href="https://elsewhere.test/path?q=1">Four</a> <a href="mailto:someone@example.com">Five</a> <a href="javascript:void(0)">Six</a> <span role="link" tabindex="0">Seven</span>
    </main>`);
    expect(facts.links.map((link) => [link.name, link.target.kind, link.goesTo])).toEqual([
      ["One", "page", { place: 0, exact: 0 }],
      ["Two", "page", { place: 0, exact: 1 }],
      ["Three", "page", { place: 0, exact: 0 }],
      ["Four", "external", { place: 1, exact: 2 }],
      ["Five", "mailto", { place: 2, exact: 3 }],
      ["Six", "other", null],
      ["Seven", "other", null],
    ]);
    expect(facts.linksNotRead).toBe(0);
    const json = JSON.stringify(facts);
    for (const kept of ["token", "abc", "id=", "elsewhere", "someone", "example.com", "javascript", "capture.test", "http"]) expect(json, kept).not.toContain(kept);
  });

  it("reads the sentence, the block and its kind, with hidden text left out and the text scrubbed", async () => {
    const facts = await factsOf(`<main>
      <p>Cats purr when they are happy. <a href="/cats">Read more</a> about cats<span hidden> secret</span><span aria-hidden="true"> noise</span>. Write to ann@example.com or call 1234567.</p>
      <ul><li><a href="/x">Item</a></li></ul>
      <div><span style="display: contents">Shown in contents <a href="/y">Box</a></span></div>
    </main>`);
    const cats = one(facts, "Read more").context!;
    expect(cats.sentence).toEqual({ text: "Read more about cats.", cut: false });
    expect(cats.block).toEqual({ kind: "paragraph", id: 0, text: "Cats purr when they are happy. Read more about cats. Write to [email] or call [code].", cut: false });
    expect(one(facts, "Item").context!.block).toMatchObject({ kind: "listitem", text: "Item" });
    expect(one(facts, "Box").context!.block).toMatchObject({ kind: "other", text: "Shown in contents Box" });
    expect(new Set(facts.links.map((link) => link.context!.block.id)).size).toBe(3);
  });

  it("cuts a long block and a long sentence on a word, and says so", async () => {
    const words = Array.from({ length: 120 }, (_, index) => `word${index}`).join(" ");
    const facts = await factsOf(`<p>${words} <a href="/a">Late</a> and more ${words}</p>`);
    const context = one(facts, "Late").context!;
    expect(context.block.cut).toBe(true);
    expect(context.block.text.length).toBeLessThanOrEqual(300);
    expect(context.block.text).toMatch(/^word0 word1 .* word\d+$/);
    expect(context.sentence.cut).toBe(true);
    expect(context.sentence.text.length).toBeLessThanOrEqual(200);
    expect(context.sentence.text).toMatch(/^word\d+ /);
  });

  it("reads a cell's column and row headers, its headers attribute, and an ARIA grid's", async () => {
    const facts = await factsOf(`<main>
      <table>
        <thead><tr><td></td><th>Price<span aria-hidden="true"> sorted</span><span hidden> up</span></th><th>Reviews</th></tr></thead>
        <tbody>
          <tr><th>Cats</th><td><a href="/c1">Open</a></td><td colspan="1"><a href="/c2">View</a></td></tr>
          <tr><th scope="row">Dogs</th><td><a href="/d1">Open</a></td><td><a href="/d2">View</a></td></tr>
          <tr><td id="h-fish">Fish</td><td headers="h-fish"><a href="/f1">Fish link</a></td><td></td></tr>
        </tbody>
      </table>
      <table><tr><th rowspan="2">Birds</th><td><a href="/b1">Bird one</a></td></tr><tr><td><a href="/b2">Bird two</a></td></tr></table>
      <div role="grid"><div role="row"><span role="columnheader">Name</span><span role="columnheader">Go</span></div>
        <div role="row"><span role="rowheader">Ants</span><span role="gridcell"><a href="/ants">Grid link</a></span></div></div>
      <p><a href="/none">Outside</a></p>
    </main>`);
    const whole = (texts: string[]) => ({ texts, cut: false });
    // Hidden text (a sort icon's label) isn't a header's text either.
    expect(byName(facts, "Open").map((link) => link.context!.headers)).toEqual([whole(["Price", "Cats"]), whole(["Price", "Dogs"])]);
    expect(byName(facts, "View").map((link) => link.context!.headers)).toEqual([whole(["Reviews", "Cats"]), whole(["Reviews", "Dogs"])]);
    expect(one(facts, "Fish link").context!.headers).toEqual(whole(["Fish"]));
    expect(one(facts, "Bird two").context!.headers).toEqual(whole(["Birds"]));
    expect(one(facts, "Grid link").context!.headers).toEqual(whole(["Go", "Ants"]));
    expect(one(facts, "Outside").context!.headers).toEqual(whole([]));
    expect(one(facts, "Fish link").context!.block.kind).toBe("cell");
  });

  it("gives the heading before each link, or holding it, and its description", async () => {
    const facts = await factsOf(`<a href="/top">Top</a>
      <h2>News</h2><p><a href="/n" aria-describedby="d">News link</a></p><p id="d">Updated daily</p>
      <h3><a href="/h">In heading</a></h3><div role="heading" aria-level="4">Aria heading</div><a href="/t" title="Opens the archive">Titled</a>`);
    expect(facts.links.map((link) => [link.name, link.context!.heading.text, link.context!.description.text])).toEqual([
      ["Top", "", ""],
      ["News link", "News", "Updated daily"],
      ["In heading", "In heading", ""],
      ["Titled", "Aria heading", "Opens the archive"],
    ]);
  });

  it("counts links in a frame as not read, leaves a link at the top of a shadow root unread, and gives an empty group with no links", async () => {
    const framed = await factsOf(`<a href="/a">Top</a><iframe srcdoc="<a href='/in'>Inside</a>"></iframe>`);
    expect(framed.links.map((link) => link.name)).toEqual(["Top"]);
    expect(framed.linksNotRead).toBe(1);
    const shadow = await factsOf(`<div id="host"></div><script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = "<a href='/s'>Shadowed</a>";</script>`);
    expect(shadow.links.map((link) => [link.name, "context" in link])).toEqual([["Shadowed", false]]);
    expect(await factsOf(`<p>No links</p>`)).toEqual({ links: [], linksNotRead: 0 });
  });

  it(`reads at most ${MAX_LINKS} links and counts the rest`, async () => {
    const facts = await factsOf(`<ul>${Array.from({ length: MAX_LINKS + 3 }, (_, index) => `<li><a href="/p${index}">Link ${index}</a></li>`).join("")}</ul>`);
    expect(facts.links).toHaveLength(MAX_LINKS);
    expect(facts.linksNotRead).toBe(3);
  });

  it("changes nothing on the page", async () => {
    const html = `<h2>Cats</h2><p>Text <a href="/a">Read more</a>.</p><table><tr><th>H</th></tr><tr><td><a href="/b">B</a></td></tr></table>`;
    await on(html, async (page) => {
      const before = await page.evaluate(() => document.documentElement.outerHTML);
      await readLinkContext(page, await captureTree(page));
      expect(await page.evaluate(() => document.documentElement.outerHTML)).toBe(before);
    });
  });
});

describe("sentenceAround", () => {
  it("takes the sentence the link is in, or the run of them it spans, and says when it may go on past what was read", () => {
    expect(sentenceAround({ text: "One. Two ", cut: false }, "link", { text: " three. Four.", cut: false })).toEqual({ text: "Two link three.", cut: false });
    expect(sentenceAround({ text: "", cut: false }, "Read more", { text: "", cut: false })).toEqual({ text: "Read more", cut: false });
    expect(sentenceAround({ text: "long text ", cut: true }, "link", { text: ". Next.", cut: true })).toEqual({ text: "long text link.", cut: true });
    expect(sentenceAround({ text: "Done. ", cut: true }, "Link", { text: "", cut: false })).toEqual({ text: "Link", cut: false });
    // UAX #29 rule SB8: no break before a lower-case word, so "Done. link" is one sentence.
    expect(sentenceAround({ text: "Done. ", cut: true }, "link", { text: "", cut: false })).toEqual({ text: "Done. link", cut: true });
  });
});

describe("2.4.4 on built pages, end to end", () => {
  const twice = (inner: (n: number) => string) => [1, 2].map(inner).join("");

  it("suspects two Read more links to different pages with no context to tell them apart", async () => {
    expect(await verdictsOn(`<main>${twice((n) => `<p><a href="/story-${n}">Read more</a></p>`)}</main>`)).toEqual(["suspected_failure", "suspected_failure"]);
  });

  it("passes the same two links in list items under different headings, and in cells with different headers", async () => {
    expect(await verdictsOn(`<main>${twice((n) => `<h2>Story ${n}</h2><ul><li><a href="/story-${n}">Read more</a></li></ul>`)}</main>`)).toEqual(["pass", "pass"]);
    expect(await verdictsOn(`<main><table><tr><th>Cats</th><th>Dogs</th></tr><tr>${twice((n) => `<td><a href="/story-${n}">Read more</a></td>`)}</tr></table></main>`)).toEqual(["pass", "pass"]);
  });

  it("gives no verdict to two links of one name to the same page", async () => {
    expect(await verdictsOn(`<main>${twice(() => `<p><a href="/story">Read more</a></p>`)}</main>`)).toEqual([]);
  });

  it("tells two links apart by a heading, description or header that differs within its limit, and is inconclusive when they differ only past it", async () => {
    /** Words of exactly `length` characters, ending in `end`. */
    const sized = (length: number, end: string) => "ab ".repeat(length).slice(0, length - end.length) + end;
    const ends = ["cats", "dogs"];
    const cells = (attributes: (n: number) => string) => `<tr>${twice((n) => `<td ${attributes(n)}><a href="/story-${n}">Read more</a></td>`)}</tr>`;
    const rows = (count: number) => Array.from({ length: count }, () => "<tr><td>x</td><td>x</td></tr>").join("");
    // [what, limit, the page with both values of that length, as a function of it]
    const fields: [string, number, (length: number) => string][] = [
      ["heading", 120, (length) => twice((n) => `<h2>${sized(length, ends[n - 1]!)}</h2><p><a href="/story-${n}">Read more</a></p>`)],
      ["description", 200, (length) => twice((n) => `<p><a href="/story-${n}" title="${sized(length, ends[n - 1]!)}">Read more</a></p>`)],
      ["header text", 100, (length) => `<table><tr>${ends.map((end) => `<th>${sized(length, end)}</th>`).join("")}</tr>${cells(() => "")}</table>`],
      // The headers attribute names this many headers, the last one different.
      ["number of headers", 5, (count) => `<table><tr>${["a", "b", "c", "d", "e", "f", "g"].map((id) => `<th id="h-${id}">Head ${id}</th>`).join("")}</tr>${cells((n) => `headers="${["a", "b", "c", "d", "e", "f"].slice(0, count - 1).map((id) => `h-${id}`).join(" ")} h-${n === 1 ? "x" : "y"}"`)}</table><span id="h-x">Ex</span><span id="h-y">Why</span>`],
      // The links' row is this many rows down: one past the 1000 laid out has headers unknown.
      ["row of the table", 1000, (row) => `<table><tr><th>Cats</th><th>Dogs</th></tr>${rows(row - 2)}${cells(() => "")}</table>`],
    ];
    for (const [what, limit, page] of fields) {
      expect(await verdictsOn(`<main>${page(limit)}</main>`), `${what} at its limit`).toEqual(["pass", "pass"]);
      expect(await verdictsOn(`<main>${page(limit + 1)}</main>`), `${what} just over it`).toEqual(["inconclusive", "inconclusive"]);
    }
    // Past the limit but already apart within it, they stay apart.
    expect(await verdictsOn(`<main>${twice((n) => `<h2>${ends[n - 1]} ${sized(130, "end")}</h2><p><a href="/story-${n}">Read more</a></p>`)}</main>`)).toEqual(["pass", "pass"]);
  });

  it("is inconclusive for a javascript: target", async () => {
    expect(await verdictsOn(`<main><p><a href="javascript:void(0)">Read more</a></p><p><a href="/story">Read more</a></p></main>`)).toEqual(["inconclusive", "inconclusive"]);
  });
});

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const FIXTURE_IDS = fixturePageIds();
const FIXTURE_ORIGIN = "http://fixtures.test";

/** The link context facts and every 2.4.4 result on one fixture, as JSON, and the reader's time in ms. */
async function fixtureRun(id: string): Promise<{ json: string; ms: number }> {
  const context = await browser.newContext({ viewport: ENVIRONMENT.viewport, locale: "en-US", timezoneId: "UTC" });
  const page = await context.newPage();
  const html = readFileSync(join(FIXTURES, id, "index.html"));
  await page.route(`${FIXTURE_ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }));
  await page.goto(`${FIXTURE_ORIGIN}/${id}/index.html`);
  try {
    const { observation } = await observeViewFacts(page, contextFor(id), { resampleMs: 0 });
    const tree = await captureTree(page);
    const started = performance.now();
    await readLinkContext(page, tree);
    const ms = performance.now() - started;
    const results = linkPurpose.run([observation as Observation], RULE).map((entry) => ({ key: entry.element?.key, verdict: entry.verdict, observed: entry.observed }));
    return { json: JSON.stringify({ linkContext: observation.browser.facts!.linkContext, results }), ms };
  } finally {
    await context.close();
  }
}

describe(`the 2.4.4 check over the ${FIXTURE_IDS.length} fixture pages`, () => {
  it("reads every locked page", () => expect(FIXTURE_IDS).toEqual(expect.arrayContaining(lockedPageIds())));

  it("reports no failure on any, keeps no URL, and reads the same on a second run", { timeout: 300_000 }, async () => {
    const first = new Map<string, { json: string; ms: number }>();
    for (const id of FIXTURE_IDS) first.set(id, await fixtureRun(id));
    const times = [...first].map(([id, { ms }]) => `${id} ${ms.toFixed(0)} ms`);
    console.log(`link context reader: ${times.join(", ")}`);
    for (const [id, { json }] of first) {
      const { linkContext, results } = JSON.parse(json) as { linkContext: LinkContextFacts; results: { verdict: string }[] };
      // A failure here needs a look before the rule lands (decision 0007: a new fixture, never an edit).
      expect(results.filter((entry) => entry.verdict === "suspected_failure"), id).toEqual([]);
      expect(linkContext, id).toBeDefined();
      expect(json, id).not.toContain("fixtures.test");
    }
    for (const [id, { json }] of first) expect((await fixtureRun(id)).json, id).toBe(json);
  });
});
