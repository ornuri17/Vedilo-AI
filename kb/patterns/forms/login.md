---
id: pattern.forms.login
scope: pattern
appliesTo: [login]
provenance:
  author: engineer
  derivedFrom: [reference planner scenario-to-rule map, fixtures/harness/src/planner.ts]
status: active
version: 1
signals:
  - purpose: current-password
    weight: 0.5
  - fact: has-auth-field
    weight: 0.2
  - fact: has-submit
    weight: 0.2
  - fields: { max: 3 }
    weight: 0.1
  - purpose: new-password
    weight: -0.5
intents:
  - scenario: fill-form
    goal: Fill every field by keyboard
    requires: [has-fields]
    rules:
      - rule.keyboard.operable
      - rule.auth.paste-allowed
  - scenario: valid-submit
    goal: Log in with valid values
    requires: [has-fields]
    rules:
      - rule.status.message-announced
      - rule.focus.order
      - rule.keyboard.operable
  - scenario: next-step
    goal: Fill and submit each next step, such as a one-time code
    requires: [has-fields]
    rules:
      - rule.forms.redundant-entry
      - rule.focus.order
---

# Login

A form that signs in to an existing account: a password or one-time-code field, few other fields, and a control that submits it.

**Signals.** A field that declares `current-password` is the strongest sign. A password or one-time-code field, a submit control and at most three fields add to it. A field that declares `new-password` points to a sign-up instead. A login whose password field declares no token scores below 0.7, so the person is asked rather than told.

**Scenarios.** Validation (empty and malformed submits) comes from `forms/validation.md`, and the initial state, keyboard traversal and dialogs from `views/any-view.md`.

- **Fill.** Every field is reached with Tab and given a value by its purpose; paste is probed on password and one-time-code fields first, since a login that blocks paste stops a password manager.
- **Valid submit.** Fill with valid values and submit. The result should be announced, focus should go somewhere sensible, and the whole flow should work by keyboard. The values are synthetic, so a real login answers with an error; that is still a submit to judge.
- **Next step.** When the submit replaces the fields with a new step, such as a one-time code, that step is filled and submitted in turn. A later step should not ask again for what an earlier one was given.
