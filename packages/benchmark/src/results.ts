// The results file a benchmark harness writes: one entry per fixture it ran, holding that run's
// flows, findings, test failures and coverage, and the run state it ran in, when it recorded one.
// Every item is validated against the shared contract.

import { readFileSync } from "node:fs";
import { z } from "zod";
import { RUN_STATE_IDS, validateRunOutput, type CoverageEntry, type RuleLookup, type RunStateId, type TestFailure, type ValidFinding } from "@ally-ai/shared";
import { scoredIn, type ExpectedFixture } from "./expected.ts";
import { SCENARIOS, type Scenario } from "./scenarios.ts";

export const RESULTS_FORMAT = "ally-ai.benchmark-results/v1";

const nonEmptyString = z.string().refine((value) => value.trim().length > 0, "must not be empty");

export const flowSchema = z.strictObject({
  flowId: nonEmptyString,
  scenario: z.enum(SCENARIOS),
  // completed: the flow reached its stop condition, even if what stopped it was a finding
  status: z.enum(["completed", "test_failure", "parked"]),
});

export const resultsFileSchema = z.strictObject({
  format: z.literal(RESULTS_FORMAT),
  runId: nonEmptyString,
  // The harness's --state. Absent: a run from before states, at one of the desktop sizes.
  state: z.enum(RUN_STATE_IDS as [RunStateId, ...RunStateId[]]).optional(),
  fixtures: z.array(
    z.strictObject({
      fixture: z.string().regex(/^fx-\d{2}$/),
      flows: z.array(flowSchema),
      findings: z.array(z.unknown()),
      testFailures: z.array(z.unknown()),
      coverage: z.array(z.unknown()),
    }),
  ),
});

export type Flow = z.infer<typeof flowSchema>;

export interface FixtureRun {
  fixture: string;
  flows: Flow[];
  findings: ValidFinding[];
  testFailures: TestFailure[];
  coverage: CoverageEntry[];
  /** The scenario each finding's flow ran, when its flow is declared. */
  scenarioOf(finding: ValidFinding): Scenario | undefined;
}

export interface LoadedRun {
  runId: string;
  source: string;
  /** The run state the run recorded; undefined for a desktop run that recorded none. */
  state?: RunStateId;
  /** Only the fixtures the run's state scores (expected.ts, scoredIn). */
  fixtures: Map<string, FixtureRun>;
  /** Invalid input: the run is scored without the offending items and the CLI exits with 2. */
  invalid: string[];
  /** Worth reading, but not invalid. */
  warnings: string[];
}

/** Parses and validates one results file against the rules and the fixture suite. */
export function parseResults(data: unknown, source: string, rules: RuleLookup, suite: ExpectedFixture[]): LoadedRun {
  const run: LoadedRun = { runId: "", source, fixtures: new Map(), invalid: [], warnings: [] };
  const parsed = resultsFileSchema.safeParse(data);
  if (!parsed.success) {
    run.invalid.push(...parsed.error.issues.map((issue) => `${source}: ${issue.path.map(String).join(".")}: ${issue.message}`));
    return run;
  }
  run.runId = parsed.data.runId;
  if (parsed.data.state) run.state = parsed.data.state;
  const known = new Map(suite.map((fixture) => [fixture.fixture, fixture]));
  const stateName = run.state ?? "a desktop size";

  for (const entry of parsed.data.fixtures) {
    const where = `${source} ${entry.fixture}`;
    const expected = known.get(entry.fixture);
    if (!expected) {
      run.invalid.push(`${where}: not a fixture in the suite`);
      continue;
    }
    if (!scoredIn(expected, run.state)) {
      run.warnings.push(`${where}: not scored, because its expected.json doesn't declare ${stateName}`);
      continue;
    }
    if (run.fixtures.has(entry.fixture)) {
      run.invalid.push(`${where}: appears more than once`);
      continue;
    }
    const flowIds = new Set<string>();
    for (const flow of entry.flows) {
      if (flowIds.has(flow.flowId)) run.invalid.push(`${where}: flow ${flow.flowId} is declared twice`);
      flowIds.add(flow.flowId);
    }
    const report = validateRunOutput(entry, rules, run.runId);
    for (const issue of report.issues) {
      run.invalid.push(`${where} ${issue.item}${issue.path ? `.${issue.path}` : ""}: ${issue.code}: ${issue.message}`);
    }
    const scenarios = new Map(entry.flows.map((flow) => [flow.flowId, flow.scenario]));
    for (const finding of report.findings) {
      if (!scenarios.has(finding.flowId)) {
        run.warnings.push(`${where}: finding ${finding.id} names undeclared flow ${finding.flowId}, so it can't match a page-level defect`);
      }
    }
    for (const testFailure of report.testFailures) {
      if (!flowIds.has(testFailure.flowId)) run.warnings.push(`${where}: a ${testFailure.reason} test failure names undeclared flow ${testFailure.flowId}`);
    }
    run.fixtures.set(entry.fixture, {
      fixture: entry.fixture,
      flows: entry.flows,
      findings: report.findings,
      testFailures: report.testFailures,
      coverage: report.coverage,
      scenarioOf: (finding) => scenarios.get(finding.flowId),
    });
  }

  for (const fixture of suite) {
    if (scoredIn(fixture, run.state) && !run.fixtures.has(fixture.fixture)) run.warnings.push(`${source}: ${fixture.fixture} was not run; its defects count as missed`);
  }
  return run;
}

/** Reads a results file; `label` is how messages name it (defaults to the path). */
export function readResults(file: string, rules: RuleLookup, suite: ExpectedFixture[], label = file): LoadedRun {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return { runId: "", source: label, fixtures: new Map(), invalid: [`${label}: ${(error as Error).message}`], warnings: [] };
  }
  return parseResults(data, label, rules, suite);
}
