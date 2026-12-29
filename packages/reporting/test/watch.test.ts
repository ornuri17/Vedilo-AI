// watchRuns on reports built by buildReport from results files written for the test, as
// compare.test.ts builds them: the sequences (appears, still open, fixed, flickers, suspected to
// confirmed), the states that are unknown and never absent, the trend with its gaps, and the window.

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Finding } from "@ally-ai/shared";
import { buildReport, findingKey, readRun, watchRuns, type NamedReport, type Report, type WatchResult, type WatchRun } from "../src/index.ts";
import { coverage, finding, tempDir, testFailure, writeResults, type FixtureSpec } from "./helpers.ts";

const NAME = "main/form/textbox[full name]";
const EMAIL = "main/form/textbox[email]";

let ids = 0;
const tested = (findings: Finding[] = []) => coverage({ outcome: findings.length > 0 ? findings[0]!.verdict : "pass", findingIds: findings.map((entry) => entry.id) });

/** The report of one call that ran the label rule, as audit writes it: fixture and flow are the call. */
function report(findings: Finding[], spec: Omit<FixtureSpec, "findings"> = {}): Report {
  const dir = tempDir();
  writeResults(dir, [{ fixture: "audit-1", flows: [{ flowId: "audit-1", scenario: "initial-state", status: "completed" }], coverage: [tested(findings)], ...spec, findings }]);
  return buildReport(readRun(join(dir, "results.json")));
}
const at = (treePath: string, overrides: Partial<Finding> = {}) => finding({ id: `f-${++ids}`, flowId: "audit-1", element: { role: "textbox", name: "x", semanticKey: treePath, treePath }, ...overrides });
const suspected = (treePath: string) => at(treePath, { verdict: "suspected_failure" });
const clean = () => report([]);
const blocked = () => report([], { flows: [{ flowId: "audit-1", scenario: "initial-state", status: "test_failure" }], testFailures: [testFailure({ flowId: "audit-1", reason: "captcha" })], coverage: [] });
const untested = () => report([], { coverage: [coverage({ outcome: "not_tested", reason: "the page has no form" })] });

/** Runs named 1, 2, 3… in the order given, each holding one folder "a" (or a gap). */
function nights(...reports: (Report | { gap: string } | NamedReport[])[]): WatchRun[] {
  return reports.map((entry, index) => ({
    name: String(index + 1),
    reports: Array.isArray(entry) ? entry : "gap" in entry ? entry : [{ folder: "a", report: entry }],
  }));
}

/** The lists as `<verdict> <tree path>` per entry, so a test reads them at a glance. */
function lists(result: WatchResult) {
  const show = (entries: { finding: { verdict: string; element?: { treePath: string } }; was?: string }[]) =>
    entries.map(({ finding: entry, was }) => `${entry.verdict} ${entry.element?.treePath ?? "(page)"}${was ? ` was ${was}` : ""}`);
  return { new: show(result.new), fixed: show(result.fixed), stillOpen: show(result.stillOpen), flaky: show(result.flaky), notChecked: show(result.notChecked) };
}
const none = { new: [], fixed: [], stillOpen: [], flaky: [], notChecked: [] };

describe("watchRuns", () => {
  describe("the sequences", () => {
    it("a finding that appears is new, and fails when there is a baseline", () => {
      const result = watchRuns(nights(clean(), clean(), report([at(NAME), at(EMAIL)]), report([at(NAME)])), { last: 7 });
      // NAME appeared in run 3 and stayed: still open in run 4. EMAIL appeared in run 3 and went away in
      // run 4: absent, present, absent is two flips, so flaky, not "new, then fixed".
      expect(lists(result)).toEqual({ ...none, stillOpen: [`confirmed_failure ${NAME}`], flaky: [`confirmed_failure ${EMAIL}`] });

      const appears = watchRuns(nights(clean(), clean(), report([at(NAME)])), { last: 7 });
      expect(lists(appears)).toEqual({ ...none, new: [`confirmed_failure ${NAME}`] });
      expect(appears).toMatchObject({ baseline: true, newConfirmed: 1, fails: true, runs: ["1", "2", "3"], latest: "3", gaps: [] });
      expect(appears.new[0]).toMatchObject({ folder: "a", key: findingKey("a", appears.new[0]!.finding), states: [{ state: "absent" }, { state: "absent" }, { state: "present", verdict: "confirmed_failure" }] });
    });

    it("a first sighting is new; with no earlier report there is no baseline and nothing fails", () => {
      const only = watchRuns(nights(report([at(NAME)])), { last: 7 });
      expect(lists(only).new).toEqual([`confirmed_failure ${NAME}`]);
      expect(only).toMatchObject({ baseline: false, newConfirmed: 1, fails: false });

      // A folder that is new tonight: its findings are first sightings, and fail against the other folder's baseline.
      const added = watchRuns(nights(clean(), [{ folder: "a", report: clean() }, { folder: "b", report: report([at(NAME)]) }]), { last: 7 });
      expect(lists(added).new).toEqual([`confirmed_failure ${NAME}`]);
      expect(added.new[0]!.states).toEqual([{ state: "unknown", reason: 'the run has no folder "b"' }, { state: "present", verdict: "confirmed_failure" }]);
      expect(added.fails).toBe(true);
    });

    it("a finding in every run is still open, and doesn't fail", () => {
      const result = watchRuns(nights(report([at(NAME)]), report([at(NAME)]), report([at(NAME)])), { last: 7 });
      expect(lists(result)).toEqual({ ...none, stillOpen: [`confirmed_failure ${NAME}`] });
      expect(result).toMatchObject({ newConfirmed: 0, fails: false });
    });

    it("a finding gone from a run that checked it is fixed", () => {
      const result = watchRuns(nights(report([at(NAME)]), report([at(NAME)]), clean()), { last: 7 });
      expect(lists(result)).toEqual({ ...none, fixed: [`confirmed_failure ${NAME}`] });
      expect(result.fixed[0]!.states.at(-1)).toEqual({ state: "absent" });
      expect(result.fails).toBe(false);
    });

    it("a finding fixed on an earlier night is in no list, also when the latest run didn't check it", () => {
      expect(lists(watchRuns(nights(report([at(NAME)]), clean(), clean()), { last: 7 }))).toEqual(none);
      expect(lists(watchRuns(nights(report([at(NAME)]), clean(), clean(), clean(), clean()), { last: 7 }))).toEqual(none);
      // Present, clean, then a run that didn't check it: the fix stands, so not "not checked".
      expect(lists(watchRuns(nights(report([at(NAME)]), clean(), blocked()), { last: 7 }))).toEqual(none);
      expect(lists(watchRuns(nights(report([at(NAME)]), clean(), { gap: "no report.json" }), { last: 7 }))).toEqual(none);
    });

    it("a finding that flickers is flaky, never new or fixed twice, and never fails", () => {
      const back = watchRuns(nights(report([at(NAME)]), clean(), report([at(NAME)])), { last: 7 });
      expect(lists(back)).toEqual({ ...none, flaky: [`confirmed_failure ${NAME}`] });
      expect(back).toMatchObject({ newConfirmed: 0, fails: false });

      const flicker = watchRuns(nights(clean(), report([at(NAME)]), report([at(NAME)]), clean(), report([at(NAME)]), clean()), { last: 7 });
      expect(lists(flicker)).toEqual({ ...none, flaky: [`confirmed_failure ${NAME}`] });

      // Appears and goes away inside the window: flaky, not "new, then fixed".
      expect(lists(watchRuns(nights(clean(), report([at(NAME)]), clean()), { last: 7 }))).toEqual({ ...none, flaky: [`confirmed_failure ${NAME}`] });
    });

    it("suspected to confirmed is new, with the old verdict; confirmed to suspected is still open", () => {
      const up = watchRuns(nights(report([suspected(NAME)]), report([suspected(NAME)]), report([at(NAME)])), { last: 7 });
      expect(lists(up)).toEqual({ ...none, new: [`confirmed_failure ${NAME} was suspected_failure`] });
      expect(up).toMatchObject({ newConfirmed: 1, fails: true });

      // The rise was a run ago: still open now.
      expect(lists(watchRuns(nights(report([suspected(NAME)]), report([at(NAME)]), report([at(NAME)])), { last: 7 }))).toEqual({ ...none, stillOpen: [`confirmed_failure ${NAME}`] });

      const down = watchRuns(nights(report([at(NAME)]), report([suspected(NAME)])), { last: 7 });
      expect(lists(down)).toEqual({ ...none, stillOpen: [`suspected_failure ${NAME} was confirmed_failure`] });
      expect(down.fails).toBe(false);
    });

    it("takes a key's strongest verdict in a run, and inconclusive results are watched too", () => {
      const both = watchRuns(nights(report([suspected(NAME)]), report([suspected(NAME), at(NAME)])), { last: 7 });
      expect(lists(both).new).toEqual([`confirmed_failure ${NAME} was suspected_failure`]);

      const unsure = at(NAME, { verdict: "inconclusive", evidenceStrength: "dom" });
      const result = watchRuns(nights(clean(), report([unsure])), { last: 7 });
      expect(lists(result).new).toEqual([`inconclusive ${NAME}`]);
      expect(result).toMatchObject({ newConfirmed: 0, fails: false });
    });
  });

  describe("never reads a run that didn't check a finding as absent", () => {
    it("a blocked call in the latest run gives not checked, with the reason", () => {
      const result = watchRuns(nights(report([at(NAME)]), blocked()), { last: 7 });
      expect(lists(result)).toEqual({ ...none, notChecked: [`confirmed_failure ${NAME}`] });
      expect(result.notChecked[0]!.reason).toMatch(/^audit-1 hit a test failure \(captcha\)/);
    });

    it("an untested rule in the latest run gives not checked, with the run's reason", () => {
      const result = watchRuns(nights(report([at(NAME)]), untested()), { last: 7 });
      expect(lists(result)).toEqual({ ...none, notChecked: [`confirmed_failure ${NAME}`] });
      expect(result.notChecked[0]!.reason).toBe("rule.forms.label-present wasn't tested for 1.3.1: the page has no form");
    });

    it("a missing run is unknown: skipped in the middle, not checked when it is the latest", () => {
      const middle = watchRuns(nights(report([at(NAME)]), { gap: "report.json didn't validate" }, report([at(NAME)])), { last: 7 });
      expect(lists(middle)).toEqual({ ...none, stillOpen: [`confirmed_failure ${NAME}`] });
      expect(middle.stillOpen[0]!.states[1]).toEqual({ state: "unknown", reason: "report.json didn't validate" });
      expect(middle.gaps).toEqual([{ run: "2", reason: "report.json didn't validate" }]);

      const latest = watchRuns(nights(report([at(NAME)]), { gap: "the folder is empty" }), { last: 7 });
      expect(lists(latest)).toEqual({ ...none, notChecked: [`confirmed_failure ${NAME}`] });
      expect(latest.notChecked[0]!.reason).toBe("the folder is empty");

      // A run that holds no report is a gap too.
      const empty = watchRuns(nights(report([at(NAME)]), []), { last: 7 });
      expect(empty.notChecked[0]!.reason).toBe("the run holds no report");
      expect(empty.gaps).toEqual([{ run: "2", reason: "the run holds no report" }]);
    });

    it("a missing folder is unknown: skipped in the middle, not checked when it is the latest", () => {
      const other = (report: Report): NamedReport[] => [{ folder: "b", report }];
      const middle = watchRuns(nights(report([at(NAME)]), other(clean()), report([at(NAME)])), { last: 7 });
      expect(lists(middle)).toEqual({ ...none, stillOpen: [`confirmed_failure ${NAME}`] });

      const latest = watchRuns(nights(report([at(NAME)]), other(clean())), { last: 7 });
      expect(lists(latest)).toEqual({ ...none, notChecked: [`confirmed_failure ${NAME}`] });
      expect(latest.notChecked[0]!.reason).toBe('the run has no folder "a"');
    });

    it("a blocked or untested run between two sightings isn't a flip", () => {
      expect(lists(watchRuns(nights(report([at(NAME)]), blocked(), untested(), report([at(NAME)])), { last: 7 }))).toEqual({ ...none, stillOpen: [`confirmed_failure ${NAME}`] });
      // And a fix seen after a blocked run is still a fix.
      expect(lists(watchRuns(nights(report([at(NAME)]), blocked(), clean()), { last: 7 }))).toEqual({ ...none, fixed: [`confirmed_failure ${NAME}`] });
    });
  });

  describe("the trend", () => {
    it("counts each run's confirmed findings per criterion, summed over its folders", () => {
      const label = (treePath: string, wcag = ["1.3.1"]) => at(treePath, { wcag });
      const runs: WatchRun[] = [
        { name: "1", reports: [{ folder: "a", report: report([label(NAME), label(EMAIL), suspected("main/x")]) }] },
        { name: "2", reports: [{ folder: "a", report: report([label(NAME, ["1.3.1", "4.1.2"])]) }, { folder: "b", report: report([label(EMAIL)]) }] },
        { name: "3", reports: [{ folder: "a", report: clean() }] },
      ];
      const result = watchRuns(runs, { last: 7 });
      const row = (criterion: string) => result.trend.find((entry) => entry.criterion === criterion)?.counts;
      expect(row("1.3.1")).toEqual([2, 2, 0]);
      // 4.1.2 had no tested row: a gap in runs 1 and 3, but counted where a confirmed finding names it.
      expect(row("4.1.2")).toEqual([null, 1, null]);

      // Each count equals the confirmed findings naming the criterion in the run's reports.
      runs.forEach((run, index) => {
        const reports = run.reports as NamedReport[];
        const confirmed = reports.flatMap(({ report: entry }) => entry.findings).filter((entry) => entry.verdict === "confirmed_failure" && entry.criteria.some((criterion) => criterion.id === "1.3.1"));
        expect(row("1.3.1")![index]).toBe(confirmed.length);
      });
    });

    it("is a gap, never 0, for a missing run or an untested criterion", () => {
      const result = watchRuns(nights(report([at(NAME)]), { gap: "no report.json" }, untested(), clean()), { last: 7 });
      expect(result.trend.find((entry) => entry.criterion === "1.3.1")!.counts).toEqual([1, null, null, 0]);
      // A criterion no rule ran for in any run is a row of gaps.
      expect(result.trend.find((entry) => entry.criterion === "2.4.7")!.counts).toEqual([null, null, null, null]);
    });

    it("orders criteria by id with numbers compared as numbers", () => {
      const criteria = watchRuns(nights(clean()), { last: 1 }).trend.map((entry) => entry.criterion);
      expect(criteria).toEqual([...criteria].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })));
      expect(criteria.indexOf("2.4.3")).toBeGreaterThanOrEqual(0);
      expect(criteria.indexOf("2.4.3")).toBeLessThan(criteria.indexOf("2.4.11"));
    });
  });

  describe("the window", () => {
    it("sorts runs by name with numeric collation and keeps the last ones", () => {
      const runs: WatchRun[] = [
        { name: "10", reports: [{ folder: "a", report: clean() }] },
        { name: "9", reports: [{ folder: "a", report: clean() }] },
        { name: "2", reports: [{ folder: "a", report: report([at(NAME)]) }] },
        { name: "1", reports: [{ folder: "a", report: clean() }] },
      ];
      // 1 clean, 2 present, 9 clean, 10 clean: flaky over all four.
      expect(lists(watchRuns(runs, { last: 4 }))).toEqual({ ...none, flaky: [`confirmed_failure ${NAME}`] });
      // Over the last three the fix was in run 9, a night before the latest: in no list.
      const cut = watchRuns(runs, { last: 3 });
      expect(cut.runs).toEqual(["2", "9", "10"]);
      expect(lists(cut)).toEqual(none);
      // A window that ends on the night of the fix shows it as fixed.
      const night = watchRuns(runs.filter((run) => run.name !== "10"), { last: 2 });
      expect(night.runs).toEqual(["2", "9"]);
      expect(lists(night)).toEqual({ ...none, fixed: [`confirmed_failure ${NAME}`] });
      // Cut to two, the finding is outside the window and isn't listed at all.
      expect(lists(watchRuns(runs, { last: 2 }))).toEqual(none);

      const dated = watchRuns([{ name: "2026-12-29T0300Z-41", reports: [] }, { name: "2026-12-28T0300Z-40", reports: [] }], { last: 7 });
      expect(dated.runs).toEqual(["2026-12-28T0300Z-40", "2026-12-29T0300Z-41"]);
    });

    it("a window of one run has no baseline", () => {
      const result = watchRuns(nights(clean(), report([at(NAME)])), { last: 1 });
      expect(result).toMatchObject({ runs: ["2"], baseline: false, fails: false });
      expect(lists(result).new).toEqual([`confirmed_failure ${NAME}`]);
    });
  });

  it("refuses two folders with one name in a run, two runs with one name, no run and a bad window", () => {
    const entry = clean();
    expect(() => watchRuns([{ name: "1", reports: [{ folder: "a", report: entry }, { folder: "a", report: entry }] }], { last: 7 })).toThrow(/names the folder "a" twice/);
    expect(() => watchRuns([...nights(entry), ...nights(entry)], { last: 7 })).toThrow(/two runs are named "1"/);
    expect(() => watchRuns([], { last: 7 })).toThrow(/no run/);
    for (const last of [0, -1, 1.5, Number.NaN]) expect(() => watchRuns(nights(entry), { last })).toThrow(/last must be/);
  });

  it("does no I/O: it reads the objects it is given and leaves them as they were", () => {
    const runs = nights(report([at(NAME)]), { gap: "x" }, report([at(EMAIL)]));
    const before = JSON.stringify(runs);
    watchRuns(runs, { last: 7 });
    expect(JSON.stringify(runs)).toBe(before);
  });
});
