// npm run adjudicate -- build --report <report.json> --vendor <file> --out <folder outside the repo>
// npm run adjudicate -- build --tie-break <A.json> <B.json> --key <key.json> [--out <folder outside the repo>]
//
// Makes the files of a blind review: adjudicate.html, which goes to the reviewers; key.json, which
// says who reported each issue and stays with Or; and issues.json, the page's neutral issues, which
// the tie-break page is built from. All are written outside the repository (paths.ts), and none is
// ever overwritten: a key replaced after the page went out would leave the returned judgments with
// nothing to merge against.
//
// With --tie-break, it makes adjudicate-tie-break.html: the same page with only the issues the two
// reviewers judged differently, under the same ids, for a third reviewer who never sees the first
// two's judgments (decision 0037).

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CollectError, collect, loadSources, newSeed, type IssueSet } from "./collect.ts";
import { EXIT, type Command, type ExitCode, type Output } from "./command.ts";
import { renderPage, PAGE_FILE } from "./page.ts";
import { ImageError } from "./images.ts";
import { MergeError, readFirstRound, readJson, type NothingDone } from "./merge.ts";
import { RepoPathError, refuseInsideRepo } from "./paths.ts";
import { FormatError, ISSUES_FORMAT, issuesFileSchema, parseFormat, type AdjudicationKey, type Issue, type IssuesFile } from "./schema.ts";

export const KEY_FILE = "key.json";
/** The page's neutral issues, beside the key: what a tie-break page is built from. */
export const ISSUES_FILE = "issues.json";
export const TIE_BREAK_PAGE_FILE = "adjudicate-tie-break.html";

export const BUILD_USAGE = "npm run adjudicate -- build --report <report.json> --vendor <vendor issues file> --out <folder outside the repo>";
export const TIE_BREAK_USAGE = "npm run adjudicate -- build --tie-break <judgments A.json> <judgments B.json> --key <key.json> [--out <folder outside the repo>]";

export const EMPTY_SET_MESSAGE = "No issues to review: the report has no findings and the vendor file has no issues. Nothing was built.";

export interface BuildOptions {
  reportFile: string;
  vendorFile: string;
  outDir: string;
  /** The repository to keep the files out of; by default the one this tool runs from. */
  root?: string | null;
  /** 64 hex characters; a fresh one by default. */
  seed?: string;
  /** When the page says it was built; now by default. */
  now?: Date;
}

export type BuildResult =
  | { status: "built"; setId: string; issues: number; reportedByBoth: number; page: string; key: string; issuesFile: string; warnings: string[] }
  | { status: "empty"; message: string };

/** A build that would replace a file a page or key already in use may depend on. */
export class OverwriteError extends Error {
  override name = "OverwriteError";
}

/**
 * Warnings for Or's console when evidence of one kind comes from one side only, so its presence
 * alone could tell a reviewer the source (decision 0030, "Known limits").
 */
export function oneSidedEvidence(set: IssueSet): string[] {
  const sideOf = new Map(set.key.entries.map((entry) => [entry.id, entry.source === "agent" ? "agent" : "vendor"] as const));
  const sides = new Set(sideOf.values());
  if (sides.size < 2) return [];
  const kinds = [
    { name: "screenshots", has: (issue: IssueSet["issues"][number]) => issue.evidence.images.length > 0, fix: "Run the audit with screenshots on, or take the images out of the vendor file." },
    { name: "text evidence", has: (issue: IssueSet["issues"][number]) => issue.evidence.text.length > 0, fix: "Consider taking the text evidence out of the vendor file." },
  ];
  const warnings: string[] = [];
  for (const kind of kinds) {
    const withIt = new Set(set.issues.filter(kind.has).map((issue) => sideOf.get(issue.id)!));
    if (withIt.size !== 1) continue;
    const [side] = withIt;
    warnings.push(`Only the ${side === "agent" ? "agent's findings" : "vendor's issues"} have ${kind.name}, so a reviewer could tell the source from them. ${kind.fix}`);
  }
  return warnings;
}

/** Reads the inputs, collects the set and writes the page and the key. Throws for refused input. */
export function build(options: BuildOptions): BuildResult {
  const root = options.root;
  // The output folder is checked first, so a refused build reads nothing.
  const outDir = refuseInsideRepo(options.outDir, "output folder", root);
  const sources = loadSources({ reportFile: options.reportFile, vendorFile: options.vendorFile, root });
  const set = collect({ ...sources, seed: options.seed ?? newSeed() });

  if (set.issues.length === 0) {
    const matched = set.key.reportedByBoth.length;
    const message =
      matched === 0
        ? EMPTY_SET_MESSAGE
        : `No issues to review: each of the ${matched} vendor ${matched === 1 ? "issue is" : "issues are"} matched to a finding, so both sides reported ${matched === 1 ? "it" : "them"}. Nothing was built.`;
    return { status: "empty", message };
  }

  const page = join(outDir, PAGE_FILE);
  const key = join(outDir, KEY_FILE);
  const issuesFile = join(outDir, ISSUES_FILE);
  for (const file of [page, key, issuesFile]) {
    if (existsSync(file)) throw new OverwriteError(`${file} already exists. Choose a new folder, or move the old files away first: a page that went out needs its own key.`);
  }
  const html = renderPage({ setId: set.setId, issues: set.issues, builtAt: options.now ?? new Date() });
  const stored: IssuesFile = { format: ISSUES_FORMAT, setId: set.setId, issues: set.issues };
  mkdirSync(outDir, { recursive: true });
  // "wx": never replace a file another build wrote in the meantime. The key is Or's alone, and the
  // issues hold the tested page's text, so neither is readable by anyone else on the machine.
  writeFileSync(key, `${JSON.stringify(set.key, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  writeFileSync(issuesFile, `${JSON.stringify(stored)}\n`, { flag: "wx", mode: 0o600 });
  writeFileSync(page, html, { flag: "wx" });
  return {
    status: "built",
    setId: set.setId,
    issues: set.issues.length,
    reportedByBoth: set.key.reportedByBoth.length,
    page,
    key,
    issuesFile,
    warnings: [...set.warnings, ...oneSidedEvidence(set)],
  };
}

// ----- the tie-break page -------------------------------------------------------------------

const NOT_BUILT: NothingDone = "Nothing was built.";

/** An issues file that can't give the tie-break page: missing, broken, or not the key's set. */
export class TieBreakError extends Error {
  override name = "TieBreakError";
}

export interface TieBreakOptions {
  /** The two reviewers' exported files. */
  judgmentFiles: [string, string];
  keyFile: string;
  /** Where to write the page; by default the key's folder. */
  outDir?: string;
  root?: string | null;
  now?: Date;
}

export type TieBreakResult =
  | { status: "built"; setId: string; ties: number; issues: number; page: string }
  | { status: "no ties"; message: string };

export const noTiesMessage = (issues: number, setId: string) =>
  `No ties to break: the two reviewers judged all ${issues} ${issues === 1 ? "issue" : "issues"} of set ${setId} the same way. Nothing was built. Merge without --tie-break.`;

/**
 * The issues written beside the key, refused unless they are the key's set and hold exactly its
 * issues in its order: the tie-break page must show the issues the reviewers judged, under their ids.
 */
function readStoredIssues(path: string, key: AdjudicationKey): Issue[] {
  const read = readJson(path);
  if (!read.ok) {
    throw new TieBreakError(`The issues file ${path} ${read.reason}. The tie-break page is built from the issues.json the build wrote beside the key, so keep the two together. ${NOT_BUILT}`);
  }
  const stored = parseFormat(issuesFileSchema, read.value, `The issues file ${path}`);
  const ids = stored.issues.map((issue) => issue.id);
  const keyIds = key.entries.map((entry) => entry.id);
  if (stored.setId !== key.setId || ids.length !== keyIds.length || ids.some((id, index) => id !== keyIds[index])) {
    throw new TieBreakError(`The issues file ${path} doesn't match the key of set ${key.setId}. ${NOT_BUILT}`);
  }
  return stored.issues;
}

/**
 * Builds the page of the issues reviewers A and B judged differently, from the key and the issues
 * beside it. The page is the review page in its tie-break mode: same ids and set id, only the ties,
 * and nothing from A's or B's files. Throws for refused input, before anything is written.
 */
export function buildTieBreak(options: TieBreakOptions): TieBreakResult {
  const root = options.root;
  // Every path is checked before anything is read, so a refused build reads nothing.
  const keyFile = refuseInsideRepo(options.keyFile, "key file", root);
  const files = options.judgmentFiles.map((file) => refuseInsideRepo(file, "judgments file", root)) as [string, string];
  const outDir = refuseInsideRepo(options.outDir ?? dirname(keyFile), "output folder", root);

  const { key, disagreed } = readFirstRound(keyFile, files, NOT_BUILT);
  if (disagreed.length === 0) return { status: "no ties", message: noTiesMessage(key.entries.length, key.setId) };

  // Only the ids come from the reviewers' files; every word on the page comes from the stored issues.
  const byId = new Map(readStoredIssues(join(dirname(keyFile), ISSUES_FILE), key).map((issue) => [issue.id, issue]));
  const ties = disagreed.map((id) => byId.get(id)!);
  const page = join(outDir, TIE_BREAK_PAGE_FILE);
  if (existsSync(page)) throw new OverwriteError(`${page} already exists. Choose a new folder with --out, or move the old page away first.`);
  const html = renderPage({ setId: key.setId, issues: ties, builtAt: options.now ?? new Date(), mode: "tie-break" });
  mkdirSync(outDir, { recursive: true });
  writeFileSync(page, html, { flag: "wx" });
  return { status: "built", setId: key.setId, ties: ties.length, issues: key.entries.length, page };
}

const FLAGS = { "--report": "reportFile", "--vendor": "vendorFile", "--out": "outDir" } as const;
type Flag = keyof typeof FLAGS;

/** The paths of a tie-break build, or what is wrong with the arguments. --tie-break takes the two reviewers' files. */
export function parseTieBreakArgs(args: string[]): { judgmentFiles: [string, string]; keyFile: string; outDir?: string } | { error: string } {
  const values: { judgmentFiles?: [string, string]; keyFile?: string; outDir?: string } = {};
  const isPath = (value: string | undefined): value is string => value !== undefined && !value.startsWith("--");
  for (let index = 0; index < args.length; ) {
    const flag = args[index]!;
    if (flag === "--tie-break") {
      const [a, b] = [args[index + 1], args[index + 2]];
      if (!isPath(a) || !isPath(b)) return { error: "--tie-break needs the two reviewers' judgments files." };
      if (values.judgmentFiles) return { error: "--tie-break is given twice." };
      values.judgmentFiles = [a, b];
      index += 3;
      continue;
    }
    const name = flag === "--key" ? "keyFile" : flag === "--out" ? "outDir" : null;
    if (name === null) return { error: `Unknown argument: ${flag}` };
    const value = args[index + 1];
    if (!isPath(value)) return { error: `${flag} needs a path.` };
    if (values[name] !== undefined) return { error: `${flag} is given twice.` };
    values[name] = value;
    index += 2;
  }
  if (values.judgmentFiles === undefined) return { error: "Missing --tie-break." };
  if (values.keyFile === undefined) return { error: "Missing --key." };
  return { judgmentFiles: values.judgmentFiles, keyFile: values.keyFile, ...(values.outDir === undefined ? {} : { outDir: values.outDir }) };
}

/** The three paths, or what is wrong with the arguments. */
export function parseBuildArgs(args: string[]): { reportFile: string; vendorFile: string; outDir: string } | { error: string } {
  const values: Partial<Record<(typeof FLAGS)[Flag], string>> = {};
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index]!;
    const value = args[index + 1];
    if (!(flag in FLAGS)) return { error: `Unknown argument: ${flag}` };
    if (value === undefined || value.startsWith("--")) return { error: `${flag} needs a path.` };
    const name = FLAGS[flag as Flag];
    if (values[name] !== undefined) return { error: `${flag} is given twice.` };
    values[name] = value;
  }
  const missing = (Object.keys(FLAGS) as Flag[]).filter((flag) => values[FLAGS[flag]] === undefined);
  if (missing.length > 0) return { error: `Missing ${missing.join(", ")}.` };
  return values as { reportFile: string; vendorFile: string; outDir: string };
}

/** Input the build refuses, as opposed to a bug: the message is for Or and the exit code is 1. */
const REFUSED = [RepoPathError, CollectError, FormatError, ImageError, OverwriteError, MergeError, TieBreakError];

/** Runs `run`, or prints the reason it refused the input and gives exit 1. */
function refusing<T>(output: Output, run: () => T): T | ExitCode {
  try {
    return run();
  } catch (error) {
    if (REFUSED.some((kind) => error instanceof kind)) {
      output.err((error as Error).message);
      return EXIT.refused;
    }
    throw error;
  }
}

const tieBreakCommand = (args: string[], output: Output): ExitCode => {
  const parsed = parseTieBreakArgs(args);
  if ("error" in parsed) {
    output.err(parsed.error);
    output.err(`usage: ${TIE_BREAK_USAGE}`);
    return EXIT.usage;
  }
  const result = refusing(output, () => buildTieBreak(parsed));
  if (typeof result === "number") return result;
  if (result.status === "no ties") {
    output.out(result.message);
    return EXIT.ok;
  }
  output.out(`Built the tie-break page of set ${result.setId}: ${result.ties} of ${result.issues} issues to settle.`);
  output.out(`  ${result.page}: send this page to a third reviewer, not to either of the first two.`);
  output.out(`Merge with --tie-break and the file the third reviewer sends back.`);
  return EXIT.ok;
};

export const buildCommand: Command = async (args: string[], output: Output): Promise<ExitCode> => {
  if (args.includes("--tie-break")) return tieBreakCommand(args, output);
  const parsed = parseBuildArgs(args);
  if ("error" in parsed) {
    output.err(parsed.error);
    output.err(`usage: ${BUILD_USAGE}`);
    return EXIT.usage;
  }
  const result = refusing(output, () => build(parsed));
  if (typeof result === "number") return result;
  if (result.status === "empty") {
    output.err(result.message);
    return EXIT.refused;
  }
  const both = result.reportedByBoth > 0 ? ` ${result.reportedByBoth} more ${result.reportedByBoth === 1 ? "was" : "were"} reported by both sides and left off the page.` : "";
  output.out(`Built set ${result.setId}: ${result.issues} ${result.issues === 1 ? "issue" : "issues"} to review.${both}`);
  output.out(`  ${result.page}: send this page to the reviewers.`);
  output.out(`  ${result.key}: keep this key, and never send it. The merge needs it.`);
  output.out(`  ${result.issuesFile}: keep this beside the key. A tie-break page is built from it.`);
  for (const warning of result.warnings) output.err(`Warning: ${warning}`);
  return EXIT.ok;
};
