# Reflow and orientation probes, and their checks for 1.4.10 and 1.3.4

Date: 2026-12-30 · Status: Agent-decided (tech lead on #74, "Card B"; engineer, issue #143, the choices marked as the engineer's). Feature J (#74), card B. Builds on decision 0042 (run states). The rule files, the spec rows, the fixtures, the planner's steps and the registration in `CHECKS` are card F, which Or merges.

**Decision.** Two new plan probes, both risk `read`, and two checks over them:

- `reflow` runs `observeReflow` in `packages/capture/src/layout.ts`. It reads the page at the run's size, puts it in `small-320` with `applyState`, checks it got there with `stateReached`, reads it there, and puts it back.
- `orientation` runs `observeOrientation`. It does the same in `portrait`, or in `desktop-1280` when the run is already in portrait (taller than it is wide).
- Both send no input. After the undo they check that the page is back at its size. A page that isn't back throws `the <probe> probe couldn't put the page back: ...`, and the executor records `TestFailure environment_error`.
- `packages/judgment/src/checks/layout.ts` exports `SCREEN_CHECKS`: `rule.layout.reflow` (1.4.10) and `rule.layout.orientation` (1.3.4). They are not in `CHECKS`, because `judge()` throws for a check whose rule isn't loaded. Every result carries `state`, the state the probe compared.

## Choices from the plan (tech lead)

- Probe code goes in a new file, built on `applyState` and `stateReached`.
- A state the page can't enter is `inconclusive`, never a pass. A failed restore is `environment_error`.
- Probe observations feed no model check (next section).

## The engineer's choices

- **What the observation holds.** As with the widget probes (decision 0059), the observation's view (`after`) is the page as the probe found it, at the run's size. The page in the other state is only evidence: `<flow>-<step>-reflow-small-320.json` or `<flow>-<step>-orientation-portrait.json`. So no check that reads the view, and no model check, is fed the 320 or portrait page. The view asks the same questions as the run's own view, so it needs no new model answers.
- **What counts as content.** Text (`StaticText` with text), controls (capture's interactive roles) and named images. A heading or a paragraph is counted by its text, so a lost heading is named as its `StaticText`.
- **Overflow.** One read-only call in the page, as the colour facts make (decision #94). For each piece of content, the probe takes its box (a text node's through a `Range`) and clips it to every ancestor that clips sideways (`overflow-x` other than `visible`). Then it is one of three kinds:
  - `region`: past the edge of a box that scrolls sideways and has more to scroll;
  - `page`: past the page's end edge (right in a left-to-right page), with the page scrolling sideways;
  - `clipped`: past that edge where the page hides its sideways overflow (`overflow-x: hidden` or `clip` on the root, or on the body when the root's is visible), so it can't be scrolled to;
  - `fixed`: past the view's edge in a box fixed to the view (`position: fixed` on it or around it) that starts inside the view, so no scroll brings its end in. A cookie bar that doesn't fit at 320 is one. It is measured against the view, since scrolling doesn't move it.

  Content a box clips away entirely isn't counted. Only the page's end side counts, because pages park content they hide past the start (`left: -9999px`), and that side can't be scrolled to.
- **Content parked outside the view** (reviewer, round 1). A closed off-canvas drawer (`position: fixed; right: 0; transform: translateX(100%)`) is past the view's edge, but it isn't content that didn't reflow. It is `offscreen`, not overflow, when it sits in a box that is fixed, absolute or moved by a transform and that is wholly past the view's end edge, and the page doesn't scroll to it: the box is fixed, or the root or body clips. Content past the edge of a page that neither scrolls nor clips sideways is `offscreen` too, since only something out of the flow gets there. `offscreen` content counts as not shown, in both the run's layout and the other state. So a drawer moved off screen at 320 is lost content, as the same drawer with `display: none` is, and with a new Menu button it is inconclusive in both cases. The reflow result counts it in `offscreen`, and a pass says so. A drawer that is absolute and makes the page scroll sideways is still `page` overflow: the page does scroll onto it.
- **The regions allowed to scroll.** 1.4.10's exception is content that needs two dimensions. Content counts as inside one when it is in, or is, a `table`, `img`, `svg`, `canvas`, `video`, `audio`, `iframe`, `object`, `embed`, `map`, `picture` or `math` element, or has the role `table`, `grid`, `treegrid`, `toolbar`, `application`, `img`, `image` or `math`. Such content is only counted, in `allowedOverflow`, and is never a failure. So a table in its own scrolling box reads clean, and so does a wide table that makes the whole page scroll.
- **A slide parked past the edge.** Content `clipped` (or `fixed`) at 320 that was the same in the run's layout too (same role and name) isn't counted, because 320 didn't hide it. This is the exclusion that keeps a carousel's hidden slides out.
- **Lost content.** This means text, controls and images shown in the run's layout (in the tree, with a box of some size not wholly before the page's start), matched by role and name, with repeats counted, and not shown in the other state.
  - The page is read at the run's size twice, before and after the probe. Content that isn't in both reads (a timer, a rotating banner) doesn't count, because nothing ties its going to the state.
  - The keys are the view's, with only the outermost kept: a lost link is named, not also its text.
  - `addedControls` are the controls shown in the other state and not in the run's layout, by the same matching.
- **Turning.** For orientation, the probe also reads the largest turn a `transform` or `rotate` gives the root, the body or a child of the body, folded to 0 to 90 degrees, in both orientations.
- **Waits.** The probe waits 300 ms after each change of size before reading, for resize and media query listeners. Both probes together take about 2.7 s on a small page.
- **Verdicts.**
  - Reflow:
    - Text past the page's edge with the page scrolling sideways is confirmed. It is measured on the page's own boxes, outside every allowed region.
    - Only controls or preformatted text (`pre`, `code`) past the edge is suspected, since code or a layout that is a diagram may need two dimensions.
    - `region` content is suspected. A person decides whether a box that scrolls is content that needs it.
    - `clipped` and `fixed` content can't be scrolled to. Like lost content, it is suspected with no new control and inconclusive when a new control appeared, which may reveal it.
    - Lost content with no new control is suspected: the probe can't tell lost information from redundant content. With a new control it is inconclusive, because the probe doesn't open a menu with `read` risk.
    - Each condition found gives its own result, and a pass comes only when none is found. A page wider than the view with no content past its edge is a pass that says so: it scrolls sideways onto empty space only.
  - Orientation:
    - A quarter turn (90 degrees, to within 10) in the other orientation only is confirmed: the page shows its own orientation on a screen in the other.
    - Lost content is suspected or inconclusive, as for reflow.
  - A state not reached is inconclusive for both, with `stateReached`'s reasons.
- **Severity and caps are card F's.** The rule files set the cap and severity. The checks emit `confirmed_failure`, `suspected_failure`, `inconclusive` and `pass`, and a rule can only lower that.
- **Limits.**
  - The page sees portrait through its size and media queries only. `screen.orientation` and `window.orientation` still say landscape, and the Screen Orientation API's `lock()` is not tested.
  - Text truncated inside a box that hides its overflow (an ellipsis) isn't counted.
  - The probe opens no menu, so what a new control reveals isn't known.
  - Up to 50 items are kept in each list.
  - `small-320` is 320 by 568, so it is portrait too. A page that hides its content in portrait also shows it as lost at 320.
- **A test can replace `applyState`.** The probe takes it as an option (`LayoutOptions.apply`). That is how the tests make a state the page doesn't reach and an undo that doesn't put the size back. No other caller passes one.

## The 35 fixtures

The card says 29, but the suite has 35: fx-30 to fx-32 (decision #145), and fx-33 to fx-35 (#171, the 320 px app bar and the frame pages). Both probes run over all 35 pages at 1280 by 800, four pages at once.

- Every page reaches `small-320` and `portrait`, and is put back at its size.
- No page has content past an edge, lost content, a new control or a turn.

No plan uses either probe yet (the planner is card F's), so no fixture result or snapshot changes.
