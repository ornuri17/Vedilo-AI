// The forms checks on inline pages written from their rules (kb/rules/forms/*/v1.yaml).

import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { captureTree, observeActivation, observeFill, observeView } from "@ally-ai/capture";
import type { Observation } from "@ally-ai/shared";
import { errorAssociated, errorDescribedInText, inputPurpose, instructionsReachable, labelPresent, redundantEntry } from "../src/checks/forms.ts";
import { FIELD_CSS, keyOf, launch, openHtml, run, verdicts } from "./pages.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

async function initialState(body: string): Promise<Observation> {
  const page = await openHtml(browser, body);
  const { observation } = await observeView(page.page, page.context("initial-state"));
  await page.close();
  return observation;
}

/** Loads a form, submits it with the keyboard and returns the submit observation. */
async function submitted(body: string, submitName = "Create account"): Promise<Observation> {
  const page = await openHtml(browser, `${FIELD_CSS}${body}`);
  const tree = await captureTree(page.page);
  const { observation } = await observeActivation(page.page, page.context("empty-submit"), keyOf(tree.snapshot, "button", submitName), { tree });
  await page.close();
  return observation;
}

describe("rule.forms.label-present", () => {
  it("confirms a name from placeholder, title or nothing; passes a label; needs visible text beside an aria-label", async () => {
    const observation = await initialState(`
      <form>
        <label for="a">Full name</label><input id="a">
        <input id="b" placeholder="Work email">
        <input id="c" title="Phone number">
        <span id="d-label">Company</span><input id="d" aria-labelledby="d-label">
        <input id="e" aria-label="Search the site">
        <p>Postcode</p><input id="f" aria-label="Postcode">
        <input type="checkbox" id="g"> <span>Send me tips</span>
      </form>`);
    expect(verdicts(run(labelPresent, [observation]))).toEqual({
      "Full name": ["pass"],
      "Work email": ["confirmed_failure"],
      "Phone number": ["confirmed_failure"],
      Company: ["pass"],
      "Search the site": ["inconclusive"],
      Postcode: ["pass"],
      checkbox: ["confirmed_failure"],
    });
  });
});

describe("rule.forms.instructions-reachable", () => {
  it("passes instructions in the field's description and says nothing about fields without one", async () => {
    const observation = await initialState(`
      <label for="p">Password</label><input id="p" type="password" aria-describedby="h"><p id="h">At least 8 characters.</p>
      <label for="n">Nickname</label><input id="n">`);
    expect(verdicts(run(instructionsReachable, [observation]))).toEqual({ Password: ["pass"] });
  });
});

const SUBMIT_SCRIPT = (onSubmit: string) => `
  <script>
    const $ = (id) => document.getElementById(id);
    $("f").addEventListener("submit", (event) => { event.preventDefault(); ${onSubmit} });
  </script>`;

describe("rule.forms.error-described-in-text and rule.forms.error-associated", () => {
  it("pass when the error text is in the invalid field's description", async () => {
    const observation = await submitted(`
      <form id="f" novalidate>
        <label for="full">Full name</label><input id="full" required><p id="full-error" hidden></p>
        <button>Create account</button>
      </form>
      ${SUBMIT_SCRIPT(`$("full-error").textContent = "Enter your full name."; $("full-error").hidden = false;
        $("full").setAttribute("aria-invalid", "true"); $("full").setAttribute("aria-describedby", "full-error");`)}`);
    expect(verdicts(run(errorDescribedInText, [observation]))).toEqual({ "Full name": ["pass"] });
    expect(verdicts(run(errorAssociated, [observation]))).toEqual({ "Full name": ["pass"] });
  });

  it("confirm a field marked in error only by a red border, with no text at all", async () => {
    const observation = await submitted(`
      <form id="f" novalidate>
        <label for="mail">Work email</label><input id="mail" type="email" required>
        <button>Create account</button>
      </form>
      ${SUBMIT_SCRIPT(`$("mail").classList.add("bad");`)}`);
    const results = run(errorDescribedInText, [observation]);
    expect(verdicts(results)).toEqual({ "Work email": ["confirmed_failure"] });
    expect(results[0]!.confidence).toBe(0.7);
    expect(results[0]!.assumptions[0]).toMatch(/visually/);
    expect(run(errorAssociated, [observation])).toEqual([]);
  });

  it("suspect text that doesn't identify the field, which error-associated can't attribute", async () => {
    const observation = await submitted(`
      <form id="f" novalidate>
        <div id="top"></div>
        <label for="mail">Work email</label><input id="mail" type="email" required>
        <button>Create account</button>
      </form>
      ${SUBMIT_SCRIPT(`$("top").textContent = "Please check the form."; $("mail").setAttribute("aria-invalid", "true");`)}`);
    expect(verdicts(run(errorDescribedInText, [observation]))).toEqual({ "Work email": ["suspected_failure"] });
    expect(verdicts(run(errorAssociated, [observation]))).toEqual({ "Work email": ["inconclusive"] });
  });

  it("error-associated confirms visible error text next to the field that isn't tied to it", async () => {
    const observation = await submitted(`
      <form id="f" novalidate>
        <label for="full">Full name</label><input id="full" required><p id="full-error" hidden></p>
        <button>Create account</button>
      </form>
      ${SUBMIT_SCRIPT(`$("full-error").textContent = "Enter your full name."; $("full-error").hidden = false; $("full").setAttribute("aria-invalid", "true");`)}`);
    expect(verdicts(run(errorDescribedInText, [observation]))).toEqual({ "Full name": ["pass"] });
    expect(verdicts(run(errorAssociated, [observation]))).toEqual({ "Full name": ["confirmed_failure"] });
  });

  it("pass an error summary whose links move focus to the fields", async () => {
    const observation = await submitted(`
      <form id="f" novalidate>
        <div id="summary" hidden><h2>There is a problem</h2><ul id="list"></ul></div>
        <label for="mail">Work email</label><input id="mail" type="email" required>
        <button>Create account</button>
      </form>
      ${SUBMIT_SCRIPT(`const link = document.createElement("a"); link.href = "#mail"; link.textContent = "Enter your work email";
        link.addEventListener("click", (e) => { e.preventDefault(); $("mail").focus(); });
        const item = document.createElement("li"); item.append(link); $("list").append(item);
        $("summary").hidden = false; $("mail").setAttribute("aria-invalid", "true");`)}`);
    expect(verdicts(run(errorDescribedInText, [observation]))).toEqual({ "Work email": ["pass"] });
    expect(verdicts(run(errorAssociated, [observation]))).toEqual({ "Work email": ["pass"] });
    expect(observation.browser.probes.find((probe) => probe.kind === "summary-link")).toMatchObject({ reached: true, focusedTarget: true });
  });

  it("never flag a valid field that gets a green border after submit (PR B plan, decision 2)", async () => {
    const observation = await submitted(`
      <form id="f" novalidate>
        <label for="full">Full name</label><input id="full" required><p id="full-error" hidden></p>
        <label for="mail">Work email</label><input id="mail" type="email" value="sam@example.com">
        <label for="backup">Backup email</label><input id="backup" type="email" value="not-an-address"><p id="backup-error" hidden></p>
        <button>Create account</button>
      </form>
      ${SUBMIT_SCRIPT(`
        $("full").classList.add("bad"); $("full-error").textContent = "Enter your full name."; $("full-error").hidden = false;
        $("full").setAttribute("aria-describedby", "full-error");
        $("mail").classList.add("good");
        $("backup").classList.add("bad"); $("backup-error").textContent = "Enter an address like name@example.com."; $("backup-error").hidden = false;
        $("backup").setAttribute("aria-describedby", "backup-error");`)}`);
    // Full name is required and empty; Backup email fails its own type check; Work email is valid.
    expect(verdicts(run(errorDescribedInText, [observation]))).toEqual({ "Full name": ["pass"], "Backup email": ["pass"] });
    expect(verdicts(run(errorAssociated, [observation]))).toEqual({ "Full name": ["pass"], "Backup email": ["pass"] });
    const mail = observation.browser.probes.find((probe) => probe.kind === "field-style" && observation.browser.after.nodes[probe.key]!.name === "Work email");
    expect(mail).toMatchObject({ validAfter: true, requiredEmptyAfter: false });
  });
});

describe("rule.forms.input-purpose", () => {
  it("passes a matching token, confirms off or a wrong token, is inconclusive on conflict, and skips unknown purposes", async () => {
    const observation = await initialState(`
      <label for="a">Work email</label><input id="a" type="email" autocomplete="email">
      <label for="b">Personal email</label><input id="b" type="email" autocomplete="off">
      <label for="c">Phone</label><input id="c" type="email">
      <label for="d">Favourite colour</label><input id="d">
      <label for="e">Company</label><input id="e" autocomplete="section-work organization">
      <label for="f">Full name</label><input id="f" autocomplete="email">`);
    expect(verdicts(run(inputPurpose, [observation]))).toEqual({
      "Work email": ["pass"],
      "Personal email": ["confirmed_failure"],
      Phone: ["inconclusive"],
      Company: ["pass"],
      "Full name": ["confirmed_failure"],
    });
  });
});

describe("rule.forms.redundant-entry", () => {
  // With unnamed forms, a step-2 field labelled like a step-1 field takes over its semantic key;
  // with named forms the two steps are different containers and the field is new.
  const twoSteps = (stepTwo: string, prefill = "", named = false) => `
    <form id="one" novalidate${named ? ' aria-label="Sign-in details"' : ""}>
      <label for="e1">Email address</label><input id="e1" type="email" autocomplete="email">
      <label for="p1">Password</label><input id="p1" type="password" autocomplete="new-password">
      <button>Continue</button>
    </form>
    <form id="two" novalidate hidden${named ? ' aria-label="About you"' : ""}>${stepTwo}<button>Create account</button></form>
    <script>
      document.getElementById("one").addEventListener("submit", (event) => {
        event.preventDefault();
        document.getElementById("one").hidden = true;
        document.getElementById("two").hidden = false;
        ${prefill}
      });
    </script>`;

  async function nextStep(body: string): Promise<Observation[]> {
    const page = await openHtml(browser, body);
    let tree = await captureTree(page.page);
    const fill = await observeFill(page.page, page.context("fill-form"), [
      { key: keyOf(tree.snapshot, "textbox", "Email address"), value: "sam@example.com" },
      { key: keyOf(tree.snapshot, "textbox", "Password"), value: "Secret123" },
    ]);
    tree = fill.tree;
    const step = await observeActivation(page.page, page.context("next-step"), keyOf(tree.snapshot, "button", "Continue"), { tree });
    await page.close();
    return [fill.observation, step.observation];
  }

  const STEP_TWO = `
      <label for="n2">Full name</label><input id="n2" autocomplete="name">
      <label for="e2">Email address</label><input id="e2" type="email" autocomplete="email">
      <label for="p2">Confirm password</label><input id="p2" type="password" autocomplete="new-password">`;

  it("suspects an empty field asking again for an email already given; confirming a password doesn't count", async () => {
    for (const named of [false, true]) {
      const observations = await nextStep(twoSteps(STEP_TWO, "", named));
      expect(verdicts(run(redundantEntry, observations)), named ? "named forms" : "unnamed forms").toEqual({ "Email address": ["suspected_failure"] });
    }
  });

  it("passes when the repeated field is pre-filled", async () => {
    const observations = await nextStep(twoSteps(
      `<label for="e2">Email address</label><input id="e2" type="email" autocomplete="email">`,
      `document.getElementById("e2").value = document.getElementById("e1").value;`,
      true,
    ));
    expect(verdicts(run(redundantEntry, observations))).toEqual({ "Email address": ["pass"] });
  });

  it("passes the step when nothing given earlier is asked again", async () => {
    const observations = await nextStep(twoSteps(`<label for="n2">Full name</label><input id="n2" autocomplete="name">`));
    expect(verdicts(run(redundantEntry, observations))).toEqual({ page: ["pass"] });
  });
});
