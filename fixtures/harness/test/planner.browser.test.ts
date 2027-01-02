// The reference planner: on inline pages written from its own rules, and on every benchmark page,
// the plans it writes are valid, name only rules that exist, stay within the default risks, and
// carry no selectors or literal values.

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadFixtures, startFixtureServer, type FixtureServer } from "@vedilo/benchmark";
import { captureTree } from "@vedilo/capture";
import { loadRules } from "@vedilo/kb";
import { approvalMatches, validatePlan, type Plan } from "@vedilo/shared";
import { fixtureApproval, planFor } from "../src/planner.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const rules = loadRules(join(ROOT, "kb/rules")).registry;
const VIEWPORT = { width: 1280, height: 800 };
const ORIGIN = "https://planner.test";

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

const wrap = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test page</title></head><body>${body}</body></html>`;

async function planUrl(url: string, body?: string): Promise<Plan> {
  return (await planAndApprove(url, body)).plan;
}

async function planAndApprove(url: string, body?: string) {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  if (body !== undefined) await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html", body: wrap(body) }));
  await page.goto(url);
  const { snapshot } = await captureTree(page);
  await context.close();
  const plan = planFor(snapshot, { planId: "plan_test", url, createdAt: "2026-12-17T00:00:00Z", rules });
  return { plan, approval: fixtureApproval(plan, snapshot, "2026-12-17T00:00:00Z"), snapshot };
}

const ids = (plan: Plan) => plan.flows.map((flow) => flow.id);

describe("the reference planner on inline pages", () => {
  it("plans every scenario for a form, with the next step handled live", async () => {
    const plan = await planUrl(`${ORIGIN}/`, `
      <main><form><label for="a">Work email</label><input id="a" type="email" autocomplete="email">
      <label for="b">Password</label><input id="b" type="password" autocomplete="new-password">
      <button type="button">Terms of Service</button><button>Next</button></form></main>`);
    expect(validatePlan(plan, rules)).toMatchObject({ ok: true });
    expect(ids(plan)).toEqual(["initial-state", "initial-state-media", "keyboard-traversal", "fill-form", "empty-submit", "invalid-submit", "valid-submit", "open-dialog-1", "dialog-focus-1"]);
    const valid = plan.flows.find((flow) => flow.id === "valid-submit")!;
    expect(valid.onNewView?.map((step) => step.action.type)).toEqual(["fill-view", "submit-view"]);
    expect(plan.flows.find((flow) => flow.id === "open-dialog-1")!.steps[0]!.target).toEqual({ role: "button", name: "Terms of Service" });
  });

  it("plans no fill or submit flows for a view with no form", async () => {
    const plan = await planUrl(`${ORIGIN}/`, `<main><h1>Welcome</h1><p>Nothing to fill in.</p><a href="#more">More</a></main>`);
    expect(validatePlan(plan, rules)).toMatchObject({ ok: true });
    expect(ids(plan)).toEqual(["initial-state", "initial-state-media", "keyboard-traversal"]);
  });

  it("plans a pointer activation for an element presented as a control", async () => {
    const plan = await planUrl(`${ORIGIN}/`, `
      <main><form><label for="a">Full name</label><input id="a">
      <div style="cursor:pointer" onclick="void 0">Create account</div></form></main>`);
    expect(validatePlan(plan, rules)).toMatchObject({ ok: true });
    expect(ids(plan)).toContain("initial-state-pointer-1");
  });
});

describe("the reference planner on every benchmark page", () => {
  const { fixtures } = loadFixtures(join(ROOT, "fixtures"));

  for (const fixture of fixtures) {
    it(`${fixture.fixture}: writes a valid plan that an approval binds to`, async () => {
      const { plan, approval } = await planAndApprove(server.pageUrl(fixture.fixture));
      const validation = validatePlan(plan, rules);
      expect(validation.ok ? [] : validation.issues).toEqual([]);
      for (const flow of plan.flows) {
        expect(flow.allowedSensitiveActions).toEqual([]);
        for (const step of [...flow.steps, ...(flow.onNewView ?? [])]) expect(["read", "type", "submit"]).toContain(step.risk);
      }
      expect(approvalMatches(plan, approval).ok).toBe(true);
      const targeted = plan.flows.flatMap((flow) => flow.steps).filter((step) => step.target).length;
      if (targeted > 0) expect(approval.fingerprint.length).toBeGreaterThan(0);
    });
  }
});
