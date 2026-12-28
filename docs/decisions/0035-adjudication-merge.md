# 0035 — Blind review: `adjudicate merge`

Date: 2026-12-28 · Status: Agent-decided (tech lead on #26, Technical plan, "Card 4"; engineer, issue #66, the choices marked as the engineer's). Feature C, card 4 of 5. The copy is the designer's "Merge command (CLI copy)" on #26.

**Decision.** `src/merge.ts` (`npm run adjudicate -- merge --key <key.json> <A.json> <B.json> [--tie-break <C.json>] [--out <merged.json>]`) checks the two reviewers' files, and a tie-breaker's, against the key. It maps every settled choice to a protocol outcome, prints the agreement, a table per WCAG criterion and the spec's three adjudicated targets, and writes `ally-ai.adjudication-merged/v1` outside the repo. Targets and scoring are unchanged: the numbers are printed beside the spec's targets, never in place of them.

## Choices from the plan (tech lead)

- **Mapping.** Agent and `real`: valid extra. Agent and `not_real`: false positive. Vendor or `both`, and `real`: missed. Any source and `out_of_scope`: out of scope.
- **"Vendor not real".** A vendor issue (or `both`) judged `not_real` gets its own column and outcome (`vendor_not_real`). It is left out of the recall denominator, so "False positive" counts only the agent's findings.
- **Precision per verdict.** Confirmed failures (target 95%) and suspected failures (target 70%) get separate lines, from the verdict the key records.
- **Criteria.** An issue counts once under each of its criteria. The total row counts each issue once.
- **`disagreements(key, a, b)`** is shared, so the tie-break build (#67) makes its page from the same list. With `--tie-break`, C must hold exactly the disagreed issues.

## The engineer's choices

- **A tie is settled by two of three.** The tie-breaker's choice settles an issue when it matches one reviewer's. A third, different choice settles nothing. The issue stays "Not settled" and needs another tie-break, so no outcome is guessed. This is why the designer's "Settled by tie-break: {z} of {y}" can show z below y.
- **Open ties write nothing.** When an issue is still not settled, the merge prints the counts and the table, with the open issues under "Not settled". It then prints the designer's "Ties not settled" message and exits 1. It prints no precision or recall and writes no merged file, so a half-settled set can't feed the benchmark. The merged format's `outcome: null` stays valid but is never written in v1.
- **"Reported by both" is a column.** The issues the key lists under `reportedByBoth` were never on the page. They count as found for recall (the plan) and as correct for the precision of their verdict, because the protocol adjudicates only disagreements. Without the column, the table's totals wouldn't add up to the recall and precision lines. This is a second change to the designer's table, beside "Vendor not real".
- **Precision and recall.** Precision of a verdict is valid extra plus reported by both, out of those plus false positives. Out of scope is left out. Recall against the vendor is reported by both, out of that plus missed: the adjudicated, in-scope vendor issues. A vendor issue matched to an inconclusive result and judged real counts as missed, because the agent didn't report a failure. A share with nothing to count prints "n/a" and says why, never 0% or 100%. Percentages have one decimal, as in the benchmark's own output. "Met" means at or above the target.
- **Extra judgments are refused too.** The designer's "Issue lists don't match" covers a file that lacks issues. A file that has issues the set doesn't have (or, for the tie-break, issues that aren't ties) gets the same sentence: "{file} has judgments for {k} issues that aren't in set {X}: {ids}. Nothing was merged."
- **The order of checks.** Every path is checked against the repo first, so a refused merge reads nothing. Then the judgments files are read, then their sets are compared ("Different sets", which names A as the reference), then the key is checked, then each file's issue list. A key that is missing, isn't JSON, isn't a key or is for another set gets the designer's one sentence: "The key file doesn't match set {X}. Nothing was merged."
- **Where the merged file goes.** It goes to `adjudication-merged-<set>.json` beside the key, which is already outside the repo, or to the path given with `--out`. Either way the path guard refuses a place inside the repo. The name matches `.gitignore`'s `adjudication-*.json`. The file is written with the exclusive flag and mode 0600, so a merge never replaces outcomes that may already feed the benchmark.
- **What the merged file holds.** For each issue: its source, finding and vendor ids, verdict, rule, criteria, both reviewers' choices, the tie-breaker's when there was one, and the outcome. It also holds the key's `reportedByBoth`. The reviewers' notes stay in their own files.
- **Reviewer names are cleaned** with `scrubReportText`, and their control characters are taken out before they are printed or written. A name comes from a file someone else typed, so it is untrusted data.
- **A new `"merged file"` kind in `paths.ts`,** so the refusal names what was refused.
