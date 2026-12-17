# 0008 — Inline errors announced by an error message in the same update pass 4.1.3

Date: 2026-12-17 · Status: accepted (chosen by Or in review of PR #5)

**Decision.** `rule.status.message-announced` v2 adds one pass line to v1: a message passes when it is error text for a field the update left in an error state, and another message in the same update changed inside a live region that existed before the update. The typical case is a `role=alert` that counts the errors ("There are 2 problems") beside inline errors at their fields. Under v1 this was inconclusive (decision 0006, reading 3, "decision 1" of the PR B plan), because v1 doesn't say whether such an update is one message or several.

How the check applies it:

- **Error text for a field in error** means the text is attributed to a field that `erroredFields` reports (aria-invalid, or restyled and invalid by its own constraints), by position or wording (`attributedField`, the same attribution 3.3.1 uses), or is held in that field's description or error message.
- **A live region that existed before the update** is one whose root the step did not add. A live region added with its message stays inconclusive, as in v1.
- Text beside an announced message that isn't error text for a field in error, such as a "draft saved" note, stays inconclusive.

**Why.** W3C's Understanding document for 4.1.3 gives, as an example of a status message, text added after a failed submit that reads "5 errors on page", announced by the screen reader. Its sufficient techniques for a "warning on the existence of an error" are ARIA19 (role=alert or live regions to identify errors) combined with the error-description techniques (G83, G84, G85, G177, G194), which describe the individual errors. So the status message 4.1.3 asks for is the announcement that errors exist. Whether each inline error is tied to its field and describes the error is judged by `rule.forms.error-associated` (1.3.1) and `rule.forms.error-described-in-text` (3.3.1), which v2 names in `notThisRule`.

Source: [Understanding SC 4.1.3 Status Messages](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html), its "Examples of status messages" ("5 errors on page") and its "Sufficient Techniques", Situation B (ARIA19 in combination with G83, G84, G85, G177 or G194). Fetched from www.w3.org on 2026-12-17 by the session that reviewed this decision. The session that wrote it could reach only the [W3C editors' draft](https://w3c.github.io/wcag/understanding/status-messages.html), whose passages are identical.

**Rule text.** In review, v2's third suspected line was reworded as the exact negation of its third pass line, so no message can satisfy both. As first written, it excused only text "covered by an announced error message", while the pass line and the check accept any message that changed in a pre-existing live region (see Limitation). The check's behaviour is unchanged.

**Limitation.** v2 doesn't check what the announced message says, only that it changed in a pre-existing live region during an update that left fields in error. An unrelated announcement in the same update would let the inline errors pass. This is recorded in the rule's `limitations`, so every finding carries it. Phase 2's NVDA evidence can confirm what was announced.

**Results.** Both viewports were rerun and scored with PR #5's scorecard as baseline: 0 regressions, all measurable targets pass. 4.1.3 inconclusive goes from 78 of 132 entries (59.1%) to 2 (1.5%), the two fx-23 new-view entries. The suite goes from 82 of 1,320 (6.2%) to 6 (0.5%). fx-08's seeded 4.1.3 defect is still detected in both runs, and no correct fixture gained a finding.
