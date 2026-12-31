// The flash-record probe (decision #102) on pages built in the test: a still view stops after a
// second, a flashing one is counted, a small or red flash is told apart, only numbers are kept
// (peak frames only when screenshots are on), and every fixture page records without a failure.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Environment, EvidenceRef } from "@ally-ai/shared";
import { FLASH_RECORD_MAX_MS, FLASH_RECORD_STILL_MS, MemoryEvidenceStore, observeFlashes, recordFlashes, type EvidenceStore, type ObserveContext } from "../src/index.ts";
import { launch, openHtml } from "./helpers.ts";

const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "flash-test", viewport: { width: 1000, height: 700 }, locale: "en-US", timezone: "UTC", featureFlags: [] };

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

/** A box that switches between two colours every `periodMs`, from a timer in the page itself. */
const toggling = (style: string, a: string, b: string, periodMs: number) =>
  `<p>Words that stay</p><div id="box" style="${style};background:${a}"></div>
   <script>let on = false; setInterval(() => { on = !on; box.style.background = on ? "${b}" : "${a}"; }, ${periodMs});</script>`;

const FULL = "position:fixed;inset:0";

/** Dense 16px/20px body text moving up at 120 px a second, as an auto-scrolling page does. */
const SCROLLING_TEXT = `<style>body{margin:0;overflow:hidden;font:16px/20px sans-serif}
  #text{padding:8px;animation:up 20s linear infinite}@keyframes up{to{transform:translateY(-2400px)}}</style>
  <div id="text">${Array.from({ length: 160 }, (_, line) => `<div>Line ${line}: the quick brown fox jumps over the lazy dog, and the five boxing wizards jump quickly past it all.</div>`).join("")}</div>`;

/** A 240 px band of black and white stripes, 24 px each, sliding sideways at 240 px a second: 5 a second past each part. */
const SCROLLING_STRIPES = `<style>body{margin:0}#band{position:fixed;left:0;right:0;top:200px;height:240px;
  background:repeating-linear-gradient(90deg,#000 0 24px,#fff 24px 48px);animation:slide 1s linear infinite}
  @keyframes slide{to{background-position:240px 0}}</style><div id="band"></div>`;

async function recorded(body: string, options: Parameters<typeof recordFlashes>[1] = {}) {
  const { page, close } = await openHtml(browser, body);
  try {
    return await recordFlashes(page, options);
  } finally {
    await close();
  }
}

describe("recordFlashes", () => {
  it("stops soon after its first frame on a still view, and counts nothing", async () => {
    const probe = await recorded("<p>Nothing moves here</p>");
    expect(probe).toMatchObject({ kind: "flashes", stopped: "static", viewport: { width: 1000, height: 700 }, general: { worstPerSecond: 0, area: 0 }, red: { worstPerSecond: 0, area: 0 }, evidence: [] });
    expect(probe.frames).toBeLessThanOrEqual(1);
    // The still wait runs from the first frame (#173): at least that long, and far less than a second more.
    expect(probe.windowMs).toBeGreaterThanOrEqual(FLASH_RECORD_STILL_MS);
    expect(probe.windowMs).toBeLessThan(FLASH_RECORD_STILL_MS + 500);
  });

  it("counts a full-view black and white flash at 5 per second over the whole field", async () => {
    const probe = await recorded(toggling(FULL, "#000", "#fff", 100), { maxMs: 2500 });
    expect(probe.stopped).toBe("limit");
    expect(probe.windowMs).toBeLessThan(3000);
    expect(probe.frames).toBeGreaterThan(15);
    // 5 a second; a frame the screencast drops can only take one away.
    expect(probe.general.worstPerSecond).toBeGreaterThanOrEqual(4);
    expect(probe.general.worstPerSecond).toBeLessThanOrEqual(5);
    expect(probe.general.area).toBe(1);
    // The whole view goes black and white at once: it flashes together.
    expect(probe.general.together.perSecond).toBeGreaterThanOrEqual(4);
    expect(probe.general.together.area).toBe(1);
    expect(probe.general.peakAtMs).toBeGreaterThanOrEqual(0);
    expect(probe.red.worstPerSecond).toBe(0);
  });

  it("records a moving view for 10 s at most", { timeout: 30_000 }, async () => {
    const probe = await recorded(toggling("width:200px;height:200px", "#000", "#fff", 400));
    expect(probe.stopped).toBe("limit");
    expect(probe.windowMs).toBeGreaterThanOrEqual(FLASH_RECORD_MAX_MS);
    expect(probe.windowMs).toBeLessThan(FLASH_RECORD_MAX_MS + 1000);
    // 1.25 flashes a second: under the count.
    expect(probe.general.worstPerSecond).toBeGreaterThanOrEqual(1);
    expect(probe.general.worstPerSecond).toBeLessThanOrEqual(2);
  });

  it("counts a small box flashing at 6 per second, on less than a quarter of the field", async () => {
    const probe = await recorded(toggling("width:120px;height:120px", "#000", "#fff", 1000 / 12), { maxMs: 2500 });
    expect(probe.general.worstPerSecond).toBeGreaterThanOrEqual(5);
    expect(probe.general.area).toBeGreaterThan(0.1);
    expect(probe.general.area).toBeLessThan(0.25);
    expect(probe.general.together.area).toBeLessThan(0.25);
  });

  it("doesn't count auto-scrolling text as flashing together, though each part of it rises and falls", async () => {
    const probe = await recorded(SCROLLING_TEXT, { maxMs: 3000 });
    expect(probe.stopped).toBe("limit");
    // Lines of text moving through each part of the view: counted per part over most of the field.
    expect(probe.general.worstPerSecond).toBeGreaterThan(3);
    expect(probe.general.area).toBeGreaterThan(0.25);
    // The view's brightness hardly moves, so nothing flashes together: not a breach.
    expect(probe.general.together.area).toBeLessThanOrEqual(0.25);
    expect(probe.red.together.area).toBe(0);
  });

  it("doesn't count a band of stripes sliding sideways as flashing together", async () => {
    const probe = await recorded(SCROLLING_STRIPES, { maxMs: 3000 });
    expect(probe.stopped).toBe("limit");
    expect(probe.general.worstPerSecond).toBeGreaterThan(3);
    expect(probe.general.area).toBeGreaterThan(0.25);
    expect(probe.general.together.area).toBeLessThanOrEqual(0.25);
  });

  it("counts a saturated red against a grey of the same luminance as red flashes only", async () => {
    // Linear sRGB 0.2126 is #7f7f7f's luminance within 0.003, so no general flash.
    const probe = await recorded(toggling(FULL, "#7f7f7f", "#f00", 125), { maxMs: 2500 });
    expect(probe.red.worstPerSecond).toBeGreaterThanOrEqual(3);
    expect(probe.red.worstPerSecond).toBeLessThanOrEqual(4);
    expect(probe.red.together.area).toBe(1);
    expect(probe.general.worstPerSecond).toBe(0);
  });
});

describe("what the probe keeps", () => {
  const FLASH = toggling(FULL, "#000", "#fff", 100);

  it("keeps the two peak frames as screenshots when the store keeps screenshots", async () => {
    const store = new MemoryEvidenceStore("run_flash");
    const probe = await recorded(FLASH, { maxMs: 1500, evidence: store, prefix: "f-s1" });
    expect(probe.evidence).toEqual([
      { kind: "screenshot", ref: "run_flash/screenshot/f-s1-flash-peak-1.png" },
      { kind: "screenshot", ref: "run_flash/screenshot/f-s1-flash-peak-2.png" },
    ]);
    const [one, two] = probe.evidence.map((ref) => store.items.get(ref.ref) as Uint8Array);
    // PNG signature, and the two sides differ (black and white).
    expect(Buffer.from(one!).subarray(1, 4).toString()).toBe("PNG");
    expect(Buffer.compare(Buffer.from(one!), Buffer.from(two!))).not.toBe(0);
  });

  it("keeps no frame when the store refuses screenshots, and only numbers in the result", async () => {
    const inner = new MemoryEvidenceStore("run_flash");
    const store: EvidenceStore = { ...bind(inner), accepts: (kind: EvidenceRef["kind"]) => kind !== "screenshot" };
    const probe = await recorded(FLASH, { maxMs: 1500, evidence: store });
    expect(probe.evidence).toEqual([]);
    expect(inner.items.size).toBe(0);
    const strings = JSON.stringify(probe).match(/"[^"]*"/g)!.map((text) => text.slice(1, -1));
    expect(new Set(strings)).toEqual(new Set(["kind", "flashes", "windowMs", "frames", "stopped", "limit", "viewport", "width", "height", "general", "red", "worstPerSecond", "area", "together", "perSecond", "peakAtMs", "evidence"]));
  });

  it("runs nothing in the page under test", async () => {
    const { page, close } = await openHtml(browser, FLASH);
    const scripts = await countScripts(page);
    await recordFlashes(page, { maxMs: 1500 });
    expect(await countScripts(page)).toBe(scripts);
    await close();
  });

  it("records as an observation step with the view's snapshot", async () => {
    const { page, close } = await openHtml(browser, `<button>Go</button>${FLASH}`);
    const context: ObserveContext = { runId: "run_flash", flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore("run_flash"), environment: ENVIRONMENT, steps: 0 };
    const { observation } = await observeFlashes(page, context, { maxMs: 1500 });
    expect(observation.context.stepId).toBe("s1");
    expect(observation.browser.probes.map((probe) => probe.kind)).toEqual(["flashes"]);
    expect(observation.browser.evidence.map((ref) => ref.ref)).toEqual(["run_flash/tree_diff/f-s1-after.json", "run_flash/screenshot/f-s1-flash-peak-1.png", "run_flash/screenshot/f-s1-flash-peak-2.png"]);
    expect(Object.values(observation.browser.after.nodes).some((node) => node.role === "button" && node.name === "Go")).toBe(true);
    await close();
  });
});

function bind(store: MemoryEvidenceStore): EvidenceStore {
  return { put: store.put.bind(store), putJson: store.putJson.bind(store), putSnapshot: store.putSnapshot.bind(store) };
}

/** Scripts the page has run, as CDP counts them: a probe that evaluated in the page would add one. */
async function countScripts(page: Page): Promise<number> {
  const cdp = await page.context().newCDPSession(page);
  let count = 0;
  cdp.on("Debugger.scriptParsed", () => (count += 1));
  await cdp.send("Debugger.enable");
  await cdp.send("Debugger.disable");
  await cdp.detach();
  return count;
}

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const FIXTURE_IDS = readdirSync(FIXTURES).filter((name) => /^fx-\d{2}$/.test(name)).sort();
const FIXTURE_ORIGIN = "http://fixtures.test";

async function openFixture(id: string): Promise<{ page: Page; close(): Promise<void> }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US", timezoneId: "UTC" });
  const tab = await context.newPage();
  const html = readFileSync(join(FIXTURES, id, "index.html"));
  await tab.route(`${FIXTURE_ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }));
  await tab.goto(`${FIXTURE_ORIGIN}/${id}/index.html`);
  return { page: tab, close: () => context.close() };
}

describe("flash-record over every fixture page", () => {
  // At least the 29 locked ones; no exact count, so a fixture added on main (fx-30 to fx-32, #158) is checked, not a failure.
  it("finds the fixtures", () => expect(FIXTURE_IDS.length).toBeGreaterThanOrEqual(29));

  it("records every page without a failure, and only the 2.3.1 pages flash", { timeout: 600_000 }, async () => {
    const outcomes: { id: string; error?: string; stopped?: string; general?: number; red?: number }[] = [];
    const queue = [...FIXTURE_IDS];
    // Four pages at a time, each in its own context.
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        const { page: tab, close } = await openFixture(id);
        try {
          const probe = await recordFlashes(tab);
          outcomes.push({ id, stopped: probe.stopped, general: probe.general.worstPerSecond, red: probe.red.worstPerSecond });
        } catch (error) {
          outcomes.push({ id, error: (error as Error).message });
        } finally {
          await close();
        }
      }
    }));
    outcomes.sort((a, b) => a.id.localeCompare(b.id));
    expect(outcomes.filter((outcome) => outcome.error)).toEqual([]);
    // Only the 2.3.1 pages flash (#173): fx-45 five general a second, fx-46 three, fx-47 four red,
    // fx-48 six on a small panel. A flash anywhere else needs a look. Four pages record at once here,
    // so a lost frame may cost a flash, but never adds one, and each stays on its side of three.
    const flashing = outcomes.filter((outcome) => (outcome.general ?? 0) > 0 || (outcome.red ?? 0) > 0);
    expect(flashing.map(({ id, stopped, general = 0, red = 0 }) => ({ id, stopped, general: general > 3 ? "over 3" : general > 0 ? "1 to 3" : 0, red: red > 3 ? "over 3" : red > 0 ? "1 to 3" : 0 }))).toEqual([
      { id: "fx-45", stopped: "limit", general: "over 3", red: 0 },
      { id: "fx-46", stopped: "limit", general: "1 to 3", red: 0 },
      { id: "fx-47", stopped: "limit", general: 0, red: "over 3" },
      { id: "fx-48", stopped: "limit", general: "over 3", red: 0 },
    ]);
    expect(flashing.every(({ id, general = 0, red = 0 }) => Math.max(general, red) <= { "fx-45": 5, "fx-46": 3, "fx-47": 4, "fx-48": 6 }[id]!)).toBe(true);
  });
});
