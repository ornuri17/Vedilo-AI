import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { PHASE1_CRITERIA, type CriteriaList, type Rule } from "@vedilo/shared";
import { CRITERIA_FILE, checkCriteria, countStatuses, createRegistry, criterionStatuses, loadCriteria } from "../src/index.ts";

const SYNTHETIC_DIR = fileURLToPath(new URL("./criteria", import.meta.url));

/** The real phase 1 entries for the two phase 1 criteria the synthetic list holds. */
const PHASE1 = PHASE1_CRITERIA.filter((entry) => entry.id === "1.3.1" || entry.id === "1.3.2");

function rule(id: string, wcag: string[], version = 1): Rule {
  return {
    id,
    version,
    wcag,
    appliesWhen: ["a synthetic condition"],
    preconditions: [],
    requiredEvidence: { suspected_failure: ["synthetic evidence"], pass: ["synthetic pass"] },
    acceptedImplementations: [],
    notThisRule: [],
    inconclusiveWhen: [],
    limitations: [],
    minEvidenceStrength: "dom",
  };
}

const RULES = [
  rule("rule.forms.label-exposed", ["1.3.1"]),
  rule("rule.reading.order-matches", ["1.3.2"]),
  rule("rule.motion.flash-count", ["2.3.1"]),
];

const registry = (rules: Rule[] = RULES) => createRegistry(rules);

function syntheticList(): CriteriaList {
  const result = loadCriteria(SYNTHETIC_DIR);
  if (!result.ok) throw new Error(`the synthetic list doesn't load: ${JSON.stringify(result.issues)}`);
  return result.list;
}

/** The synthetic list with `edit` applied to its raw data, written to a fresh directory. */
function editedDir(edit: (data: { criteria: Record<string, unknown>[] } & Record<string, unknown>) => void): string {
  const data = parse(readFileSync(join(SYNTHETIC_DIR, CRITERIA_FILE), "utf8"));
  edit(data);
  const dir = mkdtempSync(join(tmpdir(), "vedilo-criteria-"));
  tempDirs.push(dir);
  writeFileSync(join(dir, CRITERIA_FILE), stringify(data));
  return dir;
}

function loadMessages(dir: string): string[] {
  return loadCriteria(dir).issues.map((issue) => `${issue.file}: ${issue.message}`);
}

const byId = (data: { criteria: Record<string, unknown>[] }, id: string) => data.criteria.find((criterion) => criterion.id === id)!;

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("loadCriteria", () => {
  it("loads the synthetic list", () => {
    const list = syntheticList();
    expect(list.version).toBe(1);
    expect(list.criteria.map((criterion) => criterion.id)).toEqual(["1.2.1", "1.3.1", "1.3.2", "1.4.3", "2.3.1"]);
  });

  it("refuses an unknown key at the top and on a criterion", () => {
    expect(loadMessages(editedDir((data) => (data.groups = ["L"])))).toEqual([`${CRITERIA_FILE}: Unrecognized key: "groups"`]);
    const onCriterion = loadMessages(editedDir((data) => (byId(data, "1.3.1").feature = 70)));
    expect(onCriterion).toEqual([`${CRITERIA_FILE}: criteria.1: Unrecognized key: "feature"`]);
  });

  it("refuses a flag criterion without personReason or without lookAt", () => {
    expect(loadMessages(editedDir((data) => delete byId(data, "1.2.1").personReason))).toEqual([
      `${CRITERIA_FILE}: criteria.0.personReason: Invalid input: expected string, received undefined`,
    ]);
    expect(loadMessages(editedDir((data) => delete byId(data, "2.3.1").lookAt))).toEqual([
      `${CRITERIA_FILE}: criteria.4.lookAt: Invalid input: expected string, received undefined`,
    ]);
  });

  it("refuses a person's reason on a settle criterion, and a reason that isn't one line", () => {
    expect(loadMessages(editedDir((data) => (byId(data, "1.4.3").personReason = "a person decides")))).toEqual([
      `${CRITERIA_FILE}: criteria.3: Unrecognized key: "personReason"`,
    ]);
    expect(loadMessages(editedDir((data) => (byId(data, "1.2.1").personReason = "first line\nsecond line")))).toEqual([
      `${CRITERIA_FILE}: criteria.0.personReason: must be one line`,
    ]);
  });

  it("refuses another format, a level outside A and AA, and a url that isn't the W3C's", () => {
    expect(loadMessages(editedDir((data) => (data.format = "ally-ai.criteria/v2")))).toHaveLength(1);
    expect(loadMessages(editedDir((data) => (byId(data, "1.3.1").level = "AAA")))).toHaveLength(1);
    expect(loadMessages(editedDir((data) => (byId(data, "1.3.1").url = "https://example.test/info-and-relationships")))).toEqual([
      `${CRITERIA_FILE}: criteria.1.url: must be the W3C Understanding page (https://www.w3.org/...)`,
    ]);
  });

  it("reports a missing list and an unexpected file", () => {
    const dir = mkdtempSync(join(tmpdir(), "vedilo-criteria-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, "other.yaml"), "format: ally-ai.criteria/v1\n");
    expect(loadMessages(dir)).toEqual([
      `other.yaml: unexpected file; the list lives in ${CRITERIA_FILE}`,
      `${CRITERIA_FILE}: missing`,
    ]);
  });
});

describe("checkCriteria", () => {
  it("finds no problem in the synthetic list", () => {
    expect(checkCriteria(syntheticList(), registry(), PHASE1)).toEqual([]);
  });

  it("reports a criterion listed twice", () => {
    const list = syntheticList();
    list.criteria.push({ ...list.criteria[1]! });
    expect(checkCriteria(list, registry(), PHASE1)).toEqual(["1.3.1: listed twice"]);
  });

  it("reports a criterion number that is wrong", () => {
    const list = syntheticList();
    list.criteria[3] = { ...list.criteria[3]!, id: "5.4.3" };
    list.criteria.push({ ...list.criteria[3]!, id: "1.4" });
    expect(checkCriteria(list, registry(), PHASE1)).toEqual([
      "5.4.3: not a WCAG criterion number such as 1.3.1",
      "1.4: not a WCAG criterion number such as 1.3.1",
    ]);
  });

  it("reports a rule listed twice on one criterion", () => {
    const list = syntheticList();
    list.criteria[1]!.rules.push("rule.forms.label-exposed");
    expect(checkCriteria(list, registry(), PHASE1)).toEqual(["1.3.1: lists rule.forms.label-exposed twice"]);
  });

  it("reports a rule whose wcag names a criterion that doesn't list it", () => {
    const rules = [...RULES, rule("rule.color.text-contrast", ["1.4.3"])];
    expect(checkCriteria(syntheticList(), registry(rules), PHASE1)).toEqual(["1.4.3: doesn't list rule.color.text-contrast, whose wcag names it"]);
    const outside = [...RULES, rule("rule.color.non-text-contrast", ["1.4.11"])];
    expect(checkCriteria(syntheticList(), registry(outside), PHASE1)).toEqual([
      "rule.color.non-text-contrast: its wcag names 1.4.11, which the list doesn't have",
    ]);
  });

  it("reports a listed rule that no loaded rule has, so removing a rule fails", () => {
    const withoutOrder = RULES.filter((entry) => entry.id !== "rule.reading.order-matches");
    expect(checkCriteria(syntheticList(), registry(withoutOrder), PHASE1)).toEqual([
      "1.3.2: lists rule.reading.order-matches, but no loaded rule has that id",
    ]);
  });

  it("reports a listed rule whose latest version no longer names the criterion", () => {
    const moved = [...RULES, rule("rule.reading.order-matches", ["1.3.1"], 2)];
    expect(checkCriteria(syntheticList(), registry(moved), PHASE1)).toEqual([
      "1.3.2: lists rule.reading.order-matches, but that rule's wcag doesn't name 1.3.2",
      "1.3.1: doesn't list rule.reading.order-matches, whose wcag names it",
    ]);
  });

  it("reports a PHASE1_CRITERIA entry whose title or level differs from the list's, or that the list lacks", () => {
    const list = syntheticList();
    list.criteria[1] = { ...list.criteria[1]!, title: "Info and Relationship", level: "AA" };
    expect(checkCriteria(list, registry(), PHASE1)).toEqual([
      '1.3.1: the list\'s title "Info and Relationship" differs from PHASE1_CRITERIA\'s "Info and Relationships"',
      "1.3.1: the list's level AA differs from PHASE1_CRITERIA's A",
    ]);
    const missing = checkCriteria(syntheticList(), registry());
    expect(missing).toContain("2.1.1: in PHASE1_CRITERIA but not in the list");
    // The synthetic list holds 1.2.1, 1.3.1, 1.3.2, 1.4.3 and 2.3.1 of PHASE1_CRITERIA (1.2.1 since issue #179, 1.4.3 since #202).
    expect(missing).toHaveLength(PHASE1_CRITERIA.length - PHASE1.length - 3);
  });

  describe("noPass (decision 0054)", () => {
    /** A phase 1 entry, made in the test, for the synthetic list's flag criterion 2.3.1. */
    const flash = { id: "2.3.1", title: "Three Flashes or Below Threshold", level: "A", method: "Flashes counted per second", cap: "suspected_failure" } as const;

    it("finds no problem when noPass is on exactly the flag rows", () => {
      expect(checkCriteria(syntheticList(), registry(), [...PHASE1, { ...flash, noPass: true }])).toEqual([]);
    });

    it("reports a flag row without noPass, and noPass on a settle row", () => {
      expect(checkCriteria(syntheticList(), registry(), [...PHASE1, flash])).toEqual([
        "2.3.1: vediloCan is flag in the list, but PHASE1_CRITERIA doesn't set noPass",
      ]);
      const extra = PHASE1.map((entry) => (entry.id === "1.3.1" ? { ...entry, noPass: true as const } : entry));
      expect(checkCriteria(syntheticList(), registry(), [...extra, { ...flash, noPass: true }])).toEqual([
        "1.3.1: PHASE1_CRITERIA sets noPass, but vediloCan is settle in the list",
      ]);
    });

    it("reports a rule that names a no-pass criterion with one that can pass", () => {
      const list = syntheticList();
      list.criteria[1]!.rules.push("rule.motion.flash-count");
      const mixed = [...RULES.filter((entry) => entry.id !== "rule.motion.flash-count"), rule("rule.motion.flash-count", ["2.3.1", "1.3.1"])];
      expect(checkCriteria(list, registry(mixed), [...PHASE1, { ...flash, noPass: true }])).toEqual([
        "rule.motion.flash-count: names no-pass 2.3.1 with 1.3.1, so a clean check would read pass on 2.3.1",
      ]);
    });
  });
});

describe("criterionStatuses", () => {
  it("gives each criterion its status, and the suspected cap from PHASE1_CRITERIA", () => {
    const rows = criterionStatuses(syntheticList(), registry(), PHASE1);
    expect(rows.map((row) => [row.criterion.id, row.status, row.ruleIds, row.strongestVerdict])).toEqual([
      ["1.2.1", "needs a person", [], undefined],
      ["1.3.1", "settled", ["rule.forms.label-exposed"], undefined],
      ["1.3.2", "settled", ["rule.reading.order-matches"], "suspected_failure"],
      ["1.4.3", "not built yet", [], undefined],
      ["2.3.1", "flagged only", ["rule.motion.flash-count"], undefined],
    ]);
    expect(countStatuses(rows)).toEqual({ settled: 2, "flagged only": 1, "needs a person": 1, "not built yet": 1 });
  });

  it("moves a criterion and the counts when a rule is added or removed", () => {
    const added = criterionStatuses(syntheticList(), registry([...RULES, rule("rule.color.text-contrast", ["1.4.3"])]), PHASE1);
    expect(added.find((row) => row.criterion.id === "1.4.3")?.status).toBe("settled");
    expect(countStatuses(added)).toEqual({ settled: 3, "flagged only": 1, "needs a person": 1, "not built yet": 0 });

    const withoutFlash = criterionStatuses(syntheticList(), registry(RULES.filter((entry) => entry.id !== "rule.motion.flash-count")), PHASE1);
    expect(withoutFlash.find((row) => row.criterion.id === "2.3.1")?.status).toBe("needs a person");
    expect(countStatuses(withoutFlash)).toEqual({ settled: 2, "flagged only": 0, "needs a person": 2, "not built yet": 1 });
  });

  it("counts every status, with 0 when none has it", () => {
    expect(countStatuses([])).toEqual({ settled: 0, "flagged only": 0, "needs a person": 0, "not built yet": 0 });
  });
});
