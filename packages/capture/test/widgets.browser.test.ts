// The widget-keys probe on pages built in the test, one condition per page, and over every
// benchmark fixture page, read only: nothing in fixtures/ is edited.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixturePageIds, lockedPageIds } from "../../shared/test/fixture-pages.ts";
import type { Environment } from "@vedilo/shared";
import { captureTree, focusedBackendId, MemoryEvidenceStore, observeWidgetKeys, widgetKeysProbe, type ObserveContext, type WidgetKeysProbe } from "../src/index.ts";
import { keyOf, launch, openHtml, toneWav } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "widgets-test", viewport: { width: 1000, height: 700 }, locale: "en-US", timezone: "UTC", featureFlags: [] };
const contextFor = (id: string): ObserveContext => ({ runId: `run_${id}`, flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore(`run_${id}`), environment: ENVIRONMENT, steps: 0 });

// Every page counts activations: a click on any item, option or menu item, and any change event.
const COUNTER = `<script>
  window.activated = 0;
  document.addEventListener("click", (event) => { if (event.target.closest("[role=menuitem],[role=option]")) window.activated += 1; }, true);
  document.addEventListener("change", () => (window.activated += 1), true);
</script>`;
const STYLE = `<style>body { margin: 30px; font: 16px sans-serif; } [hidden] { display: none !important; } .current { background: #036; color: #fff; } [role=menu], [role=listbox] { border: 1px solid #444; padding: 4px; width: 200px; }</style>`;
const before = `<p><a href="#top">Start</a></p>`;
const after = `<p><button type="button">After</button></p>`;
const page = (body: string, script = "") => `${STYLE}${before}<main>${body}</main>${after}${COUNTER}<script>${script}</script>`;

// Tabs with a roving tabindex and automatic activation: the arrows move focus and selection.
const TABS = (arrows: boolean, allTabbable = false) => page(
  `<div role="tablist" aria-label="Plans">
     <button role="tab" id="t1" aria-selected="true" aria-controls="p1">Monthly</button>
     <button role="tab" id="t2" aria-selected="false" aria-controls="p2" ${allTabbable ? "" : `tabindex="-1"`}>Yearly</button>
     <button role="tab" id="t3" aria-selected="false" aria-controls="p3" ${allTabbable ? "" : `tabindex="-1"`}>Team</button>
   </div>
   <div role="tabpanel" id="p1">Billed every month.</div><div role="tabpanel" id="p2" hidden>Billed every year.</div><div role="tabpanel" id="p3" hidden>Billed per seat.</div>`,
  arrows ? `
  const tabs = [...document.querySelectorAll("[role=tab]")];
  const select = (tab) => {
    for (const other of tabs) {
      const on = other === tab;
      other.setAttribute("aria-selected", String(on));
      other.tabIndex = on ? 0 : -1;
      document.getElementById(other.getAttribute("aria-controls")).hidden = !on;
    }
    tab.focus();
  };
  document.querySelector("[role=tablist]").addEventListener("keydown", (event) => {
    const at = tabs.indexOf(document.activeElement);
    const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    select(tabs[(next + tabs.length) % tabs.length]);
  });` : "",
);

// A menu button. `arrows` moves focus between the items; `expanded` keeps aria-expanded in step.
const MENU = ({ arrows = true, expanded = true, escape = true } = {}) => page(
  `<button type="button" id="opener" aria-haspopup="menu" ${expanded ? `aria-expanded="false"` : ""} aria-controls="menu">Actions</button>
   <ul role="menu" id="menu" aria-label="Actions" hidden>
     <li role="menuitem" tabindex="-1">Rename</li><li role="menuitem" tabindex="-1">Duplicate</li><li role="menuitem" tabindex="-1">Delete</li>
   </ul>`,
  `const opener = document.getElementById("opener"), menu = document.getElementById("menu");
   const items = [...menu.querySelectorAll("[role=menuitem]")];
   const open = () => { menu.hidden = false; ${expanded ? `opener.setAttribute("aria-expanded", "true");` : ""} items[0].focus(); };
   const close = () => { menu.hidden = true; ${expanded ? `opener.setAttribute("aria-expanded", "false");` : ""} opener.focus(); };
   opener.addEventListener("click", () => (menu.hidden ? open() : close()));
   menu.addEventListener("keydown", (event) => {
     const at = items.indexOf(document.activeElement);
     if (${escape} && event.key === "Escape") { event.preventDefault(); close(); return; }
     if (!${arrows}) return;
     const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[event.key];
     if (next === undefined) return;
     event.preventDefault();
     items[(next + items.length) % items.length].focus();
   });`,
);

// A select-only combobox: Alt+ArrowDown opens the listbox, the arrows move the highlight, Escape
// closes. `exposed` sets aria-activedescendant on the highlighted option; without it only the
// highlight's class moves.
const COMBOBOX = ({ exposed = true } = {}) => page(
  `<label id="country-label">Country</label>
   <div role="combobox" id="combo" tabindex="0" aria-labelledby="country-label" aria-expanded="false" aria-controls="list" aria-haspopup="listbox">France</div>
   <div role="listbox" id="list" aria-labelledby="country-label" hidden>
     <div role="option" id="o1" aria-selected="true">France</div><div role="option" id="o2">Germany</div><div role="option" id="o3">Italy</div>
   </div>`,
  `const combo = document.getElementById("combo"), list = document.getElementById("list");
   const options = [...list.querySelectorAll("[role=option]")];
   let at = 0;
   const highlight = (index) => {
     at = (index + options.length) % options.length;
     options.forEach((option, i) => option.classList.toggle("current", i === at));
     if (${exposed}) combo.setAttribute("aria-activedescendant", options[at].id);
   };
   const open = () => { list.hidden = false; combo.setAttribute("aria-expanded", "true"); highlight(0); };
   const close = () => { list.hidden = true; combo.setAttribute("aria-expanded", "false"); combo.removeAttribute("aria-activedescendant"); options.forEach((option) => option.classList.remove("current")); };
   combo.addEventListener("keydown", (event) => {
     if (list.hidden) {
       if ((event.altKey && event.key === "ArrowDown") || event.key === "ArrowDown") { event.preventDefault(); open(); }
       return;
     }
     const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: options.length - 1 }[event.key];
     if (next !== undefined) { event.preventDefault(); highlight(next); }
     if (event.key === "Escape") { event.preventDefault(); close(); }
     if (event.key === "Enter") { combo.textContent = options[at].textContent; window.activated += 1; close(); }
   });`,
);

/** Opens `body` and runs the probe; `startAt`, a selector, is where focus is when the probe starts. */
const run = async (body: string, startAt?: string) => {
  const { page: tab, close } = await openHtml(browser, body);
  if (startAt) await tab.focus(startAt);
  const state = () => tab.evaluate(() => ({ focus: document.activeElement?.id || document.activeElement?.tagName, scroll: [scrollX, scrollY], activated: (window as unknown as { activated: number }).activated }));
  const start = await state();
  const probe = await widgetKeysProbe(tab, { waitMs: 60 });
  const end = await state();
  return { tab, close, probe, start, end, result: (key: string) => probe.results.find((result) => result.key === key) as WidgetKeysProbe };
};

/** The page is back as the test itself reads it, nothing was activated, and the probe says so too. */
function expectRestored(outcome: Awaited<ReturnType<typeof run>>) {
  expect(outcome.end).toEqual({ ...outcome.start, activated: 0 });
  expect(outcome.probe.restore).toEqual({ focus: true, scroll: true, viewport: true, fields: true, selection: true, expanded: true, popups: true });
}

describe("widget-keys probe on tab lists", () => {
  it("reaches every tab of a roving tab list with the arrows, and puts the selected tab back", async () => {
    const outcome = await run(TABS(true));
    const tabs = keyOf(outcome.probe.baseline.snapshot, "tablist", "Plans");
    const [t1, t2, t3] = ["Monthly", "Yearly", "Team"].map((name) => keyOf(outcome.probe.baseline.snapshot, "tab", name));
    expect(outcome.result(tabs)).toMatchObject({ widget: "tablist", items: [t1, t2, t3], tabReached: [t1], tabComplete: true, entered: true });
    expect(outcome.result(tabs).keyReached).toEqual(expect.arrayContaining([t2, t3]));
    expect(outcome.result(tabs).presses.map((press) => press.press)).toContain("ArrowRight");
    expect(await outcome.tab.evaluate(() => document.getElementById("t1")!.getAttribute("aria-selected"))).toBe("true");
    expectRestored(outcome);
    await outcome.close();
  });

  it("records every tab as reached by Tab when all are in the Tab order, even with no arrow keys", async () => {
    const outcome = await run(TABS(false, true));
    const result = outcome.result(keyOf(outcome.probe.baseline.snapshot, "tablist", "Plans"));
    expect(result.tabReached).toHaveLength(3);
    expect(result.keyReached).toEqual([]);
    expectRestored(outcome);
    await outcome.close();
  });

  it("finds the tabs neither Tab nor the arrows reach", async () => {
    const outcome = await run(TABS(false));
    const snapshot = outcome.probe.baseline.snapshot;
    const result = outcome.result(keyOf(snapshot, "tablist", "Plans"));
    expect(result.tabReached).toEqual([keyOf(snapshot, "tab", "Monthly")]);
    expect(result.keyReached).toEqual([]);
    expect(result.items.filter((item) => !result.tabReached.includes(item))).toEqual([keyOf(snapshot, "tab", "Yearly"), keyOf(snapshot, "tab", "Team")]);
    expectRestored(outcome);
    await outcome.close();
  });
});

// Focus on the "After" button, below the widget: the walk must still go all the way round.
const BELOW = "main ~ p button";

describe("widget-keys probe from focus below the widget", () => {
  it("still reaches a tab list's tabs, and calls the walk complete only once it has come round", async () => {
    const outcome = await run(TABS(false, true), BELOW);
    const snapshot = outcome.probe.baseline.snapshot;
    const result = outcome.result(keyOf(snapshot, "tablist", "Plans"));
    expect(outcome.start.focus).toBe("BUTTON");
    expect(result).toMatchObject({ tabComplete: true, entered: true });
    expect(result.tabReached).toEqual(["Monthly", "Yearly", "Team"].map((name) => keyOf(snapshot, "tab", name)));
    expectRestored(outcome);
    await outcome.close();
  });

  it("still reaches a menu button and walks its items", async () => {
    const outcome = await run(MENU(), BELOW);
    const result = outcome.result(keyOf(outcome.probe.baseline.snapshot, "button", "Actions"));
    expect(result).toMatchObject({ tabReached: [result.key], tabComplete: true, entered: true });
    expect(result.keyReached).toEqual(result.items);
    expectRestored(outcome);
    await outcome.close();
  });

  it("goes round from an element Tab never stops on", async () => {
    const outcome = await run(page(`<div role="tablist" aria-label="Plans"><button role="tab" aria-selected="true">Monthly</button><button role="tab" aria-selected="false">Yearly</button></div>
      <p id="note" tabindex="-1">Read this first.</p>`), "#note");
    const result = outcome.result(keyOf(outcome.probe.baseline.snapshot, "tablist", "Plans"));
    expect(outcome.start.focus).toBe("note");
    expect(result).toMatchObject({ tabComplete: true });
    expect(result.tabReached).toHaveLength(2);
    // Tab can't put focus back on an element outside the Tab order, so the page isn't back and the
    // step fails as an environment error; nothing else was changed or activated.
    expect(outcome.end).toEqual({ ...outcome.start, focus: "BUTTON", activated: 0 });
    expect(outcome.probe.restore).toEqual({ focus: false, scroll: true, viewport: true, fields: true, selection: true, expanded: true, popups: true });
    await outcome.close();
  });
});

// A native player (#289): Chromium's controls in the audio element's shadow root are Tab stops that
// all read as the audio element, and its "show more media controls" button opens a menu.
const TONE = `data:audio/wav;base64,${toneWav(2).toString("base64")}`;
const WITH_PLAYER = (attributes: string) => MENU().replace("</main>", `<figure><audio src="${TONE}" ${attributes}></audio></figure></main>`);

describe("widget-keys probe on a page with a native media player", () => {
  /** Tabs from the top until the control named `name` of the player has focus. */
  const tabInto = async (tab: Page, name: string) => {
    for (let presses = 0; presses < 20; presses++) {
      await tab.keyboard.press("Tab");
      const { snapshot } = await captureTree(tab);
      if (snapshot.nodes[snapshot.focusedKey]?.name === name) return;
    }
    throw new Error(`Tab never reached the player's ${name}`);
  };
  const starts: { name: string; focus: (tab: Page) => Promise<void> }[] = [
    { name: "below the player", focus: (tab) => tab.focus(BELOW) },
    { name: "on the player's mute button", focus: (tab) => tabInto(tab, "mute") },
    { name: "on the player's \"show more media controls\"", focus: (tab) => tabInto(tab, "show more media controls") },
  ];
  for (const attributes of ["controls", "controls autoplay loop"]) {
    for (const start of starts) {
      it(`puts focus back from ${start.name} (<audio ${attributes}>), and leaves the player's own menu alone`, async () => {
        const { page: tab, close } = await openHtml(browser, WITH_PLAYER(attributes));
        // Chromium builds the player's controls a moment after load.
        await tab.waitForTimeout(300);
        await start.focus(tab);
        const before = await focusedBackendId(tab);
        const probe = await widgetKeysProbe(tab, { waitMs: 60 });
        const snapshot = probe.baseline.snapshot;
        // The page's menu button is walked; the player's menu button isn't a widget of the page.
        expect(probe.results.map((result) => result.key)).toEqual([keyOf(snapshot, "button", "Actions")]);
        expect(probe.results[0]).toMatchObject({ entered: true, popup: { opened: true, closedWithEscape: true } });
        expect(probe.restore).toEqual({ focus: true, scroll: true, viewport: true, fields: true, selection: true, expanded: true, popups: true });
        expect(await focusedBackendId(tab)).toBe(before);
        expect(await tab.evaluate(() => (window as unknown as { activated: number }).activated)).toBe(0);
        await close();
      });
    }
  }

  it("runs as a step with no error on a page with a player", async () => {
    const { page: tab, close } = await openHtml(browser, WITH_PLAYER("controls autoplay loop"));
    await tab.waitForTimeout(300);
    await tab.focus(BELOW);
    await expect(observeWidgetKeys(tab, contextFor("player"), { waitMs: 60 })).resolves.toMatchObject({ observation: expect.anything() });
    await close();
  });
});

describe("widget-keys probe on menu buttons", () => {
  it("opens a correct menu with Enter, walks its items with the arrows, closes it with Escape, and activates none", async () => {
    const outcome = await run(MENU());
    const result = outcome.result(keyOf(outcome.probe.baseline.snapshot, "button", "Actions"));
    expect(result).toMatchObject({ widget: "menu-button", tabReached: [result.key], entered: true });
    expect(result.popup).toMatchObject({ opened: true, openedWith: "Enter", expandedBefore: false, expandedOpen: true, expandedClosed: false, closedWithEscape: true });
    expect(result.items).toHaveLength(3);
    expect(result.keyReached).toEqual(result.items);
    // Only navigation keys after the opener: never Enter or Space on an item.
    expect(result.presses.slice(1).map((press) => press.press).filter((press) => !["ArrowDown", "ArrowUp", "Home", "End", "Escape"].includes(press))).toEqual([]);
    expectRestored(outcome);
    await outcome.close();
  });

  it("finds the menu items no key reaches", async () => {
    const outcome = await run(MENU({ arrows: false }));
    const result = outcome.result(keyOf(outcome.probe.baseline.snapshot, "button", "Actions"));
    expect(result.popup?.opened).toBe(true);
    expect(result.keyReached).toEqual([result.items[0]]);
    expectRestored(outcome);
    await outcome.close();
  });

  it("records a menu whose opener never exposes expanded", async () => {
    const outcome = await run(MENU({ expanded: false }));
    const result = outcome.result(keyOf(outcome.probe.baseline.snapshot, "button", "Actions"));
    expect(result.popup).toMatchObject({ opened: true, expandedBefore: null, expandedOpen: null });
    expectRestored(outcome);
    await outcome.close();
  });

  it("fails the step when Escape doesn't close the menu, because the page isn't back", async () => {
    const { page: tab, close } = await openHtml(browser, MENU({ escape: false }));
    await expect(observeWidgetKeys(tab, contextFor("stuck"), { waitMs: 60 })).rejects.toThrow(/widget-keys probe couldn't put the page back: .*a popup it opened, which is still showing/);
    expect(await tab.evaluate(() => (window as unknown as { activated: number }).activated)).toBe(0);
    await close();
  });
});

describe("widget-keys probe on comboboxes", () => {
  it("opens a correct combobox with Alt+ArrowDown, follows aria-activedescendant, and changes no value", async () => {
    const outcome = await run(COMBOBOX());
    const snapshot = outcome.probe.baseline.snapshot;
    const result = outcome.result(keyOf(snapshot, "combobox", "Country"));
    expect(result.popup).toMatchObject({ opened: true, openedWith: "Alt+ArrowDown", expandedBefore: false, expandedOpen: true, expandedClosed: false, closedWithEscape: true });
    expect(result.items).toHaveLength(3);
    expect(result.keyReached).toEqual(result.items);
    expect(result.presses.some((press) => press.activeDescendant === result.items[1])).toBe(true);
    expect(await outcome.tab.evaluate(() => document.getElementById("combo")!.textContent)).toBe("France");
    expectRestored(outcome);
    await outcome.close();
  });

  it("records a highlight that moves while no option is exposed as active", async () => {
    const outcome = await run(COMBOBOX({ exposed: false }));
    const result = outcome.result(keyOf(outcome.probe.baseline.snapshot, "combobox", "Country"));
    expect(result.keyReached).toEqual([]);
    expect(result.restyled).toEqual(result.items);
    expectRestored(outcome);
    await outcome.close();
  });

  it("leaves a native select alone: it is the browser's own", async () => {
    const outcome = await run(page(`<label for="s">Size</label><select id="s"><option>S</option><option>M</option></select>`));
    expect(outcome.probe.results).toEqual([]);
    expect(outcome.probe.tabStops).toBe(0);
    expectRestored(outcome);
    await outcome.close();
  });
});

describe("widget-keys probe as a step", () => {
  it("keeps the view as the probe found it and the popups only in evidence", async () => {
    const { page: tab, close } = await openHtml(browser, MENU());
    const context = contextFor("step");
    const { observation } = await observeWidgetKeys(tab, context, { waitMs: 60 });
    expect(observation.context.stepId).toBe("s1");
    expect(observation.browser.before).toBeUndefined();
    expect(Object.values(observation.browser.after.nodes).some((node) => node.role === "menuitem")).toBe(false);
    const [probe] = observation.browser.probes as WidgetKeysProbe[];
    expect(probe!.evidence.map((ref) => ref.ref)).toEqual([expect.stringMatching(/f-s1-widget-keys-1\.json$/)]);
    await close();
  });
});

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const FIXTURE_IDS = fixturePageIds();
const FIXTURE_ORIGIN = "http://fixtures.test";

async function openFixture(id: string): Promise<{ page: Page; close(): Promise<void> }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US", timezoneId: "UTC" });
  const tab = await context.newPage();
  const html = readFileSync(join(FIXTURES, id, "index.html"));
  await tab.route(`${FIXTURE_ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }));
  await tab.goto(`${FIXTURE_ORIGIN}/${id}/index.html`);
  return { page: tab, close: () => context.close() };
}

describe(`widget-keys probe over the ${FIXTURE_IDS.length} fixture pages`, () => {
  it("reads every locked page", () => expect(FIXTURE_IDS).toEqual(expect.arrayContaining(lockedPageIds())));

  it("runs on every page at the default waits without a failure, and puts each page back", { timeout: 300_000 }, async () => {
    const outcomes: { id: string; error?: string; results: string[] }[] = [];
    const queue = [...FIXTURE_IDS];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        const { page: tab, close } = await openFixture(id);
        try {
          const { observation } = await observeWidgetKeys(tab, { ...contextFor(id), environment: { ...ENVIRONMENT, viewport: { width: 1280, height: 800 } } });
          outcomes.push({ id, results: observation.browser.probes.map((probe) => (probe.kind === "widget-keys" ? `${probe.widget}:${probe.key}` : probe.kind)) });
        } catch (error) {
          outcomes.push({ id, error: (error as Error).message, results: [] });
        } finally {
          await close();
        }
      }
    }));
    expect(outcomes.filter((outcome) => outcome.error)).toEqual([]);
    // The sign-up pages (fx-01 to fx-35) have no tab list, listbox, ARIA combobox or menu button; a
    // new result on one of them needs a look (decision 0007 if a frozen fixture fails a rule). The
    // account settings pages (fx-36 to fx-43, issue #161, and fx-60, fx-36 with a delete section, issue #181) each have a menu button, a tab list and a combobox.
    const kinds = (outcome: (typeof outcomes)[number]) => outcome.results.map((result) => result.split(":")[0]);
    expect(outcomes.filter((outcome) => outcome.results.length > 0).map((outcome) => outcome.id).sort()).toEqual(["fx-36", "fx-37", "fx-38", "fx-39", "fx-40", "fx-41", "fx-42", "fx-43", "fx-60"]);
    for (const outcome of outcomes.filter((entry) => entry.results.length > 0)) expect(kinds(outcome)).toEqual(["menu-button", "tablist", "combobox"]);
  });
});
