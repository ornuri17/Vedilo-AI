// Builds the report from a run. Deterministic: the same inputs give the same bytes. The builder
// copies what the run recorded and never adds a verdict, a fix or a judgment of its own.

import { PHASE1_CRITERIA, getPhase1Criterion, type EvidenceRef, type Finding } from "@vedilo/shared";
import { buildLedger, ledgerClause, ledgerTested, type LedgerInput, type RunStops } from "./ledger.ts";
import type { FixtureInput, RunInput } from "./read.ts";
import { REPORT_FORMAT, STANDING_LINE, reportSchema, type Report, type ReportFinding } from "./schema.ts";
import { scrubReport } from "./scrub.ts";

type ReportEvidence = ReportFinding["evidence"][number];

export const SEVERITY_RANK = { critical: 0, serious: 1, moderate: 2, minor: 3 } as const;

/** Compares criterion ids such as "2.4.11" and "2.4.3" part by part, as numbers. */
export function compareCriterion(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0 || Number.isNaN(diff)) return Number.isNaN(diff) ? a.localeCompare(b) : diff;
  }
  return 0;
}

/** A criterion id with its phase 1 title and level, or nulls when it isn't a phase 1 criterion. */
export function reportCriterion(id: string) {
  const known = getPhase1Criterion(id);
  return { id, title: known?.title ?? null, level: known?.level ?? null };
}

/** Each evidence reference, marked found or not by `exists`. */
export function resolveEvidence(exists: (ref: string) => boolean, refs: EvidenceRef[]): ReportEvidence[] {
  return refs.map((ref) =>
    exists(ref.ref)
      ? { found: true as const, kind: ref.kind, ref: ref.ref }
      : { found: false as const, kind: ref.kind, ref: ref.ref, note: `Evidence file not found: ${ref.ref}` },
  );
}

function titleOf(finding: Finding): string {
  const what = finding.wcag.map((id) => getPhase1Criterion(id)?.title ?? id).join(" and ");
  if (!finding.element) return what;
  const name = finding.element.name || finding.element.text || "(no name)";
  return `${what}: ${finding.element.role} "${name}"`;
}

function toReportFinding(fixture: FixtureInput, finding: Finding): ReportFinding {
  const { id, ...fields } = reportFindingFields(finding, resolveEvidence(fixture.evidenceExists, finding.evidence));
  return { id, fixture: fixture.fixture, ...fields };
}

/** A finding's report fields, all but where it was found, with its evidence as the caller resolved it. */
export function reportFindingFields(finding: Finding, evidence: ReportEvidence[]): Omit<ReportFinding, "fixture"> {
  return {
    id: finding.id,
    title: titleOf(finding),
    verdict: finding.verdict,
    evidenceStrength: finding.evidenceStrength,
    criteria: finding.wcag.map(reportCriterion),
    rule: finding.rule,
    severity: finding.severity,
    confidence: finding.ruleApplicationConfidence,
    flowId: finding.flowId,
    stepId: finding.stepId,
    ...(finding.element ? { element: { role: finding.element.role, name: finding.element.name, treePath: finding.element.treePath, ...(finding.element.text !== undefined ? { text: finding.element.text } : {}) } } : {}),
    expected: finding.expected,
    observed: finding.observed,
    evidence,
    assumptions: finding.assumptions,
    limitations: finding.limitations,
    // Copied only when the finding has one. Deterministic checks don't write fixes, and neither do we.
    ...(finding.suggestedFix !== undefined ? { suggestedFix: finding.suggestedFix } : {}),
  };
}

function compareFindings(a: ReportFinding, b: ReportFinding): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    compareCriterion(a.criteria[0]?.id ?? "", b.criteria[0]?.id ?? "") ||
    a.fixture.localeCompare(b.fixture) ||
    a.flowId.localeCompare(b.flowId) ||
    a.stepId.localeCompare(b.stepId) ||
    a.id.localeCompare(b.id)
  );
}

function durationOf(run: RunInput): number | undefined {
  const meta = run.meta;
  if (!meta) return undefined;
  if (meta.durationMs !== undefined) return meta.durationMs;
  if (meta.startedAt && meta.finishedAt) {
    const span = Date.parse(meta.finishedAt) - Date.parse(meta.startedAt);
    if (Number.isFinite(span) && span >= 0) return span;
  }
  return undefined;
}

export interface BuildOptions {
  /** The criteria list's statuses. With it the report carries the criteria ledger; without it, none (as before the ledger). */
  ledger?: LedgerInput;
}

export function buildReport(run: RunInput, options: BuildOptions = {}): Report {
  const warnings = [...run.warnings];
  if (run.meta?.runId && run.meta.runId !== run.runId) {
    warnings.push(`run-meta.json is for run ${run.meta.runId}, not ${run.runId}; its values are used anyway`);
  }

  const failures: ReportFinding[] = [];
  const inconclusive: ReportFinding[] = [];
  const testFailures: Report["testFailures"] = [];
  const flows: Report["run"]["flows"] = [];
  const plans: Report["run"]["plans"] = [];
  const deviations: Report["run"]["deviations"] = [];
  const rows = new Map<string, Report["coverage"][number]>();

  for (const fixture of run.fixtures) {
    for (const finding of fixture.findings) {
      if (finding.evidence.length === 0) {
        warnings.push(`${fixture.fixture}: finding ${finding.id} left out: a finding needs at least one evidence reference`);
        continue;
      }
      (finding.verdict === "inconclusive" ? inconclusive : failures).push(toReportFinding(fixture, finding));
    }
    for (const failure of fixture.testFailures) {
      testFailures.push({ fixture: fixture.fixture, flowId: failure.flowId, stepId: failure.stepId, reason: failure.reason, detail: failure.detail, evidence: resolveEvidence(fixture.evidenceExists, failure.evidence) });
    }
    for (const flow of fixture.flows) flows.push({ fixture: fixture.fixture, ...flow });
    for (const deviation of fixture.deviations) deviations.push({ fixture: fixture.fixture, ...deviation });

    if (fixture.plan) {
      const { plan, approval, planHash } = fixture.plan;
      plans.push({
        fixture: fixture.fixture,
        plan: {
          status: "recorded",
          value: {
            planId: plan.planId,
            source: plan.source,
            targetUrl: plan.target.url,
            classification: plan.target.classification,
            planHash: planHash.slice(0, 12),
            approval: approval ? { kind: approval.kind, approvedBy: approval.approvedBy, approvedAt: approval.approvedAt } : null,
            flows: plan.flows.map((flow) => ({ id: flow.id, scenario: flow.scenario, steps: flow.steps.length })),
          },
        },
      });
    } else {
      plans.push({ fixture: fixture.fixture, plan: { status: "not_recorded" } });
    }

    for (const entry of fixture.coverage) {
      const key = `${entry.wcag}\u0000${entry.ruleId}`;
      let row = rows.get(key);
      if (!row) {
        row = { criterion: reportCriterion(entry.wcag), ruleId: entry.ruleId, outcomes: { pass: 0, confirmed_failure: 0, suspected_failure: 0, inconclusive: 0, not_tested: 0 }, notTested: true, findingIds: [] };
        rows.set(key, row);
      }
      row.outcomes[entry.outcome] += 1;
      if (entry.outcome !== "not_tested") row.notTested = false;
      for (const id of entry.findingIds) if (!row.findingIds.includes(id)) row.findingIds.push(id);
      // Added only when a reason was given, so a report from a run that gives none is byte for byte the same.
      if (entry.reason !== undefined && !row.reasons?.includes(entry.reason)) row.reasons = [...(row.reasons ?? []), entry.reason];
    }
  }

  // A criterion no rule touched still gets a row, so the table shows what wasn't looked at.
  const testedCriteria = new Set<string>();
  for (const row of rows.values()) if (!row.notTested) testedCriteria.add(row.criterion.id);
  const touched = new Set([...rows.values()].map((row) => row.criterion.id));
  for (const phase1 of PHASE1_CRITERIA) {
    if (!touched.has(phase1.id)) {
      rows.set(`${phase1.id}\u0000`, { criterion: reportCriterion(phase1.id), ruleId: null, outcomes: { pass: 0, confirmed_failure: 0, suspected_failure: 0, inconclusive: 0, not_tested: 0 }, notTested: true, findingIds: [] });
    }
  }
  // Frames (decision 0051): listed when any snapshot of the run listed one, so a frame that wasn't
  // read is never left out, and a run on pages without frames gives the same bytes as before.
  let frames: Report["frames"];
  if (run.fixtures.some((fixture) => fixture.frames.length > 0)) {
    const read = new Set<string>();
    const notJudged = new Map<string, NonNullable<Report["frames"]>["notJudged"][number]>();
    for (const fixture of run.fixtures) {
      for (const frame of fixture.frames) {
        if (frame.read) read.add(`${fixture.fixture}\u0000${frame.url}`);
        else notJudged.set(`${fixture.fixture}\u0000${frame.url}\u0000${frame.reason}`, { fixture: fixture.fixture, url: frame.url, reason: frame.reason ?? "read-failed" });
      }
    }
    const sorted = [...notJudged.values()].sort((a, b) => a.fixture.localeCompare(b.fixture) || a.url.localeCompare(b.url) || a.reason.localeCompare(b.reason));
    frames = { read: read.size, notJudged: sorted };
  }

  const coverage = [...rows.values()].sort((a, b) => compareCriterion(a.criterion.id, b.criterion.id) || (a.ruleId ?? "").localeCompare(b.ruleId ?? ""));

  failures.sort(compareFindings);
  inconclusive.sort(compareFindings);
  testFailures.sort((a, b) => a.fixture.localeCompare(b.fixture) || a.flowId.localeCompare(b.flowId) || a.stepId.localeCompare(b.stepId));

  const count = (status: "completed" | "parked" | "test_failure") => flows.filter((flow) => flow.status === status).length;
  const confirmed = failures.filter((finding) => finding.verdict === "confirmed_failure").length;
  const suspected = failures.length - confirmed;
  const nothingRan = flows.length === 0 && failures.length === 0 && inconclusive.length === 0 && coverage.every((row) => row.ruleId === null);

  const stops: RunStops = { flowsTotal: flows.length, failures: testFailures.map((failure) => ({ flow: `${failure.fixture}\u0000${failure.flowId}`, reason: failure.reason })) };
  const ledger = options.ledger ? buildLedger(options.ledger, run.fixtures.flatMap((fixture) => fixture.coverage), run.meta?.environment, stops) : undefined;
  // One base for "not tested" (decision 234-one-not-tested-count): with a ledger, its 55; without one, the phase 1 criteria as before.
  const criteriaTested = ledger ? ledgerTested(ledger) : PHASE1_CRITERIA.filter((c) => testedCriteria.has(c.id)).length;
  const criteriaNotTested = ledger ? ledger.counts["not tested in this run"] : PHASE1_CRITERIA.length - criteriaTested;
  const state = nothingRan ? "no_results" : failures.length === 0 ? "no_failures" : "failures_found";
  const stateMessage =
    state === "no_results"
      ? "This run produced no results. See test failures below."
      : state === "no_failures"
        ? `No failures found. This is not a pass: ${inconclusive.length} checks were inconclusive${ledger ? `; ${ledgerClause(ledger)}` : ` and ${criteriaNotTested} criteria were not tested`}.`
        : `${failures.length} failures found: ${confirmed} confirmed and ${suspected} suspected.`;
  const unjudged = frames?.notJudged.length ?? 0;
  const framesClause = unjudged === 0 ? "" : ` ${unjudged === 1 ? "1 frame was" : `${unjudged} frames were`} not judged.`;

  const duration = durationOf(run);
  const report: Report = {
    format: REPORT_FORMAT,
    runId: run.runId,
    standingLine: STANDING_LINE,
    state,
    stateMessage: `${stateMessage}${framesClause}`,
    summary: {
      confirmed,
      suspected,
      inconclusive: inconclusive.length,
      testFailures: testFailures.length,
      flowsCompleted: count("completed"),
      flowsParked: count("parked"),
      flowsTestFailure: count("test_failure"),
      flowsTotal: flows.length,
      criteriaTested,
      criteriaNotTested,
      cost: run.meta?.cost ? { status: "recorded", value: run.meta.cost } : { status: "not_recorded" },
      durationMs: duration !== undefined ? { status: "recorded", value: duration } : { status: "not_recorded" },
    },
    findings: failures,
    inconclusive,
    testFailures,
    coverage,
    run: {
      plans,
      flows,
      deviations,
      escalations: "none in this milestone",
      environment: run.meta?.environment ? { status: "recorded", value: run.meta.environment } : { status: "not_recorded" },
    },
    warnings,
    ...(frames ? { frames } : {}),
    ...(ledger ? { ledger } : {}),
  };

  // Scrub last, then validate the scrubbed copy: what is checked is what is written.
  return reportSchema.parse(scrubReport(report));
}
