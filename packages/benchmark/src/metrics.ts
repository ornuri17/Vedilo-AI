// Turns matched runs into the spec's metrics: per criterion (precision, recall, inconclusive rate,
// stability) and for the suite, checked against the targets, and optionally against a baseline.

import { readFileSync } from "node:fs";
import { z } from "zod";
import { CRITERION_STATUSES, DESKTOP_STATE_IDS, PHASE1_CRITERIA, type CriterionStatus, type FailureVerdict } from "@vedilo/shared";
import { fixtureInState, type ExpectedFixture } from "./expected.ts";
import { matchRun, type FailurePair, type RunMatch } from "./match.ts";
import type { LoadedRun } from "./results.ts";

export const SCORECARD_FORMAT = "ally-ai.benchmark-scorecard/v1";

/**
 * The rules a model judges: the checks with `usesModel` in @vedilo/judgment whose verdict a model
 * answer can change (not `modelFlagsOnly`), which this package doesn't read
 * (packages/judgment/test/cassette-coverage.browser.test.ts pins the two lists together).
 * Each finds its seeded defects and nothing else, whatever the baseline says (issue #239).
 */
export const MODEL_JUDGED_RULES: readonly string[] = [
  "rule.forms.error-suggestion",
  "rule.labels.descriptive",
  // v2 asks about the media-frames probe's frames, whose answer can make 1.2.2 confirmed (decision #286).
  "rule.media.captions-present",
  "rule.timing.page-timer",
  "rule.forms.error-prevention",
];

export const targetsSchema = z.strictObject({
  source: z.string(),
  confirmedPrecisionMin: z.number().min(0).max(1),
  suspectedPrecisionMin: z.number().min(0).max(1),
  recallOverallMin: z.number().min(0).max(1),
  recallPerCriterionMin: z.number().min(0).max(1),
  // The per-criterion floor applies only to criteria with at least this many seeded defects;
  // below that, one miss swings recall too far to judge, so recall there is a diagnostic (decision 0004).
  recallPerCriterionMinDefects: z.number().int().min(1),
  recallCriticalSeriousMin: z.number().min(0).max(1),
  correctFixtureConfirmedMax: z.number().int().min(0),
  correctFixtureSuspectedMax: z.number().int().min(0),
  verdictStabilityMin: z.number().min(0).max(1),
  reproducibilityMin: z.number().min(0).max(1),
  inconclusiveRateMax: z.number().min(0).max(1),
  flowCompletionMin: z.number().min(0).max(1),
  regressionsMax: z.number().int().min(0),
});

export type Targets = z.infer<typeof targetsSchema>;

export function readTargets(file: string): Targets {
  return targetsSchema.parse(JSON.parse(readFileSync(file, "utf8")));
}

export interface Ratio {
  num: number;
  den: number;
}

export function rate(ratio: Ratio): number | null {
  return ratio.den === 0 ? null : ratio.num / ratio.den;
}

export interface CriterionRow {
  criterion: string;
  title: string;
  cap: FailureVerdict;
  /** Seeded defects for this criterion in the suite. */
  defects: number;
  /** Detected over defects × runs. */
  recall: Ratio;
  confirmedPrecision: Ratio;
  suspectedPrecision: Ratio;
  inconclusive: Ratio;
  stability: Ratio | null;
}

export interface DefectSummary {
  id: string;
  fixture: string;
  wcag: string;
  severity: string;
  expectedVerdict: FailureVerdict;
  runs: number;
  detectedRuns: number;
  verdicts: FailureVerdict[];
  elementsListed: number;
  /** Fewest listed elements found in any run that detected the defect. */
  elementsFound: number;
}

export interface FalsePositive {
  run: string;
  fixture: string;
  wcag: string;
  verdict: FailureVerdict;
  findingId: string;
  ruleId: string;
  key: string;
  target: string;
  /** The expected pass this finding contradicts, if any. */
  contradicts?: string;
}

/** A finding that repeats an earlier matching finding with the same pair key in the same run. */
export interface DuplicateFinding {
  run: string;
  fixture: string;
  wcag: string;
  verdict: FailureVerdict;
  findingId: string;
  /** The first finding with this key, which is the one counted as a true positive. */
  duplicateOf: string;
  defectId: string;
  key: string;
}

/** A further finding of a page-scope defect on another element, after its true positive. */
export interface AdditionalInstance {
  run: string;
  fixture: string;
  wcag: string;
  verdict: FailureVerdict;
  findingId: string;
  /** The finding counted as the defect's true positive. */
  instanceOf: string;
  defectId: string;
  target: string;
}

export interface TestFailureNote {
  run: string;
  fixture: string;
  reason: string;
  problem: "missing" | "unexpected";
}

export interface Regression {
  kind: "missed_defect" | "new_false_positive";
  ref: string;
}

/**
 * A model-judged rule that, in one run, missed a defect seeded under it or reported a failure on a
 * fixture that seeds none under it. Either one fails the score.
 */
export interface ModelRuleProblem {
  run: string;
  fixture: string;
  ruleId: string;
  problem: "seeded_defect_missed" | "finding_without_seeded_defect";
  /** The defect id, or the finding id. */
  ref: string;
}

export interface TargetResult {
  id: keyof Omit<Targets, "source" | "recallPerCriterionMinDefects">;
  label: string;
  value: number | null;
  display: string;
  target: string;
  status: "pass" | "fail" | "n/a";
}

/** How many criteria of kb/criteria have each status, from countStatuses in @vedilo/kb. */
export type LedgerCounts = Record<CriterionStatus, number>;

export interface Scorecard {
  format: typeof SCORECARD_FORMAT;
  runIds: string[];
  /** The criteria ledger's counts when the run was scored; null when none was given. */
  ledger: LedgerCounts | null;
  /**
   * The baseline's ledger counts. "not recorded" when the baseline has none (benchmarks/m4 is older
   * than the ledger); null when there is no baseline.
   */
  baselineLedger: LedgerCounts | "not recorded" | null;
  criteria: CriterionRow[];
  suite: {
    confirmedPrecision: Ratio;
    suspectedPrecision: Ratio;
    recall: Ratio;
    /** Lowest recall among criteria with enough seeded defects for the per-criterion floor; null if none has. */
    lowestCriterionRecall: { criterion: string; recall: Ratio } | null;
    perCriterionFloor: { recallMin: number; minDefects: number };
    /** Diagnostic: criteria with too few seeded defects for the floor whose recall is below it. */
    belowFloorWithFewDefects: { criterion: string; defects: number; recall: Ratio }[];
    recallCriticalSerious: Ratio;
    correctFixtureFalsePositives: { confirmed: number; suspected: number };
    inconclusiveRate: Ratio;
    flowCompletion: Ratio;
    verdictStability: Ratio | null;
    reproducibility: Ratio | null;
    expectedTestFailures: Ratio;
    unexpectedTestFailures: number;
    verdictAgreement: Ratio;
    regressions: number | null;
  };
  targets: TargetResult[];
  defects: DefectSummary[];
  falsePositives: FalsePositive[];
  /** Counted against precision, like false positives, but listed apart because the defect is real. */
  duplicates: DuplicateFinding[];
  /** Left out of precision entirely: neither true nor false positives. */
  additionalInstances: AdditionalInstance[];
  ruleDifferences: { run: string; defectId: string; findingId: string; ruleId: string }[];
  testFailures: TestFailureNote[];
  regressions: Regression[];
  modelRuleProblems: ModelRuleProblem[];
  warnings: string[];
  invalid: string[];
}

function pairTarget(pair: FailurePair): string {
  const element = pair.finding.element;
  if (!element) return `page, scenario ${pair.scenario ?? "unknown"}`;
  return element.name.trim() ? `${element.role} "${element.name}"` : `${element.role} with no name, text "${element.text ?? ""}"`;
}

/**
 * True positives over the pairs of the verdict that count. A duplicate of an earlier matching pair
 * counts but is not a true positive; an additional instance of a page-scope defect doesn't count at all.
 */
function precision(pairs: FailurePair[], verdict: FailureVerdict): Ratio {
  const counted = pairs.filter((pair) => pair.verdict === verdict && !pair.additionalInstanceOf);
  return { num: counted.filter((pair) => pair.defect && !pair.duplicateOf).length, den: counted.length };
}

function coverageOutcomes(match: RunMatch, criterion?: string): Map<string, string> {
  const outcomes = new Map<string, string[]>();
  for (const fixture of match.fixtures) {
    for (const entry of fixture.run?.coverage ?? []) {
      if (criterion && entry.wcag !== criterion) continue;
      const key = `${fixture.fixture.fixture}|${entry.wcag}|${entry.ruleId}|${entry.scenario}`;
      outcomes.set(key, [...(outcomes.get(key) ?? []), entry.outcome]);
    }
  }
  return new Map([...outcomes].map(([key, list]) => [key, [...list].sort().join("+")]));
}

/** A run matched against the fixtures its state scores, and the runs it is a repeat of. */
interface StateMatch {
  match: RunMatch;
  /** The desktop sizes, and a run that recorded no state, are one group: the same page, repeated. Every other state is its own. */
  group: string;
}

/**
 * Sums a two-run metric over the groups of runs that are repeats of each other. Runs in different
 * states aren't repeats: a field a sticky bar covers only at 320 px is meant to differ there.
 * Null when no group has two runs, or the metric has nothing to count in any.
 */
function perGroup(matches: StateMatch[], metric: (group: RunMatch[]) => Ratio | null): Ratio | null {
  const groups = new Map<string, RunMatch[]>();
  for (const { match, group } of matches) groups.set(group, [...(groups.get(group) ?? []), match]);
  const ratios = [...groups.values()].map(metric).filter((ratio) => ratio !== null);
  if (ratios.length === 0) return null;
  return { num: ratios.reduce((sum, ratio) => sum + ratio.num, 0), den: ratios.reduce((sum, ratio) => sum + ratio.den, 0) };
}

/** Share of checks with the same outcome in every run; null with fewer than two runs or no checks. */
function stability(matches: RunMatch[], criterion?: string): Ratio | null {
  if (matches.length < 2) return null;
  const perRun = matches.map((match) => coverageOutcomes(match, criterion));
  const keys = new Set(perRun.flatMap((outcomes) => [...outcomes.keys()]));
  if (keys.size === 0) return null;
  let stable = 0;
  for (const key of keys) {
    const first = perRun[0]!.get(key);
    if (first !== undefined && perRun.every((outcomes) => outcomes.get(key) === first)) stable++;
  }
  return { num: stable, den: keys.size };
}

function failureKeys(match: RunMatch): Set<string> {
  return new Set(match.fixtures.flatMap((fixture) => fixture.pairs.map((pair) => pair.key)));
}

/** Share of the first run's failures that every other run reports too; null with fewer than two runs. */
function reproducibility(matches: RunMatch[]): Ratio | null {
  if (matches.length < 2) return null;
  const [first, ...rest] = matches.map(failureKeys);
  if (first!.size === 0) return null;
  const reproduced = [...first!].filter((key) => rest.every((keys) => keys.has(key))).length;
  return { num: reproduced, den: first!.size };
}

/**
 * In every run, each defect seeded under a model-judged rule is matched by a failure finding of that
 * rule, and no model-judged rule reports a failure on a fixture that seeds no defect under it. Only
 * the fixtures and entries the run's state scores count, and only fixtures the run ran.
 */
function modelRuleProblems(matches: RunMatch[]): ModelRuleProblem[] {
  const problems: ModelRuleProblem[] = [];
  for (const match of matches) {
    for (const fixture of match.fixtures.filter((entry) => entry.ran)) {
      const where = { run: match.runId, fixture: fixture.fixture.fixture };
      for (const outcome of fixture.defects.filter((entry) => MODEL_JUDGED_RULES.includes(entry.defect.rule))) {
        const found = fixture.pairs.some((pair) => pair.defect === outcome.defect && pair.finding.rule.id === outcome.defect.rule);
        if (!found) problems.push({ ...where, ruleId: outcome.defect.rule, problem: "seeded_defect_missed", ref: outcome.defect.id });
      }
      const seeded = new Set(fixture.fixture.defects.map((defect) => defect.rule));
      const findings = new Set(fixture.pairs.map((pair) => pair.finding));
      for (const finding of findings) {
        if (MODEL_JUDGED_RULES.includes(finding.rule.id) && !seeded.has(finding.rule.id)) {
          problems.push({ ...where, ruleId: finding.rule.id, problem: "finding_without_seeded_defect", ref: finding.id });
        }
      }
    }
  }
  return problems;
}

function evaluateTargets(suite: Scorecard["suite"], targets: Targets): TargetResult[] {
  const percent = (value: number | null) => (value === null ? "n/a" : `${(value * 100).toFixed(1)}%`);
  const ratioDisplay = (ratio: Ratio | null) => (ratio === null || ratio.den === 0 ? "n/a" : `${ratio.num}/${ratio.den} ${percent(rate(ratio))}`);
  const atLeast = (id: TargetResult["id"], label: string, ratio: Ratio | null, min: number): TargetResult => {
    const value = ratio === null ? null : rate(ratio);
    return { id, label, value, display: ratioDisplay(ratio), target: `≥ ${percent(min)}`, status: value === null ? "n/a" : value >= min ? "pass" : "fail" };
  };
  const atMost = (id: TargetResult["id"], label: string, value: number | null, max: number): TargetResult => ({
    id,
    label,
    value,
    display: value === null ? "n/a" : String(value),
    target: `≤ ${max}`,
    status: value === null ? "n/a" : value <= max ? "pass" : "fail",
  });
  const inconclusive = rate(suite.inconclusiveRate);
  const inconclusiveTarget: TargetResult = {
    id: "inconclusiveRateMax",
    label: "Inconclusive rate",
    value: inconclusive,
    display: ratioDisplay(suite.inconclusiveRate),
    target: `≤ ${percent(targets.inconclusiveRateMax)}`,
    status: inconclusive === null ? "n/a" : inconclusive <= targets.inconclusiveRateMax ? "pass" : "fail",
  };
  return [
    atLeast("confirmedPrecisionMin", "Precision of confirmed failures", suite.confirmedPrecision, targets.confirmedPrecisionMin),
    atLeast("suspectedPrecisionMin", "Precision of suspected failures", suite.suspectedPrecision, targets.suspectedPrecisionMin),
    atLeast("recallOverallMin", "Recall of seeded defects", suite.recall, targets.recallOverallMin),
    atLeast(
      "recallPerCriterionMin",
      `Lowest per-criterion recall, criteria with ≥ ${targets.recallPerCriterionMinDefects} defects` +
        (suite.lowestCriterionRecall ? ` (${suite.lowestCriterionRecall.criterion})` : ""),
      suite.lowestCriterionRecall?.recall ?? null,
      targets.recallPerCriterionMin,
    ),
    atLeast("recallCriticalSeriousMin", "Recall of critical and serious defects", suite.recallCriticalSerious, targets.recallCriticalSeriousMin),
    atMost("correctFixtureConfirmedMax", "Confirmed false positives on correct fixtures", suite.correctFixtureFalsePositives.confirmed, targets.correctFixtureConfirmedMax),
    atMost("correctFixtureSuspectedMax", "Suspected false positives on correct fixtures", suite.correctFixtureFalsePositives.suspected, targets.correctFixtureSuspectedMax),
    atLeast("verdictStabilityMin", "Verdict stability", suite.verdictStability, targets.verdictStabilityMin),
    atLeast("reproducibilityMin", "Reproducibility", suite.reproducibility, targets.reproducibilityMin),
    inconclusiveTarget,
    atLeast("flowCompletionMin", "Flow completion", suite.flowCompletion, targets.flowCompletionMin),
    atMost("regressionsMax", "Regressions against the baseline", suite.regressions, targets.regressionsMax),
  ];
}

const ledgerCountsSchema = z.strictObject(
  Object.fromEntries(CRITERION_STATUSES.map((status) => [status, z.number().int().min(0)])) as Record<CriterionStatus, z.ZodNumber>,
);

export const baselineSchema = z.object({
  format: z.literal(SCORECARD_FORMAT),
  defects: z.array(z.object({ id: z.string(), runs: z.number(), detectedRuns: z.number() })),
  falsePositives: z.array(z.object({ key: z.string() })),
  // Absent from scorecards written before the ledger, such as benchmarks/m4; null when scored without one.
  ledger: ledgerCountsSchema.nullable().optional(),
});

export type Baseline = z.infer<typeof baselineSchema>;

export function readBaseline(file: string): Baseline {
  return baselineSchema.parse(JSON.parse(readFileSync(file, "utf8")));
}

function compareWithBaseline(defects: DefectSummary[], falsePositives: FalsePositive[], baseline: Baseline): Regression[] {
  const regressions: Regression[] = [];
  const current = new Map(defects.map((defect) => [defect.id, defect]));
  for (const before of baseline.defects) {
    const now = current.get(before.id);
    const wasDetected = before.runs > 0 && before.detectedRuns === before.runs;
    const isDetected = now !== undefined && now.runs > 0 && now.detectedRuns === now.runs;
    if (wasDetected && !isDetected) regressions.push({ kind: "missed_defect", ref: before.id });
  }
  const known = new Set(baseline.falsePositives.map((falsePositive) => falsePositive.key));
  for (const key of new Set(falsePositives.map((falsePositive) => falsePositive.key))) {
    if (!known.has(key)) regressions.push({ kind: "new_false_positive", ref: key });
  }
  return regressions;
}

/**
 * Scores one or more runs of the suite. Several runs are pooled; stability and reproducibility need
 * at least two. `ledger` is the criteria ledger's counts, recorded so a later run can compare; it
 * sets no target.
 */
export function score(runs: LoadedRun[], suite: ExpectedFixture[], targets: Targets, baseline?: Baseline, ledger?: LedgerCounts): Scorecard {
  // Each run scores only the fixtures, and the entries, that declare its state (issue #146).
  const stateMatches: StateMatch[] = runs.map((run) => ({
    match: matchRun(run, suite.flatMap((fixture) => fixtureInState(fixture, run.state) ?? [])),
    group: run.state === undefined || DESKTOP_STATE_IDS.includes(run.state) ? "desktop" : run.state,
  }));
  const matches = stateMatches.map(({ match }) => match);
  const allPairs = matches.flatMap((match) => match.fixtures.flatMap((fixture) => fixture.pairs));
  const allFixtures = matches.flatMap((match) => match.fixtures);
  const allDefects = allFixtures.flatMap((fixture) => fixture.defects);

  const criteria: CriterionRow[] = PHASE1_CRITERIA.map((criterion) => {
    const pairs = allPairs.filter((pair) => pair.criterion === criterion.id);
    const outcomes = allDefects.filter((outcome) => outcome.defect.wcag === criterion.id);
    const coverage = allFixtures.flatMap((fixture) => (fixture.run?.coverage ?? []).filter((entry) => entry.wcag === criterion.id));
    const executed = coverage.filter((entry) => entry.outcome !== "not_tested");
    return {
      criterion: criterion.id,
      title: criterion.title,
      cap: criterion.cap,
      defects: suite.flatMap((fixture) => fixture.defects).filter((defect) => defect.wcag === criterion.id).length,
      recall: { num: outcomes.filter((outcome) => outcome.detected).length, den: outcomes.length },
      confirmedPrecision: precision(pairs, "confirmed_failure"),
      suspectedPrecision: precision(pairs, "suspected_failure"),
      inconclusive: { num: executed.filter((entry) => entry.outcome === "inconclusive").length, den: executed.length },
      stability: perGroup(stateMatches, (group) => stability(group, criterion.id)),
    };
  });

  const floored = criteria.filter((row) => row.defects >= targets.recallPerCriterionMinDefects);
  const lowest = floored.reduce<CriterionRow | null>((low, row) => (low === null || (rate(row.recall) ?? 0) < (rate(low.recall) ?? 0) ? row : low), null);
  const belowFloorWithFewDefects = criteria
    .filter((row) => row.defects > 0 && row.defects < targets.recallPerCriterionMinDefects)
    .filter((row) => (rate(row.recall) ?? 0) < targets.recallPerCriterionMin)
    .map((row) => ({ criterion: row.criterion, defects: row.defects, recall: row.recall }));

  let correctFalsePositives = { confirmed: 0, suspected: 0 };
  for (const match of matches) {
    const ids = { confirmed: new Set<string>(), suspected: new Set<string>() };
    for (const fixture of match.fixtures.filter((entry) => entry.fixture.kind === "correct")) {
      for (const pair of fixture.pairs.filter((entry) => !entry.defect)) {
        ids[pair.verdict === "confirmed_failure" ? "confirmed" : "suspected"].add(pair.finding.id);
      }
    }
    correctFalsePositives = {
      confirmed: Math.max(correctFalsePositives.confirmed, ids.confirmed.size),
      suspected: Math.max(correctFalsePositives.suspected, ids.suspected.size),
    };
  }

  const executed = allFixtures.flatMap((fixture) => (fixture.run?.coverage ?? []).filter((entry) => entry.outcome !== "not_tested"));
  const flows = allFixtures.flatMap((fixture) => fixture.flows);
  const detected = allDefects.filter((outcome) => outcome.detected);
  const severe = allDefects.filter((outcome) => outcome.defect.severity === "critical" || outcome.defect.severity === "serious");
  const expectedTestFailures = allFixtures.flatMap((fixture) => fixture.expectedTestFailures);

  const defects: DefectSummary[] = suite.flatMap((fixture) =>
    fixture.defects.map((defect) => {
      const outcomes = allDefects.filter((outcome) => outcome.defect === defect);
      const found = outcomes.filter((outcome) => outcome.detected);
      return {
        id: defect.id,
        fixture: fixture.fixture,
        wcag: defect.wcag,
        severity: defect.severity,
        expectedVerdict: defect.verdict,
        runs: outcomes.length,
        detectedRuns: found.length,
        verdicts: [...new Set(found.flatMap((outcome) => outcome.verdicts))],
        elementsListed: defect.elements.length,
        elementsFound: found.length === 0 ? 0 : Math.min(...found.map((outcome) => outcome.elementsFound)),
      };
    }),
  );

  const falsePositives: FalsePositive[] = matches.flatMap((match) =>
    match.fixtures.flatMap((fixture) =>
      fixture.pairs
        .filter((pair) => !pair.defect)
        .map((pair) => ({
          run: match.runId,
          fixture: pair.fixture,
          wcag: pair.criterion,
          verdict: pair.verdict,
          findingId: pair.finding.id,
          ruleId: pair.finding.rule.id,
          key: pair.key,
          target: pairTarget(pair),
          ...(pair.contradicts ? { contradicts: pair.contradicts.id } : {}),
        })),
    ),
  );

  const regressions = baseline ? compareWithBaseline(defects, falsePositives, baseline) : [];
  const suiteMetrics: Scorecard["suite"] = {
    confirmedPrecision: precision(allPairs, "confirmed_failure"),
    suspectedPrecision: precision(allPairs, "suspected_failure"),
    recall: { num: detected.length, den: allDefects.length },
    lowestCriterionRecall: lowest ? { criterion: lowest.criterion, recall: lowest.recall } : null,
    perCriterionFloor: { recallMin: targets.recallPerCriterionMin, minDefects: targets.recallPerCriterionMinDefects },
    belowFloorWithFewDefects,
    recallCriticalSerious: { num: severe.filter((outcome) => outcome.detected).length, den: severe.length },
    correctFixtureFalsePositives: correctFalsePositives,
    inconclusiveRate: { num: executed.filter((entry) => entry.outcome === "inconclusive").length, den: executed.length },
    flowCompletion: { num: flows.filter((flow) => flow.counted).length, den: flows.length },
    verdictStability: perGroup(stateMatches, (group) => stability(group)),
    reproducibility: perGroup(stateMatches, reproducibility),
    expectedTestFailures: { num: expectedTestFailures.filter((entry) => entry.observed).length, den: expectedTestFailures.length },
    unexpectedTestFailures: allFixtures.reduce((count, fixture) => count + fixture.unexpectedTestFailures.length, 0),
    verdictAgreement: {
      num: detected.filter((outcome) => outcome.verdicts.length === 1 && outcome.verdicts[0] === outcome.defect.verdict).length,
      den: detected.length,
    },
    regressions: baseline ? regressions.length : null,
  };

  return {
    format: SCORECARD_FORMAT,
    runIds: runs.map((run) => run.runId),
    ledger: ledger ? { ...ledger } : null,
    baselineLedger: baseline ? (baseline.ledger ? { ...baseline.ledger } : "not recorded") : null,
    criteria,
    suite: suiteMetrics,
    targets: evaluateTargets(suiteMetrics, targets),
    defects,
    falsePositives,
    duplicates: matches.flatMap((match) =>
      match.fixtures.flatMap((fixture) =>
        fixture.pairs
          .filter((pair) => pair.duplicateOf)
          .map((pair) => ({
            run: match.runId,
            fixture: pair.fixture,
            wcag: pair.criterion,
            verdict: pair.verdict,
            findingId: pair.finding.id,
            duplicateOf: pair.duplicateOf!.finding.id,
            defectId: pair.defect!.id,
            key: pair.key,
          })),
      ),
    ),
    additionalInstances: matches.flatMap((match) =>
      match.fixtures.flatMap((fixture) =>
        fixture.pairs
          .filter((pair) => pair.additionalInstanceOf)
          .map((pair) => ({
            run: match.runId,
            fixture: pair.fixture,
            wcag: pair.criterion,
            verdict: pair.verdict,
            findingId: pair.finding.id,
            instanceOf: pair.additionalInstanceOf!.finding.id,
            defectId: pair.defect!.id,
            target: pairTarget(pair),
          })),
      ),
    ),
    ruleDifferences: matches.flatMap((match) =>
      match.fixtures.flatMap((fixture) =>
        fixture.pairs
          .filter((pair) => pair.ruleDiffers)
          .map((pair) => ({ run: match.runId, defectId: pair.defect!.id, findingId: pair.finding.id, ruleId: pair.finding.rule.id })),
      ),
    ),
    testFailures: matches.flatMap((match) =>
      match.fixtures.flatMap((fixture) => [
        ...fixture.expectedTestFailures
          .filter((entry) => fixture.ran && !entry.observed)
          .map((entry): TestFailureNote => ({ run: match.runId, fixture: fixture.fixture.fixture, reason: entry.expected.reason, problem: "missing" })),
        ...fixture.unexpectedTestFailures.map((entry): TestFailureNote => ({ run: match.runId, fixture: fixture.fixture.fixture, reason: entry.reason, problem: "unexpected" })),
      ]),
    ),
    regressions,
    modelRuleProblems: modelRuleProblems(matches),
    warnings: runs.flatMap((run) => run.warnings),
    invalid: runs.flatMap((run) => run.invalid),
  };
}
