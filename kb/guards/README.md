# Guards

Guards decide **when the executor stops**, never **what counts as an accessibility failure**. A guard can stop a step or park a flow, and the result is always a `TestFailure` or a parked flow. It never produces a finding. Only the rules in `kb/rules/` do that (decision 0001, core invariant).

Each guard lives at `kb/guards/<name>/v<N>.yaml`. Every version is kept, because traces cite the guard id and version that decided. The loader in `packages/kb` (`loadGuards`) reads the highest version of each and refuses:

- an unknown key, so a guard file can't grow judgment fields
- any verdict field (`requiredEvidence`, `verdict`, `wcag`), with a message that points here
- a pattern that isn't a valid regular expression
- a version that doesn't match its file name

| Guard | File | Outcome when it fires |
| --- | --- | --- |
| Risk floor | `risk/` | the stricter of the declared and inferred class; `blocked_risk_class` if the flow isn't allowed it |
| Auth walls | `auth-walls/` | `captcha` or `sso`, flow parked |
| Budgets | `budgets/` | `budget_exceeded` (steps, wall time, LLM calls, loop repeats) |
| Model budget | `model/` | the model port (`packages/judgment/src/model`) refuses the call: calls per run (at most the spec's 80 per flow, replayed calls included), questions per call, input size, and the spend and time of one live call. The check is `inconclusive`, never a guess |

## Grounding

A pattern that recognizes a third party's control, such as a CAPTCHA widget, cites a source fetched in the session that added it, listed under `sources`. Patterns are never written from a fixture page. A guard's own policy, such as a budget or the risk word list, cites the decision that approved it under `justification`.

## Changing a guard

Add `v<N+1>.yaml`; never edit a published version. A change must pass the full fixture suite with zero regressions, like a rule change.
