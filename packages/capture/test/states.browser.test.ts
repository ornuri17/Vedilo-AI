// Run states on pages built in the test: each named state is reached (measured, not assumed) and
// undone, a page that keeps its own spacing with !important reads "not reached", applying a state
// adds nothing to the page DOM, and a screenshot in a zoomed state is taken in the zoom and keeps it.

import type { Browser, Page } from "playwright";
import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RUN_STATE_IDS, RUN_STATES, type RunState } from "@ally-ai/shared";
import { applyState, captureEnvironment, contextOptionsFor, screenshot, stateOf, stateReached } from "../src/index.ts";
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

describe("screenshots in a state", () => {
  const ZOOM = RUN_STATES["zoom-200"];
  // Left half red and right half blue of whatever width the page lays out at: at 200% the blue starts at CSS x 320, at 100% at 640.
  const HALVES = `<div style="position: fixed; inset: 0; background: linear-gradient(to right, rgb(255, 0, 0) 50%, rgb(0, 0, 255) 50%)"></div><p>Text</p>`;
  const CLIP = { x: 0, y: 0, width: 640, height: 10 };
  /** The red and blue of the shot's pixel at CSS x, on its second row. */
  const colourAt = (png: Buffer, cssX: number, scale: number) => {
    const image = PNG.sync.read(png);
    const index = (image.width * 2 + cssX * scale) * 4;
    return [image.data[index], image.data[index + 2]];
  };
  const stillZoomed = async (page: Page) => {
    expect(await stateReached(page, ZOOM)).toMatchObject({ reached: true, measured: { innerWidth: 640, innerHeight: 400, devicePixelRatio: 2 } });
    expect((await captureEnvironment(page)).state).toEqual(ZOOM);
  };

  it("Playwright's own screenshot drops the zoom, which is why capture has its own", () =>
    withPage(HALVES, async (page) => {
      await applyState(page, ZOOM);
      const png = await page.screenshot({ clip: CLIP });
      expect(colourAt(png, 500, 1)).toEqual([255, 0]); // laid out at 100%: still red at x 500
      expect(await stateReached(page, ZOOM)).toMatchObject({ reached: false, measured: { innerWidth: 1280, devicePixelRatio: 1 } });
    }));

  it("in zoom-200 the shot is taken in the zoom, and the page stays in it", () =>
    withPage(HALVES, async (page) => {
      await applyState(page, ZOOM);
      for (let shot = 0; shot < 3; shot++) {
        const png = await screenshot(page, { clip: CLIP, caret: "hide", animations: "disabled" });
        expect(PNG.sync.read(png)).toMatchObject({ width: 1280, height: 20 }); // the clip at a device pixel ratio of 2
        expect(colourAt(png, 500, 2)).toEqual([0, 255]); // laid out at 200%: blue from x 320
        expect(colourAt(png, 300, 2)).toEqual([255, 0]);
        await stillZoomed(page);
        await page.keyboard.press("Tab");
        await page.waitForTimeout(300);
        await stillZoomed(page);
      }
    }));

  it("in zoom-200 after a navigation, a shot still keeps the zoom", () =>
    withPage(HALVES, async (page) => {
      await applyState(page, ZOOM);
      await stillZoomed(page);
      await page.goto(`${ORIGIN}/`);
      await screenshot(page, { clip: CLIP });
      await stillZoomed(page);
    }));

  it("undo after a shot in zoom-200 puts the page back exactly", () =>
    withPage(TEXT, async (page) => {
      const before = await facts(page);
      const applied = await applyState(page, ZOOM);
      await screenshot(page, { clip: CLIP, caret: "hide", animations: "disabled" });
      await applied.undo();
      expect(await facts(page)).toEqual(before);
      expect(stateOf(page)).toBeUndefined();
    }));

  it("in zoom-200 animations are stopped for the shot and run again after it", () =>
    withPage(
      `<style>@keyframes pulse { from { background: rgb(255, 0, 0); } to { background: rgb(0, 0, 255); } } #box { width: 200px; height: 50px; animation: pulse 400ms infinite alternate; }</style><div id="box"></div><p>Text</p>`,
      async (page) => {
        await applyState(page, ZOOM);
        const clip = { x: 0, y: 0, width: 200, height: 20 };
        const first = await screenshot(page, { clip, animations: "disabled" });
        await page.waitForTimeout(150);
        const second = await screenshot(page, { clip, animations: "disabled" });
        expect(second.equals(first)).toBe(true);
        expect(await page.evaluate(() => getComputedStyle(document.getElementById("box")!).animationDuration)).toBe("0.4s");
      },
    ));

  it("in zoom-200 on a scrolled page, the shot is of the viewport, not the top of the document", () =>
    // Bands of 300 CSS pixels in the document, nothing fixed: what a shot shows depends on the scroll.
    withPage(
      `<style>body { margin: 0; }</style><div style="height: 300px; background: rgb(255, 0, 0)"></div><div style="height: 300px; background: rgb(0, 255, 0)"></div><div style="height: 300px; background: rgb(0, 0, 255)"></div><div style="height: 300px; background: rgb(0, 0, 0)"></div><p>Text</p>`,
      async (page) => {
        await applyState(page, ZOOM);
        const band = (documentY: number) => (documentY < 300 ? "red" : documentY < 600 ? "green" : documentY < 900 ? "blue" : "black");
        const colourName = (png: Buffer) => {
          const { data } = PNG.sync.read(png);
          const [r, g, b] = [data[0], data[1], data[2]];
          return r === 255 && g === 0 && b === 0 ? "red" : r === 0 && g === 255 && b === 0 ? "green" : r === 0 && g === 0 && b === 255 ? "blue" : r === 0 && g === 0 && b === 0 ? "black" : `rgb(${r}, ${g}, ${b})`;
        };
        for (const scroll of [0, 100, 350, 650]) {
          await page.evaluate((y) => window.scrollTo(0, y), scroll);
          const scrolled = await page.evaluate(() => scrollY);
          for (const viewportY of [10, 200, 390]) {
            const png = await screenshot(page, { clip: { x: 10, y: viewportY, width: 50, height: 5 } });
            expect({ scroll: scrolled, viewportY, colour: colourName(png) }).toEqual({ scroll: scrolled, viewportY, colour: band(scrolled + viewportY) });
          }
        }
        await stillZoomed(page);
      },
    ));

  it("with no zoom in effect it is Playwright's screenshot", () =>
    withPage(HALVES, async (page) => {
      await applyState(page, RUN_STATES["text-spacing"]);
      const options = { clip: CLIP, caret: "hide", animations: "disabled" } as const;
      expect((await screenshot(page, options)).equals(await page.screenshot(options))).toBe(true);
      // A state without zoom on top of zoom-200 sets its own viewport, so the zoom below isn't in effect either.
      await applyState(page, ZOOM);
      await applyState(page, RUN_STATES["small-320"]);
      const small = { clip: { x: 0, y: 0, width: 320, height: 10 } };
      expect((await screenshot(page, small)).equals(await page.screenshot(small))).toBe(true);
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
