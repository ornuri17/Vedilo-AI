// npm run ally-ai -- check <folder> [--json]
// npm run ally-ai -- compare <old> <new>
// npm run ally-ai -- watch <runs-folder> [--last <n>]
//
// `check` reads the report folder audit(page) wrote, validates report.json, rewrites report.html from
// it and exits 0 when no confirmed failure is in it, 1 when one is, and 2 when the folder can't be
// read or its report.json isn't a valid report. It opens no page and sends nothing anywhere. With
// --json, stdout holds only the folder's findings as one ally-ai.findings/v1 document (findings.ts),
// and on exit 2 it stays empty.
//
// `compare` reads two runs, each one report folder or a folder of them such as ally-ai-report/, and
// lists the findings that are new, fixed, unchanged, not checked and no longer run (compareReports
// in packages/reporting). It exits like `check`: 0 with no new confirmed finding, 1 with one, 2 for
// a missing path or a bad report.json. An <old> that holds no report is no baseline: every finding
// is shown as new and it exits 0. It writes nothing.
//
// `watch` reads a folder of runs, each a copy of one night's ally-ai-report/, and prints Markdown on
// what is new, fixed, still open, flaky and not checked since the last run, with a per-criterion
// trend (watchRuns in packages/reporting, watch-text.ts). It exits like `compare`; a flaky finding
// never sets the exit code. An older run that can't be read is a gap, not a reason to stop; the
// latest must hold a valid report. It writes nothing. Decision 0055.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import {
  compareNames,
  compareReports,
  HTML_FILE,
  renderHtml,
  reportSchema,
  scrubReportText,
  STANDING_LINE,
  type ComparedFinding,
  type Comparison,
  type NamedReport,
  type Report,
  type ReportFinding,
  type ReportVerdict,
  type WatchResult,
  type WatchRun,
  watchRuns,
} from "@ally-ai/reporting";
import { findingsDocument } from "./findings.ts";
import { knowledge } from "./knowledge.ts";
import { displayPath } from "./result.ts";
import { watchText } from "./watch-text.ts";
import { REPORT_FILE, UNIT_LABEL, writeAtomic } from "./write.ts";

export const EXIT = { noConfirmed: 0, confirmed: 1, invalid: 2 } as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export const USAGE = [
  "usage: npm run ally-ai -- check <report folder> [--json]",
  "       npm run ally-ai -- compare <old> <new>   (each a report folder, or a folder of them such as ally-ai-report)",
  "       npm run ally-ai -- watch <runs-folder> [--last <n>]   (each folder in it a copy of one run's ally-ai-report; the last 7 runs by default)",
].join("\n");

export const NO_BASELINE = "No baseline yet; all findings are shown as new";

/** Where the CLI writes: stdout and stderr by default, a buffer in tests. */
export interface Output {
  out(line: string): void;
  err(line: string): void;
}

const consoleOutput: Output = { out: (line) => console.log(line), err: (line) => console.error(line) };

/** The issues of a report that doesn't validate, on one line: the first three, then how many more. */
function issueLine(issues: readonly { path: readonly PropertyKey[]; message: string }[]): string {
  const shown = issues.slice(0, 3).map((issue) => `${issue.path.map(String).join(".") || "(report)"}: ${issue.message}`);
  const more = issues.length > shown.length ? `; and ${issues.length - shown.length} more` : "";
  return `${shown.join("; ")}${more}`;
}

/** A reason for one line of a CI log: page text scrubbed, whitespace folded. */
const oneLine = (text: string) => scrubReportText(text).replace(/\s+/g, " ").trim();

/** Reads and validates <folder>/report.json; the reason is one line, ready for stderr. */
export function readReport(folder: string): { ok: true; report: Report; file: string } | { ok: false; reason: string } {
  const dir = resolve(folder);
  let isDirectory: boolean;
  try {
    isDirectory = statSync(dir).isDirectory();
  } catch {
    return { ok: false, reason: `${displayPath(dir)} doesn't exist. Pass the report folder audit wrote, for example ally-ai-report/<test name>.` };
  }
  if (!isDirectory) return { ok: false, reason: `${displayPath(dir)} isn't a folder. Pass the report folder audit wrote, not a file in it.` };

  const file = join(dir, REPORT_FILE);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    return { ok: false, reason: missing ? `${displayPath(file)} doesn't exist: this isn't a report folder audit wrote.` : `${displayPath(file)} can't be read (${oneLine((error as Error).message)}).` };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { ok: false, reason: `${displayPath(file)} isn't valid JSON (${oneLine((error as Error).message)}).` };
  }
  const parsed = reportSchema.safeParse(value);
  if (!parsed.success) return { ok: false, reason: `${displayPath(file)} isn't a valid ally-ai report: ${oneLine(issueLine(parsed.error.issues))}.` };
  return { ok: true, report: parsed.data, file };
}

/** Rule id and version, criteria and element of a finding, as assertNoConfirmed prints them. */
function describe(finding: ReportFinding): string {
  const element = finding.element ? `, ${finding.element.role} at ${finding.element.treePath}` : ", the whole page";
  return `${finding.rule.id} v${finding.rule.version}, WCAG ${finding.criteria.map((criterion) => criterion.id).join(" and ")}${element}`;
}

/** One line per confirmed finding, with its call. */
const findingLine = (finding: ReportFinding) => oneLine(`- ${describe(finding)} (${finding.flowId})`);

export interface CheckOptions {
  /** Print the findings as one ally-ai.findings/v1 document instead of the lines for a CI log. */
  json?: boolean;
}

/** `check <folder>`: validates the report, rewrites report.html from it and returns the exit code. */
export function check(folder: string, output: Output = consoleOutput, options: CheckOptions = {}): ExitCode {
  const read = readReport(folder);
  if (!read.ok) {
    output.err(read.reason);
    return EXIT.invalid;
  }
  const { report, file } = read;
  // Built before report.html is rewritten, so a document that can't be made leaves the folder as it was.
  let document: string | undefined;
  if (options.json) {
    try {
      document = JSON.stringify(findingsDocument(report, knowledge().rules, folder), null, 2);
    } catch (error) {
      output.err(`the findings of ${displayPath(file)} can't be printed (${oneLine((error as Error).message)}).`);
      return EXIT.invalid;
    }
  }
  const htmlFile = join(resolve(folder), HTML_FILE);
  try {
    writeAtomic(htmlFile, renderHtml(report, "", { unitLabel: UNIT_LABEL }));
  } catch (error) {
    output.err(`${displayPath(htmlFile)} can't be written (${oneLine((error as Error).message)}).`);
    return EXIT.invalid;
  }

  const confirmed = report.findings.filter((finding) => finding.verdict === "confirmed_failure");
  const code = confirmed.length > 0 ? EXIT.confirmed : EXIT.noConfirmed;
  if (document !== undefined) {
    for (const warning of report.warnings) output.err(`warning: ${oneLine(warning)}`);
    output.out(document);
    return code;
  }

  const s = report.summary;
  output.out(oneLine(report.stateMessage));
  output.out(`confirmed ${s.confirmed}, suspected ${s.suspected}, inconclusive ${s.inconclusive}, test failures ${s.testFailures}; calls ${s.flowsCompleted}/${s.flowsTotal} completed`);
  for (const finding of confirmed) output.out(findingLine(finding));
  for (const warning of report.warnings) output.err(`warning: ${oneLine(warning)}`);
  output.out(report.standingLine);
  output.out(`checked ${displayPath(file)}, wrote ${displayPath(htmlFile)}`);
  return code;
}

// ----- compare ------------------------------------------------------------------------------

export type ReadReports = { ok: true; kind: "folder" | "root"; reports: NamedReport[] } | { ok: false; reason: string };

/** The reports under a path: its own report.json (one folder), or those of its folders one level down (a root). */
export function readReports(path: string): ReadReports {
  const dir = resolve(path);
  let isDirectory: boolean;
  try {
    isDirectory = statSync(dir).isDirectory();
  } catch {
    return { ok: false, reason: `${displayPath(dir)} doesn't exist. Pass a report folder audit wrote, or the folder that holds them, such as ally-ai-report.` };
  }
  if (!isDirectory) return { ok: false, reason: `${displayPath(dir)} isn't a folder. Pass a report folder audit wrote, or the folder that holds them.` };

  if (existsSync(join(dir, REPORT_FILE))) {
    const read = readReport(dir);
    return read.ok ? { ok: true, kind: "folder", reports: [{ folder: basename(dir), report: read.report }] } : read;
  }
  let names: string[];
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, REPORT_FILE)))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    return { ok: false, reason: `${displayPath(dir)} can't be read (${oneLine((error as Error).message)}).` };
  }
  const reports: NamedReport[] = [];
  for (const name of names) {
    const read = readReport(join(dir, name));
    if (!read.ok) return read;
    reports.push({ folder: name, report: read.report });
  }
  return { ok: true, kind: "root", reports };
}

const VERDICT_WORD: Record<ReportVerdict, string> = { confirmed_failure: "confirmed", suspected_failure: "suspected", inconclusive: "inconclusive" };

/** One line per compared finding: verdict, rule, criteria and element, then folder and call. */
const comparedLine = ({ folder, finding }: ComparedFinding, note = "") => oneLine(`- ${VERDICT_WORD[finding.verdict]} ${describe(finding)} (${folder}, ${finding.flowId})${note}`);

/** Compares two runs as readReports read them. Two single report folders are compared with each other whatever their names. */
export function compareRuns(olds: Extract<ReadReports, { ok: true }>, news: Extract<ReadReports, { ok: true }>): Comparison {
  const bothSingle = olds.kind === "folder" && news.kind === "folder";
  return compareReports(bothSingle ? [{ folder: news.reports[0]!.folder, report: olds.reports[0]!.report }] : olds.reports, news.reports);
}

/**
 * `compare <old> <new>`: prints the findings that are new, fixed, unchanged, not checked and no
 * longer run, and returns the exit code. Two report folders are compared with each other whatever
 * their names; with a folder of them on either side, report folders are matched by name.
 */
export function compare(oldPath: string, newPath: string, output: Output = consoleOutput): ExitCode {
  const olds = readReports(oldPath);
  if (!olds.ok) {
    output.err(olds.reason);
    return EXIT.invalid;
  }
  const news = readReports(newPath);
  if (!news.ok) {
    output.err(news.reason);
    return EXIT.invalid;
  }
  if (news.reports.length === 0) {
    output.err(`${displayPath(resolve(newPath))} holds no report: there is no report.json in it or in a folder in it. Run the tests that call audit first.`);
    return EXIT.invalid;
  }
  const result = compareRuns(olds, news);

  if (!result.baseline) output.out(NO_BASELINE);
  output.out(
    oneLine(
      `compared ${displayPath(resolve(oldPath))} with ${displayPath(resolve(newPath))}: new ${result.new.length} (confirmed ${result.newConfirmed}), fixed ${result.fixed.length}, unchanged ${result.unchanged.length}, not checked ${result.notChecked.length}, no longer run ${result.noLongerRun.length}`,
    ),
  );
  const section = (title: string, lines: string[]) => {
    if (lines.length === 0) return;
    output.out(`${title}:`);
    for (const line of lines) output.out(line);
  };
  section("New", result.new.map((entry) => comparedLine(entry, entry.was ? ` (was ${VERDICT_WORD[entry.was]})` : "")));
  section("Fixed", result.fixed.map((entry) => comparedLine(entry)));
  section("Unchanged", result.unchanged.map((entry) => comparedLine(entry, entry.was ? ` (was ${VERDICT_WORD[entry.was]}, now ${VERDICT_WORD[entry.finding.verdict]})` : "")));
  section("Not checked, so not counted as fixed", result.notChecked.map((entry) => comparedLine(entry, `: ${entry.reason}`)));
  section("No longer run", [...result.foldersGone.map((folder) => oneLine(`- ${folder}: not in the new run`)), ...result.noLongerRun.map((entry) => comparedLine(entry))]);
  if (result.baseline && result.foldersAdded.length > 0) output.out(oneLine(`New report folders: ${result.foldersAdded.join(", ")}`));
  output.out(STANDING_LINE);
  return result.fails ? EXIT.confirmed : EXIT.noConfirmed;
}

// ----- watch --------------------------------------------------------------------------------

/** How many of the latest runs `watch` reads when --last isn't given. */
export const DEFAULT_LAST = 7;

export interface WatchCommandOptions {
  /** How many of the latest runs the window holds; DEFAULT_LAST by default. */
  last?: number;
}

/** One run folder for watchRuns: its reports, or a gap with the reason it can't be read. */
function readRunFolder(dir: string, name: string): WatchRun {
  const read = readReports(join(dir, name));
  if (!read.ok) return { name, reports: { gap: read.reason } };
  // A run is a copy of a whole ally-ai-report/. A lone report folder would be named after the run, so its findings would never match another night's.
  if (read.kind === "folder") return { name, reports: { gap: `${displayPath(join(dir, name))} is one report folder, not a run: a run is a copy of a whole ally-ai-report folder, with the report folders in it.` } };
  return { name, reports: read.reports };
}

/**
 * `watch <runs-folder>`: reads each folder directly inside it as one run, the last `last` of them by
 * name, prints what is new, fixed, still open, flaky and not checked since the last run, with the
 * per-criterion trend, and returns the exit code. The latest run must hold a valid report (exit 2
 * otherwise); an older run that can't be read is a gap, named on stderr and in the text.
 */
export function watch(path: string, output: Output = consoleOutput, options: WatchCommandOptions = {}): ExitCode {
  const last = options.last ?? DEFAULT_LAST;
  const dir = resolve(path);
  let names: string[];
  try {
    if (!statSync(dir).isDirectory()) {
      output.err(`${displayPath(dir)} isn't a folder. Pass the folder that holds one copy of ally-ai-report per run.`);
      return EXIT.invalid;
    }
    names = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    output.err(missing ? `${displayPath(dir)} doesn't exist. Pass the folder that holds one copy of ally-ai-report per run.` : `${displayPath(dir)} can't be read (${oneLine((error as Error).message)}).`);
    return EXIT.invalid;
  }
  // Runs outside the window are not read at all, so a bad one there never shows.
  const window = names.sort(compareNames).slice(-last);
  if (window.length === 0) {
    output.err(`${displayPath(dir)} holds no run: there is no folder in it. Copy each run's ally-ai-report folder into it, one folder per run.`);
    return EXIT.invalid;
  }
  const runs = window.map((name) => readRunFolder(dir, name));
  const latest = runs.at(-1)!;
  if (!Array.isArray(latest.reports)) {
    output.err(oneLine(`the latest run ${latest.name} can't be read: ${(latest.reports as { gap: string }).gap}`));
    return EXIT.invalid;
  }
  if (latest.reports.length === 0) {
    output.err(oneLine(`the latest run ${latest.name} holds no report: there is no report.json in a folder in ${displayPath(join(dir, latest.name))}. Copy the whole ally-ai-report folder of the run.`));
    return EXIT.invalid;
  }

  let result: WatchResult;
  try {
    result = watchRuns(runs, { last });
  } catch (error) {
    output.err(`the runs in ${displayPath(dir)} can't be compared (${oneLine((error as Error).message)}).`);
    return EXIT.invalid;
  }
  for (const gap of result.gaps) output.err(`warning: ${oneLine(`the run ${gap.run} is not counted: ${gap.reason}`)}`);
  for (const line of watchText(result).split("\n")) output.out(line);
  return result.fails ? EXIT.confirmed : EXIT.noConfirmed;
}

/**
 * The command line, without `node` and the script. A usage mistake exits 2, like a bad folder. A
 * relative folder is read from where the command was typed: `npm run` moves to the repo root and
 * keeps that directory in INIT_CWD.
 */
export function main(args: readonly string[], output: Output = consoleOutput, cwd = process.env.INIT_CWD ?? process.cwd()): ExitCode {
  let positionals: string[];
  let json: boolean;
  let last: string | undefined;
  try {
    const parsed = parseArgs({ args: [...args], allowPositionals: true, options: { json: { type: "boolean", default: false }, last: { type: "string" } } });
    positionals = parsed.positionals;
    json = parsed.values.json;
    last = parsed.values.last;
  } catch (error) {
    output.err(`${oneLine((error as Error).message)}. ${USAGE}`);
    return EXIT.invalid;
  }
  const [command, ...paths] = positionals;
  if (command === "watch" && paths.length === 1 && !json) {
    if (last !== undefined && !(/^\d+$/.test(last) && Number(last) >= 1)) {
      output.err(`--last takes a whole number of runs, at least 1 (got ${oneLine(JSON.stringify(last))}). ${USAGE}`);
      return EXIT.invalid;
    }
    return watch(resolve(cwd, paths[0]!), output, { last: last === undefined ? DEFAULT_LAST : Number(last) });
  }
  // --last is only for watch.
  if (last !== undefined) {
    output.err(USAGE);
    return EXIT.invalid;
  }
  if (command === "check" && paths.length === 1) return check(resolve(cwd, paths[0]!), output, { json });
  // No --json on compare or watch yet: its format is decided when a reader needs it.
  if (command === "compare" && paths.length === 2 && !json) return compare(resolve(cwd, paths[0]!), resolve(cwd, paths[1]!), output);
  output.err(USAGE);
  return EXIT.invalid;
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) process.exitCode = main(process.argv.slice(2));
