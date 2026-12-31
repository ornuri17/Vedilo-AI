// Parity with the harness, on every benchmark fixture at 1280x800. The fixtures are served page-only
// and never edited. Findings are compared on rule id and version, verdict, criteria and element tree
// path; id, flow and step differ by design.
// - audit(page) on the initial view reaches the same findings as the harness's initial-state flows,
//   for every rule audit runs from one view.
// - auditStep(page, act), with the harness's own keyboard submit as act, reaches the same findings and
//   coverage outcomes as the harness's submit step, for every step rule. The page is brought to the
//   harness's state first (filled the same way, the submit control focused with Tab), and the summary
//   link probe is on, as it always is in the harness.

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixtureIds, startFixtureServer, type FixtureServer } from "@ally-ai/benchmark";
import { captureTree, focusByKeyboard, MemoryEvidenceStore, observeFill } from "@ally-ai/capture";
import { fieldsIn, primaryContainer, submitControl, valueFor } from "@ally-ai/discovery";
import { judge, MODEL_FREE_CHECKS, probesOf } from "@ally-ai/judgment";
import type { CoverageEntry, Environment, Observation, ValidFinding } from "@ally-ai/shared";
import { runPage, type PageRun } from "../../../fixtures/harness/src/run.ts";
import { audit, auditStep, createSession, knowledge, NEEDS, selectChecks } from "../src/index.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const FIXTURES_DIR = join(ROOT, "fixtures");
const VIEWPORT = { width: 1280, height: 800 };
const CORRECT = ["fx-01", "fx-05", "fx-09", "fx-12", "fx-15"];
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "parity", viewport: VIEWPORT, locale: "en-US", timezone: "UTC", featureFlags: [] };

let browser: Browser;
let server: FixtureServer;
beforeAll(async () => {
  browser = await chromium.launch();
  server = await startFixtureServer(FIXTURES_DIR);
});
afterAll(async () => {
  await browser?.close();
  await server?.close();
});

async function open(id: string) {
  const context = await browser.newContext({ viewport: VIEWPORT, locale: "en-US", timezoneId: "UTC" });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.origin });
  const page = await context.newPage();
  await page.goto(server.pageUrl(id));
  return { page, close: () => context.close() };
}

// The harness runs each fixture once, for both halves of the parity test.
const harnessRuns = new Map<string, Promise<PageRun>>();
function harnessRun(id: string): Promise<PageRun> {
  let run = harnessRuns.get(id);
  if (!run) {
    const runId = `parity_${id}`;
    run = runPage({ runId, open: () => open(id), evidence: new MemoryEvidenceStore(runId), environment: ENVIRONMENT });
    harnessRuns.set(id, run);
  }
  return run;
}

const comparable = (finding: ValidFinding) =>
  JSON.stringify({ rule: finding.rule, verdict: finding.verdict, wcag: [...finding.wcag].sort(), treePath: finding.element?.treePath ?? null });
const outcome = (entry: CoverageEntry) => JSON.stringify({ ruleId: entry.ruleId, wcag: entry.wcag, outcome: entry.outcome });

const { rules, severity } = knowledge();
const viewChecks = selectChecks(rules, new Set(["view"]), MODEL_FREE_CHECKS);
const viewRules = new Set(viewChecks.run.map((check) => check.ruleId));
const notTestedRules = new Set(viewChecks.notTested.map((entry) => entry.ruleId));
let compared = 0;

describe("audit(page) against the harness, initial views at 1280x800", () => {
  it("runs exactly the one-view rules", () => {
    expect([...viewRules].sort()).toEqual([
      "rule.controls.accessible-name",
      "rule.forms.input-purpose",
      "rule.forms.instructions-reachable",
      "rule.forms.label-present",
      "rule.media.alternative-present",
      "rule.media.audio-description",
      "rule.media.captions-present",
      "rule.media.description-or-alternative",
      "rule.media.live-captions",
      "rule.reading.meaningful-sequence",
      "rule.tables.structure",
    ]);
  });

  for (const id of fixtureIds(FIXTURES_DIR)) {
    it(`${id}: the same findings as the harness's initial-state flows`, async () => {
      const pageRun = await harnessRun(id);
      // The harness's checks with no model: the rules audit runs never ask one, and grouping is per rule.
      const harness = judge({ runId: `parity_${id}`, observations: pageRun.observations, checks: MODEL_FREE_CHECKS, rules, severity });
      const initialFlows = new Set(pageRun.flows.filter((flow) => flow.scenario === "initial-state").map((flow) => flow.flowId));
      const harnessInitial = harness.findings.filter((finding) => initialFlows.has(finding.flowId));

      const { page, close } = await open(id);
      const result = await audit(page, { session: createSession({ runId: `audit_${id}` }) });
      await close();
      expect(result.state, result.message).not.toBe("test_failure");

      const expected = harnessInitial.filter((finding) => viewRules.has(finding.rule.id)).map(comparable).sort();
      expect(result.findings.map(comparable).sort()).toEqual(expected);
      compared += expected.length;
      // Every other initial-state finding of the harness is for a rule audit reports as not tested.
      for (const finding of harnessInitial.filter((candidate) => !viewRules.has(candidate.rule.id))) {
        expect(notTestedRules.has(finding.rule.id), `${finding.rule.id} is neither run nor reported as not tested`).toBe(true);
        expect(result.notTested.some((entry) => entry.ruleId === finding.rule.id)).toBe(true);
      }
      if (CORRECT.includes(id)) expect(result.confirmed).toEqual([]);
    });
  }

  it("compared real findings, not only empty lists", () => {
    expect(compared).toBeGreaterThan(0);
  });
});

// The step rules: what a keyboard step adds to a view audit. The rest of auditStep's checks judge the
// view after the step, which the first half already compares.
const stepChecks = selectChecks(rules, new Set(["view", "step", "keyboard-focus"]), MODEL_FREE_CHECKS).run.filter((check) => !NEEDS[check.ruleId]!.includes("view"));
const stepRules = new Set(stepChecks.map((check) => check.ruleId));
const SUBMITS = [
  { scenario: "empty-submit", fill: undefined },
  { scenario: "invalid-submit", fill: "invalid" },
  { scenario: "valid-submit", fill: "valid" },
] as const;
const stepCounts = { steps: 0, findings: 0, outcomes: 0 };

/**
 * The harness's first submit step of a scenario's flow, when it was performed by keyboard on the
 * submit control. A submit that moved to the next view of the form is recorded under the flow's
 * next-step follow-up (flow id "<flow>/next-step"), so it is looked up by flow, not by scenario.
 */
function keyboardSubmit(pageRun: PageRun, scenario: string): Observation | undefined {
  const flowId = pageRun.flows.find((flow) => flow.scenario === scenario)?.flowId;
  const step = pageRun.observations.find((observation) => (observation.context.flowId === flowId || observation.context.flowId === `${flowId}/next-step`) && probesOf(observation, "activation").length > 0);
  return step && probesOf(step, "activation").at(-1)!.via === "keyboard" ? step : undefined;
}

/** Fills the view as the harness's fill-view step does, then focuses the submit control with Tab. */
async function prepare(page: Page, fill: "valid" | "invalid" | undefined): Promise<boolean> {
  if (fill) {
    const { snapshot } = await captureTree(page);
    const entries = fieldsIn(snapshot, primaryContainer(snapshot)).map((key) => ({ key, value: valueFor(snapshot.nodes[key]!, fill) }));
    const context = { runId: "prepare", flowId: "prepare", scenario: "fill-form", evidence: new MemoryEvidenceStore("prepare"), environment: ENVIRONMENT, steps: 0 };
    await observeFill(page, context, entries);
  }
  const tree = await captureTree(page);
  const submitKey = submitControl(tree.snapshot, primaryContainer(tree.snapshot));
  return submitKey !== undefined && (await focusByKeyboard(page, submitKey, tree)).reached;
}

describe("auditStep(page, act) against the harness's keyboard submits at 1280x800", () => {
  it("compares the step rules", () => {
    expect([...stepRules].sort()).toEqual([
      "rule.focus.order",
      "rule.forms.error-associated",
      "rule.forms.error-described-in-text",
      "rule.forms.redundant-entry",
      "rule.status.message-announced",
    ]);
  });

  for (const id of fixtureIds(FIXTURES_DIR)) {
    it(`${id}: the same findings and outcomes as the harness's submit steps`, async () => {
      const pageRun = await harnessRun(id);
      for (const { scenario, fill } of SUBMITS) {
        const step = keyboardSubmit(pageRun, scenario);
        if (!step) continue;
        const harness = judge({ runId: `parity_${id}`, observations: [step], checks: stepChecks, rules, severity });

        const { page, close } = await open(id);
        const ready = await prepare(page, fill);
        expect(ready, `${scenario}: the submit control can't be focused with Tab`).toBe(true);
        const result = await auditStep(page, () => page.keyboard.press("Enter"), { session: createSession({ runId: `step_${id}` }), via: "keyboard", probes: ["keyboard"] });
        await close();
        expect(result.state, result.message).not.toBe("test_failure");

        const findings = result.findings.filter((finding) => stepRules.has(finding.rule.id)).map(comparable).sort();
        expect(findings, `${scenario}: findings`).toEqual(harness.findings.map(comparable).sort());
        const outcomes = result.coverage.filter((entry) => stepRules.has(entry.ruleId) && entry.outcome !== "not_tested").map(outcome).sort();
        expect(outcomes, `${scenario}: coverage outcomes`).toEqual(harness.coverage.map(outcome).sort());
        stepCounts.steps += 1;
        stepCounts.findings += findings.length;
        stepCounts.outcomes += outcomes.length;
      }
    });
  }

  it("compared real steps, findings and outcomes, not only empty lists", () => {
    expect(stepCounts.steps).toBeGreaterThan(20);
    expect(stepCounts.findings).toBeGreaterThan(0);
    expect(stepCounts.outcomes).toBeGreaterThan(stepCounts.findings);
  });
});

describe("an error summary whose links move focus to their fields, with the keyboard probe off", () => {
  it("fx-05: no field is confirmed as failing error-associated, and the rule says why it wasn't run", async () => {
    const { page, close } = await open("fx-05");
    expect(await prepare(page, undefined)).toBe(true);
    const result = await auditStep(page, () => page.keyboard.press("Enter"), { session: createSession({ runId: "step_fx-05_off" }), via: "keyboard" });
    await close();
    expect(result.state, result.message).not.toBe("test_failure");
    expect(result.confirmed).toEqual([]);
    expect(result.findings.filter((finding) => finding.rule.id === "rule.forms.error-associated")).toEqual([]);
    expect(result.notTested.find((entry) => entry.ruleId === "rule.forms.error-associated")?.reason).toMatch(/keyboard probe/);
    // The summary's own text still identifies each field: error-described-in-text passes.
    expect(result.coverage.find((entry) => entry.ruleId === "rule.forms.error-described-in-text")?.outcome).toBe("pass");
  });
});
