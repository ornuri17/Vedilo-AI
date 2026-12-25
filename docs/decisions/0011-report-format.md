# 0011 — Report format: `ally-ai.report/v1`

Date: 2026-12-25 · Status: Agent-decided (engineer, issue #16, milestone 4 card 4)

**Decision.** `packages/reporting` turns a run into one JSON document, `report.json`, which is the source of truth for what a run found. The HTML rendering (the next card) is built from it and holds nothing the JSON doesn't. `npm run report -- <results.json>` writes it next to the results file.

- **Inputs.** `results.json` is required. Beside it the reporter reads `plans/<fixture>.json` (the approved plan), `evidence/<fixture>/` and an optional `run-meta.json`. It reads them with its own schemas and does not import `@ally-ai/benchmark`. Items in the results file are checked against the shared `Finding`, `TestFailure` and `CoverageEntry` schemas, one by one. An item that fails is left out and listed in `warnings`, never dropped silently. The reporter does not reload the rules: the producer already validated each finding against its rule, and a report must still be buildable when the knowledge base moved on.
- **`run-meta.json`** (`ally-ai.run-meta/v1`, all fields optional): `durationMs` (or `startedAt` and `finishedAt`), `cost` (`usd`, and optionally `modelCalls`, `inputTokens`, `outputTokens`) and `environment` (the shared `Environment` shape). Absent means "not recorded". The report shows `{ "status": "not_recorded" }`, never zero. The writer of this file (the harness, under `fixtures/`) is a separate card.
- **Content.**
  - summary counts: confirmed, suspected, inconclusive, test failures, flows completed, parked and ended in a test failure, criteria tested and not tested, cost, duration
  - the standing line "Chrome accessibility-tree analysis, not verified with NVDA"
  - `findings`: confirmed and suspected only, most severe first, then by criterion compared as numbers (2.4.3 before 2.4.11), then fixture, flow, step and id, so the order is stable
  - `inconclusive`: same shape, and `observed` is the reason
  - `testFailures`: kept apart, never counted as findings
  - `coverage`: one row per criterion and rule, with a count of outcomes, plus a row (`ruleId: null`) for each of the 16 phase 1 criteria no rule touched, so the table shows what wasn't looked at
  - `run`: plans with approvals, flows, deviations (from the traces' `deviation` field), `escalations: "none in this milestone"` and the environment
- **A state, so the HTML needn't decide.** `no_results` (nothing ran), `no_failures` ("No failures found. This is not a pass: N checks were inconclusive and M criteria were not tested.") or `failures_found`. The words are in `stateMessage`.
- **The reporter writes no verdict, no title of its own and no fix.** A title is the criterion's name plus the element, built from fields the finding already holds. `suggestedFix` is copied only when the finding has one. The deterministic checks write none, so those findings have none.
- **Evidence.** A reference whose file exists is `found: true`. One whose file doesn't, or whose path would leave the fixture's evidence folder, stays in the list as `found: false` with the note "Evidence file not found: <key>". It is never dropped and never a dead link.
- **Scrubbing.** The report is scrubbed again on the way out, with the capture scrubber (emails, one-time codes, tokens) plus a rule for a label such as `password`, `passcode`, `otp` or `secret` followed by `:` or `=` and a value. Prose such as "the password field" is untouched. The cost: `Password: required` is masked too. Identifier keys (`id`, `ref`, `flowId` and the like) are made by our own code and are not scrubbed, because masking a long id that looks like a token would break the reference. The plan hash is shown as its first 12 characters, for the same reason. The scrubbed copy is what is validated and written.
- **Deterministic.** No timestamp of its own, so the same inputs give the same bytes.

**Not here.** HTML rendering, the sidecar writer in `fixtures/harness/`, any change to `packages/benchmark/` or to the `Finding` schema.

**Alternatives.** Validating findings against the rules again would catch a stale results file but ties the reporter to the knowledge base. Reading `Finding` titles from the rules was rejected for the same reason, and because findings don't carry them.
