---
id: pattern.forms.validation
scope: pattern
appliesTo: [form]
provenance:
  author: engineer
  derivedFrom: [reference planner scenario-to-rule map, fixtures/harness/src/planner.ts]
status: active
version: 1
signals: []
intents:
  - scenario: empty-submit
    goal: Submit the form with every field empty
    requires: [has-fields]
    rules:
      - rule.forms.error-described-in-text
      - rule.forms.error-associated
      - rule.forms.error-suggestion
      - rule.status.message-announced
      - rule.focus.order
  - scenario: invalid-submit
    goal: Submit the form with malformed values
    requires: [has-fields]
    rules:
      - rule.forms.error-described-in-text
      - rule.forms.error-associated
      - rule.forms.error-suggestion
      - rule.status.message-announced
      - rule.focus.order
---

# Form validation

How a form reports what is wrong, whatever kind of form it is. It has no signals, so it is never a classification: it joins the plan of every view, and its intents apply when the view has fields. Sign-up and login forms get it the same way.

- **Empty submit.** Submit with every field empty. The errors should be described in text, tied to their fields, say how to correct the input, be announced, and leave focus somewhere sensible.
- **Malformed submit.** Fill every field with a value of the wrong format for its purpose (an email without a domain, a short password), then submit. Same rules.

Submits are planned whenever the view has fields, even with no submit control: the executor then reports that the form can't be submitted (a test failure, not a finding).
