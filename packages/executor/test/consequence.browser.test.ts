// Consequence tagging (decision #104, 3.3.4) on small pages written here, never from fixtures, and
// over every fixture page's first view. Tagging reads the view only: these pages report any click,
// press, focus or pointer on a control to the test, and none may arrive.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { captureTree, MemoryEvidenceStore } from "@vedilo/capture";
import { loadGuards, loadRules, type Guards } from "@vedilo/kb";
import { planHash, validatePlan, type Observation, type Plan, type PlanFlow, type PlanStep, type ProbeResult } from "@vedilo/shared";
import { consequenceTags, runPlan, tagConsequences } from "../src/index.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const rules = loadRules(join(ROOT, "kb/rules")).registry;
const loadedGuards = loadGuards(join(ROOT, "kb/guards"));
if (!loadedGuards.ok) throw new Error(loadedGuards.issues.join("\n"));
const guards: Guards = loadedGuards.guards;

const APP = "https://app.test";
const VIEWPORT = { width: 1000, height: 700 };
const ENVIRONMENT = { browser: "chromium", userAgent: "test", viewport: VIEWPORT, locale: "en-US", timezone: "UTC", featureFlags: [] };

let browser: Browser;
beforeAll(async () => (browser = await chromium.launch()));
afterAll(async () => browser?.close());

// Every control on these pages reports what touched it; the test fails on any report.
const REPORT = `<script>
  for (const type of ["click", "mousedown", "pointerdown", "keydown", "focus"]) {
    document.addEventListener(type, (event) => {
      if (event.target instanceof Element && event.target.closest("button, a, input")) fetch("/touched?" + type, { method: "POST" });
    }, true);
  }
</script>`;
const wrap = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test page</title></head><body>${body}${REPORT}</body></html>`;

const PAY = `<main><h1>Payment</h1><form onsubmit="event.preventDefault()">
  <label for="n">Card number</label><input id="n" autocomplete="cc-number">
  <label for="x">Expiry date</label><input id="x" autocomplete="cc-exp">
  <label for="z">Postcode</label><input id="z" autocomplete="postal-code">
  <button>Pay now</button></form></main>`;
const DELETE = `<main><h1>Account settings</h1><p>Signed in as a test user.</p><button type="button">Delete account</button></main>`;
const REVIEW = `<main><h1>Review your order</h1><form onsubmit="event.preventDefault()">
  <p>Team plan, 10 seats, billed monthly.</p>
  <input type="checkbox" id="c"><label for="c">I have checked the details above</label>
  <button>Place order</button></form></main>`;
const POPUP = `<main><h1>Account settings</h1><button type="button" aria-haspopup="dialog">Delete account</button></main>`;
const CARD_CONTINUE = `<main><form onsubmit="event.preventDefault()"><label for="n">Card number</label><input id="n" autocomplete="billing cc-number"><button>Continue</button></form></main>`;
const SIGN_UP = `<main><h1>Create your account</h1><form onsubmit="event.preventDefault()">
  <label for="e">Work email</label><input id="e" type="email" autocomplete="email">
  <label for="p">Password</label><input id="p" type="password" autocomplete="new-password">
  <button>Create account</button></form><p>You can close your account at any time from your settings.</p></main>`;
const HIDDEN = `<main><h1>Settings</h1><div hidden><button type="button">Delete account</button></div><button type="button">Save</button></main>`;

function opener(body: string, touched: string[]) {
  return async () => {
    const context = await browser.newContext({ viewport: VIEWPORT });
    const page = await context.newPage();
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/touched") {
        touched.push(url.search.slice(1));
        return route.fulfill({ status: 204 });
      }
      return route.fulfill({ status: 200, contentType: "text/html", body: wrap(body) });
    });
    await page.goto(`${APP}/`);
    return { page, close: () => context.close() };
  };
}

const read = (id: string): PlanStep => ({ id, intent: `read ${id}`, pre: [], post: [], settleBudgetMs: 500, retryBudgetMs: 500, expect: [], risk: "read", action: { type: "probe", probe: "browse-walk" } });
const flow = (id: string, steps: PlanStep[]): PlanFlow => ({ id, scenario: "initial-state", goal: `flow ${id}`, dependsOn: [], allowedSensitiveActions: [], stop: { kind: "all-steps" }, steps });

async function execute(body: string, flows: PlanFlow[] = [flow("f", [read("s1")])]) {
  const candidate: Plan = { format: "ally-ai.plan/v1", planId: "plan_consequence_test", target: { url: `${APP}/`, classification: "form", confidence: 1 }, source: "reference-planner", createdAt: "2026-12-30T00:00:00Z", flows };
  const validation = validatePlan(candidate, rules);
  if (!validation.ok) throw new Error(JSON.stringify(validation.issues));
  const approval = { planHash: planHash(candidate), kind: "fixture" as const, approvedBy: "test", approvedAt: "2026-12-30T00:00:00Z", fingerprint: [] };
  const touched: string[] = [];
  const run = await runPlan(validation.value, approval, { runId: "run_consequence_test", open: opener(body, touched), evidence: new MemoryEvidenceStore("run_consequence_test"), environment: ENVIRONMENT, guards, allowFixtureApprovals: true });
  return { run, touched };
}

type ConsequenceProbe = Extract<ProbeResult, { kind: "consequence" }>;
const consequences = (observation: Observation) => observation.browser.probes.filter((probe): probe is ConsequenceProbe => probe.kind === "consequence");
/** The one probe of a one-step run, with keys left out so the expectations read as the page does. */
function tagsOf(observations: Observation[]) {
  expect(observations).toHaveLength(1);
  const probes = consequences(observations[0]!);
  if (probes.length === 0) return undefined;
  expect(probes).toHaveLength(1);
  const [probe] = probes;
  const view = observations[0]!.browser.after;
  // Every key is the view's own, so judgment can cite it.
  for (const key of [...probe!.controls.map((control) => control.key), ...probe!.forms.flatMap((form) => [form.key, ...form.cardFields.map((field) => field.key), ...form.checkboxes.map((box) => box.key)])]) expect(view.nodes[key]).toBeDefined();
  const formIndex = new Map(probe!.forms.map((form, index) => [form.key, index] as const));
  return {
    controls: probe!.controls.map(({ key: _key, formKey, ...rest }) => ({ ...rest, form: formKey === undefined ? null : formIndex.get(formKey) })),
    forms: probe!.forms.map((form) => ({ role: form.role, cardFields: form.cardFields.map((field) => field.name), checkboxes: form.checkboxes.map((box) => box.name) })),
  };
}

describe("consequence tagging on each view", () => {
  it("tags a Pay now form with card fields, and presses and focuses nothing", async () => {
    const { run, touched } = await execute(PAY);
    expect(run.testFailures).toEqual([]);
    expect(tagsOf(run.observations)).toEqual({
      controls: [{ role: "button", name: "Pay now", risk: "pay", via: "name", form: 0, hasPopup: false }],
      forms: [{ role: "form", cardFields: ["Card number", "Expiry date"], checkboxes: [] }],
    });
    expect(touched).toEqual([]);
  });

  it("tags a Delete account button outside any form", async () => {
    const { run, touched } = await execute(DELETE);
    expect(tagsOf(run.observations)).toEqual({ controls: [{ role: "button", name: "Delete account", risk: "delete", via: "name", form: null, hasPopup: false }], forms: [] });
    expect(touched).toEqual([]);
  });

  it("records the checkbox of a review step's form, and aria-haspopup on a control", async () => {
    const review = await execute(REVIEW);
    expect(tagsOf(review.run.observations)).toEqual({
      controls: [{ role: "button", name: "Place order", risk: "pay", via: "name", form: 0, hasPopup: false }],
      forms: [{ role: "form", cardFields: [], checkboxes: ["I have checked the details above"] }],
    });
    const popup = await execute(POPUP);
    expect(tagsOf(popup.run.observations)?.controls).toEqual([{ role: "button", name: "Delete account", risk: "delete", via: "name", form: null, hasPopup: true }]);
    expect([...review.touched, ...popup.touched]).toEqual([]);
  });

  it("tags the submit control of a form with a card field whatever its name", async () => {
    const { run } = await execute(CARD_CONTINUE);
    expect(tagsOf(run.observations)).toEqual({
      controls: [{ role: "button", name: "Continue", risk: "pay", via: "card-form", form: 0, hasPopup: false }],
      forms: [{ role: "form", cardFields: ["Card number"], checkboxes: [] }],
    });
  });

  it("tags nothing on a sign-up page, or for a delete control that isn't shown", async () => {
    expect(tagsOf((await execute(SIGN_UP)).run.observations)).toBeUndefined();
    expect(tagsOf((await execute(HIDDEN)).run.observations)).toBeUndefined();
  });

  it("hears a press: a submit step on the sign-up page is reported, so the empty reports above mean something", async () => {
    const submit: PlanStep = { ...read("s1"), intent: "submit", risk: "submit", action: { type: "submit-view" } };
    const { run, touched } = await execute(SIGN_UP, [flow("f", [submit])]);
    expect(run.testFailures).toEqual([]);
    expect(touched).toContain("keydown");
    expect(consequences(run.observations[0]!)).toEqual([]);
  });

  it("tags each view state once per run, across steps and flows", async () => {
    const { run } = await execute(DELETE, [flow("f", [read("s1"), read("s2")]), flow("g", [read("s1")])]);
    expect(run.observations.map((observation) => consequences(observation).length)).toEqual([1, 0, 0]);
  });

  it("leaves the risk guard as it was: a plan that submits the Pay now form still stops before the press", async () => {
    const submit: PlanStep = { ...read("s2"), intent: "submit", risk: "submit", action: { type: "submit-view" } };
    const { run, touched } = await execute(PAY, [flow("f", [read("s1"), submit])]);
    expect(run.testFailures.map((failure) => failure.reason)).toEqual(["blocked_risk_class"]);
    expect(run.traces.at(-1)!.risk).toMatchObject({ inferred: "pay", effective: "pay" });
    expect(touched).toEqual([]);
  });
});

const FIXTURES = join(ROOT, "fixtures");
const FIXTURE_IDS = readdirSync(FIXTURES).filter((name) => /^fx-\d{2}$/.test(name)).sort();
const FIXTURE_ORIGIN = "http://fixtures.test";
/** The 3.3.4 fixtures (issue #181): the only pages with a control that would pay or delete. */
const TAGGED_FIXTURES: Record<string, { controls: [string, string, string][]; forms: { cardFields: number; checkboxes: number }[] }> = {
  "fx-59": { controls: [["Pay now", "pay", "name"]], forms: [{ cardFields: 3, checkboxes: 0 }] },
  "fx-60": { controls: [["Delete account", "delete", "name"]], forms: [] },
  "fx-61": { controls: [["Pay now", "pay", "name"]], forms: [{ cardFields: 3, checkboxes: 1 }] },
};

describe("consequence tagging over every fixture page", () => {
  // At least the 29 locked ones; no exact count, so a fixture added on main is checked, not a failure.
  it("finds the fixtures", () => expect(FIXTURE_IDS.length).toBeGreaterThanOrEqual(29));

  it("tags only the 3.3.4 fixtures' first views, as their pages say, and leaves every view as it was", { timeout: 300_000 }, async () => {
    const tagged: string[] = [];
    for (const id of FIXTURE_IDS) {
      const want = TAGGED_FIXTURES[id];
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US", timezoneId: "UTC" });
      try {
        const page = await context.newPage();
        const html = readFileSync(join(FIXTURES, id, "index.html"));
        // Read only: the fixture page is served as it is, and any other request is refused.
        await context.route("**/*", (route) => (route.request().url().startsWith(`${FIXTURE_ORIGIN}/${id}/`) ? route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }) : route.abort()));
        await page.goto(`${FIXTURE_ORIGIN}/${id}/index.html`);
        const tree = await captureTree(page);
        if (!want) expect(consequenceTags(tree.snapshot, guards.risk), id).toBeUndefined();
        const probe = await tagConsequences(page, tree, guards.risk);
        if (probe) {
          tagged.push(id);
          expect(probe.controls.map((control) => [control.name, control.risk, control.via]), id).toEqual(want?.controls);
          expect(probe.controls.every((control) => control.hasPopup === false), id).toBe(true);
          expect(probe.forms.map((form) => ({ cardFields: form.cardFields.length, checkboxes: form.checkboxes.length })), id).toEqual(want?.forms);
        }
        const again = await captureTree(page);
        expect(again.snapshot.order, id).toEqual(tree.snapshot.order);
        expect(again.snapshot.focusedKey, id).toBe(tree.snapshot.focusedKey);
      } finally {
        await context.close();
      }
    }
    expect(tagged).toEqual(Object.keys(TAGGED_FIXTURES));
  });
});
