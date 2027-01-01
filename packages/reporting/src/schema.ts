// The `ally-ai.report/v1` document and the `run-meta.json` sidecar it reads. The report is the
// source of truth for what a run found; the HTML rendering is built from it, never beside it.

import { z } from "zod";
import { EVIDENCE_KINDS, FRAME_NOT_READ_REASONS, SEVERITIES, TEST_FAILURE_REASONS, type RunState } from "@vedilo/shared";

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
  /**
   * Every model question a page asked that got no answer: a replay miss, a stale or invalid cassette,
   * a call past the cap or a failed live call (issue #239). Absent from older records; empty when every
   * question was answered. A harness run with any exits non-zero.
   */
  modelProblems: z
    .array(
      z.strictObject({
        fixture: text,
        ruleId: text,
        /** A model error kind (MODEL_ERROR_KINDS in @vedilo/judgment), such as no_recorded_answer or stale_cassette. */
        kind: text,
        /** The request key: a SHA-256 our own code computes, kept unscrubbed so the cassette can be found. */
        cassetteKey: z.string().regex(/^[0-9a-f]{64}$/).optional(),
      }),
    )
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
  /** One line: what a person looks at. Only on criteria a person decides (vediloCan: flag). */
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
      /** With a ledger, its rows that were tested (they have "Tested in"); without one, the phase 1 criteria tested. Decision 234-one-not-tested-count. */
      criteriaTested: z.number().int().nonnegative(),
      /** With a ledger, its "not tested in this run" count, so the message, the summary and the table agree; without one, the phase 1 criteria not tested. */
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

// ----- the site report (decision 0061) ----------------------------------------------------

export const SITE_REPORT_FORMAT = "ally-ai.site-report/v1";

/** What a fetched page got (decision 0060): a full plan, the view as loaded only, or no plan. */
export const SITE_PAGE_PLANS = ["discovery", "any-view", "initial-state", "none"] as const;

/** One finding of the site, with the pages it appears on, each once. `template` is null for a site-level finding. */
export const siteReportFindingSchema = reportFindingSchema.omit({ fixture: true }).extend({
  template: text.nullable(),
  pages: z.array(text),
});
export type SiteReportFinding = z.infer<typeof siteReportFindingSchema>;

/** The findings of one set of criteria, failures first, then inconclusive results. */
const criterionGroupSchema = z.strictObject({
  criteria: z.array(criterionSchema).min(1),
  findings: z.array(siteReportFindingSchema).min(1),
});

const siteTestFailureSchema = testFailureSchema.omit({ fixture: true }).extend({ page: text });

/** Why a fetched page counts as not tested: no flow completed (decision 0060). */
export const PAGE_NOT_TESTED_REASONS = ["no-plan", "test-failure", "parked", "test-failure-and-parked"] as const;

const sitePageRowSchema = z.strictObject({
  page: text,
  template: text.nullable(),
  /** The template's first page in crawl order, which gets the full plan. */
  representative: z.boolean(),
  plan: z.enum(SITE_PAGE_PLANS),
  /** On an any-view page: why discovery gave no plan, as the run recorded it. */
  noDiscoveryPlan: z.strictObject({ kind: z.enum(["question", "reason"]), code: text, text }).optional(),
  flows: z.strictObject({ completed: count, parked: count, testFailure: count }),
  rules: z.array(z.strictObject({ id: text, version: z.number().int().positive() })),
  tested: z.boolean(),
  notTestedReason: z.enum(PAGE_NOT_TESTED_REASONS).optional(),
});

export const siteReportSchema = z
  .strictObject({
    format: z.literal(SITE_REPORT_FORMAT),
    standingLine: z.literal(STANDING_LINE),
    /** no_results: no page was tested. no_failures: pages were tested, nothing found (not a pass). failures_found: at least one. */
    state: z.enum(REPORT_STATES),
    stateMessage: text,
    coverage: z.strictObject({
      pagesFound: count,
      pagesTested: count,
      templates: count,
      /** "N of M pages tested, K templates", never "the site". */
      line: text,
      /** True when the page cap stopped the crawl before every page found was fetched. */
      capped: z.boolean(),
      notFetched: z.array(z.strictObject({ page: text, reason: z.enum(["cap", "robots"]) })),
      skipped: z.array(z.strictObject({ page: text, reason: z.enum(["redirect", "not-html", "load-failed"]) })),
      /** Page ids with a scrub marker that stood for more than one path; only the first was fetched. */
      ambiguous: z.array(text),
    }),
    summary: z.strictObject({
      confirmed: count,
      suspected: count,
      inconclusive: count,
      /** Site-level findings: suspected only, a person decides. Not in `confirmed` or `suspected`. */
      siteSuspected: count,
      testFailures: count,
      pagesFullPlan: count,
      pagesViewOnly: count,
      pagesNotTested: count,
    }),
    /** In the order of the site's templates; a template with no findings has none here. */
    templates: z.array(
      z.strictObject({
        id: text,
        representative: text,
        pages: count,
        byCriterion: z.array(criterionGroupSchema),
      }),
    ),
    /** Findings that name no page, so no template: kept, never dropped. */
    unplaced: z.array(siteReportFindingSchema),
    /** The site checks' findings (2.4.5, 3.2.3, 3.2.4, 3.2.6): suspected, a person decides. */
    siteFindings: z.array(criterionGroupSchema),
    /** Every fetched page, in crawl order, with what it got. */
    pages: z.array(sitePageRowSchema),
    /** The test was blocked. Never counted as a product finding. */
    testFailures: z.array(siteTestFailureSchema),
    warnings: z.array(z.string()),
    /** The criteria ledger over every page's rules. Absent when the report was built without the criteria list. */
    ledger: ledgerSchema.optional(),
  })
  .superRefine((report, ctx) => {
    const findings = [...report.templates.flatMap((t) => t.byCriterion.flatMap((g) => g.findings)), ...report.unplaced];
    const failures = findings.filter((finding) => finding.verdict !== "inconclusive");
    if (report.summary.confirmed + report.summary.suspected !== failures.length) {
      ctx.addIssue({ code: "custom", message: "summary counts must match the findings", path: ["summary"] });
    }
    const site = report.siteFindings.flatMap((group) => group.findings);
    if (site.some((finding) => finding.verdict === "confirmed_failure" || finding.template !== null)) {
      ctx.addIssue({ code: "custom", message: "site-level findings are suspected at most and belong to no template", path: ["siteFindings"] });
    }
    for (const finding of [...findings, ...site]) {
      if (new Set(finding.pages).size !== finding.pages.length) ctx.addIssue({ code: "custom", message: `finding ${finding.id} lists a page twice`, path: ["templates"] });
    }
  });
export type SiteReport = z.infer<typeof siteReportSchema>;
