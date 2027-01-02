// The 3.2.1 and 3.2.2 checks on real pages driven through the tab walk and the input-change probe
// (decision #96, review of PR #189): a change of context that a page timer makes, or that a focus
// trap's guard makes, is never a suspected failure, and one the element's own handler makes still is.
// The checks run with test rules, as in context.test.ts, so a later rule version doesn't move them.

import type { Browser, Page } from "playwright";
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

async function onFocusVerdicts(body: string, beforeWalk?: (page: Page) => Promise<void>): Promise<Record<string, string[]>> {
  const page = await openHtml(browser, body);
  try {
    await beforeWalk?.(page.page);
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

// A native modal dialog (showModal) makes the page behind it inert, so Tab can't leave it (review
// of PR 302). A dialog a load timer opens ends the walk's stop in an inconclusive and the walk goes
// on once Escape closes it; one the field's own focus opens, at once or later, is suspected on the
// field, as a non-modal dialog and a focus() are. A walk that ends inside one never passes.
const NEWSLETTER = `<dialog id="news"><p>Join our newsletter</p><button type="button" onclick="this.closest('dialog').close()">Close</button></dialog>`;
const openModal = "document.getElementById('news').showModal()";

describe("rule.context.on-focus with a native modal dialog (3.2.1)", () => {
  it("is inconclusive on the stop, never a pass, when a page timer opens a modal dialog, and walks the fields behind it", { timeout: 180_000 }, async () => {
    const cases = [500, 1000, 2000].map((ms) => ({ name: `modal at ${ms} ms`, body: `<main>${fields(12)}</main>${NEWSLETTER}<script>setTimeout(() => { ${openModal} }, ${ms});</script>` }));
    const results = await overCases(cases, (entry) => onFocusVerdicts(entry.body));
    for (const [name, byElement] of Object.entries(results)) {
      expect(suspected(byElement), name).toEqual([]);
      expect(Object.values(byElement).flat(), `${name}: ${JSON.stringify(byElement)}`).toEqual(["inconclusive"]);
    }
  });

  it("gives one inconclusive, on that stop, when the dialog opens after a stop was checked and before the next Tab (issue #308)", { timeout: 120_000 }, async () => {
    // Where a page timer's showModal() lands depends on the runner's speed: here the page opens it
    // at a set point, once, right before the Tab press made on F6, after the walk read F6's window.
    // That Tab takes focus from the dialog's only button to the document. The replay closes the
    // dialog there too, so the walk goes on through F7 to F12 and none of them gets a result (the
    // stops themselves are checked in capture's context-windows test).
    const openBeforeTabOn = (at: string, script: string) => async (page: Page) => {
      const press = page.keyboard.press.bind(page.keyboard);
      let done = false;
      page.keyboard.press = async (key, options) => {
        if (!done && key === "Tab" && (await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null)) === at) {
          done = true;
          await page.evaluate(script);
        }
        return press(key, options);
      };
    };
    const cases = [
      { name: "focus in the dialog", script: openModal },
      { name: "focus on the document", script: `${openModal}; document.activeElement.blur()` },
    ];
    const results = await overCases(cases, (entry) => onFocusVerdicts(`<main>${fields(12)}</main>${NEWSLETTER}`, openBeforeTabOn("F6", entry.script)));
    for (const [name, byElement] of Object.entries(results)) expect(byElement, name).toEqual({ F6: ["inconclusive"] });
  });

  const opensOnFocus = (handler: string) => `<main>${fields(3)}<input type="text" aria-label="Opens" onfocus="${handler}">${fields(2)}</main>${NEWSLETTER}`;

  it("suspects the field whose own focus opens a modal dialog, at once or 50 to 200 ms later", { timeout: 180_000 }, async () => {
    const cases = [
      { name: "at once", handler: openModal },
      ...[50, 100, 200].map((ms) => ({ name: `${ms} ms later`, handler: `setTimeout(() => { ${openModal} }, ${ms})` })),
    ].map(({ name, handler }) => ({ name, body: opensOnFocus(handler) }));
    const results = await overCases(cases, (entry) => onFocusVerdicts(entry.body));
    for (const [name, byElement] of Object.entries(results)) expect(byElement, name).toEqual({ Opens: ["suspected_failure"] });
  });

  it("gives the field one result, suspected or inconclusive and never a pass, when its focus opens the dialog from a 0 or 10 ms timer", { timeout: 120_000 }, async () => {
    // The dialog gives focus back to the field when Escape closes it. Whether the handler's short
    // timer opens it again before the probe's Shift+Tab reaches the page is a race: when it does,
    // nothing tells it from a page timer (inconclusive); when it doesn't, the replay ties the dialog
    // to the field (suspected, which is true). Under load a 10 ms timer goes either way, a 0 ms one
    // usually is inconclusive (PR 302 CI, rounds 3 and 4).
    const cases = [0, 10].map((ms) => ({ name: `${ms} ms later`, body: opensOnFocus(`setTimeout(() => { ${openModal} }, ${ms})`) }));
    const results = await overCases(cases, (entry) => onFocusVerdicts(entry.body));
    for (const [name, byElement] of Object.entries(results)) {
      expect(Object.keys(byElement), name).toEqual(["Opens"]);
      expect(byElement.Opens, name).toHaveLength(1);
      expect(["suspected_failure", "inconclusive"], name).toContain(byElement.Opens![0]);
    }
  });

  it("is inconclusive, never a pass, when a modal dialog that Escape can't close ends the walk", { timeout: 60_000 }, async () => {
    const stuck = NEWSLETTER.replace("<dialog", `<dialog oncancel="event.preventDefault()"`);
    const byElement = await onFocusVerdicts(`<main>${fields(8)}</main>${stuck}<script>setTimeout(() => { ${openModal} }, 600);</script>`);
    expect(suspected(byElement)).toEqual([]);
    expect(Object.values(byElement).flat()).not.toContain("pass");
  });

  it("is never a pass when the walk ends with a modal dialog open, with focus in it or on the document", { timeout: 300_000 }, async () => {
    // Round 3 of the review of PR 302: walks whose only changes are guards (left out, since a guard
    // isn't a control) end with the dialog open, and the page behind it inert, wherever focus is.
    const guardTo = (id: string) => `<div tabindex="0" onfocus="document.getElementById('${id}').focus()"></div>`;
    const twelveAndGuard = `<main>${fields(3)}${guardTo("f12")}${fields(8)}<input type="text" id="f12" aria-label="F12"></main>`;
    const cookieTrap = `<a href="#behind">Behind</a><div role="dialog" aria-modal="true" aria-label="Cookies">${guardTo("last")}<button type="button" id="first">Accept</button><button type="button" id="last">Reject</button>${guardTo("first")}</div>`;
    const opensTo = { dialog: openModal, document: `${openModal}; document.activeElement.blur()` };
    const cases = [
      ...[800, 1500, 2500].flatMap((ms) =>
        Object.entries(opensTo).map(([focus, open]) => ({ name: `12 fields and a guard, modal at ${ms} ms, focus on the ${focus}`, body: `${twelveAndGuard}${NEWSLETTER}<script>setTimeout(() => { ${open} }, ${ms});</script>` })),
      ),
      ...Object.entries(opensTo).map(([focus, open]) => ({ name: `a guarded cookie banner, modal at 600 ms, focus on the ${focus}`, body: `${cookieTrap}${NEWSLETTER}<script>setTimeout(() => { ${open} }, 600);</script>` })),
    ];
    const results = await overCases(cases, (entry) => onFocusVerdicts(entry.body));
    for (const [name, byElement] of Object.entries(results)) {
      expect(suspected(byElement), name).toEqual([]);
      expect(Object.values(byElement).flat(), name).not.toContain("pass");
    }
  });
});

// A submit the page cancels and handles itself (Turbo's auto-submit, requestSubmit() and a fetch)
// sends no form: on its own it is inconclusive, never suspected (review of PR 302). One the page
// lets happen loads a new document, and stays suspected.
const RESULTS = `<p id="results">12 results</p>`;
const inPlace = (form: string) => `<form id="filters" onsubmit="event.preventDefault(); document.getElementById('results').textContent = 'Updated';">${form}</form>${RESULTS}`;
const sent = (form: string) => `<form id="filters" action="/results" method="get">${form}</form>${RESULTS}`;
const submitOnChange = `onchange="this.form.requestSubmit()"`;
const sortSelect = `<select name="sort" aria-label="Sort" ${submitOnChange}><option>Newest</option><option>Oldest</option></select>`;
const openNow = `<input type="checkbox" name="open" aria-label="Open now" ${submitOnChange}>`;
const sizes = `<fieldset><legend>Size</legend><label><input type="radio" name="size" value="s" checked ${submitOnChange}> Small</label><label><input type="radio" name="size" value="l" ${submitOnChange}> Large</label></fieldset>`;

describe("a cancelled submit handled in the page (3.2.1, 3.2.2)", () => {
  it("is inconclusive, never suspected, on a select, checkbox or radio group whose change calls requestSubmit() on a form that prevents it", { timeout: 180_000 }, async () => {
    const cases = [
      { name: "select", body: inPlace(sortSelect), control: "Sort" },
      { name: "checkbox", body: inPlace(openNow), control: "Open now" },
      { name: "radio group", body: inPlace(sizes), control: "Small" },
    ];
    const results = await overCases(cases, (entry) => onInputVerdicts(entry.body));
    for (const entry of cases) {
      const byElement = results[entry.name]!;
      expect(byElement, entry.name).not.toBe("put back failed");
      expect(suspected(byElement), entry.name).toEqual([]);
      expect(Object.values(byElement as Record<string, string[]>).flat(), entry.name).toContain("inconclusive");
    }
  });

  it("still suspects a select whose change submits a form the page lets send", { timeout: 60_000 }, async () => {
    expect(suspected(await onInputVerdicts(sent(sortSelect)))).toEqual(["Sort"]);
  });

  it("is inconclusive, never suspected, on a field whose focus calls requestSubmit() on a form that prevents it", { timeout: 60_000 }, async () => {
    const byElement = await onFocusVerdicts(inPlace(`${fields(2)}<input type="text" aria-label="Search" onfocus="this.form.requestSubmit()">${fields(2)}`));
    expect(byElement).toEqual({ Search: ["inconclusive"] });
  });
});

// Round 2 of the review of PR 302: a modal dialog a page timer keeps opening again, and a modal
// dialog a control's change opens.
const reopenEvery = (ms: number) => `setInterval(() => { const dialog = document.getElementById('news'); if (!dialog.open) dialog.showModal(); }, ${ms});`;

describe("a modal dialog a page timer keeps opening again (3.2.1, 3.2.2)", () => {
  const PERIODS = [250, 300, 400, 500, 700, 1200, 2000];

  it("is never suspected on a stop, and the walk is no pass, at any period from 250 ms to 2 s", { timeout: 300_000 }, async () => {
    const cases = PERIODS.map((ms) => ({ name: `every ${ms} ms`, body: `<main>${fields(12)}</main>${NEWSLETTER}<script>${reopenEvery(ms)}</script>` }));
    const results = await overCases(cases, (entry) => onFocusVerdicts(entry.body));
    for (const [name, byElement] of Object.entries(results)) {
      expect(suspected(byElement), name).toEqual([]);
      expect(Object.values(byElement).flat(), name).not.toContain("pass");
    }
  });

  it("is never suspected on a control the input-change probe changes while it opens", { timeout: 300_000 }, async () => {
    const cases = [...PERIODS.map((ms) => ({ name: `every ${ms} ms`, script: reopenEvery(ms) })), { name: "once at 1000 ms", script: `setTimeout(() => { ${openModal} }, 1000);` }];
    const results = await overCases(cases, (entry) => onInputVerdicts(`<main>${checkboxes(6)}</main>${NEWSLETTER}<script>${entry.script}</script>`));
    for (const [name, byElement] of Object.entries(results)) expect(suspected(byElement), name).toEqual([]);
  });
});

describe("a modal dialog a control's change opens (3.2.2)", () => {
  const controls = (handler: string) => ({
    select: { body: `<main>${checkboxes(1)}<label>Plan <select onchange="${handler}"><option>Free</option><option>Team</option></select></label></main>`, name: "Plan" },
    checkbox: { body: `<main>${checkboxes(1)}<input type="checkbox" aria-label="Annual" onchange="${handler}"></main>`, name: "Annual" },
    radio: { body: `<main>${checkboxes(1)}<fieldset><legend>Billing</legend><label><input type="radio" name="billing" checked onchange="${handler}"> Monthly</label><label><input type="radio" name="billing" onchange="${handler}"> Yearly</label></fieldset></main>`, name: "Monthly" },
  });

  it("is suspected on the control, and the page is put back, when the change opens it at once or 100 ms later", { timeout: 300_000 }, async () => {
    const cases = [
      { when: "at once", handler: openModal },
      { when: "100 ms later", handler: `setTimeout(() => { ${openModal} }, 100)` },
    ].flatMap(({ when, handler }) => Object.entries(controls(handler)).map(([control, { body, name }]) => ({ name: `${control}, ${when}`, body: `${body}${NEWSLETTER}`, control: name })));
    const results = await overCases(cases, (entry) => onInputVerdicts(entry.body));
    for (const entry of cases) expect(suspected(results[entry.name]!).map((name) => name.trim()), entry.name).toEqual([entry.control]);
  });

  it("can't put the page back when Escape can't close the dialog, a test failure and never a finding", { timeout: 60_000 }, async () => {
    // Chromium lets a second Escape close a dialog whose cancel is prevented; this one opens again as it closes.
    const stuck = NEWSLETTER.replace("<dialog", `<dialog onclose="this.showModal()"`);
    expect(await onInputVerdicts(`${controls(openModal).select.body}${stuck}`)).toBe("put back failed");
  });
});
