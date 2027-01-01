# Rules for 1.4.3, 1.4.11 and 2.5.8: contrast and target size, and their fixtures

Date: 2027-01-01 · Status: Agent-decided (tech lead on #70, "Card 8"; engineer, issue #202, the choices marked as the engineer's). Feature H (#70), wave 1. Protected paths change (rules, criteria list, spec, scope, pattern, fixtures), so Or merges.

**Decision.** The contrast checks of decision #94 and the target-size check of decision #95 now judge pages:

- Three rules, all version 1: `kb/rules/contrast/text-minimum` (`rule.contrast.text-minimum`, 1.4.3), `kb/rules/contrast/non-text` (`rule.contrast.non-text`, 1.4.11) and `kb/rules/targets/minimum-size` (`rule.targets.minimum-size`, 2.5.8). Each has `requiredEvidence`, `acceptedImplementations`, `notThisRule`, `inconclusiveWhen`, `limitations` and `minEvidenceStrength: dom`. `contrast` and `targets` are new rule areas.
- The three criteria join `PHASE1_CRITERIA` and the spec's WCAG scope, with the caps below, and the spec's "Out of phase 1" sentence no longer names contrast. The criteria list (v11) names their rules, all `vediloCan: settle`. The spec's run protocol says what the `view-facts` step reads for them.
- `CONTRAST_CHECKS` and `TARGET_CHECKS` are in `CHECKS`.
- `view-facts` (step `s4` of every initial-state flow) already read the colour and control facts, so no step is added. The three rules join the initial-state expectations in the reference planner, in discovery and in `kb/patterns/views/any-view.md` (v11). `s4`'s intent is now "Read the view's facts: its title, language, media, links, colours and controls".
- In `audit`, all three need only `view`: `audit()` adds the view facts to every view it records.
- Severity: `serious` for 1.4.3 (text a low-vision reader can't read), `moderate` for 1.4.11 and 2.5.8 (the field or the target is still there to find, with effort).
- Fixtures fx-78 to fx-82.

## Caps (a rule may lower the card's cap, never raise it)

| Criterion | Card proposed | Cap | Why |
| --- | --- | --- | --- |
| 1.4.3 Contrast (Minimum) | Confirmed, over a known background only | **Confirmed**, over a background computed styles show | The colour and the background are both read from the page's computed styles, composited over the ancestors. Text over an image, a gradient, a filter, a shadow or another element that paints there is one inconclusive per page, never a pass or a failure. |
| 1.4.11 Non-text Contrast | Suspected | **Suspected** | A wrapper, a pseudo-element or an image next to a field can draw its boundary, and the probe doesn't read those. |
| 2.5.8 Target Size (Minimum) | Confirmed, exceptions `inconclusive` | **Suspected** (engineer's choice, lower than proposed) | The merged check emits at most `suspected_failure` (decision #95): an equivalent control with another name, or a hit area widened by a wrapper or a parent's padding, isn't seen. A confirmed cap the check never reaches would make the spec and the ledger claim more than Vedilo does, and raising the check to confirmed is a change to #95's judgment that the card doesn't ask for. The exceptions the check can name (essential, equivalent by name, a pseudo-element or label that takes clicks) are `inconclusive`, as the card asks. So the ledger shows 2.5.8 as settled with "Strongest verdict: suspected", like 1.4.11, not as a plain settled row. |

## The engineer's choices

- **The rule ids are the checks' ids** (decisions #94 and #95): `rule.contrast.text-minimum`, `rule.contrast.non-text` and `rule.targets.minimum-size`, in `contrast/text-minimum`, `contrast/non-text` and `targets/minimum-size`, not the card's `contrast/text` and `targets/size` paths. A rule's path must match its id, and renaming a check is a change to the merged check code.
- **One result per rule and page for what can't be measured.** The checks already fold every text or control they can't settle into one inconclusive per page, with the count and the reason (decisions #94 and #95), so the rules say so and add nothing.
- **Fixture bases.** Each page is fx-01 plus one change (fx-80 for fx-82), and the self-check takes the change out and gets fx-01 (fx-80) back byte for byte. The self-checks read computed colours and element boxes with plain Playwright and compute WCAG 2.2's ratio in the test, not with capture's facts or the checks:
  - fx-78: the password hint's colour `#9a9a9a`, 2.81:1 on the form's white, 14 px at weight 400 (1.4.3, confirmed). The finding names the hint's StaticText node, which is what the check keys a text by.
  - fx-79: `--line` is `#c4c9d2`, so the three text fields' 1 px border is 1.66:1 on white, with a white fill (1.4.11, suspected, one per field). Only the fields use `--line`; the checkbox keeps the browser's look, which gets no verdict.
  - fx-80: in the footer after the links, a flex row with Was this page helpful? and two icon buttons, `Helpful` and `Not helpful` (`aria-label`, an `aria-hidden` SVG), 16 by 16 px with a 3.62:1 border, 4 px apart, so their centres are 20 px apart and their 24 px circles overlap (2.5.8, suspected, one per button). Pressing either writes Thanks for telling us. into a status paragraph, so the buttons do something and the status is announced. The buttons are flex items, so they aren't in a sentence, and their border passes 1.4.11, so the page seeds nothing else.
  - fx-81 (correct, second PR): the heading, 28 px bold and so large text, in `#8d8d8d` on the page's `#f4f6fa`, 3.07:1: just over 3:1 and under 4.5:1.
  - fx-82 (correct, second PR): fx-80 with a 12 px gap, so the centres are 28 px apart, and after the row the sentence Questions about your account? Read the help pages or write to us., whose link 2.5.8 exempts.
- **Recorded answers.** fx-80 and fx-82 add names the 2.4.6 model pass is asked about. Their two answers were recorded with `record_answers`, every question `meets`. fx-78, fx-79 and fx-81 ask fx-01's questions.
- **Two PRs.** The merger reads at most 300,000 characters of diff. The first PR holds the rules, the code and the three seeded pages, one failing page for each criterion, which `validate` needs. The second, based on the first, holds the two correct pages.

## The frozen fixtures

Before the rules landed, both contrast checks and the target check ran over every page (`contrast.browser.test.ts` and `control-checks.browser.test.ts`). None failed on any frozen page. The default terms checkbox is drawn by the browser and gets no 1.4.11 verdict, and Chromium's default placeholder grey is 4.6:1 on white. Three pages give an inconclusive, as the view really can't show their colours: fx-13 for 1.4.3 (a fixed cookie banner covers the text under it), fx-16 for 1.4.11 (picture tiles identified by an icon only) and fx-77 for both (the browser's own player paints over a background image). The target check passes every frozen page with no inconclusive. So no frozen fixture fails a new rule (decision 0007), and the only new failing verdicts are on the new pages.
