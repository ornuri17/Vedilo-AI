# Rules

A rule is the only place that decides what counts as an accessibility failure (decision 0001). The agent decides where and when to apply a rule, never what the rule requires. A verdict is allowed only when the rule's required evidence for it is present; otherwise the result is `inconclusive`.

`packages/kb` loads and validates these files (`loadRules`), and `packages/shared` validates every finding against the rule it cites (`validateFinding`).

## Files and versions

- A rule lives at `<area>/<name>/v<N>.yaml` and holds `rule.<area>.<name>`, version N. The loader rejects a file whose path doesn't match its `id` and `version`.
- **A published version is never edited.** To change a rule, add `v<N+1>.yaml` next to it. Findings cite `{ id, version }`, so every version stays loadable.
- Every rule change must pass the full fixture suite with zero regressions (`npm run bench -- score … --baseline …`). During the POC nothing auto-merges.

## Fields

Every field is required. The loader rejects any key that isn't listed here.

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | `rule.<area>.<name>` | Stable identifier. Areas in use: `forms`, `controls`, `keyboard`, `focus`, `reading`, `auth`, `status`, `labels`. |
| `version` | positive integer | Matches the file name. |
| `wcag` | list of criteria | Phase 1 criteria the rule judges (`packages/shared/src/scope.ts`). A finding may cite only these. |
| `appliesWhen` | non-empty list | Situations that make the rule relevant. Discovery binds rules to steps only when these hold. |
| `preconditions` | list | What must be true before the rule can be judged at all, such as a target resolving to exactly one element. |
| `requiredEvidence` | map | The evidence each verdict needs. `pass` is required, plus at least one of `confirmed_failure` and `suspected_failure`. Each listed verdict needs at least one condition. A finding with a verdict the rule doesn't define is rejected. |
| `acceptedImplementations` | list | Valid alternatives that must not be flagged. Correct fixtures test them. |
| `notThisRule` | list | Neighbouring defects that belong to another rule, named with that rule's id and criterion. This keeps rules narrow, so one defect never produces two findings under different criteria. |
| `inconclusiveWhen` | list | When the rule must answer `inconclusive` instead of guessing. |
| `limitations` | list | What the rule can't establish. Every finding copies these verbatim. |
| `minEvidenceStrength` | `dom` · `browser_interaction` · `human_reproduced` · `at_verified` | The weakest evidence a `confirmed_failure` may rest on. |
| `fixtures` | non-empty list of `fx-NN` | Exactly the fixtures whose `expected.json` names this rule. `npm run bench -- validate` checks this both ways. |

## Phase 1 caps

Each criterion has a cap on the strongest verdict that tree evidence can support (docs/poc-spec.md, "WCAG scope"). For a criterion capped at Suspected:

- A rule must not define `confirmed_failure` evidence unless its `minEvidenceStrength` is `human_reproduced` or stronger. The loader enforces this.
- A finding can be `confirmed_failure` only with `human_reproduced` or `at_verified` evidence. `validateFinding` enforces this.

## Example

```yaml
id: rule.forms.error-described-in-text
version: 1
wcag: ["3.3.1"]
appliesWhen:
  - a submit attempt left a specific field in an error state
preconditions:
  - the field resolves to exactly one element by role and accessible name
requiredEvidence:
  confirmed_failure:
    - the field is marked as in error (visually or by aria-invalid)
    - and no text anywhere on the page describes the error
  suspected_failure:
    - error text exists but does not say which field it refers to
  pass:
    - error text describes the error and identifies the field
acceptedImplementations:
  - inline text next to the field
  - an error summary that names the field
  - text inside the field's label or description
notThisRule:
  - programmatic association of the error with the field (rule.forms.error-associated, 1.3.1)
  - whether the text says how to fix it (rule.forms.error-suggestion, 3.3.3)
inconclusiveWhen:
  - no error state is observed within settleBudgetMs, even after the retry
limitations:
  - says nothing about what NVDA announced; phase 2 adds speech evidence
minEvidenceStrength: browser_interaction
fixtures: [fx-03, fx-04, fx-05, fx-09, fx-15, fx-19]
```

## Current rules

| Rule | Criteria | Fixtures |
| --- | --- | --- |
| `rule.forms.label-present` | 1.3.1, 3.3.2 | fx-02 |
| `rule.forms.instructions-reachable` | 1.3.1, 3.3.2 | fx-10 |
| `rule.forms.error-associated` | 1.3.1 | fx-04, fx-05 |
| `rule.forms.error-described-in-text` | 3.3.1 | fx-03, fx-04, fx-05, fx-09, fx-15, fx-19 |
| `rule.forms.error-suggestion` | 3.3.3 | fx-19 |
| `rule.forms.input-purpose` | 1.3.5 | fx-14 |
| `rule.forms.redundant-entry` | 3.3.7 | fx-20 |
| `rule.controls.accessible-name` | 4.1.2 | fx-02 |
| `rule.controls.role-exposed` | 4.1.2 | fx-06 |
| `rule.keyboard.operable` | 2.1.1 | fx-06 |
| `rule.keyboard.no-trap` | 2.1.2 | fx-07 |
| `rule.focus.order` | 2.4.3 | fx-09, fx-18 |
| `rule.focus.visible` | 2.4.7 | fx-11, fx-12 |
| `rule.focus.not-obscured` | 2.4.11 | fx-13 |
| `rule.reading.meaningful-sequence` | 1.3.2 | fx-10 |
| `rule.auth.paste-allowed` | 3.3.8 | fx-14 |
| `rule.status.message-announced` | 4.1.3 | fx-05, fx-08, fx-09, fx-15 |
| `rule.labels.descriptive` | 2.4.6 | fx-17 |
