// The reflow and orientation probes (decision #143) on pages built in the test, one condition per
// page, and over every benchmark fixture page, read only: nothing in fixtures/ is edited.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixturePageIds, lockedPageIds } from "../../shared/test/fixture-pages.ts";
import type { Environment, ProbeResult } from "@vedilo/shared";
import { applyState, MemoryEvidenceStore, observeOrientation, observeReflow, type LayoutOptions, type ObserveContext, type OrientationProbe, type ReflowProbe } from "../src/index.ts";
import { keyOf, launch, openHtml } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const DESKTOP = { width: 1280, height: 800 };
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "layout-test", viewport: DESKTOP, locale: "en-US", timezone: "UTC", featureFlags: [] };
const contextFor = (id: string): ObserveContext => ({ runId: `run_${id}`, flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore(`run_${id}`), environment: ENVIRONMENT, steps: 0 });

const STYLE = `<style>body { margin: 8px; font: 16px sans-serif; }</style>`;
const LONG = "This sentence is set in a box far wider than a phone, so at 320 pixels it runs past the edge.";
const page = (body: string) => `${STYLE}<main><h1>Plans</h1>${body}<button type="button">Start</button></main>`;
const DRAWER = `.drawer, .menu { display: none; } .drawer { position: fixed; top: 0; right: 0; width: 260px; height: 100%; transform: translateX(100%); }
  @media (max-width: 600px) { header nav { display: none; } .menu, .drawer { display: block; } }`;
const DRAWER_HTML = `<header><nav><a href="#pricing">Pricing</a> <a href="#about">About us</a></nav><button type="button" class="menu" aria-expanded="false">Menu</button></header>
  <div class="drawer"><a href="#pricing">Pricing</a> <a href="#about">About us</a></div>`;
const PAGES = {
  overflow: page(`<p style="width: 900px">${LONG}</p>`),
  stacked: page(`<style>.row { display: flex; flex-wrap: wrap; gap: 12px; } .row > div { flex: 1 1 260px; }</style>
    <div class="row"><div>Basic plan for one person.</div><div>Team plan for a small group.</div><div>Business plan for a whole company.</div></div>`),
  table: page(`<div style="overflow-x: auto"><table style="width: 900px"><tr><th>Plan</th><th>Monthly price for each seat</th><th>Yearly price</th></tr><tr><td>Basic</td><td>10</td><td>100</td></tr></table></div><p>Prices are in dollars.</p>`),
  region: page(`<div style="overflow-x: auto"><p style="width: 900px">${LONG}</p></div>`),
  clipped: `<style>body { overflow-x: hidden; }</style>${page(`<p style="width: 900px">${LONG}</p>`)}`,
  lost: `<style>@media (max-width: 600px) { nav { display: none; } }</style><nav><a href="#pricing">Pricing</a> <a href="#about">About us</a></nav>${page("<p>Choose a plan.</p>")}`,
  menu: `<style>.menu { display: none; } @media (max-width: 600px) { nav { display: none; } .menu { display: block; } }</style>
    <button type="button" class="menu" aria-expanded="false">Menu</button><nav><a href="#pricing">Pricing</a> <a href="#about">About us</a></nav>${page("<p>Choose a plan.</p>")}`,
  locked: `<style>.turn { display: none; } @media (orientation: portrait) { main { display: none; } .turn { display: block; } }</style>${page("<p>Choose a plan.</p>")}<p class="turn">Turn your device to landscape.</p>`,
  turned: `<style>@media (orientation: portrait) { body { transform: rotate(90deg); transform-origin: top left; } }</style>${page("<p>Choose a plan.</p>")}`,
  // A closed off-canvas drawer behind a Menu button at 600 px and below: fixed to the view's end and moved out of it.
  drawer: `<style>${DRAWER}</style>${DRAWER_HTML}${page("<p>Choose a plan.</p>")}`,
  drawerClipped: `<style>${DRAWER} body { overflow-x: hidden; }</style>${DRAWER_HTML}${page("<p>Choose a plan.</p>")}`,
  // The same drawer, closed at every size, on a page that scrolls sideways for another reason.
  drawerOnWidePage: `<style>${DRAWER} .drawer { display: block; }</style>${DRAWER_HTML}${page(`<p style="width: 900px">${LONG}</p>`)}`,
  // A bar fixed to the view that doesn't fit at 320: no scroll can bring in its end.
  fixedBar: `<style>.bar { position: fixed; bottom: 0; left: 0; white-space: nowrap; }</style>${page("<p>Choose a plan.</p>")}<div class="bar">We use cookies to remember your plan and the language you chose. <a href="#ok">Accept all cookies</a></div>`,
  email: page(`<p style="width: 900px">Write to someone@example.com for help with any of the plans on this page today.</p><label>Password <input type="password" value="hunter2-secret"></label>`),
};

async function probe(body: string, run: typeof observeReflow, options: LayoutOptions = {}, viewport = DESKTOP) {
  const { page: tab, close } = await openHtml(browser, body, viewport);
  try {
    const before = { window: tab.viewportSize(), width: await tab.evaluate(() => innerWidth), height: await tab.evaluate(() => innerHeight) };
    const context = contextFor("layout");
    const observed = await run(tab, context, options);
    // The page is back at its size: the window, and the layout the page itself reads.
    expect({ window: tab.viewportSize(), width: await tab.evaluate(() => innerWidth), height: await tab.evaluate(() => innerHeight) }).toEqual(before);
    return { ...observed, probe: observed.observation.browser.probes[0]!, evidence: context.evidence as MemoryEvidenceStore, page: tab };
  } finally {
    await close();
  }
}
const reflow = async (body: string, options?: LayoutOptions) => {
  const out = await probe(body, observeReflow, options);
  return { ...out, probe: out.probe as ReflowProbe };
};
const orientation = async (body: string, options?: LayoutOptions, viewport?: { width: number; height: number }) => {
  const out = await probe(body, observeOrientation, options, viewport);
  return { ...out, probe: out.probe as OrientationProbe };
};
const named = (observation: { browser: { after: { nodes: Record<string, { role: string; name: string }> } } }, keys: string[]) =>
  keys.map((key) => `${observation.browser.after.nodes[key]!.role} ${observation.browser.after.nodes[key]!.name}`);

describe("reflow probe", () => {
  it("reports text past the page's edge at 320, with the page scrolling sideways", async () => {
    const { probe: result, observation } = await reflow(PAGES.overflow);
    expect(result).toMatchObject({ kind: "reflow", reached: true, problems: [], viewportWidth: 320, lost: [], addedControls: [] });
    expect(result.state.id).toBe("small-320");
    expect(result.documentWidth).toBeGreaterThan(900);
    expect(result.overflow).toEqual([expect.objectContaining({ role: "StaticText", name: LONG.slice(0, 80), where: "page", preformatted: false })]);
    expect(result.overflow[0]!.past).toBeGreaterThan(100);
    // The view is the page as the probe found it, at the run's size; the 320 page is evidence only.
    expect(observation.browser.after.viewport).toEqual(DESKTOP);
    expect(result.evidence).toEqual([{ kind: "tree_diff", ref: "run_layout/tree_diff/f-s1-reflow-small-320.json" }]);
  });

  it("reports a correctly stacked layout clean", async () => {
    const { probe: result } = await reflow(PAGES.stacked);
    expect(result).toMatchObject({ reached: true, documentWidth: 320, overflow: [], allowedOverflow: 0, lost: [], addedControls: [] });
  });

  it("reports a table scrolling in its own region clean, and counts what is past its edge as allowed", async () => {
    const { probe: result } = await reflow(PAGES.table);
    expect(result).toMatchObject({ documentWidth: 320, overflow: [], lost: [] });
    expect(result.allowedOverflow).toBeGreaterThan(0);
  });

  it("reports text scrolling sideways in a box of its own that isn't a table", async () => {
    const { probe: result } = await reflow(PAGES.region);
    expect(result.documentWidth).toBe(320);
    expect(result.overflow).toEqual([expect.objectContaining({ role: "StaticText", where: "region" })]);
  });

  it("reports text past the edge of a page that hides its sideways overflow as clipped", async () => {
    const { probe: result } = await reflow(PAGES.clipped);
    expect(result.overflow).toEqual([expect.objectContaining({ role: "StaticText", where: "clipped" })]);
  });

  it("reports a closed fixed drawer as content out of view behind a new control, not as overflow", async () => {
    for (const body of [PAGES.drawer, PAGES.drawerClipped]) {
      const { probe: result, observation } = await reflow(body);
      expect(result).toMatchObject({ reached: true, documentWidth: 320, overflow: [], offscreen: 2 });
      // As a drawer that is display: none at 320 would be: its links are lost, and a Menu button appeared.
      expect(named(observation, result.lost)).toEqual(["link Pricing", "link About us"]);
      expect(result.addedControls).toEqual([expect.objectContaining({ role: "button", name: "Menu" })]);
    }
  });

  it("doesn't count a closed fixed drawer as overflow when the page scrolls sideways for another reason", async () => {
    const { probe: result } = await reflow(PAGES.drawerOnWidePage);
    expect(result.documentWidth).toBeGreaterThan(900);
    expect(result.overflow).toEqual([expect.objectContaining({ role: "StaticText", name: LONG.slice(0, 80), where: "page" })]);
    expect(result.offscreen).toBe(2);
  });

  it("reports content past the view's edge in a box fixed to the view as fixed", async () => {
    const { probe: result } = await reflow(PAGES.fixedBar);
    expect(result.documentWidth).toBe(320);
    expect(result.overflow).toEqual(expect.arrayContaining([expect.objectContaining({ role: "link", name: "Accept all cookies", where: "fixed" })]));
    expect(result.overflow.every((entry) => entry.where === "fixed")).toBe(true);
  });

  it("reports content gone at 320 with no new control", async () => {
    const { probe: result, observation } = await reflow(PAGES.lost);
    expect(named(observation, result.lost)).toEqual(["link Pricing", "link About us"]);
    expect(result.addedControls).toEqual([]);
  });

  it("reports the new control that may reveal content gone at 320", async () => {
    const { probe: result, observation } = await reflow(PAGES.menu);
    expect(named(observation, result.lost)).toEqual(["link Pricing", "link About us"]);
    expect(result.addedControls).toEqual([expect.objectContaining({ role: "button", name: "Menu" })]);
  });

  it("is not reached, with no comparison, when the page doesn't get to 320", async () => {
    const wrongSize: LayoutOptions = { apply: (tab, state) => applyState(tab, { ...state, viewport: { width: 400, height: 568 } }) };
    const { probe: result } = await reflow(PAGES.overflow, wrongSize);
    expect(result).toMatchObject({ reached: false, overflow: [], lost: [], addedControls: [], evidence: [] });
    expect(result.problems).toEqual(["the page lays out at 400 by 568 pixels, not 320 by 568"]);
  });

  it("throws when the page isn't back at its size afterwards", async () => {
    const { page: tab, close } = await openHtml(browser, PAGES.stacked, DESKTOP);
    try {
      let undo: (() => Promise<void>) | undefined;
      const stuck: LayoutOptions = {
        apply: async (target, state) => {
          const applied = await applyState(target, state);
          undo = applied.undo;
          return { state, undo: async () => undefined };
        },
      };
      await expect(observeReflow(tab, contextFor("stuck"), stuck)).rejects.toThrow("the reflow probe couldn't put the page back: the page lays out at 320 by 568 pixels, not 1280 by 800; the window is 320 by 568, not 1280 by 800");
      await undo?.();
    } finally {
      await close();
    }
  });

  it("keeps no email or password in its result or evidence", async () => {
    const { probe: result, evidence } = await reflow(PAGES.email);
    expect(result.overflow.map((entry) => entry.name)).toEqual([expect.stringContaining("[email]")]);
    const kept = [JSON.stringify(result), ...[...evidence.items.values()].map(String)].join("\n");
    expect(kept).not.toContain("someone@example.com");
    expect(kept).not.toContain("hunter2-secret");
  });
});

describe("orientation probe", () => {
  it("reports a page that hides its content in portrait", async () => {
    const { probe: result, observation } = await orientation(PAGES.locked);
    expect(result).toMatchObject({ kind: "orientation", reached: true, rotation: { from: 0, to: 0 }, addedControls: [] });
    expect(result.state.id).toBe("portrait");
    expect(named(observation, result.lost)).toEqual(["StaticText Plans", "StaticText Choose a plan.", "button Start"]);
  });

  it("reports a page that turns itself a quarter turn in portrait", async () => {
    const { probe: result } = await orientation(PAGES.turned);
    expect(result.rotation).toEqual({ from: 0, to: 90 });
  });

  it("reports a page that adapts clean", async () => {
    const { probe: result } = await orientation(PAGES.stacked);
    expect(result).toMatchObject({ reached: true, rotation: { from: 0, to: 0 }, lost: [], addedControls: [] });
  });

  it("compares a run in portrait with a desktop landscape", async () => {
    const { probe: result } = await orientation(PAGES.stacked, {}, { width: 800, height: 1280 });
    expect(result.state.id).toBe("desktop-1280");
    expect(result.runLayout).toEqual({ width: 800, height: 1280 });
  });

  it("throws when the page isn't back at its size afterwards", async () => {
    const { page: tab, close } = await openHtml(browser, PAGES.stacked, DESKTOP);
    try {
      const stuck: LayoutOptions = { apply: async (target, state) => ({ state, undo: async () => { await target.setViewportSize({ width: 1000, height: 700 }); } }) };
      await expect(observeOrientation(tab, contextFor("stuck"), stuck)).rejects.toThrow(/^the orientation probe couldn't put the page back: the page lays out at 1000 by 700 pixels, not 1280 by 800/);
    } finally {
      await close();
    }
  });

  it("names lost content by its key in the view, as the run read it", async () => {
    const { probe: result, observation } = await orientation(PAGES.locked);
    expect(result.lost[0]).toBe(keyOf(observation.browser.after, "StaticText", "Plans"));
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
  if (result.kind === "reflow") return `reflow reached=${result.reached} overflow=${result.overflow.map((entry) => `${entry.where}:${entry.role}`).join(",")} lost=${result.lost.length} added=${result.addedControls.length}`;
  if (result.kind === "orientation") return `orientation reached=${result.reached} turn=${result.rotation.to} lost=${result.lost.length} added=${result.addedControls.length}`;
  return result.kind;
}

describe(`reflow and orientation probes over the ${FIXTURE_IDS.length} fixture pages`, () => {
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
          for (const run of [observeReflow, observeOrientation]) results.push(...(await run(tab, context)).observation.browser.probes.map(summary));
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
    // Every fixture is a sign-up page that stacks at 320 and adapts in portrait, but the reflow and
    // orientation fixtures (issue #187), which seed what their pages say. fx-65's table scrolls in its
    // own region, which is allowed, so it reads as the others do. A new result elsewhere needs a look
    // (decision 0007 if a frozen fixture fails a rule).
    const clean = ["reflow reached=true overflow= lost=0 added=0", "orientation reached=true turn=0 lost=0 added=0"];
    const seeded: Record<string, string[]> = {
      "fx-62": ["reflow reached=true overflow= lost=1 added=0", clean[1]!],
      "fx-63": ["reflow reached=true overflow=page:StaticText lost=0 added=0", clean[1]!],
      "fx-64": [clean[0]!, "orientation reached=true turn=90 lost=0 added=0"],
    };
    for (const outcome of outcomes) expect(outcome.results, outcome.id).toEqual(seeded[outcome.id] ?? clean);
  });
});
