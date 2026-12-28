# 0033 — The reading-order check ignores controls in another landmark than the text

Date: 2026-12-28 · Status: Agent-decided (engineer, issue #80, feature #26)

**Decision.** In `packages/judgment/src/checks/reading.ts`, the controls that a field's label, hint or error is "read after" are now only the field's own control, wherever it is, and controls in the same landmark as the text. A control in another landmark no longer counts. Before, every control read before the text counted, so a sidebar read before `main` whose last link sits lower on screen than a hint gave a false suspected failure. That is what failed #79's page tests on CI's fonts. The rule (`rule.reading.meaningful-sequence` v1) already passes departures that don't change meaning, "such as self-contained content in another landmark". The code now does what the rule says, and the rule is unchanged.

## Choices

- **The landmark is the outermost one, as in `rule.focus.order`.** `landmarkOf` moved from `focus.ts` to `util.ts` and is shared, not copied. A `nav` inside `main` therefore counts as `main`, so a control there still counts for text in `main`. That is the stricter reading: nested content is less clearly self-contained.
- **Outside every landmark is one region.** Text and controls that are both outside every landmark compare with each other, as before. A page with no landmarks is judged exactly as it was. A control in a landmark doesn't count for text outside every landmark, and the other way round: the landmark is self-contained content apart from that text.
- **The field's own control always counts.** A hint moved into an `aside` that is read after its field but shown above it is still suspected. The landmark exception covers other content, not the field the text belongs to.
- **Controls are filtered before the position check.** A control in another landmark with no recorded position no longer makes the text `inconclusive`, because it isn't compared any more.
- **`landmarkOf` returns undefined for a key missing from the snapshot**, instead of throwing. The reading check already allows a stream item without a node (it falls back to the item's own bounds). `rule.focus.order` only passes keys that are in the snapshot, so nothing changes there.

## Checked

- New tests in `packages/judgment/test/reading-auth-status.browser.test.ts`: a sidebar taller than `main` passes; a hint read after the submit button in its own landmark, beside a sidebar, is still suspected and names that button; a hint in an `aside`, read after its own field and shown above it, is still suspected. On the old check, the first fails, and the second fails because it named a sidebar link instead of the button.
- Full fixture suite at 1280x800 and 1440x900, scored against `benchmarks/m4/scorecard.json`: 0 regressions, and the per-criterion rows are identical to the baseline (1.3.2: fx-10 found at both viewports).
- #79's branch merged in locally, not pushed: `packages/adjudication/test/page.browser.test.ts` fails CI's 3 tests with every font forced to Unifont through fontconfig, without this change. With it, 13/13 pass under Unifont, IPAGothic and the system fonts.
