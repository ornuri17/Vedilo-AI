// compareReports on reports built by buildReport from results files written for the test: new,
// fixed and unchanged findings, duplicates, a verdict that moves, and the cases that are never
// "fixed" (a test failure, an untested rule, a call that didn't run, a folder that is gone).

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Finding } from "@ally-ai/shared";
import { buildReport, compareReports, findingKey, readRun, type Comparison, type NamedReport, type Report } from "../src/index.ts";
import { coverage, finding, tempDir, testFailure, writeResults, type FixtureSpec } from "./helpers.ts";

const NAME = "main/form/textbox[full name]";
const EMAIL = "main/form/textbox[email]";

let ids = 0;
/** A finding with its own id, so one report can hold two that match. */
const failure = (overrides: Partial<Finding> = {}) => finding({ id: `f-${++ids}`, ...overrides });
const tested = (findings: Finding[] = []) => coverage({ outcome: findings.length > 0 ? findings[0]!.verdict : "pass", findingIds: findings.map((entry) => entry.id) });

/** The report of one call that ran the label rule, as audit writes it: fixture and flow are the call. */
function report(findings: Finding[], spec: Omit<FixtureSpec, "findings"> = {}): Report {
  const dir = tempDir();
  writeResults(dir, [{ fixture: "audit-1", flows: [{ flowId: "audit-1", scenario: "initial-state", status: "completed" }], coverage: [tested(findings)], ...spec, findings }]);
  return buildReport(readRun(join(dir, "results.json")));
}
const at = (treePath: string, overrides: Partial<Finding> = {}) => failure({ flowId: "audit-1", element: { role: "textbox", name: "x", semanticKey: treePath, treePath }, ...overrides });
const run = (...reports: [string, Report][]): NamedReport[] => reports.map(([folder, entry]) => ({ folder, report: entry }));

/** The lists as `<verdict> <tree path>` per entry, so a test reads them at a glance. */
function lists(result: Comparison) {
  const show = (entries: { finding: { verdict: string; element?: { treePath: string } }; was?: string }[]) =>
    entries.map(({ finding: entry, was }) => `${entry.verdict} ${entry.element?.treePath ?? "(page)"}${was ? ` was ${was}` : ""}`);
  return { new: show(result.new), fixed: show(result.fixed), unchanged: show(result.unchanged), notChecked: show(result.notChecked), noLongerRun: show(result.noLongerRun) };
}

describe("compareReports", () => {
  it("lists new, fixed and unchanged findings, and fails only on a new confirmed one", () => {
    const old = run(["sign-up", report([at(NAME), at(EMAIL)])]);
    const changed = run(["sign-up", report([at(EMAIL), at("main/form/checkbox[tips]")])]);
    const result = compareReports(old, changed);
    expect(lists(result)).toEqual({ new: ["confirmed_failure main/form/checkbox[tips]"], fixed: [`confirmed_failure ${NAME}`], unchanged: [`confirmed_failure ${EMAIL}`], notChecked: [], noLongerRun: [] });
    expect(result).toMatchObject({ baseline: true, newConfirmed: 1, fails: true, foldersGone: [], foldersAdded: [] });
    expect(result.new[0]!.folder).toBe("sign-up");

    const same = compareReports(old, old);
    expect(same).toMatchObject({ newConfirmed: 0, fails: false, new: [], fixed: [] });
    expect(same.unchanged).toHaveLength(2);
  });

  it("matches on folder, rule, sorted criteria and tree path, not on id, call text or step", () => {
    const old = at(NAME, { wcag: ["4.1.2", "1.3.1"], stepId: "s1" });
    const moved = at(NAME, { wcag: ["1.3.1", "4.1.2"], stepId: "s9", observed: "other words" });
    const built = report([old]);
    const rebuilt = report([moved]);
    expect(findingKey("a", built.findings[0]!)).toBe(findingKey("a", rebuilt.findings[0]!));
    expect(compareReports(run(["a", built]), run(["a", rebuilt])).unchanged).toHaveLength(1);

    // The same finding in another folder, or on another rule, is a different finding.
    expect(findingKey("a", built.findings[0]!)).not.toBe(findingKey("b", built.findings[0]!));
    const otherRule = report([at(NAME, { rule: { id: "rule.forms.autocomplete-valid", version: 1 } })]);
    expect(compareReports(run(["a", built]), run(["a", otherRule])).newConfirmed).toBe(1);
  });

  it("matches a finding with no element as (page)", () => {
    const page = report([failure({ flowId: "audit-1", element: undefined })]);
    expect(findingKey("a", page.findings[0]!)).toContain("(page)");
    expect(compareReports(run(["a", page]), run(["a", page])).unchanged).toHaveLength(1);
  });

  it("compares counts, so two identical findings stay two", () => {
    const one = report([at(NAME)]);
    const two = report([at(NAME), at(NAME)]);
    expect(lists(compareReports(run(["a", one]), run(["a", two])))).toMatchObject({ new: [`confirmed_failure ${NAME}`], unchanged: [`confirmed_failure ${NAME}`] });
    expect(lists(compareReports(run(["a", two]), run(["a", one])))).toMatchObject({ fixed: [`confirmed_failure ${NAME}`], unchanged: [`confirmed_failure ${NAME}`] });
  });

  it("counts suspected to confirmed as a new confirmed finding, and confirmed to suspected as unchanged with the old verdict", () => {
    const suspected = report([at(NAME, { verdict: "suspected_failure" })]);
    const confirmed = report([at(NAME)]);
    const up = compareReports(run(["a", suspected]), run(["a", confirmed]));
    expect(lists(up)).toMatchObject({ new: [`confirmed_failure ${NAME} was suspected_failure`], unchanged: [], fixed: [] });
    expect(up).toMatchObject({ newConfirmed: 1, fails: true });

    const down = compareReports(run(["a", confirmed]), run(["a", suspected]));
    expect(lists(down)).toMatchObject({ new: [], unchanged: [`suspected_failure ${NAME} was confirmed_failure`], fixed: [] });
    expect(down.fails).toBe(false);
  });

  it("compares inconclusive results too, and they never fail the check", () => {
    const unsure = at(NAME, { verdict: "inconclusive", evidenceStrength: "dom" });
    const old = report([]);
    const changed = report([unsure]);
    expect(changed.inconclusive).toHaveLength(1);
    const result = compareReports(run(["a", old]), run(["a", changed]));
    expect(lists(result).new).toEqual([`inconclusive ${NAME}`]);
    expect(result).toMatchObject({ newConfirmed: 0, fails: false });

    // Inconclusive to confirmed is a new confirmed finding.
    expect(compareReports(run(["a", changed]), run(["a", report([at(NAME)])]))).toMatchObject({ newConfirmed: 1, fails: true });
  });

  describe("never calls a finding fixed unless the new run checked it", () => {
    const old = run(["a", report([at(NAME)])]);

    it("a call with a test failure gives not checked", () => {
      const blocked = report([], { flows: [{ flowId: "audit-1", scenario: "initial-state", status: "test_failure" }], testFailures: [testFailure({ flowId: "audit-1", reason: "captcha" })], coverage: [] });
      const result = compareReports(old, run(["a", blocked]));
      expect(result.fixed).toEqual([]);
      expect(result.notChecked).toHaveLength(1);
      expect(result.notChecked[0]!.reason).toMatch(/^audit-1 hit a test failure \(captcha\)/);
    });

    it("a test failure on a call that still says completed gives not checked", () => {
      const blocked = report([], { testFailures: [testFailure({ flowId: "audit-1", reason: "sso" })] });
      expect(compareReports(old, run(["a", blocked])).notChecked[0]!.reason).toMatch(/test failure \(sso\)/);
    });

    it("a rule that wasn't tested gives not checked, with the run's reason", () => {
      const untested = report([], { coverage: [coverage({ outcome: "not_tested", reason: "the page has no form" })] });
      const result = compareReports(old, run(["a", untested]));
      expect(result.fixed).toEqual([]);
      expect(result.notChecked[0]!.reason).toBe("rule.forms.label-present wasn't tested for 1.3.1: the page has no form");

      const noRow = report([], { coverage: [] });
      expect(compareReports(old, run(["a", noRow])).notChecked[0]!.reason).toMatch(/wasn't tested for 1\.3\.1/);
    });

    it("a rule tested for only one of the finding's criteria gives not checked", () => {
      const both = run(["a", report([at(NAME, { wcag: ["1.3.1", "4.1.2"] })])]);
      const half = report([], { coverage: [tested()] });
      expect(compareReports(both, run(["a", half])).notChecked[0]!.reason).toMatch(/wasn't tested for 4\.1\.2/);
    });

    it("a call that didn't run, or was parked, gives not checked", () => {
      const other = report([], { fixture: "audit-2", flows: [{ flowId: "audit-2", scenario: "initial-state", status: "completed" }] });
      expect(compareReports(old, run(["a", other])).notChecked[0]!.reason).toBe("audit-1 didn't run in the new report");
      const parked = report([], { flows: [{ flowId: "audit-1", scenario: "initial-state", status: "parked" }] });
      expect(compareReports(old, run(["a", parked])).notChecked[0]!.reason).toBe("audit-1 didn't complete (parked)");
    });

    it("a folder gone from the new run gives no longer run", () => {
      const result = compareReports(run(["a", report([at(NAME)])], ["b", report([at(EMAIL)])]), run(["b", report([at(EMAIL)])], ["c", report([])]));
      expect(lists(result)).toMatchObject({ noLongerRun: [`confirmed_failure ${NAME}`], fixed: [], notChecked: [] });
      expect(result).toMatchObject({ foldersGone: ["a"], foldersAdded: ["c"] });
    });
  });

  it("with no old report has no baseline: every finding is new and none fails the check", () => {
    const result = compareReports([], run(["a", report([at(NAME)])]));
    expect(result).toMatchObject({ baseline: false, newConfirmed: 1, fails: false, foldersAdded: ["a"] });
    expect(lists(result).new).toEqual([`confirmed_failure ${NAME}`]);
  });

  it("a new folder's confirmed finding fails the check when there is a baseline", () => {
    expect(compareReports(run(["a", report([])]), run(["a", report([])], ["b", report([at(NAME)])]))).toMatchObject({ newConfirmed: 1, fails: true, foldersAdded: ["b"] });
  });

  it("refuses two reports with one folder name", () => {
    const entry = report([]);
    expect(() => compareReports(run(["a", entry], ["a", entry]), [])).toThrow(/twice/);
  });

  it("does no I/O: it compares the objects it is given and leaves them as they were", () => {
    const old = run(["a", report([at(NAME)])]);
    const changed = run(["a", report([at(EMAIL)])]);
    const before = JSON.stringify([old, changed]);
    compareReports(old, changed);
    expect(JSON.stringify([old, changed])).toBe(before);
  });
});
