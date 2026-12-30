# Tag the controls that would pay or delete on each view, and judge 3.3.4 from their names, without pressing them

Date: 2026-12-30 · Status: Agent-decided (tech lead on #76, "Card L5"; engineer, issue #104, the choices marked as the engineer's). Feature L (#76), wave 2. Nothing protected changes: no rule, fixture, spec, scope, guard or benchmark file.

**Decision.** On each view the executor runs, it tags the visible buttons, links and menu items whose name gets a `pay` or `delete` floor from the risk guard (`guards.risk.floorFor`), and the forms with a `cc-*` autocomplete field, and adds them to the step's observation as a `consequence` probe result. Nothing is pressed or focused, and the risk guard still stops every step that would activate one. The check `rule.forms.error-prevention` v1 (3.3.4) is exported as `ERROR_PREVENTION_CHECKS` and is not in `CHECKS` until its rule lands (L9).

**Why.** 3.3.4 Error Prevention (Legal, Financial, Data) is about what happens when the last button is pressed, and the spec's `never: [delete, pay]` forbids pressing it. What the view shows before the press can still be judged: a review step, a confirmation checkbox, an undo, or a control that opens a popup first. Whether a control commits money, a legal agreement or a change to stored data is a question about its words, so the model answers it, on quoted names.

## Choices from the plan (tech lead)

- **Tag, never press.** The names come from the risk guard's own patterns, so whatever the guard stops is what gets tagged. `kb/guards/risk/v1.yaml` and the spec's `never: [delete, pay]` are unchanged.
- **One model question per tagged view**, in the `model/check.ts` pattern, on names and roles passed as quoted data.
- **Suspected** when the model says it commits and none of a review, a confirmation checkbox or an undo is shown, the control's form has no checkbox, and the control has no `aria-haspopup`. A replay miss is `inconclusive`.
- **Not registered.** `judge()` throws for a check whose rule isn't loaded. The rule, the spec row, `scope.ts`, fixtures and cassettes are L9 (protected).

## The engineer's choices

- **`aria-haspopup` is read from the DOM, for the tagged controls only, through capture.** The snapshot doesn't record it, and adding it there would change the snapshots of fixture pages that use it (the widget fixtures), which the card rules out. The executor may run no page code (the static trusted-input test), so `capture/src/popup.ts` (`popupStates`) reads the attribute and nothing else. A value other than `"false"` counts as a popup. A control it can't read (gone, or in a frame with its own process) is `null`. On a view with no tag nothing is read.
- **The tagging lives in `executor/src/consequence.ts`, called from `run.ts`.** `consequenceTags` is pure (snapshot and risk guard in, tags out), so the fixture test can check it on its own. `run.ts` calls it after the step's postconditions and before loop detection, so a step that ends in a loop stop keeps its tags too.
- **Once per view state in a run.** A view is tagged on the first observation of its state fingerprint (`stateFingerprint`, the URL plus the visible nodes' keys), across all of the run's flows. Typing into a field doesn't change the fingerprint, so a fill step and the read step before it don't both ask the model about the same view.
- **What is tagged.** Visible nodes only: a hidden "Delete account" in a closed menu isn't on the view. A control is tagged by its name first (`via: "name"`); the control that submits a form with a card field (discovery's `submitControl`) is tagged as `pay` with `via: "card-form"`, whatever its name ("Continue"). A card token is any `cc-` token of the autocomplete attribute, so `billing cc-number` counts. A form is listed when it holds a tagged control or a card field, with its card fields and its checkboxes (and switches).
- **What is kept.** Keys of the view, roles, names (scrubbed, at most 80 characters), the risk class, how it was tagged, the form it is in and whether it opens a popup. No value and no attribute other than the popup state.
- **What code settles before the model.** A tagged control with `aria-haspopup`, or in a form with a checkbox, isn't asked about: it may lead to a confirmation, and code can't tell more. When no control is left, no call is made and nothing is given. The checkbox counts whatever it says, since the card asks only that the form has one.
- **What the model is given.** The controls still asked about, the forms they are in (card field names, and how many checkboxes), and the view's visible headings (20 at most) and other named controls (40 at most), as quoted data. The question and instructions are code's. The prompt version is `error-prevention-1`. No cassette is recorded: no fixture asks it yet (L9).
- **The mapping.** "does_not_meet" is `suspected_failure`, cited on the first control asked about whose `aria-haspopup` was read as absent. When it couldn't be read on any of them, it is `inconclusive`, with the reason. "meets" gives nothing; "cannot_tell" and a replay miss are `inconclusive`. Evidence strength `dom`: nothing was interacted with.
- **The rule id is `rule.forms.error-prevention` v1**, the name of L9's file `kb/rules/forms/error-prevention/v1.yaml`.
- **The fixture test reads each fixture page's first view.** None of the 35 pages has a button, link or menu item with pay or delete wording, or a `cc-*` field ("close your account" appears only in a paragraph), so none is tagged, and a second read of the page finds it as it was. The fixture suite in CI runs the executor on every view the plans reach; since no check reads the probe yet, no score can move.

## Limits

- **Legal steps with no pay or delete wording are missed.** A "Sign the contract", "I agree, continue" or "Submit application" button gets no floor from the risk guard, so it isn't tagged and isn't judged. Neither is "Update address" or a "Save" that overwrites stored data. Widening this means new patterns in the risk guard, which also changes what the executor refuses to press, or tagging patterns of their own, a card of its own.
- **A confirmation shown after the button is pressed can't be seen.** The press never happens, so a confirm dialog without `aria-haspopup`, a review page the button leads to, or an undo toast after the deletion is invisible to the check. That is why a model "does not meet" is only Suspected, and why the rule (L9) has to say so.
- **The model sees names, not text.** A review step that shows the order only as paragraphs, under a heading that doesn't say "review" or "summary", may be judged as no review.
- **Names can over-tag.** "Remove" on an item in a basket and "Subscribe" to a free newsletter get a floor too. The model is told those commit nothing, so they give nothing, at the cost of a question.
- **A popup isn't checked for what it holds.** `aria-haspopup` clears a control, whether the popup confirms or offers something else.
