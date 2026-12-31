// The tab walk's change-of-context windows (decision #207): each stop's window runs from the key
// going down for the Tab that put focus there to the key going down for the next one, so a focus
// move the page makes between two stops is the earlier stop's change, never lost, and a move made
// during a Tab press is never taken for the field Tab put focus on. Pages built in the test; each
// move is made at a set point of the walk, not on a timer.

import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { A11ySnapshot } from "@ally-ai/shared";
import { keyboardTraversal } from "../src/index.ts";
import { keyOf, launch, openHtml } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const fields = (count: number) => Array.from({ length: count }, (_, index) => `<input type="text" aria-label="F${index + 1}">`).join("");
// A banner after the fields: the page shows it and moves focus to its OK button, as a session timer does.
const BANNER = `<div id="banner" hidden><p>Your session is about to end.</p><button type="button" id="ok">OK</button></div>`;
const moveTo = (target: string) => `document.getElementById('banner').hidden = false; document.querySelector('${target}').focus();`;
const OK = "#ok";

const label = (snapshot: A11ySnapshot, key: string | null) => (key === null ? "none" : key === snapshot.rootKey ? "page" : snapshot.nodes[key]?.name || snapshot.nodes[key]?.role || key);

/** The walk's stops by name, and each change of context as "on: from -> to (unconfirmed)". */
async function walk(body: string, beforeWalk?: (page: Page) => Promise<void>) {
  const { page, close } = await openHtml(browser, body);
  try {
    await beforeWalk?.(page);
    const { sequence, tree } = await keyboardTraversal(page);
    const { snapshot } = tree;
    const changes = sequence.stops.flatMap((stop) => {
      const change = stop.contextChange;
      if (!change) return [];
      const focus = change.focus ? `${label(snapshot, change.focus.from)} -> ${label(snapshot, change.focus.to)}` : JSON.stringify(change);
      return [`${label(snapshot, stop.key)}: ${focus} (${change.unconfirmed ?? "confirmed"})`];
    });
    return { stops: sequence.stops.map((stop) => label(snapshot, stop.key)), changes, sequence, snapshot };
  } finally {
    await close();
  }
}

/**
 * Makes the page move focus right before the first Tab press made while focus is on `at`: after the
 * walk read that stop's window and before the key goes down. Only the page's own script moves
 * focus, as a page timer would; the press itself is still Playwright's.
 */
function moveBeforeTabOn(at: string, target: string) {
  return async (page: Page) => {
    const press = page.keyboard.press.bind(page.keyboard);
    let moved = false;
    page.keyboard.press = async (key, options) => {
      if (!moved && key === "Tab" && (await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null)) === at) {
        moved = true;
        await page.evaluate(moveTo(target));
      }
      return press(key, options);
    };
  };
}

describe("the tab walk's change-of-context windows (decision #207)", () => {
  it("puts a focus move made between two stops on the earlier stop, and still visits the later fields", { timeout: 120_000 }, async () => {
    const cases = [
      { at: "F2", target: OK },
      { at: "F4", target: OK },
      { at: "F5", target: OK }, // the next-to-last field
      { at: "F4", target: '[aria-label="F1"]' }, // back to a field the walk already visited
    ];
    const results = await Promise.all(cases.map((entry) => walk(`<main>${fields(6)}</main>${BANNER}`, moveBeforeTabOn(entry.at, entry.target))));
    for (const [index, { at, target }] of cases.entries()) {
      const { stops, changes } = results[index]!;
      const to = target === OK ? "OK" : "F1";
      expect(changes, `${at} -> ${to}`).toEqual([`${at}: ${at} -> ${to} (not-reproduced)`]);
      for (const field of ["F1", "F2", "F3", "F4", "F5", "F6"]) expect(stops, `${at} -> ${to}: ${field}`).toContain(field);
    }
  });

  it("never takes a focus move made during a Tab press for the field Tab put focus on", { timeout: 120_000 }, async () => {
    // As the key goes down, before Tab moves focus: the page's own keydown listener, put on before
    // the walk's so it runs first, once, as a timer would. The move is the change of the stop the
    // walk was on (F3), and Tab went on from OK. As the key comes up, after Tab put focus on F4: the
    // stop is F4, where Tab put focus, and the move is its change, as for a field whose focus handler
    // moves focus on a moment later (decision #219).
    const onF3 = `document.activeElement?.getAttribute("aria-label") === "F3"`;
    const cases = [
      { name: "as the key goes down on F3", script: `let done = false; window.addEventListener("keydown", (event) => { if (!done && event.key === "Tab" && ${onF3}) { done = true; ${moveTo(OK)} } }, true);`, change: "F3: F3 -> OK (not-reproduced)", from: "F3", visits: ["F1", "F2", "F3", "F4", "F5", "F6"] },
      { name: "as the key comes up on F4", script: `document.querySelector('[aria-label="F4"]').addEventListener("keyup", () => { ${moveTo(OK)} }, { once: true });`, change: "F4: F4 -> OK (not-reproduced)", from: "F4", visits: ["F1", "F2", "F3", "F4", "OK", "F5", "F6"] },
    ];
    const results = await Promise.all(cases.map((entry) => walk(`<main>${fields(6)}</main>${BANNER}<script>${entry.script}</script>`)));
    for (const [index, entry] of cases.entries()) {
      const { stops, changes, sequence, snapshot } = results[index]!;
      expect(changes, entry.name).toEqual([entry.change]);
      // Tied to the field focus was on when it moved, never to OK, and not confirmed, so the check can't pass it.
      const changed = sequence.stops.find((stop) => stop.contextChange)!;
      expect(changed.contextChange!.focus!.from, entry.name).toBe(keyOf(snapshot, "textbox", entry.from));
      for (const stop of entry.visits) expect(stops, `${entry.name}: ${stop}`).toContain(stop);
    }
  });

  it("records nothing, and the same stops, on a page where nothing moves focus", async () => {
    const { stops, changes, sequence } = await walk(`<main>${fields(4)}<button type="button">Send</button></main>`);
    expect(stops).toEqual(["F1", "F2", "F3", "F4", "Send"]);
    expect(changes).toEqual([]);
    expect(JSON.stringify(sequence)).not.toMatch(/contextChange|contextNotWatched/);
  });
});
