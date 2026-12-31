# 0054 — No-pass criteria: a clean check on a flag-only criterion never reads pass

Date: 2026-12-29 · Status: Agent-decided (engineer, issue #101, feature #76 card L1). Builds on decision 0037 (the criteria list and `vediloCan`). Nothing protected changes: no rule, fixture, spec, benchmark or `coverage.json` file, no `PHASE1_CRITERIA` row, and no new dependency.

**Decision.** Vedilo can at most flag 8 criteria (2.3.1, 2.2.1, 1.2.1 to 1.2.5, 3.3.4; `vediloCan: flag` in `kb/criteria/`). Code, not rule files, keeps them from reading pass. The rule schema requires `requiredEvidence.pass` on every rule, and `judge()` recorded every clean check as coverage `pass`, so a rule file alone can't do it.

- `Phase1Criterion.noPass?: true` in `packages/shared/src/scope.ts` marks a no-pass criterion, and `isNoPassCriterion(id, criteria = PHASE1_CRITERIA)` reads it. No row sets it yet. The rule cards L6 to L9 set it with their protected files.
- `judge()` takes an optional `criteria` list (default `PHASE1_CRITERIA`, for tests). A coverage entry whose outcome would be `pass`, on a rule whose every criterion is no-pass, becomes `not_tested` with `reasonCode: needs_person`. Its `reason` is the `observed` text of the first clean result for that entry (for example "played 10.0 s; at most 2 flashes in any second"), and is left out when that text is empty. A failure or inconclusive result on such a rule is unchanged, and so is a pass on any other rule.
- `checkCriteria` (`packages/kb/src/criteria.ts`) reports each `PHASE1_CRITERIA` entry whose `noPass` doesn't match the list: missing on an `vediloCan: flag` row, or set on an `vediloCan: settle` row.
- The HTML report already shows a `not_tested` entry's reason in the Coverage table ("Why not tested: …"), and the ledger turns a `needs_person` entry into "needs a person". Only a test was added there.

## The engineer's choices

- **A rule that mixes a no-pass and another criterion keeps its pass, on both criteria.** The card asks the test to say which way. Coverage is per criterion, but a rule's `requiredEvidence.pass` is written for the rule as a whole. When that evidence settles the other criterion, judgment can't split the rule's one clean verdict into a pass on one criterion and a not_tested on the other. So the rule's own criteria decide, as the card says ("a rule whose every criterion is no-pass").
- **`checkCriteria` refuses such a mixed rule.** Without this, a mixed rule would let a no-pass criterion read pass, which breaks the card's title. With it, `npm run bench` and the criteria file test fail before a mixed rule can ship, so the mixed case in `judge()` can't happen in the real knowledge base. This is one more check in the function the card changes, and no real rule names a no-pass criterion yet, so no output changes.
- **The reason is the first clean result's `observed` text, not all of them joined.** Several clean results on one entry (one per element) would make a long, repeated sentence. The first one, in run order, is deterministic. The report already pools the distinct reasons of a criterion's entries.
- **Only the final outcome is changed, after the fold.** The strongest of pass, inconclusive and the finding verdicts is worked out as before, and only an entry that ends as `pass` turns into `not_tested`. So a no-pass rule that also found something still reports the finding.

## How it is tested

- `packages/judgment/test/judge.test.ts` uses a phase 1 list made in the test (3.3.1 and 3.3.2 set `noPass`). It covers: a pass on a no-pass rule becomes `not_tested` with `needs_person` and the first result's reason, and passes `validateCoverageEntry`; the same results with the real `PHASE1_CRITERIA` still read pass; a finding, an inconclusive result and a pass on another rule are unchanged; a mixed rule keeps its pass on both criteria.
- `packages/kb/test/criteria.test.ts` covers `noPass` set on exactly the flag rows (no problem), missing on a flag row, set on a settle row, and a rule mixing a no-pass and a settle criterion.
- `packages/reporting/test/html.test.ts` checks that the Coverage table shows "Not tested" with the reason of a `needs_person` entry.
- No `PHASE1_CRITERIA` row sets `noPass`, so no result, snapshot or verdict changes on the fixtures.
