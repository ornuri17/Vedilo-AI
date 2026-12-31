# 0041 — The criteria ledger in the report and in the audit result

Date: 2026-12-28 · Status: Agent-decided (engineer, issue #100; plan by the tech lead on #73, card C; copy by the PM on #73). Feature I, third of the criteria-ledger cards, after decisions 0037 and 0038.

**Decision.** A report built with the criteria list carries a `ledger`: every criterion of `kb/criteria/wcag-2.2-a-aa.yaml` (55 today) with its status after the run. `packages/reporting/src/ledger.ts` (`buildLedger`) works it out from each criterion's static status (`criterionStatuses` in `@vedilo/kb`) and the run's coverage entries. It is pure and adds no verdict, so the core invariant holds: a status says what Vedilo has a rule for and what the run tested, never what counts as a failure. `buildReport(run, { ledger })` takes the list's statuses; without them the report has no `ledger`, as before. `ally-ai.report/v1` stays, and a report with no `ledger` still validates and renders without the section. `npm run report` and `audit` load the repo's own list and rules and always pass it. The audit result gains `ledger` (the counts), and the "This is not a pass" message in both gains the counts.

## The statuses

Five, always in words: `settled`, `flagged only`, `needs a person`, `not built yet` and `not tested in this run`. None is a pass, and the word `pass` is never a ledger status.

- A criterion with no rule keeps its static status (`not built yet` or `needs a person`). Nothing a run does can change it.
- A criterion with a rule whose coverage entries in this run are all `not_tested` reads `not tested in this run`, with the distinct reasons the entries gave.
- If one of those entries has `reasonCode: needs_person`, it reads `needs a person` instead.
- Once any entry tested the criterion, it keeps its static status (`settled` or `flagged only`).

## The engineer's choices

- **A criterion with a rule but no coverage entry at all reads `not tested in this run`** ("no rule for it ran"). "All its entries are `not_tested`" holds when there are none, and reading it as settled would show "not tested" as a pass.
- **The counts count what the table shows.** So a settled criterion that this run didn't test moves to `not tested in this run`. The summary line is the PM's ("N of 55 settled by Vedilo, F flagged only, M need a person, K not built yet.") and adds ", T not tested in this run" only when T is above 0. That way the five numbers always add up to the total. A static-only count would call a criterion settled that this run never looked at.
- **The reason column, per status:**
  - `settled` and tested, nothing found: "Nothing found in what was tested; a person checks the rest."
  - `settled` with a failure: how many checks found one, and "see the findings".
  - `settled` with only inconclusive results: how many were inconclusive.
  - `flagged only` and `needs a person`: the list's `personReason`, then "What to look at:" with the `lookAt` line.
  - `needs a person` from `reasonCode` on a `settle` criterion: the entries' reasons.
  - `not built yet`: "No rule tests this criterion yet; a person checks it."
  - A settled criterion that `PHASE1_CRITERIA` caps at suspected adds "Strongest verdict: suspected". The JSON row carries `strongestVerdict: "suspected_failure"` only while the criterion is settled. A criterion that wasn't tested has no verdict to cap.
- **The row is structured in JSON** (`id`, `title`, `level`, `status`, `reason`, optional `lookAt` and `strongestVerdict`), and the HTML joins it into one cell. The ledger also records `criteriaVersion` (the list's `version`) and `total`. The schema refuses counts that don't match the rows.
- **Where the section sits.** It comes after the test failures and before the per-rule coverage table, so findings stay first. The summary gets one more line, "Criteria ledger: …", with the counts and a link to the section. So the numbers are on screen right after "No failures found".
- **The HTML.** The heading comes first, then the summary line, then a note: settled is never a pass, and a person checks the rest. Then the table: a real `<table class="ledger">` with a caption, `th scope="col"` headers and a `th scope="row"` criterion number. It sits in `<div class="scroll" role="region" aria-label="Criteria ledger table" tabindex="0">`. The region scrolls sideways on its own (the table has a `min-width` of 40rem), so the page doesn't scroll at 320 px. It has the same focus outline as links. There is no colour: borders and text only, so forced colors keep everything.
- **The message.** Only the `no_failures` message changes, as the card asks. It becomes "…and Y criteria were not tested; of the 55 criteria, N are settled by Vedilo, M need a person and K are not built yet." "F are flagged only" and "T were not tested in this run" are added only when they are above 0. The failures-found and no-results messages are unchanged.
- **The audit result's `ledger`** holds `criteriaVersion`, `total` and `counts` only, not the 55 rows. The rows are in `report.json`. `buildResult` takes the statuses from `knowledge()` unless the caller passes `criteria`, so the call sites in `audit.ts` and `step.ts` don't change. The report that `ReportWriter` writes builds its ledger from the coverage of every call in the session, so a criterion one call tested is not "not tested in this run" there.
- **`knowledge()` throws when the list doesn't load,** naming each problem, as it does for the rules. It doesn't run `checkCriteria`, because the status comes from the rules, not from the list's `rules`. `npm run bench -- validate` in CI already fails on any drift.
- **`@vedilo/kb` is now a dependency of `@vedilo/reporting`**, not a dev dependency, because `cli.ts` loads the list. It is an internal workspace package. The lockfile changes only in that entry.
- **The reasons are scrubbed** with the rest of the report (`scrubReport`), because a `not_tested` reason can quote the page.
