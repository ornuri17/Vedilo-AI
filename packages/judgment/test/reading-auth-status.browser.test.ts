// The reading-order, paste and status-message checks on inline pages written from their rules
// (kb/rules/reading, auth and status, v1).

import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { captureTree, observeActivation, observeFill, observeView } from "@ally-ai/capture";
import { pasteAllowed } from "../src/checks/auth.ts";
import { meaningfulSequence } from "../src/checks/reading.ts";
import { messageAnnounced } from "../src/checks/status.ts";
import { FIELD_CSS, keyOf, launch, openHtml, run, verdicts } from "./pages.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

describe("rule.reading.meaningful-sequence", () => {
  const page = (hintFirst: boolean) => `
    <style>form { display: flex; flex-direction: column; width: 320px; } #hint { order: 2; } #go { order: 3; }</style>
    <form>
      <label for="p">Password</label><input id="p" type="password" aria-describedby="hint">
      ${hintFirst ? `<p id="hint">At least 8 characters.</p><button id="go" type="button">Create account</button>` : `<button id="go" type="button">Create account</button><p id="hint">At least 8 characters.</p>`}
    </form>`;

  it("suspects an instruction read after the submit button while shown above it", async () => {
    const test = await openHtml(browser, page(false));
    const { observation } = await observeView(test.page, test.context("initial-state"));
    await test.close();
    const results = run(meaningfulSequence, [observation]);
    expect(verdicts(results)).toEqual({ Password: ["suspected_failure"] });
    expect(results[0]!.observed).toMatch(/read after button "Create account" but is shown above it/);
  });

  it("passes when the reading order matches the visual order", async () => {
    const test = await openHtml(browser, page(true));
    const { observation } = await observeView(test.page, test.context("initial-state"));
    await test.close();
    expect(verdicts(run(meaningfulSequence, [observation]))).toEqual({ Password: ["pass"] });
  });

  // A sidebar read before main, with its last link lower on screen than the field's hint (#80).
  const sidebar = `<nav aria-label="Contents" style="width: 200px">${Array.from({ length: 12 }, (_, index) => `<p><a href="#s${index}">Section ${index + 1}</a></p>`).join("")}</nav>`;
  const withSidebar = (main: string) => `
    <style>body { display: flex; gap: 24px; margin: 0; } main { width: 320px; display: flex; flex-direction: column; }</style>
    ${sidebar}
    <main>${main}</main>`;

  async function sequenceResults(body: string) {
    const test = await openHtml(browser, body);
    const { observation } = await observeView(test.page, test.context("initial-state"));
    await test.close();
    return run(meaningfulSequence, [observation]);
  }

  it("passes a hint read after a taller sidebar's links: they are in another landmark", async () => {
    const results = await sequenceResults(withSidebar(`
      <label for="n">Note</label><textarea id="n" aria-describedby="n-hint"></textarea>
      <p id="n-hint">Up to 200 characters.</p>`));
    expect(verdicts(results)).toEqual({ Note: ["pass"] });
  });

  it("still suspects a hint read after a control in its own landmark but shown above it, beside a sidebar", async () => {
    const results = await sequenceResults(withSidebar(`
      <style>#hint { order: 2; } #go { order: 3; }</style>
      <label for="p">Password</label><input id="p" type="password" aria-describedby="hint">
      <button id="go" type="button">Create account</button><p id="hint">At least 8 characters.</p>`));
    expect(verdicts(results)).toEqual({ Password: ["suspected_failure"] });
    expect(results[0]!.observed).toMatch(/read after button "Create account" but is shown above it/);
  });

  it("still suspects a hint in another landmark that is read after its own field but shown above it", async () => {
    const results = await sequenceResults(`
      <style>body { display: flex; flex-direction: column; width: 320px; } aside { order: -1; }</style>
      <main><label for="e">Work email</label><input id="e" type="email" aria-describedby="e-hint"></main>
      <aside><p id="e-hint">Use the address you sign in with.</p></aside>`);
    expect(verdicts(results)).toEqual({ "Work email": ["suspected_failure"] });
    expect(results[0]!.observed).toMatch(/read after that control but is shown above it/);
  });
});

describe("rule.auth.paste-allowed", () => {
  it("passes a password that accepts paste, suspects one that blocks it, and ignores other fields", async () => {
    const test = await openHtml(browser, `
      <label for="pw">Password</label><input id="pw" type="password">
      <label for="pw2">Confirm password</label><input id="pw2" type="password" onpaste="return false">
      <label for="nick">Nickname</label><input id="nick">`);
    const tree = await captureTree(test.page);
    const keys = ["Password", "Confirm password", "Nickname"].map((name) => keyOf(tree.snapshot, "textbox", name));
    const { observation } = await observeFill(test.page, test.context("fill-form"), keys.map((key) => ({ key, value: "Secret123" })), { pasteInto: keys });
    await test.close();
    expect(verdicts(run(pasteAllowed, [observation]))).toEqual({ Password: ["pass"], "Confirm password": ["suspected_failure"] });
  });
});

describe("rule.status.message-announced", () => {
  const formPage = (extra: string, onSubmit: string) => `${FIELD_CSS}
    ${extra}
    <form id="f" novalidate>
      <label for="a">Full name</label><input id="a" required><p id="a-error" hidden></p>
      <label for="b">Work email</label><input id="b" type="email" required><p id="b-error" hidden></p>
      <button>Create account</button>
    </form>
    <script>
      const $ = (id) => document.getElementById(id);
      const showError = (id, text) => { $(id + "-error").textContent = text; $(id + "-error").hidden = false; $(id).setAttribute("aria-invalid", "true"); $(id).setAttribute("aria-describedby", id + "-error"); };
      $("f").addEventListener("submit", (event) => { event.preventDefault(); ${onSubmit} });
    </script>`;

  async function submittedVerdicts(body: string) {
    const test = await openHtml(browser, body);
    const tree = await captureTree(test.page);
    const { observation } = await observeActivation(test.page, test.context("empty-submit"), keyOf(tree.snapshot, "button", "Create account"), { tree });
    await test.close();
    return verdicts(run(messageAnnounced, [observation]));
  }

  it("passes a message written into a status region that existed before it", async () => {
    expect(await submittedVerdicts(formPage(`<div id="msg" role="status"></div>`, `$("msg").textContent = "Account created.";`))).toEqual({ page: ["pass"] });
  });

  it("suspects a message with no live region when focus doesn't move to it", async () => {
    expect(await submittedVerdicts(formPage(`<div id="msg"></div>`, `$("msg").textContent = "Account created.";`))).toEqual({ page: ["suspected_failure"] });
  });

  it("passes inline errors at fields in error when an alert in the same update announces them (v2)", async () => {
    const verdict = await submittedVerdicts(formPage(`<div id="alert" role="alert"></div>`, `showError("a", "Enter your full name."); showError("b", "Enter your work email."); $("alert").textContent = "There are 2 problems.";`));
    expect(verdict.page).toEqual(["pass", "pass", "pass"]);
  });

  it("passes unlinked inline errors placed after their invalid fields when an alert announces the errors (v2)", async () => {
    const unlinked = (id: string, text: string) => `$("${id}-error").textContent = "${text}"; $("${id}-error").hidden = false; $("${id}").setAttribute("aria-invalid", "true");`;
    const verdict = await submittedVerdicts(formPage(`<div id="alert" role="alert"></div>`, `${unlinked("a", "Enter your full name.")} ${unlinked("b", "Enter your work email.")} $("alert").textContent = "There are 2 problems.";`));
    expect(verdict.page).toEqual(["pass", "pass", "pass"]);
  });

  it("stays inconclusive for unannounced text beside an alert when no field is in error (decision 1)", async () => {
    const verdict = await submittedVerdicts(formPage(`<div id="alert" role="alert"></div><div id="note"></div>`, `$("note").textContent = "Your draft was saved."; $("alert").textContent = "Something went wrong.";`));
    expect(verdict.page!.sort()).toEqual(["inconclusive", "pass"]);
  });

  it("passes every message in an update that moves focus to one of them: a focused summary with unlinked inline errors", async () => {
    // The inline errors aren't in a live region and aren't described by their fields; focus moves to
    // the summary. the rule's pass evidence accepts the focus move, and 4.1.3 covers only messages not given focus.
    const unlinked = (id: string, text: string) => `$("${id}-error").textContent = "${text}"; $("${id}-error").hidden = false; $("${id}").setAttribute("aria-invalid", "true");`;
    const verdict = await submittedVerdicts(formPage(`<div id="slot"></div>`, `
      ${unlinked("a", "Enter your full name.")} ${unlinked("b", "Enter your work email.")}
      const summary = document.createElement("div"); summary.tabIndex = -1; summary.textContent = "There is a problem with 2 fields.";
      $("slot").append(summary); summary.focus();`));
    expect(verdict.page!.length).toBe(3);
    expect(new Set(verdict.page)).toEqual(new Set(["pass"]));
  });

  it("passes a live region added with its message when the same update moves focus to another message", async () => {
    const verdict = await submittedVerdicts(formPage(`<div id="slot"></div>`, `
      const s = document.createElement("div"); s.setAttribute("role", "status"); s.textContent = "Saved as a draft."; $("slot").append(s);
      showError("a", "Enter your full name."); $("a").focus();`));
    expect(new Set(verdict.page)).toEqual(new Set(["pass"]));
  });

  it("passes every field error when focus moves to the first invalid field (accepted implementation)", async () => {
    expect(await submittedVerdicts(formPage("", `showError("a", "Enter your full name."); showError("b", "Enter your work email."); $("a").focus();`))).toEqual({ page: ["pass", "pass"] });
  });

  it("is inconclusive when the live region is added together with its message", async () => {
    expect(await submittedVerdicts(formPage(`<div id="slot"></div>`, `const s = document.createElement("div"); s.setAttribute("role", "status"); s.textContent = "Account created."; $("slot").append(s);`))).toEqual({ page: ["inconclusive"] });
  });

  it("is inconclusive for unannounced text when the submit replaced the form's fields", async () => {
    const body = `
      <form id="f" novalidate><label for="a">Work email</label><input id="a" type="email"><button>Create account</button></form>
      <form id="g" novalidate hidden><h2>Step 2 of 2</h2><label for="c">Company</label><input id="c"></form>
      <script>
        document.getElementById("f").addEventListener("submit", (event) => { event.preventDefault(); document.getElementById("f").hidden = true; document.getElementById("g").hidden = false; });
      </script>`;
    const verdict = await submittedVerdicts(body);
    expect(verdict.page!.length).toBeGreaterThan(0);
    expect(new Set(verdict.page)).toEqual(new Set(["inconclusive"]));
  });
});
