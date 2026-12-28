// The `ally-ai.report/v1` document and the `run-meta.json` sidecar it reads. The report is the
// source of truth for what a run found; the HTML rendering is built from it, never beside it.

import { z } from "zod";
import { EVIDENCE_KINDS, SEVERITIES, TEST_FAILURE_REASONS } from "@ally-ai/shared";

export const REPORT_FORMAT = "ally-ai.report/v1";
export const RUN_META_FORMAT = "ally-ai.run-meta/v1";

/** The line every report carries, so a reader never takes tree analysis for assistive-technology testing. */
export const STANDING_LINE = "Chrome accessibility-tree analysis, not verified with NVDA";

const text = z.string().refine((value) => value.trim().length > 0, "must not be empty");

// ----- run-meta.json (input) --------------------------------------------------------------

export const runMetaSchema = z.strictObject({
  format: z.literal(RUN_META_FORMAT),
  runId: text.optional(),
  startedAt: text.optional(),
  finishedAt: text.optional(),
  durationMs: z.number().nonnegative().optional(),
  cost: z
    .strictObject({
      usd: z.number().nonnegative(),
      modelCalls: z.number().int().nonnegative().optional(),
      inputTokens: z.number().int().nonnegative().optional(),
      outputTokens: z.number().int().nonnegative().optional(),
    })
    .optional(),
  environment: z
    .strictObject({
      browser: text,
      userAgent: z.string(),
      viewport: z.strictObject({ width: z.number().int().positive(), height: z.number().int().positive() }),
      locale: text,
      timezone: text,
      featureFlags: z.array(z.string()),
    })
    .optional(),
});
export type RunMeta = z.infer<typeof runMetaSchema>;

// ----- report.json (output) ---------------------------------------------------------------

/** A value the run may not have recorded. "Not recorded" is stated, never shown as zero. */
function recorded<T extends z.ZodType>(value: T) {
  return z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("recorded"), value }),
    z.strictObject({ status: z.literal("not_recorded") }),
  ]);
}

const evidenceSchema = z.discriminatedUnion("found", [
  z.strictObject({ found: z.literal(true), kind: z.enum(EVIDENCE_KINDS), ref: text }),
  z.strictObject({ found: z.literal(false), kind: z.enum(EVIDENCE_KINDS), ref: text, note: text }),
]);

const criterionSchema = z.strictObject({
  id: text,
  title: z.string().nullable(), // null: not a phase 1 criterion
  level: z.enum(["A", "AA"]).nullable(),
});

const elementSchema = z.strictObject({
  role: text,
  name: z.string(),
  treePath: text,
  text: z.string().optional(),
});

/** One finding. `observed` is the reason when the verdict is `inconclusive`. */
export const reportFindingSchema = z.strictObject({
  id: text,
  fixture: text,
  title: text,
  verdict: z.enum(["confirmed_failure", "suspected_failure", "inconclusive"]),
  evidenceStrength: z.enum(["dom", "browser_interaction", "human_reproduced", "at_verified"]),
  criteria: z.array(criterionSchema).min(1),
  rule: z.strictObject({ id: text, version: z.number().int().positive() }),
  severity: z.enum(SEVERITIES),
  confidence: z.number().min(0).max(1),
  flowId: text,
  stepId: text,
  element: elementSchema.optional(),
  expected: text,
  observed: text,
  evidence: z.array(evidenceSchema).min(1),
  assumptions: z.array(z.string()),
  limitations: z.array(z.string()),
  /** Present only when the finding carried one. Never written by the reporter. */
  suggestedFix: z.string().optional(),
});
export type ReportFinding = z.infer<typeof reportFindingSchema>;

const testFailureSchema = z.strictObject({
  fixture: text,
  flowId: text,
  stepId: text,
  reason: z.enum(TEST_FAILURE_REASONS),
  detail: text,
  evidence: z.array(evidenceSchema),
});

const outcomeCounts = z.strictObject({
  pass: z.number().int().nonnegative(),
  confirmed_failure: z.number().int().nonnegative(),
  suspected_failure: z.number().int().nonnegative(),
  inconclusive: z.number().int().nonnegative(),
  not_tested: z.number().int().nonnegative(),
});

/** One row per criterion and rule, with the outcome of every scenario that exercised it. */
const coverageRowSchema = z.strictObject({
  criterion: criterionSchema,
  /** null: no rule ran for this criterion. */
  ruleId: text.nullable(),
  outcomes: outcomeCounts,
  /** True when no scenario tested the rule for this criterion. */
  notTested: z.boolean(),
  findingIds: z.array(text),
  /** Why it wasn't tested, one per distinct reason the run gave. Absent when the run gave none. */
  reasons: z.array(text).optional(),
});

const flowSchema = z.strictObject({
  fixture: text,
  flowId: text,
  scenario: text,
  status: z.enum(["completed", "test_failure", "parked"]),
});

const planSchema = z.strictObject({
  fixture: text,
  /** The approved plan, or "not recorded" when the run left no plan file. */
  plan: recorded(
    z.strictObject({
      planId: text,
      source: z.enum(["reference-planner", "discovery"]),
      targetUrl: text,
      classification: text,
      planHash: text, // first 12 hex characters
      approval: z.strictObject({ kind: z.enum(["customer", "fixture"]), approvedBy: text, approvedAt: text }).nullable(),
      flows: z.array(z.strictObject({ id: text, scenario: text, steps: z.number().int().nonnegative() })),
    }),
  ),
});

const deviationSchema = z.strictObject({
  fixture: text,
  flowId: text,
  stepId: text,
  tier: z.number().int().nonnegative(),
  reason: text,
});

export const REPORT_STATES = ["no_results", "no_failures", "failures_found"] as const;

export const reportSchema = z
  .strictObject({
    format: z.literal(REPORT_FORMAT),
    runId: text,
    standingLine: z.literal(STANDING_LINE),
    /** no_results: nothing ran. no_failures: ran, found none (not a pass). failures_found: at least one. */
    state: z.enum(REPORT_STATES),
    stateMessage: text,
    summary: z.strictObject({
      confirmed: z.number().int().nonnegative(),
      suspected: z.number().int().nonnegative(),
      inconclusive: z.number().int().nonnegative(),
      testFailures: z.number().int().nonnegative(),
      flowsCompleted: z.number().int().nonnegative(),
      flowsParked: z.number().int().nonnegative(),
      flowsTestFailure: z.number().int().nonnegative(),
      flowsTotal: z.number().int().nonnegative(),
      criteriaTested: z.number().int().nonnegative(),
      criteriaNotTested: z.number().int().nonnegative(),
      cost: recorded(
        z.strictObject({
          usd: z.number().nonnegative(),
          modelCalls: z.number().int().nonnegative().optional(),
          inputTokens: z.number().int().nonnegative().optional(),
          outputTokens: z.number().int().nonnegative().optional(),
        }),
      ),
      durationMs: recorded(z.number().nonnegative()),
    }),
    /** Confirmed and suspected failures: most severe first, then by criterion. */
    findings: z.array(reportFindingSchema),
    inconclusive: z.array(reportFindingSchema),
    /** The test was blocked. Never counted as a product finding. */
    testFailures: z.array(testFailureSchema),
    coverage: z.array(coverageRowSchema),
    run: z.strictObject({
      plans: z.array(planSchema),
      flows: z.array(flowSchema),
      deviations: z.array(deviationSchema),
      escalations: z.literal("none in this milestone"),
      environment: recorded(runMetaSchema.shape.environment.unwrap()),
    }),
    /** Input items the reporter left out because they didn't validate. Never silently dropped. */
    warnings: z.array(z.string()),
  })
  .superRefine((report, ctx) => {
    if (report.findings.some((finding) => finding.verdict === "inconclusive")) {
      ctx.addIssue({ code: "custom", message: "findings holds failures only; inconclusive results go in `inconclusive`", path: ["findings"] });
    }
    if (report.inconclusive.some((finding) => finding.verdict !== "inconclusive")) {
      ctx.addIssue({ code: "custom", message: "`inconclusive` holds inconclusive results only", path: ["inconclusive"] });
    }
    if (report.summary.confirmed + report.summary.suspected !== report.findings.length) {
      ctx.addIssue({ code: "custom", message: "summary counts must match the findings", path: ["summary"] });
    }
  });

export type Report = z.infer<typeof reportSchema>;
