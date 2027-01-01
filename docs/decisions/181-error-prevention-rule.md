# Rule for 3.3.4 Error Prevention (Legal, Financial, Data), Suspected, and fixtures fx-59 to fx-61

Date: 2027-01-01 · Status: Agent-decided (tech lead on #76, "Card L9"; engineer, issue #181, the choices marked as the engineer's). Feature L (#76). Protected paths change (rules, criteria list, spec, scope, pattern, fixtures), so Or merges.

**Decision.** The consequence tags and the check of decision #104 now judge pages:

- `kb/rules/forms/error-prevention/v1.yaml` defines `suspected_failure` and `pass` (no `confirmed_failure`), so the rule is capped at Suspected. Its `limitations` say why a person must still check: nothing that pays or deletes is pressed, so a confirmation after the press isn't seen; whether a submission is reversible is the site owner's to say; whether a page is legal or financial is a judgement. They also name what is missed: legal steps with no pay or delete wording, and a Save that overwrites data.
- 3.3.4 joins `PHASE1_CRITERIA` with cap Suspected and `noPass`, and the spec gets its row. The spec's `never: [delete, pay]` is unchanged. The criteria list (v7) names the rule, so the ledger shows 3.3.4 as flagged only, with its person's reason. It was the last of feature L's criteria with no rule, so no criterion reads "needs a person" any more.
- `ERROR_PREVENTION_CHECKS` is in `CHECKS`. Severity `serious`.
- Fixtures fx-59 to fx-61, and two recorded answers for the 3.3.4 question (`record_answers`: 2 calls, plus 3 for the new names' 2.4.6 questions).

## Choices from the card (tech lead)

- The rule id and the check are decision #104's. The cap is #76's.
- Fixtures: a Pay now form with no review (Suspected), a Delete account button with no confirmation (Suspected), and a correct alternative, a review step with a confirmation checkbox (0 findings).

## The engineer's choices

- **The check reports a pass for a view it clears.** Before this card, a control cleared by code (it has `aria-haspopup`, or its form has a checkbox) or by the model ("meets") gave no result. Now each gives a `pass` saying what was seen, for example `button "Pay now" is in a form with a checkbox, which may lead to a confirmation; not pressed, so what it leads to wasn't seen`. 3.3.4 is no-pass, so judge() reports it as not tested, needing a person, with that reason (decision 0054). A person then sees which views were read and why nothing was flagged, instead of silence. This follows #180's timer check. No verdict changes. A card form with no control that submits it still gives nothing: there is no control to judge.
- **The rule is expected in the initial state.** The executor tags a view on the first step that sees each view state, in any flow, so coverage can also come from fill-form or submit flows. The reference planner, discovery and `kb/patterns/views/any-view.md` (v7) list the rule under initial-state, where a page is first read. No plan step is added: the tags come from the step loop itself.
- **audit doesn't offer the rule.** The tags come from the executor's step loop, which audit doesn't run, and tagging there would add a dependency on the executor. The rule is in `NOT_OFFERED` with the reason `consequenceNeedsPlannedRun`, so audit lists it as not tested with why, whatever the call offers.
- **fx-59 is a sign-up, not a checkout page.** Discovery has no checkout pattern, so a payment-only page got a question instead of a plan, and the harness stops on that. fx-59 is fx-01 with card fields and Pay now as its submit, which still classifies as sign-up. Its optional tips checkbox is removed: any checkbox in the form clears Pay now (decision #104), so it would have hidden the defect.
- **The card field is labelled CVC, not Security code.** The 1.3.5 check reads a label saying "security code" as a one-time code, so `autocomplete="cc-csc"` on it was a confirmed 1.3.5 finding, a false positive. That is a bug of its own on main (in the PR's `Debt seen`), not this card's. The fixture avoids it.
- **fx-61, the correct alternative, is listed as seeded.** Pay now gets the pay floor, so every submit flow stops before the press with `blocked_risk_class`, and a correct fixture may list no test failures. fx-61 lists none of its own defects and gives no finding. Its pass entry (fx-61.p1) covers Pay now, and the clearing is by code (the checkbox), so no model question is asked.
- **fx-60 is fx-36 plus one section.** An account settings page is where a Delete account button belongs. The two dialog flows discovery plans for the new button stop with `blocked_risk_class`. Everything of fx-36 runs as before, and fx-60's passes are fx-36's.
- **Self-checks read the markup and press our own buttons.** Each page diffs against its base by exactly its seeded parts. The self-check also presses Pay now and Delete account on our pages, with plain Playwright, to show that the page goes straight to its result with no dialog, `confirm()` or review step. No run of the agent ever presses them.

## Limits

- The limits of decision #104 hold: names only, no legal wording tagged, no confirmation after the press, any checkbox or popup counts.
- A view state is asked about once per run, but each new state asks again (fx-60's tab and submit states ask the same question, which replays from one recorded answer).

**After merging main (#239).** The model-judged rule list moved from the deleted `cassette-coverage.ts` to `MODEL_JUDGED_RULES` in `packages/benchmark/src/metrics.ts`, so `rule.forms.error-prevention` is added there, last, in `CHECKS` order. `bench score` now fails if 3.3.4 misses fx-59 or fx-60, or flags any fixture that seeds no 3.3.4 defect.
