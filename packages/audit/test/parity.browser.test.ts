// Parity with the harness: on each benchmark fixture's initial view, audit(page) reaches the same
// findings as the harness does in its initial-state flows, for every rule audit runs from one view.
// Findings are compared on rule id and version, verdict, criteria and element tree path; id, flow
// and step differ by design. The fixtures are served page-only and never edited.

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixtureIds, startFixtureServer, type FixtureServer } from "@ally-ai/benchmark";
import { MemoryEvidenceStore } from "@ally-ai/capture";
import { judge, MODEL_FREE_CHECKS } from "@ally-ai/judgment";
import type { Environment, ValidFinding } from "@ally-ai/shared";
import { runPage } from "../../../fixtures/harness/src/run.ts";
import { audit, createSession, knowledge, selectChecks } from "../src/index.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const FIXTURES_DIR = join(ROOT, "fixtures");
const VIEWPORT = { width: 1280, height: 800 };
const CORRECT = ["fx-01", "fx-05", "fx-09", "fx-12", "fx-15"];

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

const comparable = (finding: ValidFinding) =>
  JSON.stringify({ rule: finding.rule, verdict: finding.verdict, wcag: [...finding.wcag].sort(), treePath: finding.element?.treePath ?? null });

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
      "rule.reading.meaningful-sequence",
    ]);
  });

  for (const id of fixtureIds(FIXTURES_DIR)) {
    it(`${id}: the same findings as the harness's initial-state flows`, async () => {
      const runId = `parity_${id}`;
      const environment: Environment = { browser: "chromium", userAgent: "parity", viewport: VIEWPORT, locale: "en-US", timezone: "UTC", featureFlags: [] };
      const pageRun = await runPage({ runId, open: () => open(id), evidence: new MemoryEvidenceStore(runId), environment });
      // The harness's checks with no model: the rules audit runs never ask one, and grouping is per rule.
      const harness = judge({ runId, observations: pageRun.observations, checks: MODEL_FREE_CHECKS, rules, severity });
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
