// What one audit call returns. Findings come from judge unchanged; what wasn't run is listed with
// its reason and as not_tested coverage, never as a pass.

import { STANDING_LINE } from "@ally-ai/reporting";
import { PHASE1_CRITERIA, type CoverageEntry, type Scenario, type TestFailure, type ValidFinding } from "@ally-ai/shared";

/**
 * - failures_found: at least one confirmed or suspected finding.
 * - no_failures: checks ran and found none. This is not a pass.
 * - no_results: the page had nothing to judge yet.
 * - test_failure: the audit couldn't run (closed page, navigation, a browser without CDP).
 */
export type AuditState = "failures_found" | "no_failures" | "no_results" | "test_failure";

/** A rule this call didn't run, with the reason in plain words. */
export interface NotTested {
  ruleId: string;
  ruleVersion: number;
  criteria: string[];
  reason: string;
}

export interface AuditResult {
  state: AuditState;
  /** One plain sentence for a CI log. */
  message: string;
  standingLine: string;
  runId: string;
  /** One flow per call, in the shape a results file lists flows. */
  flow: { flowId: string; scenario: Scenario; status: "completed" | "test_failure" };
  stepId: string;
  findings: ValidFinding[];
  confirmed: ValidFinding[];
  suspected: ValidFinding[];
  inconclusive: ValidFinding[];
  /** Coverage from judge, then one not_tested entry per criterion of each rule not run. */
  coverage: CoverageEntry[];
  notTested: NotTested[];
  testFailures: TestFailure[];
}

export const NOTHING_TO_AUDIT = "Nothing to audit: the page has no content yet. Wait for the page before calling audit.";

export interface ResultParts {
  runId: string;
  flowId: string;
  stepId: string;
  findings: ValidFinding[];
  coverage: CoverageEntry[];
  notTested: NotTested[];
  testFailure?: TestFailure;
  /** The page had nothing to judge. */
  empty?: boolean;
}

/** Criteria with a coverage entry that isn't not_tested. */
function criteriaTested(coverage: CoverageEntry[]): number {
  const tested = new Set(coverage.filter((entry) => entry.outcome !== "not_tested").map((entry) => entry.wcag));
  return PHASE1_CRITERIA.filter((criterion) => tested.has(criterion.id)).length;
}

export function buildResult(parts: ResultParts): AuditResult {
  const { runId, flowId, stepId, findings, notTested, testFailure } = parts;
  const notTestedCoverage: CoverageEntry[] = notTested.flatMap(({ ruleId, criteria }) =>
    criteria.map((wcag) => ({ wcag, ruleId, scenario: "initial-state", outcome: "not_tested" as const, findingIds: [] })),
  );
  const coverage = [...parts.coverage, ...notTestedCoverage];
  const confirmed = findings.filter((finding) => finding.verdict === "confirmed_failure");
  const suspected = findings.filter((finding) => finding.verdict === "suspected_failure");
  const inconclusive = findings.filter((finding) => finding.verdict === "inconclusive");
  const failures = confirmed.length + suspected.length;
  const notTestedCount = PHASE1_CRITERIA.length - criteriaTested(coverage);

  let state: AuditState;
  let message: string;
  if (testFailure) {
    state = "test_failure";
    message = `The audit couldn't run: ${testFailure.detail}`;
  } else if (parts.empty) {
    state = "no_results";
    message = NOTHING_TO_AUDIT;
  } else if (failures === 0) {
    state = "no_failures";
    message = `No failures found. This is not a pass: ${inconclusive.length} checks were inconclusive and ${notTestedCount} criteria were not tested.`;
  } else {
    state = "failures_found";
    message = `${failures} failures found: ${confirmed.length} confirmed and ${suspected.length} suspected.`;
  }
  return {
    state,
    message,
    standingLine: STANDING_LINE,
    runId,
    flow: { flowId, scenario: "initial-state", status: testFailure ? "test_failure" : "completed" },
    stepId,
    findings,
    confirmed,
    suspected,
    inconclusive,
    coverage,
    notTested,
    testFailures: testFailure ? [testFailure] : [],
  };
}
