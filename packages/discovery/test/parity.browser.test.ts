// The plan-quality measure of discovery (Card 5 of #68): on every benchmark fixture, captured at
// 1280×800 and 1440×900, discoverPlan with the seed entries in kb/patterns must (1) classify the
// view with no question and (2) plan what the frozen reference planner plans: the same multiset of
// (flow id, scenario, step action, target, rule id, version, wcag). Only the plan's source, planId
// and classification may differ. A fixture that comes back as a question is fixed in the entries'
// signals, never in the threshold. The test only reads the fixture pages; it changes none.

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadFixtures, startFixtureServer, type FixtureServer } from "@ally-ai/benchmark";
import { captureTree } from "@ally-ai/capture";
import { loadPatterns, loadRules, type PatternEntry } from "@ally-ai/kb";
import type { A11ySnapshot, Plan } from "@ally-ai/shared";
import { planFor } from "../../../fixtures/harness/src/planner.ts";
import { discoverPlan, type Discovery } from "../src/index.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const rules = loadRules(join(ROOT, "kb/rules")).registry;
const loaded = loadPatterns(join(ROOT, "kb/patterns"), rules);
const patterns: PatternEntry[] = loaded.ok ? loaded.patterns : [];
const { fixtures } = loadFixtures(join(ROOT, "fixtures"));
const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
];
const CREATED_AT = "2026-12-29T00:00:00Z";

let browser: Browser;
let server: FixtureServer;
beforeAll(async () => {
  browser = await chromium.launch();
  server = await startFixtureServer(join(ROOT, "fixtures"));
});
afterAll(async () => {
  await browser?.close();
  await server?.close();
});

async function capture(url: string, viewport: { width: number; height: number }): Promise<A11ySnapshot> {
  const context = await browser.newContext({ viewport });
  try {
    const page = await context.newPage();
    await page.goto(url);
    return (await captureTree(page)).snapshot;
  } finally {
    await context.close();
  }
}

/** The measure's rows: one per expectation, as (flow id, scenario, step action, target, rule id, version, wcag), sorted. */
function parityRows(plan: Plan): string[] {
  return plan.flows
    .flatMap((flow) =>
      [...flow.steps, ...(flow.onNewView ?? [])].flatMap((step) =>
        step.expect.map((expectation) => JSON.stringify([flow.id, flow.scenario, step.action, step.target ?? null, expectation.rule.id, expectation.rule.version, expectation.wcag])),
      ),
    )
    .sort();
}

/**
 * The plan without the fields that may differ (source, planId, the classification and each
 * expectation's source) and without flow goals: the builder gives every initial-state flow the
 * intent's goal, so a pointer flow's goal is not the reference planner's.
 */
function comparable(plan: Plan) {
  const { source: _source, planId: _planId, target, ...rest } = plan;
  const stripSources = (steps: Plan["flows"][number]["steps"]) => steps.map((step) => ({ ...step, expect: step.expect.map(({ source: _s, ...expectation }) => expectation) }));
  return {
    ...rest,
    target: { url: target.url },
    flows: plan.flows.map(({ goal: _goal, ...flow }) => ({ ...flow, steps: stripSources(flow.steps), ...(flow.onNewView ? { onNewView: stripSources(flow.onNewView) } : {}) })),
  };
}

describe("the seed entries in kb/patterns", () => {
  it("load through the strict loader", () => {
    expect(loaded.ok ? [] : loaded.issues).toEqual([]);
    expect(patterns.map((entry) => entry.id).sort()).toEqual(["pattern.forms.login", "pattern.forms.signup", "pattern.forms.validation", "pattern.views.any-view"]);
  });
});

// Every fixture is a sign-up, so the login signals are checked on two pages written here.
describe("the seed signals on views the fixtures don't cover", () => {
  const ORIGIN = "https://parity.test";
  async function discoverInline(form: string): Promise<Discovery> {
    const context = await browser.newContext({ viewport: VIEWPORTS[0] });
    try {
      const page = await context.newPage();
      await page.route(`${ORIGIN}/**`, (route) =>
        route.fulfill({ status: 200, contentType: "text/html", body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test page</title></head><body><main><form>${form}<button>Continue</button></form></main></body></html>` }),
      );
      await page.goto(`${ORIGIN}/`);
      return discoverPlan((await captureTree(page)).snapshot, { patterns, rules });
    } finally {
      await context.close();
    }
  }

  it("classifies a form with a current password as a login", async () => {
    const discovery = await discoverInline(`<label for="e">Email</label><input id="e" type="email" autocomplete="email"><label for="p">Password</label><input id="p" type="password" autocomplete="current-password">`);
    expect(discovery).toMatchObject({ kind: "plan", pattern: "pattern.forms.login" });
  });

  it("asks when a password field declares neither a new nor a current password", async () => {
    const discovery = await discoverInline(`<label for="e">Email</label><input id="e" type="email" autocomplete="email"><label for="p">Password</label><input id="p" type="password">`);
    expect(discovery).toMatchObject({ kind: "question", reason: "no-match" });
  });
});

for (const viewport of VIEWPORTS) {
  describe(`discovery against the reference planner at ${viewport.width}×${viewport.height}`, () => {
    const runs = new Map<string, { discovery: Discovery; reference: Plan }>();
    beforeAll(async () => {
      for (const fixture of fixtures) {
        const url = server.pageUrl(fixture.fixture);
        const snapshot = await capture(url, viewport);
        runs.set(fixture.fixture, {
          discovery: discoverPlan(snapshot, { patterns, rules, url, createdAt: CREATED_AT }),
          reference: planFor(snapshot, { planId: "reference", url, createdAt: CREATED_AT, rules }),
        });
      }
    }, 300_000);

    for (const fixture of fixtures) {
      it(`${fixture.fixture}: is classified as a sign-up with no question and plans what the reference planner plans`, () => {
        const { discovery, reference } = runs.get(fixture.fixture)!;
        if (discovery.kind !== "plan") throw new Error(`expected a plan, got ${JSON.stringify(discovery)}`);
        expect(discovery.pattern).toBe("pattern.forms.signup");
        expect(discovery.plan.source).toBe("discovery");
        expect(parityRows(discovery.plan)).toEqual(parityRows(reference));
        // Stronger than the measure: the rest of the plan (risks, budgets, preconditions, step
        // intents, order) is the reference planner's too.
        expect(comparable(discovery.plan)).toEqual(comparable(reference));
      });
    }

    it(`meets both targets on all ${fixtures.length} fixtures`, () => {
      const unquestioned = [...runs.values()].filter(({ discovery }) => discovery.kind === "plan");
      const matching = unquestioned.filter(({ discovery, reference }) => discovery.kind === "plan" && JSON.stringify(parityRows(discovery.plan)) === JSON.stringify(parityRows(reference)));
      expect(fixtures.length).toBeGreaterThanOrEqual(29);
      expect({ classifiedWithNoQuestion: unquestioned.length, samePlan: matching.length }).toEqual({ classifiedWithNoQuestion: fixtures.length, samePlan: fixtures.length });
    });
  });
}
