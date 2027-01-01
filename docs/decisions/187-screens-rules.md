# Rules for 1.4.10 Reflow and 1.3.4 Orientation, the layout steps in every plan, and fixtures fx-62 to fx-65

Date: 2027-01-01 · Status: Agent-decided (tech lead on #74, "Card F"; engineer, issue #187, the choices marked as the engineer's). Feature J (#74). Protected paths change (rules, criteria list, spec, scope, pattern, fixtures), so Or merges.

**Decision.** The reflow and orientation probes and checks of decision #143 now judge pages:

- Two rules in `kb/rules/layout/`, both version 1: `reflow` (1.4.10) and `orientation` (1.3.4). Each defines `confirmed_failure`, `suspected_failure` and `pass`, with `notThisRule`, `inconclusiveWhen` and `limitations`, and `minEvidenceStrength: browser_interaction`.
- 1.4.10 and 1.3.4 join `PHASE1_CRITERIA`, capped at Confirmed, and not no-pass: both are `vediloCan: settle` in the criteria list (v8), which now names their rules. The spec gets both rows and the two probe steps in its run protocol, and "reflow" is no longer in its "Out of phase 1" sentence.
- `SCREEN_CHECKS` are in `CHECKS`.
- Every initial-state flow ends with `s6`, `reflow`, and `s7`, `orientation`, in the reference planner, in discovery and in `kb/patterns/views/any-view.md` (v8).
- In `audit`, both rules need `layout`, a need no probe option offers, so they read not tested with the reason: the window would have to be resized to 320 px or turned to portrait.
- Fixtures fx-62 to fx-65.

## Choices from the card (tech lead)

- **The rule ids are decision #143's.**
- **Cap Confirmed for both.** Layout is measured on the page's own boxes in a real browser at the state's size. It isn't inferred from the tree. The checks already give only suspected where a person must decide: controls or code past the edge, a box that scrolls sideways that isn't a table, image, map or toolbar, content that can't be scrolled to, and content lost at 320 or in the other orientation. A rule file may lower a cap, never raise it. These rules keep the checks' verdicts, so confirmed is kept for two cases:
  - text past the page's edge with the page scrolling sideways, outside the allowed regions;
  - a page that turns itself a quarter turn in the other orientation only.
- **The four fixtures**: content lost at 320 px, a fixed-width row that scrolls sideways, a page locked to landscape, and one correct alternative (a responsive page with a data table that scrolls in its own region).

## The engineer's choices

- **The steps are `s6` and `s7`, after `clock-advance`.** The card says after `browse-walk`, and at the end is after it too. Adding them last keeps every existing step id, as the clock step did (decision #180). The probes send no input and put the page back at its size, or the flow ends in `environment_error`, so nothing after them needs a fresh page. On fx-01 at 1280 the two steps take about 3 s. A fixture page took 22.6 s with both, four pages at once.
- **Severity `serious` for both.** Content that needs sideways scrolling at 320 px, or is gone there, makes a page hard or impossible to read at 400% zoom. A page locked to one orientation can't be used by someone whose device is mounted the other way.
- **The essential exception of 1.3.4 is a limitation, not a lower cap.** A piano app or a bank cheque may need one orientation, and a person decides that. A sign-up flow never does. 2.2.1's essential exception is handled the same way (decision #180).
- **audit reports both as not tested.** The probes resize the team's window and put it back. `audit(page)` works on the page at the size the team's test set, and adding an opt-in probe option is outside this card. The new need `layout` has the reason "needs the reflow and orientation probes, which resize the window to 320 px wide or turn it to portrait …". It is like `recording` for 2.3.1, so a probe option can offer it later without a new path. `result.ts` needed no change, because not-tested entries already carry their reason.
- **Fixture bases.** Each is fx-01 with one rule added at the end of its styles and, except fx-64, one block added after the lead:
  - fx-62 adds a paragraph, Every plan includes unlimited projects, shared calendars and 10 GB of file storage for each person., that `@media (max-width: 600px)` hides with `display: none`. No control shows it at 320. Suspected: whether the paragraph says something needed, or said elsewhere, is a person's.
  - fx-63 adds a list of three steps in a grid of three 136 px columns with 12 px gaps, 432 px wide. That is the form's column at 1280 and 1440, so nothing changes there or in portrait at 800. At 320 the page is 456 px wide and the third step, Plan your first project, is 97 px past the edge. Confirmed.
  - fx-64 adds only `@media (orientation: portrait) and (min-width: 480px)`, which turns the body a quarter turn to the left (-90 degrees), from the view's bottom-left corner, with its width and height swapped. It covers portrait at 800 by 1280 and leaves 320 by 568 alone. It first turned to the right from the top-right corner. Then the turned body's content past its 800 px height went past the page's left edge, out of reach, and whether any did depended on the font. The page is 827 px tall here, and on CI's fonts four pieces were lost (as here at 18 px). Turned to the left, that content goes to the page's right, where the page scrolls, so only the turn is seeded at any font size. fx-64 was changed before any baseline recorded it, and the lock was made again from main's, so it only gains entries. small-320 is portrait too (decision #143), so without the 480 px floor the reflow probe would also see the turned page at 320. The fixture would then seed two defects where it means one. Confirmed.
  - fx-65 adds a table, What each plan includes, with column and row headers, a min-width of 400 px, in a `div` with role region, the name Plan comparison, `tabindex="0"` and `overflow-x: auto`. It is the named, focusable scroll region that lets a keyboard user scroll it. It adds one Tab stop before the form and no heading or control name, so the 2.4.6 pass asks fx-01's questions and needs no new recorded answer. It expects passes for 1.4.10 and 1.3.4.
- **Page scope for every entry.** The reflow results name a text node (`StaticText`), and which text is first past the edge follows the layout. No fixture has matched a `StaticText` element so far. The orientation turn names no element at all. Page scope with `initial-state` scores each defect once. Later findings for the same criterion count as additional instances (decision 0004), as for 2.2.1's fixtures.
- **Self-checks** use plain Playwright, with `setViewportSize` and the page's own styles and boxes, at 1280 by 800, 1440 by 900, 800 by 1280 and 320 by 568. They use neither capture's layout probe nor the checks. Each page diffs against fx-01 by exactly its seeded styles and block. fx-62's paragraph is shown at the three large sizes and `display: none` at 320, with the same visible controls. fx-63's steps span 432 px at every size, and only at 320 does the page scroll sideways (with `overflow-x` visible on the root and body), the third step past the edge. fx-64's body is turned -90 degrees and fills the 800 by 1280 view, its content at 24 px text stays right of the page's start with the page scrolling to it, and it isn't turned at the other three sizes. fx-65's region scrolls sideways only at 320 while the page doesn't, it isn't turned in portrait, and Tab reaches the region, then Full name.

## Results on the new fixtures (desktop-1280, here)

| Fixture | 1.4.10 | 1.3.4 |
| --- | --- | --- |
| fx-62 | Suspected: 1 piece of content shown at 1280 by 800 is gone at 320, no new control | Pass |
| fx-63 | Confirmed: the page is 456 px wide in a 320 px view; Plan your first project by 97 px | Pass |
| fx-64 | Pass | Confirmed: in portrait (800 by 1280) the page turns itself 90 degrees |
| fx-65 | Pass | Pass |

Every other result on the four pages is fx-01's. Both probes run over all 65 fixture pages at 1280 by 800 and 1440 by 900, reach each state and put each page back, and only fx-62 to fx-64 give a result other than clean (`layout.browser.test.ts`). In the small-320 state only fx-63 does. None of the 61 older fixtures fails either rule at these sizes, once the probes count what the review of PR 273 asked (below), so decision 0007 has nothing to log.

## After review (PR 273, round 1): what the probes count (engineer)

Switching the checks on made three kinds of wrong finding reach reports, all from code merged in #143. This PR fixes them in the probe, because each was a measurement that didn't say what the rule says, not a verdict set too high.

- **Orientation compares at the same width too.** Going from 1280 by 800 to portrait also goes from 1280 to 800 wide, and a small-320 run was compared with desktop-1280, four times wider. Content a page shows or hides by width (a sidebar below 1024 px, fx-33's app bar below 600 px) then read as lost in the other orientation: fx-33 gave a new Suspected 1.3.4 at small-320. The probe now also reads the page at the other orientation's width in the run's orientation and shape (`sameWidthView`: 800 by 500 next to 800 by 1280 for a 1280 by 800 or 1440 by 900 run, 1280 by 2272 next to 1280 by 800 for a 320 by 568 run). The two differ in orientation only. Content counts as lost only when that view shows it, a control as new only when that view lacks it, and the turn in the run's orientation is the larger of the run's layout and that view. Content shown or hidden by height alone can still differ between the two, which the rule lists as a limitation. It costs one more resize, about 0.6 s a page. The alternative, lowering lost content to inconclusive in the rule, would have kept the wrong readings and only hidden them.
- **Only an element that carries the page turns the page.** The turn was read from the root, the body or any child of the body. A 40 px arrow or a side tab turned a quarter turn read as the page turning itself, Confirmed. Now a child of the body counts only when it holds more than half of the content measured (the text, controls and named images the probe measures), as a wrapper around the whole page does. The root and the body always count. Both `transform` and `rotate` are read, as before.
- **Content that isn't painted is not past the edge.** A tooltip kept at `opacity: 0` for its fade, past the edge at 320, read as text that doesn't reflow, Confirmed. Content at opacity 0, or flattened by a transform or `scale` of 0, itself or in a box around it, is no longer measured. A page that scrolls sideways onto it alone reads as one that scrolls onto empty space, which the rule accepts.
- **The fixture sweep runs at each size.** `layout.browser.test.ts` now runs both probes over every fixture page at 1280 by 800, 1440 by 900 and 320 by 568 and pins each result. At small-320 only fx-63 reads other than clean: a run there is at 320 and in portrait already, so fx-62's paragraph is hidden in the run's own layout and fx-64 doesn't turn, and fx-33 is clean.

## Limits

- Only the view as loaded is measured. Errors, dialogs and next steps aren't put at 320 or in portrait.
- The probes open no menu or drawer, so content behind a new control at 320 reads inconclusive.
- Orientation is seen through the size and media queries only. `screen.orientation` still says landscape, and `lock()` isn't tested (decision #143).
- audit(page) doesn't run the probes in v1.
