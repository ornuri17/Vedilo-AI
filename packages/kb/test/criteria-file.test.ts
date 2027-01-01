// The real criteria list, kb/criteria/wcag-2.2-a-aa.yaml, checked against WCAG 2.2 itself: the
// numbers below are typed out from the standard, not read from the file (decision 0038).

import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CRITERION_STATUSES, PHASE1_CRITERIA, type CriteriaList } from "@vedilo/shared";
import { checkCriteria, countStatuses, criterionStatuses, loadCriteria, loadRules } from "../src/index.ts";

const CRITERIA_DIR = fileURLToPath(new URL("../../../kb/criteria", import.meta.url));
const RULES_DIR = fileURLToPath(new URL("../../../kb/rules", import.meta.url));

// WCAG 2.2 level A and AA success criteria. 4.1.1 Parsing was removed in WCAG 2.2.
const LEVEL_A = [
  "1.1.1", "1.2.1", "1.2.2", "1.2.3", "1.3.1", "1.3.2", "1.3.3", "1.4.1", "1.4.2", "2.1.1", "2.1.2",
  "2.1.4", "2.2.1", "2.2.2", "2.3.1", "2.4.1", "2.4.2", "2.4.3", "2.4.4", "2.5.1", "2.5.2", "2.5.3",
  "2.5.4", "3.1.1", "3.2.1", "3.2.2", "3.2.6", "3.3.1", "3.3.2", "3.3.7", "4.1.2",
];
const LEVEL_AA = [
  "1.2.4", "1.2.5", "1.3.4", "1.3.5", "1.4.3", "1.4.4", "1.4.5", "1.4.10", "1.4.11", "1.4.12", "1.4.13",
  "2.4.5", "2.4.6", "2.4.7", "2.4.11", "2.5.7", "2.5.8", "3.1.2", "3.2.3", "3.2.4", "3.3.3", "3.3.4",
  "3.3.8", "4.1.3",
];
// The criteria of feature L (#76): Vedilo can at most flag them, and a person must check them.
const FLAG_ONLY = ["1.2.1", "1.2.2", "1.2.3", "1.2.4", "1.2.5", "2.2.1", "2.3.1", "3.3.4"];
// The flag criteria that have a rule, so they read "flagged only" (2.3.1 since issue #173, 1.2.1 to 1.2.5 since #179, 2.2.1 since #180, 3.3.4 since #181): all of them.
const FLAGGED_WITH_RULES = ["1.2.1", "1.2.2", "1.2.3", "1.2.4", "1.2.5", "2.2.1", "2.3.1", "3.3.4"];

/** WCAG order: compare each part of the number as a number, so 1.4.10 comes after 1.4.4. */
const byNumber = (a: string, b: string) => {
  const [x, y] = [a.split(".").map(Number), b.split(".").map(Number)];
  return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]!;
};

function realList(): CriteriaList {
  const result = loadCriteria(CRITERIA_DIR);
  expect(result.issues).toEqual([]);
  return result.list!;
}

const rules = loadRules(RULES_DIR);

describe("kb/criteria/wcag-2.2-a-aa.yaml", () => {
  it("holds the 55 WCAG 2.2 A and AA criteria, 31 A and 24 AA, once each and in WCAG order", () => {
    expect(LEVEL_A).toHaveLength(31);
    expect(LEVEL_AA).toHaveLength(24);
    const list = realList();
    const ids = list.criteria.map((criterion) => criterion.id);
    expect(ids).toEqual([...LEVEL_A, ...LEVEL_AA].sort(byNumber));
    expect(ids).not.toContain("4.1.1");
    for (const criterion of list.criteria) {
      expect(criterion.level, criterion.id).toBe(LEVEL_A.includes(criterion.id) ? "A" : "AA");
      expect(criterion.url, criterion.id).toMatch(/^https:\/\/www\.w3\.org\/WAI\/WCAG22\/Understanding\/[a-z0-9]+(-[a-z0-9]+)*$/);
    }
    expect(new Set(list.criteria.map((criterion) => criterion.url)).size).toBe(55);
  });

  it("agrees with the rules and PHASE1_CRITERIA", () => {
    expect(rules.issues).toEqual([]);
    expect(checkCriteria(realList(), rules.registry)).toEqual([]);
  });

  it("lists rules exactly for the phase 1 criteria", () => {
    const withRules = realList()
      .criteria.filter((criterion) => criterion.rules.length > 0)
      .map((criterion) => criterion.id);
    expect(withRules).toEqual(PHASE1_CRITERIA.map((entry) => entry.id).sort(byNumber));
  });

  it("marks exactly feature L's 8 criteria as flag, each with a person's reason and what to look at", () => {
    const flagged = realList().criteria.filter((criterion) => criterion.vediloCan === "flag");
    expect(flagged.map((criterion) => criterion.id)).toEqual(FLAG_ONLY);
    expect(flagged.filter((criterion) => criterion.rules.length > 0).map((criterion) => criterion.id)).toEqual(FLAGGED_WITH_RULES);
    for (const criterion of flagged) {
      expect(criterion.vediloCan === "flag" && criterion.personReason.length > 20, criterion.id).toBe(true);
      expect(criterion.vediloCan === "flag" && criterion.lookAt.length > 20, criterion.id).toBe(true);
    }
  });

  it("gives each criterion exactly one status, and today's counts", () => {
    const rows = criterionStatuses(realList(), rules.registry);
    expect(rows.map((row) => row.criterion.id)).toEqual([...LEVEL_A, ...LEVEL_AA].sort(byNumber));
    for (const row of rows) expect(CRITERION_STATUSES, row.criterion.id).toContain(row.status);
    expect(countStatuses(rows)).toEqual({ settled: 26, "flagged only": 8, "needs a person": 0, "not built yet": 21 });
    expect(rows.filter((row) => row.status === "flagged only").map((row) => row.criterion.id)).toEqual(FLAGGED_WITH_RULES);
    expect(rows.filter((row) => row.status === "needs a person").map((row) => row.criterion.id)).toEqual(FLAG_ONLY.filter((id) => !FLAGGED_WITH_RULES.includes(id)));
  });
});
