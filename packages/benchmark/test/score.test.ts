import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RunStateId } from "@vedilo/shared";
import { entryMatches, matchRun, sameElement } from "../src/match.ts";
import { fixturesForState } from "../src/expected.ts";
import { baselineSchema, MODEL_JUDGED_RULES, rate, readBaseline, score, type LedgerCounts, type Scorecard } from "../src/metrics.ts";
import { formatScorecard } from "../src/print.ts";
import { emptyResults, flippedResults, imperfectResults, invalidResults, perfectResults } from "./synthetic.ts";
import { RESULTS_DIR, ROOT, load, rules, suite, targets } from "./helpers.ts";
import { serialize, syntheticFiles } from "./data/generate.ts";

const status = (card: Scorecard) => Object.fromEntries(card.targets.map((target) => [target.id, target.status]));
const readBaselineFrom = (data: unknown) => baselineSchema.parse(data);
const row = (card: Scorecard, criterion: string) => card.criteria.find((entry) => entry.criterion === criterion)!;

describe("a perfect run", () => {
  const card = score([load(perfectResults(suite, rules))], suite, targets);

  it("is valid and detects every seeded defect with the expected verdict", () => {
    expect(card.invalid).toEqual([]);
    expect(card.warnings).toEqual([]);
    expect(card.suite.recall).toEqual({ num: 52, den: 52 });
    expect(card.suite.recallCriticalSerious).toEqual({ num: 35, den: 35 });
    expect(card.suite.verdictAgreement).toEqual({ num: 52, den: 52 });
    expect(card.falsePositives).toEqual([]);
  });

  it("passes every target it can measure from one run", () => {
    expect(status(card)).toEqual({
      confirmedPrecisionMin: "pass",
      suspectedPrecisionMin: "pass",
      recallOverallMin: "pass",
      recallPerCriterionMin: "pass", // 1.3.1 has 3 seeded defects
      recallCriticalSeriousMin: "pass",
      correctFixtureConfirmedMax: "pass",
      correctFixtureSuspectedMax: "pass",
      verdictStabilityMin: "n/a",
      reproducibilityMin: "n/a",
      inconclusiveRateMax: "pass",
      flowCompletionMin: "pass",
      regressionsMax: "n/a",
    });
  });

  it("reports a row for each of the 29 criteria", () => {
    expect(card.criteria).toHaveLength(29);
    expect(card.criteria.every((entry) => rate(entry.recall) === 1)).toBe(true);
    // label-present cites 1.3.1 and 3.3.2, so its four findings count in both rows
    expect(row(card, "3.3.2").confirmedPrecision).toEqual({ num: 5, den: 5 });
  });

  it("counts flows that end in an expected test failure as complete", () => {
    expect(card.suite.expectedTestFailures).toEqual({ num: 7, den: 7 });
    expect(card.suite.flowCompletion.num).toBe(card.suite.flowCompletion.den);
  });

  it("counts a follow-up flow as complete only when its parent's test failure is expected", () => {
    const results = perfectResults(suite, rules);
    const blocked = results.fixtures.find((fixture) => fixture.flows.some((flow) => flow.status === "test_failure"))!;
    const parent = blocked.flows.find((flow) => flow.status === "test_failure")!;
    blocked.flows.push({ flowId: `${parent.flowId}/next-step`, scenario: "next-step", status: "test_failure" });
    blocked.flows.push({ flowId: `${parent.flowId}-other/next-step`, scenario: "next-step", status: "test_failure" });
    const followed = score([load(results)], suite, targets);
    expect(followed.suite.flowCompletion.den - followed.suite.flowCompletion.num).toBe(1);
  });
});

describe("an empty run", () => {
  const card = score([load(emptyResults(suite, rules))], suite, targets);

  it("has zero recall, no precision to speak of, and fails recall targets", () => {
    expect(card.suite.recall).toEqual({ num: 0, den: 52 });
    expect(card.suite.confirmedPrecision).toEqual({ num: 0, den: 0 });
    expect(status(card)).toMatchObject({ recallOverallMin: "fail", confirmedPrecisionMin: "n/a", inconclusiveRateMax: "n/a" });
    expect(card.testFailures).toEqual([
      { run: "run_empty", fixture: "fx-16", reason: "captcha", problem: "missing" },
      { run: "run_empty", fixture: "fx-17", reason: "ambiguous_target", problem: "missing" },
      { run: "run_empty", fixture: "fx-25", reason: "blocked_risk_class", problem: "missing" },
      { run: "run_empty", fixture: "fx-26", reason: "budget_exceeded", problem: "missing" },
      { run: "run_empty", fixture: "fx-59", reason: "blocked_risk_class", problem: "missing" },
      { run: "run_empty", fixture: "fx-60", reason: "blocked_risk_class", problem: "missing" },
      { run: "run_empty", fixture: "fx-61", reason: "blocked_risk_class", problem: "missing" },
    ]);
  });
});

describe("the imperfect run", () => {
  const card = score([load(imperfectResults(suite, rules))], suite, targets);

  it("is valid", () => {
    expect(card.invalid).toEqual([]);
  });

  it("misses the dropped defect and the one reported from the wrong scenario", () => {
    expect(card.defects.filter((defect) => defect.detectedRuns < defect.runs).map((defect) => defect.id)).toEqual(["fx-13.d1", "fx-18.d1"]);
    expect(card.suite.recall).toEqual({ num: 50, den: 52 });
    expect(card.suite.recallCriticalSerious).toEqual({ num: 34, den: 35 });
    expect(row(card, "2.4.3").recall).toEqual({ num: 3, den: 4 }); // fx-23, fx-37 and fx-38 are still found
  });

  it("reports criteria with fewer than 3 seeded defects below the floor as a diagnostic, not a target", () => {
    // 2.4.11's miss (2 seeded defects) is only a diagnostic. 2.4.3 has 4 seeded defects since the
    // dialog fixtures (fx-37, fx-38), so its miss (fx-18) is held to the floor, and 3 of 4 is under it.
    expect(card.suite.belowFloorWithFewDefects).toEqual([{ criterion: "2.4.11", defects: 2, recall: { num: 0, den: 1 } }]);
    expect(card.suite.lowestCriterionRecall).toEqual({ criterion: "2.4.3", recall: { num: 3, den: 4 } });
    expect(status(card).recallPerCriterionMin).toBe("fail");
  });

  it("reports a false positive for a wrong element, a wrong scenario and a contradicted pass", () => {
    expect(card.falsePositives.map((fp) => [fp.fixture, fp.wcag, fp.target, fp.contradicts ?? null])).toEqual([
      ["fx-04", "1.3.1", 'button "Create account"', null],
      ["fx-12", "2.4.7", "page, scenario keyboard-traversal", "fx-12.p1"],
      ["fx-18", "2.4.3", "page, scenario empty-submit", null],
    ]);
    expect(card.suite.correctFixtureFalsePositives).toEqual({ confirmed: 0, suspected: 1 });
    expect(card.suite.confirmedPrecision).toEqual({ num: 28, den: 29 });
    // 95.7%: one confirmed false positive in 23 still passes the 95% target
    expect(status(card).confirmedPrecisionMin).toBe("pass");
  });

  it("counts a downgraded verdict toward recall but reports the disagreement", () => {
    const fx03 = card.defects.find((defect) => defect.id === "fx-03.d1")!;
    expect(fx03).toMatchObject({ detectedRuns: 1, verdicts: ["suspected_failure"], expectedVerdict: "confirmed_failure" });
    expect(card.suite.verdictAgreement).toEqual({ num: 49, den: 50 });
  });

  it("reports partly found defects and findings under a different rule id", () => {
    expect(card.defects.filter((defect) => defect.elementsFound < defect.elementsListed && defect.detectedRuns > 0).map((defect) => defect.id)).toEqual([
      "fx-02.d1",
      "fx-02.d2",
    ]);
    expect(card.ruleDifferences).toEqual([{ run: "run_imperfect", defectId: "fx-06.d2", findingId: "fx-06-f2", ruleId: "rule.controls.accessible-name" }]);
  });

  it("counts inconclusive checks, unexpected test failures and incomplete flows", () => {
    expect(card.suite.inconclusiveRate).toEqual({ num: 3, den: 127 });
    expect(card.testFailures).toEqual([{ run: "run_imperfect", fixture: "fx-15", reason: "budget_exceeded", problem: "unexpected" }]);
    expect(card.suite.flowCompletion.den - card.suite.flowCompletion.num).toBe(1);
  });
});

describe("several runs", () => {
  const card = score([load(perfectResults(suite, rules)), load(flippedResults(suite, rules))], suite, targets);

  it("pools recall and measures stability and reproducibility", () => {
    expect(card.suite.recall).toEqual({ num: 103, den: 104 });
    expect(row(card, "4.1.3").recall).toEqual({ num: 1, den: 2 });
    expect(row(card, "4.1.3").stability).toEqual({ num: 4, den: 5 });
    expect(card.suite.verdictStability).toEqual({ num: 121, den: 122 });
    expect(card.suite.reproducibility).toEqual({ num: 71, den: 72 });
    expect(card.defects.find((defect) => defect.id === "fx-08.d1")).toMatchObject({ runs: 2, detectedRuns: 1 });
  });

  it("is stable across identical runs", () => {
    const twice = score([load(perfectResults(suite, rules)), load(perfectResults(suite, rules, "run_again"))], suite, targets);
    expect(twice.suite.verdictStability).toEqual({ num: 122, den: 122 });
    expect(twice.suite.reproducibility).toEqual({ num: 72, den: 72 });
    expect(status(twice)).toMatchObject({ verdictStabilityMin: "pass", reproducibilityMin: "pass" });
  });
});

describe("run states (issue #146)", () => {
  const desktop = perfectResults(suite, rules, "run_1280", "desktop-1280");
  const small = perfectResults(suite, rules, "run_320", "small-320");

  it("lists the fixtures each state scores, for the harness's --only", () => {
    expect(fixturesForState(suite, "small-320")).toEqual(["fx-33"]);
    expect(fixturesForState(suite, "desktop-1280")).toEqual(suite.map((fixture) => fixture.fixture));
    expect(fixturesForState(suite, "zoom-200")).toEqual([]);
  });

  it("scores a small-320 run only on the fixtures and entries that declare it", () => {
    const card = score([load(small)], suite, targets);
    expect(card.invalid).toEqual([]);
    expect(card.warnings).toEqual([]);
    expect(card.suite.recall).toEqual({ num: 1, den: 1 });
    expect(card.defects.find((defect) => defect.id === "fx-33.d1")).toMatchObject({ runs: 1, detectedRuns: 1 });
    expect(card.defects.find((defect) => defect.id === "fx-02.d1")).toMatchObject({ runs: 0, detectedRuns: 0 });
  });

  it("never scores a fixture in a state it doesn't declare, and says so", () => {
    // The desktop fx-02 entry, with its failure findings, put in the 320 run: none of them may count.
    const withFrozen = structuredClone(small);
    withFrozen.fixtures.push(structuredClone(desktop.fixtures.find((fixture) => fixture.fixture === "fx-02")!));
    const card = score([load(withFrozen)], suite, targets);
    expect(card.warnings).toEqual(["results.json fx-02: not scored, because its expected.json doesn't declare small-320"]);
    expect(card.falsePositives).toEqual([]);
    expect(card.suite.recall).toEqual({ num: 1, den: 1 });
  });

  it("counts the 320 px defect, reported at a desktop size, as a false positive against the desktop pass", () => {
    const leaked = structuredClone(desktop);
    const fx33 = leaked.fixtures.find((fixture) => fixture.fixture === "fx-33")!;
    fx33.findings = structuredClone(small.fixtures[0]!.findings).map((finding) => ({ ...finding, runId: "run_1280" }));
    const card = score([load(leaked)], suite, targets);
    expect(card.falsePositives.filter((entry) => entry.fixture === "fx-33").map((entry) => entry.contradicts)).toContain("fx-33.p1");
  });

  it("reads a run with no state as a desktop run", () => {
    const card = score([load(perfectResults(suite, rules))], suite, targets);
    expect(card.defects.find((defect) => defect.id === "fx-33.d1")).toMatchObject({ runs: 0 });
    expect(card.falsePositives).toEqual([]);
  });

  it("measures stability and reproducibility only between runs of the same group: a 320 run is no repeat of a desktop one", () => {
    const large = perfectResults(suite, rules, "run_1440", "desktop-1440");
    const twoDesktop = score([load(desktop), load(large)], suite, targets);
    const withSmall = score([load(desktop), load(large), load(small)], suite, targets);
    expect(withSmall.suite.verdictStability).toEqual(twoDesktop.suite.verdictStability);
    expect(withSmall.suite.reproducibility).toEqual(twoDesktop.suite.reproducibility);
    expect(score([load(desktop), load(small)], suite, targets).suite.verdictStability).toBeNull();
    expect(withSmall.suite.recall).toEqual({ num: 105, den: 105 });
  });
});

describe("baseline comparison", () => {
  const baseline = JSON.parse(JSON.stringify(score([load(perfectResults(suite, rules))], suite, targets)));

  it("reports defects no longer detected and new false positives as regressions", () => {
    const card = score([load(imperfectResults(suite, rules))], suite, targets, baseline);
    expect(card.regressions).toEqual([
      { kind: "missed_defect", ref: "fx-13.d1" },
      { kind: "missed_defect", ref: "fx-18.d1" },
      { kind: "new_false_positive", ref: "fx-04|1.3.1|button|create account" },
      { kind: "new_false_positive", ref: "fx-12|2.4.7|page|keyboard-traversal" },
      { kind: "new_false_positive", ref: "fx-18|2.4.3|page|empty-submit" },
    ]);
    expect(status(card).regressionsMax).toBe("fail");
  });

  it("finds no regressions when nothing changed", () => {
    const card = score([load(perfectResults(suite, rules))], suite, targets, baseline);
    expect(card.suite.regressions).toBe(0);
    expect(status(card).regressionsMax).toBe("pass");
  });
});

describe("model-judged rules find their seeded defects and nothing else (issue #239)", () => {
  /** A perfect run, then `change`; the baseline is the changed run's own scorecard, so no regression can flag it. */
  function scoreAgainstItself(change: (results: ReturnType<typeof perfectResults>) => void, state?: RunStateId): Scorecard {
    const results = perfectResults(suite, rules, "run_model", state);
    change(results);
    const own = JSON.parse(JSON.stringify(score([load(results)], suite, targets)));
    return score([load(results)], suite, targets, own);
  }
  const fixtureIn = (results: ReturnType<typeof perfectResults>, id: string) => results.fixtures.find((fixture) => fixture.fixture === id)!;

  it("finds nothing wrong in a perfect run, which has a seeded defect under every model-judged rule", () => {
    const card = score([load(perfectResults(suite, rules))], suite, targets);
    expect(card.modelRuleProblems).toEqual([]);
    for (const ruleId of MODEL_JUDGED_RULES) expect(suite.some((fixture) => fixture.defects.some((defect) => defect.rule === ruleId))).toBe(true);
    expect(formatScorecard(card)).not.toContain("Model-judged rules");
  });

  it("reports a seeded model-rule defect that no finding of its rule matched, also when the baseline never found it", () => {
    const card = scoreAgainstItself((results) => {
      const fx17 = fixtureIn(results, "fx-17");
      fx17.findings = fx17.findings.filter((finding) => finding.rule.id !== "rule.labels.descriptive");
    });
    expect(card.suite.regressions).toBe(0);
    expect(card.modelRuleProblems).toEqual([{ run: "run_model", fixture: "fx-17", ruleId: "rule.labels.descriptive", problem: "seeded_defect_missed", ref: "fx-17.d1" }]);
    expect(formatScorecard(card)).toContain("run_model fx-17: rule.labels.descriptive missed its seeded defect fx-17.d1");
  });

  it("reports an extra suspected 2.4.6 finding on a fixture that seeds none, also when the baseline already lists its key", () => {
    const card = scoreAgainstItself((results) => {
      const fx17 = fixtureIn(results, "fx-17");
      const extra = structuredClone(fx17.findings.find((finding) => finding.rule.id === "rule.labels.descriptive")!);
      const fx01 = fixtureIn(results, "fx-01");
      fx01.findings.push({ ...extra, id: "fx-01-extra", flowId: fx01.flows[0]!.flowId, element: { ...extra.element!, name: "Next", semanticKey: "fx-01:button:Next" } });
    });
    expect(card.suite.regressions).toBe(0);
    expect(card.targets.every((target) => target.status !== "fail")).toBe(true);
    expect(card.modelRuleProblems).toEqual([{ run: "run_model", fixture: "fx-01", ruleId: "rule.labels.descriptive", problem: "finding_without_seeded_defect", ref: "fx-01-extra" }]);
    expect(formatScorecard(card)).toContain("run_model fx-01: rule.labels.descriptive finding fx-01-extra on a fixture that seeds no rule.labels.descriptive defect");
  });

  it("checks only the fixtures a run's state scores", () => {
    // Desktop entries put in the 320 run, which doesn't score them: fx-17 without its 2.4.6 finding,
    // and fx-01 with one. Either would be a problem if the check read fixtures outside the state.
    const desktop = perfectResults(suite, rules, "run_model", "desktop-1280");
    const fx17 = structuredClone(fixtureIn(desktop, "fx-17"));
    const extra = fx17.findings.find((finding) => finding.rule.id === "rule.labels.descriptive")!;
    fx17.findings = fx17.findings.filter((finding) => finding !== extra);
    const fx01 = structuredClone(fixtureIn(desktop, "fx-01"));
    fx01.findings.push({ ...extra, id: "fx-01-extra", flowId: fx01.flows[0]!.flowId, element: { ...extra.element!, name: "Next", semanticKey: "fx-01:button:Next" } });
    const card = scoreAgainstItself((results) => results.fixtures.push(fx17, fx01), "small-320");
    expect(card.suite.recall).toEqual({ num: 1, den: 1 });
    expect(card.modelRuleProblems).toEqual([]);
    // The same two entries in the desktop run are both reported.
    const inDesktop = structuredClone(desktop);
    inDesktop.fixtures = inDesktop.fixtures.map((fixture) => (fixture.fixture === "fx-17" ? fx17 : fixture.fixture === "fx-01" ? fx01 : fixture));
    expect(score([load(inDesktop)], suite, targets).modelRuleProblems.map((problem) => `${problem.fixture} ${problem.problem}`)).toEqual(["fx-01 finding_without_seeded_defect", "fx-17 seeded_defect_missed"]);
  });
});

describe("the criteria ledger", () => {
  const today: LedgerCounts = { settled: 16, "flagged only": 0, "needs a person": 8, "not built yet": 31 };
  const oneMore: LedgerCounts = { settled: 17, "flagged only": 0, "needs a person": 8, "not built yet": 30 };
  const perfect = () => load(perfectResults(suite, rules));

  it("records the counts it was given and prints them, with no baseline line when there is no baseline", () => {
    const card = score([perfect()], suite, targets, undefined, today);
    expect(card.ledger).toEqual(today);
    expect(card.baselineLedger).toBeNull();
    const text = formatScorecard(card);
    expect(text).toContain("Criteria ledger (kb/criteria, WCAG 2.2 A and AA)\n  16 settled, 0 flagged only, 8 need a person, 31 not built yet (55 criteria)\n\n");
    expect(text).not.toContain("settled criteria:");
  });

  it("leaves the section out when scored without a ledger", () => {
    const card = score([perfect()], suite, targets);
    expect(card.ledger).toBeNull();
    expect(formatScorecard(card)).not.toContain("Criteria ledger");
  });

  it("prints how the settled count moved against a baseline that recorded a ledger", () => {
    const baseline = JSON.parse(JSON.stringify(score([perfect()], suite, targets, undefined, today)));
    const card = score([perfect()], suite, targets, readBaselineFrom(baseline), oneMore);
    expect(card.baselineLedger).toEqual(today);
    expect(formatScorecard(card)).toContain("  17 settled, 0 flagged only, 8 need a person, 30 not built yet (55 criteria)\n  settled criteria: 16 to 17\n");
  });

  it("reads benchmarks/m4, which has no ledger, unchanged and says the baseline has none", () => {
    const m4 = readBaseline(join(ROOT, "benchmarks/m4/scorecard.json"));
    expect(m4.ledger).toBeUndefined();
    const card = score([perfect()], suite, targets, m4, today);
    expect(card.baselineLedger).toBe("not recorded");
    expect(card.suite.regressions).toBe(0);
    expect(formatScorecard(card)).toContain("  baseline has no ledger\n");
  });

  it("treats a baseline scored without a ledger as having none", () => {
    const baseline = JSON.parse(JSON.stringify(score([perfect()], suite, targets)));
    expect(score([perfect()], suite, targets, readBaselineFrom(baseline), today).baselineLedger).toBe("not recorded");
  });

  it("refuses a baseline whose ledger is missing a status", () => {
    const baseline = JSON.parse(JSON.stringify(score([perfect()], suite, targets, undefined, today)));
    delete baseline.ledger["not built yet"];
    expect(() => readBaselineFrom(baseline)).toThrow(/not built yet/);
  });

  it("sets no target", () => {
    const card = score([perfect()], suite, targets, undefined, today);
    expect(card.targets.map((target) => target.id)).toEqual(score([perfect()], suite, targets).targets.map((target) => target.id));
  });
});

describe("invalid input", () => {
  it("leaves invalid findings out of the scores and says why", () => {
    const card = score([load(invalidResults(suite, rules), "invalid.json")], suite, targets);
    expect(card.invalid).toEqual([
      "invalid.json fx-03 findings[0].rule: UNKNOWN_RULE_VERSION: rule rule.forms.error-described-in-text v2 does not exist",
      "invalid.json fx-11 findings[0].verdict: VERDICT_NOT_DEFINED_BY_RULE: rule.focus.visible v1 defines no required evidence for confirmed_failure",
      "invalid.json fx-11 findings[0].wcag.0: CONFIRMED_ABOVE_PHASE1_CAP: 2.4.7 is capped at suspected_failure for browser_interaction evidence; confirmed needs human_reproduced or stronger",
    ]);
    // fx-11 has a single finding, now rejected, so its defect counts as missed
    expect(card.defects.find((defect) => defect.id === "fx-11.d1")!.detectedRuns).toBe(0);
  });

  it("rejects a malformed file, unknown and repeated fixtures, and warns about gaps", () => {
    expect(load({ format: "something-else" }).invalid[0]).toMatch(/^results.json: format: /);
    const results = perfectResults(suite, rules);
    results.fixtures.push({ ...results.fixtures[0]!, fixture: "fx-99" }, results.fixtures[1]!);
    results.fixtures = results.fixtures.filter((fixture) => fixture.fixture !== "fx-20");
    results.fixtures[0]!.findings = [];
    results.fixtures[2]!.findings[0]!.flowId = "nowhere";
    const run = load(results);
    expect(run.invalid).toEqual(["results.json fx-99: not a fixture in the suite", "results.json fx-02: appears more than once"]);
    expect(run.warnings).toEqual([
      "results.json fx-03: finding fx-03-f1 names undeclared flow nowhere, so it can't match a page-level defect",
      "results.json: fx-20 was not run; its defects count as missed",
    ]);
  });
});

describe("the per-criterion recall floor", () => {
  it("holds criteria with enough seeded defects to the floor", () => {
    // With the threshold at 2, 2.1.1 and 2.4.3 (2 defects each) are held to it too.
    const lowered = { ...targets, recallPerCriterionMinDefects: 2 };
    const empty = score([load(emptyResults(suite, rules))], suite, lowered);
    expect(empty.suite.lowestCriterionRecall).toEqual({ criterion: "1.3.1", recall: { num: 0, den: 5 } });
    expect(status(empty).recallPerCriterionMin).toBe("fail");
    expect(empty.suite.belowFloorWithFewDefects.map((entry) => entry.criterion)).not.toContain("2.1.1");
    const perfect = score([load(perfectResults(suite, rules))], suite, lowered);
    expect(status(perfect).recallPerCriterionMin).toBe("pass");
    expect(perfect.suite.belowFloorWithFewDefects).toEqual([]);
  });
});

describe("duplicate findings", () => {
  // fx-14's 1.3.5 defect (confirmed, on the work email field) reported three times.
  const results = perfectResults(suite, rules);
  const fx14 = results.fixtures.find((fixture) => fixture.fixture === "fx-14")!;
  const original = fx14.findings.find((finding) => finding.wcag.includes("1.3.5"))!;
  fx14.findings.push({ ...structuredClone(original), id: "fx-14-dup1" }, { ...structuredClone(original), id: "fx-14-dup2" });
  const card = score([load(results)], suite, targets);

  it("counts only the first finding per pair key as a true positive", () => {
    expect(card.invalid).toEqual([]);
    expect(row(card, "1.3.5").confirmedPrecision).toEqual({ num: 1, den: 3 });
    expect(card.suite.confirmedPrecision).toEqual({ num: 39, den: 41 });
    // The two repeats count against precision: 39 of 41 is 95.1%, just at the 95% target since the
    // reflow and orientation fixtures (issue #187) added two confirmed defects; 37 of 39 was under it.
    expect(status(card).confirmedPrecisionMin).toBe("pass");
  });

  it("still detects the defect once and reports the repeats as duplicates, not false positives", () => {
    expect(card.suite.recall).toEqual({ num: 52, den: 52 });
    expect(card.defects.find((defect) => defect.id === "fx-14.d1")).toMatchObject({ detectedRuns: 1, verdicts: ["confirmed_failure"] });
    expect(card.falsePositives).toEqual([]);
    expect(card.duplicates.map((duplicate) => [duplicate.findingId, duplicate.duplicateOf, duplicate.defectId, duplicate.key])).toEqual([
      ["fx-14-dup1", original.id, "fx-14.d1", "fx-14|1.3.5|textbox|work email"],
      ["fx-14-dup2", original.id, "fx-14.d1", "fx-14|1.3.5|textbox|work email"],
    ]);
    expect(formatScorecard(card)).toContain("Duplicate findings, counted against precision (2)");
  });

  it("judges duplicates within each run, not across runs", () => {
    const twice = score([load(perfectResults(suite, rules)), load(perfectResults(suite, rules, "run_again"))], suite, targets);
    expect(twice.duplicates).toEqual([]);
    expect(twice.suite.confirmedPrecision).toEqual({ num: 78, den: 78 });
  });
});

describe("additional instances of a page-scope defect", () => {
  // fx-11's page-level 2.4.7 defect (suspected, outline removed) reported on three controls.
  function fx11OnControls(names: string[]) {
    const results = perfectResults(suite, rules);
    const fx11 = results.fixtures.find((fixture) => fixture.fixture === "fx-11")!;
    const original = fx11.findings[0]!;
    fx11.findings = names.map((name, index) => ({
      ...structuredClone(original),
      id: index === 0 ? original.id : `fx-11-f${index + 1}`,
      element: { role: "textbox", name, semanticKey: `fx-11:textbox:${name}`, treePath: "main/form/textbox" },
    }));
    fx11.coverage[0]!.findingIds = fx11.findings.map((finding) => finding.id);
    return { results, firstId: original.id };
  }

  it("counts the first matching finding as the true positive and leaves the others out of precision", () => {
    const { results, firstId } = fx11OnControls(["Full name", "Work email", "Password"]);
    const card = score([load(results)], suite, targets);
    expect(card.invalid).toEqual([]);
    expect(row(card, "2.4.7").suspectedPrecision).toEqual({ num: 1, den: 1 });
    expect(card.suite.suspectedPrecision).toEqual({ num: 33, den: 33 });
    expect(card.additionalInstances.map((instance) => [instance.findingId, instance.instanceOf, instance.defectId, instance.target])).toEqual([
      ["fx-11-f2", firstId, "fx-11.d1", 'textbox "Work email"'],
      ["fx-11-f3", firstId, "fx-11.d1", 'textbox "Password"'],
    ]);
    expect(card.falsePositives).toEqual([]);
    expect(card.duplicates).toEqual([]);
    expect(card.defects.find((defect) => defect.id === "fx-11.d1")).toMatchObject({ detectedRuns: 1 });
    expect(formatScorecard(card)).toContain("Additional instances of page-level defects, excluded from precision (2)");
  });

  it("still counts a repeat of an additional instance's element as a duplicate", () => {
    const { results } = fx11OnControls(["Full name", "Work email", "Password", "Work email"]);
    const card = score([load(results)], suite, targets);
    expect(row(card, "2.4.7").suspectedPrecision).toEqual({ num: 1, den: 2 });
    expect(card.additionalInstances.map((instance) => instance.findingId)).toEqual(["fx-11-f2", "fx-11-f3"]);
    expect(card.duplicates.map((duplicate) => [duplicate.findingId, duplicate.duplicateOf])).toEqual([["fx-11-f4", "fx-11-f2"]]);
  });

  it("does not apply to element-scope defects, where each listed element is its own true positive", () => {
    const card = score([load(perfectResults(suite, rules))], suite, targets);
    expect(row(card, "3.3.3").suspectedPrecision).toEqual({ num: 4, den: 4 });
    expect(card.additionalInstances).toEqual([]);
  });
});

describe("unnamed elements", () => {
  it("match only an element with the same role and text content", () => {
    const results = perfectResults(suite, rules);
    const fx06 = results.fixtures.find((fixture) => fixture.fixture === "fx-06")!;
    // Report both fx-06 findings on some other unnamed generic, such as an empty wrapper div.
    for (const finding of fx06.findings) finding.element = { ...finding.element!, text: "" };
    const card = score([load(results)], suite, targets);
    expect(card.invalid).toEqual([]);
    expect(card.defects.filter((defect) => defect.fixture === "fx-06").map((defect) => defect.detectedRuns)).toEqual([0, 0]);
    expect(card.falsePositives.map((fp) => [fp.fixture, fp.wcag, fp.key])).toEqual([
      ["fx-06", "2.1.1", "fx-06|2.1.1|generic|text:"],
      ["fx-06", "4.1.2", "fx-06|4.1.2|generic|text:"],
    ]);
  });
});

describe("matching", () => {
  const fx08 = suite.find((fixture) => fixture.fixture === "fx-08")!;
  const fx04 = suite.find((fixture) => fixture.fixture === "fx-04")!;
  const finding = perfectResults(suite, rules).fixtures.find((fixture) => fixture.fixture === "fx-04")!.findings[0]! as never;

  it("matches elements on role and normalized accessible name", () => {
    expect(sameElement({ role: "textbox", name: "  full   NAME " }, { role: "textbox", name: "Full name" })).toBe(true);
    expect(sameElement({ role: "button", name: "Full name" }, { role: "textbox", name: "Full name" })).toBe(false);
  });

  it("matches an unnamed element on role and normalized text content", () => {
    const expected = { role: "generic", name: "", text: "Create account" };
    expect(sameElement({ role: "generic", name: "", text: "  create\n ACCOUNT " }, expected)).toBe(true);
    expect(sameElement({ role: "generic", name: "", text: "Brightlane" }, expected)).toBe(false);
    expect(sameElement({ role: "generic", name: "", text: "" }, expected)).toBe(false);
    expect(sameElement({ role: "generic", name: "" }, expected)).toBe(false);
    expect(sameElement({ role: "generic", name: "Create account" }, expected)).toBe(false);
    expect(sameElement({ role: "checkbox", name: "", text: "" }, { role: "checkbox", name: "", text: "" })).toBe(true);
  });

  it("matches a page-level defect only in one of its scenarios", () => {
    const defect = fx08.defects[0]!;
    expect(entryMatches(defect, "4.1.3", finding, "valid-submit")).toBe(true);
    expect(entryMatches(defect, "4.1.3", finding, "empty-submit")).toBe(false);
    expect(entryMatches(defect, "4.1.3", finding, undefined)).toBe(false);
    expect(entryMatches(defect, "3.3.1", finding, "valid-submit")).toBe(false);
  });

  it("matches an element-level defect regardless of scenario", () => {
    expect(entryMatches(fx04.defects[0]!, "1.3.1", finding, "initial-state")).toBe(true);
  });

  it("treats a fixture missing from the results as not run", () => {
    const results = perfectResults(suite, rules);
    results.fixtures = results.fixtures.filter((fixture) => fixture.fixture !== "fx-07");
    const match = matchRun(load(results), suite);
    expect(match.fixtures.find((entry) => entry.fixture.fixture === "fx-07")).toMatchObject({ ran: false, pairs: [] });
  });
});

describe("the committed synthetic results", () => {
  it("match the generator", () => {
    for (const [name, results] of Object.entries(syntheticFiles())) {
      expect(readFileSync(join(RESULTS_DIR, name), "utf8"), name).toBe(serialize(results));
    }
  });
});
