// npm run ally-ai -- check <folder> [--json]
// Reads the report folder audit(page) wrote, validates report.json, rewrites report.html from it and
// exits 0 when no confirmed failure is in it, 1 when one is, and 2 when the folder can't be read or
// its report.json isn't a valid report. It opens no page and sends nothing anywhere. With --json,
// stdout holds only the folder's findings as one ally-ai.findings/v1 document (findings.ts), and on
// exit 2 it stays empty.

import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { HTML_FILE, renderHtml, reportSchema, scrubReportText, type Report, type ReportFinding } from "@ally-ai/reporting";
import { findingsDocument } from "./findings.ts";
import { knowledge } from "./knowledge.ts";
import { displayPath } from "./result.ts";
import { REPORT_FILE, UNIT_LABEL, writeAtomic } from "./write.ts";

export const EXIT = { noConfirmed: 0, confirmed: 1, invalid: 2 } as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export const USAGE = "usage: npm run ally-ai -- check <report folder> [--json]";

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

/** One line per confirmed finding: rule id and version, criteria, element and call, as assertNoConfirmed prints them. */
function findingLine(finding: ReportFinding): string {
  const element = finding.element ? `, ${finding.element.role} at ${finding.element.treePath}` : ", the whole page";
  return oneLine(`- ${finding.rule.id} v${finding.rule.version}, WCAG ${finding.criteria.map((criterion) => criterion.id).join(" and ")}${element} (${finding.flowId})`);
}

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

/**
 * The command line, without `node` and the script. A usage mistake exits 2, like a bad folder. A
 * relative folder is read from where the command was typed: `npm run` moves to the repo root and
 * keeps that directory in INIT_CWD.
 */
export function main(args: readonly string[], output: Output = consoleOutput, cwd = process.env.INIT_CWD ?? process.cwd()): ExitCode {
  let positionals: string[];
  let json: boolean;
  try {
    const parsed = parseArgs({ args: [...args], allowPositionals: true, options: { json: { type: "boolean", default: false } } });
    positionals = parsed.positionals;
    json = parsed.values.json;
  } catch (error) {
    output.err(`${oneLine((error as Error).message)}. ${USAGE}`);
    return EXIT.invalid;
  }
  const [command, folder, ...extra] = positionals;
  if (command !== "check" || folder === undefined || extra.length > 0) {
    output.err(USAGE);
    return EXIT.invalid;
  }
  return check(resolve(cwd, folder), output, { json });
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) process.exitCode = main(process.argv.slice(2));
