import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadRules } from "@ally-ai/kb";
import {
  validateCoverageEntry,
  validateFinding,
  validateRunOutput,
  validateTestFailure,
  type Finding,
  type IssueCode,
  type Rule,
  type RuleLookup,
} from "../src/index.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

const errorRule: Rule = {
  id: "rule.forms.error-described-in-text",
  version: 1,
  wcag: ["3.3.1"],
  appliesWhen: ["a submit attempt left a specific field in an error state"],
  preconditions: [],
  requiredEvidence: {
    confirmed_failure: ["no text describes the error"],
    suspected_failure: ["error text does not name the field"],
    pass: ["error text describes the error and identifies the field"],
  },
  acceptedImplementations: [],
  notThisRule: [],
  inconclusiveWhen: [],
  limitations: ["says nothing about what NVDA announced"],
  minEvidenceStrength: "browser_interaction",
};

const focusVisibleRule: Rule = {
  ...errorRule,
  id: "rule.focus.visible",
  wcag: ["2.4.7"],
  requiredEvidence: { suspected_failure: ["no style change on focus"], pass: ["style changes on focus"] },
  limitations: [],
  minEvidenceStrength: "dom",
};

const labelRule: Rule = { ...errorRule, id: "rule.forms.label-present", wcag: ["1.3.1", "3.3.2"], limitations: [] };

function lookup(...rules: Rule[]): RuleLookup {
  return {
    get: (id, version) => rules.find((rule) => rule.id === id && rule.version === version),
    has: (id) => rules.some((rule) => rule.id === id),
  };
}

const rules = lookup(errorRule, focusVisibleRule, labelRule);

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "f1",
    runId: "run_1",
    flowId: "flow_1",
    stepId: "s1",
    rule: { id: errorRule.id, version: 1 },
    wcag: ["3.3.1"],
    verdict: "confirmed_failure",
    evidenceStrength: "browser_interaction",
    ruleApplicationConfidence: 0.9,
    element: { role: "textbox", name: "Work email", semanticKey: "k1", treePath: "main/form/textbox" },
    expected: "error text describes the error",
    observed: "only a red border",
    evidence: [{ kind: "tree_diff", ref: "runs/run_1/s1.diff" }],
    assumptions: [],
    limitations: [...errorRule.limitations],
    severity: "serious",
    ...overrides,
  };
}

function codes(input: unknown, lookupRules: RuleLookup = rules): IssueCode[] {
  const result = validateFinding(input, lookupRules);
  return result.ok ? [] : result.issues.map((issue) => issue.code);
}

describe("validateFinding", () => {
  it("accepts a well-formed confirmed finding", () => {
    expect(validateFinding(finding(), rules)).toMatchObject({ ok: true });
  });

  it("accepts an inconclusive finding even when the rule defines no inconclusive evidence", () => {
    expect(codes(finding({ verdict: "inconclusive", evidenceStrength: "dom" }))).toEqual([]);
  });

  it("requires at least one evidence ref", () => {
    expect(codes(finding({ evidence: [] }))).toContain("NO_EVIDENCE");
  });

  it("rejects a rule version that doesn't exist", () => {
    expect(codes(finding({ rule: { id: errorRule.id, version: 2 } }))).toEqual(["UNKNOWN_RULE_VERSION"]);
    expect(codes(finding({ rule: { id: "rule.forms.nope", version: 1 } }))).toEqual(["UNKNOWN_RULE"]);
  });

  it("rejects a confirmed finding weaker than the rule's minEvidenceStrength", () => {
    expect(codes(finding({ evidenceStrength: "dom" }))).toEqual(["CONFIRMED_BELOW_MIN_STRENGTH"]);
  });

  it("allows a suspected finding below minEvidenceStrength", () => {
    expect(codes(finding({ verdict: "suspected_failure", evidenceStrength: "dom" }))).toEqual([]);
  });

  it("rejects a confirmed finding above the criterion's phase 1 cap", () => {
    const capped = finding({ rule: { id: focusVisibleRule.id, version: 1 }, wcag: ["2.4.7"], limitations: [] });
    // focus.visible defines no confirmed_failure either, so both codes appear
    expect(codes(capped)).toEqual(["VERDICT_NOT_DEFINED_BY_RULE", "CONFIRMED_ABOVE_PHASE1_CAP"]);
  });

  it("lets human-reproduced evidence lift the phase 1 cap", () => {
    const withConfirmed = lookup({
      ...focusVisibleRule,
      requiredEvidence: { ...focusVisibleRule.requiredEvidence, confirmed_failure: ["a person saw no indicator"] },
    });
    const input = finding({ rule: { id: focusVisibleRule.id, version: 1 }, wcag: ["2.4.7"], limitations: [] });
    expect(codes(input, withConfirmed)).toEqual(["CONFIRMED_ABOVE_PHASE1_CAP"]);
    expect(codes({ ...input, evidenceStrength: "human_reproduced" }, withConfirmed)).toEqual([]);
  });

  it("allows only verdicts the rule defines evidence for", () => {
    const input = finding({ rule: { id: focusVisibleRule.id, version: 1 }, wcag: ["2.4.7"], limitations: [], verdict: "suspected_failure" });
    expect(codes(input)).toEqual([]);
    expect(codes({ ...input, verdict: "confirmed_failure" })).toContain("VERDICT_NOT_DEFINED_BY_RULE");
  });

  it("rejects criteria outside the rule or outside phase 1", () => {
    expect(codes(finding({ wcag: ["3.3.1", "1.3.1"] }))).toEqual(["WCAG_NOT_IN_RULE"]);
    expect(codes(finding({ wcag: ["1.4.3"] }))).toEqual(["WCAG_OUT_OF_SCOPE", "WCAG_NOT_IN_RULE"]);
  });

  it("accepts a finding that covers several criteria of its rule", () => {
    expect(codes(finding({ rule: { id: labelRule.id, version: 1 }, wcag: ["1.3.1", "3.3.2"], limitations: [] }))).toEqual([]);
  });

  it("requires the rule's limitations to be copied", () => {
    expect(codes(finding({ limitations: [] }))).toEqual(["LIMITATIONS_NOT_COPIED"]);
  });

  it("requires a speech evidence ref for at_verified evidence", () => {
    expect(codes(finding({ evidenceStrength: "at_verified" }))).toEqual(["AT_VERIFIED_WITHOUT_SPEECH"]);
    const withSpeech = finding({
      evidenceStrength: "at_verified",
      evidence: [{ kind: "speech", ref: "runs/run_1/s1.speech" }],
    });
    expect(codes(withSpeech)).toEqual([]);
  });

  it("keeps ruleApplicationConfidence between 0 and 1", () => {
    expect(codes(finding({ ruleApplicationConfidence: 1.2 }))).toEqual(["CONFIDENCE_RANGE"]);
    expect(codes(finding({ ruleApplicationConfidence: -0.1 }))).toEqual(["CONFIDENCE_RANGE"]);
  });

  it("allows an element with an empty accessible name when it records its text content", () => {
    const unnamed = { role: "checkbox", name: "", semanticKey: "k2", treePath: "main/form/checkbox" };
    expect(codes(finding({ element: { ...unnamed, text: "" } }))).toEqual([]);
    expect(codes(finding({ element: { ...unnamed, role: "generic", text: "Create account" } }))).toEqual([]);
    expect(codes(finding({ element: unnamed }))).toEqual(["UNNAMED_ELEMENT_WITHOUT_TEXT"]);
  });

  it("rejects pass verdicts, unknown keys and empty strings", () => {
    expect(codes({ ...finding(), verdict: "pass" })).toEqual(["SCHEMA"]);
    expect(codes({ ...finding(), extra: true })).toEqual(["SCHEMA"]);
    expect(codes(finding({ observed: "  " }))).toEqual(["SCHEMA"]);
  });

  it("accepts the pages a finding folds, and refuses an empty list, a page twice or a page that isn't a path", () => {
    const result = validateFinding(finding({ pages: ["/a", "/b"] }), rules);
    expect(result).toMatchObject({ ok: true, value: { pages: ["/a", "/b"] } });
    expect(codes(finding({ pages: [] }))).toEqual(["SCHEMA"]);
    expect(codes(finding({ pages: ["/a", "/a"] }))).toEqual(["SCHEMA"]);
    expect(codes(finding({ pages: ["a"] }))).toEqual(["SCHEMA"]);
    expect(codes(finding({ pages: ["/a?x=1"] }))).toEqual(["SCHEMA"]);
    expect(codes(finding({ pages: ["/a#top"] }))).toEqual(["SCHEMA"]);
    const duplicate = validateFinding(finding({ pages: ["/a", "/b", "/a"] }), rules);
    expect(duplicate.ok ? [] : duplicate.issues).toEqual([{ code: "SCHEMA", path: "pages.2", message: "lists /a twice" }]);
  });

  it("leaves a finding without pages exactly as it was", () => {
    const input = finding();
    const result = validateFinding(input, rules);
    expect(result.ok && result.value).toStrictEqual(input);
    expect(result.ok && Object.hasOwn(result.value, "pages")).toBe(false);
  });

  it("accepts every finding of the milestone 4 baseline unchanged", () => {
    const loaded = loadRules(join(ROOT, "kb/rules"));
    expect(loaded.issues).toEqual([]);
    let count = 0;
    for (const file of readdirSync(join(ROOT, "benchmarks/m4")).filter((name) => /^results-.*\.json$/.test(name))) {
      const results = JSON.parse(readFileSync(join(ROOT, "benchmarks/m4", file), "utf8")) as { fixtures: { findings: unknown[] }[] };
      for (const raw of results.fixtures.flatMap((fixture) => fixture.findings)) {
        const result = validateFinding(raw, loaded.registry);
        expect(result.ok ? [] : result.issues).toEqual([]);
        expect(result.ok && result.value).toStrictEqual(raw);
        count += 1;
      }
    }
    expect(count).toBeGreaterThan(0);
  });

  it("never accepts a test failure as a finding", () => {
    const testFailure = { runId: "run_1", flowId: "flow_1", stepId: "s1", reason: "captcha", detail: "challenge shown", evidence: [] };
    expect(codes(testFailure)).toContain("SCHEMA");
  });
});

describe("validateTestFailure", () => {
  it("accepts a valid test failure and rejects an unknown reason", () => {
    const testFailure = { runId: "run_1", flowId: "flow_1", stepId: "s1", reason: "captcha", detail: "challenge shown", evidence: [] };
    expect(validateTestFailure(testFailure).ok).toBe(true);
    expect(validateTestFailure({ ...testFailure, reason: "flaky" }).ok).toBe(false);
  });
});

describe("validateCoverageEntry", () => {
  const entry = { wcag: "3.3.1", ruleId: errorRule.id, scenario: "empty-submit", outcome: "confirmed_failure", findingIds: ["f1"] };

  it("accepts a failure outcome that lists its findings", () => {
    expect(validateCoverageEntry(entry, rules).ok).toBe(true);
  });

  it("requires findings for failure outcomes and forbids them for pass and not_tested", () => {
    expect(validateCoverageEntry({ ...entry, findingIds: [] }, rules).ok).toBe(false);
    expect(validateCoverageEntry({ ...entry, outcome: "pass" }, rules).ok).toBe(false);
    expect(validateCoverageEntry({ ...entry, outcome: "not_tested", findingIds: [] }, rules).ok).toBe(true);
  });

  it("rejects unknown rules and criteria outside phase 1", () => {
    expect(validateCoverageEntry({ ...entry, ruleId: "rule.forms.nope" }, rules).ok).toBe(false);
    expect(validateCoverageEntry({ ...entry, wcag: "1.4.3" }, rules).ok).toBe(false);
  });

  it("accepts reasonCode needs_person on not_tested only, and an entry without it", () => {
    const notTested = { ...entry, outcome: "not_tested", findingIds: [] };
    expect(validateCoverageEntry(notTested, rules)).toEqual({ ok: true, value: notTested });
    expect(validateCoverageEntry({ ...notTested, reasonCode: "needs_person", reason: "a person judges it" }, rules).ok).toBe(true);
    for (const outcome of ["pass", "inconclusive", "confirmed_failure"] as const) {
      const findingIds = outcome === "confirmed_failure" ? ["f1"] : [];
      const result = validateCoverageEntry({ ...entry, outcome, findingIds, reasonCode: "needs_person" }, rules);
      expect(result.ok ? [] : result.issues.map((issue) => [issue.code, issue.path, issue.message])).toEqual([
        ["COVERAGE_REASON_MISMATCH", "reasonCode", `only a not_tested outcome gives a reason code, not ${outcome}`],
      ]);
    }
  });

  it("accepts an entry with the id of the state it was tested in, and one without, and refuses an empty state", () => {
    expect(validateCoverageEntry({ ...entry, state: "small-320" }, rules)).toEqual({ ok: true, value: { ...entry, state: "small-320" } });
    expect(validateCoverageEntry(entry, rules)).toEqual({ ok: true, value: entry });
    expect(validateCoverageEntry({ ...entry, state: " " }, rules).ok).toBe(false);
  });

  it("rejects a reasonCode it doesn't know", () => {
    const result = validateCoverageEntry({ ...entry, outcome: "not_tested", findingIds: [], reasonCode: "skipped" }, rules);
    expect(result.ok ? [] : result.issues.map((issue) => [issue.code, issue.path])).toEqual([["SCHEMA", "reasonCode"]]);
  });

  it("names the outcome when a reason is on one other than not_tested", () => {
    const result = validateCoverageEntry({ ...entry, reason: "needs a step" }, rules);
    expect(result.ok ? [] : result.issues.map((issue) => issue.message)).toEqual(["only a not_tested outcome gives a reason, not confirmed_failure"]);
  });
});

describe("validateRunOutput", () => {
  it("keeps valid items and reports invalid ones with their position", () => {
    const report = validateRunOutput(
      {
        findings: [finding(), finding({ id: "f2", evidence: [] }), finding()],
        testFailures: [],
        coverage: [{ wcag: "3.3.1", ruleId: errorRule.id, scenario: "empty-submit", outcome: "confirmed_failure", findingIds: ["f1"] }],
      },
      rules,
    );
    expect(report.ok).toBe(false);
    expect(report.findings.map((f) => f.id)).toEqual(["f1"]);
    expect(report.coverage).toHaveLength(1);
    expect(report.issues.map((issue) => [issue.item, issue.code])).toEqual([
      ["findings[1]", "NO_EVIDENCE"],
      ["findings[2]", "DUPLICATE_FINDING_ID"],
    ]);
  });

  it("checks runId consistency against the expected run", () => {
    const report = validateRunOutput({ findings: [finding({ runId: "run_2" })], testFailures: [], coverage: [] }, rules, "run_1");
    expect(report.issues.map((issue) => issue.code)).toEqual(["RUN_ID_MISMATCH"]);
    expect(report.findings).toHaveLength(0);
  });

  it("rejects coverage that points at missing findings or disagrees with them", () => {
    const report = validateRunOutput(
      {
        findings: [finding({ verdict: "suspected_failure" })],
        testFailures: [],
        coverage: [
          { wcag: "3.3.1", ruleId: errorRule.id, scenario: "a", outcome: "confirmed_failure", findingIds: ["f1"] },
          { wcag: "3.3.1", ruleId: errorRule.id, scenario: "b", outcome: "suspected_failure", findingIds: ["missing"] },
          { wcag: "3.3.1", ruleId: errorRule.id, scenario: "c", outcome: "suspected_failure", findingIds: ["f1"] },
        ],
      },
      rules,
    );
    expect(report.issues.map((issue) => [issue.item, issue.code])).toEqual([
      ["coverage[0]", "COVERAGE_OUTCOME_MISMATCH"],
      ["coverage[1]", "COVERAGE_UNKNOWN_FINDING"],
    ]);
    expect(report.coverage.map((entry) => entry.scenario)).toEqual(["c"]);
  });
});
