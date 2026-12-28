# 0024 — The 5-run stability of the two model rules

Date: 2026-12-28 · Status: Agent-decided (engineer, issue #52, follows #41 in milestone 4, #12). Waits for Or's merge: `benchmarks/` is protected.

**Decision.** The milestone 4 stability bar is met: over the 28 requests in `benchmarks/m4/model-requests.jsonl`, each asked 5 more times live, 691 of 700 checks (98.7%) gave the cassette's verdict. Per rule, `rule.labels.descriptive` (2.4.6) is 555/555 (100%) and `rule.forms.error-suggestion` (3.3.3) is 136/145 (93.8%). The samples are in `packages/judgment/stability/`, the table in `benchmarks/m4/stability.md` and the numbers in `benchmarks/m4/README.md`. This fills in the row decision [0022](0022-milestone-4-baseline.md) left "Not measured yet"; that decision is unchanged.

## Choices

- **The bar is read over all checks, as the spec words it.** `docs/poc-spec.md` says "same verdict in ≥ 95% of checks across 5 runs", and decision 0022 made a check one question in one extra run. The total is what meets the bar. The README also says plainly that 3.3.3 on its own is under 95%, so the per-rule number isn't hidden behind the total.
- **The 3.3.3 shortfall is not fixed here.** Its 9 changed checks come from 3 questions, all moving between `meets` and `cannot_tell`: a bare "Enter a password." (two requests, one of them fx-27) and the masked "Enter an email address in the format [email]." (fx-20, fx-25, fx-26). No run moved to or from `does_not_meet`, so no finding would change, only `pass` against `inconclusive`. A prompt change needs a new prompt version, new cassettes and a full fixture run, so it is a card of its own.
- **Recorded with `record_answers`, committed as it came.** agentd ran the default branch's recorder (f04958c) with `--repeat 5`: 140 live calls on `claude-opus-5-5`, every cassette `kept`. No answer was edited, deleted or asked again, and no file under `packages/judgment/cassettes/` changed. Two of the three unstable questions have a `cannot_tell` cassette while most live runs said `meets`; the cassette stays as recorded, because the measurement is against what CI replays.
- **The README's "on a machine where it is" commands are replaced** with how it was recorded and the one command that rebuilds the table from the committed files.

## Not done here

- Making 3.3.3 settle the two borderline texts (prompt wording, or what the scrubber keeps of an example address; the latter is the security question decision 0022 already names).
- A repeat run after any prompt change: it needs a new request log and `record_answers` with `repeat: 5` in that PR's turn.
