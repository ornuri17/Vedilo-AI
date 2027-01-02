---
id: pattern.forms.signup
scope: pattern
appliesTo: [signup]
provenance:
  author: engineer
  derivedFrom: [reference planner scenario-to-rule map, fixtures/harness/src/planner.ts]
status: active
version: 2
signals:
  - purpose: new-password
    weight: 0.5
  - purpose: email
    weight: 0.2
  - fact: has-submit
    weight: 0.2
  - fields: { min: 2 }
    weight: 0.1
  - purpose: current-password
    weight: -0.5
intents:
  - scenario: fill-form
    goal: Fill every field by keyboard
    requires: [has-fields]
    rules:
      - rule.keyboard.operable
      - rule.auth.paste-allowed
      - rule.context.on-input
  - scenario: valid-submit
    goal: Complete the form with valid values
    requires: [has-fields]
    rules:
      - rule.status.message-announced
      - rule.focus.order
      - rule.keyboard.operable
  - scenario: next-step
    goal: Fill and submit each next step of the form
    requires: [has-fields]
    rules:
      - rule.forms.redundant-entry
      - rule.focus.order
---

# Sign-up

A form that creates an account: it asks for a new password, usually an email, and has a control that submits it.

**Signals.** A field that declares `new-password` is the strongest sign. An email field, a submit control and at least two fields add to it. A field that declares `current-password` points to a login instead. Without the `new-password` token, code can't tell a sign-up from a login (a bare password field says nothing about which), so such a view scores below 0.7 and the person is asked.

**Scenarios.** Validation (empty and malformed submits) comes from `forms/validation.md`, and the initial state, keyboard traversal and dialogs from `views/any-view.md`.

- **Fill.** Every field is reached with Tab and given a value by its purpose; paste is probed on password and one-time-code fields first. Then each select, radio group and checkbox is changed with one key and put back: a change of its value should not move focus, open a page, submit the form or load a new one (3.2.2).
- **Valid submit.** Fill with valid values and submit. The success should be announced, focus should go somewhere sensible, and the whole flow should work by keyboard.
- **Next step.** When the submit replaces the fields with a new step, that step is filled and submitted in turn until the form stops asking. A later step should not ask again for what an earlier one was given.
