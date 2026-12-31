# Missing and stale cassettes fail the fixture run, and the score checks the model-judged rules

Date: 2026-12-31 · Status: Agent-decided (engineer, issue #239)

**Decision.**

- `npm run fixtures:run` wraps each page's model port (`watchModelPort`, `fixtures/harness/src/run-meta.ts`). Every question that gets no answer is noted with its fixture, rule, error kind and request key: a replay miss, a stale or invalid cassette, a call past the cap, a bad request or a failed live call. The run writes them to `run-meta.json` as `modelProblems`, prints one line per question (and a CI annotation), writes its results and exits 1. `model_off` doesn't count, because a run with the model off asks nothing on purpose.
- The key is kept unscrubbed in `run-meta.json` (`cassetteKey` is an identifier key in `scrubReport`): the scrubber reads a SHA-256 as a token, and then the cassette couldn't be found. The schema takes only 64 hex characters there, so no page text can get through unscrubbed in that field.
- `bench score` fails (exit 1) when a model-judged rule misses a defect seeded under it, or reports a failure on a fixture that seeds no defect under it, in any run. This doesn't depend on the baseline (`modelRuleProblems` in the scorecard). The list of model-judged rules is `MODEL_JUDGED_RULES` in `packages/benchmark/src/metrics.ts`, because the benchmark doesn't read `@vedilo/judgment`. The cheap test left in `cassette-coverage.browser.test.ts` checks that it is the same as the checks with `usesModel`.
- The two full passes of `cassette-coverage.browser.test.ts`, at 1280×800 and 1440×900, are deleted.

**Why.** The two passes took about 505 s of CI and asked the same questions that the fixture suite's desktop-1280 and desktop-1440 runs ask a few minutes later (compared key by key, below). The score already fails on most of what the test checked: the m4 baseline has no false positives and finds every defect, so an extra model finding or a missed one is a regression. That isn't true for a defect added after the baseline, or for a false positive whose key a later baseline lists. A check of its own covers both cases.

**What the comparison found.** Run on main before the change, with every question's key logged: at 1280×800 and 1440×900 the test asked 203 questions (36 distinct keys) and the fixture suite's desktop-1280 and desktop-1440 runs asked the same 203, the same fixture and key pairs, all answered. Both states list all 52 fixtures, so nothing the test ran is left out. If a fixture is ever declared for only some states, its questions are checked only in those, the same states it is scored in. small-320 (fx-33, 4 questions) is now checked too, and the test never ran it.
