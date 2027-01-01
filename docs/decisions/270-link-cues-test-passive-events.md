# The link-cues read-only test doesn't listen for the mouse events Chromium sends by itself

Date: 2027-01-01 · Status: Agent-decided (engineer, issue #270). Part of #70 (Feature H). Nothing protected changes: no fixture, rule, spec, benchmark or source file.

**Decision.** The page in `packages/capture/test/link-cues.browser.test.ts` listens for `focusin`, `focus`, `keydown`, `click` and `pointerdown`. It no longer listens for `pointerover`, `mouseover` or `mousemove`, and a comment next to the list says why. The test "the page after the read > is as it was: …" still expects no event and the same page state after `readLinkCues`. This follows decision 0048-readonly-test-passive-events (#132), which made the same change to the links test.

**Why.** Chromium sends `pointerover`, `mouseover` and `mousemove` into a freshly loaded page by itself, with nothing done to it. Sometimes they arrive after the test clears its list, and then the test fails without `readLinkCues` doing anything. This happened on main's CI after #260: `expected 'pointerover,mouseover,mousemove' to be ''`. `readLinkCues` forces hover and focus through CDP and sends no input, so these three events can't come from it, and they say nothing that a read-only check needs.

## Choices

- **Leave the three out, not "subtract what an idle wait saw".** An idle wait before the read doesn't stop Chromium from sending the same events during it. The test would still flake, just less often (0048 gives the same reason).
- **`pointerdown` added.** Only a pointer press causes it, so it makes the test stricter. A mouse click in a scratch run showed up as `pointerdown,click`.
- **The comment before the clear** now says it drops what happened while the page loaded. It used to say the pointer moved onto the page, which is no longer what the list holds.
- **Only this test file.** `hover.browser.test.ts` and `listeners.browser.test.ts` use `mouseover` on purpose, on pages that react to hover, and haven't shown this failure.

## Shown

- **Still strict.** With scratch edits to `readLinkCues` (not committed), the test fails:
  - a link's `.focus()` gives `events: "focus,focusin"` and `active: "A"`;
  - `.focus()` then `.blur()` gives `"focus,focusin"`, with focus back on the body;
  - a Shift press gives `"keydown"`;
  - a `page.mouse.click` gives `"pointerdown,click"`.
- **Load.** The test's describe block (`-t "the page after the read"`), 4 copies at once with 2 busy loops on 4 cores: 20 of 20 passed with the new list. The old list under the same load: 35 of 40 passed, and the 5 failures were the CI error above. The whole file doesn't fit the 3 GiB memory cap here with more than one copy: its 10,000-link pages crash Chromium ("Target crashed", OOM kills), 4 at once and 2 at once alike. In those runs the read-only test passed every time, and only the 10,000-link tests failed. The whole file one copy at a time, with the same 2 busy loops: 10 of 10 passed.
