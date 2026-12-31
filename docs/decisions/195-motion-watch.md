# The motion-watch probe, and a check for 2.2.2 Pause, Stop, Hide

Date: 2026-12-31 · Status: Agent-decided (tech lead on #70, "Technical plan (wave 2 detection code)", card 5; engineer, issue #195, the choices marked as the engineer's). Feature H (#70), wave 2, code only. No rule, fixture, spec row, `scope.ts`, `checks/index.ts`, `audit` need, opt-in name or model call: those come with the rule card, which Or merges and which sets the final cap (Suspected at most).

**Decision.** Ally couldn't tell whether something on a page moves or updates by itself. The `motion-watch` plan probe (decision #190 named it and left it throwing) now watches the view for 5.5 s with no input, and one check reads it and the media facts:

- `MotionWatchProbe` (`packages/shared/src/motion-facts.ts`) holds:
  - the animations on the document's timeline that were running at the start and were infinite or had more than 5 s left, at most 50: their kind (CSS animation, CSS transition, Web Animation), name, pseudo-element, animated properties, whether they still ran at the end, whether their target is shown, and their tree key;
  - the `<marquee>` elements, at most 10: shown, and whether their text still moved in the watch's last second;
  - the regions whose text changed by itself, at most 10: the nearest tree node around the changed text that kept its key, in how many half-second intervals it changed, and at most 3 of its texts, scrubbed and cut;
  - for each, its section and how many controls are shown there;
  - how many of each were past the limits.
- `watchMotion` and `observeMotion` (`packages/capture/src/motion.ts`). The plan probe keeps the result as the step's evidence (`<flow>-<step>-motion.json`) with the tree at the end.
- `packages/judgment/src/checks/motion.ts` exports `pauseStopHide` (`rule.motion.pause-stop-hide`, version 1) and `MOTION_CHECKS`, not in `CHECKS` (decision #93's reason).

## Choices from the card (tech lead)

- At the start: `document.getAnimations()` (running and infinite, or ending more than 5 s later), the marquees and the tree. A wait of 5.5 s. Then the same read again, and the tree's text changes.
- Moving or self-updating content that starts by itself, still runs after 5 s and has no control in its section is suspected. With a control in its section it is inconclusive: whether the control pauses it can't be told.
- The check also reads the media facts: a video that plays and loops by itself with no controls.
- The check isn't in `CHECKS` or `checks/index.ts`. Its tests define the rule.

## The engineer's choices

- **The tree is read every 0.5 s, not only at the two ends.** Two reads can't tell a carousel from a page that finished loading: both show one change. With twelve reads, text that changed in two or more intervals is content that updates (suspected). Text that changed once is inconclusive: it may be a rotation slower than 2.75 s, or a page that finished loading. A tree read takes 13 to 40 ms on the fixtures, so the window stays 5.5 s.
- **Text is put on the nearest node that kept its key.** A text node's key comes from its text (decision 0004), so changed text shows as one node removed and one added. The region is the nearest node around it that is in both reads.
- **A marquee is measured by where its text is drawn.** Chromium moves a marquee inside its own closed shadow tree, and `document.getAnimations()` doesn't list it (checked with Playwright 1.63's Chromium). A `Range` over its content gives the drawn box, read at each tick, and creating a Range doesn't touch the document. It is moving when that box moved in the last second of the watch. A marquee with `scrollamount="0"` is read as not moving (tested). One whose finite `loop` ended, or that a script stopped, should read the same way, since its box stops moving, but no test covers those two.
- **The animations are held, not marked.** The start read hands them back in a CDP object group, and the end read is called on them. Nothing is set on the page, and the group is released at the end. "Still running" means `playState` is running and `currentTime` moved on. Scroll-driven animations are left out: they move only when the user scrolls.
- **"Shown"** means a box with an area inside the page's scrollable area and not `visibility: hidden`. Animations on content that isn't shown give nothing.
- **The section is read from the tree**, for animations, marquees and text alike. It is the nearest node that is a sectioning element (`figure`, `section`, `article`, `aside`, `nav`, `main`, `header`, `footer`, `details`, `dialog`), or one with a landmark, region, article, figure or dialog role. When there is none, it is the page. Shown links, buttons, checkboxes, switches, radios, tabs and menu items in that section are counted, including those inside the moving content: a carousel's own pause button is one. A video keeps the media facts' own section and nearby links and buttons (decision #172).
- **prefers-reduced-motion.** The probe runs with the browser's default, `no-preference`. Motion declared only under `prefers-reduced-motion: reduce` never runs, so it is clean. Motion that stops only under `reduce` is still reported: 2.2.2 asks for a way to pause it that every user has, and the media query is a technique for 2.3.3.
- **Only a watch in the `initial-state` scenario can suspect.** In a later scenario the flow acted before the watch, so the motion may have been started by the user, and what would be suspected is inconclusive. A video from the media facts is judged in any scenario: its `autoplay` attribute shows that it started by itself.
- **Videos.** The check looks for a `<video>` with `autoplay` and `loop`, without `controls`, playing when the facts were read (not paused or ended), with a source. It may be muted or not: a video with sound also moves. One with no picture is left out. One whose picture is unknown is inconclusive.
- **No pass.** The watch doesn't see canvas drawing, SVG (SMIL) animation, animated images, motion in frames, or motion driven by `requestAnimationFrame` that doesn't change text. So "nothing seen" gives no result, never a pass.
- **Results read the same on every run.** Measured times, counts and texts vary with the page's timers. They stay in the probe's evidence, and the result's text uses fixed words ("a watch of more than 5 s", "in two or more half-second intervals").
- **One result per moving thing.** Several animations on one element (and pseudo-element) count as one. Each page is judged once, on the first watch of its URL.
- **The executor test.** Card 0's `motion-watch` test in `packages/executor/test/wave2-probes.browser.test.ts` expected the error of a probe that wasn't built yet. Now it checks that the flow completes with one `motion-watch` observation. The dispatch comment in `run.ts` says what the probe does, and no other line there changed.

## Checked

- **Pages built in the tests.** Each of these is reported with the real 5.5 s watch: an infinite CSS animation, a marquee, a carousel's text changing every second, and a muted looping video with no controls. A 2 s animation, a hover-started one and one only under `reduce` are clean. A carousel and an animation with a Pause button in their section are inconclusive. The probe tests also cover a paused animation, a Web Animation, a pseudo-element, a hidden target, a pause by script mid-watch, the cap of 50, a marquee that doesn't scroll, a single change, and scrubbing.
- **The probe sends no input and changes nothing.** No key, press, click, wheel, touch or focus event reaches the page. Its HTML, its globals, its focus and its animations' play state are as before. The `mousemove` and `pointermove` events that Chromium sends by itself when content moves under the pointer are left out, as in decision 0048.
- **Every fixture.** All 43 fixtures, read only: the check gives no result on any of them, and each page's HTML is unchanged.
- **Added time.** The probe takes 5.55 s on fx-01 and 5.59 s on fx-36, the largest fixture (median of 3). No plan uses the probe yet, so the fixture runs and their results are unchanged. The rule card adds it to plans, and then each watched view costs that much.
