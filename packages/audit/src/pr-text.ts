// The pull-request comment and job summary for a comparison of two runs (compareReports in
// packages/reporting), as Markdown. New confirmed findings come first, one per line with the rule id
// and an evidence path; new suspected and inconclusive ones are collapsed in <details>; then fixed,
// not checked and no longer run; then the standing line and the hidden marker github.ts finds the
// comment by.
//
// Page text (tree paths, names, text, and anything else that came out of report.json) goes in as
// inert data: scrubbed first, then folded to one line, backticks stripped, `<` and `@` replaced by
// full-width lookalikes, capped, and set in inline code. Scrubbing comes first because a replaced
// `@` hides an email from the scrubber and a cap can cut a token below the length it is found at.
// So page text never reaches the comment as HTML, never mentions anyone, renders no link or image,
// and can't hold the marker. The whole text gets the folder's scrub once more at the end.

import { posix } from "node:path";
import { STANDING_LINE, type ComparedFinding, type Comparison, type NotCheckedFinding, type ReportFinding, type ReportVerdict } from "@ally-ai/reporting";
import { NO_BASELINE } from "./cli.ts";
import { scrubDocument } from "./scrub.ts";
import { DEFAULT_REPORT_ROOT } from "./write.ts";

/** The hidden line github.ts finds its own comment by. Page text can't hold it: its `<` is replaced. */
export const PR_MARKER = "<!-- ally-ai:pr -->";
/** The most characters GitHub takes in a comment. */
export const MAX_TEXT = 65_536;
/** Past this many characters the lists stop at "and N more"; the rest is room for the closing lines. */
export const LIST_LIMIT = 60_000;
/** The most characters of one page value. */
export const VALUE_CAP = 120;

export const RENAME_NOTE = "Findings are matched on the element's tree path, so a control whose name or place changed shows as one fixed and one new finding.";

export const NOTHING_CHANGED = "No finding is new, fixed, not checked or no longer run.";

export interface PrTextOptions {
  /** The new run's folder of report folders, as the reader finds it; ally-ai-report by default. */
  reportFolder?: string;
  /**
   * Paragraphs of the caller's own Markdown, put before the standing line, such as the exit codes of
   * the team's tests (action.ts). Page text never goes in one unless it went through inert() first.
   */
  notes?: readonly string[];
}

// Characters a page could use to change how its text reads or renders: controls, and the
// bidirectional overrides that show text in another order than it is stored.
const INVISIBLE = /[\p{Cc}\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/gu;

/** A page value as inline code that Markdown and GitHub can't act on, or "(empty)". */
export function inert(value: string, cap = VALUE_CAP): string {
  const text = scrubDocument(value).replace(INVISIBLE, " ").replace(/\s+/g, " ").replace(/`/g, "").replace(/</g, "＜").replace(/@/g, "＠").trim();
  if (text === "") return "(empty)";
  const chars = [...text];
  return `\`${chars.length > cap ? `${chars.slice(0, cap - 1).join("").trimEnd()}…` : text}\``;
}

const VERDICT_WORD: Record<ReportVerdict, string> = { confirmed_failure: "confirmed", suspected_failure: "suspected", inconclusive: "inconclusive" };

/** Where the finding's first stored evidence file is, from the folder of report folders. */
function evidencePath(reportFolder: string, folder: string, finding: ReportFinding): string {
  const item = finding.evidence.find((entry) => entry.found);
  if (!item) {
    const first = finding.evidence[0]!;
    return `evidence not stored (${inert(first.found ? first.kind : first.note)})`;
  }
  const base = posix.join(reportFolder, folder, "evidence");
  const path = posix.join(base, finding.fixture, item.ref);
  // The ref and the call come from report.json; a ".." in them would point out of the folder.
  return path.startsWith(`${base}/`) ? `evidence ${inert(path, 400)}` : "evidence outside the report folder";
}

/** Rule, criteria and element of a finding, every value as inert code. */
function describe(finding: ReportFinding): string {
  const criteria = finding.criteria.map((criterion) => inert(criterion.id)).join(" and ");
  const element = finding.element ? `${inert(finding.element.role)} ${inert(finding.element.name)} at ${inert(finding.element.treePath)}` : "the whole page";
  return `${inert(finding.rule.id)} v${finding.rule.version}, WCAG ${criteria}, ${element}`;
}

/** One line of a finding: verdict, rule, criteria and element, then folder and call. */
export function findingLine({ folder, finding, was }: ComparedFinding, tail = ""): string {
  const moved = was ? ` (was ${VERDICT_WORD[was]})` : "";
  return `- **${VERDICT_WORD[finding.verdict]}**${moved} ${describe(finding)} in ${inert(folder)}, ${inert(finding.flowId)}${tail}`;
}

const newLine = (reportFolder: string) => (entry: ComparedFinding) => findingLine(entry, `; ${evidencePath(reportFolder, entry.folder, entry.finding)}`);
const notCheckedLine = (entry: NotCheckedFinding) => findingLine(entry, `: ${inert(entry.reason, 300)}`);

interface Section {
  open: string[];
  items: string[];
  close: string[];
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function heading(result: Comparison): string {
  const confirmed = result.newConfirmed > 0 ? plural(result.newConfirmed, "new confirmed finding") : "no new confirmed finding";
  return `### Ally AI: ${confirmed}${result.baseline ? "" : `. ${NO_BASELINE}`}`;
}

/** Cuts text to at most `max` characters at a line end, keeping the marker. Text that fits comes back as it is. */
export function capText(text: string, max = MAX_TEXT): string {
  if (text.length <= max) return text;
  const tail = `\n…cut at ${max} characters.\n${PR_MARKER}\n`;
  const room = text.slice(0, max - tail.length);
  const end = room.lastIndexOf("\n");
  return `${end > 0 ? room.slice(0, end) : room}${tail}`;
}

/** The comment and job summary text of a comparison, scrubbed, at most MAX_TEXT characters. */
export function prText(result: Comparison, options: PrTextOptions = {}): string {
  const reportFolder = posix.normalize(options.reportFolder ?? DEFAULT_REPORT_ROOT).replace(/\/+$/, "") || ".";
  const confirmed = result.new.filter(({ finding }) => finding.verdict === "confirmed_failure");
  const weaker = result.new.filter(({ finding }) => finding.verdict !== "confirmed_failure");
  const gone = [...result.foldersGone.map((folder) => `- ${inert(folder)}: not in the new run`), ...result.noLongerRun.map((entry) => findingLine(entry))];

  const sections: Section[] = [
    { open: [], items: confirmed.map(newLine(reportFolder)), close: [""] },
    { open: [`<details><summary>New suspected and inconclusive (${weaker.length})</summary>`, ""], items: weaker.map(newLine(reportFolder)), close: ["", "</details>", ""] },
    { open: [`**Fixed (${result.fixed.length})**`, ""], items: result.fixed.map((entry) => findingLine(entry)), close: [""] },
    { open: [`**Not checked, so not counted as fixed (${result.notChecked.length})**`, ""], items: result.notChecked.map(notCheckedLine), close: [""] },
    { open: [`**No longer run (${gone.length})**`, ""], items: gone, close: [""] },
  ].filter((section) => section.items.length > 0);

  const lines = [heading(result), ""];
  let length = lines.join("\n").length;
  const add = (line: string) => {
    lines.push(line);
    length += line.length + 1;
  };
  let omitted = 0;
  for (const section of sections) {
    const closing = section.close.join("\n").length + 1;
    const fits = (line: string) => length + line.length + 1 + closing <= LIST_LIMIT;
    if (omitted > 0 || !fits([...section.open, section.items[0]!].join("\n"))) {
      omitted += section.items.length;
      continue;
    }
    section.open.forEach(add);
    for (const item of section.items) {
      if (omitted === 0 && fits(item)) add(item);
      else omitted += 1;
    }
    section.close.forEach(add);
  }

  // The closing lines, each its own paragraph.
  const closing = [
    sections.length === 0 ? NOTHING_CHANGED : undefined,
    omitted > 0 ? `…and ${omitted} more, not shown here. Every finding is in the report folder ${inert(reportFolder)}.` : undefined,
    result.unchanged.length > 0 ? `${plural(result.unchanged.length, "finding")} unchanged since the base, not listed.` : undefined,
    result.baseline && (result.new.length > 0 || result.fixed.length > 0) ? RENAME_NOTE : undefined,
    ...(options.notes ?? []),
  ];
  for (const line of closing) if (line !== undefined) [line, ""].forEach(add);
  add(STANDING_LINE);
  add(PR_MARKER);
  return capText(scrubDocument(`${lines.join("\n")}\n`));
}
