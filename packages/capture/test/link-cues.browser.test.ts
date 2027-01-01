// The link cue facts (decision #193) on pages built in the test: which links are read, what each
// shows at rest, hovered and focused, the colours as painted or why they are unknown, the cap, and
// that the page is as it was after the read (no input, no event, no forced state left).

import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LinkCueFacts, LinkCuesFacts } from "@vedilo/shared";
import { captureTree, MAX_LINK_CUES, readLinkCues, readViewFacts } from "../src/index.ts";
import { keyOf, launch, openHtml } from "./helpers.ts";

const STYLE = `<style>
  body { margin: 0; font: 16px/1.5 sans-serif; color: #1b2230; background: #fff; }
  a.plain { color: #3a4a6b; text-decoration: none; }
  a.states { color: #0b5fff; text-decoration: none; }
  a.states:hover, a.states:focus { text-decoration: underline; }
  a.fades { color: #0b5fff; text-decoration: underline; text-decoration-color: transparent; transition: text-decoration-color 3s; }
  a.fades:hover, a.fades:focus-visible { text-decoration-color: currentcolor; }
  a.grows { color: #0b5fff; text-decoration: none; position: relative; }
  a.grows::after { content: ""; position: absolute; left: 0; bottom: 0; height: 1px; width: 0; background: currentcolor; transition: width 3s; }
  a.grows:hover::after { width: 100%; }
  a.ringless { color: #0b5fff; text-decoration: none; }
  a.ringless:focus { outline: none; }
  a.bold { color: #0b5fff; text-decoration: none; font-weight: 700; }
  a.bordered { color: #0b5fff; text-decoration: none; border-bottom: 1px solid currentcolor; }
  a.icon { color: #0b5fff; text-decoration: none; }
  a.icon::after { content: "\\2197"; }
  p.underlined { text-decoration: underline; }
</style>`;

const PAGE = `${STYLE}<main>
  <p>Read <a class="plain" href="/terms">the terms</a> before you start.</p>
  <p>See <a href="/help">the help pages</a> for more.</p>
  <p>Or <a class="states" href="/faq">the questions</a> people ask.</p>
  <p>Then <a class="fades" href="/fade">the fading one</a> fades.</p>
  <p>And <a class="grows" href="/grow">the growing one</a> grows.</p>
  <p>Some <a class="ringless" href="/ring">ringless link</a> hides its ring.</p>
  <p>A <a class="bold" href="/bold">bold link</a> stands out.</p>
  <p>A <a class="bordered" href="/border">bordered link</a> too.</p>
  <p>An <a class="icon" href="/icon">icon link</a> too.</p>
  <p class="underlined">All of this <a class="plain" href="/all">is underlined</a> already.</p>
  <p style="background: linear-gradient(#fff, #eee)">Over <a class="plain" href="/gradient">a gradient</a> here.</p>
  <p>Over <span style="background: url(data:image/gif;base64,R0lGODlhAQABAAAAACw=) #fff">an <a class="plain" href="/image">image</a> here</span>.</p>
  <p>Just <a href="/pic"><img alt="a picture" width="20" height="20" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></a> here.</p>
  <ul><li><a class="plain" href="/nav">Navigation</a></li></ul>
</main>
<script>
  window.__events = [];
  // pointerover, mouseover and mousemove are left out: Chromium sends them into a freshly loaded page by itself, with
  // nothing done to it and sometimes after the list is cleared (issue #270, as #132 for the links test), so seeing one
  // doesn't show readLinkCues did anything. A focus move, a click, a pointer press or a key press only an action can
  // cause, and those stay in the list (decision #270).
  for (const type of ["focusin", "focus", "keydown", "click", "pointerdown"]) document.addEventListener(type, (event) => window.__events.push(type), true);
</script>`;

let browser: Browser;
let page: Page;
let close: () => Promise<void>;
let facts: LinkCuesFacts;
let byName: (name: string) => LinkCueFacts | undefined;

/** What a read could change: the DOM, focus, the events seen, the matched states and every link's resting style. */
const pageState = (tab: Page) =>
  tab.evaluate(() => ({
    html: document.documentElement.outerHTML,
    active: document.activeElement?.tagName,
    events: (window as unknown as { __events: string[] }).__events.join(","),
    // The pointer rests over the page, so :hover matches its root: only the links are counted.
    states: document.querySelectorAll("a:hover, a:focus, a:focus-visible, a:focus-within, a:active").length,
    links: Array.from(document.querySelectorAll("a")).map((link) => {
      const style = getComputedStyle(link);
      const after = getComputedStyle(link, "::after");
      return [style.color, style.textDecorationLine, style.textDecorationColor, style.outlineStyle, after.width].join("|");
    }),
  }));

beforeAll(async () => {
  browser = await launch();
  ({ page, close } = await openHtml(browser, PAGE));
  const tree = await captureTree(page);
  facts = await readLinkCues(page, tree);
  // A link's name holds its generated content too ("icon link↗"), so it is found by how it starts.
  byName = (name) => facts.links.find((link) => link.key === keyOf(tree.snapshot, "link", Object.values(tree.snapshot.nodes).find((node) => node.role === "link" && node.name.startsWith(name))?.name ?? name));
});
afterAll(async () => {
  await close?.();
  await browser?.close();
});

describe("which links are read", () => {
  it("reads every link inside a sentence that shows text, and no other", () => {
    expect(facts.links).toHaveLength(12);
    expect(facts.linksNotRead).toBe(0);
    expect(byName("Navigation")).toBeUndefined();
    expect(byName("a picture")).toBeUndefined();
  });

  it("keeps no text, target or URL of the page", () => {
    const kept = JSON.stringify(facts);
    for (const word of ["terms", "help", "/faq", "start", "before", "capture.test"]) expect(kept).not.toContain(word);
  });

  it(`reads at most ${MAX_LINK_CUES} and counts the rest`, async () => {
    const links = Array.from({ length: MAX_LINK_CUES + 10 }, (_, index) => `<a class="plain" href="/l${index}">link ${index}</a>`).join(" and ");
    const { page: many, close: closeMany } = await openHtml(browser, `${STYLE}<p>See ${links} here.</p>`);
    try {
      const read = await readLinkCues(many);
      expect(read.links).toHaveLength(MAX_LINK_CUES);
      expect(read.linksNotRead).toBe(10);
    } finally {
      await closeMany();
    }
  });

  // A page with thousands of links is read in one capped scan: the links past it are counted as not
  // read, since any of them may be inside a sentence, and never as passed.
  it.each([
    { count: 500, layout: "list", notRead: 0 },
    { count: 500, layout: "sentence", notRead: 500 - MAX_LINK_CUES },
    { count: 3_000, layout: "list", notRead: 2_500 },
    { count: 3_000, layout: "sentence", notRead: 3_000 - MAX_LINK_CUES },
    { count: 10_000, layout: "list", notRead: 9_500 },
    { count: 10_000, layout: "sentence", notRead: 10_000 - MAX_LINK_CUES },
  ])("scans the first $count links once in a $layout, and counts the rest as not read", { timeout: 120_000 }, async ({ count, layout, notRead }) => {
    const anchors = Array.from({ length: count }, (_, index) => `<a class="plain" href="/l${index}">link ${index}</a>`);
    const body = layout === "list" ? `<ul>${anchors.map((anchor) => `<li>${anchor}</li>`).join("")}</ul>` : `<p>See ${anchors.join(" and ")} here.</p>`;
    const { page: many, close: closeMany } = await openHtml(browser, `${STYLE}${body}`);
    try {
      const read = await readLinkCues(many, await captureTree(many));
      expect(read.links).toHaveLength(layout === "list" ? 0 : MAX_LINK_CUES);
      expect(read.linksNotRead).toBe(notRead);
      expect(read.linksNotJudged).toBe(0);
    } finally {
      await closeMany();
    }
  });

  it("counts a link inside a sentence it can't judge, and drops only an image link", async () => {
    const html = `${STYLE}<style>a.hides:hover span { visibility: hidden; }</style>
      <p>Read the <a class="plain hides" href="/t"><span>terms</span></a> now.</p>
      <p>Read <a class="plain hides" href="/u"><span>more terms</span></a> today.</p>
      <p>Just <a href="/pic"><img alt="a picture" width="20" height="20" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></a> here.</p>
      <p>Then <a class="plain" href="/ok">a fine link</a> ends it.</p>`;
    const { page: odd, close: closeOdd } = await openHtml(browser, html);
    try {
      const read = await readLinkCues(odd);
      expect(read.links).toHaveLength(1);
      expect(read.linksNotJudged).toBe(2);
      expect(read.linksNotRead).toBe(0);
    } finally {
      await closeOdd();
    }
  });

  it("gives an empty group on a page with no link inside a sentence, which the view facts hold", async () => {
    const { page: none, close: closeNone } = await openHtml(browser, `<nav><a href="/a">Home</a></nav><p>No links here.</p>`);
    try {
      expect(await readLinkCues(none)).toEqual({ links: [], linksNotRead: 0, linksNotJudged: 0 });
      expect((await readViewFacts(none, { resampleMs: 0 })).linkCues).toEqual({ links: [], linksNotRead: 0, linksNotJudged: 0 });
    } finally {
      await closeNone();
    }
  });
});

describe("what a link shows", () => {
  it("reads a coloured link with no other cue, and both colours as painted", () => {
    const link = byName("the terms")!;
    expect(link.rest).toEqual({ decorations: [], fontWeight: 400, fontStyle: "normal", borderBottom: false, background: false, boxShadow: false, outline: false, generated: false });
    expect(link.around).toEqual({ decorations: [], fontWeight: 400, fontStyle: "normal" });
    expect(link.backgroundKnown).toBe(true);
    expect(link.painted).toEqual({ r: 0x3a, g: 0x4a, b: 0x6b, a: 1 });
    expect(link.aroundPainted).toEqual({ r: 0x1b, g: 0x22, b: 0x30, a: 1 });
    // No hover style; focus shows the browser's own ring.
    expect(link.hover).toEqual(link.rest);
    expect(link.focus).toEqual({ ...link.rest, outline: true });
  });

  it("reads the browser's underline", () => {
    expect(byName("the help pages")!.rest.decorations).toEqual(["underline"]);
  });

  it("reads an underline that shows only on hover and focus", () => {
    const link = byName("the questions")!;
    expect(link.rest.decorations).toEqual([]);
    expect(link.hover.decorations).toEqual(["underline"]);
    expect(link.focus.decorations).toEqual(["underline"]);
  });

  it("reads a transition at its end: an underline fading in, and a drawn underline growing", () => {
    const fades = byName("the fading one")!;
    expect(fades.rest.decorations).toEqual([]);
    expect(fades.hover.decorations).toEqual(["underline"]);
    expect(fades.focus.decorations).toEqual(["underline"]);
    const grows = byName("the growing one")!;
    expect(grows.rest.generated).toBe(false);
    expect(grows.hover.generated).toBe(true);
    expect(grows.focus.generated).toBe(false);
  });

  it("reads a focus ring turned off", () => {
    const link = byName("ringless link")!;
    expect(link.focus.outline).toBe(false);
    expect(link.focus).toEqual(link.rest);
  });

  it("reads weight, a bottom border and generated content", () => {
    expect(byName("bold link")!.rest.fontWeight).toBe(700);
    expect(byName("bordered link")!.rest.borderBottom).toBe(true);
    expect(byName("icon link")!.rest.generated).toBe(true);
  });

  it("reads the underline a sentence gives its link, on the text around it too", () => {
    const link = byName("is underlined")!;
    expect(link.rest.decorations).toEqual(["underline"]);
    expect(link.around.decorations).toEqual(["underline"]);
  });

  it("gives no colours over a gradient or an image, with why", () => {
    for (const [name, reason] of [["a gradient", "gradient"], ["image", "image"]] as const) {
      const link = byName(name)!;
      expect(link.backgroundKnown).toBe(false);
      expect(link.unknown).toContain(reason);
      expect(link.painted).toBeUndefined();
      expect(link.aroundPainted).toBeUndefined();
    }
  });
});

describe("the page after the read", () => {
  it("is as it was: the same DOM and focus, no event, no state left forced, the same styles once transitions end", async () => {
    const { page: fresh, close: closeFresh } = await openHtml(browser, PAGE);
    try {
      // Only what the read does counts, not what happened while the page loaded.
      await fresh.evaluate(() => { (window as unknown as { __events: string[] }).__events = []; });
      const before = await pageState(fresh);
      const read = await readLinkCues(fresh);
      expect(read.links).toHaveLength(12);
      // The forced states start transitions that run back once cleared; wait for them to end.
      await fresh.waitForFunction(() => document.getAnimations().length === 0, null, { timeout: 10_000 });
      const after = await pageState(fresh);
      expect(after).toEqual(before);
      expect(after.events).toBe("");
      expect(after.states).toBe(0);
    } finally {
      await closeFresh();
    }
  });

  it("gives byte-identical facts on a second read", async () => {
    const tree = await captureTree(page);
    await page.waitForFunction(() => document.getAnimations().length === 0, null, { timeout: 10_000 });
    const again = await readLinkCues(page, tree);
    expect(JSON.stringify(again)).toBe(JSON.stringify(facts));
  });
});
