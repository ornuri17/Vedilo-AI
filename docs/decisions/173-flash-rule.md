# The 2.3.1 rule, its fixtures and the flash step in every plan

Date: 2026-12-30 · Status: Agent-decided (engineer, issue #173, feature L #76 card L6). Builds on decisions #102 (the flash measure, its probe and check) and 0054 (no-pass criteria). Protected: it adds a rule, a spec row, a pattern version and fixtures, so Or merges it.

**Decision.** 2.3.1 Three Flashes or Below Threshold is the 18th phase 1 criterion, capped at **Confirmed**, and the first no-pass one: its `PHASE1_CRITERIA` row sets `noPass`, so a clean recording reads `not_tested` with the window it recorded, never `pass`. `rule.flash.three-flashes` v1 is the rule the `threeFlashes` check already cites, and `FLASH_CHECKS` is in `CHECKS`. Every plan's `initial-state` flow gets a third step, the `flash-record` probe, after `hover-content`. fx-44 to fx-48 seed and clear it.

## Why Confirmed, and only on a clear breach

The measure reads Chromium's own rendering, so a breach is a fact of the screen, not a judgement: `minEvidenceStrength: browser_interaction`. A dropped frame can only lose a change, never add one, so a counted breach stands. The rule defines `confirmed_failure` only for flashes that also flash together (the mean of the flashing parts flashes too). When parts flash over the threshold but out of step, as scrolling text does, the rule says inconclusive: a flash may hide in the motion, and a person has to watch. It defines no `suspected_failure`. A clean result is the rule's `pass` line, which judge() reports as `not_tested` with `needs_person` (decision 0054), because a recording covers only what was played.

## The engineer's choices

- **The rule's lines are the check's conditions and the thresholds of #102, nothing more.** The thresholds are WCAG 2.2's, written out in `requiredEvidence`: a general flash is a pair of opposing changes of at least 0.1 in relative luminance with the darker state below 0.80, a red flash a pair where one state is saturated red (R/(R+G+B) ≥ 0.8 on linear values) and the two are more than 0.2 apart in u′v′, more than three in one second, over more than 25% of a 341 by 256 CSS px field. The limitations are the measure's known limits from #102: dropped frames undercount, the 640 px frame and cell means average away fine patterns, a pattern reversal keeps the mean flat, and only the view as loaded is seen, for at most 10 s.
- **Severity critical.** A flash over the threshold can cause a seizure. That is the most serious harm of any rule here, beyond a keyboard trap, which is also critical.
- **The flash step is the third step of `initial-state`, after `hover-content`.** The step ids `s1` and `s2` stay as they were, so no old result's evidence names move. The hover probe puts the page back (its own check), so the recording sees the view as loaded. On a still view the probe stops after 1 s: on fx-01 it took 1.0 s at both sizes. On a page that moves it records 10 s and then measures the frames: about 30 s a page on this machine, which only fx-44 to fx-48 pay.
- **The reference planner, discovery and `views/any-view.md` (version 4) plan it alike**, as `kb/patterns/README.md` requires, though the card named only the planner. `kb/patterns` is protected, which this PR already is.
- **Needs in audit: a new need, `recording`, which audit never meets.** `audit(page)` doesn't run the flash-record probe (decision #102), and adding a probe option is outside this card, so the rule reads not tested there, with that reason. `NOT_OFFERED` would also do it, but the card named `needs.ts`, and a need keeps the reason next to the others.
- **The fixtures are fx-01 plus a panel, not a full-view flash.** The card asked for "a full-view black/white flash". The threshold is about the area of a 341 by 256 px field, not the view, and a flash behind the whole page would put the form's text on black half the time: a contrast defect (1.4.3) for a later rule to find in a frozen fixture, and screenshots of focused controls taken mid-flash. So the flash is a 360 by 280 px panel, more than a whole field, in the space left of the form, covering no text or control at 1280 and 1440 (the self-check checks it). The probe measures it as flashing together over 100% of a field, the same as a full view.
- **Every page has a Pause animation button.** Content that moves or blinks for more than 5 s with no way to pause it fails 2.2.2. Without the button, the three correct pages would hold a 2.2.2 defect for that criterion's rule to find later, in fixtures that can't be edited. 2.3.1 has no pause exception, so the button doesn't clear fx-45 or fx-47. It is the header's first Tab stop (`aria-pressed`), before fx-01's nine, so the tab order and reading order stay in DOM order.
- **The animation is CSS, one keyframe per change over 1 s.** `steps(1, end)` switches at once, so the self-check counts changes straight from `getKeyframes()` and gets exactly 5, 3, 4 and 6 flashes a second. A shorter cycle (333.333 ms for three a second) would come out at 3.000003 in the arithmetic.
- **The red page flashes between #ff0000 and #7f7f7f.** The two have the same relative luminance (0.2126 and 0.2122), so the flashes are red ones and not general ones, and fx-47 tests the red path alone, as #102's browser test did.
- **fx-44, the slow fade, is the base.** fx-45 to fx-48 change only the panel's animation, and fx-48 its size (100 by 75 px, 7,500 px², a third of the 21,824 px² threshold). Diffing a variant against fx-44 shows the change.
- **One new model answer.** The 2.4.6 pass asks about the new button name on these pages. All five pages share every name and heading, so they ask the same questions, recorded with `record_answers`. The 3.3.3 errors are fx-01's.
- **Tests pinned to the suite's size move with it**: 48 fixtures (14 correct), 37 seeded defects, 25 rule versions, 18 criteria, and the criteria ledger at 17 settled, 1 flagged only, 7 needing a person. The synthetic results files are regenerated, not edited.

## Checking the thresholds

Neither IRIS nor a published test pattern was run. IRIS needs a C++ toolchain, OpenCV and FFmpeg, none of which is in the image (decision #102), and fetching a published pattern file would mean a new network host. Instead, each threshold was checked two independent ways on pages built at and around it:

- **The self-check** (`fixtures/selfcheck/fixtures.test.ts`) reads each page's own animation with plain Playwright (`getAnimations()`, its keyframes, timing and box) and applies WCAG 2.2's definitions in test code of its own, not capture's `flash-math.ts`: relative luminance, the 0.1 and 0.80 limits, saturated red, the u′v′ distance, the flashes a second and the area against a 341 by 256 px field.
- **The probe** (`recordFlashes`) measured each page at 1280×800 and 1440×900:

| Fixture | Page | Probe at 1280 and 1440 | Rule's verdict |
| --- | --- | --- | --- |
| fx-44 | slow fade, 2 s each way | 0 flashes a second | not tested (window recorded) |
| fx-45 | black and white, 5 a second, whole field | 5 general, together over 100% | Confirmed |
| fx-46 | black and white, 3 a second, whole field | 3 general | not tested (window recorded) |
| fx-47 | red and grey, 4 a second, whole field | 0 general; 4 red, together over 100% | Confirmed |
| fx-48 | black and white, 6 a second, 100 by 75 px | 6 general over 9.8% of a field | not tested (window recorded) |

An IRIS or PEAT run on these five pages, by hand, is still open, and the card's acceptance names it as the alternative.

## What the harness measured

`npm run fixtures:run -- --only fx-01,fx-44,...,fx-48`, four pages at a time as CI runs them: twice at 1280×800 and four times at 1440×900. Every run gave the expected verdict on all five pages: fx-45 and fx-47 confirmed 2.3.1, and fx-44, fx-46 and fx-48 read `not_tested` with the window recorded ("recorded the view for 10.0 s (… frames): at most 3 general and 0 red flashes in any one second"), with no other failure finding and no test failure. fx-01's recording stopped after 1.0 s ("nothing on screen changed").

**The margin is the frame rate.** Alone, the screencast sends about 60 frames a second. With four pages recording at once it sent about 20 a second at 1280 and 10 to 14 at 1440, so fx-45 counted 4 or 5 of its 5 flashes and fx-47 4 of its 4. A dropped frame only loses a change, and the count is the best second of ten, so a miss needs a state lost in every second. It never happened in six runs, but it is the first thing to look at if fx-45 or fx-47 is ever missed in CI.
