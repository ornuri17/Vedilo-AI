# 0054 — Widget probes and checks: tab lists, menu buttons, comboboxes, dialogs and ARIA tables

Date: 2026-12-29 · Status: Agent-decided (tech lead on #70, "Card 1"; engineer, issue #92, the choices marked as the engineer's). Feature H (#70), card 1. The rule files, the fixtures, the registration in `CHECKS`, the planner's flows and the `NEEDS` entries are card 6, which Or merges.

**Decision.** Two new plan probes, and four checks over them and the tree:

- `widget-keys` (risk `read`) runs `observeWidgetKeys` in `packages/capture/src/widgets.ts`. It reaches each tab list, listbox, ARIA combobox and menu button with Tab, presses only navigation keys in it, then puts the page back and checks that it is back. A page that isn't back throws, and the executor records `TestFailure environment_error`. Each widget becomes one `widget-keys` probe result.
- `dialog-focus` runs `observeDialogFocus` in `packages/capture/src/dialog.ts`. From the step's target it opens a dialog by keyboard (Tab onto the opener, then Enter), records whether focus is inside it, presses Escape, and records whether the dialog closed and focus is back on the opener. It returns null, and the step is skipped, when no dialog opened.
- `packages/judgment/src/checks/widgets.ts` exports `WIDGET_CHECKS`: `rule.keyboard.widget-keys` (2.1.1), `rule.focus.dialog` (2.4.3), `rule.controls.state-exposed` (4.1.2) and `rule.tables.structure` (1.3.1). They are not in `CHECKS`, because `judge()` throws for a check whose rule isn't loaded.
- `audit(page, { probes: ["widgets"] })` runs `widget-keys` on request, with its own `Need` (`widgets`) and reason. No `NEEDS` entry yet.

## Choices from the plan (tech lead)

- Probe code goes in new files, not in `capture/src/probes.ts`.
- The probe never activates a menu item or an option, and never types.
- 2.1.1 means "not reachable by keyboard", not "doesn't follow the APG pattern". A tab list whose tabs are all in the Tab order passes even if its arrows do nothing.
- Probe observations feed no model check.

## The engineer's choices

- **Which widgets.** The probe looks at visible, enabled widgets in the top document, in document order, at most 10:
  - tab lists that hold tabs;
  - listboxes that hold options, except a native `select` and a listbox that a combobox controls or contains (that one is the combobox's popup);
  - comboboxes with an explicit `role="combobox"`. A native `select` and an `<input list>` are left out: the browser makes them keyboard-operable;
  - buttons whose `aria-haspopup` is `true` or `menu`.

  `aria-haspopup` and `aria-selected` are read from the element. The snapshot isn't changed, so no existing snapshot moves.
- **Tab reach.** The probe walks the page with Tab once all the way round, for at most 60 presses, from wherever focus is when it starts: an executor step or an audit often starts mid-page. Focus leaving the page is the way from the last stop back to the first, so a walk that started mid-page passes through it once. The walk ends when Tab comes back to where it started or to a stop it already took, or leaves the page a second time (a walk from the document ends the first time). `tabComplete` says whether the walk finished. A tab or option it didn't reach is only a failure when the walk finished; past the cap it is inconclusive. An opener counts as reached when Tab reached it or anything inside it (the textbox of an ARIA 1.1 combobox).
- **Keys.**
  - Tab lists press ArrowRight and ArrowDown (horizontal and vertical); listboxes press ArrowDown and ArrowRight. Each key is pressed until nothing moves, at most once per item plus once more. Then Home, End and ArrowUp.
  - A combobox opens with Alt+ArrowDown, then ArrowDown if that did nothing.
  - A menu button opens with Enter, then ArrowDown if that did nothing. Enter is skipped when it would follow a link or submit a form. Then the same navigation keys, and one Escape.
  - Enter and Space are never pressed on an item. The probe waits 150 ms after each key.
- **What counts as reached by a key.** An item that a key moved focus onto, that the focused element's `aria-activedescendant` came to point at, or that became `aria-selected`. The item that was already focused when Tab entered doesn't count. `restyled` lists the items whose look (class, inline style, colours, outline, weight) a key changed. That is how a highlight moves without being exposed.
  - For 2.1.1, a restyled item counts as reached: the keyboard does reach it.
  - For 4.1.2, restyled items with no exposed current item are a failure.
- **Putting the page back.**
  - A tab list or listbox whose selection moved goes back with Home, then the arrow that moved it, until the old item is selected again (arrows with automatic activation move the selection).
  - A popup is closed with a single Escape. A second Escape could close a dialog the widget sits in.
  - Focus goes back by Tab, and the scroll position is restored.
  - Then seven things are checked: focus, scroll, viewport, every field's value (by digest), each widget's selection, each opener's expanded state, and that no popup item the probe opened still shows.

  Any one failing throws `the widget-keys probe couldn't put the page back: ...`. A combobox whose arrows write the option into its input changes the field's value, and so ends in `environment_error`: the probe can't type the value back with `read` risk.
- **`dialog-focus` is a targeted step with `submit` risk**, like the trap probe. Its open step is Enter on the opener, and Enter can submit. `activatesTarget` in `shared/src/plan.ts` now lists the probes that activate their target (`pointer-activation`, `trap`, `dialog-focus`). It is used by `actionRiskFloor`, plan validation and the executor, which each had their own copy of that condition before.
  - Only Escape is tried to close the dialog. A dialog Escape doesn't close stays open, and `focusReturned` is `null`.
  - A dialog that isn't modal (no `aria-modal` and not opened with `showModal()`) is recorded with `modal: false`, and the check calls it inconclusive. Whether focus must move into a non-modal dialog depends on its design.
  - Audit doesn't run `dialog-focus`. It would have to press buttons on the team's page to find openers.
- **What the observations hold.** As with the hover probe (0041), each observation's view (`after`) is the page as the probe found it, with no `before` and no diff. Opened popups and dialogs are kept only as evidence: `<flow>-<step>-widget-keys-<n>.json`, `<flow>-<step>-dialog-open.json` and `<flow>-<step>-dialog-closed.json`. So no check that reads the view, and no model check, is fed what the probe opened.
- **Verdicts.**
  - The three probe checks emit at most `suspected_failure`: the probe presses the common keys only, and a widget may answer others (PageDown, typing).
  - A combobox whose arrows reach none of its options is inconclusive, because typing may reach them.
  - An opener that opened nothing is inconclusive.
  - A modal Escape doesn't close is inconclusive about focus returning, but focus outside the modal is still suspected.
  - `rule.tables.structure` reads the tree alone and confirms. It covers ARIA tables and grids (an explicit `role` of `table`, `grid` or `treegrid`): a row whose child is anything other than a `cell`, `gridcell`, `columnheader` or `rowheader` holds content outside any cell. Chromium shows the text of an unroled `div` straight under the row, which is what the check sees. Each table is judged once per run, its nested tables on their own. A table with no rows is inconclusive. A native table is left to the browser, which always gives its rows cell roles.
- **The 29 fixtures.** At the default waits, the `widget-keys` probe runs over all 29 pages with no failure, every page put back, and no widget found: they are sign-up pages. `dialog-focus` runs on the 25 pages whose terms button (`open-terms`) is in the first view. The other four (fx-20, fx-23, fx-25 and fx-26) show it only on a later step. Every dialog is modal and takes focus. Escape closes each one and returns focus to the opener, except on fx-07, whose dialog traps focus (its 2.1.2 defect): there the return is untested. No fixture is planned with either probe (the planner is card 6's), so no result or snapshot changes.
