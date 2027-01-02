// The 3.2.1 and 3.2.2 checks on real pages driven through the tab walk and the input-change probe
// (decision #96, review of PR #189): a change of context that a page timer makes, or that a focus
// trap's guard makes, is never a suspected failure, and one the element's own handler makes still is.
// The checks run with test rules, as in context.test.ts, so a later rule version doesn't move them.

import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { observeInputChange, observeTraversal } from "@vedilo/capture";
import type { Rule } from "@vedilo/shared";
import { onFocus, onInput } from "../src/checks/context.ts";
import type { CheckResult } from "../src/index.ts";
import { launch, openHtml, ORIGIN } from "./pages.ts";

const rule = (id: string, wcag: string): Rule => ({
  id,
  version: 1,
  wcag: [wcag],
  appliesWhen: ["any view with controls"],
  preconditions: ["the probe ran"],
  requiredEvidence: { suspected_failure: ["a change of context on focus or on input"], pass: ["no change of context"] },
  acceptedImplementations: [],
  notThisRule: [],
  inconclusiveWhen: ["not every control was tested"],
  limitations: ["test rule"],
  minEvidenceStrength: "browser_interaction",
});
const ON_FOCUS = rule("rule.context.on-focus", "3.2.1");
const ON_INPUT = rule("rule.context.on-input", "3.2.2");

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

/** Verdicts by the cited element's name (or role), page-wide results under "page". */
function verdicts(results: CheckResult[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const result of results) {
    const node = result.element ? result.element.snapshot.nodes[result.element.key]! : undefined;
    (out[node ? node.name || node.role : "page"] ??= []).push(result.verdict);
  }
  return out;
}

async function onFocusVerdicts(body: string): Promise<Record<string, string[]>> {
  const page = await openHtml(browser, body);
  try {
    const { observation } = await observeTraversal(page.page, page.context("keyboard-traversal"));
    return verdicts(onFocus.run([observation], ON_FOCUS));
  } finally {
    await page.close();
  }
}

/** The input-change probe's verdicts, or "put back failed" when it couldn't put the page back (a TestFailure, never a finding). */
async function onInputVerdicts(body: string): Promise<Record<string, string[]> | "put back failed"> {
  const page = await openHtml(browser, body);
  try {
    const { observation } = await observeInputChange(page.page, page.context("fill-form"));
    return verdicts(onInput.run([observation], ON_INPUT));
  } catch (error) {
    if (String(error).includes("couldn't put the page back")) return "put back failed";
    throw error;
  } finally {
    await page.close();
  }
}

const fields = (count: number, extra: (index: number) => string = () => "") =>
  Array.from({ length: count }, (_, index) => `<input type="text" aria-label="F${index + 1}" ${extra(index + 1)}>`).join("");
const checkboxes = (count: number, extra: (index: number) => string = () => "") =>
  Array.from({ length: count }, (_, index) => `<input type="checkbox" aria-label="C${index + 1}" ${extra(index + 1)}>`).join("");

// A page timer, started at load, that changes the context: it shows a banner and moves focus to its
// OK button, or opens a popup. One-shot timers from 0.3 to 3 s, repeating ones every 0.3 to 2 s.
const BANNER = `<div id="banner" hidden><p>Your session is about to end.</p><button type="button" id="ok">OK</button></div>`;
const moveFocus = "document.getElementById('banner').hidden = false; document.getElementById('ok').focus();";
const openPopup = `window.open('${ORIGIN}/offer', 'offer');`;
const TIMERS: { name: string; script: string }[] = [
  ...[300, 600, 900, 1200, 2000, 3000].map((ms) => ({ name: `focus once at ${ms} ms`, script: `setTimeout(() => { ${moveFocus} }, ${ms});` })),
  ...[300, 700, 1200, 2000].map((ms) => ({ name: `focus every ${ms} ms`, script: `setInterval(() => { ${moveFocus} }, ${ms});` })),
  { name: "popup once at 1000 ms", script: `setTimeout(() => { ${openPopup} }, 1000);` },
  ...[300, 2000].map((ms) => ({ name: `popup every ${ms} ms`, script: `setInterval(() => { ${openPopup} }, ${ms});` })),
];
const withTimer = (content: string, script: string) => `<main>${content}</main>${BANNER}<script>${script}</script>`;

/** Runs `run` on every case at once (each in its own page) and returns the results by case name. */
async function overCases<C extends { name: string }, R>(cases: C[], run: (entry: C) => Promise<R>): Promise<Record<string, R>> {
  const results = await Promise.all(cases.map(async (entry) => [entry.name, await run(entry)] as const));
  return Object.fromEntries(results);
}

const suspected = (byElement: Record<string, string[]> | "put back failed") =>
  byElement === "put back failed" ? [] : Object.entries(byElement).filter(([, list]) => list.includes("suspected_failure")).map(([name]) => name);

describe("rule.context.on-focus on a real page (3.2.1)", () => {
  it("never suspects the stop the walk is at when a page timer moves focus or opens a popup", { timeout: 180_000 }, async () => {
    const results = await overCases(TIMERS, (timer) => onFocusVerdicts(withTimer(fields(8), timer.script)));
    for (const [name, byElement] of Object.entries(results)) expect(suspected(byElement), name).toEqual([]);
  });

  it("is inconclusive, not suspected, on the field the walk is at when a timer lands there, whatever the machine's speed", { timeout: 60_000 }, async () => {
    // Which load timers above fire during a walk depends on how fast the machine is: one can fire
    // before the first Tab, or after a popup took focus from the page. This timer is started by the
    // first focus on F3 and moves focus 600 ms later, while the walk is on a field (each stop takes
    // at least 250 ms, so not past F5), and it never fires again for the replay.
    const script = `document.querySelector('[aria-label="F3"]').addEventListener("focus", () => setTimeout(() => { ${moveFocus} }, 600), { once: true });`;
    const byElement = await onFocusVerdicts(withTimer(fields(8), script));
    expect(suspected(byElement)).toEqual([]);
    const onFields = Object.entries(byElement).filter(([label]) => /^F\d$/.test(label));
    expect(onFields.map(([, list]) => list)).toEqual([["inconclusive"]]);
  });

  it("is inconclusive on the field, and never a pass, when the page moves focus as a Tab press goes down or comes up (decision #207)", { timeout: 60_000 }, async () => {
    // Once each, as a timer would: as the key goes down on F3 (a keydown listener on window that
    // runs before the walk's), and as it comes up on F4, after Tab put focus there.
    const scripts = {
      down: `let done = false; window.addEventListener("keydown", (event) => { if (!done && event.key === "Tab" && document.activeElement?.getAttribute("aria-label") === "F3") { done = true; ${moveFocus} } }, true);`,
      up: `document.querySelector('[aria-label="F4"]').addEventListener("keyup", () => { ${moveFocus} }, { once: true });`,
    };
    const results = await overCases(Object.entries(scripts).map(([name, script]) => ({ name, script })), (entry) => onFocusVerdicts(withTimer(fields(8), entry.script)));
    expect(results).toEqual({ down: { F3: ["inconclusive"] }, up: { F4: ["inconclusive"] } });
  });

  it("still suspects a field, button or link whose own focus moves focus on or opens a popup, at once or up to 200 ms later", { timeout: 180_000 }, async () => {
    const later = (ms: number, action: string) => `setTimeout(() => { ${action} }, ${ms})`;
    const toLast = "document.getElementById('last').focus()";
    const handlers = [toLast, ...[0, 50, 100, 150, 200].map((ms) => later(ms, toLast)), openPopup, later(200, openPopup)];
    for (const handler of handlers) {
      const body = `<main>${fields(2)}<input type="text" aria-label="Moves" onfocus="${handler}">${fields(2)}<input type="text" aria-label="Last" id="last"></main>`;
      expect(suspected(await onFocusVerdicts(body)), handler).toEqual(["Moves"]);
    }
    for (const element of [`<button type="button" onfocus="${toLast}">Moves</button>`, `<a href="#x" onfocus="${toLast}">Moves</a>`]) {
      expect(suspected(await onFocusVerdicts(`<main>${fields(2)}${element}<input type="text" aria-label="Last" id="last"></main>`)), element).toEqual(["Moves"]);
    }
  });

  it("gives a focus trap's guards no result, and each element at most one, in a walk that wraps until its cap", { timeout: 180_000 }, async () => {
    // Guards before and after a dialog's content send focus back into it (MUI's Modal,
    // react-focus-lock, Floating UI). The page behind isn't inert, so the walk's first stop is
    // outside the dialog and it wraps inside until its cap.
    const guard = (target: string, hidden = false) => `<div tabindex="0"${hidden ? ' aria-hidden="true"' : ""} onfocus="document.getElementById('${target}').focus()"></div>`;
    const dialog = (attrs: string, before: string, after: string) =>
      `<a href="#behind">Behind</a><div ${attrs}>${before}<p>We use cookies.</p><button type="button" id="first">Accept</button><button type="button" id="last">Reject</button>${after}</div>`;
    const cases = [
      { name: "modal, guards to the last and the first", body: dialog('role="dialog" aria-modal="true" aria-label="Cookies"', guard("last"), guard("first")) },
      { name: "modal, both guards to the first", body: dialog('role="dialog" aria-modal="true" aria-label="Cookies"', guard("first"), guard("first")) },
      { name: "modal, guards hidden from the tree", body: dialog('role="dialog" aria-modal="true" aria-label="Cookies"', guard("last", true), guard("first", true)) },
      { name: "popover that isn't modal", body: dialog('class="popover"', guard("last"), guard("first")) },
    ];
    const results = await overCases(cases, (entry) => onFocusVerdicts(entry.body));
    for (const [name, byElement] of Object.entries(results)) {
      expect(suspected(byElement), name).toEqual([]);
      for (const [label, list] of Object.entries(byElement)) expect(list, `${name}: ${label}`).toHaveLength(1);
    }
  });
});

describe("rule.context.on-input on a real page (3.2.2)", () => {
  it("never suspects the control being changed when a page timer moves focus or opens a popup", { timeout: 300_000 }, async () => {
    const results = await overCases(TIMERS, (timer) => onInputVerdicts(withTimer(checkboxes(6), timer.script)));
    for (const [name, byElement] of Object.entries(results)) expect(suspected(byElement), name).toEqual([]);
  });

  it("still suspects a control whose own change moves focus or opens a popup, at once or up to 200 ms later", { timeout: 180_000 }, async () => {
    const later = (ms: number, action: string) => `setTimeout(() => { ${action} }, ${ms})`;
    const toNext = "document.getElementById('next').focus()";
    const handlers = [toNext, ...[0, 100, 200].map((ms) => later(ms, toNext)), openPopup, later(200, openPopup)];
    for (const handler of handlers) {
      const body = `<main>${checkboxes(2)}<input type="checkbox" aria-label="Moves" onchange="${handler}"><input type="text" aria-label="Next" id="next"></main>`;
      expect(suspected(await onInputVerdicts(body)), handler).toEqual(["Moves"]);
    }
  });
});
