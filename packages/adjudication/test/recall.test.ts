import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT, type Output } from "../src/command.ts";
import { RepoPathError } from "../src/paths.ts";
import { NO_EXTRAS, NO_KNOWN, RecallError, parseRecallArgs, recall, recallCommand, recallOf } from "../src/recall.ts";
import { REFERENCE_SET_FORMAT } from "../src/reference.ts";
import { MERGED_FORMAT, mergedSchema, type Merged, type Outcome, type ReportedByBoth, type Source } from "../src/schema.ts";
import { FAKE_TOKEN, tempDir } from "./helpers.ts";

type MergedIssue = Merged["issues"][number];

let counter = 0;
/** A settled issue with the given outcome. The choices are the ones that give that outcome. */
function issue(outcome: Outcome | null, criteria: string[], source?: Source): MergedIssue {
  counter += 1;
  const from: Source = source ?? (outcome === "valid_extra" || outcome === "false_positive" ? "agent" : "vendor");
  const choice = outcome === "valid_extra" || outcome === "missed" ? "real" : outcome === "out_of_scope" ? "out_of_scope" : "not_real";
  return {
    id: `i-${counter.toString(36).padStart(6, "0")}`,
    source: from,
    ...(from === "vendor" ? {} : { findingId: `run-1-f${counter}`, verdict: from === "both" ? ("inconclusive" as const) : ("confirmed_failure" as const), rule: { id: "rule.synthetic", version: 1 } }),
    ...(from === "agent" ? {} : { vendorId: `V-${counter}` }),
    criteria,
    choices: outcome === null ? ["real", "not_real"] : [choice, choice],
    outcome,
  };
}

const both = (criteria: string[]): ReportedByBoth => {
  counter += 1;
  return { findingId: `run-1-f${counter}`, vendorId: `V-${counter}`, verdict: "suspected_failure", rule: { id: "rule.synthetic", version: 1 }, criteria, title: "Synthetic" };
};

function merged(setId: string, issues: MergedIssue[], reportedByBoth: ReportedByBoth[] = []): Merged {
  return mergedSchema.parse({ format: MERGED_FORMAT, setId, mergedAt: "2026-12-28T12:00:00.000Z", reviewers: ["Reviewer A", "Reviewer B"], issues, reportedByBoth });
}

/**
 * Page one, by hand:
 *   known violations: two missed (1.3.1; 1.3.1 and 4.1.3), one missed that Vedilo had only as
 *   inconclusive (4.1.3, source both), and two reported by both (1.3.1; 1.3.1 and 1.3.1 named twice);
 *   extras: one valid and one false positive under 2.4.7;
 *   left out: one vendor issue not real (1.1.1) and one out of scope (3.3.1).
 * So 2 of 5 known found (40%); 1.3.1 has 4 known, 2 found (50%); 4.1.3 has 2 known, 0 found (0%);
 * 2.4.7 has no known violations and 1 of 2 extras real (50%).
 */
const pageOne = () =>
  merged(
    "s-00000001",
    [
      issue("missed", ["1.3.1"]),
      issue("missed", ["1.3.1", "4.1.3"]),
      issue("missed", ["4.1.3"], "both"),
      issue("valid_extra", ["2.4.7"]),
      issue("false_positive", ["2.4.7"]),
      issue("vendor_not_real", ["1.1.1"]),
      issue("out_of_scope", ["3.3.1"]),
    ],
    [both(["1.3.1"]), both(["1.3.1", "1.3.1"])],
  );

/** Page two: one known violation found under 4.1.3, one false positive under 1.4.3. */
const pageTwo = () => merged("s-00000002", [issue("false_positive", ["1.4.3"])], [both(["4.1.3"])]);

describe("recallOf", () => {
  it("counts recall of known violations overall and per criterion, and the precision of the extras", () => {
    const summary = recallOf([{ label: "One", merged: pageOne() }]);
    expect(summary.total).toEqual({ known: 5, found: 2, extras: 2, validExtras: 1 });
    expect(summary.criteria).toEqual([
      { id: "1.3.1", counts: { known: 4, found: 2, extras: 0, validExtras: 0 } },
      { id: "2.4.7", counts: { known: 0, found: 0, extras: 2, validExtras: 1 } },
      { id: "4.1.3", counts: { known: 2, found: 0, extras: 0, validExtras: 0 } },
    ]);
    expect(summary.leftOut).toEqual({ vendorNotReal: 1, outOfScope: 1 });
    expect(summary.pages).toEqual([{ label: "One", setId: "s-00000001", counts: summary.total }]);
  });

  it("adds pages up, each counted once", () => {
    const summary = recallOf([{ label: "One", merged: pageOne() }, { label: "Two", merged: pageTwo() }]);
    expect(summary.total).toEqual({ known: 6, found: 3, extras: 3, validExtras: 1 });
    expect(summary.pages.map((page) => page.counts)).toEqual([
      { known: 5, found: 2, extras: 2, validExtras: 1 },
      { known: 1, found: 1, extras: 1, validExtras: 0 },
    ]);
    expect(summary.criteria.find((row) => row.id === "4.1.3")!.counts).toEqual({ known: 3, found: 1, extras: 0, validExtras: 0 });
  });

  it("refuses an issue not settled and a set given twice", () => {
    expect(() => recallOf([{ label: "One", merged: merged("s-00000003", [issue(null, ["1.3.1"])]) }])).toThrow(new RecallError("One has 1 issue not settled. Break the ties and merge again. Nothing was counted."));
    expect(() => recallOf([{ label: "One", merged: pageOne() }, { label: "Again", merged: pageOne() }])).toThrow("Again and One are both set s-00000001; each page counts once. Nothing was counted.");
  });
});

// ----- the command --------------------------------------------------------------------------

function buffer(): Output & { lines: string[] } {
  const lines: string[] = [];
  return { lines, out: (line) => lines.push(`out: ${line}`), err: (line) => lines.push(`err: ${line}`) };
}

function writeMerged(folder: string, name: string, value: Merged): string {
  const file = join(folder, name);
  writeFileSync(file, JSON.stringify(value));
  return file;
}

describe("adjudicate recall", () => {
  it("prints the pages, the table and the two shares, with no target line", async () => {
    const folder = tempDir();
    const file = writeMerged(folder, "one.json", pageOne());
    const output = buffer();
    expect(await recallCommand([file], output)).toBe(EXIT.ok);
    expect(output.lines).toEqual([
      "out: Reference set: 1 page, measured against a person's audit of each page",
      `out:   ${file} (s-00000001): 2 of 5 known violations found; 1 of 2 extra findings real`,
      "out: ",
      "out: Known violations are the audit's issues the blind review judged real and in scope.",
      "out: Left out: 1 audit issue judged not real, 1 issue judged out of scope.",
      "out: ",
      "out: Criterion | Known | Found |              Recall | Extras | Real |         Precision",
      "out: ----------|-------|-------|---------------------|--------|------|------------------",
      "out: 1.3.1     |     4 |     2 |               50.0% |      0 |    0 | no extra findings",
      "out: 2.4.7     |     0 |     0 | no known violations |      2 |    1 |             50.0%",
      "out: 4.1.3     |     2 |     0 |                0.0% |      0 |    0 | no extra findings",
      "out: Total     |     5 |     2 |               40.0% |      2 |    1 |             50.0%",
      "out: ",
      "out: Recall of known violations: 2 of 5 (40.0%)",
      "out: Precision of the extra findings: 1 of 2 (50.0%)",
    ]);
    expect(output.lines.join("\n")).not.toMatch(/target/i);
  });

  it("says there is nothing to count rather than 0% or 100%", async () => {
    const file = writeMerged(tempDir(), "empty.json", merged("s-00000004", [issue("vendor_not_real", ["1.1.1"])]));
    const output = buffer();
    expect(await recallCommand([file], output)).toBe(EXIT.ok);
    expect(output.lines).toContain(`out:   ${file} (s-00000004): ${NO_KNOWN}; ${NO_EXTRAS}`);
    expect(output.lines).toContain(`out: Recall of known violations: n/a, ${NO_KNOWN}`);
    expect(output.lines).toContain(`out: Precision of the extra findings: n/a, ${NO_EXTRAS}`);
    expect(output.lines.join("\n")).not.toMatch(/\d%/);
  });

  it("reads the merged files of a reference set, labels them, scrubs the labels and lists the pages not merged yet", async () => {
    const folder = tempDir();
    writeMerged(folder, "one.json", pageOne());
    writeMerged(folder, "two.json", pageTwo());
    const index = join(folder, "reference-set.json");
    const page = (label: string, merged?: string) => ({ label, source: "vendor", audit: "audit.json", report: "report.json", ...(merged ? { merged } : {}) });
    writeFileSync(index, JSON.stringify({ format: REFERENCE_SET_FORMAT, pages: [page(`Checkout ${FAKE_TOKEN}`, "one.json"), page("Home", "two.json"), page("Account")] }));
    const output = buffer();
    expect(await recallCommand(["--reference", index], output)).toBe(EXIT.ok);
    expect(output.lines.slice(0, 4)).toEqual([
      "out: Reference set: 2 pages, measured against a person's audit of each page",
      "out:   Checkout [token] (s-00000001): 2 of 5 known violations found; 1 of 2 extra findings real",
      "out:   Home (s-00000002): 1 of 1 known violations found; 0 of 1 extra findings real",
      "out:   Not counted: Account has no merged file yet",
    ]);
    expect(output.lines.at(-2)).toBe("out: Recall of known violations: 3 of 6 (50.0%)");
    expect(output.lines.join("\n")).not.toContain(FAKE_TOKEN);

    writeFileSync(index, JSON.stringify({ format: REFERENCE_SET_FORMAT, pages: [page("Account")] }));
    const none = buffer();
    expect(await recallCommand(["--reference", index], none)).toBe(EXIT.refused);
    expect(none.lines).toEqual([`err: No page of the reference set ${index} has a merged file yet. Nothing was counted.`]);
  });

  it("refuses a merged file inside the repository before reading any file", () => {
    const root = tempDir();
    mkdirSync(join(root, ".git"));
    const outside = writeMerged(tempDir(), "one.json", pageOne());
    expect(() => recall({ args: { mergedFiles: [outside, join(root, "adjudication-merged-s-00000002.json")] }, root })).toThrow(RepoPathError);
  });

  it("refuses a broken or wrong merged file, and exits 2 for a usage error", async () => {
    const folder = tempDir();
    writeFileSync(join(folder, "broken.json"), "{");
    writeFileSync(join(folder, "wrong.json"), JSON.stringify({ ...pageOne(), format: "ally-ai.adjudication/v1" }));
    for (const [name, message] of [["broken.json", "is not JSON. Nothing was counted."], ["wrong.json", 'format: format must be "ally-ai.adjudication-merged/v1"']] as const) {
      const output = buffer();
      expect(await recallCommand([join(folder, name)], output)).toBe(EXIT.refused);
      expect(output.lines[0]).toContain(message);
    }
    expect(parseRecallArgs([])).toEqual({ error: "Give at least one merged file, or --reference." });
    expect(parseRecallArgs(["--reference"])).toEqual({ error: "--reference needs a path." });
    expect(parseRecallArgs(["--reference", "a.json", "b.json"])).toEqual({ error: "Give either --reference or merged files, not both." });
    expect(parseRecallArgs(["a.json", "--reference", "b.json"])).toEqual({ error: "Give either --reference or merged files, not both." });
    expect(parseRecallArgs(["--out", "a.json"])).toEqual({ error: "Unknown argument: --out" });
    const usage = buffer();
    expect(await recallCommand([], usage)).toBe(EXIT.usage);
    expect(usage.lines.at(-1)).toBe("err: usage: npm run adjudicate -- recall <merged file>… | --reference <reference-set.json>");
  });
});
