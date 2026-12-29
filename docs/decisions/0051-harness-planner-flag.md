# 0051 — The harness runs discovery by default, with the reference planner behind `--planner reference`

Date: 2026-12-29 · Status: Agent-decided (engineer, issue #141). Feature F (#68), Card 9. Builds on decisions 0045 (plan builder) and 0050 (seed entries and the parity test). `fixtures/harness/` and `CLAUDE.md` are protected, so Or merges.

**Decision.** `npm run fixtures:run` takes `--planner discovery|reference`, and `runPage` takes `planner`. `discovery` runs `discoverPlan` with the entries in `kb/patterns`; `reference` runs the frozen `planFor` as before. The default is `discovery`, because the card's four conditions held at both viewports (below). CI runs the fixture suite with the default, so from this PR on every change is scored with the plans discovery writes.

## Choices

1. **One default, in `run.ts`.** `DEFAULT_PLANNER` is exported and the CLI reads it, so the library and the command can't disagree.
2. **A question or a reason stops the page's run with an error.** It is not a plan, and the harness has no person to answer it, so it neither guesses a classification nor falls back to the reference planner. A silent fallback would let a discovery gap pass as a pass. The error names the page and carries the question or the reason's issues. The reference path still throws on an invalid plan, as before.
3. **Discovery validates against the guard budgets.** `discoverPlan` gets `limits: guards.budgets.plan`, the limits `runPage` validates every plan with, so a plan discovery accepts is never refused a moment later.
4. **The approval is the same `fixtureApproval`,** bound to the discovered plan's hash. The discovered plan has its own hash (its source and expectation sources differ), so a reference approval can't be replayed on it.
5. **The `runPage` cases in `harness.browser.test.ts` pin `planner: "reference"`.** Several of their pages are views the seed entries don't cover (a page with no form, a form with only a name field), where discovery rightly asks. Those cases test the executor through the reference planner, which is what they were written for. New cases check the default, a sign-up form under both planners, and the question on a view with no form.

## Measured (replayed model answers, seeded fixtures)

| Condition | 1280×800 | 1440×900 |
| --- | --- | --- |
| Regressions against `benchmarks/m4/scorecard.json` | 0 | 0 |
| New false positives (confirmed / suspected on correct fixtures) | 0 / 0 | 0 / 0 |
| `fixtures/fixtures.lock.json` | unchanged | unchanged |
| Files under `benchmarks/` | unchanged | unchanged |

Every target in `packages/benchmark/targets.json` passes on both viewports scored together, with the numbers of the m4 baseline: recall 48/48, confirmed precision 60/60, suspected precision 28/28, inconclusive 14/1,832, flow completion 434/434. The `results.json` that discovery writes is byte-identical to the reference planner's at both viewports once the run id (the output folder name) is the same. `--planner reference` is byte-identical to `main`'s output.

This is recall on the seeded fixtures, which are all sign-up forms. It says nothing about views the seed entries don't classify: there, discovery asks.
