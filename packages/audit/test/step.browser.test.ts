// auditStep(page, act) on inline pages: it judges the team's step, runs act once and passes its
// error through, records nothing for a step that threw, judges where focus went only for a step
// declared as keyboard, and never presses an error-summary link unless the keyboard probe is on.
// The pages are written for these tests, not copied from fixtures.

import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryEvidenceStore } from "@vedilo/capture";
import { auditStep, createSession, NEED_REASONS, UNFOLLOWED_LINK_REASON, type AuditResult } from "../src/index.ts";

const ORIGIN = "https://audit-step.test";
const VIEWPORT = { width: 1000, height: 700 };

let browser: Browser;
let root: string;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "vedilo-audit-step-"));
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

const wrap = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test page</title></head><body>${body}</body></html>`;

async function openPage(body: string): Promise<Page> {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html", body: wrap(body) }));
  await page.goto(`${ORIGIN}/`);
  return page;
}

// A form whose submit marks each empty field invalid and lists the errors in a summary. Each summary
// link moves focus to its field when `focusing` is true, and does nothing when it is false.
const summaryForm = (focusing: boolean) => `
  <main>
    <h1>Create your account</h1>
    <div id="summary" tabindex="-1" hidden><h2>There is a problem</h2><ul id="list"></ul></div>
    <form novalidate>
      <label for="name">Full name</label><input id="name" autocomplete="name">
      <label for="email">Work email</label><input id="email" type="email" autocomplete="email">
      <button id="go">Create account</button>
    </form>
  </main>
  <script>
    const form = document.querySelector("form");
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const empty = [...form.querySelectorAll("input")].filter((input) => !input.value);
      for (const input of empty) input.setAttribute("aria-invalid", "true");
      document.getElementById("list").replaceChildren(...empty.map((input) => {
        const item = document.createElement("li");
        const link = document.createElement("a");
        link.href = "#" + input.id;
        link.textContent = "Enter your " + input.labels[0].textContent.toLowerCase();
        link.addEventListener("click", (event) => { event.preventDefault(); if (${focusing}) input.focus(); });
        item.append(link);
        return item;
      }));
      document.getElementById("summary").hidden = false;
    });
  </script>`;

const memory = (runId: string) => createSession({ runId, evidence: new MemoryEvidenceStore(runId) });
const outcomes = (result: AuditResult, ruleId: string) => result.coverage.filter((entry) => entry.ruleId === ruleId).map((entry) => entry.outcome);
const reasonFor = (result: AuditResult, ruleId: string) => result.notTested.find((entry) => entry.ruleId === ruleId)?.reason;

describe("what auditStep judges", () => {
  it("judges the step as a team step: error text and its association", async () => {
    const page = await openPage(summaryForm(true));
    const result = await auditStep(page, () => page.locator("#go").click(), { session: memory("run_step_judges"), probes: ["keyboard"] });
    await page.context().close();
    expect(result.state, result.message).not.toBe("test_failure");
    expect(result.flow).toEqual({ flowId: "audit-1", scenario: "team-step", status: "completed" });
    // error-described-in-text needs a step, so it runs now: each summary link names its field.
    expect(outcomes(result, "rule.forms.error-described-in-text")).toEqual(["pass"]);
    expect(outcomes(result, "rule.forms.error-associated")).toEqual(["pass"]);
    expect(reasonFor(result, "rule.forms.error-described-in-text")).toBeUndefined();
    for (const entry of result.coverage) expect(entry.scenario).toBe("team-step");
  });

  it("runs act exactly once and returns after it", async () => {
    const page = await openPage(summaryForm(true));
    let calls = 0;
    const result = await auditStep(page, async () => {
      calls += 1;
      await page.locator("#go").click();
    }, { session: memory("run_step_once") });
    const shown = await page.locator("#summary").isVisible();
    await page.context().close();
    expect(calls).toBe(1);
    expect(shown).toBe(true);
    expect(result.state).not.toBe("test_failure");
  });

  it("reports keyboard operability as not tested: the team's test reached the control, not audit", async () => {
    const page = await openPage(summaryForm(true));
    await page.locator("#go").focus();
    const result = await auditStep(page, () => page.keyboard.press("Enter"), { session: memory("run_step_operable"), via: "keyboard" });
    await page.context().close();
    expect(reasonFor(result, "rule.keyboard.operable")).toBe(NEED_REASONS["tab-reach"]);
    expect(outcomes(result, "rule.keyboard.operable")).toEqual(["not_tested"]);
  });
});

describe("an act that throws", () => {
  it("passes the same error through and records nothing: no call, no report, no watcher left on the page", async () => {
    const page = await openPage(summaryForm(true));
    const folder = join(root, "throws");
    const session = createSession({ runId: "run_step_throws", folder });
    const thrown = new Error("the team's step failed");
    const failing = auditStep(page, async () => {
      await page.locator("#go").click();
      throw thrown;
    }, { session });
    await expect(failing).rejects.toBe(thrown);
    expect(session.calls).toBe(0);
    expect(readdirSync(folder)).toEqual([]);
    expect(existsSync(join(folder, "evidence"))).toBe(false);
    // The settle watcher armed before act was stopped: later changes to the page aren't recorded.
    const counted = await page.evaluate(async () => {
      const state = (window as unknown as { __vediloSettle: { events: unknown[] } }).__vediloSettle;
      const before = state.events.length;
      document.body.append("later");
      await new Promise((resolve) => setTimeout(resolve, 50));
      return state.events.length - before;
    });
    expect(counted).toBe(0);
    // The next call is the first one recorded.
    const next = await auditStep(page, () => page.locator("#go").click(), { session });
    await page.context().close();
    expect(next.flow.flowId).toBe("audit-1");
    expect(session.calls).toBe(1);
  });

  it("passes through a value that isn't an Error, unchanged", async () => {
    const page = await openPage(summaryForm(true));
    const failing = auditStep(page, () => Promise.reject("not an error"), { session: memory("run_step_rejects") });
    await expect(failing).rejects.toBe("not an error");
    await page.context().close();
  });
});

describe("2.4.3 focus after the action", () => {
  const focusOrder = "rule.focus.order";

  it("is not tested when how the step was taken isn't given", async () => {
    const page = await openPage(summaryForm(true));
    await page.locator("#go").focus();
    const result = await auditStep(page, () => page.keyboard.press("Enter"), { session: memory("run_focus_unknown") });
    await page.context().close();
    expect(reasonFor(result, focusOrder)).toBe(NEED_REASONS["keyboard-focus"]);
    expect(outcomes(result, focusOrder)).toEqual(["not_tested"]);
  });

  it("is not tested for a pointer step", async () => {
    const page = await openPage(summaryForm(true));
    const result = await auditStep(page, () => page.locator("#go").click(), { session: memory("run_focus_pointer"), via: "pointer" });
    await page.context().close();
    expect(reasonFor(result, focusOrder)).toBe(NEED_REASONS["keyboard-focus"]);
    expect(outcomes(result, focusOrder)).toEqual(["not_tested"]);
  });

  it("is not tested for a keyboard step when nothing had focus before it", async () => {
    const page = await openPage(summaryForm(true));
    const result = await auditStep(page, () => page.locator("#go").click(), { session: memory("run_focus_nothing"), via: "keyboard" });
    await page.context().close();
    expect(reasonFor(result, focusOrder)).toBe(NEED_REASONS["keyboard-focus"]);
  });

  it("is judged for a keyboard step from the focused control", async () => {
    const page = await openPage(summaryForm(true));
    await page.locator("#go").focus();
    const result = await auditStep(page, () => page.keyboard.press("Enter"), { session: memory("run_focus_keyboard"), via: "keyboard" });
    await page.context().close();
    expect(reasonFor(result, focusOrder)).toBeUndefined();
    // Focus stays on the button acted on, which the rule passes.
    expect(outcomes(result, focusOrder)).toEqual(["pass"]);
  });
});

describe("error-summary links", () => {
  it("are not pressed unless the keyboard probe is on: the field isn't confirmed as failing, and the rule says why", async () => {
    // The links don't move focus, so following them would confirm a failure; not following them must not.
    const page = await openPage(summaryForm(false));
    const result = await auditStep(page, () => page.locator("#go").click(), { session: memory("run_links_off") });
    const focused = await page.evaluate(() => document.activeElement?.id);
    await page.context().close();
    // The click left focus on the button: no link was pressed.
    expect(focused).toBe("go");
    expect(result.confirmed.filter((finding) => finding.rule.id === "rule.forms.error-associated")).toEqual([]);
    expect(reasonFor(result, "rule.forms.error-associated")).toBe(UNFOLLOWED_LINK_REASON);
    expect(outcomes(result, "rule.forms.error-associated")).toEqual(["not_tested"]);
  });

  it("are pressed with the keyboard probe: a link that doesn't move focus is confirmed", async () => {
    const page = await openPage(summaryForm(false));
    const result = await auditStep(page, () => page.locator("#go").click(), { session: memory("run_links_on"), probes: ["keyboard"] });
    await page.context().close();
    expect(result.confirmed.filter((finding) => finding.rule.id === "rule.forms.error-associated").map((finding) => finding.element?.name).sort()).toEqual(["Full name", "Work email"]);
    expect(reasonFor(result, "rule.forms.error-associated")).toBeUndefined();
  });
});
