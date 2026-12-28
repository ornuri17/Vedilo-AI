# 0019 — Fixtures fx-27 to fx-29 for the two model rules

Date: 2026-12-28 · Status: Agent-decided (engineer, issue #40, PR #44, milestone 4 card 6; technical plan in #12)

**Decision.** Three new fixtures measure the 2.4.6 pass (`rule.labels.descriptive` v1, decision 0013) and the 3.3.3 pass (`rule.forms.error-suggestion` v1, decision 0012) on more than one page each. All three are fx-01 with small changes. They were written from the rule text before the agent ran on them, and they are added to the lock without changing a locked fixture (decision 0007, log entry of 2026-12-28).

## Choices

- **fx-28's repeated name is on two Help links, not on two buttons.** The card asked for identical buttons that do the same thing, the rule's own accepted implementation. Neither kind of button can measure it on the generic harness:
  - Two submit buttons with one name are an ambiguous submit target, so the harness stops with `ambiguous_target`, which is fx-17's test failure. A `correct` fixture can't list a test failure (`validate`).
  - For two non-submit buttons, capture records no action, so the model can only answer `cannot_tell`. That is inconclusive and measures nothing.

  Two links to the same fragment (`#help`, in the header and the footer) are the other example the 2.4.6 prompt gives for `meets`. Capture records a fragment target, so the model can compare them. `capUncomparable` only caps links whose target was not recorded.
- **fx-28 rewords its errors.** fx-01's errors already pass 3.3.3, and replay would reuse fx-01's cassette for the same question, so a copy would measure nothing new. fx-28's errors say what to enter in different words (an example address, the missing @ and domain, the length and the number). The new question gets its own cassette.
- **fx-29's password needs only 8 characters.** The card's password error is "Use at least 8 characters". fx-01 also requires a number, so that error would have left a requirement out, and a model could fairly call it `does_not_meet`. That would be a false positive the fixture invited. fx-29 drops the number from the check and from the hint, so the error is the whole correction. Its self-check submits an 8-character password with no number and requires success.
- **fx-27's vague names are the label of the full name field ("Field 1") and the terms button ("Click here").** These are the rule's own two examples. The field keeps `autocomplete="name"`, so the generated values don't change. Its label no longer shows its purpose, so 1.3.5 doesn't apply to it. Its error text ("Enter your full name.") is fx-01's, so 3.3.3 still passes there.
- **One defect per fixture, element scope.** fx-27.d1 lists both elements (one finding matches it, others are additional instances, decision 0004). fx-29.d1 lists only Work email, and fx-29.p1 lists Full name and Password as passes, so a finding on them is reported as contradicting an expected pass.
- **The pinned counts in `packages/benchmark/test/` and the synthetic results move with the suite** (29 fixtures, 7 correct, 24 seeded defects). This follows the commits that added fx-24 to fx-26. The results are regenerated with `packages/benchmark/test/data/generate.ts`, not edited.

## Checked

- `npm run bench -- validate` passes, and the lock changes only by the six new files.
- `npm run test:fixtures` passes, and the new self-checks run at 1280×800 and 1440×900.
- `npm run fixtures:run` at both viewports, in replay: 28 distinct model questions, the same keys at both viewports. 7 of them are new and have no cassette yet. Scored with `npm run bench -- score`: 0 false positives, every earlier defect detected at both viewports, and 0 unexpected test failures.
- The cassettes are not recorded here: the sandbox's `claude` is not logged in. They are recorded on the owner's machine with `judge:record`, and the PR waits for them.
