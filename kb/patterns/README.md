# Patterns

A pattern entry says **where and when** to test a kind of view: which signals point a view to it, and which scenarios to run there, each with the rules that apply. It never says what counts as a failure. Only the rules in `kb/rules/` do that (CLAUDE.md, core invariant). Discovery (`packages/discovery`) reads these entries to classify a view and build its plan (decisions 0040, 0049 and 0045).

Entries are generic. No string, selector, name or flow in them refers to a customer or a product. Product knowledge lives only in `kb/products/`.

## Files

- One entry per file, at `<area>/<name>.md`. Its id is `pattern.<area>.<name>`, and the loader refuses an id that doesn't match the path.
- An entry is YAML frontmatter between two `---` lines, then Markdown notes for people. Code never reads the notes.
- `packages/kb` loads every entry strictly (`loadPatterns`). One wrong entry loads nothing, and each problem is reported as `file: field: message`.
- Only this README and `.gitkeep` may sit at the top of the folder. Any other file is refused.

## Frontmatter

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | `pattern.<area>.<name>`, the same as the path. |
| `scope` | yes | Always `pattern`. |
| `appliesTo` | yes | The kinds of view the entry is for, as lowercase words such as `signup`. A person who names a kind limits classification to these. |
| `provenance` | yes | `author`, `derivedFrom` (a list, may be empty) and an optional `run`. |
| `status` | yes | `active`, `needs-review` or `retired`. Only `active` entries are used. |
| `version` | yes | A positive whole number. Raise it when the entry changes. |
| `validity`, `evidence`, `lastValidated` | no | Left out until the entry is measured on known-good and known-bad cases. `validity` needs the other two. |
| `signals` | yes | What in a view points to this pattern (below). An empty list means every view gets the entry. |
| `intents` | yes | The scenarios to plan (below), at least one, each scenario once. |

No key anywhere may be a verdict field: `requiredEvidence`, `verdict`, `verdicts`, `wcag` or `minEvidenceStrength`. A pattern can't decide a verdict, and an expectation's criteria come from its rule.

### Signals

Each signal names exactly one thing code settles from the view's snapshot, and a `weight` in [-1, 1] that is not 0:

- `fact`: a view fact, the same words as `requires` below.
- `purpose`: a WCAG 2.2 input purpose (section 7) as an HTML autocomplete name, such as `new-password` or `email`. A field counts the token it declares and the purpose it shows.
- `fields`: a `min`, a `max` or both, on the number of fields in the view's form.

A positive weight points to the pattern when the signal holds; a negative weight points away from it. The confidence is the weights of the signals that hold over the sum of the positive weights, clamped to [0, 1]. Discovery names a pattern at 0.7 or more, and asks the person when it is lower or when the runner-up is within 0.1 (decision 0049). A view with no form fields is always a question in v1.

An entry with no positive signal is never a classification. Its intents join the plan of every view, after the matched entry's, and each intent's `requires` decides whether it applies. `views/any-view.md` and `forms/validation.md` are entries like that.

### Intents

| Field | Meaning |
| --- | --- |
| `scenario` | One of `initial-state`, `keyboard-traversal`, `fill-form`, `empty-submit`, `invalid-submit`, `valid-submit`, `open-dialog`, `next-step`. |
| `goal` | What the flow tries to do, in plain words. It becomes the flow's goal. |
| `requires` | The view facts the intent needs: `has-fields`, `has-submit`, `has-auth-field`, `has-dialog-opener`, `has-role-exposed-candidate`. An intent whose facts don't hold is skipped and listed with what is missing. |
| `rules` | Rule ids from `kb/rules`, never versions. Discovery binds the latest version of each. |

Two entries may name the same scenario. The flow then carries the rules of both, each rule and criterion once.

## The seed entries

| Entry | Classifies | Scenarios |
| --- | --- | --- |
| `views/any-view.md` | never; every view gets it | initial state (and pointer activation of elements presented as controls), keyboard traversal, dialogs |
| `forms/validation.md` | never; every form gets it | empty submit, malformed submit |
| `forms/signup.md` | sign-up forms | fill, valid submit, next step |
| `forms/login.md` | login forms | fill, valid submit, next step |

Together they give the same flows, steps, targets and expectations as the reference planner (`fixtures/harness/src/planner.ts`), which stays frozen as the yardstick. `packages/discovery/test/parity.browser.test.ts` checks that on every benchmark fixture at 1280×800 and 1440×900: each one is classified with no question, and its plan has the same flows, steps, targets, rules, versions and criteria as the reference planner's.

**Keep them in step.** A PR that changes `fixtures/harness/src/planner.ts` must also change `kb/patterns` and `packages/discovery/src/plan.ts` so that the parity test passes.

A fixture that comes back as a question is fixed in the signals, never in the threshold or the margin.
