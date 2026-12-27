// The controls and keyboard checks on inline pages written from their rules
// (kb/rules/controls/*/v1.yaml, kb/rules/keyboard/*/v1.yaml).

import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { captureTree, observeActivation, observeDialog, observePointer, observeView } from "@ally-ai/capture";
import type { Observation } from "@ally-ai/shared";
import { accessibleName, roleExposed, roleExposedCandidates } from "../src/checks/controls.ts";
import { keyboardNoTrap, keyboardOperable } from "../src/checks/keyboard.ts";
import { judge, MODEL_FREE_CHECKS, NOT_TESTED } from "../src/index.ts";
import { rules, severity } from "./fakes.ts";
import { keyOf, launch, openHtml, run, verdicts } from "./pages.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

describe("rule.controls.accessible-name", () => {
  it("confirms an interactive element with no name and passes named ones", async () => {
    const page = await openHtml(browser, `<button>Save</button><button><svg width="12" height="12"></svg></button><a href="#more">Read more</a>`);
    const { observation } = await observeView(page.page, page.context("initial-state"));
    await page.close();
    expect(verdicts(run(accessibleName, [observation]))).toEqual({ Save: ["pass"], button: ["confirmed_failure"], "Read more": ["pass"] });
  });
});

describe("rule.controls.role-exposed", () => {
  const BODY = `
    <style>.fake { cursor: pointer; display: inline-block; padding: 8px; border: 1px solid; }</style>
    <div class="fake" id="go">Create account</div>
    <div class="fake" id="noop">Do nothing</div>
    <div id="real" role="button" tabindex="0">Real button</div>
    <div id="app" style="cursor: pointer"><button>Inside</button></div>
    <p id="out"></p>
    <script>
      const $ = (id) => document.getElementById(id);
      $("go").addEventListener("click", () => { $("out").textContent = "Account created"; });
      $("noop").addEventListener("click", () => {});
      $("real").addEventListener("click", () => {});
      $("app").addEventListener("click", () => {});
    </script>`;

  it("confirms a generic element whose click changes the page, suspects one that changes nothing, passes a scripted element with a button role", async () => {
    const page = await openHtml(browser, BODY);
    const view = await observeView(page.page, page.context("initial-state"));
    const candidates = roleExposedCandidates(view.observation.browser.after).map((node) => node.text || node.name);
    // A container holding controls (an event-delegating root) is not presented as a control.
    expect(candidates).toEqual(["Create account", "Do nothing"]);
    const noop = await observePointer(page.page, page.context("initial-state"), keyOf(view.tree.snapshot, "generic", "Do nothing"), view.tree);
    const go = await observePointer(page.page, page.context("initial-state"), keyOf(noop.tree.snapshot, "generic", "Create account"), noop.tree);
    await page.close();
    expect(verdicts(run(roleExposed, [view.observation, noop.observation, go.observation]))).toEqual({
      "Create account": ["confirmed_failure"],
      "Do nothing": ["suspected_failure"],
      "Real button": ["pass"],
    });
    // Never activated with the pointer: the click handler alone doesn't settle it.
    expect(verdicts(run(roleExposed, [view.observation]))).toMatchObject({ "Create account": ["inconclusive"], "Do nothing": ["inconclusive"] });
  });
});

describe("rule.keyboard.operable", () => {
  it("passes a native submit reached and activated with the keyboard", async () => {
    const page = await openHtml(browser, `
      <form id="f"><label for="a">Full name</label><input id="a"><button type="submit">Create account</button></form><p id="out"></p>
      <script>document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); document.getElementById("out").textContent = "Done"; });</script>`);
    const tree = await captureTree(page.page);
    const { observation } = await observeActivation(page.page, page.context("valid-submit"), keyOf(tree.snapshot, "button", "Create account"), { tree });
    await page.close();
    expect(verdicts(run(keyboardOperable, [observation]))).toEqual({ "Create account": ["pass"] });
  });

  it("passes a native submit whose only response is a change to a field's border", async () => {
    const page = await openHtml(browser, `
      <style>input { border: 1px solid rgb(120, 120, 120); } input.bad { border: 2px solid rgb(200, 0, 0); }</style>
      <form id="f" novalidate><label for="a">Full name</label><input id="a" required><button>Create account</button></form>
      <script>document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); document.getElementById("a").classList.add("bad"); });</script>`);
    const tree = await captureTree(page.page);
    const { observation } = await observeActivation(page.page, page.context("empty-submit"), keyOf(tree.snapshot, "button", "Create account"), { tree });
    await page.close();
    expect(observation.browser.diff!.changed).toEqual([]);
    expect(verdicts(run(keyboardOperable, [observation]))).toEqual({ "Create account": ["pass"] });
  });

  it("confirms a target only the pointer can activate, escalated to critical; is inconclusive for a dead target and a custom control", async () => {
    const page = await openHtml(browser, `
      <label for="a">Full name</label><input id="a">
      <div id="go" style="cursor: pointer">Create account</div>
      <div id="noop" style="cursor: pointer">Do nothing</div>
      <div id="custom" role="button" tabindex="0">Custom</div>
      <p id="out"></p>
      <script>
        const $ = (id) => document.getElementById(id);
        $("go").addEventListener("click", () => { $("out").textContent = "Account created"; });
        $("noop").addEventListener("click", () => {});
        $("custom").addEventListener("keydown", (e) => { if (e.key === "Enter") $("out").textContent = "Custom pressed"; });
      </script>`);
    const observations: Observation[] = [];
    let tree = await captureTree(page.page);
    for (const [role, name] of [["generic", "Create account"], ["generic", "Do nothing"], ["button", "Custom"]] as const) {
      const step = await observeActivation(page.page, page.context("valid-submit"), keyOf(tree.snapshot, role, name), { tree, implicitFrom: keyOf(tree.snapshot, "textbox", "Full name") });
      observations.push(step.observation);
      tree = step.tree;
    }
    await page.close();
    const results = run(keyboardOperable, observations);
    expect(verdicts(results)).toEqual({ "Create account": ["confirmed_failure"], "Do nothing": ["inconclusive"], Custom: ["inconclusive"] });
    expect(results.find((result) => result.verdict === "confirmed_failure")!.blocksKeyboardCompletion).toBe(true);
    const finding = judge({ runId: "run_check_test", observations, checks: MODEL_FREE_CHECKS, rules, severity, notTested: NOT_TESTED }).findings.find((entry) => entry.rule.id === "rule.keyboard.operable" && entry.verdict === "confirmed_failure");
    expect(finding?.severity).toBe("critical");
  });

  it("doesn't apply to a target the keyboard doesn't need, because Enter in a field completes the step", async () => {
    const page = await openHtml(browser, `
      <form id="f"><label for="q">Search term</label><input id="q"><div id="go" style="cursor: pointer">Search</div></form><p id="out"></p>
      <script>document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); document.getElementById("out").textContent = "Results"; });</script>`);
    const tree = await captureTree(page.page);
    const { observation } = await observeActivation(page.page, page.context("valid-submit"), keyOf(tree.snapshot, "generic", "Search"), { tree, implicitFrom: keyOf(tree.snapshot, "textbox", "Search term") });
    await page.close();
    expect(observation.browser.probes).toContainEqual(expect.objectContaining({ kind: "activation", via: "implicit-submit", stateChanged: true }));
    expect(run(keyboardOperable, [observation])).toEqual([]);
  });
});

describe("rule.keyboard.no-trap", () => {
  const dialogPage = (dialog: string, script: string) => `
    <button id="open">Open terms</button>
    <div id="d" role="dialog" aria-label="Terms" hidden>${dialog}</div>
    <script>
      const $ = (id) => document.getElementById(id);
      $("open").addEventListener("click", () => { $("d").hidden = false; $("d").querySelector("a, button").focus(); });
      ${script}
    </script>`;
  const TRAP = `
    $("d").addEventListener("keydown", (e) => {
      if (e.key === "Escape") e.preventDefault();
      if (e.key !== "Tab") return;
      e.preventDefault();
      const links = [...$("d").querySelectorAll("a")];
      links[(links.indexOf(document.activeElement) + 1) % links.length].focus();
    });`;

  async function opened(body: string): Promise<Observation> {
    const page = await openHtml(browser, body);
    const tree = await captureTree(page.page);
    const step = await observeDialog(page.page, page.context("open-dialog"), keyOf(tree.snapshot, "button", "Open terms"), tree);
    await page.close();
    if (!step) throw new Error("the dialog didn't open");
    return step.observation;
  }

  it("passes a dialog that Escape closes", async () => {
    const observation = await opened(dialogPage(`<p>Terms text.</p><button id="close">Close</button>`, `
      $("d").addEventListener("keydown", (e) => { if (e.key === "Escape") { $("d").hidden = true; $("open").focus(); } });`));
    expect(verdicts(run(keyboardNoTrap, [observation]))).toEqual({ Terms: ["pass"] });
  });

  it("confirms a dialog that keeps focus against Tab, Shift+Tab and Escape, with no control to close it", async () => {
    const observation = await opened(dialogPage(`<p>Terms text.</p><a href="#t1">Section one</a><a href="#t2">Section two</a><span>×</span>`, TRAP));
    const results = run(keyboardNoTrap, [observation]);
    expect(verdicts(results)).toEqual({ Terms: ["confirmed_failure"] });
    expect(results[0]!.blocksKeyboardCompletion).toBe(true);
  });

  it("is inconclusive when the dialog names a key the probe doesn't try", async () => {
    const observation = await opened(dialogPage(`<p>Press F6 to return to the page.</p><a href="#t1">Section one</a><a href="#t2">Section two</a>`, TRAP));
    expect(verdicts(run(keyboardNoTrap, [observation]))).toEqual({ Terms: ["inconclusive"] });
  });
});
