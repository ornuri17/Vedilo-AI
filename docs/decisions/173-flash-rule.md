# The 2.3.1 rule, its fixtures and the flash step in every plan

Date: 2026-12-30 · Status: Agent-decided (engineer, issue #173, feature L #76 card L6). Builds on decisions #102 (the flash measure, its probe and check) and 0054 (no-pass criteria). Protected: it adds a rule, a spec row, a pattern version and fixtures, so Or merges it.

**Decision.** 2.3.1 Three Flashes or Below Threshold is the 18th phase 1 criterion, capped at **Confirmed**, and the first no-pass one: its `PHASE1_CRITERIA` row sets `noPass`, so a clean recording reads `not_tested` with the window it recorded, never `pass`. `rule.flash.three-flashes` v1 is the rule the `threeFlashes` check already cites, and `FLASH_CHECKS` is in `CHECKS`. Every plan's `initial-state` flow gets a third step, the `flash-record` probe, after `hover-content`. fx-44 to fx-48 seed and clear it.

## Why Confirmed, and only on a clear breach

The measure reads Chromium's own rendering, so a breach is a fact of the screen, not a judgement: `minEvidenceStrength: browser_interaction`. A lost or late frame can only lose a change or lengthen the span a second has to hold, never add a flash (see "A count allows for the frames' timing" below), so a counted breach stands. The rule defines `confirmed_failure` only for flashes that also flash together (the mean of the flashing parts flashes too). When parts flash over the threshold but out of step, as scrolling text does, the rule says inconclusive: a flash may hide in the motion, and a person has to watch. It defines no `suspected_failure`. A clean result is the rule's `pass` line, which judge() reports as `not_tested` with `needs_person` (decision 0054), because a recording covers only what was played.

## The engineer's choices

- **The rule's lines are the check's conditions and the thresholds of #102, nothing more.** The thresholds are WCAG 2.2's, written out in `requiredEvidence`: a general flash is a pair of opposing changes of at least 0.1 in relative luminance with the darker state below 0.80, a red flash a pair where one state is saturated red (R/(R+G+B) ≥ 0.8 on linear values) and the two are more than 0.2 apart in u′v′, more than three in one second, over more than 25% of a 341 by 256 CSS px field. The limitations are the measure's known limits from #102: dropped or late frames undercount, close to three a second and for slow content most, the 640 px frame and cell means average away fine patterns, a pattern reversal keeps the mean flat, and only the view as loaded is seen, for at most 10 s.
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
- **Frames are measured after the recording, not while it runs** (review of PR #199). Measuring each frame in the decoder page beside the screencast took the CPU the screencast needs: with both desktop sizes running side by side, as CI runs them, it fell to 8 to 17 frames a second, and fx-47 was once missed. Now the probe only keeps the frames while it records, one copy of each distinct picture (keyed by a SHA-1 of its bytes), and measures them once it has stopped. A flash switches between a few pictures, so fx-45 to fx-48 cost two decodes each, and a smooth fade such as fx-44 one per frame, at about 5 ms each. The cost is memory: up to 600 pictures of a page that changes on every frame are held for a few seconds.
- **A count allows for the frames' timing** (`timed` in `flash-math.ts`). Under load the browser draws some frames late. In a run with a core kept busy, fx-46 (exactly 3 a second) measured four flashes in one second and was confirmed, a false positive: the screen drew one state late and the next on time, so eight changes that take 1.17 s were stamped within 0.85 s. So, where a cell's frames repeat a state (frames were coming without changes, so a gap is the browser falling behind), a change starts at the last frame before it, and the largest gap between frames is added to a second's span before it counts. A lost or late frame can then only lower a count, never raise it, which is what "a counted breach stands" above needs. Where no state repeats, frames came only on changes, and nothing changes from #102. Over the recordings below, the 3-a-second page needed at least 1.068 s for eight changes with the slack, and the 4-a-second page at most 0.933 s. The hardest of them are a unit test (`packages/capture/test/data/flash-timings.json`). A variant that subtracted the recording's usual frame interval from the slack let one fx-46 run back under 1 s (0.994), so it was dropped.

## Checking the thresholds

**Against IRIS's published test videos.** IRIS (Electronic Arts' open-source flash and pattern checker) publishes its test videos and the per-frame log it expects for each one (`test/Iris.Tests/data/` in `electronicarts/IRIS`, at commit 6b901de). They came through the GitHub API, a host Ally already uses. This was a one-off check: no video and no new dependency is in the repo. Each mp4 played once, muted, filling a 1024 by 768 view (the size WCAG's field assumes), with `recordFlashes` started as it played. In IRIS's logs, `FlashLuminanceFailedFrame` is 0 pass, 1 pass with warning, 2 extended failure and 3 flash failure. The older logs (`flashStripes`, `Hypno Spiral Small`, `gradRed2`) have one `FlashFailedFrames` column instead.

| Video | IRIS's expected log | Ally's probe | Rule's verdict |
| --- | --- | --- | --- |
| `blackToWhite` (1.2 s) | no log published | 15 general a second, together over 100% | Confirmed |
| `pixel_track` (2 s) | no log published | 15 general a second, together over 68% | Confirmed |
| `flashStripes` (1.4 s) | 25 transitions in a second, `FlashFailedFrames` 2 in 29 of 36 frames: a flash failure | 13 general a second per cell, 12 together over 63% | Confirmed |
| `3Hz_6s` | 6 frames at 3, flash failure (7 transitions in a second) | 3 general a second | not tested (window recorded) |
| `2Hz_6s` | extended failure (2) in 36 frames, no flash failure | 2 general a second | not tested |
| `2Hz_5s` | pass with warning, at most 5 transitions in a second | 1 general a second | not tested |
| `extendedFLONG`, `intermitentEF` | pass, at most 3 transitions in a second | 1 general a second | not tested |
| `gray` | pass | 0 | not tested |
| `GradualRedIncrease`, `gradRed2` | pass, at most 2 and 1 red transitions | 0 red | not tested |
| `Hypno Spiral Small` (first 10 s of 30.8) | pattern failure in 725 of 918 frames, up to 18 transitions in a second, `FlashFailedFrames` 1 or 2 | 6 general a second over 100% of a field, none together | Inconclusive |

IRIS's repo has no video that it fails for red flashes, so the red threshold was checked only against videos it passes, and against fx-47 and the self-check below.

The disagreements, against WCAG 2.2's definitions:

- **`3Hz_6s`: IRIS fails it, Ally doesn't.** At 25 frames a second, the video's changes are 3 frames apart, with one gap of 2, so 7 changes fall within 25 frames (frames 20 to 44). IRIS fails more than 6 transitions in a second. WCAG counts a flash as a *pair* of opposing changes, and 7 changes are 3 pairs and one change left over, so "no more than three flashes in any one second period" holds. Ally counts pairs, so it reads 3. This is the boundary case the reviewer pointed to, and Ally follows WCAG's wording.
- **`2Hz_6s`: IRIS's extended failure.** IRIS also fails flashing of 4 to 6 transitions a second that goes on for 4 s within 5 s, a rule from broadcast guidelines (Ofcom, ITU-R BT.1702). WCAG 2.3.1 has no such rule, so Ally reads 2 a second, under the threshold.
- **`2Hz_5s`: Ally counts 1 where the video has 2.5.** The video has 5 frames a second, and its first second is black, so its frames repeat a state, and the slack above takes each 200 ms frame interval as possible lateness. The count can only go down that way, and both are under three. Content whose own frames come that slowly is undercounted close to the threshold, which the rule's limitations now say.
- **`Hypno Spiral Small`: IRIS fails it, Ally says inconclusive.** A turning spiral is a pattern in motion. Each cell gets lighter and darker more than three times a second, but out of step with the next, so the field's mean doesn't flash. That is the rule's inconclusive line: a flash may hide in the motion, and a person has to watch. Harmful patterns are outside WCAG 2.3.1.
- **`flashStripes`: 12 or 13 against IRIS's 25 transitions.** That is about the same thing: 25 transitions are 12 pairs.

**Against WCAG's definitions, on the fixtures.** Each threshold was also checked two independent ways on pages built at and around it:

- **The self-check** (`fixtures/selfcheck/fixtures.test.ts`) reads each page's own animation with plain Playwright (`getAnimations()`, its keyframes, timing and box) and applies WCAG 2.2's definitions in test code of its own, not capture's `flash-math.ts`: relative luminance, the 0.1 and 0.80 limits, saturated red, the u′v′ distance, the flashes a second and the area against a 341 by 256 px field.
- **The probe** (`recordFlashes`) measured each page at 1280×800 and 1440×900:

| Fixture | Page | Probe at 1280 and 1440 | Rule's verdict |
| --- | --- | --- | --- |
| fx-44 | slow fade, 2 s each way | 0 flashes a second | not tested (window recorded) |
| fx-45 | black and white, 5 a second, whole field | 4 or 5 general, together over 100% | Confirmed |
| fx-46 | black and white, 3 a second, whole field | 3 general | not tested (window recorded) |
| fx-47 | red and grey, 4 a second, whole field | 0 general; 4 red, together over 100% | Confirmed |
| fx-48 | black and white, 6 a second, 100 by 75 px | 6 general over 9.8% of a field | not tested (window recorded) |

An IRIS or PEAT run on the five fixture pages themselves, by hand, is still open. It needs IRIS built (a C++ toolchain, OpenCV and FFmpeg, decision #102) or the pages recorded to video first.

## What the harness measured

CI's setup, on a 4-core machine: `npm run fixtures:run -- --only fx-01,fx-44,...,fx-48` at desktop-1280 and desktop-1440 side by side, four pages at a time each, so up to eight recordings ran at once. That was five times, two of them with one core kept busy by a loop. Every one of the ten state-runs gave the expected verdict on all five pages. fx-45 and fx-47 confirmed 2.3.1 (fx-45 counting 4 or 5, fx-47 4). fx-44, fx-46 and fx-48 read `not_tested` with the window recorded ("recorded the view for 10.0 s (… frames): at most 3 general and 0 red flashes in any one second"), with no other failure finding and no test failure. The screencast sent 439 to 600 frames in 10 s, against 104 to 167 before frames were measured after recording, and no page took over 41 s. fx-01's recording stopped after 1.0 s ("nothing on screen changed").

Harder than CI: eight recordings of one page at once with two cores kept busy, at 120 to 185 frames in 10 s. With the slack, 47 fx-46 recordings counted 3, 48 fx-47 recordings (at three loads) 4 red, and 8 fx-45 recordings 4. Without it, 7 of those fx-46 recordings counted 4.
