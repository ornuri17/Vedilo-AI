import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadRules } from "@vedilo/kb";
import { buildCoverage, checkCoverage, checkLock, loadFixtures, validateSuite, writeCoverage, writeLock } from "../src/fixtures.ts";
import { FIXTURES_DIR, RULES_DIR, copyFixtures, rules } from "./helpers.ts";

const COVERAGE_FILE = join(RULES_DIR, "coverage.json");
const copies: { cleanup(): void }[] = [];
afterEach(() => {
  for (const copy of copies.splice(0)) copy.cleanup();
});

/** Validates an edited copy of the suite, with a coverage index regenerated for that copy so only the edit shows. */
function brokenSuite(edit: (dir: string) => void, rulesDir = RULES_DIR): string[] {
  const copy = copyFixtures();
  copies.push(copy);
  edit(copy.dir);
  const suite = loadFixtures(copy.dir);
  const coverageFile = join(copy.dir, "coverage.json");
  writeCoverage(coverageFile, suite.fixtures);
  return validateSuite(copy.dir, suite, loadRules(rulesDir).registry, coverageFile);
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
    expect(validateSuite(FIXTURES_DIR, loadFixtures(FIXTURES_DIR), rules, COVERAGE_FILE)).toEqual([]);
  });

  it("has 85 fixtures, 25 of them correct, and 64 seeded defects", () => {
    const { fixtures } = loadFixtures(FIXTURES_DIR);
    expect(fixtures.map((fixture) => fixture.fixture)).toEqual(Array.from({ length: 85 }, (_, index) => `fx-${String(index + 1).padStart(2, "0")}`));
    expect(fixtures.filter((fixture) => fixture.kind === "correct").map((fixture) => fixture.fixture)).toEqual(["fx-01", "fx-05", "fx-09", "fx-12", "fx-15", "fx-21", "fx-28", "fx-32", "fx-35", "fx-36", "fx-43", "fx-44", "fx-46", "fx-48", "fx-52", "fx-57", "fx-58", "fx-65", "fx-68", "fx-75", "fx-76", "fx-77", "fx-81", "fx-82", "fx-85"]);
    expect(fixtures.flatMap((fixture) => fixture.defects)).toHaveLength(64);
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

  it("rejects an entry state its fixture doesn't declare, an unknown state and a state listed twice", () => {
    expect(brokenSuite((dir) => editExpected(dir, "fx-13", (expected) => (expected.defects[0].states = ["small-320"])))).toEqual([
      "fx-13 fx-13.d1: small-320 is not one of the fixture's states (desktop-1280, desktop-1440)",
    ]);
    expect(brokenSuite((dir) => editExpected(dir, "fx-16", (expected) => (expected.testFailures[0].states = ["portrait"])))).toEqual([
      "fx-16 test failure captcha: portrait is not one of the fixture's states (desktop-1280, desktop-1440)",
    ]);
    const unknown = brokenSuite((dir) => editExpected(dir, "fx-01", (expected) => (expected.states = ["desktop-1280", "phone"])));
    expect(unknown.some((issue) => issue.startsWith("fx-01") && issue.includes("states"))).toBe(true);
    const twice = brokenSuite((dir) => editExpected(dir, "fx-01", (expected) => (expected.states = ["small-320", "small-320"])));
    expect(twice.some((issue) => issue.includes("lists a state twice"))).toBe(true);
  });

  it("rejects a confirmed verdict above the criterion's cap", () => {
    expect(brokenSuite((dir) => editExpected(dir, "fx-11", (expected) => (expected.defects[0].verdict = "confirmed_failure")))).toEqual([
      "fx-11 fx-11.d1: 2.4.7 is capped at suspected_failure in phase 1",
      "fx-11 fx-11.d1: rule.focus.visible v1 defines no evidence for confirmed_failure",
    ]);
  });

  it("rejects a rule that doesn't exist or doesn't cover the criterion", () => {
    // message-announced is still exercised by other fixtures, so only the bad reference is reported
    expect(brokenSuite((dir) => editExpected(dir, "fx-08", (expected) => (expected.defects[0].rule = "rule.status.nope")))).toEqual([
      "fx-08 fx-08.d1: rule rule.status.nope does not exist",
    ]);
    expect(brokenSuite((dir) => editExpected(dir, "fx-08", (expected) => (expected.defects[0].rule = "rule.forms.error-associated")))).toEqual([
      "fx-08 fx-08.d1: rule.forms.error-associated v1 does not cover 4.1.3",
      "fx-08 fx-08.d1: rule.forms.error-associated v1 defines no evidence for suspected_failure",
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
    // redundant-entry stays exercised by fx-23's expected pass, so only the criterion is reported
    expect(brokenSuite((dir) => editExpected(dir, "fx-20", (expected) => (expected.defects = [])))).toEqual([
      "no fixture fails 3.3.7 Redundant Entry",
    ]);
  });

  it("reports a rule that no fixture names", () => {
    const rulesCopy = mkdtempSync(join(tmpdir(), "vedilo-rules-"));
    copies.push({ cleanup: () => rmSync(rulesCopy, { recursive: true, force: true }) });
    cpSync(RULES_DIR, rulesCopy, { recursive: true });
    mkdirSync(join(rulesCopy, "forms/unexercised"), { recursive: true });
    const workedRule = readFileSync(join(RULES_DIR, "forms/error-described-in-text/v1.yaml"), "utf8");
    writeFileSync(join(rulesCopy, "forms/unexercised/v1.yaml"), workedRule.replace("rule.forms.error-described-in-text", "rule.forms.unexercised"));
    expect(brokenSuite(() => {}, rulesCopy)).toEqual(["rule.forms.unexercised is not exercised by any fixture"]);
  });

  it("rejects an unknown scenario and a malformed expected.json", () => {
    expect(brokenSuite((dir) => editExpected(dir, "fx-18", (expected) => (expected.defects[0].scenarios = ["tab-around"])))).toEqual([
      expect.stringMatching(/^fx-18: defects\.0\.scenarios\.0: /),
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

describe("the rule coverage index", () => {
  it("is derived from expected.json", () => {
    const coverage = buildCoverage(loadFixtures(FIXTURES_DIR).fixtures);
    expect(Object.keys(coverage.rules)).toEqual(rules.ids());
    expect(coverage.rules["rule.forms.error-described-in-text"]).toEqual({
      fixtures: ["fx-03", "fx-04", "fx-05", "fx-09", "fx-15", "fx-19", "fx-21", "fx-22", "fx-29"],
      defects: ["fx-03.d1"],
      passes: ["fx-04.p1", "fx-05.p2", "fx-09.p3", "fx-15.p2", "fx-19.p1", "fx-21.p1", "fx-22.p1", "fx-29.p2"],
    });
  });

  it("must be committed and current", () => {
    const { fixtures } = loadFixtures(FIXTURES_DIR);
    expect(checkCoverage(COVERAGE_FILE, fixtures)).toEqual([]);
    const scratch = mkdtempSync(join(tmpdir(), "vedilo-coverage-"));
    copies.push({ cleanup: () => rmSync(scratch, { recursive: true, force: true }) });
    const file = join(scratch, "coverage.json");
    expect(checkCoverage(file, fixtures)).toEqual(["kb/rules/coverage.json is missing; run `npm run bench -- coverage` and commit the result"]);
    writeCoverage(file, fixtures.filter((fixture) => fixture.fixture !== "fx-03"));
    expect(checkCoverage(file, fixtures)).toEqual(["kb/rules/coverage.json is stale; run `npm run bench -- coverage` and commit the result"]);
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
    // Re-locking can't be used to accept the edit.
    expect(() => writeLock(copy.dir)).toThrow(/refusing to re-lock over changed fixtures:\nfx-03\/index.html changed/);
  });
});
