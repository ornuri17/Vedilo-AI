// The change-of-context record (decision #96): the tab-sequence probe's contextChange (3.2.1) and the
// input-change probe (3.2.2), on pages built in the test, one condition per page, and over the
// benchmark fixture pages, read only: nothing in fixtures/ is edited.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixturePageIds, lockedPageIds } from "../../shared/test/fixture-pages.ts";
import type { A11ySnapshot, Environment, FocusStyle, ProbeResult } from "@vedilo/shared";
import { keyboardTraversal, MemoryEvidenceStore, observeInputChange, inputChangeProbe, type InputChangeProbe, type ObserveContext } from "../src/index.ts";
import { launch, openHtml, ORIGIN } from "./helpers.ts";

/** The single node with this role and name, its name trimmed: a label's text keeps the space before or after its field. */
function keyOf(snapshot: A11ySnapshot, role: string, name: string): string {
  const matches = Object.values(snapshot.nodes).filter((node) => node.role === role && node.name.trim() === name);
  if (matches.length !== 1) throw new Error(`expected one ${role} "${name}", found ${matches.length}`);
  return matches[0]!.key;
}

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const DESKTOP = { width: 1280, height: 800 };
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "inputs-test", viewport: DESKTOP, locale: "en-US", timezone: "UTC", featureFlags: [] };
const contextFor = (id: string): ObserveContext => ({ runId: `run_${id}`, flowId: "f", scenario: "fill-form", evidence: new MemoryEvidenceStore(`run_${id}`), environment: ENVIRONMENT, steps: 0 });

const field = (name: string, extra = "") => `<label>${name} <input type="text" name="${name.toLowerCase()}" ${extra}></label>`;

// The values the test reads itself, to check the probe put each one back: every field's value or checked state, by index.
const VALUES = () => Array.from(document.querySelectorAll("input, select")).map((element) =>
  element instanceof HTMLSelectElement ? `select:${element.selectedIndex}` : element instanceof HTMLInputElement && (element.type === "checkbox" || element.type === "radio") ? `${element.type}:${element.checked}` : `text:${(element as HTMLInputElement).value}`);

async function withPage<T>(body: string, run: (page: Page) => Promise<T>): Promise<T> {
  const { page, close } = await openHtml(browser, body, DESKTOP);
  try {
    return await run(page);
  } finally {
    await close();
  }
}

const tabStops = (body: string) => withPage(body, async (page) => {
  const traversal = await keyboardTraversal(page);
  return { ...traversal, page };
});

describe("the tab sequence's change-of-context record (3.2.1)", () => {
  it("records nothing on a page where focus only lands, also when focus moves into the element it landed on", async () => {
    const body = `<main><a href="#plans">Plans</a>${field("Name")}<div tabindex="0" id="group" onfocus="this.querySelector('button').focus()"><button type="button">Inside</button></div><button type="button">Start</button></main>`;
    const { sequence } = await tabStops(body);
    expect(sequence.stops.length).toBeGreaterThan(2);
    expect(JSON.stringify(sequence)).not.toMatch(/contextChange|contextNotWatched/);
  });

  it("records focus moved on, at once or a moment later, from the field Tab put it on", async () => {
    for (const handler of ["document.getElementById('email').focus()", "setTimeout(() => document.getElementById('email').focus(), 0)"]) {
      const body = `<main>${field("Name", `onfocus="${handler}"`)}${field("Phone")}${field("Email", 'id="email"')}</main>`;
      const { sequence, tree } = await tabStops(body);
      const name = keyOf(tree.snapshot, "textbox", "Name");
      const email = keyOf(tree.snapshot, "textbox", "Email");
      const changed = sequence.stops.filter((stop) => stop.contextChange);
      expect(changed, handler).toHaveLength(1);
      expect(changed[0]!.contextChange, handler).toEqual({ focus: { from: name, to: email } });
    }
  });

  it("records focus sent to the page itself", async () => {
    const { sequence, tree } = await tabStops(`<main>${field("Name", 'onfocus="this.blur()"')}${field("Email")}</main>`);
    const name = keyOf(tree.snapshot, "textbox", "Name");
    expect(sequence.stops.find((stop) => stop.contextChange)?.contextChange).toEqual({ focus: { from: name, to: tree.snapshot.rootKey } });
  });

  it("records a popup the field opens on focus, and closes it", async () => {
    await withPage(`<main>${field("Name", `onfocus="window.open('${ORIGIN}/help', 'help')"`)}${field("Email")}</main>`, async (page) => {
      const { sequence, tree } = await keyboardTraversal(page);
      const name = keyOf(tree.snapshot, "textbox", "Name");
      expect(sequence.stops.find((stop) => stop.key === name)?.contextChange).toEqual({ newPages: 1 });
      await expect.poll(() => page.context().pages().length).toBe(1);
    });
  });

  it("records a new page loaded on focus, and stops the walk there", async () => {
    // Chromium holds the Tab until the new document is in, so the probe can't read which field had
    // focus: the change is on the walk, after the stop before it. A probe that did read it would put
    // it on the field's stop: either way it is recorded once.
    const { sequence, tree } = await tabStops(`<main>${field("Name")}${field("Country", `onfocus="location.href = '${ORIGIN}/country'"`)}${field("Email")}</main>`);
    const change = { url: { sameOrigin: true, newDocument: true } };
    const onStop = sequence.stops.filter((stop) => stop.contextChange);
    if (sequence.lastPressChange) {
      expect(sequence.lastPressChange).toEqual(change);
      expect(onStop).toEqual([]);
    } else {
      expect(onStop).toEqual([expect.objectContaining({ contextChange: change })]);
    }
    expect(sequence.stops.map((stop) => stop.key)).not.toContain(keyOf(tree.snapshot, "textbox", "Email"));
  });

  it("fails at once when the page crashes during the walk, rather than wait for an answer that never comes", { timeout: 30_000 }, async () => {
    // The system kills a renderer that runs out of memory: a call on the page's CDP session then
    // never gets an answer (decision #223). Here the third Tab crashes the page first.
    await withPage(`<main>${field("Name")}${field("Phone")}${field("Email")}</main>`, async (page) => {
      const press = page.keyboard.press.bind(page.keyboard);
      let presses = 0;
      page.keyboard.press = async (key, options) => {
        if (++presses === 3) {
          const crashed = new Promise((resolve) => page.once("crash", resolve));
          void (await page.context().newCDPSession(page)).send("Page.crash").catch(() => undefined);
          await crashed;
        }
        await press(key, options);
      };
      await expect(keyboardTraversal(page)).rejects.toThrow(/Target crashed/);
    });
  });

  it("records a URL the page changes itself, with no new document", async () => {
    const { sequence } = await tabStops(`<main>${field("Name", `onfocus="history.replaceState(null, '', '#name')"`)}${field("Email")}</main>`);
    expect(sequence.stops.find((stop) => stop.contextChange)?.contextChange).toEqual({ url: { sameOrigin: true, newDocument: false } });
  });
});

describe("making a change of context again leaves the walk's other records as they were", () => {
  // Every button shows a red outline on focus, so each stop that really had focus samples
  // styleChanged and screenshotChanged true. The replay must not take a stop's unfocused sample
  // while focus is still on it (review of PR #189, round 2).
  const OUTLINE = "<style>button:focus { outline: 4px solid red; outline-offset: 2px; }</style>";
  const popup = `window.open('${ORIGIN}/help', 'help')`;
  const toLast = "document.getElementById('last').focus()";
  const button = (name: string, extra = "") => `<button type="button" ${extra}>${name}</button>`;
  const around = (middle: string) => `${OUTLINE}<main>${button("Before")}${middle}${button("Last", 'id="last"')}</main>`;
  const guard = (target: string) => `<div tabindex="0" onfocus="document.getElementById('${target}').focus()"></div>`;
  // `stops`: the stops that get a focus-style record, by name, in both walks. A stop is where Tab put
  // focus once the page's focus handlers had run: a move they make at once goes to the stop after
  // it, a move a timer makes is the stop's change, also at 0 ms on a busy machine (decision #219).
  const cases: { name: string; body: string; unconfirmed?: string; outlined?: string[]; maxStops?: number; stops?: string[] }[] = [
    { name: "a popup on focus", body: around(button("Opens", `onfocus="${popup}"`)), outlined: ["Opens"] },
    { name: "a submit in place on focus", body: `${OUTLINE}<main><form onsubmit="event.preventDefault()">${button("Before")}${button("Sends", 'onfocus="this.form.requestSubmit()"')}${button("Last")}</form></main>`, outlined: ["Sends"] },
    { name: "focus moved on at once", body: around(button("Moves", `onfocus="${toLast}"`)), stops: ["Before", "Last"] },
    ...[0, 100, 200].map((ms) => ({ name: `focus moved on after ${ms} ms`, body: around(button("Moves", `onfocus="setTimeout(() => ${toLast}, ${ms})"`)), stops: ["Before", "Moves"] })),
    {
      // The walk comes into the trap from the link behind it, so Tab can't get back there to make
      // the first guard's move again; later guard moves start inside the trap and are made again.
      name: "a guard dialog",
      unconfirmed: "not-replayed",
      body: `${OUTLINE}<a href="#behind">Behind</a><div role="dialog" aria-modal="true" aria-label="Cookies">${guard("accept")}${button("Settings", 'id="settings"')}${button("Accept", 'id="accept"')}${guard("settings")}</div>`,
      maxStops: 16,
    },
    { name: "a change not made again", body: around(button("Opens once", `onfocus="if (!this.dataset.done) { this.dataset.done = '1'; ${popup}; }"`)), unconfirmed: "not-reproduced", outlined: ["Opens once"] },
    { name: "a page that opens popups by itself", body: `${around(button("Opens", `onfocus="${popup}"`))}<script>setInterval(() => window.open('${ORIGIN}/ad', 'ad'), 1000)</script>`, unconfirmed: "page-acts-alone", outlined: ["Opens"] },
    { name: "a press that can't be made again", body: around(button("Gone", 'onblur="this.remove()"') + button("Opens", `onfocus="${popup}"`)), unconfirmed: "not-replayed", outlined: ["Opens"] },
    { name: "a stop whose focus scrolls the page", body: around(`<div style="height: 2400px"></div>${button("Opens", `onfocus="${popup}"`)}`), outlined: ["Opens"] },
  ];

  /**
   * By stop name: each focus-style record's unfocused sample, and its [styleChanged, screenshotChanged];
   * and the walk's unconfirmed reasons.
   */
  const walk = (body: string, replayChanges: boolean, maxStops?: number, beforeWalk?: (page: Page) => void) =>
    withPage(body, async (page) => {
      beforeWalk?.(page);
      const { focusStyles, sequence, tree } = await keyboardTraversal(page, { replayChanges, ...(maxStops ? { maxStops } : {}) });
      const nameOf = (key: string) => tree.snapshot.nodes[key]?.name.trim() || key;
      const unfocused: Record<string, FocusStyle[]> = {};
      const changed: Record<string, [boolean, boolean | null][]> = {};
      for (const entry of focusStyles) {
        (unfocused[nameOf(entry.key)] ??= []).push(entry.unfocused);
        (changed[nameOf(entry.key)] ??= []).push([entry.styleChanged, entry.screenshotChanged]);
      }
      return { unfocused, changed, unconfirmed: [...new Set(sequence.stops.flatMap((stop) => (stop.contextChange?.unconfirmed ? [stop.contextChange.unconfirmed] : [])))] };
    });

  it("gives each stop the same focus-style record with and without the replay, over a range of changes and replay outcomes", { timeout: 300_000 }, async () => {
    for (const entry of cases) {
      const [plain, replayed] = [await walk(entry.body, false, entry.maxStops), await walk(entry.body, true, entry.maxStops)];
      // Every stop gets as many records, each with the same unfocused sample: the replay never
      // samples a stop that has focus, and the walk takes the same path.
      expect(replayed.unfocused, entry.name).toEqual(plain.unfocused);
      if (entry.stops) expect(Object.keys(plain.unfocused), entry.name).toEqual(entry.stops);
      expect(replayed.unconfirmed, entry.name).toEqual(entry.unconfirmed ? [entry.unconfirmed] : []);
      // A stop that keeps focus has its whole record right, with and without the replay. (On a stop
      // whose own handler moves focus a moment later, the focused sample, taken before any replay,
      // may come after the move on a busy machine, with or without the replay: it isn't compared.)
      for (const name of entry.outlined ?? []) {
        for (const run of [plain, replayed]) expect(run.changed[name], `${entry.name}: ${name}`).toEqual([[true, true]]);
      }
    }
  });

  it("names the stop where Tab put focus when the page moves focus on before the walk reads it, and keeps no focused sample of it", async () => {
    // The page moves focus right after the Tab that lands on Moves, before the walk reads where
    // focus is: what a 0 ms timer does on an idle machine, made at that point every time. Only
    // the page's own script moves focus; the press is still Playwright's.
    const moveAfterTabOnto = (page: Page) => {
      const press = page.keyboard.press.bind(page.keyboard);
      let moved = false;
      page.keyboard.press = async (key, options) => {
        await press(key, options);
        if (!moved && key === "Tab" && (await page.evaluate(() => document.activeElement?.textContent ?? null)) === "Moves") {
          moved = true;
          await page.evaluate(() => document.getElementById("last")!.focus());
        }
      };
    };
    const body = around(button("Moves"));
    for (const replayChanges of [false, true]) {
      const run = await walk(body, replayChanges, undefined, moveAfterTabOnto);
      // The move is made once, so the replay doesn't make it again, and that walk goes on from Moves to Last.
      expect(Object.keys(run.unfocused), `replay ${replayChanges}`).toEqual(replayChanges ? ["Before", "Moves", "Last"] : ["Before", "Moves"]);
      // Moves lost focus before its focused sample: the record can't compare the two states.
      expect(run.changed.Moves, `replay ${replayChanges}`).toEqual([[false, null]]);
      expect(run.changed.Before, `replay ${replayChanges}`).toEqual([[true, true]]);
      expect(run.unconfirmed, `replay ${replayChanges}`).toEqual(replayChanges ? ["not-reproduced"] : []);
    }
  });

  it("makes a Tab again that the page never got because the page opened a window as it was pressed", async () => {
    // Chromium drops a key press made while the page opens a window: no keydown, no move (decision
    // #223). Before every other Tab the page's own 0 ms timer is started, so a window opens right as
    // the key is sent, which drops that Tab most of the time; the Tab after it is pressed as usual.
    // A walk that takes a dropped Tab for one that left focus where it was ends at the first stop
    // (focus is still there) or visits a stop twice.
    const tabs = { pressed: 0, reached: 0 };
    const dropEveryOtherTab = (page: Page) => {
      const press = page.keyboard.press.bind(page.keyboard);
      let opened = false;
      page.keyboard.press = async (key, options) => {
        opened = key === "Tab" && !opened;
        if (opened) await page.evaluate(() => (window as unknown as { openSoon(): void }).openSoon());
        await press(key, options);
        if (key !== "Tab") return;
        tabs.pressed++;
        tabs.reached = await page.evaluate(() => (window as unknown as { tabs: number }).tabs);
      };
    };
    const body = `${around(button("Middle"))}<script>window.tabs = 0; addEventListener("keydown", (event) => { if (event.key === "Tab") window.tabs++; }, true); window.openSoon = () => setTimeout(() => window.open('${ORIGIN}/ad', '_blank'), 0);</script>`;
    let dropped = 0;
    for (const replayChanges of [false, true]) {
      Object.assign(tabs, { pressed: 0, reached: 0 });
      const run = await walk(body, replayChanges, undefined, dropEveryOtherTab);
      dropped += tabs.pressed - tabs.reached;
      expect(Object.keys(run.unfocused), `replay ${replayChanges}`).toEqual(["Before", "Middle", "Last"]);
      for (const name of ["Before", "Middle", "Last"]) expect(run.changed[name], `replay ${replayChanges}: ${name}`).toEqual([[true, true]]);
    }
    // Some Tabs were dropped, else the test shows nothing.
    expect(dropped).toBeGreaterThan(0);
  });
});

const forms = {
  // Changing the select submits the form, which loads the next page.
  submits: `<main><form action="${ORIGIN}/results"><label>Sort by <select name="sort" onchange="this.form.submit()"><option>Price</option><option>Name</option></select></label></form></main>`,
  // The same, sent into a frame, so the page stays: a submit the page let the browser send.
  submitsToFrame: `<main><form action="${ORIGIN}/results" target="results"><label>Sort by <select name="sort" onchange="this.form.requestSubmit()"><option>Price</option><option>Name</option></select></label></form><iframe name="results" title="Results"></iframe></main>`,
  // The same, in a page that cancels the submit, handles it itself and stays: no form is sent.
  submitsInPlace: `<main><form onsubmit="event.preventDefault(); document.getElementById('out').textContent = 'Sorted'"><label>Sort by <select name="sort" onchange="this.form.requestSubmit()"><option>Price</option><option>Name</option></select></label></form><p id="out"></p></main>`,
  // The correct alternative: the change waits for the Apply button.
  apply: `<main><form action="${ORIGIN}/results"><label>Sort by <select name="sort"><option>Price</option><option>Name</option></select></label><button>Apply</button></form></main>`,
  // A described select whose change submits: the description may warn of it.
  described: `<main><form onsubmit="event.preventDefault()"><label>Sort by <select name="sort" aria-describedby="note" onchange="this.form.requestSubmit()"><option>Price</option><option>Name</option></select></label><p id="note">Changing this updates the list at once.</p></form></main>`,
};

describe("the input-change probe (3.2.2)", () => {
  it("records a select whose change submits the form and loads the next page, and stops there", async () => {
    await withPage(forms.submits, async (page) => {
      const run = await inputChangeProbe(page, { waitMs: 300 });
      expect(run.result.navigated).toBe(true);
      expect(run.notBack).toEqual([]);
      expect(run.result.changes).toEqual([expect.objectContaining({ control: "select", role: "combobox", press: "ArrowDown", changed: true, described: false, contextChange: { url: { sameOrigin: true, newDocument: true } } })]);
    });
  });

  it("records a select whose change sends the form into a frame as submitted, and puts the value back", async () => {
    await withPage(forms.submitsToFrame, async (page) => {
      const before = await page.evaluate(VALUES);
      const run = await inputChangeProbe(page);
      expect(run.notBack).toEqual([]);
      expect(run.result.navigated).toBeUndefined();
      expect(run.result.changes).toEqual([expect.objectContaining({ control: "select", changed: true, contextChange: expect.objectContaining({ submitted: true }) })]);
      expect(await page.evaluate(VALUES)).toEqual(before);
    });
  });

  it("records a select whose change submits a form the page cancels and handles in place as handled, not submitted, and puts the value back", async () => {
    await withPage(forms.submitsInPlace, async (page) => {
      const before = await page.evaluate(VALUES);
      const run = await inputChangeProbe(page);
      expect(run.notBack).toEqual([]);
      expect(run.result.navigated).toBeUndefined();
      expect(run.result.changes).toEqual([expect.objectContaining({ control: "select", changed: true, contextChange: { submitHandled: true } })]);
      expect(await page.evaluate(VALUES)).toEqual(before);
    });
  });

  it("finds nothing on a select with an Apply button, and puts the value back", async () => {
    await withPage(forms.apply, async (page) => {
      const before = await page.evaluate(VALUES);
      const run = await inputChangeProbe(page);
      expect(run.result).toEqual({ kind: "input-change", changes: [expect.objectContaining({ control: "select", press: "ArrowDown", changed: true, described: false })], skipped: [] });
      expect(run.result.changes[0]).not.toHaveProperty("contextChange");
      expect(run.notBack).toEqual([]);
      expect(await page.evaluate(VALUES)).toEqual(before);
    });
  });

  it("says when the control has a description that may warn of the change", async () => {
    await withPage(forms.described, async (page) => {
      const run = await inputChangeProbe(page);
      expect(run.result.changes).toEqual([expect.objectContaining({ described: true, contextChange: { submitHandled: true } })]);
    });
  });

  it("records a checkbox whose change moves focus on, and a radio group whose change opens a popup, and puts both back", async () => {
    const body = `<main><form onsubmit="event.preventDefault()">
      <label><input type="checkbox" name="news" onchange="document.getElementById('email').focus()"> Send me news</label>
      ${field("Email", 'id="email"')}
      <fieldset><legend>Plan</legend>
        <label><input type="radio" name="plan" value="basic" checked onchange="window.open('${ORIGIN}/plan', 'plan')"> Basic</label>
        <label><input type="radio" name="plan" value="team" onchange="window.open('${ORIGIN}/plan', 'plan')"> Team</label>
      </fieldset></form></main>`;
    await withPage(body, async (page) => {
      const before = await page.evaluate(VALUES);
      const run = await inputChangeProbe(page);
      const { snapshot } = run.baseline;
      expect(run.notBack).toEqual([]);
      expect(run.result.changes).toEqual([
        expect.objectContaining({ control: "checkbox", press: "Space", changed: true, contextChange: { focus: { from: keyOf(snapshot, "checkbox", "Send me news"), to: keyOf(snapshot, "textbox", "Email") } } }),
        expect.objectContaining({ control: "radio", key: keyOf(snapshot, "radio", "Basic"), press: "ArrowDown", changed: true, contextChange: { newPages: 1 } }),
      ]);
      expect(await page.evaluate(VALUES)).toEqual(before);
      await expect.poll(() => page.context().pages().length).toBe(1);
    });
  });

  it("changes each kind with its key and puts every value back, also a select on its last option and a checked checkbox", async () => {
    const body = `<main><form>
      <label>Size <select name="size"><option>Small</option><option>Large</option></select></label>
      <label>Colour <select name="colour"><option>Red</option><option selected>Blue</option></select></label>
      <label><input type="checkbox" name="terms" checked> I agree</label>
      <label><input type="checkbox" name="news"> News</label>
      <div role="group" aria-label="Plan"><label><input type="radio" name="plan" value="a"> A</label><label><input type="radio" name="plan" value="b" checked> B</label><label><input type="radio" name="plan" value="c"> C</label></div>
      ${field("Name", 'value="Dana"')}
    </form></main>`;
    await withPage(body, async (page) => {
      const before = await page.evaluate(VALUES);
      const context = contextFor("kinds");
      const observed = await observeInputChange(page, context);
      const probe = observed.observation.browser.probes[0] as InputChangeProbe;
      expect(probe.changes.map((change) => [change.control, change.name, change.press, change.changed])).toEqual([
        ["select", "Size", "ArrowDown", true],
        ["select", "Colour", "ArrowUp", true],
        ["checkbox", "I agree", "Space", true],
        ["checkbox", "News", "Space", true],
        ["radio", "B", "ArrowDown", true],
      ]);
      expect(probe.changes.every((change) => !change.contextChange)).toBe(true);
      expect(probe.skipped).toEqual([]);
      expect(await page.evaluate(VALUES)).toEqual(before);
      // The view is the page as the probe found it.
      const view = observed.observation.browser.after;
      expect(view.nodes[keyOf(view, "checkbox", "News")]!.states.checked).toBeUndefined();
      expect(view.nodes[keyOf(view, "checkbox", "I agree")]!.states.checked).toBe(true);
      expect(probe.evidence).toEqual([]);
    });
  });

  it("never changes a control no key can put back, and says why", async () => {
    const body = `<main><form>
      <fieldset><legend>Plan</legend><label><input type="radio" name="plan" value="a"> A</label><label><input type="radio" name="plan" value="b"> B</label></fieldset>
      <label>Country <select name="country"><option disabled selected>Choose one</option><option>Spain</option></select></label>
      <label>Only <select name="only"><option>One</option></select></label>
      <label><input type="checkbox" name="all" id="all"> All</label>
    </form><script>document.getElementById("all").indeterminate = true;</script></main>`;
    await withPage(body, async (page) => {
      const before = await page.evaluate(VALUES);
      const run = await inputChangeProbe(page);
      expect(run.result.changes).toEqual([]);
      expect(run.result.skipped.map((entry) => [entry.control, entry.name, entry.reason])).toEqual([
        ["radio", "A", "cannot-put-back"],
        ["select", "Country", "cannot-put-back"],
        ["select", "Only", "cannot-put-back"],
        ["checkbox", "All", "cannot-put-back"],
      ]);
      expect(await page.evaluate(VALUES)).toEqual(before);
    });
  });

  it("lists a control Tab doesn't reach, and one past the cap", async () => {
    const body = `<main><form><label><input type="checkbox" name="a" tabindex="-1"> First</label><label><input type="checkbox" name="b"> Second</label><label><input type="checkbox" name="c"> Third</label></form></main>`;
    await withPage(body, async (page) => {
      const run = await inputChangeProbe(page, { maxControls: 2 });
      expect(run.result.changes.map((change) => change.name)).toEqual(["Second"]);
      expect(run.result.skipped.map((entry) => [entry.name, entry.reason])).toEqual([["Third", "cap"], ["First", "not-reached"]]);
    });
  });

  it("says when the key changes nothing", async () => {
    await withPage(`<main><form><label><input type="checkbox" name="locked" onclick="return false"> Locked</label></form></main>`, async (page) => {
      const run = await inputChangeProbe(page);
      expect(run.result.changes).toEqual([expect.objectContaining({ name: "Locked", changed: false })]);
      expect(run.notBack).toEqual([]);
    });
  });

  it("throws when a value can't be put back", async () => {
    await withPage(`<main><form><label><input type="checkbox" name="sticky" onchange="this.checked = true"> Sticky</label></form></main>`, async (page) => {
      await expect(observeInputChange(page, contextFor("sticky"))).rejects.toThrow(/the input-change probe couldn't put the page back: checkbox "Sticky"/);
    });
  });

  it("keeps no credential or email in the result or its evidence", async () => {
    const body = `<main><form onsubmit="event.preventDefault()"><label>Write to someone@example.com <select name="topic" onchange="this.form.requestSubmit()"><option>Billing</option><option>Help</option></select></label>
      <label>Password <input type="password" value="hunter2-secret"></label></form></main>`;
    await withPage(body, async (page) => {
      const context = contextFor("scrub");
      const observed = await observeInputChange(page, context);
      const probe = observed.observation.browser.probes[0] as InputChangeProbe;
      expect(probe.changes[0]!.contextChange).toEqual({ submitHandled: true });
      expect(probe.evidence).toHaveLength(1);
      const kept = [JSON.stringify(probe), ...[...(context.evidence as MemoryEvidenceStore).items.values()].map(String)].join("\n");
      expect(kept).not.toContain("someone@example.com");
      expect(kept).not.toContain("hunter2-secret");
    });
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
  if (result.kind !== "input-change") return result.kind;
  const changes = result.changes.map((change) => `${change.control}:${change.changed}${change.contextChange ? `:${JSON.stringify(change.contextChange)}` : ""}`).join(",");
  const skipped = result.skipped.map((entry) => `${entry.control}:${entry.reason}`).join(",");
  return `changes=${changes} skipped=${skipped}${result.navigated ? " navigated" : ""}${result.contextNotWatched ? " not-watched" : ""}`;
}

describe("the change-of-context record over the fixture pages", () => {
  it("reads every locked page", () => expect(FIXTURE_IDS).toEqual(expect.arrayContaining(lockedPageIds())));

  it("records no change of context on any page, and the input-change probe runs and puts every page back", { timeout: 300_000 }, async () => {
    const outcomes: { id: string; error?: string; tab?: string; inputs?: string[] }[] = [];
    const queue = [...FIXTURE_IDS];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        try {
          const first = await openFixture(id);
          let tab: string;
          try {
            const { sequence } = await keyboardTraversal(first.page);
            // Nothing happened, so the result has exactly the fields it had before the record.
            tab = JSON.stringify(sequence).match(/contextChange|contextNotWatched/) ? JSON.stringify(sequence.stops.filter((stop) => stop.contextChange).map((stop) => stop.contextChange)) : "none";
          } finally {
            await first.close();
          }
          const second = await openFixture(id);
          try {
            const before = await second.page.evaluate(VALUES);
            const observed = await observeInputChange(second.page, contextFor(id));
            expect(await second.page.evaluate(VALUES)).toEqual(before);
            outcomes.push({ id, tab, inputs: observed.observation.browser.probes.map(summary) });
          } finally {
            await second.close();
          }
        } catch (error) {
          outcomes.push({ id, error: (error as Error).message });
        }
      }
    }));
    outcomes.sort((a, b) => a.id.localeCompare(b.id));
    expect(outcomes.filter((outcome) => outcome.error)).toEqual([]);
    // Only fx-83, seeded for 3.2.1, changes the context on focus: its Password field opens a window
    // (issue #203). A new result here needs a look (decision 0007 if a frozen fixture fails a rule).
    const onFocus: Record<string, string> = { "fx-83": JSON.stringify([{ newPages: 1 }]) };
    for (const outcome of outcomes) expect(outcome.tab, outcome.id).toBe(onFocus[outcome.id] ?? "none");
    // No other fixture page changes the context on input: each one with a checkbox changes it and
    // puts it back, and no control is skipped.
    // fx-59 swaps fx-01's checkbox for card fields and fx-60 is fx-36 with a delete section (issue #181).
    const noControl = new Set(["fx-20", "fx-23", "fx-25", "fx-26", ...Array.from({ length: 10 }, (_, index) => `fx-${34 + index}`), "fx-59", "fx-60"]);
    // fx-84, seeded for 3.2.2, has a Plan select whose change submits its form and loads the page
    // again, so the probe stops there; fx-85, its correct alternative, changes the select and the
    // checkbox and puts both back (issue #203).
    const onInput: Record<string, string> = {
      "fx-84": `changes=select:true:${JSON.stringify({ url: { sameOrigin: true, newDocument: true } })} skipped=checkbox:stopped navigated`,
      "fx-85": "changes=select:true,checkbox:true skipped=",
    };
    for (const outcome of outcomes) expect(outcome.inputs, outcome.id).toEqual([onInput[outcome.id] ?? (noControl.has(outcome.id) ? "changes= skipped=" : "changes=checkbox:true skipped=")]);
  });
});
