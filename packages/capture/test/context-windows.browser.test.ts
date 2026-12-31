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

/**
 * The walk's stops by name, each change of context as "on: from -> to (unconfirmed)", and each
 * focus-style record by stop name as [styleChanged, screenshotChanged].
 */
async function walk(body: string, beforeWalk?: (page: Page) => Promise<void>, replayChanges?: boolean) {
  const { page, close } = await openHtml(browser, body);
  try {
    await beforeWalk?.(page);
    const { sequence, tree, focusStyles } = await keyboardTraversal(page, replayChanges === undefined ? {} : { replayChanges });
    const { snapshot } = tree;
    const changes = sequence.stops.flatMap((stop) => {
      const change = stop.contextChange;
      if (!change) return [];
      const focus = change.focus ? `${label(snapshot, change.focus.from)} -> ${label(snapshot, change.focus.to)}` : JSON.stringify(change);
      return [`${label(snapshot, stop.key)}: ${focus} (${change.unconfirmed ?? "confirmed"})`];
    });
    const styles = focusStyles.map((entry) => `${label(snapshot, entry.key)} [${entry.styleChanged}, ${entry.screenshotChanged}]`);
    return { stops: sequence.stops.map((stop) => label(snapshot, stop.key)), changes, styles, sequence, snapshot };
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

  it("names a stop after where Tab's own move put focus, wherever the keydown handler that moved focus first is put (decision #219)", { timeout: 120_000 }, async () => {
    // On the Tab press made on F3, the page's keydown handler moves focus to F5 before Tab's own move,
    // which then goes on to F6. F5 had focus only in the middle of the press, so the walk doesn't stop
    // there: it stops at F6, where focus is, and samples it focused. A keydown whose default the page
    // prevents makes no move of its own, so there the stop is F5. Each handler acts once.
    const onTab = (at: string, act: string) => `let done = false; const on${at} = (event) => { if (!done && event.key === "Tab" && document.activeElement?.getAttribute("aria-label") === "${at}") { done = true; ${act} } };`;
    const toF5 = `document.querySelector('[aria-label="F5"]').focus();`;
    const on = (at: string) => `document.querySelector('[aria-label="${at}"]')`;
    const pastF5 = ["F1", "F2", "F3", "F6", "F7"];
    const cases = [
      { name: "on the field", script: `${onTab("F3", toF5)} ${on("F3")}.addEventListener("keydown", onF3);`, stops: pastF5 },
      { name: "on the field, stopping the event", script: `${onTab("F3", `event.stopPropagation(); ${toF5}`)} ${on("F3")}.addEventListener("keydown", onF3);`, stops: pastF5 },
      { name: "on the field, in the capture phase", script: `${onTab("F3", toF5)} ${on("F3")}.addEventListener("keydown", onF3, true);`, stops: pastF5 },
      { name: "on the document", script: `${onTab("F3", toF5)} document.addEventListener("keydown", onF3);`, stops: pastF5 },
      // Put on as the walk's first key goes down, so after the walk's own listener.
      { name: "on window, after the walk's listener", script: `${onTab("F3", toF5)} window.addEventListener("keydown", () => window.addEventListener("keydown", onF3, true), { capture: true, once: true });`, stops: pastF5 },
      // Before the walk's listener, the move comes before the walk sees the key, so it is F3's change
      // (decision #207). The replay makes it again on F3, as it does for a timer, and walks on from F3.
      { name: "on window, before the walk's listener", script: `${onTab("F3", toF5)} window.addEventListener("keydown", onF3, true);`, stops: pastF5, replayed: ["F1", "F2", "F3", "F4"] },
      // OK, after the last field, has focus only in the middle of the press, and Tab then leaves the page.
      { name: "on the last field, to a button after it", script: `${onTab("F7", moveTo(OK))} ${on("F7")}.addEventListener("keydown", onF7);`, stops: ["F1", "F2", "F3", "F4", "F5", "F6", "F7"] },
      { name: "preventing Tab's own move", script: `${onTab("F3", `event.preventDefault(); ${toF5}`)} ${on("F3")}.addEventListener("keydown", onF3);`, stops: ["F1", "F2", "F3", "F5", "F6", "F7"] },
    ];
    const runs = cases.flatMap((entry) => [false, true].map((replayChanges) => ({ ...entry, replayChanges })));
    const results = await Promise.all(runs.map((run) => walk(`<main>${fields(7)}</main>${BANNER}<script>${run.script}</script>`, undefined, run.replayChanges)));
    for (const [index, run] of runs.entries()) {
      const { stops, styles } = results[index]!;
      const name = `${run.name}, replay ${run.replayChanges}`;
      const fieldStops = stops.filter((stop) => /^F\d$/.test(stop));
      // The replay makes the change again and walks on from where it leaves focus, so after the stop
      // that follows F3 it can visit fields once more.
      if (!run.replayChanges) expect(fieldStops, name).toEqual(run.stops);
      else expect(fieldStops.slice(0, 4), name).toEqual(run.replayed ?? run.stops.slice(0, 4));
      // Every field stop had focus when sampled; no record is left that couldn't compare the two states.
      expect(styles, name).toEqual(fieldStops.map((stop) => `${stop} [true, true]`));
    }
  });

  it("records nothing, and the same stops, on a page where nothing moves focus", async () => {
    const { stops, changes, sequence } = await walk(`<main>${fields(4)}<button type="button">Send</button></main>`);
    expect(stops).toEqual(["F1", "F2", "F3", "F4", "Send"]);
    expect(changes).toEqual([]);
    expect(JSON.stringify(sequence)).not.toMatch(/contextChange|contextNotWatched/);
  });
});
