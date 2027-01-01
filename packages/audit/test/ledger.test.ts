// The criteria ledger in what one audit call returns: knowledge() loads the repo's own list, and
// buildResult adds the counts to the result and to its "not a pass" message.

import { describe, expect, it } from "vitest";
import { countStatuses } from "@vedilo/kb";
import { LEDGER_STATUSES } from "@vedilo/reporting";
import type { CoverageEntry } from "@vedilo/shared";
import { knowledge } from "../src/knowledge.ts";
import { buildResult } from "../src/result.ts";

const call = { runId: "run_ledger", flowId: "audit-1", stepId: "s1", findings: [], notTested: [] };
const tested = (wcag: string, ruleId: string): CoverageEntry => ({ wcag, ruleId, scenario: "initial-state", outcome: "pass", findingIds: [] });

describe("knowledge()", () => {
  it("loads the criteria list with every criterion's status from the rules", () => {
    const { criteria, rules } = knowledge();
    expect(criteria.statuses).toHaveLength(55);
    expect(criteria.version).toBeGreaterThan(0);
    // A status comes from the rules: a criterion with a rule naming it is settled or flagged only.
    for (const row of criteria.statuses) {
      const hasRule = rules.ids().some((id) => rules.latest(id)!.wcag.includes(row.criterion.id));
      expect(["settled", "flagged only"].includes(row.status), row.criterion.id).toBe(hasRule);
    }
  });
});

/** "1 needs a person", "2 need a person" */
const person = (count: number) => `${count} ${count === 1 ? "needs" : "need"} a person`;

describe("the audit result", () => {
  it("adds the ledger counts to a clean result's message, after No failures found", () => {
    const { rules } = knowledge();
    const coverage = rules.ids().flatMap((ruleId) => rules.latest(ruleId)!.wcag.map((wcag) => tested(wcag, ruleId)));
    const result = buildResult({ ...call, coverage });
    const counts = { ...countStatuses(knowledge().criteria.statuses), "not tested in this run": 0 };
    expect(result.state).toBe("no_failures");
    expect(result.ledger).toEqual({ criteriaVersion: knowledge().criteria.version, total: 55, counts, testedIn: expect.any(Object) });
    expect(result.message).toBe(
      `No failures found. This is not a pass: 0 checks were inconclusive; of the 55 criteria, ${counts.settled} are settled by Vedilo, ${counts["flagged only"]} are flagged only, ${person(counts["needs a person"])} and ${counts["not built yet"]} are not built yet.`,
    );
    expect(Object.keys(result.ledger.counts)).toEqual([...LEDGER_STATUSES]);
    expect(Object.keys(result.ledger.counts)).not.toContain("pass");
  });

  it("counts a criterion whose rules weren't run as not tested in this run", () => {
    const result = buildResult({ ...call, coverage: [tested("1.3.1", "rule.forms.label-present")], notTested: [{ ruleId: "rule.focus.order", ruleVersion: 1, criteria: ["2.4.3"], reason: "needs keyboard steps" }] });
    const before = countStatuses(knowledge().criteria.statuses);
    // The flagged only criteria (1.2.1 to 1.2.5, 2.2.1 and 2.3.1) weren't run either.
    const notRun = before.settled - 1 + before["flagged only"];
    expect(result.ledger.counts).toEqual({ ...before, settled: 1, "flagged only": 0, "not tested in this run": notRun });
    expect(result.message).toContain(`; of the 55 criteria, 1 is settled by Vedilo, ${person(before["needs a person"])}, ${before["not built yet"]} are not built yet and ${notRun} were not tested in this run.`);
  });

  it("gives one not-tested number, the ledger's, also when the ledger leaves 2.3.1 to a person (issue #234)", () => {
    const flash: CoverageEntry = { wcag: "2.3.1", ruleId: "rule.flash.three-flashes", scenario: "initial-state", outcome: "not_tested", findingIds: [], reasonCode: "needs_person", reason: "a clean recording covers only what was played" };
    const result = buildResult({ ...call, coverage: [tested("1.3.1", "rule.forms.label-present"), flash] });
    const notTested = result.ledger.counts["not tested in this run"];
    expect(result.ledger.counts["needs a person"]).toBe(countStatuses(knowledge().criteria.statuses)["needs a person"] + 1);
    expect([...result.message.matchAll(/(\d+) (?:criteria )?were not tested/g)].map((m) => Number(m[1]))).toEqual([notTested]);
    expect(result.message).toMatch(/^No failures found\. This is not a pass: 0 checks were inconclusive; of the 55 criteria, /);
  });

  it("keeps the failures-found message and still counts the ledger", () => {
    const finding = { verdict: "confirmed_failure" } as Parameters<typeof buildResult>[0]["findings"][number];
    const result = buildResult({ ...call, findings: [finding], coverage: [] });
    expect(result.message).toBe("1 failures found: 1 confirmed and 0 suspected.");
    expect(result.ledger.total).toBe(55);
  });

  it("gives each tested criterion its Tested in, as the report's ledger does, from the entry's state or the page's window", () => {
    const desktop = { viewport: { width: 1280, height: 800 } };
    const result = buildResult({
      ...call,
      environment: desktop,
      coverage: [{ ...tested("1.3.1", "rule.forms.label-present"), state: "desktop-1280" }, { ...tested("4.1.2", "rule.controls.accessible-name"), state: "small-320" }, tested("4.1.2", "rule.controls.accessible-name")],
      notTested: [{ ruleId: "rule.focus.order", ruleVersion: 1, criteria: ["2.4.3"], reason: "needs keyboard steps" }],
    });
    expect(result.ledger.testedIn).toEqual({
      "1.3.1": { states: ["desktop-1280"], text: "tested on desktop only" },
      "4.1.2": { states: ["small-320", "desktop-1280"], text: "tested in small-320 and desktop-1280" },
    });
    // A legacy entry without a state and no environment never reads desktop only.
    expect(buildResult({ ...call, coverage: [tested("1.3.1", "rule.forms.label-present")] }).ledger.testedIn["1.3.1"]?.text).toBe("tested in a window size not recorded");
    // The counts and the message don't move because of the states.
    const plain = buildResult({ ...call, coverage: [tested("1.3.1", "rule.forms.label-present"), tested("4.1.2", "rule.controls.accessible-name")], notTested: [{ ruleId: "rule.focus.order", ruleVersion: 1, criteria: ["2.4.3"], reason: "needs keyboard steps" }] });
    expect(result.ledger.counts).toEqual(plain.ledger.counts);
    expect(result.message).toBe(plain.message);
    expect(result.state).toBe(plain.state);
  });

  it("uses the statuses a caller passes", () => {
    const [first] = knowledge().criteria.statuses;
    const result = buildResult({ ...call, coverage: [], criteria: { version: 9, statuses: [{ ...first!, status: "not built yet" }] } });
    expect(result.ledger).toEqual({ criteriaVersion: 9, total: 1, counts: { settled: 0, "flagged only": 0, "needs a person": 0, "not built yet": 1, "not tested in this run": 0 }, testedIn: {} });
    expect(result.message).toMatch(/; of the 1 criteria, 0 are settled by Vedilo, 0 need a person and 1 is not built yet\.$/);
  });
});
