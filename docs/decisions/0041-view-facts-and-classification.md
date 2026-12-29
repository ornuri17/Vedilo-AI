# 0041 — View facts and classification: how signals add up, the threshold, the margin and when to ask

Date: 2026-12-29 · Status: Agent-decided (engineer, issue #107, PR #113). Feature F (#68), Card 3. Decision 0040 left "how weights add up to a confidence" to this card.

**Decision.** `viewFacts(snapshot)` in `packages/discovery/src/facts.ts` settles the view's facts with the functions the reference planner already uses (`view.ts`, `values.ts`). `classify(facts, patterns)` in `classify.ts` filters the entries, scores each one and returns a classification or a question. No model is called and no page text goes into a question.

## Choices

1. **Confidence is the held weights over the positive weights.** For an entry, add the weights of the signals that hold (negative ones subtract), divide by the sum of its positive weights, and clamp to [0, 1], rounded to three decimals. An entry whose positive signals all hold and whose negative signals don't scores 1. The score doesn't depend on how many entries there are, so adding an entry never changes another entry's confidence.
2. **`CONFIDENCE_THRESHOLD = 0.7` and `CONFIDENCE_MARGIN = 0.1`.** Below 0.7 discovery asks. If the runner-up is within 0.1 of the best (inclusive), discovery asks and names every pattern in that band, even when the runner-up is below the threshold: code can't tell them apart. Both are named constants with boundary tests. Card 5's parity run on the seed entries is where they are first measured; changing them is a change to this file.
3. **The metadata filter.** Only `active` entries are classified. An entry with no positive signal (such as `views/any-view.md`, which every view gets) is never a classification. A caller may limit the entries to kinds of view (`appliesTo`), for when the person has named one.
4. **A view with no form fields is always a question** (reason `not-a-form`), whatever its other signals score. v1 classifies sign-up and form views only (#68 scope), and acceptance asks that a non-form view never gets a guessed classification. The rule is in code, not in the entries, so a new entry can't break it. Widget views (H, #70) will lift it in their own card.
5. **A field's purposes are its declared autocomplete token and its inferred purpose,** each counted only when it is a WCAG 2.2 section 7 purpose. So `new-password` comes only from autocomplete, and a bare `type=password` field gives `has-auth-field` but no purpose: code can't tell a new password from a current one without the token.
6. **`has-role-exposed-candidate` counts only candidates whose target resolves uniquely,** the same filter the reference planner applies before it plans a pointer flow, so the fact means "there is one to plan on". `has-dialog-opener` is `dialogOpeners` as it is: with no form, the last button is the view's submit control and isn't counted.
7. **Questions name pattern ids and scores only,** never an accessible name or other page text (CLAUDE.md, page content is data).
