// npm run adjudicate -- match <reference-set.json>
//
// Proposes, for each page of a reference set, which of Vedilo's findings is the same violation as an
// issue of the person's audit: the `matchedFindingId` Or may then set on that vendor issue by hand.
// It only proposes. Decision 0030 says there is no automatic matching, so nothing here writes a
// file: Or checks each proposal and types the ones he confirms into the audit file before `build`.
//
// A finding fits a vendor issue when it is on the same page (the plan's target URL and the issue's
// `where.page`, compared as URLs), on the same element (role and name, or neither has one), and
// shares at least one WCAG criterion. A proposal is made only when the fit is one to one: a vendor
// issue that several findings fit, or a finding that fits several vendor issues, is left unmatched
// and listed, because picking one would be a guess.

import { reportSchema, type Report, type ReportFinding } from "@vedilo/reporting";
import { EXIT, type Command, type ExitCode, type Output } from "./command.ts";
import { readJson } from "./merge.ts";
import { RepoPathError } from "./paths.ts";
import { ReferenceSetError, printable, readReferenceSet, type ReferencePage } from "./reference.ts";
import { FormatError, parseFormat, vendorIssuesSchema, type VendorIssue, type VendorIssues } from "./schema.ts";

export const MATCH_USAGE = "npm run adjudicate -- match <reference-set.json>";

/** A vendor issue and the one finding that fits it, and only it. */
export interface Proposal {
  vendorId: string;
  findingId: string;
  /** The criteria both name, in the vendor issue's order. */
  criteria: string[];
  /** `role "name"`, or null for an issue about the page as a whole. */
  element: string | null;
}

export interface PageMatches {
  proposed: Proposal[];
  /** Vendor issues more than one finding fits, with those findings. */
  several: { vendorId: string; findingIds: string[] }[];
  /** Findings that are the one fit of more than one vendor issue, with those issues. */
  shared: { findingId: string; vendorIds: string[] }[];
  /** Vendor issues whose `where.page` isn't an http or https URL, so no page can be compared. */
  pageNotUrl: string[];
  /** Vendor issues no finding fits. */
  none: string[];
  /** Vendor issues Or already matched by hand. Their findings are no one else's candidates. */
  alreadyMatched: { vendorId: string; findingId: string }[];
}

/**
 * The page a URL names, for comparing: origin, path and query, without the fragment or a trailing
 * slash. Null for anything that isn't an http or https URL.
 */
export function pageKey(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
  return `${url.origin}${path}${url.search}`;
}

/** Role or name, for comparing: spaces collapsed, case folded. */
const fold = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();

function elementKey(element: { role: string; name: string } | undefined): string | null {
  return element === undefined ? null : `${fold(element.role)}\0${fold(element.name)}`;
}

/** Each finding's page, from its fixture's plan. A finding whose plan wasn't recorded has none, and fits nothing. */
function findingPages(report: Report): Map<string, string | null> {
  const pages = new Map<string, string | null>();
  for (const { fixture, plan } of report.run.plans) pages.set(fixture, plan.status === "recorded" ? pageKey(plan.value.targetUrl) : null);
  return pages;
}

const fits = (issue: VendorIssue, page: string, finding: ReportFinding, findingPage: string | null | undefined) =>
  findingPage === page &&
  elementKey(issue.where.element) === elementKey(finding.element) &&
  finding.criteria.some((criterion) => issue.criteria.includes(criterion.id));

/**
 * The proposals for one page: its audit and Vedilo's report. The candidates are the report's
 * findings and its inconclusive results, since a vendor issue may match either (decision 0030).
 */
export function proposeMatches(report: Report, audit: VendorIssues): PageMatches {
  const findings = [...report.findings, ...report.inconclusive];
  const pages = findingPages(report);
  const result: PageMatches = { proposed: [], several: [], shared: [], pageNotUrl: [], none: [], alreadyMatched: [] };
  const taken = new Set<string>();
  for (const issue of audit.issues) {
    if (issue.matchedFindingId === undefined) continue;
    taken.add(issue.matchedFindingId);
    result.alreadyMatched.push({ vendorId: issue.id, findingId: issue.matchedFindingId });
  }

  // The one fit of each vendor issue that has exactly one, grouped by finding.
  const single = new Map<string, VendorIssue[]>();
  for (const issue of audit.issues) {
    if (issue.matchedFindingId !== undefined) continue;
    const page = pageKey(issue.where.page);
    if (page === null) {
      result.pageNotUrl.push(issue.id);
      continue;
    }
    const candidates = findings.filter((finding) => !taken.has(finding.id) && fits(issue, page, finding, pages.get(finding.fixture)));
    if (candidates.length === 0) result.none.push(issue.id);
    else if (candidates.length > 1) result.several.push({ vendorId: issue.id, findingIds: candidates.map((finding) => finding.id) });
    else single.set(candidates[0]!.id, [...(single.get(candidates[0]!.id) ?? []), issue]);
  }
  for (const [findingId, issues] of single) {
    if (issues.length > 1) {
      result.shared.push({ findingId, vendorIds: issues.map((issue) => issue.id) });
      continue;
    }
    const issue = issues[0]!;
    const finding = findings.find((item) => item.id === findingId)!;
    const criteria = issue.criteria.filter((id) => finding.criteria.some((criterion) => criterion.id === id));
    const element = issue.where.element ? `${issue.where.element.role} "${issue.where.element.name || "(no name)"}"` : null;
    result.proposed.push({ vendorId: issue.id, findingId, criteria, element });
  }
  // In the audit's order, so Or can walk down his file.
  const order = new Map(audit.issues.map((issue, index) => [issue.id, index]));
  result.proposed.sort((left, right) => order.get(left.vendorId)! - order.get(right.vendorId)!);
  return result;
}

// ----- reading and printing -----------------------------------------------------------------

function readAs<T>(path: string, what: string, parse: (value: unknown, label: string) => T): T {
  const read = readJson(path);
  if (!read.ok) throw new ReferenceSetError(`The ${what} ${path} ${read.reason}.`);
  return parse(read.value, `The ${what} ${path}`);
}

export function readPage(page: ReferencePage): { report: Report; audit: VendorIssues } {
  return {
    audit: readAs(page.audit, "human audit file", (value, label) => parseFormat(vendorIssuesSchema, value, label)),
    report: readAs(page.report, "report file", (value, label) => parseFormat(reportSchema, value, label)),
  };
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const list = (ids: readonly string[]) => (ids.length === 2 ? ids.join(" and ") : ids.join(", "));

/**
 * The lines for one page. Ids are printed as they are, like the key's (decision 0030): a finding id
 * from our own report would be masked as a token by the scrubber, and Or needs it to confirm. Every
 * other string is scrubbed.
 */
export function matchLines(label: string, matches: PageMatches, counts: { issues: number; findings: number }): string[] {
  const lines = [`${printable(label)}: ${plural(counts.issues, "issue", "issues")} in the audit, ${plural(counts.findings, "finding", "findings")} in the report`];
  for (const proposal of matches.proposed) {
    lines.push(`  Proposed: ${proposal.vendorId} is ${proposal.findingId} (${proposal.criteria.join(", ")}, ${proposal.element === null ? "the page" : printable(proposal.element)})`);
  }
  for (const { vendorId, findingIds } of matches.several) lines.push(`  Not matched: ${findingIds.length} findings fit ${vendorId}: ${list(findingIds)}`);
  for (const { findingId, vendorIds } of matches.shared) lines.push(`  Not matched: ${findingId} fits ${vendorIds.length} vendor issues: ${list(vendorIds)}`);
  if (matches.pageNotUrl.length > 0) lines.push(`  Not matched, the page is not a URL: ${list(matches.pageNotUrl)}`);
  if (matches.none.length > 0) lines.push(`  No finding fits: ${list(matches.none)}`);
  for (const { vendorId, findingId } of matches.alreadyMatched) lines.push(`  Already matched by hand: ${vendorId} is ${findingId}`);
  return lines;
}

export const MATCH_FOOTER =
  "Nothing was written. These are proposals: check each one, and set matchedFindingId on the vendor issues you confirm by hand (decision 0030).";

const REFUSED = [ReferenceSetError, FormatError, RepoPathError];

export const matchCommand: Command = async (args: string[], output: Output): Promise<ExitCode> => {
  if (args.length !== 1 || args[0]!.startsWith("--")) {
    output.err(args.length === 0 ? "Give the reference-set index." : args.length > 1 ? `Give one reference-set index, not ${args.length} arguments.` : `Unknown argument: ${args[0]}`);
    output.err(`usage: ${MATCH_USAGE}`);
    return EXIT.usage;
  }
  const lines: string[] = [];
  try {
    const set = readReferenceSet(args[0]!);
    for (const page of set.pages) {
      const { report, audit } = readPage(page);
      const matches = proposeMatches(report, audit);
      if (lines.length > 0) lines.push("");
      lines.push(...matchLines(page.label, matches, { issues: audit.issues.length, findings: report.findings.length + report.inconclusive.length }));
    }
  } catch (error) {
    if (REFUSED.some((kind) => error instanceof kind)) {
      output.err(printable((error as Error).message));
      return EXIT.refused;
    }
    throw error;
  }
  // Every page is read before anything is printed, so a refused page leaves no half list behind.
  for (const line of lines) output.out(line);
  output.out("");
  output.out(MATCH_FOOTER);
  return EXIT.ok;
};
