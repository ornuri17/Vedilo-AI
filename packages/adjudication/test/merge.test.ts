// adjudicate merge (#66). Every key and judgments file here is synthetic and written to a temp
// folder by the test; no page is built.

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { build, buildTieBreak } from "../src/build.ts";
import { EXIT, main, type Output } from "../src/cli.ts";
import { disagreements, merge, mergedFileName, metricLines, outcomeOf, parseMergeArgs } from "../src/merge.ts";
import {
  ADJUDICATION_FORMAT,
  KEY_FORMAT,
  adjudicationSchema,
  keySchema,
  mergedSchema,
  type Adjudication,
  type AdjudicationKey,
  type Choice,
  type KeyEntry,
  type ReportedByBoth,
} from "../src/schema.ts";
import { SEED, tempDir, writeSources } from "./helpers.ts";

const REPO = fileURLToPath(new URL("../../../", import.meta.url)).replace(/\/$/, "");
const SET = "s-4k2m9x7q";
const OTHER_SET = "s-9z8y7x6w";
const RULE = { id: "rule.forms.label-present", version: 1 };

const agent = (id: string, verdict: "confirmed_failure" | "suspected_failure", criteria = ["1.3.1"]): KeyEntry => ({
  id,
  source: "agent",
  findingId: `run-1-${id}`,
  verdict,
  rule: RULE,
  criteria,
  title: `Finding ${id}`,
});
const vendorOnly = (id: string, criteria = ["4.1.3"]): KeyEntry => ({ id, source: "vendor", vendorId: `V-${id}`, criteria, title: `Vendor issue ${id}` });
/** A vendor issue matched to an inconclusive result: on the page once, from the vendor's text. */
const both = (id: string, criteria = ["4.1.3"]): KeyEntry => ({
  id,
  source: "both",
  findingId: `run-1-${id}`,
  vendorId: `V-${id}`,
  verdict: "inconclusive",
  rule: RULE,
  criteria,
  title: `Matched issue ${id}`,
});
const reportedByBoth = (findingId: string, verdict: ReportedByBoth["verdict"], criteria = ["1.3.1"]): ReportedByBoth => ({
  findingId,
  vendorId: `V-${findingId}`,
  verdict,
  rule: RULE,
  criteria,
  title: `Found by both ${findingId}`,
});

function key(entries: KeyEntry[], matched: ReportedByBoth[] = [], setId = SET): AdjudicationKey {
  return keySchema.parse({ format: KEY_FORMAT, setId, seed: SEED, entries, reportedByBoth: matched });
}

function judgments(reviewer: string, choices: Record<string, Choice>, setId = SET): Adjudication {
  return adjudicationSchema.parse({
    format: ADJUDICATION_FORMAT,
    setId,
    reviewer,
    exportedAt: "2026-12-28T10:00:00Z",
    judgments: Object.entries(choices).map(([id, choice]) => ({ id, choice, note: "synthetic" })),
  });
}

function write(dir: string, name: string, value: unknown): string {
  const file = join(dir, name);
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  return file;
}

async function run(args: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const output: Output = { out: (line) => out.push(line), err: (line) => err.push(line) };
  const code = await main(["merge", ...args], output);
  return { code, out, err };
}

// The set every case starts from: one issue of each kind, and one the vendor and the agent both reported.
const A1 = "i-aaaaa1"; // agent, confirmed: real, real -> valid extra
const A2 = "i-aaaaa2"; // agent, confirmed, two criteria: not real, not real -> false positive
const A3 = "i-aaaaa3"; // agent, suspected: real, not real; tie-break real -> valid extra
const V1 = "i-vvvvv1"; // vendor: real, real -> missed
const V2 = "i-vvvvv2"; // vendor: not real, not real -> vendor not real
const B1 = "i-bbbbb1"; // both (inconclusive): out of scope, real; tie-break out of scope -> out of scope

function fullSet() {
  const dir = tempDir();
  const theKey = key(
    [agent(A1, "confirmed_failure"), agent(A2, "confirmed_failure", ["4.1.2", "1.3.1"]), agent(A3, "suspected_failure", ["2.4.3"]), vendorOnly(V1), vendorOnly(V2, ["1.4.11"]), both(B1)],
    [reportedByBoth("run-1-f9", "confirmed_failure")],
  );
  const choicesA: Record<string, Choice> = { [A1]: "real", [A2]: "not_real", [A3]: "real", [V1]: "real", [V2]: "not_real", [B1]: "out_of_scope" };
  const choicesB: Record<string, Choice> = { ...choicesA, [A3]: "not_real", [B1]: "real" };
  return {
    dir,
    key: theKey,
    keyFile: write(dir, "key.json", theKey),
    fileA: write(dir, "adjudication-a.json", judgments("Reviewer A", choicesA)),
    fileB: write(dir, "adjudication-b.json", judgments("Reviewer B", choicesB)),
    fileC: write(dir, "adjudication-c.json", judgments("Reviewer C", { [A3]: "real", [B1]: "out_of_scope" })),
  };
}

/** The table's rows as cells, without the header and the rule under it. */
function tableRows(out: string[]): Record<string, number[]> {
  const start = out.findIndex((line) => line.startsWith("Criterion"));
  const rows: Record<string, number[]> = {};
  for (const line of out.slice(start + 2)) {
    if (line === "") break;
    const [label, ...cells] = line.split("|").map((cell) => cell.trim());
    rows[label!] = cells.map(Number);
  }
  return rows;
}

describe("outcomeOf: three choices on the page, four protocol outcomes and vendor not real", () => {
  it.each([
    ["agent", "real", "valid_extra"],
    ["agent", "not_real", "false_positive"],
    ["agent", "out_of_scope", "out_of_scope"],
    ["vendor", "real", "missed"],
    ["vendor", "not_real", "vendor_not_real"],
    ["vendor", "out_of_scope", "out_of_scope"],
    ["both", "real", "missed"],
    ["both", "not_real", "vendor_not_real"],
    ["both", "out_of_scope", "out_of_scope"],
  ] as const)("%s and %s is %s", (source, choice, outcome) => {
    expect(outcomeOf(source, choice)).toBe(outcome);
  });
});

describe("disagreements", () => {
  it("lists the issues the two reviewers judged differently, in page order", () => {
    const theKey = key([vendorOnly("i-zzzzz1"), vendorOnly("i-aaaaa9"), vendorOnly("i-mmmmm5")]);
    const a = judgments("A", { "i-mmmmm5": "real", "i-aaaaa9": "real", "i-zzzzz1": "real" });
    const b = judgments("B", { "i-zzzzz1": "not_real", "i-aaaaa9": "real", "i-mmmmm5": "out_of_scope" });
    expect(disagreements(theKey, a, b)).toEqual(["i-zzzzz1", "i-mmmmm5"]);
    expect(disagreements(theKey, a, a)).toEqual([]);
  });
});

describe("adjudicate merge: success", () => {
  it("prints the agreement, the table, the precision and recall lines and the merged file, and exits 0", async () => {
    const set = fullSet();
    const { code, out, err } = await run(["--key", set.keyFile, set.fileA, set.fileB, "--tie-break", set.fileC]);
    expect(err).toEqual([]);
    expect(code).toBe(EXIT.ok);
    const file = join(set.dir, mergedFileName(SET));
    expect(out.slice(0, 5)).toEqual([
      `Set ${SET}: 6 issues, reviewers Reviewer A and Reviewer B, tie-break Reviewer C`,
      "Agreed: 4 of 6 (66.7%)",
      `Disagreed: 2 — ${A3}, ${B1}`,
      "Settled by tie-break: 2 of 2",
      "Reported by both sides, so not on the page: 1 issue",
    ]);
    expect(out.find((line) => line.startsWith("Criterion"))!.split("|").map((cell) => cell.trim())).toEqual([
      "Criterion",
      "Valid extra",
      "False positive",
      "Missed",
      "Reported by both",
      "Vendor not real",
      "Out of scope",
      "Not settled",
    ]);
    expect(out.slice(-5)).toEqual([
      "Precision of confirmed failures: 2 of 3 (66.7%), target 95.0%: not met",
      "Precision of suspected failures: 1 of 1 (100.0%), target 70.0%: met",
      "Recall against the vendor: 1 of 2 (50.0%), target 80.0%: not met",
      "",
      `Merged file: ${file}`,
    ]);
  });

  it("writes ally-ai.adjudication-merged/v1 beside the key, with every outcome, both reviewers' choices and the tie-break", async () => {
    const set = fullSet();
    expect((await run(["--key", set.keyFile, set.fileA, set.fileB, "--tie-break", set.fileC])).code).toBe(EXIT.ok);
    const file = join(set.dir, mergedFileName(SET));
    const merged = mergedSchema.parse(JSON.parse(readFileSync(file, "utf8")));
    expect(statSync(file).mode & 0o077).toBe(0);
    expect(merged).toMatchObject({ setId: SET, reviewers: ["Reviewer A", "Reviewer B"], tieBreaker: "Reviewer C", reportedByBoth: set.key.reportedByBoth });
    expect(Object.fromEntries(merged.issues.map((issue) => [issue.id, issue.outcome]))).toEqual({
      [A1]: "valid_extra",
      [A2]: "false_positive",
      [A3]: "valid_extra",
      [V1]: "missed",
      [V2]: "vendor_not_real",
      [B1]: "out_of_scope",
    });
    expect(merged.issues.find((issue) => issue.id === A3)).toMatchObject({ choices: ["real", "not_real"], tieBreak: "real", source: "agent", findingId: `run-1-${A3}`, verdict: "suspected_failure" });
    expect(merged.issues.find((issue) => issue.id === A1)!.tieBreak).toBeUndefined();
    // The notes stay in the reviewers' files; the merged file holds outcomes only.
    expect(readFileSync(file, "utf8")).not.toContain("synthetic");
  });

  it("counts an issue once under each of its criteria, and once in the total", async () => {
    const set = fullSet();
    const { out } = await run(["--key", set.keyFile, set.fileA, set.fileB, "--tie-break", set.fileC]);
    //                          valid  fp  missed  both  vendor-not-real  out  not-settled
    expect(tableRows(out)).toEqual({
      "1.3.1": [1, 1, 0, 1, 0, 0, 0], // A1, A2 and the issue both reported
      "1.4.11": [0, 0, 0, 0, 1, 0, 0],
      "2.4.3": [1, 0, 0, 0, 0, 0, 0],
      "4.1.2": [0, 1, 0, 0, 0, 0, 0], // A2 again
      "4.1.3": [0, 0, 1, 0, 0, 1, 0],
      Total: [2, 1, 1, 1, 1, 1, 0], // A2 once
    });
  });

  it("orders the criteria by number, not as text", () => {
    const dir = tempDir();
    const theKey = key([vendorOnly("i-ccccc1", ["1.4.11"]), vendorOnly("i-ccccc2", ["1.4.3"]), vendorOnly("i-ccccc3", ["10.1.1"]), vendorOnly("i-ccccc4", ["2.1.1"])]);
    const choices = { "i-ccccc1": "real", "i-ccccc2": "real", "i-ccccc3": "real", "i-ccccc4": "real" } as const;
    const result = merge({ keyFile: write(dir, "key.json", theKey), judgmentFiles: [write(dir, "a.json", judgments("A", choices)), write(dir, "b.json", judgments("B", choices))] });
    expect(result.summary.criteria.map((row) => row.id)).toEqual(["1.4.3", "1.4.11", "2.1.1", "10.1.1"]);
  });

  it("leaves a vendor issue judged not real out of recall, and out of false positives", () => {
    const dir = tempDir();
    const theKey = key([vendorOnly(V1), vendorOnly(V2), agent(A1, "confirmed_failure")], [reportedByBoth("run-1-f9", "suspected_failure")]);
    const choices = { [V1]: "not_real", [V2]: "real", [A1]: "real" } as const;
    const { summary } = merge({ keyFile: write(dir, "key.json", theKey), judgmentFiles: [write(dir, "a.json", judgments("A", choices)), write(dir, "b.json", judgments("B", choices))] });
    expect(summary.total).toMatchObject({ vendor_not_real: 1, false_positive: 0, missed: 1, reported_by_both: 1 });
    // Adjudicated, in-scope vendor issues: the missed one and the one both reported, not the one that isn't real.
    expect(summary.recall).toEqual({ hits: 1, of: 2, ratio: 0.5 });
    expect(summary.precision.confirmed).toEqual({ hits: 1, of: 1, ratio: 1 });
    expect(summary.precision.suspected).toEqual({ hits: 1, of: 1, ratio: 1 });
  });

  it("prints precision per verdict, and n/a for a verdict nothing in scope has", async () => {
    const dir = tempDir();
    const theKey = key([agent(A1, "confirmed_failure"), agent(A2, "confirmed_failure"), agent(A3, "suspected_failure"), vendorOnly(V1)]);
    const choices = { [A1]: "real", [A2]: "not_real", [A3]: "out_of_scope", [V1]: "out_of_scope" } as const;
    const { code, out } = await run(["--key", write(dir, "key.json", theKey), write(dir, "a.json", judgments("A", choices)), write(dir, "b.json", judgments("B", choices))]);
    expect(code).toBe(EXIT.ok);
    expect(out.slice(-5, -2)).toEqual([
      "Precision of confirmed failures: 1 of 2 (50.0%), target 95.0%: not met",
      "Precision of suspected failures: n/a, no suspected failure was judged in scope (target 70.0%)",
      "Recall against the vendor: n/a, no vendor issue was judged real and in scope (target 80.0%)",
    ]);
  });

  it("counts a target as met only at or above it", () => {
    const dir = tempDir();
    const ids = Array.from({ length: 20 }, (_, index) => `i-p${String(index).padStart(5, "0")}`);
    const theKey = key(ids.map((id) => agent(id, "confirmed_failure")));
    // 19 of 20 is exactly 95%.
    const choices = Object.fromEntries(ids.map((id, index) => [id, index === 0 ? "not_real" : "real"])) as Record<string, Choice>;
    const { summary } = merge({ keyFile: write(dir, "key.json", theKey), judgmentFiles: [write(dir, "a.json", judgments("A", choices)), write(dir, "b.json", judgments("B", choices))] });
    expect(summary.precision.confirmed).toEqual({ hits: 19, of: 20, ratio: 0.95 });
    expect(metricLines(summary)[0]).toBe("Precision of confirmed failures: 19 of 20 (95.0%), target 95.0%: met");
  });

  it("without disagreements, needs no tie-break and prints no tie-break line", async () => {
    const dir = tempDir();
    const theKey = key([vendorOnly(V1)]);
    const { code, out } = await run(["--key", write(dir, "key.json", theKey), write(dir, "a.json", judgments("A", { [V1]: "real" })), write(dir, "b.json", judgments("B", { [V1]: "real" }))]);
    expect(code).toBe(EXIT.ok);
    expect(out.slice(0, 3)).toEqual([`Set ${SET}: 1 issue, reviewers A and B`, "Agreed: 1 of 1 (100.0%)", "Disagreed: 0"]);
    expect(out[3]).toBe("");
  });

  it("writes the merged file where --out says, outside the repo", async () => {
    const set = fullSet();
    const out = join(tempDir(), "outcomes.json");
    const result = await run(["--key", set.keyFile, set.fileA, set.fileB, "--tie-break", set.fileC, "--out", out]);
    expect(result.code).toBe(EXIT.ok);
    expect(result.out.at(-1)).toBe(`Merged file: ${out}`);
    expect(existsSync(join(set.dir, mergedFileName(SET)))).toBe(false);
    mergedSchema.parse(JSON.parse(readFileSync(out, "utf8")));
  });

  it("takes control characters out of a reviewer's name before printing or writing it", async () => {
    const dir = tempDir();
    const theKey = key([vendorOnly(V1)]);
    const { out } = await run(["--key", write(dir, "key.json", theKey), write(dir, "a.json", judgments("A\u001b[2J", { [V1]: "real" })), write(dir, "b.json", judgments("B", { [V1]: "real" }))]);
    expect(out[0]).toBe(`Set ${SET}: 1 issue, reviewers A [2J and B`);
    expect(readFileSync(join(dir, mergedFileName(SET)), "utf8")).not.toContain("\\u001b");
  });
});

describe("adjudicate merge: refusals (exit 1, and only success exits 0)", () => {
  async function refused(args: string[], message: string, dir: string) {
    const result = await run(args);
    expect(result.code).toBe(EXIT.refused);
    expect(result.err.at(-1)).toBe(message);
    expect(existsSync(join(dir, mergedFileName(SET)))).toBe(false);
    return result;
  }

  it("Ties not settled: prints the counts and the table, says how many still need a tie-break and writes nothing", async () => {
    const set = fullSet();
    const result = await refused(["--key", set.keyFile, set.fileA, set.fileB], "2 issues still need a tie-break. Build a tie-break page from them, then merge again.", set.dir);
    expect(result.out.slice(0, 4)).toEqual([
      `Set ${SET}: 6 issues, reviewers Reviewer A and Reviewer B`,
      "Agreed: 4 of 6 (66.7%)",
      `Disagreed: 2 — ${A3}, ${B1}`,
      "Settled by tie-break: 0 of 2",
    ]);
    expect(tableRows(result.out).Total).toEqual([1, 1, 1, 1, 1, 0, 2]);
    // No precision or recall from a set with open ties.
    expect(result.out.some((line) => line.startsWith("Precision"))).toBe(false);
  });

  it("Ties not settled: a tie-breaker who chooses a third way settles nothing", async () => {
    const set = fullSet();
    const third = write(set.dir, "adjudication-c2.json", judgments("Reviewer C", { [A3]: "out_of_scope", [B1]: "real" }));
    const result = await refused(["--key", set.keyFile, set.fileA, set.fileB, "--tie-break", third], "1 issue still needs a tie-break. Build a tie-break page from them, then merge again.", set.dir);
    expect(result.out).toContain("Settled by tie-break: 1 of 2");
  });

  it("Different sets: names both files and both sets", async () => {
    const set = fullSet();
    const other = write(set.dir, "adjudication-other.json", judgments("Reviewer B", { [A1]: "real" }, OTHER_SET));
    await refused(["--key", set.keyFile, set.fileA, other], `${other} is for set ${OTHER_SET} but ${set.fileA} is for set ${SET}. Nothing was merged.`, set.dir);
    await refused(["--key", set.keyFile, set.fileA, set.fileB, "--tie-break", other], `${other} is for set ${OTHER_SET} but ${set.fileA} is for set ${SET}. Nothing was merged.`, set.dir);
  });

  it("Issue lists don't match: a reviewer's file without a judgment for some issues", async () => {
    const set = fullSet();
    const short = write(set.dir, "adjudication-short.json", judgments("Reviewer B", { [A1]: "real", [A2]: "real", [A3]: "real", [V1]: "real" }));
    await refused(["--key", set.keyFile, set.fileA, short], `${short} has no judgment for 2 issues of set ${SET}: ${V2}, ${B1}. Nothing was merged.`, set.dir);
  });

  it("Issue lists don't match: a reviewer's file with an issue the set doesn't have", async () => {
    const set = fullSet();
    const choices = JSON.parse(readFileSync(set.fileB, "utf8")) as Adjudication;
    const long = write(set.dir, "adjudication-long.json", { ...choices, judgments: [...choices.judgments, { id: "i-xxxxx1", choice: "real" }] });
    await refused(["--key", set.keyFile, set.fileA, long], `${long} has judgments for 1 issue that aren't in set ${SET}: i-xxxxx1. Nothing was merged.`, set.dir);
  });

  it("Issue lists don't match: the tie-break must hold exactly the disagreed issues", async () => {
    const set = fullSet();
    const short = write(set.dir, "adjudication-c-short.json", judgments("Reviewer C", { [A3]: "real" }));
    await refused(["--key", set.keyFile, set.fileA, set.fileB, "--tie-break", short], `${short} has no judgment for 1 issue of set ${SET}: ${B1}. Nothing was merged.`, set.dir);
    const long = write(set.dir, "adjudication-c-long.json", judgments("Reviewer C", { [A3]: "real", [B1]: "real", [A1]: "not_real" }));
    await refused(["--key", set.keyFile, set.fileA, set.fileB, "--tie-break", long], `${long} has judgments for 1 issue that aren't ties in set ${SET}: ${A1}. Nothing was merged.`, set.dir);
  });

  it("Missing or wrong key: no key file, not JSON, not a key, or the key of another set", async () => {
    const set = fullSet();
    const message = `The key file doesn't match set ${SET}. Nothing was merged.`;
    const keys = [
      join(set.dir, "no-such-key.json"),
      write(set.dir, "key-broken.json", "{ not json"),
      write(set.dir, "key-wrong-format.json", judgments("A", {})),
      write(set.dir, "key-other-set.json", key(set.key.entries, set.key.reportedByBoth, OTHER_SET)),
    ];
    for (const keyFile of keys) await refused(["--key", keyFile, set.fileA, set.fileB, "--tie-break", set.fileC], message, set.dir);
  });

  it("refuses a judgments file that isn't one, naming it", async () => {
    const set = fullSet();
    const broken = write(set.dir, "adjudication-broken.json", "[]");
    const result = await run(["--key", set.keyFile, set.fileA, broken]);
    expect(result.code).toBe(EXIT.refused);
    expect(result.err.at(-1)).toMatch(new RegExp(`^The judgments file ${broken} is not valid: `));
    const missing = join(set.dir, "nope.json");
    await refused(["--key", set.keyFile, missing, set.fileB], `The judgments file ${missing} couldn't be read: ENOENT. Nothing was merged.`, set.dir);
  });

  it("refuses to write the merged file inside the repository, and reads nothing first", async () => {
    const set = fullSet();
    const inside = join(REPO, "packages", "adjudication", "merged.json");
    const result = await run(["--key", set.keyFile, set.fileA, set.fileB, "--tie-break", set.fileC, "--out", inside]);
    expect(result.code).toBe(EXIT.refused);
    expect(result.err).toEqual([expect.stringMatching(/^The merged file .*merged\.json is inside the repository/)]);
    expect(result.out).toEqual([]);
    expect(existsSync(inside)).toBe(false);
  });

  it("refuses a key or judgments file inside the repository", async () => {
    const set = fullSet();
    const insideKey = await run(["--key", join(REPO, "key.json"), set.fileA, set.fileB]);
    expect(insideKey.code).toBe(EXIT.refused);
    expect(insideKey.err[0]).toMatch(/^The key file .* is inside the repository/);
    const insideJudgments = await run(["--key", set.keyFile, join(REPO, "adjudication-a.json"), set.fileB]);
    expect(insideJudgments.code).toBe(EXIT.refused);
    expect(insideJudgments.err[0]).toMatch(/^The judgments file .* is inside the repository/);
  });

  it("never replaces a merged file", async () => {
    const set = fullSet();
    const args = ["--key", set.keyFile, set.fileA, set.fileB, "--tie-break", set.fileC];
    expect((await run(args)).code).toBe(EXIT.ok);
    const file = join(set.dir, mergedFileName(SET));
    const first = readFileSync(file, "utf8");
    const again = await run(args);
    expect(again.code).toBe(EXIT.refused);
    expect(again.err.at(-1)).toBe(`${file} already exists. Move it away, or give another path with --out. Nothing was merged.`);
    expect(readFileSync(file, "utf8")).toBe(first);
  });
});

describe("adjudicate merge: arguments (exit 2)", () => {
  it("reads --key, two reviewers' files, --tie-break and --out in any order", () => {
    expect(parseMergeArgs(["a.json", "--tie-break", "c.json", "b.json", "--key", "k.json"])).toEqual({ keyFile: "k.json", judgmentFiles: ["a.json", "b.json"], tieBreakFile: "c.json" });
    expect(parseMergeArgs(["--key", "k.json", "a.json", "b.json", "--out", "m.json"])).toEqual({ keyFile: "k.json", judgmentFiles: ["a.json", "b.json"], outFile: "m.json" });
  });

  it.each([
    [["a.json", "b.json"], "Missing --key."],
    [["--key", "k.json", "a.json"], "Give two reviewers' judgments files, not 1."],
    [["--key", "k.json", "a.json", "b.json", "c.json"], "Give two reviewers' judgments files, not 3."],
    [["--key", "k.json", "--key", "k2.json", "a.json", "b.json"], "--key is given twice."],
    [["--key", "k.json", "a.json", "b.json", "--tie-break"], "--tie-break needs a path."],
    [["--key", "k.json", "a.json", "b.json", "--force"], "Unknown argument: --force"],
  ])("%j: %s", async (args, message) => {
    const result = await run(args);
    expect(result.code).toBe(EXIT.usage);
    expect(result.err[0]).toBe(message);
  });
});


describe("the whole tie-break round: build, judge, tie-break build, merge", () => {
  /** A built set on disk, A's and B's files that disagree on its second and fourth issue, and the tie-break page from them. */
  function builtRound() {
    const outDir = join(tempDir(), "review");
    const result = build({ ...writeSources(), outDir, seed: SEED });
    if (result.status !== "built") throw new Error(result.message);
    const theKey = keySchema.parse(JSON.parse(readFileSync(result.key, "utf8")));
    const ids = theKey.entries.map((entry) => entry.id);
    const all = (choice: Choice) => Object.fromEntries(ids.map((id) => [id, choice]));
    const dir = tempDir();
    const fileA = write(dir, "adjudication-a.json", judgments("Reviewer A", all("real"), theKey.setId));
    const fileB = write(dir, "adjudication-b.json", judgments("Reviewer B", { ...all("real"), [ids[1]!]: "not_real", [ids[3]!]: "out_of_scope" }, theKey.setId));
    const tieBreak = buildTieBreak({ judgmentFiles: [fileA, fileB], keyFile: result.key });
    if (tieBreak.status !== "built") throw new Error(tieBreak.message);
    return { dir, keyFile: result.key, setId: theKey.setId, ids, ties: [ids[1]!, ids[3]!], fileA, fileB, page: readFileSync(tieBreak.page, "utf8") };
  }

  it("settles the ties with a tie-break file for exactly the page's issues, and exits 0", async () => {
    const round = builtRound();
    const onPage = [...round.page.matchAll(/<article class="issue"[^>]*aria-labelledby="(i-[0-9a-z]{6})">/g)].map((match) => match[1]);
    expect(onPage).toEqual(round.ties);
    const fileC = write(round.dir, "adjudication-c.json", judgments("Reviewer C", { [round.ties[0]!]: "real", [round.ties[1]!]: "out_of_scope" }, round.setId));
    const { code, out } = await run(["--key", round.keyFile, round.fileA, round.fileB, "--tie-break", fileC]);
    expect(code).toBe(EXIT.ok);
    expect(out).toContain("Settled by tie-break: 2 of 2");
    expect(out.at(-1)).toBe(`Merged file: ${join(dirname(round.keyFile), mergedFileName(round.setId))}`);
  });

  it("refuses a tie-break file judged on the first page instead, naming the issues that aren't ties", async () => {
    const round = builtRound();
    const settled = round.ids.filter((id) => !round.ties.includes(id));
    const fileC = write(round.dir, "adjudication-c.json", judgments("Reviewer C", Object.fromEntries(round.ids.map((id) => [id, "real" as Choice])), round.setId));
    const { code, err } = await run(["--key", round.keyFile, round.fileA, round.fileB, "--tie-break", fileC]);
    expect(code).toBe(EXIT.refused);
    expect(err.at(-1)).toBe(`${fileC} has judgments for 3 issues that aren't ties in set ${round.setId}: ${settled.join(", ")}. Nothing was merged.`);
    expect(existsSync(join(dirname(round.keyFile), mergedFileName(round.setId)))).toBe(false);
  });
});
