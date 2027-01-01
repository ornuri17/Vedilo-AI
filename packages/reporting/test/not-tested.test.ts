// One base for "not tested" (issue #234, decision 234-one-not-tested-count): in a report with a
// ledger, the message, the summary and the HTML field count what the ledger shows as "not tested
// in this run". And a criterion the run never reached says what stopped the run.

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PHASE1_CRITERIA } from "@vedilo/shared";
import { NO_COVERAGE, buildLedger, buildReport, ledgerTested, readRun, renderHtml, stoppedReason, type Report, type RunStops } from "../src/index.ts";
import { coverage, repoLedger, tempDir, testFailure, writeResults, type FixtureSpec } from "./helpers.ts";

function reportOf(fixtures: FixtureSpec[]): Report {
  const dir = tempDir();
  writeResults(dir, fixtures);
  return buildReport(readRun(join(dir, "results.json")), { ledger: repoLedger() });
}

const notTestedNumbers = (message: string) => [...message.matchAll(/(\d+) (?:criteria|criterion)? ?(?:were|was) not tested/g)].map((m) => Number(m[1]));

// A clean run like fx-01's: two rules pass, and the flash rule leaves 2.3.1 to a person, which the
// ledger shows as "needs a person" but the old count over the phase 1 criteria counted as not tested.
const flashToPerson = coverage({ wcag: "2.3.1", ruleId: "rule.flash.three-flashes", outcome: "not_tested", reasonCode: "needs_person", reason: "a clean recording covers only what was played" });
const clean: FixtureSpec = { coverage: [coverage(), coverage({ wcag: "4.1.2", ruleId: "rule.controls.accessible-name" }), flashToPerson] };

describe("the not-tested count in a report with a ledger", () => {
  const report = reportOf([clean]);
  const ledger = report.ledger!;
  const notTested = ledger.counts["not tested in this run"];

  it("is the ledger's count in the summary, and the old phase 1 count would differ", () => {
    expect(ledger.rows.find((row) => row.id === "2.3.1")?.status).toBe("needs a person");
    expect(report.summary.criteriaNotTested).toBe(notTested);
    expect(report.summary.criteriaTested).toBe(ledgerTested(ledger));
    expect(report.summary.criteriaTested).toBe(ledger.rows.filter((row) => row.status === "settled" || row.status === "flagged only").length);
    // What the old code reported: the phase 1 criteria minus those tested. 2.3.1 is in it.
    const tested = new Set(report.coverage.filter((row) => !row.notTested).map((row) => row.criterion.id));
    const old = PHASE1_CRITERIA.filter((criterion) => !tested.has(criterion.id)).length;
    expect(old).not.toBe(notTested);
  });

  it("appears once in the message, as the ledger's", () => {
    expect(report.state).toBe("no_failures");
    expect(notTestedNumbers(report.stateMessage)).toEqual([notTested]);
    expect(report.stateMessage).toBe(
      `No failures found. This is not a pass: 0 checks were inconclusive; of the 55 criteria, ${ledger.counts.settled} are settled by Vedilo, ${ledger.counts["needs a person"]} ${ledger.counts["needs a person"] === 1 ? "needs" : "need"} a person, ${ledger.counts["not built yet"]} are not built yet and ${notTested} were not tested in this run.`,
    );
  });

  it("is the ledger's in the HTML Criteria tested field", () => {
    const html = renderHtml(report);
    expect(html).toContain(`<dt>Criteria tested</dt><dd>${ledgerTested(ledger)} of 55 tested, ${notTested} not tested in this run</dd>`);
  });

  it("is the old phase 1 count only in a report without a ledger", () => {
    const dir = tempDir();
    writeResults(dir, [clean]);
    const bare = buildReport(readRun(join(dir, "results.json")));
    expect(bare.ledger).toBeUndefined();
    expect(bare.stateMessage).toBe(`No failures found. This is not a pass: 0 checks were inconclusive and ${bare.summary.criteriaNotTested} criteria were not tested.`);
    expect(renderHtml(bare)).toContain(`<dt>Criteria tested</dt><dd>${bare.summary.criteriaTested} tested, ${bare.summary.criteriaNotTested} not tested</dd>`);
  });
});

describe("the reason on a criterion the run never reached", () => {
  const flows = (completed: number, failed: number): NonNullable<FixtureSpec["flows"]> => [
    ...Array.from({ length: completed }, (_, i) => ({ flowId: `done-${i}`, scenario: "initial-state", status: "completed" as const })),
    ...Array.from({ length: failed }, (_, i) => ({ flowId: `stopped-${i}`, scenario: "valid-submit", status: "test_failure" as const })),
  ];
  const captchas = (n: number) => Array.from({ length: n }, (_, i) => testFailure({ flowId: `stopped-${i}` }));
  const noCoverage = (report: Report) => report.ledger!.rows.filter((row) => row.status === "not tested in this run" && !report.coverage.some((c) => c.criterion.id === row.id && c.ruleId !== null));

  it("names the CAPTCHA that stopped the run's flows", () => {
    const report = reportOf([{ ...clean, flows: flows(2, 26), testFailures: captchas(26) }]);
    const rows = noCoverage(report);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.reason, row.id).toBe("Not tested in this run: 26 of 28 flows were stopped by a CAPTCHA before a rule for it could run.");
    expect(report.summary.criteriaNotTested).toBe(report.ledger!.counts["not tested in this run"]);
  });

  it("still says no rule for it ran in a run that was not stopped, also with parked flows that record no reason", () => {
    for (const spec of [clean, { ...clean, flows: [...flows(1, 0), { flowId: "later", scenario: "valid-submit", status: "parked" as const }] }]) {
      const rows = noCoverage(reportOf([spec]));
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(row.reason, row.id).toBe(NO_COVERAGE);
    }
  });

  it("keeps a not_tested entry's own reason over the stop", () => {
    const own = coverage({ wcag: "2.4.11", ruleId: "rule.focus.not-obscured", outcome: "not_tested", reason: "the view had no sticky content" });
    const report = reportOf([{ coverage: [...clean.coverage!, own], flows: flows(1, 1), testFailures: captchas(1) }]);
    expect(report.ledger!.rows.find((row) => row.id === "2.4.11")?.reason).toBe("Not tested in this run: the view had no sticky content.");
  });

  it("counts flows across a run's pages, each page's flow ids apart", () => {
    const report = reportOf([
      { fixture: "fx-01", flows: flows(1, 1), testFailures: captchas(1) },
      { fixture: "fx-02", flows: flows(0, 1), testFailures: captchas(1), coverage: clean.coverage },
    ]);
    expect(noCoverage(report)[0]?.reason).toBe("Not tested in this run: 2 of 3 flows were stopped by a CAPTCHA before a rule for it could run.");
  });
});

describe("stoppedReason", () => {
  const cases: { name: string; stops: RunStops | undefined; reason: string | undefined }[] = [
    { name: "no stops given", stops: undefined, reason: undefined },
    { name: "no test failure", stops: { flowsTotal: 5, failures: [] }, reason: undefined },
    { name: "one of many", stops: { flowsTotal: 9, failures: [{ flow: "a", reason: "sso" }] }, reason: "Not tested in this run: 1 of 9 flows was stopped by a single sign-on wall before a rule for it could run." },
    { name: "the only flow", stops: { flowsTotal: 1, failures: [{ flow: "a", reason: "environment_error" }] }, reason: "Not tested in this run: the flow was stopped by an error in the test environment before a rule for it could run." },
    { name: "every flow", stops: { flowsTotal: 2, failures: [{ flow: "a", reason: "captcha" }, { flow: "b", reason: "captcha" }] }, reason: "Not tested in this run: all 2 flows were stopped by a CAPTCHA before a rule for it could run." },
    { name: "a flow with two failures of one reason counts once", stops: { flowsTotal: 4, failures: [{ flow: "a", reason: "captcha" }, { flow: "a", reason: "captcha" }] }, reason: "Not tested in this run: 1 of 4 flows was stopped by a CAPTCHA before a rule for it could run." },
    {
      name: "mixed reasons, most flows first",
      stops: { flowsTotal: 10, failures: [{ flow: "a", reason: "budget_exceeded" }, { flow: "b", reason: "captcha" }, { flow: "c", reason: "captcha" }, { flow: "d", reason: "target_not_found" }] },
      reason: "Not tested in this run: 4 of 10 flows were stopped before a rule for it could run, 2 by a CAPTCHA, 1 by a target that wasn't found and 1 by the run's budget.",
    },
    { name: "a total below the failed flows is raised to them", stops: { flowsTotal: 0, failures: [{ flow: "a", reason: "site_changed" }] }, reason: "Not tested in this run: the flow was stopped by a change to the page since it was approved before a rule for it could run." },
  ];
  it.each(cases)("$name", ({ stops, reason }) => expect(stoppedReason(stops)).toBe(reason));

  it("is what buildLedger gives a criterion with no coverage entry", () => {
    const stops: RunStops = { flowsTotal: 3, failures: [{ flow: "a", reason: "captcha" }] };
    const ledger = buildLedger(repoLedger(), [], undefined, stops);
    const notTested = ledger.rows.filter((row) => row.status === "not tested in this run");
    expect(notTested.length).toBeGreaterThan(0);
    for (const row of notTested) expect(row.reason).toBe(stoppedReason(stops));
    for (const row of buildLedger(repoLedger(), []).rows.filter((row) => row.status === "not tested in this run")) expect(row.reason).toBe(NO_COVERAGE);
  });
});
