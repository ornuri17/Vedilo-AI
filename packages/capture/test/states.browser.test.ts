// Run states on pages built in the test: each named state is reached (measured, not assumed) and
// undone, a page that keeps its own spacing with !important reads "not reached", and applying a
// state adds nothing to the page's DOM.

import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RUN_STATE_IDS, RUN_STATES, type RunState } from "@ally-ai/shared";
import { applyState, captureEnvironment, contextOptionsFor, stateOf, stateReached } from "../src/index.ts";
import { ORIGIN, launch, openHtml } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const TEXT = `<main><h1>Plans</h1><p>Pick the plan that fits your team.</p><p>Every plan has a free trial.</p><label>Team size <input></label></main>`;
const DESKTOP = RUN_STATES["desktop-1280"];

/** What a test can see of the page from its own script: layout size, scale, spacing and what the DOM holds. */
const facts = (page: Page) =>
  page.evaluate(() => {
    const p = getComputedStyle(document.querySelector("p")!);
    return {
      width: innerWidth,
      height: innerHeight,
      dpr: devicePixelRatio,
      letterSpacing: p.letterSpacing,
      lineHeight: p.lineHeight,
      styleElements: document.querySelectorAll("style, link").length,
      styleSheets: document.styleSheets.length,
      nodes: document.getElementsByTagName("*").length,
    };
  });

async function withPage(body: string, test: (page: Page) => Promise<void>) {
  const opened = await openHtml(browser, body, DESKTOP.viewport);
  try {
    await test(opened.page);
  } finally {
    await opened.close();
  }
}

describe("each named state", () => {
  for (const id of RUN_STATE_IDS) {
    it(`${id}: is reached, recorded on the environment, and undone`, () =>
      withPage(TEXT, async (page) => {
        const state: RunState = RUN_STATES[id];
        const before = await facts(page);
        expect((await stateReached(page, DESKTOP)).reached).toBe(true);

        const applied = await applyState(page, state);
        const check = await stateReached(page, state);
        expect(check).toMatchObject({ reached: true, problems: [] });
        expect(check.measured.innerWidth).toBe(Math.round(state.viewport.width / (state.zoom ?? 1)));
        if (state.zoom) expect(check.measured.devicePixelRatio).toBe(state.zoom);
        if (state.textSpacing) expect(check.measured.textSamplesMatching).toBe(check.measured.textSamples);
        expect(stateOf(page)).toBe(state);
        expect((await captureEnvironment(page)).state).toEqual(state);
        // No DOM node and no page stylesheet: the spacing is an inspector stylesheet.
        const during = await facts(page);
        expect({ styleElements: during.styleElements, styleSheets: during.styleSheets, nodes: during.nodes }).toEqual({
          styleElements: before.styleElements,
          styleSheets: before.styleSheets,
          nodes: before.nodes,
        });

        await applied.undo();
        await applied.undo(); // a second undo changes nothing
        expect(await facts(page)).toEqual(before);
        expect((await stateReached(page, DESKTOP)).reached).toBe(true);
        if (state.textSpacing || state.zoom || id !== "desktop-1280") expect((await stateReached(page, state)).reached).toBe(false);
        expect(stateOf(page)).toBeUndefined();
        expect(await captureEnvironment(page)).not.toHaveProperty("state");
      }));
  }

  it("a new context opened with contextOptionsFor lays out in the state's size and zoom", async () => {
    const context = await browser.newContext(contextOptionsFor(RUN_STATES["zoom-200"]));
    try {
      const page = await context.newPage();
      await page.setContent(TEXT);
      expect(await stateReached(page, RUN_STATES["zoom-200"])).toMatchObject({ reached: true, measured: { innerWidth: 640, innerHeight: 400, devicePixelRatio: 2 } });
    } finally {
      await context.close();
    }
  });

  it("states stack: undoing the inner one leaves the outer one in place", () =>
    withPage(TEXT, async (page) => {
      const zoomed = await applyState(page, RUN_STATES["zoom-200"]);
      const spaced = await applyState(page, { ...RUN_STATES["text-spacing"], id: "zoom-and-spacing", zoom: 2 });
      expect((await stateReached(page, stateOf(page)!)).reached).toBe(true);
      await spaced.undo();
      expect(stateOf(page)).toBe(RUN_STATES["zoom-200"]);
      expect(await stateReached(page, RUN_STATES["zoom-200"])).toMatchObject({ reached: true });
      await zoomed.undo();
      expect((await stateReached(page, DESKTOP)).reached).toBe(true);
    }));

  it("undoing the outer state first undoes the one on top of it too", () =>
    withPage(TEXT, async (page) => {
      const before = await facts(page);
      const small = await applyState(page, RUN_STATES["small-320"]);
      await applyState(page, RUN_STATES["text-spacing"]);
      await small.undo();
      expect(stateOf(page)).toBeUndefined();
      expect(await facts(page)).toEqual(before);
    }));
});

describe("state not reached", () => {
  const spacing = RUN_STATES["text-spacing"];

  it("a page whose own !important spacing wins reads not reached", () =>
    withPage(`<main><p style="letter-spacing: 0 !important; line-height: 1.1 !important">Fixed spacing text.</p><p>Other text.</p></main>`, async (page) => {
      await applyState(page, spacing);
      const check = await stateReached(page, spacing);
      expect(check.reached).toBe(false);
      expect(check.measured).toMatchObject({ textSamples: 2, textSamplesMatching: 1 });
      expect(check.problems).toEqual(["1 of 2 text samples kept their own spacing"]);
    }));

  it("a page whose stylesheet wins with a more specific !important rule reads not reached", () =>
    withPage(`<style>main p.tight { word-spacing: 0 !important; }</style><main><p class="tight">Tight words here.</p></main>`, async (page) => {
      await applyState(page, spacing);
      expect((await stateReached(page, spacing)).reached).toBe(false);
    }));

  it("a page with no text to measure reads not reached", () =>
    withPage(`<main><img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></main>`, async (page) => {
      await applyState(page, spacing);
      expect(await stateReached(page, spacing)).toMatchObject({ reached: false, problems: ["the page has no visible text to measure the spacing on"] });
    }));

  it("spacing lasts for one document: after a navigation it reads not reached", () =>
    withPage(TEXT, async (page) => {
      const applied = await applyState(page, spacing);
      await page.goto(`${ORIGIN}/`);
      expect((await stateReached(page, spacing)).reached).toBe(false);
      await applied.undo();
    }));

  it("a page without a state reads not reached for one with another size", () =>
    withPage(TEXT, async (page) => {
      expect(await stateReached(page, RUN_STATES["small-320"])).toMatchObject({ reached: false, problems: ["the page lays out at 1280 by 800 pixels, not 320 by 568"] });
    }));

  it("a page script can't fake the measurement", () =>
    withPage(
      `${TEXT}<script>
        Object.defineProperty(window, "innerWidth", { get: () => 320 });
        window.getComputedStyle = () => ({ fontSize: "16px", lineHeight: "24px", letterSpacing: "1.92px", wordSpacing: "2.56px", marginBottom: "32px" });
      </script>`,
      async (page) => {
        expect((await stateReached(page, RUN_STATES["small-320"])).reached).toBe(false);
        expect((await stateReached(page, spacing)).reached).toBe(false);
      },
    ));
});
