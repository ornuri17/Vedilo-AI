# Rules

A rule is the only place that decides what counts as an accessibility failure (decision 0001). The agent decides where and when to apply a rule, never what the rule requires. A verdict is allowed only when the rule's required evidence for it is present; otherwise the result is `inconclusive`.

`packages/kb` loads and validates these files (`loadRules`), and `packages/shared` validates every finding against the rule it cites (`validateFinding`).

## Files and versions

- A rule lives at `<area>/<name>/v<N>.yaml` and holds `rule.<area>.<name>`, version N. The loader rejects a file whose path doesn't match its `id` and `version`.
- **A published version is never edited.** To change a rule, add `v<N+1>.yaml` next to it. Findings cite `{ id, version }`, so every version stays loadable.
- **Rule files hold judgment only.** Nothing in a rule changes when fixtures are added, so publishing a version never forces a later edit.
- Every rule change must pass the full fixture suite with zero regressions (`npm run bench -- score … --baseline …`). During the POC nothing auto-merges.
- **A new rule also edits the criteria list,** `kb/criteria/wcag-2.2-a-aa.yaml`: it adds the rule id to the `rules` of every criterion its `wcag` names and bumps the list's `version`. `npm run bench -- validate` fails until the two agree (decision 0038).

The `fixtures` field was removed from the format once, at the start of milestone 2. All 18 v1 files lost that line and nothing else. No finding had cited them and no baseline had been recorded.

## Which fixtures exercise a rule

`coverage.json` in this directory is the rule-to-fixture index. It is generated from every fixture's `expected.json` by `npm run bench -- coverage`, and is never edited by hand. For each rule it lists the fixtures that name it, split into expected defects and expected passes. `npm run bench -- validate` fails when the file is missing or stale, or when a rule is exercised by no fixture.

## Fields

Every field is required. The loader rejects any key that isn't listed here.

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | `rule.<area>.<name>` | Stable identifier. Areas in use: `forms`, `controls`, `keyboard`, `focus`, `reading`, `auth`, `status`, `labels`, `hover`, `tables`, `flash`, `media`, `timing`, `layout`, `text`, `page`, `contrast`, `targets`, `context`. |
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
```

## Current rules

The fixtures that exercise each rule are in `coverage.json`.

| Rule | Criteria |
| --- | --- |
| `rule.forms.label-present` | 1.3.1, 3.3.2 |
| `rule.forms.instructions-reachable` | 1.3.1, 3.3.2 |
| `rule.forms.error-associated` | 1.3.1 |
| `rule.forms.error-described-in-text` | 3.3.1 |
| `rule.forms.error-suggestion` | 3.3.3 |
| `rule.forms.input-purpose` | 1.3.5 |
| `rule.forms.redundant-entry` | 3.3.7 |
| `rule.controls.accessible-name` | 4.1.2 |
| `rule.controls.role-exposed` | 4.1.2 |
| `rule.keyboard.operable` | 2.1.1 |
| `rule.keyboard.no-trap` | 2.1.2 |
| `rule.focus.order` | 2.4.3 |
| `rule.focus.visible` | 2.4.7 |
| `rule.focus.not-obscured` | 2.4.11 |
| `rule.reading.meaningful-sequence` | 1.3.2 |
| `rule.auth.paste-allowed` | 3.3.8 |
| `rule.status.message-announced` | 4.1.3 |
| `rule.labels.descriptive` | 2.4.6 |
| `rule.hover.content-on-hover` | 1.4.13 |
| `rule.keyboard.widget-keys` | 2.1.1 |
| `rule.focus.dialog` | 2.4.3 |
| `rule.controls.state-exposed` | 4.1.2 |
| `rule.tables.structure` | 1.3.1 |
| `rule.flash.three-flashes` | 2.3.1 |
| `rule.media.alternative-present` | 1.2.1 |
| `rule.media.captions-present` | 1.2.2 |
| `rule.media.description-or-alternative` | 1.2.3, 1.2.5 |
| `rule.media.audio-description` | 1.2.5 |
| `rule.media.live-captions` | 1.2.4 |
| `rule.media.speech-text` | 1.2.1, 1.2.2 |
| `rule.timing.meta-refresh` | 2.2.1 |
| `rule.timing.page-timer` | 2.2.1 |
| `rule.forms.error-prevention` | 3.3.4 |
| `rule.layout.reflow` | 1.4.10 |
| `rule.layout.orientation` | 1.3.4 |
| `rule.text.resize` | 1.4.4 |
| `rule.text.spacing` | 1.4.12 |
| `rule.page.title` | 2.4.2 |
| `rule.page.language` | 3.1.1 |
| `rule.media.audio-control` | 1.4.2 |
| `rule.controls.label-in-name` | 2.5.3 |
| `rule.page.bypass-blocks` | 2.4.1 |
| `rule.contrast.text-minimum` | 1.4.3 |
| `rule.contrast.non-text` | 1.4.11 |
| `rule.targets.minimum-size` | 2.5.8 |
| `rule.context.on-focus` | 3.2.1 |
| `rule.context.on-input` | 3.2.2 |
