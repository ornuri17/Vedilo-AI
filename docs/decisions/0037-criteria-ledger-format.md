# 0037 — The criteria list: format, checks and status per criterion

Date: 2026-12-28 · Status: Agent-decided (tech lead on #73, "Technical plan", card A; engineer, issue #84, the choices marked as the engineer's). Feature I, first of the criteria-ledger cards.

**Decision.** The list of WCAG 2.2 A and AA criteria has its own format, `ally-ai.criteria/v1`. Its shape is in `packages/shared/src/criteria.ts`. `packages/kb/src/criteria.ts` loads it (`loadCriteria`), keeps it in step with the rules and `PHASE1_CRITERIA` (`checkCriteria`), and works out each criterion's status before any run (`criterionStatuses`, `countStatuses`). A coverage entry can say why a rule wasn't tested with `reasonCode: needs_person`, only on a `not_tested` outcome. The real 55-row list and the `validate` hook are card B. The ledger in the report is card C.

The list decides nothing about what counts as a failure. A criterion is settled only when a rule in `kb/rules/` names it, so the core invariant holds.

## Choices from the plan (tech lead)

- **What the file stores.** Per criterion: `id`, `title`, `level`, `url` (the W3C Understanding page), `vediloCan: settle | flag`, and `rules`. A `flag` criterion must also have `personReason` and `lookAt`, one line each. The groups and the feature numbers from #22 are not stored, because they would go stale. Only `vediloCan` is stored, because it changes a status. The mapping to features stays on #22.
- **Status.** A rule and `settle` → `settled`. A rule and `flag` → `flagged only`. No rule and `flag` → `needs a person`. Otherwise → `not built yet`.
- **A criterion capped at `suspected` still counts as `settled`.** Its row carries `strongestVerdict: suspected_failure`, taken from `PHASE1_CRITERIA`, so the report can say so.
- **The file lists rule ids.** So removing a rule makes `checkCriteria` fail even if the list doesn't change. The cost is that every new rule's PR also edits the list.
- **There are two lists of criteria for now.** `PHASE1_CRITERIA` holds the caps, and the kb file holds the rest. `checkCriteria` keeps them in step: a `PHASE1_CRITERIA` entry whose title or level differs from the file's is a problem. When #70 widens the scope, the kb file should become the only source.
- **`needs_person` is a value of one `reasonCode` field,** checked the same way as `reason`, so the error is `COVERAGE_REASON_MISMATCH` with the path `reasonCode`. #74's "state not reached" should add a value to the same field, not a second field. Old files without the field still read.

## The engineer's choices

- **The file has `format: ally-ai.criteria/v1` beside `version`.** This matches the other files in the repo (`ally-ai.report/v1` and the adjudication files), so a reader can refuse a file in another format. `version` is a positive whole number, bumped on every change.
- **One file in the directory, `wcag-2.2-a-aa.yaml`.** `loadCriteria(dir)` reads that file and reports any other file in the directory except `README.md`, as `loadRules` does. A missing file, invalid YAML or a schema problem is returned as issues with the file name, not thrown.
- **The schema is strict on both sides.** Unknown keys are refused. A `settle` criterion can't carry `personReason` or `lookAt`, and a `flag` criterion must have both. The `url` must be `https` on `www.w3.org`. A rule id must look like `rule.<area>.<name>`.
- **Status comes from the rules, not from the list's `rules`.** A criterion has a rule when the latest version of some loaded rule names it in `wcag`. When the two disagree, `checkCriteria` reports it, so a stale list can't make a criterion look settled. The latest version counts because a run judges with it.
- **`checkCriteria` reports a few more problems than the card names,** each because a status would be wrong without it:
  - a listed rule whose latest version no longer names the criterion;
  - a rule whose `wcag` names a criterion the list doesn't have;
  - a rule listed twice on one criterion;
  - a `PHASE1_CRITERIA` entry that the list lacks.
- **"A criterion number that is wrong"** means one that isn't shaped like a WCAG number (principle 1 to 4, then guideline and criterion, such as `1.3.1`). Card B's test checks the real file against the literal 55 numbers.
- **`checkCriteria` and `criterionStatuses` take `PHASE1_CRITERIA` as a default parameter,** so the tests can use a small synthetic list without the 16 phase 1 rows.
- **The problems are plain strings,** as the card's `string[]` says. Each one starts with the criterion number, or with the rule id when the list doesn't have the criterion.
- **`countStatuses(rows)`** returns all four statuses, with 0 for a status no criterion has. This means card B's scorecard and card C's summary line never miss a count.
- **The existing `reason` mismatch message now names the outcome.** It used to end in "not " with nothing after it.
