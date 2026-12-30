---
id: pattern.views.any-view
scope: pattern
appliesTo: [any]
provenance:
  author: engineer
  derivedFrom: [reference planner scenario-to-rule map, fixtures/harness/src/planner.ts]
status: active
version: 2
signals: []
intents:
  - scenario: initial-state
    goal: Read the view as loaded
    requires: []
    rules:
      - rule.forms.label-present
      - rule.controls.accessible-name
      - rule.controls.role-exposed
      - rule.reading.meaningful-sequence
      - rule.forms.instructions-reachable
      - rule.forms.input-purpose
      - rule.labels.descriptive
      - rule.hover.content-on-hover
  - scenario: keyboard-traversal
    goal: Move through the view with Tab and Shift+Tab
    requires: []
    rules:
      - rule.keyboard.operable
      - rule.focus.order
      - rule.focus.visible
      - rule.focus.not-obscured
  - scenario: open-dialog
    goal: Open a dialog and try to leave it by keyboard
    requires: [has-dialog-opener]
    rules:
      - rule.keyboard.no-trap
      - rule.focus.order
---

# Any view

The flows every view gets, whatever it is classified as. It has no signals, so it is never a classification; its intents join the matched entry's.

- **Initial state.** The view as loaded, read in order, then the pointer moved onto its elements and Tab through it, testing content that appears on hover or focus. Each element presented as a control without a control's role (a pointer cursor or a click listener on a `div`) also gets a flow of its own: it is activated with the pointer on a fresh page, and what changes is recorded. Those flows carry the same rules. The rules about labels, instructions and input purpose find nothing to judge on a view with no fields.
- **Keyboard traversal.** Tab through every focusable element until focus cycles, then back with Shift+Tab: focus order, a visible focus indicator and focus that isn't hidden behind sticky content.
- **Dialogs.** Each button other than the submit control that resolves to one element is activated by keyboard on a fresh page. If a dialog opens, the trap probe tries to leave it. Planned only when the view has such a button.
