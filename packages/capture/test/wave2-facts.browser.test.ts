// The wave 2 view-facts groups (decision #190) before their cards build them: on a page that has
// what each group will read, every reader gives nothing, so its group is absent and the facts hold
// exactly the groups they held before. Each card replaces its own test below with its reader's tests.

import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ViewFacts } from "@ally-ai/shared";
import { readViewFacts } from "../src/index.ts";
import { launch, openHtml } from "./helpers.ts";

// What the wave 2 readers will look at: an image with no alt, a part in another language, two
// links with the same name, a link inside a sentence, a touch listener and a draggable element.
const PAGE = `<main>
  <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="40" height="40">
  <p>Our motto is <span lang="fr">joie de vivre</span>. Read <a href="/terms">the terms</a> before you start.</p>
  <ul><li><a href="/a">More</a></li><li><a href="/b">More</a></li></ul>
  <div id="pad" draggable="true" style="width: 60px; height: 60px">Drag</div>
</main>
<script>document.getElementById("pad").addEventListener("touchstart", () => {}, { passive: true });</script>`;

let browser: Browser;
let facts: ViewFacts;
beforeAll(async () => {
  browser = await launch();
  const { page, close } = await openHtml(browser, PAGE);
  try {
    facts = await readViewFacts(page, { resampleMs: 0 });
  } finally {
    await close();
  }
});
afterAll(async () => browser?.close());

describe("the view facts before the wave 2 readers are built", () => {
  it("hold the groups read before decision #190, in their order", () => {
    expect(Object.keys(facts).slice(0, 5)).toEqual(["page", "colors", "controls", "media", "refresh"]);
    expect(facts.page.linkCount).toBe(3);
  });

  it("hold images since card 1 built readImages (decision #191)", () => {
    expect(facts.images).toEqual({ images: [expect.objectContaining({ kind: "img", alt: null, hidden: null, width: 40, height: 40 })], imagesNotRead: 0 });
  });

  it("hold linkContext since card 2 built readLinkContext (its tests: link-context.browser.test.ts)", () => {
    expect(facts.linkContext?.links.map((link) => link.name)).toEqual(["the terms", "More", "More"]);
  });

  it("hold linkCues, read by card 3's readLinkCues (#193; its tests are in link-cues.browser.test.ts)", () => {
    expect(facts.linkCues?.links).toHaveLength(1);
    expect(facts.linkCues?.linksNotRead).toBe(0);
    expect(facts.linkCues?.linksNotJudged).toBe(0);
  });

  it("hold languages since card 4 built readLanguages (its tests: languages.browser.test.ts)", () => {
    expect(facts.languages).toEqual({ languages: [expect.objectContaining({ tag: "span", lang: { text: "fr", cut: false }, keyIsAncestor: true, textLength: 13 })], languagesNotRead: 0 });
  });

  it("hold listeners since card 8 built readListeners (#198; its tests are in listeners.browser.test.ts)", () => {
    expect(facts.listeners?.nodes.map((node) => [node.types, node.draggable])).toEqual([[["touchstart"], true]]);
    expect(facts.listeners?.motion).toEqual({ devicemotion: 0, deviceorientation: 0, deviceorientationabsolute: 0 });
  });
});
