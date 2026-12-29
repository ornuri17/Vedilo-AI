// The verdict and evidence contract from docs/poc-spec.md ("Verdict and evidence schema").
// Judgment, reporting and the benchmark all speak these types; validate.ts enforces their rules.

export type Verdict =
  | "pass"
  | "confirmed_failure"
  | "suspected_failure"
  | "inconclusive";

export type EvidenceStrength = // weakest to strongest
  | "dom"
  | "browser_interaction"
  | "human_reproduced"
  | "at_verified";

export interface EvidenceRef {
  kind: "tree_diff" | "screenshot" | "computed_style" | "reading_stream" | "trace_step" | "speech";
  ref: string; // storage key of the scrubbed artifact
}

export interface Finding {
  id: string;
  runId: string;
  flowId: string;
  stepId: string;
  rule: { id: string; version: number };
  wcag: string[];
  verdict: Exclude<Verdict, "pass">;
  evidenceStrength: EvidenceStrength;
  ruleApplicationConfidence: number; // 0..1, how sure the rule applies here
  element?: {
    role: string;
    name: string;
    semanticKey: string;
    treePath: string;
    text?: string; // the element's text content; required when name is empty, so an unnamed element stays identifiable
  };
  expected: string;
  observed: string;
  evidence: EvidenceRef[];
  assumptions: string[]; // what the verdict relies on
  limitations: string[]; // copied from the rule
  severity: "critical" | "serious" | "moderate" | "minor";
  suggestedFix?: string;
  /**
   * The pages of a site run the finding was seen on, as page ids (site.ts): one finding per template,
   * rule, criterion and component lists every page it folds (decision 0043). Absent on a one-page
   * run, so older files read unchanged. Never empty, and no page twice.
   */
  pages?: string[];
}

export interface TestFailure {
  // never counted as a product finding
  runId: string;
  flowId: string;
  stepId: string;
  reason:
    | "captcha"
    | "sso"
    | "ambiguous_target"
    | "target_not_found"
    | "budget_exceeded"
    | "blocked_risk_class"
    | "site_changed"
    | "environment_error";
  detail: string;
  evidence: EvidenceRef[];
}

export interface CoverageEntry {
  wcag: string;
  ruleId: string;
  scenario: string; // flow and step
  outcome: Verdict | "not_tested";
  findingIds: string[];
  /** Why the rule wasn't tested, in plain words. Only on not_tested entries, and optional, so older files still read. */
  reason?: string;
  /** Why the rule wasn't tested, as a code a report can count. Only on not_tested entries, and optional. */
  reasonCode?: CoverageReasonCode;
  /** The id of the run state the entry was tested in (states.ts). Absent when the run set none, so older files still read. */
  state?: string;
}

/** needs_person: the check needs a person's judgment, so the run left it to one. */
export const COVERAGE_REASON_CODES = ["needs_person"] as const;
export type CoverageReasonCode = (typeof COVERAGE_REASON_CODES)[number];

export type Severity = Finding["severity"];
export type FailureVerdict = "confirmed_failure" | "suspected_failure";
export type TestFailureReason = TestFailure["reason"];
export type EvidenceKind = EvidenceRef["kind"];

export const VERDICTS = ["pass", "confirmed_failure", "suspected_failure", "inconclusive"] as const satisfies readonly Verdict[];
export const FAILURE_VERDICTS = ["confirmed_failure", "suspected_failure"] as const satisfies readonly FailureVerdict[];
export const SEVERITIES = ["critical", "serious", "moderate", "minor"] as const satisfies readonly Severity[];
export const EVIDENCE_KINDS = [
  "tree_diff",
  "screenshot",
  "computed_style",
  "reading_stream",
  "trace_step",
  "speech",
] as const satisfies readonly EvidenceKind[];
export const TEST_FAILURE_REASONS = [
  "captcha",
  "sso",
  "ambiguous_target",
  "target_not_found",
  "budget_exceeded",
  "blocked_risk_class",
  "site_changed",
  "environment_error",
] as const satisfies readonly TestFailureReason[];

export function isFailureVerdict(verdict: string): verdict is FailureVerdict {
  return verdict === "confirmed_failure" || verdict === "suspected_failure";
}
