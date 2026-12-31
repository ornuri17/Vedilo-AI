// npm run adjudicate -- recall <merged files…>
// npm run adjudicate -- recall --reference <reference-set.json>
//
// The share of a real page's known violations Vedilo found (feature #73, card D), from the merged
// files of the blind review of each reference page. A known violation is an issue of the person's
// audit that the review judged real and in scope: a vendor issue matched to a confirmed or suspected
// finding counts as found, a real one Vedilo didn't report (or only as inconclusive) as missed. A
// vendor issue judged not real or out of scope is not a known violation and is only counted aside.
// The precision of the extra findings is the share of Vedilo's findings outside the audit that the
// review judged real, out of those it judged in scope.
//
// It prints recall overall and per criterion and the precision of the extras, and no target line:
// the target for recall of known violations is Or's to set. These numbers measure real pages
// against a person's audit, never the seeded fixtures (CLAUDE.md, "How we measure it").

import { scrubReportText } from "@vedilo/reporting";
import { EXIT, type Command, type ExitCode, type Output } from "./command.ts";
import { byCriterion, readJson } from "./merge.ts";
import { RepoPathError, refuseInsideRepo, toolRepoRoot } from "./paths.ts";
import { ReferenceSetError, printable, readReferenceSet } from "./reference.ts";
import { FormatError, mergedSchema, parseFormat, type Merged } from "./schema.ts";

export const RECALL_USAGE = "npm run adjudicate -- recall <merged file>… | --reference <reference-set.json>";

/** Merged files that can't be added up: one with an unsettled issue, or one set given twice. */
export class RecallError extends Error {
  override name = "RecallError";
}

export interface RecallCounts {
  /** The audit's issues judged real and in scope. */
  known: number;
  /** Of those, the ones Vedilo reported as a confirmed or suspected finding. */
  found: number;
  /** Vedilo's findings outside the audit that were judged in scope. */
  extras: number;
  /** Of those, the ones judged real. */
  validExtras: number;
}

const zero = (): RecallCounts => ({ known: 0, found: 0, extras: 0, validExtras: 0 });

export interface RecallPage {
  /** The reference page's label, or the merged file's path when no index was given. */
  label: string;
  setId: string;
  counts: RecallCounts;
}

export interface RecallSummary {
  pages: RecallPage[];
  /** One row per WCAG criterion, in criterion order. An issue counts once under each of its criteria. */
  criteria: { id: string; counts: RecallCounts }[];
  /** Each issue once. */
  total: RecallCounts;
  /** The audit's issues that are not known violations: judged not real, or out of scope. Agent findings out of scope too. */
  leftOut: { vendorNotReal: number; outOfScope: number };
}

/**
 * Adds up the merged files of the reference pages. Refuses a file with an issue not settled, since
 * an unsettled vendor issue may or may not be a known violation, and a set given twice.
 */
export function recallOf(files: readonly { label: string; merged: Merged }[]): RecallSummary {
  const rows = new Map<string, RecallCounts>();
  const total = zero();
  const leftOut = { vendorNotReal: 0, outOfScope: 0 };
  const seen = new Map<string, string>();
  const pages = files.map(({ label, merged }): RecallPage => {
    const earlier = seen.get(merged.setId);
    if (earlier !== undefined) throw new RecallError(`${label} and ${earlier} are both set ${merged.setId}; each page counts once. Nothing was counted.`);
    seen.set(merged.setId, label);
    const unsettled = merged.issues.filter((issue) => issue.outcome === null).length;
    if (unsettled > 0) {
      throw new RecallError(`${label} has ${unsettled} ${unsettled === 1 ? "issue" : "issues"} not settled. Break the ties and merge again. Nothing was counted.`);
    }
    const counts = zero();
    const rowOf = (id: string) => {
      const row = rows.get(id) ?? zero();
      rows.set(id, row);
      return row;
    };
    // The page and the total count each issue once, and every criterion it names counts it too.
    const add = (criteria: readonly string[], fields: readonly (keyof RecallCounts)[]) => {
      for (const target of [counts, total, ...[...new Set(criteria)].map(rowOf)]) {
        for (const field of fields) target[field] += 1;
      }
    };
    for (const issue of merged.issues) {
      if (issue.outcome === "missed") add(issue.criteria, ["known"]);
      else if (issue.outcome === "valid_extra") add(issue.criteria, ["extras", "validExtras"]);
      else if (issue.outcome === "false_positive") add(issue.criteria, ["extras"]);
      else if (issue.outcome === "vendor_not_real") leftOut.vendorNotReal += 1;
      else if (issue.outcome === "out_of_scope") leftOut.outOfScope += 1;
    }
    for (const both of merged.reportedByBoth) add(both.criteria, ["known", "found"]);
    return { label, setId: merged.setId, counts };
  });
  return {
    pages,
    criteria: [...rows].sort(([left], [right]) => byCriterion(left, right)).map(([id, counts]) => ({ id, counts })),
    total,
    leftOut,
  };
}

// ----- printing -----------------------------------------------------------------------------

/** One decimal, as the merge and the benchmark print their metrics. */
const percent = (hits: number, of: number) => `${((hits / of) * 100).toFixed(1)}%`;
const share = (hits: number, of: number) => `${hits} of ${of} (${percent(hits, of)})`;

export const NO_KNOWN = "no known violations";
export const NO_EXTRAS = "no extra findings";

function pageLine({ label, setId, counts }: RecallPage): string {
  const recall = counts.known === 0 ? NO_KNOWN : `${counts.found} of ${counts.known} known violations found`;
  const precision = counts.extras === 0 ? NO_EXTRAS : `${counts.validExtras} of ${counts.extras} extra findings real`;
  return `${printable(label)} (${setId}): ${recall}; ${precision}`;
}

/** The table per WCAG criterion and its total row. A criterion with nothing to count says so, never 0% or 100%. */
export function recallTableLines(summary: RecallSummary): string[] {
  const header = ["Criterion", "Known", "Found", "Recall", "Extras", "Real", "Precision"];
  const row = (label: string, { known, found, extras, validExtras }: RecallCounts) => [
    label,
    String(known),
    String(found),
    known === 0 ? NO_KNOWN : percent(found, known),
    String(extras),
    String(validExtras),
    extras === 0 ? NO_EXTRAS : percent(validExtras, extras),
  ];
  const rows = [header, ...summary.criteria.map((criterion) => row(criterion.id, criterion.counts)), row("Total", summary.total)];
  const widths = header.map((_, index) => Math.max(...rows.map((cells) => cells[index]!.length)));
  const line = (cells: string[]) => cells.map((cell, index) => (index === 0 ? cell.padEnd(widths[index]!) : cell.padStart(widths[index]!))).join(" | ");
  return [line(rows[0]!), widths.map((width) => "-".repeat(width)).join("-|-"), ...rows.slice(1).map(line)];
}

export function recallLines(summary: RecallSummary, notCounted: readonly string[] = []): string[] {
  const { total, leftOut } = summary;
  const lines = [
    `Reference set: ${summary.pages.length} ${summary.pages.length === 1 ? "page" : "pages"}, measured against a person's audit of each page`,
    ...summary.pages.map((page) => `  ${pageLine(page)}`),
  ];
  for (const label of notCounted) lines.push(`  Not counted: ${printable(label)} has no merged file yet`);
  lines.push(
    "",
    "Known violations are the audit's issues the blind review judged real and in scope.",
    `Left out: ${leftOut.vendorNotReal} audit ${leftOut.vendorNotReal === 1 ? "issue" : "issues"} judged not real, ${leftOut.outOfScope} ${leftOut.outOfScope === 1 ? "issue" : "issues"} judged out of scope.`,
    "",
    ...recallTableLines(summary),
    "",
    `Recall of known violations: ${total.known === 0 ? `n/a, ${NO_KNOWN}` : share(total.found, total.known)}`,
    `Precision of the extra findings: ${total.extras === 0 ? `n/a, ${NO_EXTRAS}` : share(total.validExtras, total.extras)}`,
  );
  return lines;
}

// ----- the command --------------------------------------------------------------------------

export type RecallArgs = { mergedFiles: string[] } | { referenceFile: string };

/** The merged files, or the index to take them from, or what is wrong with the arguments. */
export function parseRecallArgs(args: string[]): RecallArgs | { error: string } {
  if (args[0] === "--reference") {
    if (args.length === 1) return { error: "--reference needs a path." };
    if (args.length > 2) return { error: "Give either --reference or merged files, not both." };
    return { referenceFile: args[1]! };
  }
  const flag = args.find((arg) => arg.startsWith("--"));
  if (flag === "--reference") return { error: "Give either --reference or merged files, not both." };
  if (flag !== undefined) return { error: `Unknown argument: ${flag}` };
  if (args.length === 0) return { error: "Give at least one merged file, or --reference." };
  return { mergedFiles: args };
}

/** A merged file at a path already checked against the repository. */
function readMerged(file: string): Merged {
  const read = readJson(file);
  if (!read.ok) throw new RecallError(`The merged file ${file} ${read.reason}. Nothing was counted.`);
  return parseFormat(mergedSchema, read.value, `The merged file ${file}`);
}

export interface RecallOptions {
  args: RecallArgs;
  /** The repository to keep the files out of; by default the one this tool runs from. */
  root?: string | null;
}

/** Reads the merged files, given or from the index, and adds them up. Throws for refused input. */
export function recall({ args, root = toolRepoRoot() }: RecallOptions): { summary: RecallSummary; notCounted: string[] } {
  if ("mergedFiles" in args) {
    // Every path is checked before any file is read.
    const files = args.mergedFiles.map((path) => refuseInsideRepo(path, "merged file", root));
    return { summary: recallOf(files.map((file) => ({ label: file, merged: readMerged(file) }))), notCounted: [] };
  }
  const set = readReferenceSet(args.referenceFile, root);
  const merged = set.pages.filter((page) => page.merged !== undefined);
  if (merged.length === 0) throw new RecallError(`No page of the reference set ${set.file} has a merged file yet. Nothing was counted.`);
  return {
    summary: recallOf(merged.map((page) => ({ label: page.label, merged: readMerged(page.merged!) }))),
    notCounted: set.pages.filter((page) => page.merged === undefined).map((page) => page.label),
  };
}

const REFUSED = [RecallError, ReferenceSetError, FormatError, RepoPathError];

export const recallCommand: Command = async (args: string[], output: Output): Promise<ExitCode> => {
  const parsed = parseRecallArgs(args);
  if ("error" in parsed) {
    output.err(parsed.error);
    output.err(`usage: ${RECALL_USAGE}`);
    return EXIT.usage;
  }
  let result: ReturnType<typeof recall>;
  try {
    result = recall({ args: parsed });
  } catch (error) {
    if (REFUSED.some((kind) => error instanceof kind)) {
      output.err(printable((error as Error).message));
      return EXIT.refused;
    }
    throw error;
  }
  // Labels and paths are already printable; scrubbing each whole line as well keeps every printed string scrubbed.
  for (const line of recallLines(result.summary, result.notCounted)) output.out(scrubReportText(line));
  return EXIT.ok;
};
