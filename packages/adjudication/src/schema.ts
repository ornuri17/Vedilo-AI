// The six formats of a blind review (feature #26, decision 0030):
//   - ally-ai.vendor-issues/v1: the vendor's issue list, typed up by Or (input);
//   - Issue: the neutral issue the page shows, with the same fields whichever side reported it;
//   - ally-ai.adjudication-issues/v1: the set's neutral issues, kept to build the tie-break page from (#67);
//   - ally-ai.adjudication-key/v1: which side reported each issue, kept by Or and never sent out;
//   - ally-ai.adjudication/v1: one reviewer's judgments, the file the page exports;
//   - ally-ai.adjudication-merged/v1: the protocol outcome of each issue after the merge.

import { z } from "zod";

export const VENDOR_FORMAT = "ally-ai.vendor-issues/v1";
export const KEY_FORMAT = "ally-ai.adjudication-key/v1";
export const ADJUDICATION_FORMAT = "ally-ai.adjudication/v1";
export const MERGED_FORMAT = "ally-ai.adjudication-merged/v1";
export const ISSUES_FORMAT = "ally-ai.adjudication-issues/v1";

/** The three choices a reviewer has on the page. Who reported an issue is hidden, so "missed" can't be one. */
export const CHOICES = ["real", "not_real", "out_of_scope"] as const;
export type Choice = (typeof CHOICES)[number];

/** The protocol's four outcomes ("Adjudication protocol" in docs/poc-spec.md), plus a vendor issue judged not real. */
export const OUTCOMES = ["valid_extra", "false_positive", "missed", "out_of_scope", "vendor_not_real"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const SOURCES = ["agent", "vendor", "both"] as const;
export type Source = (typeof SOURCES)[number];

/** The longest note the page accepts (its textarea's maxlength). */
export const NOTE_MAX = 2000;

const text = z.string().refine((value) => value.trim().length > 0, "must not be empty");
const format = <T extends string>(name: T) => z.literal(name, { error: `format must be "${name}"` });

/** An opaque issue id: "i-" and six base-36 characters, an HMAC under the set's seed (collect.ts). */
export const ISSUE_ID = /^i-[0-9a-z]{6}$/;
const issueId = z.string().regex(ISSUE_ID, 'must be an issue id such as "i-7f3k9q"');
/** A set id: "s-" and eight base-36 characters, also from the seed. */
export const SET_ID = /^s-[0-9a-z]{8}$/;
const setId = z.string().regex(SET_ID, 'must be a set id such as "s-4k2m9x7q"');
/** The seed: 32 random bytes as hex. It lives only in the key. */
export const SEED = /^[0-9a-f]{64}$/;
const seed = z.string().regex(SEED, "must be 64 lowercase hex characters");
/** A WCAG success criterion number such as 1.3.1. */
const criterionId = z.string().regex(/^\d+\.\d+\.\d+$/, 'must be a WCAG criterion number such as "1.3.1"');
/** An id Or types for a vendor issue, such as "V-12". Short, so it can't carry a pasted secret. */
const vendorId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/, 'must be 1 to 40 letters, digits, ".", "_" or "-", such as "V-12"');
const isoTime = z.iso.datetime({ offset: true, error: "must be an ISO 8601 date and time" });
const verdict = z.enum(["confirmed_failure", "suspected_failure", "inconclusive"]);
const rule = z.strictObject({ id: text, version: z.number().int().positive() });
const choice = z.enum(CHOICES, { error: `must be one of ${CHOICES.join(", ")}` });

function uniqueIds(items: readonly { id: string }[], ctx: z.RefinementCtx, path: PropertyKey[]): void {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    if (seen.has(item.id)) ctx.addIssue({ code: "custom", message: `duplicate id ${item.id}`, path: [...path, index, "id"] });
    seen.add(item.id);
  });
}

// ----- ally-ai.vendor-issues/v1 (input) -----------------------------------------------------

export const vendorIssueSchema = z.strictObject({
  id: vendorId,
  criteria: z.array(criterionId).min(1, "must name at least one WCAG criterion"),
  where: z.strictObject({
    page: text,
    element: z.strictObject({ role: text, name: z.string() }).optional(),
  }),
  expected: text,
  observed: text,
  steps: z.array(text).min(1, "must hold at least one step, or be left out").optional(),
  evidence: z
    .strictObject({
      /** Image files, relative to the vendor file's folder. PNG or JPEG only (images.ts). */
      images: z.array(z.strictObject({ file: text, caption: text.optional() })).optional(),
      text: z.array(text).optional(),
    })
    .optional(),
  /** Set by hand when the agent reported the same issue (decision 0030). There is no automatic matching. */
  matchedFindingId: text.optional(),
});
export type VendorIssue = z.infer<typeof vendorIssueSchema>;

export const vendorIssuesSchema = z
  .strictObject({ format: format(VENDOR_FORMAT), issues: z.array(vendorIssueSchema) })
  .superRefine((file, ctx) => {
    uniqueIds(file.issues, ctx, ["issues"]);
    const matched = new Map<string, string>();
    file.issues.forEach((issue, index) => {
      if (issue.matchedFindingId === undefined) return;
      const earlier = matched.get(issue.matchedFindingId);
      if (earlier !== undefined) ctx.addIssue({ code: "custom", message: `finding ${issue.matchedFindingId} is already matched by ${earlier}`, path: ["issues", index, "matchedFindingId"] });
      matched.set(issue.matchedFindingId, issue.id);
    });
  });
export type VendorIssues = z.infer<typeof vendorIssuesSchema>;

// ----- Issue (what the page shows) ----------------------------------------------------------

export const issueCriterionSchema = z.strictObject({
  id: criterionId,
  title: z.string().nullable(), // null: not a phase 1 criterion
  level: z.enum(["A", "AA"]).nullable(),
});

/** One issue as the reviewer sees it. Both sources fill exactly these fields (decision 0030). */
export const issueSchema = z.strictObject({
  id: issueId,
  title: text,
  criteria: z.array(issueCriterionSchema).min(1),
  /** The page or step, and the element's role and name when there is one. */
  where: z.strictObject({ page: text, element: text.optional() }),
  expected: text,
  observed: text,
  steps: z.array(text).min(1).optional(),
  evidence: z.strictObject({
    images: z.array(
      z.strictObject({
        dataUrl: z.string().regex(/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/, "must be a PNG or JPEG data URL"),
        caption: text.optional(),
      }),
    ),
    text: z.array(text),
  }),
});
export type Issue = z.infer<typeof issueSchema>;

export const issuesSchema = z.array(issueSchema).superRefine((issues, ctx) => uniqueIds(issues, ctx, []));

// ----- ally-ai.adjudication-issues/v1 -------------------------------------------------------

/**
 * The page's issues, in page order, written beside the key so a tie-break page can be built from
 * them (decision 0038). It holds what the page holds and nothing more: no source, no judgment.
 */
export const issuesFileSchema = z.strictObject({
  format: format(ISSUES_FORMAT),
  setId,
  issues: issuesSchema,
});
export type IssuesFile = z.infer<typeof issuesFileSchema>;

// ----- ally-ai.adjudication-key/v1 ----------------------------------------------------------

const keyEntrySchema = z
  .strictObject({
    id: issueId,
    source: z.enum(SOURCES),
    /** The agent's finding, for `agent` and `both`. */
    findingId: text.optional(),
    /** Or's id of the vendor issue, for `vendor` and `both`. */
    vendorId: vendorId.optional(),
    /** The agent's verdict and rule, for `agent` and `both`. */
    verdict: verdict.optional(),
    rule: rule.optional(),
    criteria: z.array(criterionId).min(1),
    title: text,
  })
  .superRefine((entry, ctx) => {
    const agentSide = entry.source !== "vendor";
    const vendorSide = entry.source !== "agent";
    for (const [field, wanted] of [["findingId", agentSide], ["verdict", agentSide], ["rule", agentSide], ["vendorId", vendorSide]] as const) {
      const present = entry[field] !== undefined;
      if (present !== wanted) ctx.addIssue({ code: "custom", message: `${field} is ${wanted ? "required" : "not allowed"} for source ${entry.source}`, path: [field] });
    }
    if (entry.source === "agent" && entry.verdict === "inconclusive") ctx.addIssue({ code: "custom", message: "an inconclusive result is never an agent issue", path: ["verdict"] });
    if (entry.source === "both" && entry.verdict !== undefined && entry.verdict !== "inconclusive") {
      ctx.addIssue({ code: "custom", message: "a finding both sides report is left off the page; it belongs in reportedByBoth", path: ["verdict"] });
    }
  });
export type KeyEntry = z.infer<typeof keyEntrySchema>;

/** A vendor issue matched to a confirmed or suspected finding: not on the page, counted as found by both. */
const reportedByBothSchema = z.strictObject({
  findingId: text,
  vendorId,
  verdict: z.enum(["confirmed_failure", "suspected_failure"]),
  rule,
  criteria: z.array(criterionId).min(1),
  title: text,
});
export type ReportedByBoth = z.infer<typeof reportedByBothSchema>;

export const keySchema = z
  .strictObject({
    format: format(KEY_FORMAT),
    setId,
    seed,
    /** In page order: the shuffled order the reviewer sees. */
    entries: z.array(keyEntrySchema),
    reportedByBoth: z.array(reportedByBothSchema),
  })
  .superRefine((key, ctx) => uniqueIds(key.entries, ctx, ["entries"]));
export type AdjudicationKey = z.infer<typeof keySchema>;

// ----- ally-ai.adjudication/v1 (the reviewer's export) --------------------------------------

export const adjudicationSchema = z
  .strictObject({
    format: format(ADJUDICATION_FORMAT),
    setId,
    reviewer: text,
    exportedAt: isoTime,
    judgments: z.array(
      z.strictObject({
        id: issueId,
        choice,
        note: z.string().max(NOTE_MAX, `must be at most ${NOTE_MAX} characters`).optional(),
      }),
    ),
  })
  .superRefine((file, ctx) => uniqueIds(file.judgments, ctx, ["judgments"]));
export type Adjudication = z.infer<typeof adjudicationSchema>;

// ----- ally-ai.adjudication-merged/v1 -------------------------------------------------------

export const mergedSchema = z
  .strictObject({
    format: format(MERGED_FORMAT),
    setId,
    mergedAt: isoTime,
    reviewers: z.tuple([text, text]),
    tieBreaker: text.optional(),
    issues: z.array(
      z.strictObject({
        id: issueId,
        source: z.enum(SOURCES),
        findingId: text.optional(),
        vendorId: vendorId.optional(),
        verdict: verdict.optional(),
        rule: rule.optional(),
        criteria: z.array(criterionId).min(1),
        /** The two reviewers' choices, in the order of `reviewers`, and the tie-breaker's when there was one. */
        choices: z.tuple([choice, choice]),
        tieBreak: choice.optional(),
        /** null: the reviewers disagreed and no tie-break settled it. */
        outcome: z.enum(OUTCOMES).nullable(),
      }),
    ),
    reportedByBoth: z.array(reportedByBothSchema),
  })
  .superRefine((merged, ctx) => {
    uniqueIds(merged.issues, ctx, ["issues"]);
    if (merged.tieBreaker === undefined && merged.issues.some((issue) => issue.tieBreak !== undefined)) {
      ctx.addIssue({ code: "custom", message: "an issue has a tie-break but the file names no tie-breaker", path: ["tieBreaker"] });
    }
    merged.issues.forEach((issue, index) => {
      const agentOnly = issue.outcome === "valid_extra" || issue.outcome === "false_positive";
      const vendorSide = issue.outcome === "missed" || issue.outcome === "vendor_not_real";
      if ((agentOnly && issue.source !== "agent") || (vendorSide && issue.source === "agent")) {
        ctx.addIssue({ code: "custom", message: `outcome ${issue.outcome} can't follow from source ${issue.source}`, path: ["issues", index, "outcome"] });
      }
    });
  });
export type Merged = z.infer<typeof mergedSchema>;

// ----- reading ------------------------------------------------------------------------------

/** A file that isn't valid in its format. The message names the file and the first problems. */
export class FormatError extends Error {
  override name = "FormatError";
}

/**
 * Validates `value` against `schema` or throws a FormatError naming `label` (usually the file) and
 * the first three problems, each with its path.
 */
export function parseFormat<S extends z.ZodType>(schema: S, value: unknown, label: string): z.infer<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issues = result.error.issues;
  const shown = issues.slice(0, 3).map((issue) => `${issue.path.map(String).join(".") || "(file)"}: ${issue.message}`);
  const more = issues.length > shown.length ? `; and ${issues.length - shown.length} more` : "";
  throw new FormatError(`${label} is not valid: ${shown.join("; ")}${more}`);
}
