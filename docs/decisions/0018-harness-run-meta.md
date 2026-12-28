# 0018 — The harness writes `run-meta.json` beside `results.json`

Date: 2026-12-28 · Status: Agent-decided (engineer, issue #39, milestone 4 card 1b; technical plan in #12)

**Decision.** `npm run fixtures:run` now writes `run-meta.json` (`ally-ai.run-meta/v1`, decision 0011) in the folder of `results.json`. It holds the run id, start and end time, duration, the model cost of the run and the environment the harness already builds. `results.json`, its schema and `packages/benchmark/` are unchanged. The report now shows cost, duration and environment as recorded for a benchmark run.

## Choices

- **The schema comes from `packages/reporting`.** The harness imports `RUN_META_FORMAT`, `runMetaSchema` and `scrubReport` from `@ally-ai/reporting`. That package doesn't import `@ally-ai/benchmark`, and it is a workspace package, not a new dependency. The record is parsed with `runMetaSchema` before it is written, so the harness throws rather than write a file the report would ignore with a warning.
- **The builder is a small module, `fixtures/harness/src/run-meta.ts`** (`runMeta`, `writeRunMeta`), so it can be unit-tested without a browser. `cli.ts` only collects the inputs and calls it.
- **One model port per page, made by the harness.** Before, `judge` made its own default port on first use, one per page, so the ledger couldn't be read. The harness now makes the same port (`defaultModelPort()`) per page, passes it to `judge` and keeps its ledger. One port for the whole run would have made the call cap (`guard.model-budget`) apply to the whole suite instead of each page, which could change verdicts. The ledgers are summed with `addLedgers` at the end.
- **Cost fields.** `usd` is the ledger's `costUsd`; `modelCalls` is its `calls` (answered calls, replayed ones included at their recorded usage, as the card asks); `inputTokens` and `outputTokens` are the ledger's. A live call that failed counts in `usd` (it was paid for) but not in `modelCalls`, as in the ledger. Cache read and cache creation tokens are in the ledger but not in the v1 schema, so they are in `usd` only.
- **A run with no model calls records zero**, not "not recorded": the ledger was read and nothing was spent.
- **Times.** `startedAt` is taken when the CLI starts, `finishedAt` after the browser and fixture server close, just before the files are written. `durationMs` is the difference.
- **Scrub.** The record goes through `scrubReport`, the scrub the report applies to everything it writes. The run id is an identifier key and is kept as is. Nothing in the record holds page content today; the scrub is there so a future field can't leak a typed value.

## Checked

- `results.json` is byte-identical to a run on the code before this change, at 1280x800, 1440x900 and 390x844, once the run id (taken from the output folder's name) is the same.
- `npm run bench -- score` on the 1280x800 and 1440x900 runs against `benchmarks/m3/scorecard.json`: every target passes, 0 regressions.
- `npm run report` on the 1280x800 folder: cost, duration and environment are `recorded`, no warnings.
