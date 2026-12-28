# Milestone 4 benchmark

CI scores every pull request against this directory's `scorecard.json`, taken from the base branch, with the targets in `packages/benchmark/targets.json` (see `.github/workflows/ci.yml`). A PR fails on a missed target or any regression.

This measurement closes milestone 4 (LLM judgment and reporting, decision 0022). The 29 fixtures run through the planner, the executor and judgment at two viewports, with the two model rules on: `rule.labels.descriptive` v1 (2.4.6, decision 0013) and `rule.forms.error-suggestion` v1 (3.3.3, decision 0012). The comparison baseline is `benchmarks/m3/scorecard.json`.

**What CI tests, and what it doesn't.** CI and `npm run fixtures:run` replay recorded model answers (the cassettes in `packages/judgment/cassettes/`). They never call a model, so CI tests the pipeline and the recorded answers, **not the live model**. A change in the model's answers shows up only when someone re-asks it by hand: `judge:record --check` for drift, and the stability runs below. There is no nightly live run: it needs an API key and money, so it waits for Or.

| File | Contents |
| --- | --- |
| `results-1280x800.json`, `results-1440x900.json` | The raw results, in replay |
| `scorecard.json`, `report.txt` | `npm run bench -- score` on those results, with `benchmarks/m3/scorecard.json` as the baseline |
| `run-meta-1280x800.json`, `run-meta-1440x900.json` | Each run's `run-meta.json` (decision 0018): duration, model calls, tokens and cost, environment |
| `model-requests.jsonl` | The 28 distinct model requests the fixtures make, scrubbed, the same at both viewports. The stability runs ask exactly these. |
| `stability.md` | The 5-run stability table of the two model rules, written by `judge:stability` |

Reproduce:

```sh
npm run fixtures:run -- --viewport 1280x800 --out runs/m4-1280x800/results.json
npm run fixtures:run -- --viewport 1440x900 --out runs/m4-1440x900/results.json
npm run bench -- score runs/m4-1280x800/results.json runs/m4-1440x900/results.json --baseline benchmarks/m3/scorecard.json
```

## Against the exit bar (milestone 4 plan, #12)

| Exit bar | Result |
| --- | --- |
| Zero regressions against `benchmarks/m3/scorecard.json` | 0 |
| Every suite target in `targets.json` passes, none loosened | All pass: confirmed precision 60/60, suspected precision 28/28, recall 48/48, 0 false positives on correct fixtures, stability 916/916 and reproducibility 52/52, inconclusive 14/1,832 (0.8%), flow completion 434/434 |
| fx-17.d1 (2.4.6) and fx-19.d1 (3.3.3) detected as suspected | Both, on both viewports. Recall of the original 22 defects is now 22 of 22 per viewport (m3: 20 of 22) |
| fx-27.d1 and fx-29.d1 detected, fx-28 has no findings | fx-27.d1 (both elements) and fx-29.d1 (Work email only) are detected as suspected on both viewports; fx-28 has no finding of any verdict on either |
| No model-rule finding on a correct fixture | 0 |
| Suspected precision ≥ 70% with every model finding counted | 28/28, 100%. 2.4.6 gives 3 suspected per viewport (fx-17, and fx-27's two), 3.3.3 gives 4 (fx-19's three fields and fx-29's email) |
| Inconclusive rate ≤ 10% | 0.8% (see below) |
| Every expected test failure observed, none unexpected | 8/8, 0 unexpected, the same four per run as milestone 3 |
| Stability: each model check recorded 5 times, the verdict matches in ≥ 95% | **Not measured yet.** See "Stability of the model rules" |

## Inconclusive results (14 of 1,832 coverage entries, 0.8%)

Per viewport, 3 are deterministic and unchanged from milestone 3 (fx-07 4.1.2, fx-13 2.4.7, fx-23 4.1.3). The other 4 are 3.3.3 questions the model answered `cannot_tell`, which code turns into inconclusive (decision 0012). None is a replay miss.

- fx-20, fx-25 and fx-26, Work email, "Enter an email address in the format name@example.com.": the scrubber masks the example address as `[email]` before the model sees it, so the model can't tell whether a real format example is shown. All three ask the same question and replay one cassette.
- fx-27, Password, "Enter a password.": the data doesn't say whether the field was empty or broke a rule.

## Cost and duration (from `run-meta-*.json`)

| Run | Duration | Model calls | Tokens in / out | Cost |
| --- | --- | --- | --- | --- |
| 1280×800 | 154.5 s | 111 | 222 / 52,555 | $5.77 |
| 1440×900 | 153.8 s | 111 | 222 / 52,555 | $5.77 |

The two runs ran side by side. In replay nothing is spent: the cost is what the 111 answered calls cost when they were recorded, counted at their recorded usage (decision 0010). A page asks the same question as another page often (the 111 calls are 28 distinct requests), and recording the 28 cassettes once cost $1.41. The ≤ $5 per live run target in `docs/poc-spec.md` is for the live run on monday.com and is not measured on fixtures. Input tokens are low because the CLI reports most of the prompt as cache read and cache creation tokens, which are in the cost but not in the v1 record (decision 0018).

## Stability of the model rules

The cassette keeps the first recorded answer, and that is what CI replays. Stability is measured separately: each of the 28 requests is asked 5 more times live, the answers go in a stability record (`packages/judgment/stability/`) and never into a cassette, and each answer is compared with the cassette's, question by question. CI's replay is deterministic, so this is the real stability measure.

The table is in [`stability.md`](stability.md). **It is not measured yet:** recording needs `claude` logged in, which the engineer's sandbox is not (decisions 0010 and 0019). On a machine where it is, on this branch:

```sh
npm run judge:record -w @ally-ai/judgment -- --requests benchmarks/m4/model-requests.jsonl --repeat 5
npm run judge:stability -w @ally-ai/judgment -- --requests benchmarks/m4/model-requests.jsonl --out benchmarks/m4/stability.md
git add packages/judgment/stability benchmarks/m4/stability.md
```

That is 140 live calls on Opus (about 5 × $1.41 of plan usage). `judge:record` keeps every cassette as it is (it reports `kept`), and `judge:stability` exits non-zero while any request has fewer than 5 samples. The bar is a verdict match in at least 95% of checks.

## What changed from milestone 3

- **Three new fixtures** (fx-27 to fx-29, decision 0019), so 29 fixtures, 24 seeded defects and 7 correct pages.
- **The two model rules run on every fixture.** Each fixture's two `not_tested` coverage entries (2.4.6 and 3.3.3) are gone: the rules are now judged, in each scenario that reaches them, so every fixture has more `pass` entries. With the new fixtures, the inconclusive rate now counts 1,832 judged entries over both viewports, up from 1,438 (milestone 3 left 104 entries `not_tested`, and those are not counted).
- **More flows** (217 per run, up from 196), from the three new fixtures (7 each).
