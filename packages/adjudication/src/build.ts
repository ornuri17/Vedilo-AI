// npm run adjudicate -- build --report <report.json> --vendor <file> --out <folder outside the repo>
//
// Makes the two files of a blind review: adjudicate.html, which goes to the reviewers, and key.json,
// which says who reported each issue and stays with Or. Both are written outside the repository
// (paths.ts), and neither is ever overwritten: a key replaced after the page went out would leave
// the returned judgments with nothing to merge against.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CollectError, collect, loadSources, newSeed, type IssueSet } from "./collect.ts";
import { EXIT, type Command, type ExitCode, type Output } from "./command.ts";
import { renderPage, PAGE_FILE } from "./page.ts";
import { ImageError } from "./images.ts";
import { RepoPathError, refuseInsideRepo } from "./paths.ts";
import { FormatError } from "./schema.ts";

export const KEY_FILE = "key.json";

export const BUILD_USAGE = "npm run adjudicate -- build --report <report.json> --vendor <vendor issues file> --out <folder outside the repo>";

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
  | { status: "built"; setId: string; issues: number; reportedByBoth: number; page: string; key: string; warnings: string[] }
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
  for (const file of [page, key]) {
    if (existsSync(file)) throw new OverwriteError(`${file} already exists. Choose a new folder, or move the old files away first: a page that went out needs its own key.`);
  }
  const html = renderPage({ setId: set.setId, issues: set.issues, builtAt: options.now ?? new Date() });
  mkdirSync(outDir, { recursive: true });
  // "wx": never replace a file another build wrote in the meantime. The key is Or's alone.
  writeFileSync(key, `${JSON.stringify(set.key, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  writeFileSync(page, html, { flag: "wx" });
  return {
    status: "built",
    setId: set.setId,
    issues: set.issues.length,
    reportedByBoth: set.key.reportedByBoth.length,
    page,
    key,
    warnings: [...set.warnings, ...oneSidedEvidence(set)],
  };
}

const FLAGS = { "--report": "reportFile", "--vendor": "vendorFile", "--out": "outDir" } as const;
type Flag = keyof typeof FLAGS;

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
const REFUSED = [RepoPathError, CollectError, FormatError, ImageError, OverwriteError];

export const buildCommand: Command = async (args: string[], output: Output): Promise<ExitCode> => {
  const parsed = parseBuildArgs(args);
  if ("error" in parsed) {
    output.err(parsed.error);
    output.err(`usage: ${BUILD_USAGE}`);
    return EXIT.usage;
  }
  let result: BuildResult;
  try {
    result = build(parsed);
  } catch (error) {
    if (REFUSED.some((kind) => error instanceof kind)) {
      output.err((error as Error).message);
      return EXIT.refused;
    }
    throw error;
  }
  if (result.status === "empty") {
    output.err(result.message);
    return EXIT.refused;
  }
  const both = result.reportedByBoth > 0 ? ` ${result.reportedByBoth} more ${result.reportedByBoth === 1 ? "was" : "were"} reported by both sides and left off the page.` : "";
  output.out(`Built set ${result.setId}: ${result.issues} ${result.issues === 1 ? "issue" : "issues"} to review.${both}`);
  output.out(`  ${result.page}: send this page to the reviewers.`);
  output.out(`  ${result.key}: keep this key, and never send it. The merge needs it.`);
  for (const warning of result.warnings) output.err(`Warning: ${warning}`);
  return EXIT.ok;
};
