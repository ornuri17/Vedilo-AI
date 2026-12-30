// Loads the fixture suite and checks it: each expected.json on its own, then the suite as a whole
// against the phase 1 scope and the rules, and finally the freeze lock once a baseline exists.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PHASE1_CRITERIA, getPhase1Criterion, ruleDefinesVerdict, type RuleVerdict } from "@ally-ai/shared";
import type { RuleRegistry } from "@ally-ai/kb";
import { expectedFixtureSchema, fixtureStates, type ExpectedFixture } from "./expected.ts";

export const MIN_FIXTURES = 20;
export const MIN_CORRECT_FIXTURES = 5;
export const LOCK_FILE = "fixtures.lock.json";

export interface FixtureSuite {
  fixtures: ExpectedFixture[];
  issues: string[];
}

export function fixtureIds(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^fx-\d{2}$/.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

/** Reads and schema-checks every fixtures/fx-NN/expected.json. */
export function loadFixtures(dir: string): FixtureSuite {
  const fixtures: ExpectedFixture[] = [];
  const issues: string[] = [];
  for (const id of fixtureIds(dir)) {
    const file = join(dir, id, "expected.json");
    if (!existsSync(file)) {
      issues.push(`${id}: expected.json is missing`);
      continue;
    }
    let data: unknown;
    try {
      data = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      issues.push(`${id}: expected.json is not valid JSON: ${(error as Error).message}`);
      continue;
    }
    const parsed = expectedFixtureSchema.safeParse(data);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) issues.push(`${id}: ${issue.path.map(String).join(".")}: ${issue.message}`);
      continue;
    }
    if (parsed.data.fixture !== id) issues.push(`${id}: expected.json names fixture ${parsed.data.fixture}`);
    fixtures.push(parsed.data);
  }
  return { fixtures, issues };
}

function checkPage(dir: string, fixture: ExpectedFixture): string[] {
  const file = join(dir, fixture.fixture, fixture.page);
  if (!existsSync(file)) return [`${fixture.fixture}: page ${fixture.page} is missing`];
  const html = readFileSync(file, "utf8");
  const issues: string[] = [];
  // The agent reads the page, so nothing in it may describe the seeded defect.
  if (html.includes("<!--")) issues.push(`${fixture.fixture}: the page contains an HTML comment; describe the defect in expected.json only`);
  // A frozen fixture must not depend on anything outside its own directory.
  if (/https?:\/\//.test(html)) issues.push(`${fixture.fixture}: the page refers to an external URL; fixtures must be self-contained`);
  return issues;
}

function checkFixture(fixture: ExpectedFixture, rules: RuleRegistry): string[] {
  const issues: string[] = [];
  const at = (id: string) => `${fixture.fixture} ${id}`;
  if (fixture.kind === "correct" && (fixture.defects.length > 0 || fixture.testFailures.length > 0)) {
    issues.push(`${fixture.fixture}: a correct fixture lists no defects and no test failures`);
  }
  const ids = new Set<string>();
  const entries: { id: string; entry: ExpectedFixture["defects"][number] | ExpectedFixture["passes"][number]; verdict: RuleVerdict }[] = [
    ...fixture.defects.map((entry) => ({ id: entry.id, entry, verdict: entry.verdict as RuleVerdict })),
    ...fixture.passes.map((entry) => ({ id: entry.id, entry, verdict: "pass" as RuleVerdict })),
  ];
  // An entry is scored only in its fixture's states, so a state the fixture doesn't declare would never be scored (issue #146).
  const declared = fixtureStates(fixture);
  for (const [where, states] of [...entries.map(({ id, entry }) => [id, entry.states] as const), ...fixture.testFailures.map((entry) => [`test failure ${entry.reason}`, entry.states] as const)]) {
    for (const state of states ?? []) if (!declared.includes(state)) issues.push(`${at(where)}: ${state} is not one of the fixture's states (${declared.join(", ")})`);
  }
  for (const { id, entry, verdict } of entries) {
    if (ids.has(id)) issues.push(`${at(id)}: id is used twice`);
    ids.add(id);
    if (!id.startsWith(`${fixture.fixture}.`)) issues.push(`${at(id)}: ids start with the fixture id`);
    const criterion = getPhase1Criterion(entry.wcag);
    if (!criterion) {
      issues.push(`${at(id)}: ${entry.wcag} is not a phase 1 criterion`);
    } else if (verdict === "confirmed_failure" && criterion.cap === "suspected_failure") {
      issues.push(`${at(id)}: ${entry.wcag} is capped at suspected_failure in phase 1`);
    }
    if ((entry.scope === "page") !== (entry.elements.length === 0)) {
      issues.push(`${at(id)}: page scope has no elements, and element scope lists at least one`);
    }
    const rule = rules.latest(entry.rule);
    if (!rule) {
      issues.push(`${at(id)}: rule ${entry.rule} does not exist`);
      continue;
    }
    if (!rule.wcag.includes(entry.wcag)) issues.push(`${at(id)}: ${rule.id} v${rule.version} does not cover ${entry.wcag}`);
    if (!ruleDefinesVerdict(rule, verdict)) issues.push(`${at(id)}: ${rule.id} v${rule.version} defines no evidence for ${verdict}`);
  }
  return issues;
}

export const COVERAGE_FORMAT = "ally-ai.rule-coverage/v1";

/** Which fixtures exercise each rule, derived from expected.json. Rule files hold judgment only. */
export interface RuleCoverage {
  format: typeof COVERAGE_FORMAT;
  source: string;
  rules: Record<string, { fixtures: string[]; defects: string[]; passes: string[] }>;
}

/** Builds the rule-to-fixture index. Deterministic and timestamp-free, so staleness is a plain comparison. */
export function buildCoverage(fixtures: ExpectedFixture[]): RuleCoverage {
  const rules: RuleCoverage["rules"] = {};
  const entryFor = (rule: string) => (rules[rule] ??= { fixtures: [], defects: [], passes: [] });
  for (const fixture of fixtures) {
    for (const defect of fixture.defects) entryFor(defect.rule).defects.push(defect.id);
    for (const pass of fixture.passes) entryFor(pass.rule).passes.push(pass.id);
    for (const entry of [...fixture.defects, ...fixture.passes]) {
      const coverage = entryFor(entry.rule);
      if (!coverage.fixtures.includes(fixture.fixture)) coverage.fixtures.push(fixture.fixture);
    }
  }
  const sorted = Object.fromEntries(
    Object.keys(rules)
      .sort()
      .map((rule) => {
        const { fixtures: ids, defects, passes } = rules[rule]!;
        return [rule, { fixtures: [...ids].sort(), defects: [...defects].sort(), passes: [...passes].sort() }];
      }),
  );
  return { format: COVERAGE_FORMAT, source: "generated from fixtures/*/expected.json by `npm run bench -- coverage`; do not edit", rules: sorted };
}

export const serializeCoverage = (coverage: RuleCoverage) => `${JSON.stringify(coverage, null, 2)}\n`;

export function writeCoverage(file: string, fixtures: ExpectedFixture[]): RuleCoverage {
  const coverage = buildCoverage(fixtures);
  writeFileSync(file, serializeCoverage(coverage));
  return coverage;
}

/** The committed index must exist and match what the fixtures say now. */
export function checkCoverage(file: string, fixtures: ExpectedFixture[]): string[] {
  const hint = "run `npm run bench -- coverage` and commit the result";
  if (!existsSync(file)) return [`kb/rules/coverage.json is missing; ${hint}`];
  return readFileSync(file, "utf8") === serializeCoverage(buildCoverage(fixtures)) ? [] : [`kb/rules/coverage.json is stale; ${hint}`];
}

/**
 * Checks the whole suite. Returns every problem found; an empty list means the suite is valid.
 * `coverageFile` is the committed rule-to-fixture index to check for staleness.
 */
export function validateSuite(dir: string, suite: FixtureSuite, rules: RuleRegistry, coverageFile: string): string[] {
  const issues = [...suite.issues];
  const { fixtures } = suite;
  for (const fixture of fixtures) issues.push(...checkPage(dir, fixture), ...checkFixture(fixture, rules));

  const ids = fixtureIds(dir);
  if (ids.length < MIN_FIXTURES) issues.push(`the suite has ${ids.length} fixtures; it needs at least ${MIN_FIXTURES}`);
  const numberedId = (index: number) => `fx-${String(index + 1).padStart(2, "0")}`;
  const gap = ids.findIndex((id, index) => id !== numberedId(index));
  if (gap >= 0) issues.push(`fixtures must be numbered from fx-01 with no gaps; found ${ids[gap]} where ${numberedId(gap)} belongs`);
  const correct = fixtures.filter((fixture) => fixture.kind === "correct").length;
  if (correct < MIN_CORRECT_FIXTURES) issues.push(`the suite has ${correct} correct fixtures; it needs at least ${MIN_CORRECT_FIXTURES}`);

  const failing = new Set(fixtures.flatMap((fixture) => fixture.defects.map((defect) => defect.wcag)));
  for (const criterion of PHASE1_CRITERIA) {
    if (!failing.has(criterion.id)) issues.push(`no fixture fails ${criterion.id} ${criterion.title}`);
  }

  const coverage = buildCoverage(fixtures);
  for (const id of rules.ids()) {
    if (!coverage.rules[id]) issues.push(`${id} is not exercised by any fixture`);
  }
  issues.push(...checkCoverage(coverageFile, fixtures));

  issues.push(...checkLock(dir));
  return issues;
}

function fixtureFiles(dir: string): string[] {
  return fixtureIds(dir).flatMap((id) =>
    readdirSync(join(dir, id), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1).split("\\").join("/")),
  );
}

function sha256(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

interface FixtureLock {
  format: "ally-ai.fixtures-lock/v1";
  lockedAt: string;
  files: Record<string, string>;
}

/** Records a hash of every fixture file. Run when the baseline is recorded; from then on fixtures are frozen. */
/**
 * Writes the lock over every fixture file. Re-locking only adds new fixtures: it refuses while a
 * locked file has changed or disappeared, so it can't be used to accept an edit to a frozen one.
 */
export function writeLock(dir: string, now = new Date()): FixtureLock {
  const issues = checkLock(dir);
  if (issues.length > 0) throw new Error(`refusing to re-lock over changed fixtures:\n${issues.join("\n")}`);
  const lock: FixtureLock = {
    format: "ally-ai.fixtures-lock/v1",
    lockedAt: now.toISOString(),
    files: Object.fromEntries(fixtureFiles(dir).sort().map((file) => [file, sha256(join(dir, file))])),
  };
  writeFileSync(join(dir, LOCK_FILE), `${JSON.stringify(lock, null, 2)}\n`);
  return lock;
}

/** Fails for every locked file that changed or disappeared. New fixtures are allowed. */
export function checkLock(dir: string): string[] {
  const file = join(dir, LOCK_FILE);
  if (!existsSync(file)) return [];
  const lock = JSON.parse(readFileSync(file, "utf8")) as FixtureLock;
  const issues: string[] = [];
  for (const [path, hash] of Object.entries(lock.files)) {
    const full = join(dir, path);
    if (!existsSync(full)) issues.push(`${path} is locked but missing; frozen fixtures are never removed`);
    else if (sha256(full) !== hash) issues.push(`${path} changed after the fixtures were locked; add a new fixture instead`);
  }
  return issues;
}
