// The text-resize and text-spacing probes (decision #144) on pages built in the test, one condition
// per page, and over the benchmark fixture pages, read only: nothing in fixtures/ is edited.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixturePageIds, lockedPageIds } from "../../shared/test/fixture-pages.ts";
import type { Environment, ProbeResult } from "@vedilo/shared";
import { applyState, MemoryEvidenceStore, observeTextResize, observeTextSpacing, type ObserveContext, type TextOptions, type TextResizeProbe, type TextSpacingProbe } from "../src/index.ts";
import { keyOf, launch, openHtml } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const DESKTOP = { width: 1280, height: 800 };
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "text-test", viewport: DESKTOP, locale: "en-US", timezone: "UTC", featureFlags: [] };
const contextFor = (id: string): ObserveContext => ({ runId: `run_${id}`, flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore(`run_${id}`), environment: ENVIRONMENT, steps: 0 });

const STYLE = `<style>body { margin: 8px; font: 16px sans-serif; } .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }</style>`;
const RENEWS = "Your plan renews on the first day of each month unless you cancel it before then.";
const page = (body: string) => `${STYLE}<main><h1>Plans</h1>${body}<button type="button">Start</button></main>`;
const PAGES = {
  // A box a share of the page wide, with a fixed height that hides its overflow: at 200% the text wraps onto more lines than it holds.
  resizeClipped: page(`<div style="width: 40%; height: 44px; overflow: hidden">${RENEWS}</div>`),
  // A box with a fixed height that hides its overflow and holds three lines at its own line height, but not at 1.5.
  spacingClipped: page(`<div style="width: 400px; height: 60px; line-height: 1.2; overflow: hidden">Basic plan<br>One seat<br>Ten dollars a month</div>`),
  // Four lines in a box exactly four lines high that lets them spill: at line height 1.5 the last one runs over the next text.
  spacingOverlap: page(`<div style="height: 80px; line-height: 20px">Basic plan<br>Ten dollars<br>One seat<br>Monthly</div><div style="margin: 0">Team plan for a small group</div>`),
  // A list fixed to the view that fits in 800 px and not in 400.
  fixedList: `${STYLE}<nav style="position: fixed; top: 0; right: 0; width: 200px"><ul style="margin: 0">${Array.from({ length: 20 }, (_, index) => `<li style="height: 24px"><a href="#s${index}">Section ${index + 1}</a></li>`).join("")}</ul></nav>${page("<p>Choose a plan.</p>")}`,
  // A fixed side menu of 30 links that scrolls, with `bottom: 0` and with `height: 100vh`: at 200% a reader scrolls it.
  fixedScrolls: ["bottom: 0", "height: 100vh"].map((height) => `${STYLE}<nav style="position: fixed; top: 0; left: 0; ${height}; width: 200px; overflow-y: auto"><ul style="margin: 0">${Array.from({ length: 30 }, (_, index) => `<li style="height: 24px"><a href="#s${index}">Section ${index + 1}</a></li>`).join("")}</ul></nav>${page("<p>Choose a plan.</p>")}`),
  // Text that wraps and grows, text already cut off by an ellipsis, and text hidden for screen readers: clean in both.
  reflows: page(`<style>.row { display: flex; flex-wrap: wrap; gap: 12px; } .row > div { flex: 1 1 260px; }</style>
    <div class="row"><div>${RENEWS}</div><div>Team plan for a small group.</div><div>Business plan for a whole company.</div></div>
    <p><span class="sr-only">Prices are in dollars.</span><span style="display: inline-block; width: 90px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis">A very long plan name</span></p>
    <p>${RENEWS} ${RENEWS}</p>`),
  // Spacing the page's own !important rules keep: the state can't be reached.
  locked: `<style>p, h1, button { letter-spacing: 0 !important; line-height: 1.2 !important; }</style>${page(`<p>${RENEWS}</p>`)}`,
  email: page(`<div style="width: 400px; height: 60px; line-height: 1.2; overflow: hidden">Write to someone@example.com<br>today<br>for help with any plan</div><label>Password <input type="password" value="hunter2-secret"></label>`),
};

async function probe(body: string, run: typeof observeTextResize, options: TextOptions = {}) {
  const { page: tab, close } = await openHtml(browser, body, DESKTOP);
  try {
    const looks = () => tab.evaluate(() => ({ width: innerWidth, height: innerHeight, ratio: devicePixelRatio, spacing: Array.from(document.querySelectorAll("h1, p, div, a")).map((element) => { const style = getComputedStyle(element); return `${style.lineHeight} ${style.letterSpacing} ${style.wordSpacing} ${style.marginBottom}`; }) }));
    const before = { window: tab.viewportSize(), ...(await looks()) };
    const context = contextFor("text");
    const observed = await run(tab, context, options);
    // The page is back: the window, the layout and zoom the page itself reads, and its text's spacing.
    expect({ window: tab.viewportSize(), ...(await looks()) }).toEqual(before);
    return { ...observed, probe: observed.observation.browser.probes[0]!, evidence: context.evidence as MemoryEvidenceStore };
  } finally {
    await close();
  }
}
const resize = async (body: string, options?: TextOptions) => {
  const out = await probe(body, observeTextResize, options);
  return { ...out, probe: out.probe as TextResizeProbe };
};
const spacing = async (body: string, options?: TextOptions) => {
  const out = await probe(body, observeTextSpacing, options);
  return { ...out, probe: out.probe as TextSpacingProbe };
};
const CLEAN = { reached: true, problems: [], clipped: [], overlaps: [], hidden: 0, unsteady: 0, notCompared: 0 };

describe("text-resize probe", () => {
  it("reports text a box cuts off at 200% that it shows at 100%", async () => {
    const { probe: result, observation } = await resize(PAGES.resizeClipped);
    expect(result).toMatchObject({ kind: "text-resize", reached: true, problems: [], overlaps: [], hidden: 0, notCompared: 0 });
    expect(result.state).toMatchObject({ id: "zoom-200", zoom: 2, viewport: DESKTOP });
    expect(result.clipped).toEqual([expect.objectContaining({ key: keyOf(observation.browser.after, "StaticText", RENEWS), role: "StaticText", name: RENEWS.slice(0, 80), by: "box" })]);
    expect(result.clipped[0]!.hiddenShare).toBeGreaterThan(0);
    // The view is the page as the probe found it, at 100%; the page at 200% is evidence only.
    expect(observation.browser.after.viewport).toEqual(DESKTOP);
    expect(result.evidence).toEqual([{ kind: "tree_diff", ref: "run_text/tree_diff/f-s1-text-resize-zoom-200.json" }]);
  });

  it("reports text in a box fixed to the view that the view's edge cuts off at 200%", async () => {
    const { probe: result } = await resize(PAGES.fixedList);
    expect(result.clipped.length).toBeGreaterThan(0);
    expect(result.clipped.every((entry) => entry.by === "view" && entry.name.startsWith("Section"))).toBe(true);
  });

  it("reports text in a fixed side menu that scrolls clean at 200%, since a reader scrolls it", async () => {
    for (const body of PAGES.fixedScrolls) {
      const { probe: result } = await resize(body);
      expect(result).toMatchObject(CLEAN);
      expect(result.compared).toBeGreaterThan(30);
    }
  });

  it("reports text that wraps and grows clean, and doesn't count text cut off at 100% already", async () => {
    const { probe: result } = await resize(PAGES.reflows);
    expect(result).toMatchObject(CLEAN);
    expect(result.compared).toBeGreaterThan(5);
  });

  it("doesn't count a box that only holds its text at a narrower line height", async () => {
    expect((await resize(PAGES.spacingClipped)).probe).toMatchObject(CLEAN);
  });

  it("is not reached, with no comparison, when the zoom doesn't take", async () => {
    const noZoom: TextOptions = { apply: (tab, state) => applyState(tab, { id: state.id, viewport: state.viewport }) };
    const { probe: result } = await resize(PAGES.resizeClipped, noZoom);
    expect(result).toMatchObject({ reached: false, compared: 0, clipped: [], overlaps: [], evidence: [] });
    expect(result.problems).toEqual(["the page lays out at 1280 by 800 pixels, not 640 by 400", "the device pixel ratio is 1, not the zoom of 2"]);
  });

  it("throws when the page isn't back at its size and zoom afterwards", async () => {
    const { page: tab, close } = await openHtml(browser, PAGES.reflows, DESKTOP);
    try {
      let undo: (() => Promise<void>) | undefined;
      const stuck: TextOptions = {
        apply: async (target, state) => {
          const applied = await applyState(target, state);
          undo = applied.undo;
          return { state, undo: async () => undefined };
        },
      };
      await expect(observeTextResize(tab, contextFor("stuck"), stuck)).rejects.toThrow("the text-resize probe couldn't put the page back: the page lays out at 640 by 400 pixels, not 1280 by 800; the device pixel ratio is 2, not 1");
      await undo?.();
    } finally {
      await close();
    }
  });
});

describe("text-spacing probe", () => {
  it("reports text a box cuts off under the 1.4.12 spacing", async () => {
    const { probe: result } = await spacing(PAGES.spacingClipped);
    expect(result).toMatchObject({ kind: "text-spacing", reached: true, problems: [], overlaps: [], notCompared: 0 });
    expect(result.state).toMatchObject({ id: "text-spacing", viewport: DESKTOP, textSpacing: { lineHeight: 1.5 } });
    expect(result.clipped).toEqual([expect.objectContaining({ role: "StaticText", name: "Ten dollars a month", by: "box" })]);
    expect(result.evidence).toEqual([{ kind: "tree_diff", ref: "run_text/tree_diff/f-s1-text-spacing-text-spacing.json" }]);
  });

  it("reports text that spills out of its box over the next text under the spacing", async () => {
    const { probe: result } = await spacing(PAGES.spacingOverlap);
    expect(result).toMatchObject({ reached: true, clipped: [] });
    expect(result.overlaps).toEqual([expect.objectContaining({ first: expect.objectContaining({ role: "StaticText", name: "Monthly" }), second: expect.objectContaining({ name: "Team plan for a small group" }) })]);
    expect(result.overlaps[0]!.area).toBeGreaterThan(50);
  });

  it("reports text that wraps and grows clean", async () => {
    const { probe: result } = await spacing(PAGES.reflows);
    expect(result).toMatchObject(CLEAN);
    expect(result.compared).toBeGreaterThan(5);
  });

  it("is not reached, with no comparison, when the page's own !important spacing wins", async () => {
    const { probe: result } = await spacing(PAGES.locked);
    expect(result).toMatchObject({ reached: false, compared: 0, clipped: [], overlaps: [], evidence: [] });
    expect(result.problems).toEqual([expect.stringMatching(/^\d+ of \d+ text samples kept their own spacing$/)]);
  });

  it("throws when the spacing is still on the page afterwards", async () => {
    const { page: tab, close } = await openHtml(browser, PAGES.reflows, DESKTOP);
    try {
      let undo: (() => Promise<void>) | undefined;
      const stuck: TextOptions = {
        apply: async (target, state) => {
          const applied = await applyState(target, state);
          undo = applied.undo;
          return { state, undo: async () => undefined };
        },
      };
      await expect(observeTextSpacing(tab, contextFor("stuck"), stuck)).rejects.toThrow(/^the text-spacing probe couldn't put the page back: \d+ of \d+ texts don't have the spacing they had$/);
      await undo?.();
    } finally {
      await close();
    }
  });

  it("keeps no email or password in its result or evidence", async () => {
    const { probe: result, evidence } = await spacing(PAGES.email);
    expect(result.clipped.map((entry) => entry.name)).toEqual([expect.stringContaining("for help")]);
    const kept = [JSON.stringify(result), ...[...evidence.items.values()].map(String)].join("\n");
    expect(kept).not.toContain("someone@example.com");
    expect(kept).not.toContain("hunter2-secret");
  });
});

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const FIXTURE_IDS = fixturePageIds();
const FIXTURE_ORIGIN = "http://fixtures.test";

async function openFixture(id: string): Promise<{ page: Page; close(): Promise<void> }> {
  const context = await browser.newContext({ viewport: DESKTOP, locale: "en-US", timezoneId: "UTC" });
  const tab = await context.newPage();
  const html = readFileSync(join(FIXTURES, id, "index.html"));
  await tab.route(`${FIXTURE_ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }));
  await tab.goto(`${FIXTURE_ORIGIN}/${id}/index.html`);
  return { page: tab, close: () => context.close() };
}

function summary(result: ProbeResult): string {
  if (result.kind !== "text-resize" && result.kind !== "text-spacing") return result.kind;
  const clipped = result.clipped.map((entry) => entry.name).join(",");
  const overlaps = result.overlaps.map((entry) => `${entry.first.name}/${entry.second.name}`).join(",");
  return `${result.kind} reached=${result.reached} clipped=${clipped} overlaps=${overlaps} hidden=${result.hidden} notCompared=${result.notCompared}`;
}

describe("text probes over the fixture pages", () => {
  it("reads every locked page", () => expect(FIXTURE_IDS).toEqual(expect.arrayContaining(lockedPageIds())));

  it("run on every page without a failure, reach each state, and put each page back", { timeout: 300_000 }, async () => {
    const outcomes: { id: string; error?: string; results: string[] }[] = [];
    const queue = [...FIXTURE_IDS];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        const { page: tab, close } = await openFixture(id);
        try {
          const context = contextFor(id);
          const results: string[] = [];
          for (const run of [observeTextResize, observeTextSpacing]) results.push(...(await run(tab, context)).observation.browser.probes.map(summary));
          expect(tab.viewportSize()).toEqual(DESKTOP);
          outcomes.push({ id, results });
        } catch (error) {
          outcomes.push({ id, error: (error as Error).message, results: [] });
        } finally {
          await close();
        }
      }
    }));
    outcomes.sort((a, b) => a.id.localeCompare(b.id));
    expect(outcomes.filter((outcome) => outcome.error)).toEqual([]);
    // Every fixture's text wraps and grows but the two that seed these rules (issue #188): fx-66's
    // notice in a box 4vh tall at 200% zoom, and the last line of fx-67's summary in a box 3.8em tall
    // with the 1.4.12 spacing. A new result here needs a look (decision 0007 if a frozen fixture fails one).
    const clean = ["text-resize reached=true clipped= overlaps= hidden=0 notCompared=0", "text-spacing reached=true clipped= overlaps= hidden=0 notCompared=0"];
    const seeded: Record<string, string[]> = {
      "fx-66": ["text-resize reached=true clipped=Scheduled maintenance on Sunday from 02:00 to 04:00 UTC. Your saved work is kept overlaps= hidden=0 notCompared=0", clean[1]!],
      "fx-67": [clean[0]!, "text-spacing reached=true clipped=2 GB of storage overlaps= hidden=0 notCompared=0"],
    };
    for (const outcome of outcomes) expect(outcome.results, outcome.id).toEqual(seeded[outcome.id] ?? clean);
  });
});
