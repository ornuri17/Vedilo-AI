// npm run adjudicate -- merge --key <key.json> <A.json> <B.json> [--tie-break <C.json>] [--out <merged.json>]
//
// Turns two reviewers' judgments, and a tie-breaker's for the issues they disagree on, into the
// protocol's outcomes ("Adjudication protocol" in docs/poc-spec.md). The page offers three choices
// because a reviewer doesn't know who reported an issue; the key does, and maps each choice to an
// outcome (decision 0035). It prints the agreement, a table per WCAG criterion and the precision
// and recall lines of the spec's pass targets, and writes ally-ai.adjudication-merged/v1 outside the
// repository. The copy is the designer's "Merge command (CLI copy)" on #26.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { scrubReportText } from "@ally-ai/reporting";
import { EXIT, type Command, type ExitCode, type Output } from "./command.ts";
import { RepoPathError, refuseInsideRepo, toolRepoRoot } from "./paths.ts";
import {
  FormatError,
  MERGED_FORMAT,
  adjudicationSchema,
  keySchema,
  mergedSchema,
  parseFormat,
  type Adjudication,
  type AdjudicationKey,
  type Choice,
  type KeyEntry,
  type Merged,
  type Outcome,
  type Source,
} from "./schema.ts";

export const MERGE_USAGE =
  "npm run adjudicate -- merge --key <key.json> <judgments A.json> <judgments B.json> [--tie-break <judgments C.json>] [--out <merged.json>]";

/** The spec's pass targets ("Pass targets" in docs/poc-spec.md). Printed beside the numbers, never changed here. */
export const TARGETS = { confirmed: 0.95, suspected: 0.7, recall: 0.8 } as const;

/**
 * Input the merge, or the tie-break build that reads the same files, refuses. The message is for Or,
 * ends with what wasn't done ("Nothing was merged." or "Nothing was built."), and exits 1.
 */
export class MergeError extends Error {
  override name = "MergeError";
}

/** The end of a refused message: the merge and the tie-break build check the same files. */
export type NothingDone = "Nothing was merged." | "Nothing was built.";
const NOT_MERGED: NothingDone = "Nothing was merged.";

// ----- the outcomes -------------------------------------------------------------------------

/**
 * The protocol outcome of a settled choice (the tech lead's mapping on #26). The agent's findings
 * become a valid extra or a false positive; an issue the vendor reported, alone or with an
 * inconclusive result of the agent, becomes missed when it is real. A vendor issue that isn't real
 * gets its own outcome, so "false positive" only ever counts the agent's findings.
 */
export function outcomeOf(source: Source, choice: Choice): Outcome {
  if (choice === "out_of_scope") return "out_of_scope";
  if (source === "agent") return choice === "real" ? "valid_extra" : "false_positive";
  return choice === "real" ? "missed" : "vendor_not_real";
}

/**
 * The ids of the issues two reviewers judged differently, in page order (the key's). Both files
 * must already hold a judgment for every issue of the key (checkJudgments); the tie-break build
 * (build.ts) makes its page from this list.
 */
export function disagreements(key: AdjudicationKey, a: Adjudication, b: Adjudication): string[] {
  const choicesOf = (file: Adjudication) => new Map(file.judgments.map((judgment) => [judgment.id, judgment.choice]));
  const choicesA = choicesOf(a);
  const choicesB = choicesOf(b);
  return key.entries.filter((entry) => choicesA.get(entry.id) !== choicesB.get(entry.id)).map((entry) => entry.id);
}

// ----- checking the files against each other ------------------------------------------------

const issueCount = (count: number) => `${count} ${count === 1 ? "issue" : "issues"}`;

/**
 * Refuses a judgments file that doesn't hold exactly `ids`: the designer's message for the ones it
 * lacks, and one in the same words for ones it has that it shouldn't (`what` says what those are).
 */
export function checkJudgments(file: Adjudication, label: string, ids: readonly string[], what: "in set" | "ties in set", nothing: NothingDone = NOT_MERGED): void {
  const wanted = new Set(ids);
  const judged = new Set(file.judgments.map((judgment) => judgment.id));
  const missing = ids.filter((id) => !judged.has(id));
  if (missing.length > 0) {
    throw new MergeError(`${label} has no judgment for ${issueCount(missing.length)} of set ${file.setId}: ${missing.join(", ")}. ${nothing}`);
  }
  const extra = file.judgments.map((judgment) => judgment.id).filter((id) => !wanted.has(id));
  if (extra.length > 0) {
    throw new MergeError(`${label} has judgments for ${issueCount(extra.length)} that aren't ${what} ${file.setId}: ${extra.join(", ")}. ${nothing}`);
  }
}

function sameSet(file: Adjudication, label: string, first: Adjudication, firstLabel: string, nothing: NothingDone = NOT_MERGED): void {
  if (file.setId !== first.setId) throw new MergeError(`${label} is for set ${file.setId} but ${firstLabel} is for set ${first.setId}. ${nothing}`);
}

export const keyMismatch = (setId: string, nothing: NothingDone = NOT_MERGED) => `The key file doesn't match set ${setId}. ${nothing}`;

// ----- counting -----------------------------------------------------------------------------

/** The table's columns, in order: the four protocol outcomes, the two the key adds, and the ties. */
export const COLUMNS = [
  { name: "Valid extra", count: "valid_extra" },
  { name: "False positive", count: "false_positive" },
  { name: "Missed", count: "missed" },
  { name: "Reported by both", count: "reported_by_both" },
  { name: "Vendor not real", count: "vendor_not_real" },
  { name: "Out of scope", count: "out_of_scope" },
  { name: "Not settled", count: "not_settled" },
] as const;
export type Count = (typeof COLUMNS)[number]["count"];
export type Counts = Record<Count, number>;

const zero = (): Counts => ({ valid_extra: 0, false_positive: 0, missed: 0, reported_by_both: 0, vendor_not_real: 0, out_of_scope: 0, not_settled: 0 });

/** A share and what it is of. `ratio` is null when nothing was judged that counts. */
export interface Share {
  hits: number;
  of: number;
  ratio: number | null;
}
const share = (hits: number, of: number): Share => ({ hits, of, ratio: of === 0 ? null : hits / of });

export interface MergeSummary {
  setId: string;
  reviewers: [string, string];
  tieBreaker?: string;
  /** Issues on the page. */
  issues: number;
  agreed: number;
  disagreed: string[];
  settledByTieBreak: number;
  /** Vendor issues matched to a confirmed or suspected finding: never on the page, counted as found. */
  reportedByBoth: number;
  /** One row per WCAG criterion, in criterion order. An issue counts once under each of its criteria. */
  criteria: { id: string; counts: Counts }[];
  /** Each issue once. */
  total: Counts;
  /** Valid extra and reported by both, of those plus false positives, per verdict. Out of scope is left out. */
  precision: { confirmed: Share; suspected: Share };
  /** Reported by both, of those plus missed: the adjudicated, in-scope vendor issues. "Vendor not real" is left out. */
  recall: Share;
}

export type MergeResult =
  | { status: "merged"; summary: MergeSummary; file: string }
  | { status: "unsettled"; summary: MergeSummary; message: string };

/** Orders WCAG criterion numbers as numbers: 1.4.3 before 1.4.11. */
export const byCriterion = (left: string, right: string) => {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  return a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;
};

function summarize(key: AdjudicationKey, merged: Merged["issues"], parts: Omit<MergeSummary, "criteria" | "total" | "precision" | "recall" | "reportedByBoth">): MergeSummary {
  const rows = new Map<string, Counts>();
  const total = zero();
  const precision = { confirmed: { hits: 0, of: 0 }, suspected: { hits: 0, of: 0 } };
  const recall = { hits: 0, of: 0 };
  const add = (criteria: readonly string[], count: Count) => {
    for (const id of new Set(criteria)) {
      const row = rows.get(id) ?? zero();
      row[count] += 1;
      rows.set(id, row);
    }
    total[count] += 1;
  };
  const precisionOf = (verdict: KeyEntry["verdict"]) => (verdict === "confirmed_failure" ? precision.confirmed : verdict === "suspected_failure" ? precision.suspected : null);

  for (const issue of merged) {
    add(issue.criteria, issue.outcome ?? "not_settled");
    const verdictShare = issue.source === "agent" ? precisionOf(issue.verdict) : null;
    if (verdictShare && (issue.outcome === "valid_extra" || issue.outcome === "false_positive")) {
      verdictShare.of += 1;
      if (issue.outcome === "valid_extra") verdictShare.hits += 1;
    }
    if (issue.outcome === "missed") recall.of += 1;
  }
  for (const both of key.reportedByBoth) {
    add(both.criteria, "reported_by_both");
    const verdictShare = precisionOf(both.verdict)!;
    verdictShare.of += 1;
    verdictShare.hits += 1;
    recall.of += 1;
    recall.hits += 1;
  }
  return {
    ...parts,
    reportedByBoth: key.reportedByBoth.length,
    criteria: [...rows].sort(([left], [right]) => byCriterion(left, right)).map(([id, counts]) => ({ id, counts })),
    total,
    precision: { confirmed: share(precision.confirmed.hits, precision.confirmed.of), suspected: share(precision.suspected.hits, precision.suspected.of) },
    recall: share(recall.hits, recall.of),
  };
}

// ----- reading and merging ------------------------------------------------------------------

export function readJson(path: string): { ok: true; value: unknown } | { ok: false; reason: string } {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    return { ok: false, reason: `couldn't be read: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}` };
  }
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, reason: "is not JSON" };
  }
}

function readJudgments(path: string, nothing: NothingDone): Adjudication {
  const read = readJson(path);
  if (!read.ok) throw new MergeError(`The judgments file ${path} ${read.reason}. ${nothing}`);
  return parseFormat(adjudicationSchema, read.value, `The judgments file ${path}`);
}

/** The key, or the designer's "Missing or wrong key" message for a key that is missing, broken or for another set. */
function readKey(path: string, setId: string, nothing: NothingDone): AdjudicationKey {
  const read = readJson(path);
  const key = read.ok ? keySchema.safeParse(read.value) : null;
  if (!key?.success || key.data.setId !== setId) throw new MergeError(keyMismatch(setId, nothing));
  return key.data;
}

/** The key and the two reviewers' files of one set, checked against each other, and the issues they disagree on. */
export interface FirstRound {
  key: AdjudicationKey;
  a: Adjudication;
  b: Adjudication;
  /** In page order (disagreements()). */
  disagreed: string[];
}

/**
 * Reads the key and the two reviewers' files, refuses them unless they are for one set and each
 * holds exactly one judgment per issue of the key, and finds the ties. The merge and the tie-break
 * build both start here, so both refuse the same files with the same words. The paths must already
 * be checked against the repository (refuseInsideRepo).
 */
export function readFirstRound(keyFile: string, [fileA, fileB]: readonly [string, string], nothing: NothingDone): FirstRound {
  const a = readJudgments(fileA, nothing);
  const b = readJudgments(fileB, nothing);
  sameSet(b, fileB, a, fileA, nothing);
  const key = readKey(keyFile, a.setId, nothing);
  const ids = key.entries.map((entry) => entry.id);
  checkJudgments(a, fileA, ids, "in set", nothing);
  checkJudgments(b, fileB, ids, "in set", nothing);
  return { key, a, b, disagreed: disagreements(key, a, b) };
}

/** A name typed by a reviewer, safe for the console and the merged file: scrubbed, with control characters taken out. */
const cleanName = (name: string) => scrubReportText(name).replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim() || "(no name)";

export const mergedFileName = (setId: string) => `adjudication-merged-${setId}.json`;

export interface MergeOptions {
  keyFile: string;
  /** The two reviewers' files, in the order their choices are recorded. */
  judgmentFiles: [string, string];
  /** The tie-breaker's file, holding exactly the issues A and B disagree on. */
  tieBreakFile?: string;
  /** Where to write the merged file; by default adjudication-merged-<set>.json beside the key. */
  outFile?: string;
  /** The repository to keep the files out of; by default the one this tool runs from. */
  root?: string | null;
  /** When the merge happened; now by default. */
  now?: Date;
}

/**
 * Reads and checks the files, maps every settled choice to its outcome and counts them. Writes the
 * merged file only when every issue is settled. Throws MergeError, FormatError or RepoPathError for
 * refused input, before anything is written.
 */
export function merge(options: MergeOptions): MergeResult {
  const root = options.root === undefined ? toolRepoRoot() : options.root;
  // Every path is checked before anything is read, so a refused merge touches nothing.
  const keyFile = refuseInsideRepo(options.keyFile, "key file", root);
  const [fileA, fileB] = options.judgmentFiles.map((file) => refuseInsideRepo(file, "judgments file", root)) as [string, string];
  const fileC = options.tieBreakFile === undefined ? undefined : refuseInsideRepo(options.tieBreakFile, "judgments file", root);
  const outFile = options.outFile === undefined ? undefined : refuseInsideRepo(options.outFile, "merged file", root);

  const { key, a, b, disagreed } = readFirstRound(keyFile, [fileA, fileB], NOT_MERGED);
  // The tie-break must hold exactly the ties: one judgment more would be a judgment of an issue
  // the two reviewers already settled, one less a tie left open.
  const c = fileC === undefined ? undefined : readJudgments(fileC, NOT_MERGED);
  if (c) {
    sameSet(c, fileC!, a, fileA);
    checkJudgments(c, fileC!, disagreed, "ties in set");
  }

  const choiceIn = (file: Adjudication | undefined) => new Map(file?.judgments.map((judgment) => [judgment.id, judgment.choice]));
  const [choicesA, choicesB, choicesC] = [choiceIn(a), choiceIn(b), choiceIn(c)];
  let settledByTieBreak = 0;
  const issues: Merged["issues"] = key.entries.map((entry) => {
    const choiceA = choicesA.get(entry.id)!;
    const choiceB = choicesB.get(entry.id)!;
    const tieBreak = choicesC.get(entry.id);
    // A tie is settled when the tie-breaker sides with one reviewer: two of three. A third, different
    // choice settles nothing, so the issue goes to another tie-break instead of being guessed.
    let settled: Choice | null = choiceA === choiceB ? choiceA : null;
    if (settled === null && tieBreak !== undefined && (tieBreak === choiceA || tieBreak === choiceB)) {
      settled = tieBreak;
      settledByTieBreak += 1;
    }
    const { id, source, findingId, vendorId, verdict, rule, criteria } = entry;
    return {
      id,
      source,
      ...(findingId === undefined ? {} : { findingId }),
      ...(vendorId === undefined ? {} : { vendorId }),
      ...(verdict === undefined ? {} : { verdict }),
      ...(rule === undefined ? {} : { rule }),
      criteria,
      choices: [choiceA, choiceB],
      ...(tieBreak === undefined ? {} : { tieBreak }),
      outcome: settled === null ? null : outcomeOf(source, settled),
    };
  });

  const reviewers: [string, string] = [cleanName(a.reviewer), cleanName(b.reviewer)];
  const tieBreaker = c ? cleanName(c.reviewer) : undefined;
  const summary = summarize(key, issues, {
    setId: key.setId,
    reviewers,
    ...(tieBreaker === undefined ? {} : { tieBreaker }),
    issues: key.entries.length,
    agreed: key.entries.length - disagreed.length,
    disagreed,
    settledByTieBreak,
  });

  const unsettled = disagreed.length - settledByTieBreak;
  if (unsettled > 0) {
    return { status: "unsettled", summary, message: `${issueCount(unsettled)} still ${unsettled === 1 ? "needs" : "need"} a tie-break. Build a tie-break page from them, then merge again.` };
  }

  const merged = parseFormat(
    mergedSchema,
    {
      format: MERGED_FORMAT,
      setId: key.setId,
      mergedAt: (options.now ?? new Date()).toISOString(),
      reviewers,
      ...(tieBreaker === undefined ? {} : { tieBreaker }),
      issues,
      reportedByBoth: key.reportedByBoth,
    },
    "The merged result",
  );
  const file = outFile ?? join(dirname(keyFile), mergedFileName(key.setId));
  try {
    // "wx": outcomes that may already feed the benchmark are never replaced in silence.
    writeFileSync(file, `${JSON.stringify(merged, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new MergeError(`${file} already exists. Move it away, or give another path with --out. Nothing was merged.`);
    throw error;
  }
  return { status: "merged", summary, file };
}

// ----- printing -----------------------------------------------------------------------------

/** One decimal, as the benchmark prints its metrics (packages/benchmark/src/print.ts). */
const percent = (ratio: number) => `${(ratio * 100).toFixed(1)}%`;

/** The designer's success lines, without the table and the file. */
export function headerLines(summary: MergeSummary): string[] {
  const { setId, reviewers, tieBreaker, issues: n, agreed, disagreed, settledByTieBreak } = summary;
  const lines = [
    `Set ${setId}: ${issueCount(n)}, reviewers ${reviewers[0]} and ${reviewers[1]}${tieBreaker === undefined ? "" : `, tie-break ${tieBreaker}`}`,
    `Agreed: ${agreed} of ${n} (${percent(n === 0 ? 1 : agreed / n)})`,
    disagreed.length === 0 ? "Disagreed: 0" : `Disagreed: ${disagreed.length} — ${disagreed.join(", ")}`,
  ];
  if (disagreed.length > 0 || tieBreaker !== undefined) lines.push(`Settled by tie-break: ${settledByTieBreak} of ${disagreed.length}`);
  if (summary.reportedByBoth > 0) lines.push(`Reported by both sides, so not on the page: ${issueCount(summary.reportedByBoth)}`);
  return lines;
}

/** The table per WCAG criterion, with a total row that counts each issue once. Columns line up for a terminal. */
export function tableLines(summary: MergeSummary): string[] {
  const header = ["Criterion", ...COLUMNS.map((column) => column.name)];
  const row = (label: string, counts: Counts) => [label, ...COLUMNS.map((column) => String(counts[column.count]))];
  const rows = [header, ...summary.criteria.map((criterion) => row(criterion.id, criterion.counts)), row("Total", summary.total)];
  const widths = header.map((_, index) => Math.max(...rows.map((cells) => cells[index]!.length)));
  const line = (cells: string[]) => cells.map((cell, index) => (index === 0 ? cell.padEnd(widths[index]!) : cell.padStart(widths[index]!))).join(" | ");
  return [line(rows[0]!), widths.map((width) => "-".repeat(width)).join("-|-"), ...rows.slice(1).map(line)];
}

function shareLine(name: string, value: Share, target: number, none: string): string {
  if (value.ratio === null) return `${name}: n/a, ${none} (target ${percent(target)})`;
  return `${name}: ${value.hits} of ${value.of} (${percent(value.ratio)}), target ${percent(target)}: ${value.ratio >= target ? "met" : "not met"}`;
}

/** Precision per verdict and recall against the vendor, the spec's three adjudicated targets. */
export function metricLines(summary: MergeSummary): string[] {
  return [
    shareLine("Precision of confirmed failures", summary.precision.confirmed, TARGETS.confirmed, "no confirmed failure was judged in scope"),
    shareLine("Precision of suspected failures", summary.precision.suspected, TARGETS.suspected, "no suspected failure was judged in scope"),
    shareLine("Recall against the vendor", summary.recall, TARGETS.recall, "no vendor issue was judged real and in scope"),
  ];
}

// ----- the command --------------------------------------------------------------------------

export interface MergeArgs {
  keyFile: string;
  judgmentFiles: [string, string];
  tieBreakFile?: string;
  outFile?: string;
}

const FLAGS = { "--key": "keyFile", "--tie-break": "tieBreakFile", "--out": "outFile" } as const;
type Flag = keyof typeof FLAGS;

/** The paths, or what is wrong with the arguments. Flags take a path; the two other paths are the reviewers' files. */
export function parseMergeArgs(args: string[]): MergeArgs | { error: string } {
  const values: Partial<Record<(typeof FLAGS)[Flag], string>> = {};
  const files: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (!arg.startsWith("--")) {
      files.push(arg);
      continue;
    }
    if (!(arg in FLAGS)) return { error: `Unknown argument: ${arg}` };
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) return { error: `${arg} needs a path.` };
    const name = FLAGS[arg as Flag];
    if (values[name] !== undefined) return { error: `${arg} is given twice.` };
    values[name] = value;
    index += 1;
  }
  if (values.keyFile === undefined) return { error: "Missing --key." };
  if (files.length !== 2) return { error: `Give two reviewers' judgments files, not ${files.length}.` };
  return { keyFile: values.keyFile, judgmentFiles: [files[0]!, files[1]!], ...(values.tieBreakFile ? { tieBreakFile: values.tieBreakFile } : {}), ...(values.outFile ? { outFile: values.outFile } : {}) };
}

const REFUSED = [MergeError, FormatError, RepoPathError];

export const mergeCommand: Command = async (args: string[], output: Output): Promise<ExitCode> => {
  const parsed = parseMergeArgs(args);
  if ("error" in parsed) {
    output.err(parsed.error);
    output.err(`usage: ${MERGE_USAGE}`);
    return EXIT.usage;
  }
  let result: MergeResult;
  try {
    result = merge(parsed);
  } catch (error) {
    if (REFUSED.some((kind) => error instanceof kind)) {
      output.err((error as Error).message);
      return EXIT.refused;
    }
    throw error;
  }
  for (const line of headerLines(result.summary)) output.out(line);
  output.out("");
  for (const line of tableLines(result.summary)) output.out(line);
  if (result.status === "unsettled") {
    output.err(result.message);
    return EXIT.refused;
  }
  output.out("");
  for (const line of metricLines(result.summary)) output.out(line);
  output.out("");
  output.out(`Merged file: ${result.file}`);
  return EXIT.ok;
};
