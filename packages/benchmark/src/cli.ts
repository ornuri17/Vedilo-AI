// npm run bench -- <command>
//
//   validate                     check the rules, the criteria list and every fixture's expected.json
//   score <results.json>...      score one or more runs against the fixtures
//       --baseline <scorecard>   report regressions against an earlier scorecard (target: 0)
//       --out <scorecard.json>   write the scorecard as JSON, for use as a later baseline
//   states-for <state>           print the fixtures a run in that state scores, comma-separated, for
//                                the harness's --only (CI's runs; the harness never reads expected.json)
//   coverage                     regenerate kb/rules/coverage.json, the rule-to-fixture index, from expected.json
//   lock                         freeze the fixtures by hashing every file (run when the baseline is recorded)
//
//   --rules, --criteria, --fixtures and --targets override the default locations.
//
// Exit codes: 0 every measurable target passes, 1 a target fails or a check fails (such as a model-judged
// rule off its seeded defects), 2 invalid input.

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { COVERAGE_FILE, CRITERIA_FILE, checkCriteria, countStatuses, criterionStatuses, loadCriteria, loadRules } from "@vedilo/kb";
import { runState, RUN_STATE_IDS } from "@vedilo/shared";
import { fixturesForState } from "./expected.ts";
import { LOCK_FILE, loadFixtures, validateSuite, writeCoverage, writeLock } from "./fixtures.ts";
import { readBaseline, readTargets, score } from "./metrics.ts";
import { formatLedgerCounts, formatScorecard } from "./print.ts";
import { readResults } from "./results.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
// npm runs scripts from the repository root; resolve user paths against where the command was typed.
const userPath = (path: string) => resolve(process.env.INIT_CWD ?? process.cwd(), path);

const USAGE = `Usage: npm run bench -- <validate | score <results.json>... [--baseline file] [--out file] | states-for <state> | coverage | lock>
Options: --rules <dir> --criteria <dir> --fixtures <dir> --targets <file>`;

export function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      rules: { type: "string" },
      criteria: { type: "string" },
      fixtures: { type: "string" },
      targets: { type: "string" },
      baseline: { type: "string" },
      out: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, ...files] = positionals;
  const rulesDir = values.rules ? userPath(values.rules) : resolve(ROOT, "kb/rules");
  const criteriaDir = values.criteria ? userPath(values.criteria) : resolve(ROOT, "kb/criteria");
  const fixturesDir = values.fixtures ? userPath(values.fixtures) : resolve(ROOT, "fixtures");
  const targetsFile = values.targets ? userPath(values.targets) : resolve(ROOT, "packages/benchmark/targets.json");

  if (values.help || !command) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }

  if (command === "lock") {
    try {
      const lock = writeLock(fixturesDir);
      console.log(`Locked ${Object.keys(lock.files).length} fixture files in ${resolve(fixturesDir, LOCK_FILE)}.`);
      return 0;
    } catch (error) {
      console.error((error as Error).message);
      return 1;
    }
  }

  const rules = loadRules(rulesDir);
  const suite = loadFixtures(fixturesDir);
  const coverageFile = resolve(rulesDir, COVERAGE_FILE);

  if (command === "states-for") {
    const state = files.length === 1 ? runState(files[0]!) : undefined;
    if (!state) {
      console.error(`states-for needs one state: ${RUN_STATE_IDS.join(", ")}.`);
      return 2;
    }
    if (suite.issues.length > 0) {
      console.error("Fix the fixtures first; run `npm run bench -- validate`.");
      return 1;
    }
    console.log(fixturesForState(suite.fixtures, state.id as (typeof RUN_STATE_IDS)[number]).join(","));
    return 0;
  }

  if (command === "coverage") {
    if (suite.issues.length > 0) {
      console.error("Fix the fixtures first; run `npm run bench -- validate`.");
      return 1;
    }
    const coverage = writeCoverage(coverageFile, suite.fixtures);
    console.log(`Wrote ${coverageFile}: ${Object.keys(coverage.rules).length} rules exercised by ${suite.fixtures.length} fixtures.`);
    return 0;
  }

  const criteria = loadCriteria(criteriaDir);
  // The list's own problems, or else the ones that keep it in step with the rules (decision 0037).
  const criteriaIssues = criteria.ok
    ? checkCriteria(criteria.list, rules.registry).map((problem) => `kb/criteria/${CRITERIA_FILE}: ${problem}`)
    : criteria.issues.map((issue) => `kb/criteria/${issue.file}: ${issue.message}`);
  const ledger = criteria.ok ? countStatuses(criterionStatuses(criteria.list, rules.registry)) : undefined;

  if (command === "validate") {
    const issues = [
      ...rules.issues.map((issue) => `kb/rules/${issue.file}: ${issue.message}`),
      ...criteriaIssues,
      ...validateSuite(fixturesDir, suite, rules.registry, coverageFile),
    ];
    if (issues.length > 0) {
      console.error(`Found ${issues.length} problem${issues.length === 1 ? "" : "s"}:`);
      for (const issue of issues) console.error(`  ${issue}`);
      return 1;
    }
    const defects = suite.fixtures.reduce((count, fixture) => count + fixture.defects.length, 0);
    console.log(
      `Valid: ${rules.registry.all().length} rules, ${suite.fixtures.length} fixtures ` +
        `(${suite.fixtures.filter((fixture) => fixture.kind === "correct").length} correct), ${defects} seeded defects; ` +
        "every phase 1 criterion has a failing fixture and every rule is exercised.",
    );
    console.log(`Criteria list: ${criteria.list!.criteria.length} criteria, ${formatLedgerCounts(ledger!)}.`);
    return 0;
  }

  if (command === "score") {
    if (files.length === 0) {
      console.error("score needs at least one results file.");
      return 2;
    }
    if (!rules.ok || suite.issues.length > 0 || criteriaIssues.length > 0) {
      console.error("The rules, the criteria list or the fixtures are invalid; run `npm run bench -- validate`.");
      return 2;
    }
    const runs = files.map((file) => readResults(userPath(file), rules.registry, suite.fixtures, file));
    const baseline = values.baseline ? readBaseline(userPath(values.baseline)) : undefined;
    const card = score(runs, suite.fixtures, readTargets(targetsFile), baseline, ledger);
    process.stdout.write(formatScorecard(card));
    if (values.out) writeFileSync(userPath(values.out), `${JSON.stringify(card, null, 2)}\n`);
    if (card.invalid.length > 0) return 2;
    return card.targets.some((target) => target.status === "fail") || card.modelRuleProblems.length > 0 ? 1 : 0;
  }

  console.error(`Unknown command ${command}.\n${USAGE}`);
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = main(process.argv.slice(2));
}
