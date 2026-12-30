# Text resize and text spacing probes, and their checks for 1.4.4 and 1.4.12

Date: 2026-12-30 · Status: Agent-decided (tech lead on #74, "Card C"; engineer, issue #144, the choices marked as the engineer's). Feature J (#74), card C. Builds on decision 0042 (run states) and shares its put-back check with decision #143. The rule files, the spec rows, the fixtures, the planner's steps and the registration in `CHECKS` are card G, which Or merges.

**Decision.** Two new plan probes, both risk `read`, and two checks over them:

- `text-resize` runs `observeTextResize` in `packages/capture/src/text.ts`. It puts the page in `zoom-200` with `applyState`, checks it got there with `stateReached`, compares the page's text there with the run's own layout, and puts it back.
- `text-spacing` runs `observeTextSpacing`. It does the same in `text-spacing`, the 1.4.12 values (`WCAG_TEXT_SPACING`) set by `textSpacingCss`.
- Both send no input. After the undo they check that the page is back: its layout size, device pixel ratio and window (`notBackProblems`, now shared with the layout probes), and the spacing of every text that is still there. A page that isn't back throws `the <probe> probe couldn't put the page back: ...`, and the executor records `TestFailure environment_error`.
- `packages/judgment/src/checks/text.ts` exports `TEXT_CHECKS`: `rule.text.resize` (1.4.4) and `rule.text.spacing` (1.4.12). They aren't in `CHECKS`, because `judge()` throws for a check whose rule isn't loaded. Every result carries `state`.

## Choices from the plan (tech lead)

- Probe code goes in a new file, built on `applyState` and `stateReached`.
- A state the page doesn't reach is `inconclusive`, never a pass. That covers a page whose own `!important` rules keep their spacing, and a zoom that doesn't take. A failed restore is `environment_error`.
- Evidence is capped at suspected.

## The engineer's choices

- **The same nodes, three reads.** The probe takes the view's text (`StaticText` with text and a box, in document order), resolves each node once, and reads them three times with one read-only call in the page each time: in the run's layout, in the state, and once put back. So text is matched across states by node, not by name. A node the page replaced during the probe (it left the document) can't be compared and is counted in `notCompared`. The view (`after`) is the page as the probe found it. The page's tree in the state is only evidence, `<flow>-<step>-text-resize-zoom-200.json` or `<flow>-<step>-text-spacing-text-spacing.json`, so no model check is fed it and no new model answers are needed.
- **Text that changes on its own.** Text not shown the same way in both run-layout reads (gone, or cut off in one and not the other) is `unsteady` and isn't counted, as for reflow: nothing ties the change to the state. Only whether the text is cut off is compared, not how much: a line box cut off by 30% in the run layout and by 60% in the state isn't reported, since it counts as cut off before the state already. That can miss a failure but never makes one up.
- **The run's own window.** Both states keep the run's window size (`zoom-200` at 1280 by 800 is 200% of the desktop run; a run at another size gets 200% of that). So the only change is the zoom or the spacing. The result's `state` has the name of the state and the window it was measured in.
- **Cut off.** Each line box of a text (from a `Range`) is cut to every box that clips it:
  - an element around it that hides its overflow on an axis (`hidden` or `clip`), up to the first element that scrolls on that axis, since scrolling brings in what is past that one's edge;
  - for an element out of the flow, only from its containing block out, as CSS clips it (an absolute box isn't clipped by a static parent that hides overflow; a fixed one only by a transformed ancestor);
  - the view's edge, on an axis where the page hides its overflow (the root's overflow, or the body's when the root's is visible), and on both axes for text in a box fixed to the view, which no page scroll brings in. A fixed side menu that fits in 800 px and not in 400 is cut off this way. In both cases the edge cuts only on an axis no box around the text scrolls on: a fixed side menu with `overflow-y: auto` is scrolled to its last link, so it is clean (review of #186).

  A text is cut off when at least a quarter of one of its line boxes is hidden (`CLIPPED_SHARE`). A line box is the font's height (17 px for 16 px text), so a box that only hides the descenders (4 px) isn't counted, and one that hides half a line is. `hiddenShare` is the share of the whole text not shown. Only text cut off in the state and not in either run-layout read counts, so an ellipsis, a visually hidden label and a slide parked out of view aren't.
- **Overlap.** Two texts overlap when a line box of each, as cut, shares at least a quarter of the smaller box's area (`OVERLAP_SHARE`). Texts in a box fixed to the view are compared only with each other, since where they sit over the page depends on the scroll. Only pairs that overlap in the state and in neither run-layout read count. Text drawn over a control or an image is not counted, only text over text.
- **Text not shown in the state.** Text shown in the run's layout and not in the state (no box, or not `visible`) is counted in `hidden`, not judged: at 200% a page may move it behind a menu button, and the probe doesn't open one. Content lost at a small width is the reflow check's (decision #143).
- **Verdicts.**
  - Text cut off in the state: one suspected result, naming up to five texts, how much of each is hidden and by what.
  - Texts that overlap in the state: one suspected result, naming up to five pairs.
  - A box or the view hides part of a text, but the probe measures boxes, not what a reader can still read, so nothing is confirmed. The rule can only lower this.
  - A state not reached: inconclusive, with `stateReached`'s reasons.
  - Nothing found, but text not compared, text hidden in the state, or no text at all: inconclusive, saying which. Nothing is passed that wasn't measured.
  - Otherwise a pass for that state, saying how many texts it compared and how many it didn't count because they changed on their own.
- **Waits.** The probe waits 300 ms after each change, for resize listeners and transitions.
- **Limits.**
  - Up to 2,000 texts are measured; the rest count in `notCompared`, so such a page is never passed.
  - Up to 50 items are kept in each list.
  - `clip-path`, `mask` and an element covered by an opaque one aren't read as cutting text off.
  - Text inside a form field (its value or placeholder) isn't a `StaticText` and isn't measured.
  - A page that sets its spacing with `!important` anywhere among the 40 samples `stateReached` reads is not reached, as decision 0042 says.

## The 43 fixtures

The card says 29, but the suite has 43 now (fx-30 to fx-43 came after the card was written). Both probes run over all 43 pages at 1280 by 800, four pages at once. Every page reaches both states and is put back. No page has text cut off, overlapping, hidden or not compared.

No plan uses either probe yet (the planner is card G's), so no fixture result or snapshot changes.
