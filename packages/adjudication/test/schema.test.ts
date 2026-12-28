import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { collect } from "../src/collect.ts";
import {
  ADJUDICATION_FORMAT,
  FormatError,
  MERGED_FORMAT,
  adjudicationSchema,
  issueSchema,
  keySchema,
  mergedSchema,
  parseFormat,
  vendorIssuesSchema,
  type Adjudication,
  type Merged,
} from "../src/schema.ts";
import { SEED, finding, pngWithText, report, vendor, vendorIssue } from "./helpers.ts";

const message = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(FormatError);
    return (error as Error).message;
  }
  throw new Error("expected a FormatError");
};

const set = collect({
  report: report([finding()]),
  vendor: vendor([vendorIssue()]),
  seed: SEED,
  agentImage: () => pngWithText().bytes,
  vendorImage: () => pngWithText().bytes,
});
const [first, second] = set.issues as [(typeof set.issues)[number], (typeof set.issues)[number]];

const adjudication = (overrides: Partial<Adjudication> = {}): Adjudication => ({
  format: ADJUDICATION_FORMAT,
  setId: set.setId,
  reviewer: "Reviewer A",
  exportedAt: "2026-12-28T10:00:00.000Z",
  judgments: [
    { id: first.id, choice: "real", note: "Checked with NVDA." },
    { id: second.id, choice: "out_of_scope" },
  ],
  ...overrides,
});

const merged = (overrides: Partial<Merged> = {}): Merged => ({
  format: MERGED_FORMAT,
  setId: set.setId,
  mergedAt: "2026-12-28T11:00:00.000Z",
  reviewers: ["Reviewer A", "Reviewer B"],
  issues: set.key.entries.map((entry) => ({
    id: entry.id,
    source: entry.source,
    ...(entry.findingId ? { findingId: entry.findingId, verdict: entry.verdict, rule: entry.rule } : { vendorId: entry.vendorId }),
    criteria: entry.criteria,
    choices: ["real", "real"],
    outcome: entry.source === "agent" ? "valid_extra" : "missed",
  })),
  reportedByBoth: [],
  ...overrides,
});

describe("the vendor format", () => {
  it("accepts a typed-up list and rejects a bad one with the path and the reason", () => {
    expect(parseFormat(vendorIssuesSchema, vendor([vendorIssue()]), "vendor.json").issues).toHaveLength(1);
    expect(message(() => parseFormat(vendorIssuesSchema, { format: "ally-ai.vendor/v0", issues: [] }, "vendor.json"))).toBe('vendor.json is not valid: format: format must be "ally-ai.vendor-issues/v1"');
    expect(message(() => parseFormat(vendorIssuesSchema, vendor([vendorIssue({ criteria: ["Status messages"] })]), "vendor.json"))).toBe(
      'vendor.json is not valid: issues.0.criteria.0: must be a WCAG criterion number such as "1.3.1"',
    );
    expect(message(() => parseFormat(vendorIssuesSchema, vendor([vendorIssue(), vendorIssue()]), "vendor.json"))).toBe("vendor.json is not valid: issues.1.id: duplicate id V-1");
    expect(message(() => parseFormat(vendorIssuesSchema, vendor([vendorIssue({ matchedFindingId: "f" }), vendorIssue({ id: "V-2", matchedFindingId: "f" })]), "vendor.json"))).toBe(
      "vendor.json is not valid: issues.1.matchedFindingId: finding f is already matched by V-1",
    );
    // A field only one source has (a title, a severity) is refused, so the page can't show it.
    expect(message(() => parseFormat(vendorIssuesSchema, vendor([{ ...vendorIssue(), severity: "high" } as never]), "vendor.json"))).toMatch(/^vendor\.json is not valid: issues\.0: Unrecognized key: "severity"/);
    expect(message(() => parseFormat(vendorIssuesSchema, vendor([vendorIssue({ observed: "  " })]), "vendor.json"))).toBe("vendor.json is not valid: issues.0.observed: must not be empty");
  });
});

describe("the issue", () => {
  it("rejects an id that isn't opaque, a field only one side has and a non-image data URL", () => {
    expect(issueSchema.safeParse(first).success).toBe(true);
    expect(message(() => parseFormat(issueSchema, { ...first, id: "run-1-f1" }, "issue"))).toBe('issue is not valid: id: must be an issue id such as "i-7f3k9q"');
    expect(message(() => parseFormat(issueSchema, { ...first, rule: { id: "rule.x", version: 1 } }, "issue"))).toMatch(/Unrecognized key: "rule"/);
    expect(message(() => parseFormat(issueSchema, { ...first, evidence: { images: [{ dataUrl: "data:image/svg+xml;base64,PHN2Zz4=" }], text: [] } }, "issue"))).toBe(
      "issue is not valid: evidence.images.0.dataUrl: must be a PNG or JPEG data URL",
    );
  });
});

describe("the key", () => {
  it("accepts the key collect makes and rejects one whose source and fields don't agree", () => {
    expect(parseFormat(keySchema, set.key, "key.json").setId).toBe(set.setId);
    const agent = set.key.entries.find((entry) => entry.source === "agent")!;
    const broken = { ...set.key, entries: [{ ...agent, source: "vendor" }] };
    expect(message(() => parseFormat(keySchema, broken, "key.json"))).toBe(
      "key.json is not valid: entries.0.findingId: findingId is not allowed for source vendor; entries.0.verdict: verdict is not allowed for source vendor; entries.0.rule: rule is not allowed for source vendor; and 1 more",
    );
    expect(message(() => parseFormat(keySchema, { ...set.key, entries: [{ ...agent, verdict: "inconclusive" }] }, "key.json"))).toBe("key.json is not valid: entries.0.verdict: an inconclusive result is never an agent issue");
    expect(message(() => parseFormat(keySchema, { ...set.key, seed: "short" }, "key.json"))).toBe("key.json is not valid: seed: must be 64 lowercase hex characters");
    expect(message(() => parseFormat(keySchema, { ...set.key, format: "ally-ai.adjudication/v1" }, "key.json"))).toBe('key.json is not valid: format: format must be "ally-ai.adjudication-key/v1"');
  });
});

describe("the reviewer's export", () => {
  it("holds the three page choices only, one per issue, with a note of at most 2,000 characters", () => {
    expect(parseFormat(adjudicationSchema, adjudication(), "adjudication-a.json").judgments).toHaveLength(2);
    expect(message(() => parseFormat(adjudicationSchema, adjudication({ judgments: [{ id: first.id, choice: "missed" as never }] }), "a.json"))).toBe(
      "a.json is not valid: judgments.0.choice: must be one of real, not_real, out_of_scope",
    );
    expect(message(() => parseFormat(adjudicationSchema, adjudication({ judgments: [{ id: first.id, choice: "real" }, { id: first.id, choice: "not_real" }] }), "a.json"))).toBe(
      `a.json is not valid: judgments.1.id: duplicate id ${first.id}`,
    );
    expect(message(() => parseFormat(adjudicationSchema, adjudication({ judgments: [{ id: first.id, choice: "real", note: "x".repeat(2001) }] }), "a.json"))).toBe(
      "a.json is not valid: judgments.0.note: must be at most 2000 characters",
    );
    expect(message(() => parseFormat(adjudicationSchema, adjudication({ exportedAt: "yesterday" }), "a.json"))).toBe("a.json is not valid: exportedAt: must be an ISO 8601 date and time");
    expect(message(() => parseFormat(adjudicationSchema, adjudication({ reviewer: "" }), "a.json"))).toBe("a.json is not valid: reviewer: must not be empty");
  });
});

describe("the merged file", () => {
  it("accepts outcomes that follow from the source and rejects ones that can't", () => {
    expect(parseFormat(mergedSchema, merged(), "merged.json").issues).toHaveLength(2);
    const swapped = merged();
    swapped.issues = swapped.issues.map((issue) => ({ ...issue, outcome: issue.source === "agent" ? "missed" : "valid_extra" }));
    expect(message(() => parseFormat(mergedSchema, swapped, "merged.json"))).toMatch(/^merged\.json is not valid: issues\.\d\.outcome: outcome (missed|valid_extra) can't follow from source (agent|vendor); issues\.\d\.outcome/);
    const unsettled = merged();
    unsettled.issues = unsettled.issues.map((issue) => ({ ...issue, choices: ["real", "not_real"], tieBreak: "real" }));
    expect(message(() => parseFormat(mergedSchema, unsettled, "merged.json"))).toBe("merged.json is not valid: tieBreaker: an issue has a tie-break but the file names no tie-breaker");
    expect(parseFormat(mergedSchema, { ...unsettled, tieBreaker: "Reviewer C" }, "merged.json").tieBreaker).toBe("Reviewer C");
  });
});

describe(".gitignore", () => {
  it("keeps built pages, keys and returned judgments out of git", () => {
    const lines = readFileSync(new URL("../../../.gitignore", import.meta.url), "utf8").split("\n").map((line) => line.trim());
    for (const entry of ["adjudicate.html", "adjudicate-tie-break.html", "key.json", "issues.json", "adjudication-*.json"]) expect(lines).toContain(entry);
  });
});
