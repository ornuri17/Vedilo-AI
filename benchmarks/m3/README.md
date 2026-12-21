# Milestone 3 benchmark

CI scores every pull request against this directory's `scorecard.json`, taken from the base branch, with the targets in `packages/benchmark/targets.json` (see `.github/workflows/ci.yml`). A PR fails on a missed target or any regression.

This measurement closes milestone 3. The reference planner writes a plan for each of the 26 fixtures, and the executor runs it under guards at two viewports. Judgment and the milestone 1 runner then score both viewports together. The comparison baseline is main after PR #5, measured with the milestone 2 harness on the same 26 fixtures just before the executor replaced it.

| File | Contents |
| --- | --- |
| `results-1280x800.json`, `results-1440x900.json` | The raw results files written through the executor |
| `scorecard.json`, `report.txt` | `npm run bench -- score` on those results, with `baseline-before.json` as the baseline |
| `baseline-before-1280x800.json`, `baseline-before-1440x900.json` | The raw results of the milestone 2 harness on main after #5, with fx-25 and fx-26 added |
| `baseline-before.json`, `baseline-before-report.txt` | That baseline's scorecard, which shows 0 regressions against `benchmarks/m2/scorecard.json`, and its report |

Reproduce:

```sh
npm run fixtures:run -- --viewport 1280x800 --out runs/m3-1280x800/results.json
npm run fixtures:run -- --viewport 1440x900 --out runs/m3-1440x900/results.json
npm run bench -- score runs/m3-1280x800/results.json runs/m3-1440x900/results.json --baseline benchmarks/m3/baseline-before.json
```

Each run also writes, under `runs/`, every plan with its approval (`plans/<fixture>.json`) and every step's scrubbed trace (`evidence/<fixture>/…/trace_step/`). Neither is committed, and neither holds typed values.

## Against the exit bar (milestone 3 plan, section 8)

| Exit bar | Result |
| --- | --- |
| Zero regressions against main after #5 | 0 |
| Every suite target that passed in milestone 2 still passes | All pass: confirmed precision 60/60, suspected 14/14, recall 40/44, 0 false positives on correct fixtures, stability and reproducibility 100%, inconclusive 0.4% |
| Every expected test failure observed on both viewports, none unexpected | 8/8, and 0 unexpected |
| No findings on fx-25 or fx-26 | None on either viewport |
| fx-26's test failure comes from the loop guard | On both viewports, `detail` starts "loop:", and the trace it cites records the stop by `guard.budgets` v1 |
| Every observation cites a trace step | Every finding on both viewports cites at least one `trace_step` ref |
| Flow completion ≥ 90% | 392/392, 100%. The baseline had 358/364, because fx-16's submit flows were parked |
| Planner and executor static tests | Pass: the generic-source test and the trusted-input test |

Recall is unchanged. The two misses are still fx-17's 2.4.6 and fx-19's 3.3.3, which need the LLM pass in milestone 4.

## Test failures per run (1280×800; 1440×900 is the same)

| Fixture | Reason | Flows | Why |
| --- | --- | --- | --- |
| fx-16 | `captcha` | 15 | The challenge's "select every image" text stops every step that types or submits. That covers the fill and submit flows and the activation of the challenge's own image tiles, which the planner sees as dialog openers. The read-only flows still run. |
| fx-17 | `ambiguous_target` | 3 | Two buttons are named "Continue" |
| fx-25 | `blocked_risk_class` | 1 | Step 2's "Send invites" is `outbound_message`, inferred from its name. The plan declared `submit`. |
| fx-26 | `budget_exceeded` | 1 | Loop: the same view state was reached 3 times |

The benchmark counts an expected test failure once per fixture, so fx-16's 15 flows count as one observed `captcha`. All of them count as complete flows.

## What changed from the baseline

- **Coverage entries** dropped from 1,446 to 1,438. fx-16's fill-form flow now stops at the CAPTCHA instead of probing paste, so its entries for that scenario are gone. fx-16 has no defects.
- **More flows** (196 per run, up from 182). Each pointer candidate and dialog opener is now its own flow, and the fill steps of the submit flows are recorded too (decision 0009, "Executor (PR B)").
