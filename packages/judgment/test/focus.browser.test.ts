// The focus checks on inline pages written from their rules (kb/rules/focus/*/v1.yaml).

import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { captureTree, observeActivation, observeTraversal } from "@ally-ai/capture";
import type { Observation } from "@ally-ai/shared";
import { focusNotObscured, focusOrder, focusVisible } from "../src/checks/focus.ts";
import { FIELD_CSS, keyOf, launch, openHtml, run, verdicts } from "./pages.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

async function traversed(body: string): Promise<Observation> {
  const page = await openHtml(browser, body);
  const { observation } = await observeTraversal(page.page, page.context("keyboard-traversal"));
  await page.close();
  return observation;
}

describe("rule.focus.order: the tab sequence", () => {
  it("suspects positive tabindex sending focus to the footer before the main content", async () => {
    const observation = await traversed(`<main><button>One</button><button>Two</button></main><footer><a href="#x" tabindex="1">Early</a></footer>`);
    const results = run(focusOrder, [observation]);
    expect(verdicts(results)).toEqual({ page: ["suspected_failure"] });
    expect(results[0]!.observed).toMatch(/tabindex 1/);
    expect(results[0]!.observed).toMatch(/landmarks are reached in the order contentinfo, main/);
  });

  it("passes a sequence that follows the page", async () => {
    const observation = await traversed(`<header><a href="#h">Home</a></header><main><button>One</button></main><footer><a href="#f">Help</a></footer>`);
    expect(verdicts(run(focusOrder, [observation]))).toEqual({ page: ["pass"] });
  });
});

describe("rule.focus.order: focus after an action", () => {
  const formPage = (onSubmit: string) => `${FIELD_CSS}
    <header><a href="#h" id="home">Home</a></header>
    <main>
      <form id="f" novalidate>
        <label for="a">Full name</label><input id="a" required><p id="a-error" hidden></p>
        <button>Create account</button>
      </form>
    </main>
    <script>
      const $ = (id) => document.getElementById(id);
      $("f").addEventListener("submit", (event) => { event.preventDefault(); ${onSubmit} });
    </script>`;
  const SHOW_ERROR = `$("a-error").textContent = "Enter your full name."; $("a-error").hidden = false; $("a").setAttribute("aria-invalid", "true"); $("a").setAttribute("aria-describedby", "a-error");`;

  async function submittedVerdicts(onSubmit: string) {
    const page = await openHtml(browser, formPage(onSubmit));
    const tree = await captureTree(page.page);
    const { observation } = await observeActivation(page.page, page.context("empty-submit"), keyOf(tree.snapshot, "button", "Create account"), { tree });
    await page.close();
    return verdicts(run(focusOrder, [observation]));
  }

  it("passes focus staying on the submit button", async () => {
    expect(await submittedVerdicts(SHOW_ERROR)).toEqual({ page: ["pass"] });
  });

  it("passes focus moving to the first invalid field", async () => {
    expect(await submittedVerdicts(`${SHOW_ERROR} $("a").focus();`)).toEqual({ page: ["pass"] });
  });

  it("passes focus moving to an error summary the action added", async () => {
    expect(await submittedVerdicts(`${SHOW_ERROR} const s = document.createElement("div"); s.tabIndex = -1; s.textContent = "There is a problem"; $("f").prepend(s); s.focus();`)).toEqual({ page: ["pass"] });
  });

  it("suspects focus falling to the document because the action removed the focused element", async () => {
    expect(await submittedVerdicts(`const p = document.createElement("p"); p.textContent = "Thanks."; $("f").replaceWith(p);`)).toEqual({ page: ["suspected_failure"] });
  });

  it("is inconclusive when focus moves somewhere the rule doesn't settle", async () => {
    expect(await submittedVerdicts(`${SHOW_ERROR} $("home").focus();`)).toEqual({ page: ["inconclusive"] });
  });
});

describe("rule.focus.visible", () => {
  it("suspects an element that looks the same focused and unfocused, and passes the default focus ring", async () => {
    const observation = await traversed(`
      <style>button { border: 1px solid #333; background: #fff; padding: 8px; margin: 8px; } #plain:focus { outline: none; }</style>
      <button id="plain">Plain</button><button id="ring">Ring</button>`);
    const results = run(focusVisible, [observation]);
    expect(verdicts(results)).toEqual({ Plain: ["suspected_failure"], Ring: ["pass"] });
    expect(results.every((result) => result.evidence.length === 2)).toBe(true);
  });
});

describe("rule.focus.not-obscured", () => {
  const coveredPage = (bannerStyle: string) => `
    <style>
      body { margin: 0; font: 16px sans-serif; }
      .banner { position: fixed; left: 0; right: 0; bottom: 0; height: 160px; ${bannerStyle} }
      #low { position: absolute; top: 600px; left: 20px; }
    </style>
    <button id="top">Top</button>
    <button id="low">Covered</button>
    <div class="banner"><p>We use cookies.</p><button>Accept</button></div>`;

  it("confirms a field fully under an opaque fixed banner, passes one in the clear, and skips the banner's own controls", async () => {
    const observation = await traversed(coveredPage("background: rgb(30, 30, 30); color: white;"));
    expect(verdicts(run(focusNotObscured, [observation]))).toEqual({ Top: ["pass"], Covered: ["confirmed_failure"] });
  });

  it("is inconclusive when the cover is translucent", async () => {
    const observation = await traversed(coveredPage("background: rgb(30, 30, 30); color: white; opacity: 0.5;"));
    expect(verdicts(run(focusNotObscured, [observation]))).toEqual({ Top: ["pass"], Covered: ["inconclusive"] });
  });

  it("doesn't apply without fixed or sticky content", async () => {
    const observation = await traversed(`<button>One</button><button>Two</button>`);
    expect(run(focusNotObscured, [observation])).toEqual([]);
  });
});
