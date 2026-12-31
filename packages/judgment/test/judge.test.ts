import { describe, expect, it } from "vitest";
import { PHASE1_CRITERIA, RUN_STATES, validateCoverageEntry, type Phase1Criterion } from "@ally-ai/shared";
import { judge, type Check, type CheckResult, type ResultVerdict } from "../src/index.ts";
import { fakeObservation, fakeSnapshot, rules, severity } from "./fakes.ts";

const snapshot = fakeSnapshot([{ key: "field", role: "textbox", name: "Email" }]);
const empty = fakeObservation({ scenario: "empty-submit", after: snapshot });
const invalid = fakeObservation({ scenario: "invalid-submit", after: snapshot });
const initial = fakeObservation({ scenario: "initial-state", after: snapshot });

/** A check that returns exactly the results it is given, for rule.forms.error-described-in-text v1. */
function scripted(outcomes: { observation: typeof empty; verdict: ResultVerdict; element?: boolean; blocks?: boolean }[], emits?: ResultVerdict[]): Check {
  return {
    ruleId: "rule.forms.error-described-in-text",
    ruleVersion: 1,
    emits: emits ?? ["confirmed_failure", "suspected_failure", "pass", "inconclusive"],
    run: () =>
      outcomes.map(({ observation, verdict, element = true, blocks }): CheckResult => {
        const result: CheckResult = {
          ruleId: "rule.forms.error-described-in-text",
          ruleVersion: 1,
          criteria: ["3.3.1"],
          verdict,
          observation,
          expected: "error text describes the error and identifies the field",
          observed: `observed in ${observation.context.scenario}`,
          evidence: [],
          assumptions: [`assumption from ${observation.context.scenario}`],
          confidence: 0.9,
          strength: "browser_interaction",
        };
        if (element) result.element = { key: "field", snapshot: observation.browser.after };
        if (blocks) result.blocksKeyboardCompletion = true;
        return result;
      }),
  };
}

const run = (check: Check, notTested?: { ruleId: string; criteria: string[] }[]) =>
  judge({ runId: "run_test", observations: [initial, empty, invalid], checks: [check], rules, severity, notTested });

describe("judge", () => {
  it("folds results for the same rule and element into one finding: strongest verdict, first occurrence, pooled evidence", () => {
    const { findings } = run(scripted([
      { observation: empty, verdict: "suspected_failure" },
      { observation: invalid, verdict: "confirmed_failure" },
      { observation: empty, verdict: "confirmed_failure" },
    ]));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ verdict: "confirmed_failure", flowId: "f-invalid-submit", wcag: ["3.3.1"], severity: "serious" });
    expect(findings[0]!.evidence.map((ref) => ref.ref)).toEqual([empty.browser.evidence[0]!.ref, invalid.browser.evidence[0]!.ref]);
    expect(findings[0]!.assumptions).toEqual(["assumption from empty-submit", "assumption from invalid-submit"]);
    expect(findings[0]!.element).toEqual({ role: "textbox", name: "Email", semanticKey: "field", treePath: "textbox[Email]" });
    expect(findings[0]!.limitations).toEqual(rules.get("rule.forms.error-described-in-text", 1)!.limitations);
  });

  it("makes no finding from passes, and an inconclusive finding from inconclusive results", () => {
    expect(run(scripted([{ observation: empty, verdict: "pass" }])).findings).toEqual([]);
    expect(run(scripted([{ observation: empty, verdict: "inconclusive" }])).findings.map((finding) => finding.verdict)).toEqual(["inconclusive"]);
  });

  it("keeps page-wide results from different scenarios apart", () => {
    const { findings } = run(scripted([
      { observation: empty, verdict: "suspected_failure", element: false },
      { observation: invalid, verdict: "suspected_failure", element: false },
    ]));
    expect(findings.map((finding) => finding.flowId)).toEqual(["f-empty-submit", "f-invalid-submit"]);
  });

  it("derives coverage per criterion, rule and scenario, reporting the finding a scenario contributed to", () => {
    const { findings, coverage } = run(scripted([
      { observation: initial, verdict: "pass" },
      { observation: empty, verdict: "suspected_failure" },
      { observation: invalid, verdict: "confirmed_failure" },
    ]), [{ ruleId: "rule.forms.error-suggestion", criteria: ["3.3.3"] }]);
    expect(coverage).toEqual([
      { wcag: "3.3.1", ruleId: "rule.forms.error-described-in-text", scenario: "initial-state", outcome: "pass", findingIds: [] },
      { wcag: "3.3.1", ruleId: "rule.forms.error-described-in-text", scenario: "empty-submit", outcome: "confirmed_failure", findingIds: [findings[0]!.id] },
      { wcag: "3.3.1", ruleId: "rule.forms.error-described-in-text", scenario: "invalid-submit", outcome: "confirmed_failure", findingIds: [findings[0]!.id] },
      { wcag: "3.3.3", ruleId: "rule.forms.error-suggestion", scenario: "all", outcome: "not_tested", findingIds: [] },
    ]);
  });

  it("keeps coverage apart per run state, from the result's state or else the environment's, and adds no state field without one", () => {
    const small = { ...initial, environment: { ...initial.environment, state: RUN_STATES["small-320"] } };
    const base = scripted([{ observation: initial, verdict: "pass" }]);
    const withStates: Check = {
      ...base,
      run: (observations, rule) => {
        const [plain] = base.run(observations, rule);
        return [plain!, { ...plain!, observation: small }, { ...plain!, state: RUN_STATES["zoom-200"] }, { ...plain!, observation: small, verdict: "inconclusive", observed: "in small-320 again" }];
      },
    };
    const { coverage } = judge({ runId: "run_test", observations: [initial, small], checks: [withStates], rules, severity });
    const entry = { wcag: "3.3.1", ruleId: "rule.forms.error-described-in-text", scenario: "initial-state", findingIds: [] };
    expect(coverage).toEqual([
      { ...entry, outcome: "pass" },
      { ...entry, outcome: "inconclusive", state: "small-320" },
      { ...entry, outcome: "pass", state: "zoom-200" },
    ]);
    expect(Object.keys(coverage[0]!)).not.toContain("state");
    expect(coverage.every((item) => validateCoverageEntry(item, rules).ok)).toBe(true);
  });

  it("applies the severity escalation when a result says the defect blocks keyboard completion", () => {
    expect(run(scripted([{ observation: empty, verdict: "confirmed_failure", blocks: true }])).findings[0]!.severity).toBe("critical");
  });

  it("gives every finding a stable id derived from what it is about", () => {
    const first = run(scripted([{ observation: empty, verdict: "confirmed_failure" }])).findings[0]!.id;
    const again = run(scripted([{ observation: invalid, verdict: "confirmed_failure" }])).findings[0]!.id;
    expect(first).toBe(again);
    expect(first).toMatch(/^run_test-[0-9a-f]{12}$/);
  });

  it("rejects a check that breaks its contract", () => {
    expect(() => run(scripted([{ observation: empty, verdict: "suspected_failure" }], ["confirmed_failure", "pass"]))).toThrow(/doesn't declare/);
    const wrongCriteria: Check = { ...scripted([]), run: () => [{ ...scripted([{ observation: empty, verdict: "pass" }]).run([], rules.get("rule.forms.error-described-in-text", 1)!)[0]!, criteria: ["1.3.1"] }] };
    expect(() => run(wrongCriteria)).toThrow(/outside the rule/);
    const undefinedVerdict: Check = { ...scripted([]), ruleId: "rule.focus.visible", emits: ["confirmed_failure"] };
    expect(() => run(undefinedVerdict)).toThrow(/doesn't define/);
  });

  it("refuses to emit a finding that fails validateFinding", () => {
    const noEvidence = fakeObservation({ scenario: "empty-submit", after: snapshot, evidence: [] });
    expect(() => run(scripted([{ observation: noEvidence, verdict: "confirmed_failure" }]))).toThrow(/NO_EVIDENCE/);
  });
});

describe("judge with no-pass criteria (decision 0054)", () => {
  /** A phase 1 list made in the test: 3.3.1 and 3.3.2 never read pass; nothing in PHASE1_CRITERIA sets noPass yet. */
  const NO_PASS: Phase1Criterion[] = PHASE1_CRITERIA.map((entry) => (entry.id === "3.3.1" || entry.id === "3.3.2" ? { ...entry, noPass: true } : entry));

  /** A check on `ruleId` v1 that returns one result per outcome, each about the given criteria. */
  function scriptedOn(ruleId: string, outcomes: { observation: typeof empty; verdict: ResultVerdict; criteria: string[]; observed?: string; pageWide?: true }[]): Check {
    return {
      ruleId,
      ruleVersion: 1,
      emits: [...new Set(outcomes.map((outcome) => outcome.verdict))],
      run: () =>
        outcomes.map(({ observation, verdict, criteria, observed, pageWide }): CheckResult => ({
          ruleId,
          ruleVersion: 1,
          criteria,
          verdict,
          observation,
          expected: "the rule holds",
          observed: observed ?? `observed in ${observation.context.scenario}`,
          evidence: [],
          assumptions: [],
          confidence: 0.9,
          strength: "browser_interaction",
          ...(pageWide ? {} : { element: { key: "field", snapshot: observation.browser.after } }),
        })),
    };
  }

  const judgeWith = (checks: Check[], criteria?: readonly Phase1Criterion[]) =>
    judge({ runId: "run_test", observations: [initial, empty, invalid], checks, rules, severity, ...(criteria ? { criteria } : {}) });

  it("records a pass on a rule whose every criterion is no-pass as not_tested for a person, with the result's reason", () => {
    const check = scriptedOn("rule.forms.error-described-in-text", [
      { observation: initial, verdict: "pass", criteria: ["3.3.1"], observed: "played 10.0 s; at most 2 flashes in any second" },
      { observation: initial, verdict: "pass", criteria: ["3.3.1"], observed: "a second clean result" },
    ]);
    const { findings, coverage } = judgeWith([check], NO_PASS);
    expect(findings).toEqual([]);
    expect(coverage).toEqual([
      {
        wcag: "3.3.1",
        ruleId: "rule.forms.error-described-in-text",
        scenario: "initial-state",
        outcome: "not_tested",
        findingIds: [],
        reason: "played 10.0 s; at most 2 flashes in any second",
        reasonCode: "needs_person",
      },
    ]);
    expect(coverage.every((item) => validateCoverageEntry(item, rules).ok)).toBe(true);
    // The same results with the real list, where 3.3.1 doesn't set noPass, still read pass.
    expect(judgeWith([check]).coverage.map((item) => item.outcome)).toEqual(["pass"]);
  });

  it("leaves a pass on any other rule, and a finding or inconclusive on a no-pass rule, as they were", () => {
    const noPass = scriptedOn("rule.forms.error-described-in-text", [
      { observation: empty, verdict: "pass", criteria: ["3.3.1"] },
      { observation: empty, verdict: "suspected_failure", criteria: ["3.3.1"] },
      { observation: invalid, verdict: "inconclusive", criteria: ["3.3.1"], pageWide: true },
    ]);
    const other = scriptedOn("rule.focus.order", [{ observation: initial, verdict: "pass", criteria: ["2.4.3"] }]);
    const { findings, coverage } = judgeWith([noPass, other], NO_PASS);
    expect(coverage).toEqual([
      { wcag: "3.3.1", ruleId: "rule.forms.error-described-in-text", scenario: "empty-submit", outcome: "suspected_failure", findingIds: [findings[0]!.id] },
      { wcag: "3.3.1", ruleId: "rule.forms.error-described-in-text", scenario: "invalid-submit", outcome: "inconclusive", findingIds: [] },
      { wcag: "2.4.3", ruleId: "rule.focus.order", scenario: "initial-state", outcome: "pass", findingIds: [] },
    ]);
  });

  it("keeps the pass of a rule that covers one no-pass and one other criterion, on both criteria", () => {
    // rule.forms.label-present names 1.3.1 and 3.3.2; only 3.3.2 is no-pass here. The rule's pass
    // evidence settles 1.3.1, so judgment doesn't hide it; checkCriteria refuses such a rule in the
    // real knowledge base instead, so that a no-pass criterion still never reads pass.
    const mixed = scriptedOn("rule.forms.label-present", [{ observation: initial, verdict: "pass", criteria: ["1.3.1", "3.3.2"] }]);
    expect(judgeWith([mixed], NO_PASS).coverage).toEqual([
      { wcag: "1.3.1", ruleId: "rule.forms.label-present", scenario: "initial-state", outcome: "pass", findingIds: [] },
      { wcag: "3.3.2", ruleId: "rule.forms.label-present", scenario: "initial-state", outcome: "pass", findingIds: [] },
    ]);
  });
});
