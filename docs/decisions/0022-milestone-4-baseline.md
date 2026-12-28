# 0022 — The milestone 4 baseline

Date: 2026-12-28 · Status: Agent-decided (engineer, issue #41, milestone 4 card 7; technical plan in #12). Waits for Or's merge: `benchmarks/`, `.github/workflows/ci.yml` and `CLAUDE.md` are protected.

**Decision.** `benchmarks/m4/` is the baseline CI scores every change against, from the PR after this one on. It is the 29 fixtures at 1280×800 and 1440×900, in replay, scored against `benchmarks/m3/scorecard.json`: 0 regressions and every target in `packages/benchmark/targets.json` met, none changed. fx-17.d1, fx-19.d1, fx-27.d1 and fx-29.d1 are detected as suspected on both viewports, and fx-28 has no findings. The numbers are in `benchmarks/m4/README.md`.

## Choices

- **CI reads `benchmarks/m4/scorecard.json`, with one fallback.** On a PR, CI takes the baseline from the base branch, so the PR that adds `benchmarks/m4/` would look for a file its base doesn't have. When the base has no m4 scorecard, CI uses its m3 one and prints a notice. That only happens for this PR (or one opened against an older base), and it is still the base's file, so a PR can't move the bar it is judged by. On main and in the "did the merge move the baseline" check, the path is m4 alone. The milestone 3 change did the same move in two commits on main; a PR can't, since its own check must pass.
- **The scorecard is scored against m3, not against itself.** `benchmarks/m4/scorecard.json` is the output of `npm run bench -- score … --baseline benchmarks/m3/scorecard.json`, like m3's, so its `regressions` record the comparison with the previous milestone.
- **The cost line counts replayed calls at their recorded usage.** `run-meta.json` reports $5.77 and 111 calls per viewport run. Nothing is spent in replay; that is what the answers cost when recorded, counted per call (decision 0018). The README also gives the one-time cost of the 28 distinct recordings ($1.41), and says the ≤ $5 target is for the live run and not measured here.
- **The stability runs ask a committed request log.** `benchmarks/m4/model-requests.jsonl` holds the 28 distinct requests the fixtures make (collected with `ALLY_JUDGMENT_MODEL=off` and `ALLY_JUDGMENT_REQUEST_LOG` at both viewports, deduplicated). So the stability measure is pinned to what this baseline asks, and the person who records doesn't need two fixture runs first.
- **A small table builder, `judge:stability`** (`packages/judgment/src/model/stability.ts`), reads the cassettes and the stability record that `judge:record --repeat` writes and builds `benchmarks/m4/stability.md`. It compares verdict words only, per question, with the cassette's answer, and lists every changed verdict. A request with no cassette or fewer samples than asked is listed as "Not measured", never left out, and the command exits non-zero. It reads files only and never calls a model. It lives in `packages/judgment` because that package owns the cassette and stability formats; the card's own paths are data and CI.
- **The stability unit is one question in one extra run**, the same as the brief's "the verdict matches in at least 95% of checks". The table also gives the number of questions whose every run matched.
- **Stability is not measured in this PR.** `claude` is not logged in in the engineer's sandbox (decisions 0010 and 0019), so the 5 runs are a step on Or's machine, with the commands in the README. The cassettes stay as they are: `judge:record` keeps an existing cassette, and the extra answers go only into `packages/judgment/stability/`.
- **The CLAUDE.md milestone line names milestone 5**, knowledge base read path and discovery, as the architecture brief's build order defines it, and points to this baseline. Milestone 4 closes with this PR. Milestone 5 has no plan yet.

## Not done here

- The nightly live model run and the ≤ $5 live cost target need an API key and money (Or's decision, milestone 6 or 7).
- The scrubber masks the example address in "Enter an email address in the format name@example.com." as `[email]`, so the 3.3.3 model answers `cannot_tell` on fx-20, fx-25 and fx-26. That is 6 of the 14 inconclusive results. Changing what the scrubber keeps is a security decision and a card of its own.
