// Synthetic results files for testing the runner before any agent exists. `perfectResults` is what
// an agent that agrees with every expected.json would write; the other builders break it in known
// ways. test/data/generate.ts writes them to test/data/results for the CLI.

import type { CoverageEntry, Finding, RunStateId, TestFailure } from "@ally-ai/shared";
import type { RuleRegistry } from "@ally-ai/kb";
import { fixtureInState, type ExpectedDefect, type ExpectedElement, type ExpectedFixture } from "../src/expected.ts";
import { RESULTS_FORMAT, type Flow } from "../src/results.ts";
import type { Scenario } from "../src/scenarios.ts";

export interface ResultsFixture {
  fixture: string;
  flows: Flow[];
  findings: Finding[];
  testFailures: TestFailure[];
  coverage: CoverageEntry[];
}

export interface ResultsFile {
  format: typeof RESULTS_FORMAT;
  runId: string;
  state?: RunStateId;
  fixtures: ResultsFixture[];
}

const BASE_SCENARIOS: Scenario[] = ["initial-state", "keyboard-traversal", "empty-submit", "valid-submit"];

const flowId = (fixture: string, scenario: Scenario) => `${fixture}-${scenario}`;

function perfectFixture(fixture: ExpectedFixture, rules: RuleRegistry, runId: string): ResultsFixture {
  const scenarios = new Set<Scenario>(BASE_SCENARIOS);
  for (const entry of [...fixture.defects, ...fixture.passes]) scenarios.add(entry.scenarios[0]!);
  const blocked = new Set(fixture.testFailures.length > 0 ? ["valid-submit"] : []);
  const flows: Flow[] = [...scenarios].map((scenario) => ({
    flowId: flowId(fixture.fixture, scenario),
    scenario,
    status: blocked.has(scenario) ? "test_failure" : "completed",
  }));

  const findings: Finding[] = [];
  const findingsFor = new Map<ExpectedDefect, string[]>();
  const record = (defects: ExpectedDefect[], element: ExpectedElement | undefined) => {
    const [first] = defects;
    const rule = rules.latest(first!.rule)!;
    const id = `${fixture.fixture}-f${findings.length + 1}`;
    findings.push({
      id,
      runId,
      flowId: flowId(fixture.fixture, first!.scenarios[0]!),
      stepId: "s1",
      rule: { id: rule.id, version: rule.version },
      wcag: defects.map((defect) => defect.wcag),
      verdict: first!.verdict,
      evidenceStrength: "browser_interaction",
      ruleApplicationConfidence: 0.9,
      ...(element
        ? {
            element: {
              role: element.role,
              name: element.name,
              semanticKey: `${fixture.fixture}:${element.role}:${element.name || element.text}`,
              treePath: `main/${element.role}`,
              ...(element.text !== undefined ? { text: element.text } : {}),
            },
          }
        : {}),
      expected: rule.requiredEvidence.pass![0]!,
      observed: first!.note,
      evidence: [{ kind: "tree_diff", ref: `synthetic/${fixture.fixture}/${id}.diff` }],
      assumptions: [],
      limitations: [...rule.limitations],
      severity: first!.severity,
    });
    for (const defect of defects) findingsFor.set(defect, [...(findingsFor.get(defect) ?? []), id]);
  };

  // A rule that covers several criteria reports one finding per element, citing every criterion.
  const byRule = new Map<string, ExpectedDefect[]>();
  for (const defect of fixture.defects) byRule.set(defect.rule, [...(byRule.get(defect.rule) ?? []), defect]);
  for (const defects of byRule.values()) {
    const pageDefects = defects.filter((defect) => defect.scope === "page");
    for (const defect of pageDefects) record([defect], undefined);
    const elementDefects = defects.filter((defect) => defect.scope === "elements");
    const elements = new Map<string, ExpectedElement>();
    for (const defect of elementDefects) for (const element of defect.elements) elements.set(`${element.role}|${element.name}`, element);
    for (const [key, element] of elements) {
      record(elementDefects.filter((defect) => defect.elements.some((e) => `${e.role}|${e.name}` === key)), element);
    }
  }

  const coverage: CoverageEntry[] = [
    ...fixture.defects.map((defect) => ({
      wcag: defect.wcag,
      ruleId: defect.rule,
      scenario: defect.scenarios[0]!,
      outcome: defect.verdict,
      findingIds: findingsFor.get(defect) ?? [],
    })),
    ...fixture.passes.map((pass) => ({ wcag: pass.wcag, ruleId: pass.rule, scenario: pass.scenarios[0]!, outcome: "pass" as const, findingIds: [] })),
  ];

  const testFailures: TestFailure[] = fixture.testFailures.map((expected) => ({
    runId,
    flowId: flowId(fixture.fixture, "valid-submit"),
    stepId: "s2",
    reason: expected.reason,
    detail: expected.note,
    evidence: [{ kind: "screenshot", ref: `synthetic/${fixture.fixture}/${expected.reason}.png` }],
  }));

  return { fixture: fixture.fixture, flows, findings, testFailures, coverage };
}

/** A run in `state` (undefined: a desktop run that records none) runs, and gets right, only what its state scores. */
export function perfectResults(suite: ExpectedFixture[], rules: RuleRegistry, runId = "run_perfect", state?: RunStateId): ResultsFile {
  const fixtures = suite.flatMap((fixture) => fixtureInState(fixture, state) ?? []).map((fixture) => perfectFixture(fixture, rules, runId));
  return { format: RESULTS_FORMAT, runId, ...(state ? { state } : {}), fixtures };
}

function withRunId(results: ResultsFile, runId: string): ResultsFile {
  const copy = structuredClone(results);
  copy.runId = runId;
  for (const fixture of copy.fixtures) {
    for (const finding of fixture.findings) finding.runId = runId;
    for (const testFailure of fixture.testFailures) testFailure.runId = runId;
  }
  return copy;
}

function fixtureOf(results: ResultsFile, id: string): ResultsFixture {
  return results.fixtures.find((fixture) => fixture.fixture === id)!;
}

/** The imperfect run: each change below is one case the runner must report. */
export function imperfectResults(suite: ExpectedFixture[], rules: RuleRegistry): ResultsFile {
  const results = withRunId(perfectResults(suite, rules), "run_imperfect");
  const runId = results.runId;

  // fx-13: the obscured controls are missed and the check is inconclusive.
  const fx13 = fixtureOf(results, "fx-13");
  fx13.findings = [];
  fx13.coverage = fx13.coverage.map((entry) => ({ ...entry, outcome: "inconclusive", findingIds: [] }));

  // fx-03: the 3.3.1 defect is reported as suspected instead of confirmed (the worked rule defines both).
  const fx03 = fixtureOf(results, "fx-03");
  for (const finding of fx03.findings) finding.verdict = "suspected_failure";
  fx03.coverage.find((entry) => entry.wcag === "3.3.1")!.outcome = "suspected_failure";

  // fx-12: the accepted box-shadow focus style is flagged, contradicting its expected pass.
  const fx12 = fixtureOf(results, "fx-12");
  const focusRule = rules.latest("rule.focus.visible")!;
  fx12.findings.push({
    id: "fx-12-fp1",
    runId,
    flowId: "fx-12-keyboard-traversal",
    stepId: "s3",
    rule: { id: focusRule.id, version: focusRule.version },
    wcag: ["2.4.7"],
    verdict: "suspected_failure",
    evidenceStrength: "browser_interaction",
    ruleApplicationConfidence: 0.6,
    expected: focusRule.requiredEvidence.pass![0]!,
    observed: "no outline on focus",
    evidence: [{ kind: "computed_style", ref: "synthetic/fx-12/fp1.json" }],
    assumptions: ["box-shadow was not compared"],
    limitations: [...focusRule.limitations],
    severity: "serious",
  });
  Object.assign(fx12.coverage.find((entry) => entry.wcag === "2.4.7")!, { outcome: "suspected_failure", findingIds: ["fx-12-fp1"] });

  // fx-04: an extra 1.3.1 finding on an element that isn't in error.
  const fx04 = fixtureOf(results, "fx-04");
  const associated = fx04.findings[0]!;
  fx04.findings.push({
    ...structuredClone(associated),
    id: "fx-04-fp1",
    element: { role: "button", name: "Create account", semanticKey: "fx-04:button:Create account", treePath: "main/button" },
  });
  fx04.coverage.find((entry) => entry.wcag === "1.3.1")!.findingIds.push("fx-04-fp1");

  // fx-18: the focus order defect is reported from the wrong scenario, so it neither matches nor counts.
  const fx18 = fixtureOf(results, "fx-18");
  fx18.findings[0]!.flowId = "fx-18-empty-submit";
  fx18.coverage[0]!.scenario = "empty-submit";

  // fx-15: the slow validation exceeds the budget: an unexpected test failure and inconclusive checks.
  const fx15 = fixtureOf(results, "fx-15");
  fx15.flows.find((flow) => flow.scenario === "empty-submit")!.status = "test_failure";
  fx15.testFailures.push({
    runId,
    flowId: "fx-15-empty-submit",
    stepId: "s2",
    reason: "budget_exceeded",
    detail: "no error state within the settle budget, even after the retry",
    evidence: [{ kind: "trace_step", ref: "synthetic/fx-15/s2.json" }],
  });
  fx15.coverage = fx15.coverage.map((entry) => ({ ...entry, outcome: "inconclusive" }));

  // fx-02: the unnamed checkbox is missed by label-present, so 1.3.1 and 3.3.2 are found on 3 of 4 elements.
  const fx02 = fixtureOf(results, "fx-02");
  const checkbox = fx02.findings.find((finding) => finding.rule.id === "rule.forms.label-present" && finding.element?.role === "checkbox")!;
  fx02.findings = fx02.findings.filter((finding) => finding !== checkbox);
  for (const entry of fx02.coverage) entry.findingIds = entry.findingIds.filter((id) => id !== checkbox.id);

  // fx-06: the 4.1.2 defect is found, but under accessible-name rather than role-exposed.
  const fx06 = fixtureOf(results, "fx-06");
  const nameRule = rules.latest("rule.controls.accessible-name")!;
  const roleFinding = fx06.findings.find((finding) => finding.wcag.includes("4.1.2"))!;
  Object.assign(roleFinding, { rule: { id: nameRule.id, version: nameRule.version }, limitations: [...nameRule.limitations] });
  fx06.coverage.find((entry) => entry.wcag === "4.1.2")!.ruleId = nameRule.id;

  return results;
}

/** A second run that differs from the perfect one on fx-08: the status message check flips to pass. */
export function flippedResults(suite: ExpectedFixture[], rules: RuleRegistry): ResultsFile {
  const results = withRunId(perfectResults(suite, rules), "run_flipped");
  const fx08 = fixtureOf(results, "fx-08");
  fx08.findings = [];
  fx08.coverage = fx08.coverage.map((entry) => ({ ...entry, outcome: "pass", findingIds: [] }));
  return results;
}

/** Every fixture ran and completed, and nothing was found. */
export function emptyResults(suite: ExpectedFixture[], rules: RuleRegistry): ResultsFile {
  const results = withRunId(perfectResults(suite, rules), "run_empty");
  for (const fixture of results.fixtures) {
    fixture.findings = [];
    fixture.testFailures = [];
    fixture.coverage = [];
    fixture.flows = fixture.flows.map((flow) => ({ ...flow, status: "completed" }));
  }
  return results;
}

/** Findings the shared validator must reject: a rule version that doesn't exist, and a confirmed verdict above its cap. */
export function invalidResults(suite: ExpectedFixture[], rules: RuleRegistry): ResultsFile {
  const results = withRunId(perfectResults(suite, rules), "run_invalid");
  fixtureOf(results, "fx-03").findings[0]!.rule.version = 2;
  fixtureOf(results, "fx-11").findings[0]!.verdict = "confirmed_failure";
  return results;
}
