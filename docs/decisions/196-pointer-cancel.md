# The pointer-cancel probe presses each target, moves off and releases, and a kept press is reported for 2.5.2

Date: 2026-12-31 · Status: Agent-decided (engineer, issue #196, PR for card 196; the tech lead's "Technical plan (wave 2 detection code)" on #70, card 7). Built, not registered: no rule, fixture, spec row, `scope.ts` row, `checks/index.ts` entry, `audit` need or model call. Those come with the rule card, which also sets the cap.

**Decision.**

- **The probe** (`packages/capture/src/pointer-cancel.ts`, result type in `packages/shared/src/pointer-cancel-facts.ts`). For each target, at most 10, it:
  1. focuses the target by Tab, when Tab reaches it;
  2. rests the real pointer on it and captures the page;
  3. presses the button down and captures: what did the press do?
  4. moves the pointer off the target, to a point where nothing interactive is under it, releases it there and captures: is the page as it was before the pointer came, or is the press's change still there?

  A change is the tree's or the context's. In the tree, it is a node added, removed or changed, focus aside. In the context, it is a new URL or document, a popup or a submit, from the change-of-context watch (decision #96). A press whose change stayed is made a second time from the page put back (`repeated`). The page is put back after it, and the probe checks that it is back. The URL, the tree, focus, scroll and each field's value digest must all match, or the probe throws, and the executor records `TestFailure environment_error`.
- **The check** (`packages/judgment/src/checks/pointer-cancel.ts`, `rule.pointer.cancellation` v1). It is exported as `POINTER_CANCEL_CHECKS`, not in `CHECKS`. For each target:
  - a press that changed something, still changed after release off the target, and changed again on the second press, on a page that changed nothing by itself, is `suspected_failure` (F101);
  - a press that changed nothing that stayed is a pass. Either the press did nothing before release, or the release undid it (up reversal). The pass is one result per probe, with the count;
  - something that changed only after the release is `inconclusive`, and so is a change that didn't happen on the second press, or any kept press on a page that changed by itself;
  - targets the probe couldn't press, and targets past the limit, are one page-level `inconclusive` that names each one and why. They are never a pass.

## The engineer's choices

- **Targets.** Card 0 fixed the signature: `observePointerCancel(page, context, key, tree)`, with one step target. The card asks for up to 10 targets. So the step's target is pressed when the pointer activates it. Otherwise the probe presses the controls inside it, in document order, outermost only. A planner can target one button, a form or the page root. A target is a node of role button, link, checkbox, radio, switch, tab, menu item, option or tree item, or a node with a click signal. Fields, selects, list boxes, sliders and native options are never targets: the pointer sets them, and the browser handles a select's press. Nodes the tree leaves out are not targets either, for example a plain `div` with only an `onclick` attribute.
- **Consequence tags come from the executor.** Capture can't import `executor/src/consequence.ts`, so the probe takes a `skip` option (keys, default none). The executor's dispatch line in `run.ts` passes `consequenceTags(tree.snapshot, guards.risk)`. That covers the controls tagged by name and a card form's submit. A tagged control is listed with reason `consequence` and is never pressed. This is the one line outside the card's own files. It is card 7's own line in the dispatch, so no other wave 2 card touches it.
- **Focus first, by Tab.** Pressing a control focuses it, and focus can show content, such as a tooltip on fx-30 to fx-32. If the page at rest had no focus on the target, that content read as a change the release didn't undo. A button whose tooltip opens on focus could then read as a down-event action. With focus already on the target, a press fires no focus event, and the comparisons already include what focus shows. A test shows that without this step a focus tooltip reads as a kept change. A target that Tab can't reach (`tabindex="-1"`) is pressed without it.
- **Where the pointer lands and leaves.** It presses on a point of the target that is on top. It tries the centre first, then four points around it, and checks again after the hover, since a hover can open something over the target. When nothing of the target is on top where scrolling into view leaves it, for example under a sticky banner, the probe scrolls it to a third of the way down the viewport and tries once more. The release point is where nothing interactive is under the pointer: the page itself, or plain content that isn't the target or inside it. The probe tries the viewport's corners and edge middles first, then 24 px outside each side of the target. A target with no landing point is `no-point`, and one with no release point is `no-rest-point`. Links are draggable: moving off after pressing one starts a drag, and the drop on the page does nothing in Chromium. That was checked by hand before building.
- **Put back by loading the start URL.** No generic undo exists for a toggle or a menu that a press opened, so a press whose change stayed loads the start URL again. A page that holds state from earlier steps (a typed value) or that came from a post doesn't come back this way. Then the probe throws, which the executor records as `environment_error`, and a test shows that. The `skip` list keeps paying and deleting controls from ever being pressed.
- **What the page changes by itself is left out.** The probe waits 500 ms with no input before the first press. Each place the tree changed in that wait is noise. A place is the changed node itself, or the parent of a node added or removed, because a clock's replaced text gets a new key each time. Those places are left out of every comparison. `changedAlone` records the count, and whether the context changed in the wait. A kept press on such a page is `inconclusive`, never a failure. A pass still stands there, because the noise is already left out.
- **Pressed twice, like the context watch's replay (decision #96).** A change that a one-shot timer made between two captures doesn't happen twice. The probe has to load the page again to make the second press, so the replay happens only for a kept change.
- **Times.** Hover 100 ms, and 250 ms after the press and after the release (`CONTEXT_TIMING.dwellMs`, as the input-change probe uses). Each target takes about 0.85 s, plus about 0.5 s per probe.
- **Evidence.** For each target whose press changed something, the evidence is the snapshot right after the first press and the one after its release. A failure cites its own target's evidence. The observation's view is the page as the probe found it, as for the hover probe. Names are scrubbed and cut to 80 characters (`layoutItem`). No URL is kept in the result.
- **Frames.** A target inside a frame is listed with reason `frame` and not pressed. The tree's backend-id maps hold only the top document's nodes (decision 0051). This came up on fx-34 and fx-35.
- **Not seen.** The tree has no pressed state, so a toggle that only flips `aria-pressed` on mousedown is invisible to the probe. Its text, or anything else the toggle changes, still shows. Touch and pen input are out of scope, and so is undoing a press by other means. That is why a failure is at most suspected, along with 2.5.2's "essential" exception.

## Checked

- `packages/capture/test/pointer-cancel.browser.test.ts` covers these cases, each on a page built in the test:
  - mousedown text, an `aria-expanded` toggle, a new document and a popup, all reported and put back;
  - a click button, whose click never runs, and an up reversal;
  - a focus tooltip, and a clock that changes by itself;
  - a one-shot change, which is not repeated;
  - container targets, with fields, a select and a slider left out and a tagged control never pressed;
  - the cap of 10, a covered target, a target under a sticky banner, a page with nowhere to release, and a frame;
  - the plan probe's evidence, and the throw when the page can't be put back.

  The page's own log shows that every event was trusted.
- `packages/judgment/test/pointer-cancel.test.ts` covers every verdict path on hand-built results, and that the check is not in `CHECKS`.
- `packages/judgment/test/pointer-cancel.browser.test.ts` covers the card's cases and a run over all 43 fixtures. No fixture gives a failure, and every page is put back.
- `packages/executor/test/wave2-probes.browser.test.ts` checks that a plan step completes and leaves a control tagged as deleting unpressed. The check fails when `run.ts` passes no tags.
- On the 43 fixtures, the probe's inconclusives are:
  - fx-13: a fixed 220 px cookie banner covers the controls at the bottom of the page, even at the page's end (`no-point`);
  - fx-16: 15 targets, 5 past the limit;
  - fx-34 and fx-35: targets inside a frame.
- Added time per probe, median of 3 runs on this machine, with the page root as the target: **5.7 s on fx-01** (6 targets) and **9.0 s on fx-36**, the largest fixture (9 targets). fx-16 hits the cap at 9.5 s. No plan uses the probe yet, so today's runs take no longer.
- `npm run fixtures:run -- --only fx-01,fx-36` gives byte-identical `results.json` on main and on this branch.
