// Compares two runs' reports: which findings are new, fixed, unchanged, not checked or no longer run.
// A pure function on report objects, no I/O, so a caller without a browser (the pull-request check)
// can use it. Reading the folders is the caller's job (`ally-ai compare` in packages/audit).
//
// A finding is matched on its report folder, rule id, sorted criterion ids and element tree path
// ("(page)" without an element), and counts are compared, so two identical findings stay two. The
// verdict isn't part of the key: suspected (or inconclusive) to confirmed is a new confirmed
// finding, and a drop to a weaker verdict is unchanged, with the old verdict kept in `was`. An old
// finding that is gone is "fixed" only when the new run checked it: the folder is there, the call
// that found it completed with no test failure, and the rule was tested for each of its criteria.
// Otherwise it is "not checked", never fixed, so a blocked run never reads as a fix.

import type { Report, ReportFinding } from "./schema.ts";

/** One report and the name of the folder it came from, such as a test's folder in ally-ai-report/. */
export interface NamedReport {
  folder: string;
  report: Report;
}

export type ReportVerdict = ReportFinding["verdict"];

export interface ComparedFinding {
  folder: string;
  /** The new run's finding for `new` and `unchanged`; the old run's for the other lists. */
  finding: ReportFinding;
  /** The old verdict, when the matched finding's verdict changed. */
  was?: ReportVerdict;
}

export interface NotCheckedFinding extends ComparedFinding {
  /** Why the new run doesn't show whether it was fixed. */
  reason: string;
}

export interface Comparison {
  /** False when the old side held no report: every finding is then new, and none fails the check. */
  baseline: boolean;
  new: ComparedFinding[];
  fixed: ComparedFinding[];
  unchanged: ComparedFinding[];
  notChecked: NotCheckedFinding[];
  /** The findings of folders the new run doesn't have. */
  noLongerRun: ComparedFinding[];
  /** Folders only the old run has, and only the new run has. */
  foldersGone: string[];
  foldersAdded: string[];
  /** New confirmed findings, the ones that fail the check. */
  newConfirmed: number;
  /** True when there is a baseline and at least one new confirmed finding. */
  fails: boolean;
}

const RANK: Record<ReportVerdict, number> = { confirmed_failure: 2, suspected_failure: 1, inconclusive: 0 };
const byRank = (a: ReportFinding, b: ReportFinding) => RANK[b.verdict] - RANK[a.verdict];

/** The matching key of a finding in a folder. */
export function findingKey(folder: string, finding: ReportFinding): string {
  const criteria = finding.criteria.map((criterion) => criterion.id).sort();
  return JSON.stringify([folder, finding.rule.id, criteria, finding.element?.treePath ?? "(page)"]);
}

/** Every finding of a report, failures and inconclusive results alike, grouped by key in report order. */
function grouped(folder: string, report: Report): Map<string, ReportFinding[]> {
  const groups = new Map<string, ReportFinding[]>();
  for (const finding of [...report.findings, ...report.inconclusive]) {
    const key = findingKey(folder, finding);
    const group = groups.get(key);
    if (group) group.push(finding);
    else groups.set(key, [finding]);
  }
  return groups;
}

/** Folder name to report; two reports with one name is a caller's mistake. */
function byFolder(side: string, reports: readonly NamedReport[]): Map<string, Report> {
  const map = new Map<string, Report>();
  for (const { folder, report } of reports) {
    if (map.has(folder)) throw new Error(`the ${side} reports name the folder ${JSON.stringify(folder)} twice`);
    map.set(folder, report);
  }
  return map;
}

/** Why the new report doesn't show that an old finding is gone, or undefined when it does. */
export function notCheckedReason(finding: ReportFinding, report: Report): string | undefined {
  const call = finding.flowId;
  const flow = report.run.flows.find((entry) => entry.fixture === finding.fixture && entry.flowId === call);
  if (!flow) return `${call} didn't run in the new report`;
  const failure = report.testFailures.find((entry) => entry.fixture === finding.fixture && entry.flowId === call);
  if (failure) return `${call} hit a test failure (${failure.reason}): ${failure.detail}`;
  if (flow.status !== "completed") return `${call} didn't complete (${flow.status})`;
  for (const criterion of finding.criteria) {
    const row = report.coverage.find((entry) => entry.ruleId === finding.rule.id && entry.criterion.id === criterion.id);
    if (!row || row.notTested) {
      const why = row?.reasons?.length ? `: ${row.reasons.join("; ")}` : "";
      return `${finding.rule.id} wasn't tested for ${criterion.id}${why}`;
    }
  }
  return undefined;
}

/** Compares the old run's reports with the new run's. Lists are in folder order. */
export function compareReports(oldReports: readonly NamedReport[], newReports: readonly NamedReport[]): Comparison {
  const olds = byFolder("old", oldReports);
  const news = byFolder("new", newReports);
  const result: Comparison = {
    baseline: olds.size > 0,
    new: [],
    fixed: [],
    unchanged: [],
    notChecked: [],
    noLongerRun: [],
    foldersGone: [...olds.keys()].filter((folder) => !news.has(folder)).sort(),
    foldersAdded: [...news.keys()].filter((folder) => !olds.has(folder)).sort(),
    newConfirmed: 0,
    fails: false,
  };

  const folders = [...new Set([...olds.keys(), ...news.keys()])].sort();
  for (const folder of folders) {
    const oldReport = olds.get(folder);
    const newReport = news.get(folder);
    const oldGroups = oldReport ? grouped(folder, oldReport) : new Map<string, ReportFinding[]>();
    const newGroups = newReport ? grouped(folder, newReport) : new Map<string, ReportFinding[]>();

    for (const key of new Set([...newGroups.keys(), ...oldGroups.keys()])) {
      const oldLeft = [...(oldGroups.get(key) ?? [])];
      const newLeft: ReportFinding[] = [];
      // The same verdict pairs first: those are unchanged.
      for (const finding of newGroups.get(key) ?? []) {
        const same = oldLeft.findIndex((old) => old.verdict === finding.verdict);
        if (same >= 0) {
          oldLeft.splice(same, 1);
          result.unchanged.push({ folder, finding });
        } else newLeft.push(finding);
      }
      // Then the strongest left on each side pair: a stronger verdict is new, a weaker one unchanged.
      oldLeft.sort(byRank);
      newLeft.sort(byRank);
      newLeft.forEach((finding, index) => {
        const old = oldLeft[index];
        if (old && RANK[finding.verdict] < RANK[old.verdict]) result.unchanged.push({ folder, finding, was: old.verdict });
        else result.new.push(old ? { folder, finding, was: old.verdict } : { folder, finding });
      });
      // The old findings nothing matched are gone from the new run.
      for (const finding of oldLeft.slice(newLeft.length)) {
        if (!newReport) {
          result.noLongerRun.push({ folder, finding });
          continue;
        }
        const reason = notCheckedReason(finding, newReport);
        if (reason === undefined) result.fixed.push({ folder, finding });
        else result.notChecked.push({ folder, finding, reason });
      }
    }
  }

  result.newConfirmed = result.new.filter(({ finding }) => finding.verdict === "confirmed_failure").length;
  result.fails = result.baseline && result.newConfirmed > 0;
  return result;
}
