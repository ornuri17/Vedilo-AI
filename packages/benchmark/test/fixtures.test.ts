import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadRules } from "@ally-ai/kb";
import { checkLock, loadFixtures, validateSuite, writeLock } from "../src/fixtures.ts";
import { FIXTURES_DIR, RULES_DIR, copyFixtures, rules } from "./helpers.ts";

const copies: { cleanup(): void }[] = [];
afterEach(() => {
  for (const copy of copies.splice(0)) copy.cleanup();
});

function brokenSuite(edit: (dir: string) => void, rulesDir = RULES_DIR): string[] {
  const copy = copyFixtures();
  copies.push(copy);
  edit(copy.dir);
  return validateSuite(copy.dir, loadFixtures(copy.dir), loadRules(rulesDir).registry);
}

function editExpected(dir: string, id: string, change: (expected: Record<string, any>) => void) {
  const file = join(dir, id, "expected.json");
  const expected = JSON.parse(readFileSync(file, "utf8"));
  change(expected);
  writeFileSync(file, JSON.stringify(expected));
}

function editPage(dir: string, id: string, change: (html: string) => string) {
  const file = join(dir, id, "index.html");
  writeFileSync(file, change(readFileSync(file, "utf8")));
}

describe("the fixture suite", () => {
  it("is valid against the rules", () => {
    expect(validateSuite(FIXTURES_DIR, loadFixtures(FIXTURES_DIR), rules)).toEqual([]);
  });

  it("has 20 fixtures, 5 of them correct, and 18 seeded defects", () => {
    const { fixtures } = loadFixtures(FIXTURES_DIR);
    expect(fixtures.map((fixture) => fixture.fixture)).toEqual(Array.from({ length: 20 }, (_, index) => `fx-${String(index + 1).padStart(2, "0")}`));
    expect(fixtures.filter((fixture) => fixture.kind === "correct").map((fixture) => fixture.fixture)).toEqual(["fx-01", "fx-05", "fx-09", "fx-12", "fx-15"]);
    expect(fixtures.flatMap((fixture) => fixture.defects)).toHaveLength(18);
  });
});

describe("validateSuite", () => {
  it("rejects hints and external resources in a page", () => {
    expect(brokenSuite((dir) => editPage(dir, "fx-07", (html) => html.replace("<body>", "<body>\n<!-- focus trap -->")))).toEqual([
      "fx-07: the page contains an HTML comment; describe the defect in expected.json only",
    ]);
    expect(
      brokenSuite((dir) => editPage(dir, "fx-01", (html) => html.replace("</head>", '<link rel="stylesheet" href="https://cdn.example.com/a.css">\n</head>'))),
    ).toEqual(["fx-01: the page refers to an external URL; fixtures must be self-contained"]);
  });

  it("rejects a confirmed verdict above the criterion's cap", () => {
    expect(brokenSuite((dir) => editExpected(dir, "fx-11", (expected) => (expected.defects[0].verdict = "confirmed_failure")))).toEqual([
      "fx-11 fx-11.d1: 2.4.7 is capped at suspected_failure in phase 1",
      "fx-11 fx-11.d1: rule.focus.visible v1 defines no evidence for confirmed_failure",
    ]);
  });

  it("rejects a rule that doesn't exist or doesn't cover the criterion", () => {
    expect(brokenSuite((dir) => editExpected(dir, "fx-08", (expected) => (expected.defects[0].rule = "rule.status.nope")))).toEqual([
      "fx-08 fx-08.d1: rule rule.status.nope does not exist",
      "rule.status.message-announced v1: lists fx-08, but no entry there names this rule",
    ]);
    expect(brokenSuite((dir) => editExpected(dir, "fx-08", (expected) => (expected.defects[0].rule = "rule.forms.error-associated")))).toEqual([
      "fx-08 fx-08.d1: rule.forms.error-associated v1 does not cover 4.1.3",
      "fx-08 fx-08.d1: rule.forms.error-associated v1 defines no evidence for suspected_failure",
      "rule.forms.error-associated v1: fixtures must list fx-08, whose expected.json names this rule",
      "rule.status.message-announced v1: lists fx-08, but no entry there names this rule",
    ]);
  });

  it("requires a correct fixture to list no defects, and scope to agree with elements", () => {
    expect(
      brokenSuite((dir) =>
        editExpected(dir, "fx-12", (expected) => {
          expected.testFailures = [{ reason: "captcha", note: "x" }];
          expected.passes[0].elements = [{ role: "button", name: "Create account" }];
        }),
      ),
    ).toEqual([
      "fx-12: a correct fixture lists no defects and no test failures",
      "fx-12 fx-12.p1: page scope has no elements, and element scope lists at least one",
    ]);
  });

  it("requires every phase 1 criterion to have a failing fixture", () => {
    expect(brokenSuite((dir) => editExpected(dir, "fx-20", (expected) => (expected.defects = [])))).toEqual([
      "no fixture fails 3.3.7 Redundant Entry",
      "rule.forms.redundant-entry v1: lists fx-20, but no entry there names this rule",
    ]);
  });

  it("rejects an unknown scenario and a malformed expected.json", () => {
    expect(brokenSuite((dir) => editExpected(dir, "fx-18", (expected) => (expected.defects[0].scenarios = ["tab-around"])))).toEqual([
      expect.stringMatching(/^fx-18: defects\.0\.scenarios\.0: /),
      // the malformed fixture is left out, so 2.4.3 loses its only failing fixture too
      "no fixture fails 2.4.3 Focus Order",
      "rule.focus.order v1: lists fx-18, but no entry there names this rule",
    ]);
  });

  it("requires text content exactly for unnamed elements", () => {
    expect(brokenSuite((dir) => editExpected(dir, "fx-06", (expected) => delete expected.defects[0].elements[0].text))[0]).toBe(
      "fx-06: defects.0.elements.0.text: give text exactly when the name is empty",
    );
    expect(brokenSuite((dir) => editExpected(dir, "fx-14", (expected) => (expected.defects[0].elements[0].text = "x")))[0]).toBe(
      "fx-14: defects.0.elements.0.text: give text exactly when the name is empty",
    );
  });

  it("requires fixtures numbered without gaps", () => {
    expect(brokenSuite((dir) => rmSync(join(dir, "fx-04"), { recursive: true }))).toContain(
      "fixtures must be numbered from fx-01 with no gaps; found fx-05 where fx-04 belongs",
    );
  });
});

describe("the fixture lock", () => {
  it("allows new fixtures but rejects changes to locked files", () => {
    const copy = copyFixtures();
    copies.push(copy);
    const lock = writeLock(copy.dir, new Date("2026-11-01T00:00:00Z"));
    expect(Object.keys(lock.files)).toContain("fx-01/index.html");
    expect(checkLock(copy.dir)).toEqual([]);
    editPage(copy.dir, "fx-03", (html) => html.replace("Brightlane", "Brightlane Inc"));
    rmSync(join(copy.dir, "fx-04", "expected.json"));
    expect(checkLock(copy.dir)).toEqual([
      "fx-03/index.html changed after the fixtures were locked; add a new fixture instead",
      "fx-04/expected.json is locked but missing; frozen fixtures are never removed",
    ]);
  });
});
