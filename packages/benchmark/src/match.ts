// Matches one run's results against the fixtures' expected.json. A failure finding is scored once
// per criterion it cites. It matches an element-level defect on criterion and element (role plus
// normalized accessible name, or role plus normalized text content when the element has no name),
// and a page-level defect on criterion and scenario.

import { isFailureVerdict, type FailureVerdict, type TestFailure, type ValidFinding } from "@ally-ai/shared";
import type { ExpectedDefect, ExpectedElement, ExpectedEntry, ExpectedFixture, ExpectedPass, ExpectedTestFailure } from "./expected.ts";
import type { FixtureRun, Flow, LoadedRun } from "./results.ts";
import type { Scenario } from "./scenarios.ts";

export interface FailurePair {
  fixture: string;
  criterion: string;
  finding: ValidFinding;
  verdict: FailureVerdict;
  scenario: Scenario | undefined;
  /** Identifies "the same failure" across runs and against a baseline. */
  key: string;
  defect?: ExpectedDefect;
  /** Set when an unmatched pair hits an expected pass: an accepted implementation was flagged. */
  contradicts?: ExpectedPass;
  /** The finding matched under a different rule id than expected.json names; reported, never scored. */
  ruleDiffers: boolean;
  /**
   * Set when an earlier matching pair in this run has the same key: the same defect reported again.
   * Only the first pair per key is a true positive; duplicates count against precision.
   */
  duplicateOf?: FailurePair;
  /**
   * Set when this pair matches a page-scope defect that an earlier pair, with a different key, already
   * matched: the same page-wide defect found on another element. Neither a true nor a false positive,
   * so it is left out of precision. Points to the defect's true positive.
   */
  additionalInstanceOf?: FailurePair;
}

export interface DefectOutcome {
  fixture: string;
  defect: ExpectedDefect;
  detected: boolean;
  verdicts: FailureVerdict[];
  /** How many of the listed elements a matching finding named (element scope only). */
  elementsFound: number;
}

export interface FixtureMatch {
  fixture: ExpectedFixture;
  ran: boolean;
  pairs: FailurePair[];
  defects: DefectOutcome[];
  passes: { pass: ExpectedPass; contradicted: boolean; confirmedByCoverage: boolean }[];
  expectedTestFailures: { expected: ExpectedTestFailure; observed: boolean }[];
  unexpectedTestFailures: TestFailure[];
  flows: { flow: Flow; counted: boolean }[];
  run?: FixtureRun;
}

export interface RunMatch {
  runId: string;
  fixtures: FixtureMatch[];
}

export function normalizeName(name: string): string {
  return name.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

type FoundElement = { role: string; name: string; text?: string };

export function sameElement(found: FoundElement, expected: ExpectedElement): boolean {
  if (found.role.trim().toLowerCase() !== expected.role.trim().toLowerCase()) return false;
  if (normalizeName(found.name) !== normalizeName(expected.name)) return false;
  if (normalizeName(expected.name) !== "") return true;
  // Unnamed: the name says nothing, so the text content has to identify the element.
  return found.text !== undefined && normalizeName(found.text) === normalizeName(expected.text ?? "");
}

function elementKey(element: FoundElement): string {
  const role = element.role.trim().toLowerCase();
  const name = normalizeName(element.name);
  return name ? `${role}|${name}` : `${role}|text:${normalizeName(element.text ?? "")}`;
}

export function entryMatches(entry: ExpectedEntry, criterion: string, finding: ValidFinding, scenario: Scenario | undefined): boolean {
  if (entry.wcag !== criterion) return false;
  if (entry.scope === "page") return scenario !== undefined && entry.scenarios.includes(scenario);
  const element = finding.element;
  return element !== undefined && entry.elements.some((expected) => sameElement(element, expected));
}

export function pairKey(fixture: string, criterion: string, finding: ValidFinding, scenario: Scenario | undefined): string {
  const target = finding.element ? elementKey(finding.element) : `page|${scenario ?? "unknown"}`;
  return `${fixture}|${criterion}|${target}`;
}

function matchFixture(fixture: ExpectedFixture, run: FixtureRun | undefined): FixtureMatch {
  const pairs: FailurePair[] = [];
  const findings = run?.findings ?? [];
  for (const finding of findings) {
    if (!isFailureVerdict(finding.verdict)) continue;
    const scenario = run!.scenarioOf(finding);
    for (const criterion of finding.wcag) {
      const defect = fixture.defects.find((entry) => entryMatches(entry, criterion, finding, scenario));
      const contradicts = defect ? undefined : fixture.passes.find((entry) => entryMatches(entry, criterion, finding, scenario));
      pairs.push({
        fixture: fixture.fixture,
        criterion,
        finding,
        verdict: finding.verdict,
        scenario,
        key: pairKey(fixture.fixture, criterion, finding, scenario),
        defect,
        contradicts,
        ruleDiffers: defect !== undefined && defect.rule !== finding.rule.id,
      });
    }
  }

  // Pairs keep the results file's order, so "first" is the first finding the run reported.
  // A repeated key is a duplicate. Otherwise a page-scope defect still has one true positive,
  // and later pairs matching it elsewhere are additional instances.
  const firstByKey = new Map<string, FailurePair>();
  const firstByPageDefect = new Map<ExpectedDefect, FailurePair>();
  for (const pair of pairs.filter((entry) => entry.defect)) {
    const sameKey = firstByKey.get(pair.key);
    if (sameKey) {
      pair.duplicateOf = sameKey;
      continue;
    }
    firstByKey.set(pair.key, pair);
    if (pair.defect!.scope !== "page") continue;
    const first = firstByPageDefect.get(pair.defect!);
    if (first) pair.additionalInstanceOf = first;
    else firstByPageDefect.set(pair.defect!, pair);
  }

  const defects = fixture.defects.map((defect): DefectOutcome => {
    const matched = pairs.filter((pair) => pair.defect === defect);
    const found = new Set(
      defect.scope === "page"
        ? []
        : defect.elements.filter((element) => matched.some((pair) => pair.finding.element && sameElement(pair.finding.element, element))).map(elementKey),
    );
    return { fixture: fixture.fixture, defect, detected: matched.length > 0, verdicts: [...new Set(matched.map((pair) => pair.verdict))], elementsFound: found.size };
  });

  const coverage = run?.coverage ?? [];
  const passes = fixture.passes.map((pass) => ({
    pass,
    contradicted: pairs.some((pair) => pair.contradicts === pass),
    confirmedByCoverage: coverage.some((entry) => entry.outcome === "pass" && entry.wcag === pass.wcag && entry.ruleId === pass.rule),
  }));

  const testFailures = run?.testFailures ?? [];
  const expectedReasons = new Set(fixture.testFailures.map((entry) => entry.reason));
  const expectedTestFailures = fixture.testFailures.map((expected) => ({
    expected,
    observed: testFailures.some((testFailure) => testFailure.reason === expected.reason),
  }));
  const unexpectedTestFailures = testFailures.filter((testFailure) => !expectedReasons.has(testFailure.reason));

  const flows = (run?.flows ?? []).map((flow) => ({
    flow,
    counted:
      flow.status === "completed" ||
      (flow.status === "test_failure" &&
        // A follow-up flow ("<parent>/next-step") ends with its parent, so the parent's test failure covers it.
        testFailures.some(
          (testFailure) =>
            (testFailure.flowId === flow.flowId || flow.flowId.startsWith(`${testFailure.flowId}/`)) && expectedReasons.has(testFailure.reason),
        )),
  }));

  return { fixture, ran: run !== undefined, pairs, defects, passes, expectedTestFailures, unexpectedTestFailures, flows, run };
}

export function matchRun(run: LoadedRun, suite: ExpectedFixture[]): RunMatch {
  return { runId: run.runId, fixtures: suite.map((fixture) => matchFixture(fixture, run.fixtures.get(fixture.fixture))) };
}
