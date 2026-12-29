// What one audit call returns. Findings come from judge unchanged; what wasn't run is listed with
// its reason and as not_tested coverage, never as a pass.

import { relative, isAbsolute } from "node:path";
import { buildLedger, ledgerClause, scrubReportText, STANDING_LINE, type LedgerCounts, type LedgerEnvironment, type LedgerInput, type TestedIn } from "@ally-ai/reporting";
import { PHASE1_CRITERIA, type CoverageEntry, type ObservedScenario, type TestFailure, type ValidFinding } from "@ally-ai/shared";
import { knowledge } from "./knowledge.ts";
import { restoreNote, type ProbeReport } from "./probes.ts";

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
  flow: { flowId: string; scenario: ObservedScenario; status: "completed" | "test_failure" };
  stepId: string;
  findings: ValidFinding[];
  confirmed: ValidFinding[];
  suspected: ValidFinding[];
  inconclusive: ValidFinding[];
  /** Coverage from judge, then one not_tested entry per criterion of each rule not run. */
  coverage: CoverageEntry[];
  notTested: NotTested[];
  /**
   * The criteria ledger's counts for this call: how many of the list's criteria (total) are settled,
   * flagged only, need a person, are not built yet or weren't tested in this call. None is a pass.
   * `testedIn` holds, for each criterion this call tested, the states it was tested in, as the
   * report's ledger has them ("tested on desktop only", or the states by name). A criterion not
   * tested has no entry.
   */
  ledger: { criteriaVersion: number; total: number; counts: LedgerCounts; testedIn: Record<string, TestedIn> };
  testFailures: TestFailure[];
  /** What the opt-in probes ran and whether the page was put back; undefined when no probe ran. */
  probes?: ProbeReport;
  /** The report.html this call was added to, or undefined when the session writes no report. */
  reportPath: string | undefined;
  /** Throws when the call found a confirmed failure: one line per finding, then the report path. Suspected and inconclusive results never throw. */
  assertNoConfirmed(): void;
}

export const NOTHING_TO_AUDIT = "Nothing to audit: the page has no content yet. Wait for the page before calling audit.";

export interface ResultParts {
  runId: string;
  flowId: string;
  stepId: string;
  /** initial-state for a view audit (the default), team-step for auditStep. */
  scenario?: ObservedScenario;
  findings: ValidFinding[];
  coverage: CoverageEntry[];
  notTested: NotTested[];
  testFailure?: TestFailure;
  /** The page had nothing to judge. */
  empty?: boolean;
  probes?: ProbeReport;
  /** The criteria list's statuses; the repo's own kb/criteria (knowledge().criteria) unless a test passes its own. */
  criteria?: LedgerInput;
  /** The page's environment: what a coverage entry without a state was tested in. */
  environment?: LedgerEnvironment;
}

/** Criteria with a coverage entry that isn't not_tested. */
function criteriaTested(coverage: CoverageEntry[]): number {
  const tested = new Set(coverage.filter((entry) => entry.outcome !== "not_tested").map((entry) => entry.wcag));
  return PHASE1_CRITERIA.filter((criterion) => tested.has(criterion.id)).length;
}

export function buildResult(parts: ResultParts): AuditResult {
  const { runId, flowId, stepId, findings, notTested, testFailure, scenario = "initial-state" } = parts;
  const notTestedCoverage: CoverageEntry[] = notTested.flatMap(({ ruleId, criteria, reason }) =>
    criteria.map((wcag) => ({ wcag, ruleId, scenario, outcome: "not_tested" as const, findingIds: [], reason })),
  );
  const coverage = [...parts.coverage, ...notTestedCoverage];
  const confirmed = findings.filter((finding) => finding.verdict === "confirmed_failure");
  const suspected = findings.filter((finding) => finding.verdict === "suspected_failure");
  const inconclusive = findings.filter((finding) => finding.verdict === "inconclusive");
  const failures = confirmed.length + suspected.length;
  const notTestedCount = PHASE1_CRITERIA.length - criteriaTested(coverage);
  const { criteriaVersion, total, counts, rows } = buildLedger(parts.criteria ?? knowledge().criteria, coverage, parts.environment);
  const testedIn = Object.fromEntries(rows.flatMap((row) => (row.testedIn ? [[row.id, row.testedIn]] : [])));
  const ledger = { criteriaVersion, total, counts, testedIn };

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
    message = `No failures found. This is not a pass: ${inconclusive.length} checks were inconclusive and ${notTestedCount} criteria were not tested; ${ledgerClause(ledger)}.`;
  } else {
    state = "failures_found";
    message = `${failures} failures found: ${confirmed.length} confirmed and ${suspected.length} suspected.`;
  }
  message += restoreNote(parts.probes);
  const result: AuditResult = {
    state,
    message,
    standingLine: STANDING_LINE,
    runId,
    flow: { flowId, scenario, status: testFailure ? "test_failure" : "completed" },
    stepId,
    findings,
    confirmed,
    suspected,
    inconclusive,
    coverage,
    notTested,
    ledger,
    testFailures: testFailure ? [testFailure] : [],
    ...(parts.probes ? { probes: parts.probes } : {}),
    reportPath: undefined,
    assertNoConfirmed: () => assertNoConfirmed(result),
  };
  return result;
}

/** A path for a log line: relative when it is under the current directory. */
export function displayPath(file: string): string {
  const path = relative(process.cwd(), file);
  return path === "" || path.startsWith("..") || isAbsolute(path) ? file : path;
}

/** One line per confirmed finding: rule id and version, criteria, and the element. */
export function confirmedLines(findings: readonly ValidFinding[]): string[] {
  return findings.map((finding) => {
    const element = finding.element ? `, ${finding.element.role} at ${finding.element.treePath}` : ", the whole page";
    return `- ${finding.rule.id} v${finding.rule.version}, WCAG ${finding.wcag.join(" and ")}${element} (${finding.flowId})`;
  });
}

export const NO_REPORT = "No report was written: this session keeps its evidence in memory.";

function assertNoConfirmed(result: AuditResult): void {
  if (result.confirmed.length === 0) return;
  const count = result.confirmed.length;
  const where = result.reportPath ? `Report: ${displayPath(result.reportPath)}` : NO_REPORT;
  // Element paths hold the page's own text, and this message goes to a CI log.
  const message = [`${count} confirmed accessibility failure${count === 1 ? "" : "s"}:`, ...confirmedLines(result.confirmed), where].join("\n");
  throw new Error(scrubReportText(message));
}
