// The history of findings across several runs: which are new, fixed, still open, flaky or not
// checked, and a per-criterion trend of confirmed findings. A pure function on report objects, no
// I/O; reading the runs folder is the caller's job (`ally-ai watch`, the next card of feature #27).
//
// A finding is the key `findingKey` gives it (decision 0025), so compare, the PR check and watch
// never disagree. In each run a key is present (its strongest verdict), absent (only when the run
// really checked it, by `notCheckedReason`), or unknown (the run is a gap, holds no report, has no
// such folder, or the call or rule wasn't tested). Unknown runs are skipped, never read as absent.
// Runs are ordered by name, because a report holds no run time (decision 0015). Decision 0052.

import { findingKey, notCheckedReason, type NamedReport, type ReportVerdict } from "./compare.ts";
import type { Report, ReportFinding } from "./schema.ts";

/** One run: the reports of its folders, or a gap with the reason it couldn't be read. */
export interface WatchRun {
  name: string;
  reports: readonly NamedReport[] | { gap: string };
}

export interface WatchOptions {
  /** How many of the latest runs the window holds. */
  last: number;
}

/** A key's state in one run. */
export type WatchState = { state: "present"; verdict: ReportVerdict } | { state: "absent" } | { state: "unknown"; reason: string };

export interface WatchedFinding {
  folder: string;
  key: string;
  /** The latest run's finding when it is present there; otherwise the last one seen. */
  finding: ReportFinding;
  /** The previous known verdict, when the latest verdict differs from it (new and still open only). */
  was?: ReportVerdict;
  /** The key's state in each run of the window, in run order. */
  states: WatchState[];
}

export interface NotCheckedWatchedFinding extends WatchedFinding {
  /** Why the latest run doesn't show whether it was fixed. */
  reason: string;
}

export interface TrendRow {
  criterion: string;
  /** Confirmed findings naming the criterion in each run of the window, or null (a gap, never 0) when no report of the run tested it. */
  counts: (number | null)[];
}

export interface WatchResult {
  /** The window's run names, oldest first. */
  runs: string[];
  /** The latest run's name. */
  latest: string;
  /** Runs of the window that were gaps or held no report, with the reason. */
  gaps: { run: string; reason: string }[];
  /** False when no run before the latest in the window held a report: then nothing fails. */
  baseline: boolean;
  new: WatchedFinding[];
  fixed: WatchedFinding[];
  stillOpen: WatchedFinding[];
  flaky: WatchedFinding[];
  notChecked: NotCheckedWatchedFinding[];
  /** One row per criterion, by criterion id. */
  trend: TrendRow[];
  /** New confirmed findings, the ones that fail. */
  newConfirmed: number;
  /** True when there is a baseline and at least one new confirmed finding. Flaky never counts. */
  fails: boolean;
}

const RANK: Record<ReportVerdict, number> = { confirmed_failure: 2, suspected_failure: 1, inconclusive: 0 };
const NO_REPORT = "the run holds no report";
/** The order of run names and criterion ids: numeric collation, so `9` comes before `10` and `2.4.3` before `2.4.11`. */
export const compareNames = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** A run with its reports by folder, or the reason it is a gap. */
type ReadRun = { name: string; folders: Map<string, Report> } | { name: string; gap: string };

function readRun(run: WatchRun): ReadRun {
  if (!Array.isArray(run.reports)) return { name: run.name, gap: (run.reports as { gap: string }).gap };
  const folders = new Map<string, Report>();
  for (const { folder, report } of run.reports as readonly NamedReport[]) {
    if (folders.has(folder)) throw new Error(`the run ${JSON.stringify(run.name)} names the folder ${JSON.stringify(folder)} twice`);
    folders.set(folder, report);
  }
  return folders.size > 0 ? { name: run.name, folders } : { name: run.name, gap: NO_REPORT };
}

/** The strongest finding of each key in a report, failures and inconclusive results alike. */
function strongest(folder: string, report: Report): Map<string, ReportFinding> {
  const byKey = new Map<string, ReportFinding>();
  for (const finding of [...report.findings, ...report.inconclusive]) {
    const key = findingKey(folder, finding);
    const held = byKey.get(key);
    if (!held || RANK[finding.verdict] > RANK[held.verdict]) byKey.set(key, finding);
  }
  return byKey;
}

/** Classifies every finding of the window's runs, and counts the trend. Lists are in key order. */
export function watchRuns(runs: readonly WatchRun[], options: WatchOptions): WatchResult {
  if (!Number.isInteger(options.last) || options.last < 1) throw new Error(`last must be a whole number of runs, at least 1 (got ${options.last})`);
  if (runs.length === 0) throw new Error("there is no run to watch");
  const names = new Set<string>();
  for (const { name } of runs) {
    if (names.has(name)) throw new Error(`two runs are named ${JSON.stringify(name)}`);
    names.add(name);
  }

  const window = [...runs].sort((a, b) => compareNames(a.name, b.name)).slice(-options.last).map(readRun);
  const latestIndex = window.length - 1;

  // Each key's strongest finding per run, and the folder it belongs to.
  const folderOf = new Map<string, string>();
  const seen = window.map((run) => {
    const keys = new Map<string, ReportFinding>();
    if ("gap" in run) return keys;
    for (const [folder, report] of run.folders) {
      for (const [key, finding] of strongest(folder, report)) {
        keys.set(key, finding);
        folderOf.set(key, folder);
      }
    }
    return keys;
  });

  const result: WatchResult = {
    runs: window.map((run) => run.name),
    latest: window[latestIndex]!.name,
    gaps: window.flatMap((run) => ("gap" in run ? [{ run: run.name, reason: run.gap }] : [])),
    baseline: window.slice(0, latestIndex).some((run) => "folders" in run),
    new: [],
    fixed: [],
    stillOpen: [],
    flaky: [],
    notChecked: [],
    trend: trend(window),
    newConfirmed: 0,
    fails: false,
  };

  for (const key of [...folderOf.keys()].sort()) {
    const folder = folderOf.get(key)!;
    // The finding absence is checked against: the last one seen, for its call, rule and criteria.
    const lastSeen = seen.map((keys) => keys.get(key)).filter((finding) => finding !== undefined).at(-1)!;
    const states: WatchState[] = window.map((run, index) => {
      const present = seen[index]!.get(key);
      if (present) return { state: "present", verdict: present.verdict };
      if ("gap" in run) return { state: "unknown", reason: run.gap };
      const report = run.folders.get(folder);
      if (!report) return { state: "unknown", reason: `the run has no folder ${JSON.stringify(folder)}` };
      const reason = notCheckedReason(lastSeen, report);
      return reason === undefined ? { state: "absent" } : { state: "unknown", reason };
    });

    const known = states.filter((state) => state.state !== "unknown");
    const flips = known.slice(1).filter((state, index) => state.state !== known[index]!.state).length;
    const latest = states[latestIndex]!;
    const latestFinding = seen[latestIndex]!.get(key);
    const entry: WatchedFinding = { folder, key, finding: latestFinding ?? lastSeen, states };

    // The last known state before the latest run: a fix, a gap and a change of verdict are measured against it.
    const previous = states.slice(0, latestIndex).filter((state) => state.state !== "unknown").at(-1);

    if (flips >= 2) result.flaky.push(entry);
    // Fixed on an earlier night, and absent or unknown since: in no list, as compareReports lists nothing absent on both sides.
    else if (latest.state !== "present" && previous?.state !== "present") continue;
    else if (latest.state === "unknown") result.notChecked.push({ ...entry, reason: latest.reason });
    else if (latest.state === "absent") result.fixed.push(entry);
    else {
      if (previous?.state === "present" && previous.verdict !== latest.verdict) entry.was = previous.verdict;
      if (previous?.state === "present" && RANK[latest.verdict] <= RANK[previous.verdict]) result.stillOpen.push(entry);
      else result.new.push(entry);
    }
  }

  result.newConfirmed = result.new.filter(({ finding }) => finding.verdict === "confirmed_failure").length;
  result.fails = result.baseline && result.newConfirmed > 0;
  return result;
}

/**
 * Confirmed findings per criterion and run, summed over the run's folders. A cell is a gap (null)
 * when the run is a gap, or no report in it tested the criterion and none has a confirmed finding
 * naming it: a finding shows the criterion was tested, whatever the coverage rows say.
 */
function trend(window: readonly ReadRun[]): TrendRow[] {
  const criteria = new Set<string>();
  const cells = window.map((run) => {
    const counts = new Map<string, number>();
    const tested = new Set<string>();
    if ("gap" in run) return { counts, tested };
    for (const report of run.folders.values()) {
      for (const row of report.coverage) {
        criteria.add(row.criterion.id);
        if (!row.notTested) tested.add(row.criterion.id);
      }
      for (const finding of report.findings) {
        if (finding.verdict !== "confirmed_failure") continue;
        for (const id of new Set(finding.criteria.map((criterion) => criterion.id))) {
          criteria.add(id);
          tested.add(id);
          counts.set(id, (counts.get(id) ?? 0) + 1);
        }
      }
    }
    return { counts, tested };
  });
  return [...criteria].sort(compareNames).map((criterion) => ({
    criterion,
    counts: cells.map(({ counts, tested }) => (tested.has(criterion) ? (counts.get(criterion) ?? 0) : null)),
  }));
}
