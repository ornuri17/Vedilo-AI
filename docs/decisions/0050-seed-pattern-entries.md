# 0050 — Seed pattern entries: what each one carries, its signals, and the parity test

Date: 2026-12-29 · Status: Agent-decided (engineer, issue #123). Feature F (#68), Card 5. Builds on decisions 0040 (entry format), 0049 (classification) and 0045 (plan builder). `kb/patterns/` is protected, so Or merges.

**Decision.** Four entries hold the reference planner's scenario-to-rule map: `views/any-view.md`, `forms/validation.md`, `forms/signup.md` and `forms/login.md`. `packages/discovery/test/parity.browser.test.ts` checks on every fixture at 1280×800 and 1440×900 that discovery with these entries classifies the view with no question and plans what `planFor` plans.

## Choices

1. **Each scenario is named by exactly one entry on a given view.** any-view has initial state, keyboard traversal and dialogs. Validation has the empty and malformed submits. Sign-up and login each have fill, valid submit and next step. Nothing is shared, so no expectation is deduplicated away, and each entry's rule lists are the reference planner's lists in its order.
2. **`forms/validation.md` has no signals, so every form gets it.** It is how a form reports errors, not a kind of view. This follows the brief's example plan, where the error expectations come from `pattern.forms.validation` next to `pattern.forms.signup.empty-submit`. Its intents require `has-fields`, so they apply to sign-up, login and any later form entry without being copied into each one. The cost: a form that is neither a sign-up nor a login (a contact form) still gets a question, since no entry classifies it. That is a later card's entry.
3. **The initial-state rules stay together in any-view,** the form ones (labels, instructions, input purpose) included, as in the reference planner. They find nothing to judge on a view with no fields.
4. **`requires` mirrors when the reference planner plans.** Fill and submits need `has-fields` only, not `has-submit`: with fields and no control the planner still plans the submits, and the executor reports `target_not_found`. Dialogs need `has-dialog-opener`. Initial state and keyboard traversal need nothing.
5. **Signals.** Sign-up: `new-password` 0.5, `email` 0.2, `has-submit` 0.2, at least 2 fields 0.1, `current-password` -0.5. Login: `current-password` 0.5, `has-auth-field` 0.2, `has-submit` 0.2, at most 3 fields 0.1, `new-password` -0.5. Every fixture declares `new-password`, so each scores 1 for sign-up and 0 for login. A password field that declares no token scores 0.5 for both, which is a question: code can't tell the two apart, so it doesn't guess.
6. **The test checks more than the measure.** Besides the multiset of (flow id, scenario, step action, target, rule id, version, wcag), it checks that the classification is sign-up (every fixture is one) and that the rest of the plan (risks, budgets, preconditions, step intents, order) equals the reference planner's. Flow goals are left out: the builder gives the pointer flows the initial-state intent's goal, which is not the reference planner's. Two inline pages check the login signals, which no fixture exercises.
7. **No `validity`.** The parity run shows the entries match the reference planner, not that they were measured on known-good and known-bad cases, so `validity`, `evidence` and `lastValidated` stay absent.

## Measured

On all 29 fixtures at both viewports: 29 of 29 classified with no question (all as `pattern.forms.signup`, confidence 1), 29 of 29 with the same plan rows. This is parity on the seeded fixtures, not a measure on real pages.
