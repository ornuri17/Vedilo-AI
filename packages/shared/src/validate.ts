// Enforcement of the verdict and evidence schema, in code rather than prompts (docs/poc-spec.md,
// "Enforced in code, not prompts"). Everything that produces or consumes findings goes through here.

import { z } from "zod";
import { ruleDefinesVerdict, type RuleLookup } from "./rule.ts";
import { CAP_LIFTING_STRENGTH, EVIDENCE_STRENGTHS, getPhase1Criterion, isPhase1Criterion, meetsStrength } from "./scope.ts";
import {
  COVERAGE_REASON_CODES,
  EVIDENCE_KINDS,
  SEVERITIES,
  TEST_FAILURE_REASONS,
  VERDICTS,
  isFailureVerdict,
  type CoverageEntry,
  type EvidenceRef,
  type Finding,
  type TestFailure,
} from "./types.ts";

export type IssueCode =
  | "SCHEMA"
  | "NO_EVIDENCE"
  | "UNKNOWN_RULE"
  | "UNKNOWN_RULE_VERSION"
  | "CONFIRMED_BELOW_MIN_STRENGTH"
  | "CONFIRMED_ABOVE_PHASE1_CAP"
  | "VERDICT_NOT_DEFINED_BY_RULE"
  | "WCAG_OUT_OF_SCOPE"
  | "WCAG_NOT_IN_RULE"
  | "LIMITATIONS_NOT_COPIED"
  | "AT_VERIFIED_WITHOUT_SPEECH"
  | "CONFIDENCE_RANGE"
  | "UNNAMED_ELEMENT_WITHOUT_TEXT"
  | "COVERAGE_FINDINGS_MISMATCH"
  | "DUPLICATE_FINDING_ID"
  | "RUN_ID_MISMATCH"
  | "COVERAGE_UNKNOWN_FINDING"
  | "COVERAGE_OUTCOME_MISMATCH"
  | "COVERAGE_REASON_MISMATCH";

export interface ValidationIssue {
  code: IssueCode;
  path: string;
  message: string;
}

export type Validation<T> = { ok: true; value: T } | { ok: false; issues: ValidationIssue[] };

declare const validFindingBrand: unique symbol;
/** A finding that passed validateFinding. Consumers that must only see valid findings take this type. */
export type ValidFinding = Finding & { readonly [validFindingBrand]: true };

const nonEmptyString = z.string().refine((value) => value.trim().length > 0, "must not be empty");

/**
 * A page of a site: its same-origin path, with no query or fragment (decision 0043). The path is
 * scrubbed before it gets here (capture's pageIdFor); this checks only its shape.
 */
export const pageIdSchema = z.string().regex(/^\/[^?#\s]*$/, "must be a path that starts with / and has no query, fragment or space");

/** A list of page ids with at least one page and no page twice. */
export const pageListSchema = z
  .array(pageIdSchema)
  .min(1, "must list at least one page")
  .superRefine((pages, context) => {
    const seen = new Set<string>();
    pages.forEach((page, index) => {
      if (seen.has(page)) context.addIssue({ code: "custom", path: [index], message: `lists ${page} twice` });
      seen.add(page);
    });
  });

export const evidenceRefSchema = z.strictObject({
  kind: z.enum(EVIDENCE_KINDS),
  ref: nonEmptyString,
});

export const findingSchema = z.strictObject({
  id: nonEmptyString,
  runId: nonEmptyString,
  flowId: nonEmptyString,
  stepId: nonEmptyString,
  rule: z.strictObject({ id: nonEmptyString, version: z.number().int().positive() }),
  wcag: z.array(nonEmptyString).min(1),
  verdict: z.enum(["confirmed_failure", "suspected_failure", "inconclusive"]),
  evidenceStrength: z.enum(EVIDENCE_STRENGTHS),
  ruleApplicationConfidence: z.number(),
  element: z
    .strictObject({
      role: nonEmptyString,
      name: z.string(), // empty when the element has no accessible name, which can be the defect itself
      semanticKey: nonEmptyString,
      treePath: nonEmptyString,
      text: z.string().optional(),
    })
    .optional(),
  expected: nonEmptyString,
  observed: nonEmptyString,
  evidence: z.array(evidenceRefSchema),
  assumptions: z.array(z.string()),
  limitations: z.array(z.string()),
  severity: z.enum(SEVERITIES),
  suggestedFix: z.string().optional(),
  pages: pageListSchema.optional(),
});

export const testFailureSchema = z.strictObject({
  runId: nonEmptyString,
  flowId: nonEmptyString,
  stepId: nonEmptyString,
  reason: z.enum(TEST_FAILURE_REASONS),
  detail: nonEmptyString,
  evidence: z.array(evidenceRefSchema),
});

export const coverageEntrySchema = z.strictObject({
  wcag: nonEmptyString,
  ruleId: nonEmptyString,
  scenario: nonEmptyString,
  outcome: z.enum([...VERDICTS, "not_tested"]),
  findingIds: z.array(nonEmptyString),
  reason: nonEmptyString.optional(),
  reasonCode: z.enum(COVERAGE_REASON_CODES).optional(),
  state: nonEmptyString.optional(),
});

// The schemas must describe exactly the contract types; this fails to compile if they drift apart.
type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const schemasMatchTypes: [
  Equals<z.infer<typeof evidenceRefSchema>, EvidenceRef>,
  Equals<z.infer<typeof findingSchema>, Finding>,
  Equals<z.infer<typeof testFailureSchema>, TestFailure>,
  Equals<z.infer<typeof coverageEntrySchema>, CoverageEntry>,
] = [true, true, true, true];
void schemasMatchTypes;

function schemaIssues(error: z.ZodError, prefix = ""): ValidationIssue[] {
  return error.issues.map((issue) => ({
    code: "SCHEMA",
    path: joinPath(prefix, issue.path.map(String).join(".")),
    message: issue.message,
  }));
}

function joinPath(prefix: string, path: string): string {
  if (!prefix) return path;
  return path ? `${prefix}.${path}` : prefix;
}

/**
 * Validates a finding against the schema and the rule it cites. Rejects, among other things, a
 * confirmed_failure whose evidence is weaker than the rule's minEvidenceStrength or above the
 * criterion's phase 1 cap, a finding with no evidence, and a rule version that doesn't exist.
 */
export function validateFinding(input: unknown, rules: RuleLookup): Validation<ValidFinding> {
  const parsed = findingSchema.safeParse(input);
  if (!parsed.success) return { ok: false, issues: schemaIssues(parsed.error) };
  const finding = parsed.data;
  const issues: ValidationIssue[] = [];
  const add = (code: IssueCode, path: string, message: string) => issues.push({ code, path, message });

  if (finding.evidence.length === 0) {
    add("NO_EVIDENCE", "evidence", "a finding must reference at least one EvidenceRef");
  }
  if (!Number.isFinite(finding.ruleApplicationConfidence) || finding.ruleApplicationConfidence < 0 || finding.ruleApplicationConfidence > 1) {
    add("CONFIDENCE_RANGE", "ruleApplicationConfidence", "must be between 0 and 1");
  }
  if (finding.element && finding.element.name.trim() === "" && finding.element.text === undefined) {
    add("UNNAMED_ELEMENT_WITHOUT_TEXT", "element.text", "an element with no accessible name must record its text content (empty if it has none)");
  }
  if (finding.evidenceStrength === "at_verified" && !finding.evidence.some((ref) => ref.kind === "speech")) {
    add("AT_VERIFIED_WITHOUT_SPEECH", "evidenceStrength", "at_verified evidence needs a speech evidence ref");
  }
  for (const [index, criterion] of finding.wcag.entries()) {
    if (!isPhase1Criterion(criterion)) {
      add("WCAG_OUT_OF_SCOPE", `wcag.${index}`, `${criterion} is not a phase 1 criterion`);
    }
  }

  const rule = rules.get(finding.rule.id, finding.rule.version);
  if (!rule) {
    const code = rules.has(finding.rule.id) ? "UNKNOWN_RULE_VERSION" : "UNKNOWN_RULE";
    add(code, "rule", `rule ${finding.rule.id} v${finding.rule.version} does not exist`);
    return { ok: false, issues };
  }

  for (const [index, criterion] of finding.wcag.entries()) {
    if (!rule.wcag.includes(criterion)) {
      add("WCAG_NOT_IN_RULE", `wcag.${index}`, `${rule.id} v${rule.version} does not cover ${criterion}`);
    }
  }
  const missingLimitations = rule.limitations.filter((limitation) => !finding.limitations.includes(limitation));
  if (missingLimitations.length > 0) {
    add("LIMITATIONS_NOT_COPIED", "limitations", `missing the rule's limitations: ${missingLimitations.join("; ")}`);
  }
  if (isFailureVerdict(finding.verdict) && !ruleDefinesVerdict(rule, finding.verdict)) {
    add("VERDICT_NOT_DEFINED_BY_RULE", "verdict", `${rule.id} v${rule.version} defines no required evidence for ${finding.verdict}`);
  }
  if (finding.verdict === "confirmed_failure") {
    if (!meetsStrength(finding.evidenceStrength, rule.minEvidenceStrength)) {
      add(
        "CONFIRMED_BELOW_MIN_STRENGTH",
        "evidenceStrength",
        `${finding.evidenceStrength} is weaker than the rule's minEvidenceStrength ${rule.minEvidenceStrength}`,
      );
    }
    for (const [index, criterion] of finding.wcag.entries()) {
      const scope = getPhase1Criterion(criterion);
      if (scope?.cap === "suspected_failure" && !meetsStrength(finding.evidenceStrength, CAP_LIFTING_STRENGTH)) {
        add(
          "CONFIRMED_ABOVE_PHASE1_CAP",
          `wcag.${index}`,
          `${criterion} is capped at suspected_failure for ${finding.evidenceStrength} evidence; confirmed needs ${CAP_LIFTING_STRENGTH} or stronger`,
        );
      }
    }
  }

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, value: finding as ValidFinding };
}

export function validateTestFailure(input: unknown): Validation<TestFailure> {
  const parsed = testFailureSchema.safeParse(input);
  if (!parsed.success) return { ok: false, issues: schemaIssues(parsed.error) };
  return { ok: true, value: parsed.data };
}

export function validateCoverageEntry(input: unknown, rules: RuleLookup): Validation<CoverageEntry> {
  const parsed = coverageEntrySchema.safeParse(input);
  if (!parsed.success) return { ok: false, issues: schemaIssues(parsed.error) };
  const entry = parsed.data;
  const issues: ValidationIssue[] = [];
  if (!isPhase1Criterion(entry.wcag)) {
    issues.push({ code: "WCAG_OUT_OF_SCOPE", path: "wcag", message: `${entry.wcag} is not a phase 1 criterion` });
  }
  if (!rules.has(entry.ruleId)) {
    issues.push({ code: "UNKNOWN_RULE", path: "ruleId", message: `rule ${entry.ruleId} does not exist` });
  }
  const needsFindings = isFailureVerdict(entry.outcome);
  const forbidsFindings = entry.outcome === "pass" || entry.outcome === "not_tested";
  if (needsFindings && entry.findingIds.length === 0) {
    issues.push({ code: "COVERAGE_FINDINGS_MISMATCH", path: "findingIds", message: `a ${entry.outcome} outcome must list its findings` });
  }
  if (forbidsFindings && entry.findingIds.length > 0) {
    issues.push({ code: "COVERAGE_FINDINGS_MISMATCH", path: "findingIds", message: `a ${entry.outcome} outcome cannot list findings` });
  }
  if (entry.reason !== undefined && entry.outcome !== "not_tested") {
    issues.push({ code: "COVERAGE_REASON_MISMATCH", path: "reason", message: `only a not_tested outcome gives a reason, not ${entry.outcome}` });
  }
  if (entry.reasonCode !== undefined && entry.outcome !== "not_tested") {
    issues.push({ code: "COVERAGE_REASON_MISMATCH", path: "reasonCode", message: `only a not_tested outcome gives a reason code, not ${entry.outcome}` });
  }
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, value: entry };
}

export interface ItemIssue extends ValidationIssue {
  /** Which item the issue belongs to, such as "findings[3]". */
  item: string;
}

export interface RunOutputInput {
  findings: unknown[];
  testFailures: unknown[];
  coverage: unknown[];
}

export interface RunOutputReport {
  ok: boolean;
  /** Only the items that passed every check. */
  findings: ValidFinding[];
  testFailures: TestFailure[];
  coverage: CoverageEntry[];
  issues: ItemIssue[];
}

const VERDICT_STRENGTH: Record<Finding["verdict"], number> = { inconclusive: 0, suspected_failure: 1, confirmed_failure: 2 };

/**
 * Validates one run's output: each item on its own, then the links between them (unique finding
 * ids, one runId, coverage entries that reference real findings with a matching outcome). Invalid
 * items are left out of the report's lists and described in `issues`.
 */
export function validateRunOutput(input: RunOutputInput, rules: RuleLookup, expectedRunId?: string): RunOutputReport {
  const issues: ItemIssue[] = [];
  const addAll = (item: string, list: ValidationIssue[]) => issues.push(...list.map((issue) => ({ ...issue, item })));

  const findings: ValidFinding[] = [];
  const seenIds = new Set<string>();
  const submittedIds = new Set<string>();
  let runId = expectedRunId;
  const checkRunId = (item: string, value: string): boolean => {
    runId ??= value;
    if (value === runId) return true;
    addAll(item, [{ code: "RUN_ID_MISMATCH", path: "runId", message: `runId ${value} differs from ${runId}` }]);
    return false;
  };

  input.findings.forEach((raw, index) => {
    const item = `findings[${index}]`;
    const result = validateFinding(raw, rules);
    if (!result.ok) {
      addAll(item, result.issues);
      const id = (raw as { id?: unknown } | null)?.id;
      if (typeof id === "string") submittedIds.add(id);
      return;
    }
    submittedIds.add(result.value.id);
    if (seenIds.has(result.value.id)) {
      addAll(item, [{ code: "DUPLICATE_FINDING_ID", path: "id", message: `finding id ${result.value.id} is used twice` }]);
      return;
    }
    seenIds.add(result.value.id);
    if (checkRunId(item, result.value.runId)) findings.push(result.value);
  });

  const testFailures: TestFailure[] = [];
  input.testFailures.forEach((raw, index) => {
    const item = `testFailures[${index}]`;
    const result = validateTestFailure(raw);
    if (!result.ok) return addAll(item, result.issues);
    if (checkRunId(item, result.value.runId)) testFailures.push(result.value);
  });

  const findingsById = new Map(findings.map((finding) => [finding.id, finding]));
  const coverage: CoverageEntry[] = [];
  input.coverage.forEach((raw, index) => {
    const item = `coverage[${index}]`;
    const result = validateCoverageEntry(raw, rules);
    if (!result.ok) return addAll(item, result.issues);
    const entry = result.value;
    const entryIssues: ValidationIssue[] = [];
    const listed: Finding[] = [];
    for (const id of entry.findingIds) {
      const finding = findingsById.get(id);
      if (finding) {
        listed.push(finding);
      } else if (!submittedIds.has(id)) {
        entryIssues.push({ code: "COVERAGE_UNKNOWN_FINDING", path: "findingIds", message: `finding ${id} is not in this run` });
      }
    }
    for (const finding of listed) {
      if (finding.rule.id !== entry.ruleId || !finding.wcag.includes(entry.wcag)) {
        entryIssues.push({
          code: "COVERAGE_OUTCOME_MISMATCH",
          path: "findingIds",
          message: `finding ${finding.id} is not a ${entry.ruleId} finding for ${entry.wcag}`,
        });
      }
    }
    if (isFailureVerdict(entry.outcome) && listed.length > 0) {
      const strongest = listed.reduce((best, finding) =>
        VERDICT_STRENGTH[finding.verdict] > VERDICT_STRENGTH[best.verdict] ? finding : best,
      );
      if (strongest.verdict !== entry.outcome) {
        entryIssues.push({
          code: "COVERAGE_OUTCOME_MISMATCH",
          path: "outcome",
          message: `outcome ${entry.outcome} differs from the strongest listed finding verdict ${strongest.verdict}`,
        });
      }
    }
    if (entryIssues.length > 0) return addAll(item, entryIssues);
    coverage.push(entry);
  });

  return { ok: issues.length === 0, findings, testFailures, coverage, issues };
}
