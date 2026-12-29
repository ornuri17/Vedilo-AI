// The hover and focus probe (1.4.13) on pages built in the test, one condition per page, and over
// the 29 benchmark fixture pages, read only: nothing in fixtures/ is edited.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Environment } from "@ally-ai/shared";
import { captureTree, focusedBackendId, hoverProbe, MemoryEvidenceStore, observeHover, type HoverOptions, type ObserveContext } from "../src/index.ts";
import { keyOf, launch, openHtml } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

// Shorter waits than the defaults keep the tests quick; the pages act well within them.
const FAST: HoverOptions = { showWaitMs: 250, holdMs: 200, persistMs: 700, hideWaitMs: 600 };
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "hover-test", viewport: { width: 1000, height: 700 }, locale: "en-US", timezone: "UTC", featureFlags: [] };

// A help button whose tooltip sits over the text below it. `open` decides when it shows.
const page = (style: string, script = "") => `
  <style>
    body { margin: 40px; font: 16px sans-serif; }
    .wrap { position: relative; display: inline-block; }
    .tip { display: none; position: absolute; left: 0; top: 100%; width: 260px; padding: 8px; background: #222; color: #fff; }
    ${style}
  </style>
  <main>
    <h1>Account</h1>
    <span class="wrap"><button id="help" aria-describedby="tip">Help</button><span class="tip" role="tooltip" id="tip">Your name as it appears on your card</span></span>
    <p>Some text the tooltip covers when it is open.</p>
    <button>Save</button>
  </main>
  <script>${script}</script>`;

// Correct: shows on hover of the trigger or the tooltip and on focus, stays, Escape hides it.
const CORRECT = page(
  `.wrap:hover .tip, .wrap:focus-within .tip { display: block; } .wrap.dismissed .tip { display: none; }`,
  `const wrap = document.querySelector(".wrap");
   document.addEventListener("keydown", (event) => { if (event.key === "Escape") wrap.classList.add("dismissed"); });
   wrap.addEventListener("mouseleave", () => wrap.classList.remove("dismissed"));
   wrap.addEventListener("focusout", () => wrap.classList.remove("dismissed"));`,
);
// Not dismissible: CSS only, nothing listens for Escape.
const NOT_DISMISSIBLE = page(`.wrap:hover .tip, .wrap:focus-within .tip { display: block; }`);
// Not hoverable: shows only while the pointer is on the button, and sits 12 px below it.
const NOT_HOVERABLE = page(
  `.tip { top: calc(100% + 12px); } #help:hover + .tip, #help:focus + .tip { display: block; } .wrap.dismissed .tip { display: none !important; }`,
  `const wrap = document.querySelector(".wrap");
   document.addEventListener("keydown", (event) => { if (event.key === "Escape") wrap.classList.add("dismissed"); });
   wrap.addEventListener("mouseleave", () => wrap.classList.remove("dismissed"));`,
);
// Not persistent: shows on hover and hides itself after HIDE_AFTER_MS. The probe reads the open
// tooltip FAST.showWaitMs (250 ms) after the pointer arrives, plus the capture's own time, and checks
// it again FAST.persistMs (700 ms) after that. 600 ms is showWaitMs + 350 and persistMs - 100: a
// capture up to 350 ms slow still finds it open (one measured 53 ms at most, but CI runs 4 browser
// workers), and it is gone well before the persistence check, which comes at 950 ms or later.
const HIDE_AFTER_MS = 600;
const NOT_PERSISTENT = page(
  `.wrap.open .tip { display: block; }`,
  `const wrap = document.querySelector(".wrap");
   let timer;
   wrap.addEventListener("mouseenter", () => { wrap.classList.add("open"); clearTimeout(timer); timer = setTimeout(() => wrap.classList.remove("open"), ${HIDE_AFTER_MS}); });
   wrap.addEventListener("mouseleave", () => wrap.classList.remove("open"));
   document.addEventListener("keydown", (event) => { if (event.key === "Escape") wrap.classList.remove("open"); });`,
);

const pointerResult = async (body: string) => {
  const { page: tab, close } = await openHtml(browser, body);
  const run = await hoverProbe(tab, FAST);
  const help = keyOf(run.baseline.snapshot, "button", "Help");
  await close();
  return { run, help, pointer: run.results.find((result) => result.via === "pointer" && result.key === help) };
};

describe("hover probe, one condition per page", () => {
  it("reports a correct tooltip clean, by pointer and by focus", async () => {
    const { run, help, pointer } = await pointerResult(CORRECT);
    expect(pointer).toMatchObject({ reproduced: true, persistent: true, hoverable: true, dismissible: true, coversOther: true });
    expect(run.baseline.snapshot.nodes[pointer!.content[0]!]).toBeUndefined(); // the tooltip wasn't in the view the probe found
    expect(run.results.find((result) => result.via === "focus" && result.key === help)).toMatchObject({ persistent: true, hoverable: null, dismissible: true });
    expect(run.results).toHaveLength(2);
  });

  it("reports a tooltip Escape can't dismiss", async () => {
    const { run, help, pointer } = await pointerResult(NOT_DISMISSIBLE);
    expect(pointer).toMatchObject({ persistent: true, hoverable: true, dismissible: false, coversOther: true });
    expect(run.results.find((result) => result.via === "focus" && result.key === help)).toMatchObject({ persistent: true, dismissible: false });
  });

  it("reports a tooltip that vanishes when the pointer moves onto it", async () => {
    const { pointer } = await pointerResult(NOT_HOVERABLE);
    expect(pointer).toMatchObject({ persistent: true, hoverable: false, dismissible: true });
  });

  it("reports a tooltip that disappears by itself, and leaves the other conditions untested", async () => {
    const { pointer } = await pointerResult(NOT_PERSISTENT);
    expect(pointer).toMatchObject({ reproduced: true, persistent: false, hoverable: null, dismissible: null });
  });

  it("measures content whose root is a text node: hover rewrites the text of a status the page already had", async () => {
    const body = `<main><button id="help">Help</button><p role="status" id="note" style="margin-top: 40px">Ready</p></main>
      <script>
        const help = document.querySelector("#help"), note = document.querySelector("#note");
        help.addEventListener("mouseenter", () => (note.textContent = "Your name as it appears on your card"));
        help.addEventListener("mouseleave", () => (note.textContent = "Ready"));
      </script>`;
    const { page: tab, close } = await openHtml(browser, body);
    const evidence = new MemoryEvidenceStore("run_hover");
    const run = await hoverProbe(tab, { ...FAST, evidence });
    await close();
    const pointer = run.results.find((result) => result.via === "pointer" && result.key === keyOf(run.baseline.snapshot, "button", "Help"));
    const open = JSON.parse(String([...evidence.items.values()][0])) as typeof run.baseline.snapshot;
    expect(pointer!.content.map((key) => open.nodes[key]!.role)).toEqual(["StaticText"]);
    // It got to the hoverable check, which measures the text node: moving onto the text leaves the
    // button, so the text goes. Nothing listens for Escape.
    expect(pointer).toMatchObject({ reproduced: true, persistent: true, hoverable: false, dismissible: false });
  });

  it("keeps a tooltip that stays once the pointer leaves, unreproduced and with no condition tested", async () => {
    const sticky = page(`.wrap.open .tip { display: block; }`, `document.querySelector(".wrap").addEventListener("mouseenter", (event) => event.currentTarget.classList.add("open"));`);
    const { pointer } = await pointerResult(sticky);
    expect(pointer).toMatchObject({ reproduced: false, persistent: null, hoverable: null, dismissible: null });
  });

  it("leaves browser title tooltips out: the browser draws them, not the page", async () => {
    const { page: tab, close } = await openHtml(browser, `<main><button title="Opens the help page">Help</button><a href="#a" title="More">Link</a></main>`);
    const run = await hoverProbe(tab, FAST);
    expect(run.pointerTried).toBe(2);
    expect(run.results).toEqual([]);
    await close();
  });

  it("stores the open content's snapshot as evidence, scrubbed", async () => {
    const { page: tab, close } = await openHtml(browser, CORRECT.replace("<p>", `<label>Email <input id="email" type="email" value="person@example.com"></label><p>`));
    const evidence = new MemoryEvidenceStore("run_hover");
    const run = await hoverProbe(tab, { ...FAST, evidence, prefix: "f-s1" });
    expect(run.results[0]!.evidence[0]!.ref).toMatch(/f-s1-hover-content-1\.json$/);
    const stored = [...evidence.items.values()].map((item) => String(item)).join("\n");
    expect(stored).toContain("Your name as it appears on your card");
    expect(stored).not.toContain("person@example.com");
    await close();
  });
});

// Pages with no content on hover or focus, only content a timer shows. `window.shown` counts how
// often the timer showed it, so a test can tell the probe met the content and didn't just miss it.
const timerPage = (script: string, toast = "") => `
  <style>body { margin: 40px; font: 16px sans-serif; } #toast { position: fixed; bottom: 20px; left: 20px; }</style>
  <main><h1>Account</h1><a href="#one">One</a> <a href="#two">Two</a> <button>Save</button></main>
  <div id="toast">${toast}</div>
  <script>window.shown = 0; const toast = document.querySelector("#toast"); ${script}</script>`;
// Shows a status message once, 50 ms after the page's first event of `type` on a link or button,
// and removes it 450 ms later, while the probe is still resting on that element.
const toastOnce = (type: string) => timerPage(`
  let started = false;
  document.addEventListener("${type}", (event) => {
    if (started || !event.target.closest("a, button")) return;
    started = true;
    setTimeout(() => { toast.innerHTML = '<p role="status">Your changes were saved</p>'; window.shown += 1; }, 50);
    setTimeout(() => { toast.innerHTML = ""; }, 500);
  });`);
// A banner, there from the start, that swaps its message every 120 ms, faster than the probe's show
// wait: every hover and every Tab stop sees a message that wasn't there before.
const CYCLING = timerPage(`
  const messages = ["Free delivery this week", "New: gift cards", "Sale ends Sunday"];
  const status = document.querySelector("#status");
  setInterval(() => { status.textContent = messages[window.shown % 3]; window.shown += 1; }, 120);`, '<p role="status" id="status">Welcome</p>');

describe("hover probe, content a timer shows", () => {
  const run = async (body: string) => {
    const { page: tab, close } = await openHtml(browser, body);
    const result = await hoverProbe(tab, FAST);
    const shown = await tab.evaluate(() => (window as unknown as { shown: number }).shown);
    await close();
    return { ...result, shown };
  };

  it("drops a toast a timer shows while the pointer rests on an element: it doesn't come back on the next hover", async () => {
    const result = await run(toastOnce("mouseover"));
    expect(result.shown).toBe(1);
    expect(result.pointerTried).toBe(3);
    expect(result.results).toEqual([]);
    expect(result.restore.content).toBe(true);
  });

  it("drops a toast a timer shows while focus rests on an element: it doesn't come back when focus does", async () => {
    const result = await run(toastOnce("focusin"));
    expect(result.shown).toBe(1);
    expect(result.tabTried).toBe(3);
    expect(result.results).toEqual([]);
  });

  it("drops a banner that changes by itself, by pointer and by focus: it comes back with nothing on the element", async () => {
    const result = await run(CYCLING);
    expect(result.shown).toBeGreaterThan(10);
    expect(result.pointerTried).toBe(3);
    expect(result.tabTried).toBe(3);
    expect(result.results).toEqual([]);
    expect(result.restore.content).toBe(true);
  });

  // The CYCLING race without load: the banner shows "Saved for later" exactly while the pointer
  // or focus is on a link or button and cycles other messages the rest of the time, so no sample
  // taken at rest can see the hover's text come back. Only the banner changing by itself in the
  // place that text was tells the probe it can't credit the text to the element.
  it("drops a banner that changes by itself while nothing is on the element, even when the element's own text never comes back by itself", async () => {
    const result = await run(timerPage(`
      const messages = ["Free delivery this week", "New: gift cards"];
      const status = document.querySelector("#status");
      let held = false;
      setInterval(() => { if (!held) { status.textContent = messages[window.shown % 2]; window.shown += 1; } }, 120);
      const hold = (event) => { if (event.target.closest("a, button")) { held = true; status.textContent = "Saved for later"; } };
      const free = (event) => { if (event.target.closest("a, button")) held = false; };
      document.addEventListener("mouseover", hold); document.addEventListener("focusin", hold);
      document.addEventListener("mouseout", free); document.addEventListener("focusout", free);`, '<p role="status" id="status">Welcome</p>'));
    expect(result.shown).toBeGreaterThan(10);
    expect(result.pointerTried).toBe(3);
    expect(result.results).toEqual([]);
  });

  // The watch counts what the page adds, not what it takes away: a tooltip the page builds on each
  // hover and fades out and removes when the pointer leaves leaves its place as it was.
  it("keeps a tooltip that is built on each hover and fades out before it is removed", async () => {
    const body = `<style>body { margin: 40px; font: 16px sans-serif; } .tip { position: absolute; left: 40px; top: 80px; padding: 8px; background: #222; color: #fff; transition: opacity 150ms; } .tip.fading { opacity: 0; }</style>
      <main><button id="help">Help</button></main>
      <script>
        const help = document.querySelector("#help");
        let tip;
        const show = () => { if (tip) tip.remove(); tip = document.createElement("div"); tip.className = "tip"; tip.setAttribute("role", "tooltip"); tip.textContent = "Opens the help page"; document.body.append(tip); };
        const hide = () => { const going = tip; tip = undefined; if (!going) return; going.classList.add("fading"); setTimeout(() => going.remove(), 150); };
        help.addEventListener("mouseenter", show); help.addEventListener("mouseleave", hide);
        help.addEventListener("focus", show); help.addEventListener("blur", hide);
      </script>`;
    const { pointer } = await pointerResult(body);
    expect(pointer).toMatchObject({ reproduced: true, persistent: true });
  });
});

describe("hover probe, putting the page back", () => {
  it("restores focus, scroll and viewport, and checks each", async () => {
    const { page: tab, close } = await openHtml(browser, CORRECT.replace("</main>", `<div style="height: 1600px"></div><a href="#end">End</a></main>`));
    await tab.keyboard.press("Tab"); // focus on Help, so its tooltip shows before the probe
    await tab.evaluate(() => window.scrollTo({ top: 120, behavior: "instant" }));
    const focus = await focusedBackendId(tab);
    const viewport = tab.viewportSize();
    const run = await hoverProbe(tab, FAST);
    expect(run.restore).toEqual({ focus: true, scroll: true, viewport: true, fields: true, content: true });
    expect(await focusedBackendId(tab)).toBe(focus);
    expect(await tab.evaluate(() => [scrollX, scrollY])).toEqual([0, 120]);
    expect(tab.viewportSize()).toEqual(viewport);
    expect(await tab.evaluate(() => [innerWidth, innerHeight])).toEqual([viewport!.width, viewport!.height]);
    await close();
  });

  it("drops an error a blur validator shows when Tab moves on: it is the page's change, not content on focus", async () => {
    const { page: tab, close } = await openHtml(browser, `<main><form>
      <label for="email">Email</label><input id="email" type="email">
      <p id="error"></p>
      <label for="name">Name</label><input id="name">
    </form></main>
    <script>document.querySelector("#email").addEventListener("blur", () => { document.querySelector("#error").textContent = "Enter your email"; });</script>`);
    const run = await hoverProbe(tab, FAST);
    expect(run.results).toEqual([]);
    expect(run.restore).toEqual({ focus: true, scroll: true, viewport: true, fields: true, content: true });
    await close();
  });

  it("throws when content it opened can't be closed again, so the step is a test failure", async () => {
    const sticky = page(`.wrap.open .tip { display: block; }`, `document.querySelector(".wrap").addEventListener("mouseenter", (event) => event.currentTarget.classList.add("open"));`);
    const first = await openHtml(browser, sticky);
    const run = await hoverProbe(first.page, FAST);
    expect(run.restore).toEqual({ focus: true, scroll: true, viewport: true, fields: true, content: false });
    await first.close();
    // A fresh page: on the first one the tooltip is already open, so a second run would start from it.
    const second = await openHtml(browser, sticky);
    const context: ObserveContext = { runId: "run_hover", flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore("run_hover"), environment: ENVIRONMENT, steps: 0 };
    await expect(observeHover(second.page, context, FAST)).rejects.toThrow(/couldn't put the page back: content it opened, which is still showing$/);
    await second.close();
  });

  it("records an observation whose view is the page as the probe found it", async () => {
    const { page: tab, close } = await openHtml(browser, NOT_DISMISSIBLE);
    const before = await captureTree(tab);
    const context: ObserveContext = { runId: "run_hover", flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore("run_hover"), environment: ENVIRONMENT, steps: 0 };
    const { observation } = await observeHover(tab, context, FAST);
    expect(observation.context.stepId).toBe("s1");
    expect(Object.keys(observation.browser.after.nodes).sort()).toEqual(Object.keys(before.snapshot.nodes).sort());
    expect(observation.browser.probes.map((probe) => probe.kind)).toEqual(["hover-content", "hover-content"]);
    expect(observation.browser.before).toBeUndefined();
    await close();
  });
});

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

describe("hover probe over the 29 fixture pages", () => {
  it("finds all 29", () => expect(FIXTURE_IDS).toHaveLength(29));

  it("runs on every page at the default waits without a failure, and puts each page back", { timeout: 600_000 }, async () => {
    const outcomes: { id: string; error?: string; results: string[] }[] = [];
    const queue = [...FIXTURE_IDS];
    // Four pages at a time, each in its own context.
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        const { page: tab, close } = await openFixture(id);
        const context: ObserveContext = { runId: `run_${id}`, flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore(`run_${id}`), environment: { ...ENVIRONMENT, viewport: { width: 1280, height: 800 } }, steps: 0 };
        try {
          const { observation } = await observeHover(tab, context);
          outcomes.push({ id, results: observation.browser.probes.map((probe) => JSON.stringify(probe.kind === "hover-content" ? { key: probe.key, via: probe.via, persistent: probe.persistent, hoverable: probe.hoverable, dismissible: probe.dismissible } : probe.kind)) });
        } catch (error) {
          outcomes.push({ id, error: (error as Error).message, results: [] });
        } finally {
          await close();
        }
      }
    }));
    outcomes.sort((a, b) => a.id.localeCompare(b.id));
    expect(outcomes.filter((outcome) => outcome.error)).toEqual([]);
    // None of the 29 shows content on hover or focus today; a new result here needs a look before
    // the 1.4.13 rule lands (decision 0007 if a frozen fixture turns out to fail it).
    expect(outcomes.filter((outcome) => outcome.results.length > 0)).toEqual([]);
  });
});
