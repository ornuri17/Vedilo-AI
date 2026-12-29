// The `ally-ai.report/v1` document and the `run-meta.json` sidecar it reads. The report is the
// source of truth for what a run found; the HTML rendering is built from it, never beside it.

import { z } from "zod";
import { EVIDENCE_KINDS, FRAME_NOT_READ_REASONS, SEVERITIES, TEST_FAILURE_REASONS, type RunState } from "@ally-ai/shared";

export const REPORT_FORMAT = "ally-ai.report/v1";
export const RUN_META_FORMAT = "ally-ai.run-meta/v1";

/** The line every report carries, so a reader never takes tree analysis for assistive-technology testing. */
export const STANDING_LINE = "Chrome accessibility-tree analysis, not verified with NVDA";

const text = z.string().refine((value) => value.trim().length > 0, "must not be empty");

// ----- run-meta.json (input) --------------------------------------------------------------

const viewportSchema = z.strictObject({ width: z.number().int().positive(), height: z.number().int().positive() });

const runStateSchema = z.strictObject({
  id: text,
  viewport: viewportSchema,
  zoom: z.number().positive().optional(),
  textSpacing: z
    .strictObject({ lineHeight: z.number().nonnegative(), paragraphSpacing: z.number().nonnegative(), letterSpacing: z.number().nonnegative(), wordSpacing: z.number().nonnegative() })
    .optional(),
});
// The schema must describe exactly the shared type; this fails to compile if they drift apart.
type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const stateSchemaMatchesType: Equals<z.infer<typeof runStateSchema>, RunState> = true;
void stateSchemaMatchesType;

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
      viewport: viewportSchema,
      locale: text,
      timezone: text,
      featureFlags: z.array(z.string()),
      /** The run state (shared/src/states.ts). Absent for a run that set none, as every run before states was. */
      state: runStateSchema.optional(),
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

// ----- frames (decision 0051) -------------------------------------------------------------

/** A frame some snapshot of the run couldn't read: nothing inside it was judged there. */
const frameNotJudgedSchema = z.strictObject({
  fixture: text,
  /** Origin and path only, scrubbed. Empty when the frame had no address. */
  url: z.string(),
  reason: z.enum(FRAME_NOT_READ_REASONS),
});
export type FrameNotJudged = z.infer<typeof frameNotJudgedSchema>;

export const framesSchema = z.strictObject({
  /** Distinct frames (by fixture and URL) read into a snapshot and judged with their page. */
  read: z.number().int().nonnegative(),
  /** Every distinct frame, reason and fixture where a snapshot couldn't read the frame. */
  notJudged: z.array(frameNotJudgedSchema),
});

// ----- the criteria ledger (decision 0041) ------------------------------------------------

/**
 * A criterion's status in the ledger: the four static statuses of the criteria list, and "not tested
 * in this run" for a criterion with a rule that the run never tested. None of them is a pass.
 */
export const LEDGER_STATUSES = ["settled", "flagged only", "needs a person", "not built yet", "not tested in this run"] as const;
export type LedgerStatus = (typeof LEDGER_STATUSES)[number];

const count = z.number().int().nonnegative();

/** The run states a criterion was tested in (decision 0057). */
export const testedInSchema = z.strictObject({
  /** Each distinct state id, or window size when the run named no state, in the order the run used them. */
  states: z.array(text).min(1),
  /** "tested on desktop only", or "tested in" and the states. */
  text,
});
export type TestedIn = z.infer<typeof testedInSchema>;

const ledgerRowSchema = z.strictObject({
  id: text,
  title: text,
  level: z.enum(["A", "AA"]),
  status: z.enum(LEDGER_STATUSES),
  /** One line: why the criterion has this status, or what this run found for it. */
  reason: text,
  /** One line: what a person looks at. Only on criteria a person decides (allyCan: flag). */
  lookAt: text.optional(),
  /** Set on a settled criterion that its rules can at most find as suspected. */
  strongestVerdict: z.literal("suspected_failure").optional(),
  /** Where the run tested the criterion. Absent on a criterion it didn't test, and in every report before decision 0057. */
  testedIn: testedInSchema.optional(),
});
export type LedgerRow = z.infer<typeof ledgerRowSchema>;

export const ledgerSchema = z
  .strictObject({
    /** The `version` of the criteria list the ledger was built from. */
    criteriaVersion: z.number().int().positive(),
    total: count,
    counts: z.strictObject({
      settled: count,
      "flagged only": count,
      "needs a person": count,
      "not built yet": count,
      "not tested in this run": count,
    } satisfies Record<LedgerStatus, typeof count>),
    /** One row per criterion, in the list's order. */
    rows: z.array(ledgerRowSchema),
  })
  .superRefine((ledger, ctx) => {
    if (ledger.total !== ledger.rows.length) ctx.addIssue({ code: "custom", message: "total must be the number of rows", path: ["total"] });
    for (const status of LEDGER_STATUSES) {
      if (ledger.counts[status] !== ledger.rows.filter((row) => row.status === status).length) {
        ctx.addIssue({ code: "custom", message: `counts must match the rows for "${status}"`, path: ["counts", status] });
      }
    }
  });
export type Ledger = z.infer<typeof ledgerSchema>;
export type LedgerCounts = Ledger["counts"];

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
    /** The frames of the pages. Absent when no snapshot listed a frame, as in every report before frames. */
    frames: framesSchema.optional(),
    /** Every criterion of the criteria list with its status. Absent when the report was built without the list, as every report before the ledger was. */
    ledger: ledgerSchema.optional(),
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
