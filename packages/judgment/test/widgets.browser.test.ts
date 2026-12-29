// The widget checks (decision 0059) end to end: inline pages written from the conditions on card
// #92, driven through the real widget-keys and dialog-focus probes, with the observations going to
// the checks. The rules aren't in kb/rules yet, so the rule objects are defined here.

import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { captureTree, observeDialogFocus, observeView, observeWidgetKeys } from "@ally-ai/capture";
import type { Observation, Rule } from "@ally-ai/shared";
import { dialogFocus, stateExposed, tableStructure, widgetKeys } from "../src/checks/widgets.ts";
import type { Check } from "../src/types.ts";
import { keyOf, launch, openHtml, verdicts } from "./pages.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const ruleFor = (check: Check, wcag: string): Rule => ({
  id: check.ruleId, version: 1, wcag: [wcag], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { [check.emits.includes("confirmed_failure") ? "confirmed_failure" : "suspected_failure"]: ["the probe or the tree shows the defect"], pass: ["it is met"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["untested"], limitations: ["test rule"], minEvidenceStrength: "dom",
});
const judged = (check: Check, wcag: string, observation: Observation) => verdicts(check.run([observation], ruleFor(check, wcag)));

/** Runs the probe on `body`; `startAt`, a selector, is where focus is when it starts. */
async function widgetsOn(body: string, startAt?: string): Promise<Observation> {
  const page = await openHtml(browser, `<main>${body}</main>`);
  if (startAt) await page.page.focus(startAt);
  const { observation } = await observeWidgetKeys(page.page, page.context("initial-state"), { waitMs: 60 });
  await page.close();
  return observation;
}

const TABS = (arrows: boolean) => `
  <div role="tablist" aria-label="Plans">
    <button role="tab" aria-selected="true">Monthly</button><button role="tab" aria-selected="false" tabindex="-1">Yearly</button>
  </div>
  <script>
    const tabs = [...document.querySelectorAll("[role=tab]")];
    if (${arrows}) document.querySelector("[role=tablist]").addEventListener("keydown", (event) => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      const next = tabs[(tabs.indexOf(document.activeElement) + 1) % tabs.length];
      for (const tab of tabs) { tab.setAttribute("aria-selected", String(tab === next)); tab.tabIndex = tab === next ? 0 : -1; }
      next.focus();
    });
  </script>`;

const MENU = ({ arrows = true, expanded = true } = {}) => `
  <button type="button" id="b" aria-haspopup="menu" ${expanded ? `aria-expanded="false"` : ""}>Actions</button>
  <ul role="menu" id="m" hidden><li role="menuitem" tabindex="-1">Rename</li><li role="menuitem" tabindex="-1">Delete</li></ul>
  <script>
    const b = document.getElementById("b"), m = document.getElementById("m"), items = [...m.children];
    b.addEventListener("click", () => { m.hidden = false; ${expanded ? `b.setAttribute("aria-expanded", "true");` : ""} items[0].focus(); });
    m.addEventListener("keydown", (event) => {
      if (${arrows} && event.key === "ArrowDown") items[(items.indexOf(document.activeElement) + 1) % items.length].focus();
      if (event.key === "Escape") { m.hidden = true; ${expanded ? `b.setAttribute("aria-expanded", "false");` : ""} b.focus(); }
    });
  </script>`;

describe("rule.keyboard.widget-keys: probe and check", () => {
  it("passes a tab list the arrows walk, and suspects one whose other tab no key reaches", async () => {
    expect(judged(widgetKeys, "2.1.1", await widgetsOn(TABS(true)))).toEqual({ Plans: ["pass"] });
    expect(judged(widgetKeys, "2.1.1", await widgetsOn(TABS(false)))).toEqual({ Plans: ["suspected_failure"] });
  });

  it("passes a tab list whose tabs are all in the Tab order when focus starts below it", async () => {
    const body = `<div role="tablist" aria-label="Plans"><button role="tab" aria-selected="true">Monthly</button><button role="tab" aria-selected="false">Yearly</button></div>
      <input aria-label="Name"><button type="button">After</button>`;
    expect(judged(widgetKeys, "2.1.1", await widgetsOn(body, "input"))).toEqual({ Plans: ["pass"] });
    expect(judged(widgetKeys, "2.1.1", await widgetsOn(TABS(false) + `<input aria-label="Name">`, "input"))).toEqual({ Plans: ["suspected_failure"] });
  });

  it("passes a menu the arrows walk, and suspects one whose second item no key reaches", async () => {
    expect(judged(widgetKeys, "2.1.1", await widgetsOn(MENU()))).toEqual({ Actions: ["pass"] });
    expect(judged(widgetKeys, "2.1.1", await widgetsOn(MENU({ arrows: false })))).toEqual({ Actions: ["suspected_failure"] });
  });
});

describe("rule.controls.state-exposed: probe and check", () => {
  it("passes a menu button that exposes expanded, and suspects one whose expanded never changes", async () => {
    expect(judged(stateExposed, "4.1.2", await widgetsOn(MENU()))).toEqual({ Actions: ["pass"] });
    expect(judged(stateExposed, "4.1.2", await widgetsOn(MENU({ expanded: false })))).toEqual({ Actions: ["suspected_failure"] });
  });
});

describe("rule.focus.dialog: probe and check", () => {
  const DIALOG = (into: boolean, back: boolean) => `
    <button type="button" id="open">Terms</button>
    <div role="dialog" aria-modal="true" aria-label="Terms of Service" id="d" hidden><p>Keep your password private.</p><button type="button" id="close">Close</button></div>
    <script>
      const open = document.getElementById("open"), d = document.getElementById("d");
      open.addEventListener("click", () => { d.hidden = false; ${into ? `document.getElementById("close").focus();` : ""} });
      document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !d.hidden) { d.hidden = true; ${back ? "open.focus();" : "document.activeElement.blur();"} } });
    </script>`;
  const dialogOn = async (body: string) => {
    const page = await openHtml(browser, `<main>${body}</main>`);
    const tree = await captureTree(page.page);
    const observed = await observeDialogFocus(page.page, page.context("open-dialog"), keyOf(tree.snapshot, "button", "Terms"), tree);
    await page.close();
    return observed!.observation;
  };

  it("passes a modal that takes focus and gives it back, and suspects one that does neither", async () => {
    expect(judged(dialogFocus, "2.4.3", await dialogOn(DIALOG(true, true)))).toEqual({ Terms: ["pass"] });
    expect(judged(dialogFocus, "2.4.3", await dialogOn(DIALOG(false, true)))).toEqual({ Terms: ["suspected_failure"] });
    expect(judged(dialogFocus, "2.4.3", await dialogOn(DIALOG(true, false)))).toEqual({ Terms: ["suspected_failure"] });
  });
});

describe("rule.tables.structure: view and check", () => {
  const viewOf = async (body: string) => {
    const page = await openHtml(browser, `<main>${body}</main>`);
    const { observation } = await observeView(page.page, page.context("initial-state"));
    await page.close();
    return observation;
  };

  it("passes an ARIA table with cell and header roles, and confirms one whose rows have none", async () => {
    const good = `<div role="table" aria-label="Plans"><div role="row"><span role="columnheader">Plan</span></div><div role="row"><span role="cell">Team</span></div></div>`;
    const bad = `<div role="table" aria-label="Plans"><div role="row"><span>Plan</span></div><div role="row"><span>Team</span></div></div>`;
    expect(judged(tableStructure, "1.3.1", await viewOf(good))).toEqual({ Plans: ["pass"] });
    expect(judged(tableStructure, "1.3.1", await viewOf(bad))).toEqual({ Plans: ["confirmed_failure"] });
  });
});
