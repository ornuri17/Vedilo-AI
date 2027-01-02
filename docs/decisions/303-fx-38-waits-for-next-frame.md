# The fx-38 self-check reads focus after Chromium's next frame

Date: 2027-01-02 · Status: Agent-decided (engineer, issue #303, PR to follow). Only the self-check test changes, not the fixture page or its `expected.json`.

**Decision.** In `fixtures/selfcheck/fixtures.test.ts`, the fx-38 test now waits, after Escape hides the dialog, until the page has drawn two frames and run the tasks queued after them (`afterNextFrame`, in the widget fixtures block). Then it checks `document.activeElement === document.body`, as before. It still checks the same things, in the same order: focus on Cancel once the dialog opens, the dialog hidden after Escape, and focus on the body.

**Why.** Escape hides the dialog that holds focus, and Chromium moves focus to the body only at its next rendering update, not when `hidden` is set. A script that read focus right after Escape found it still on the hidden Cancel button in 34 of 40 runs, and on the body in 40 of 40 after the wait. The test's `isHidden()` read usually gave the update enough time, but not always, so the test failed by chance.

## Choices

- **A wait for a frame, not a poll.** The card asks for the frame. A fixed wait also reads focus once, at a known point, so a page that sent focus to the body and then brought it back (to the opener, say) still fails. A poll (`expect.poll`, as fx-58 does) would pass once the body showed up at any moment. Proved: with the page changed for a moment to focus its opener 0 ms after Escape, the test fails.
- **Two frames and a task.** The first `requestAnimationFrame` callback runs before the frame's rendering update, so one frame isn't enough. After the second, that update has run. A task at the end covers a Chromium version that clears focus in a task the update queues, as `nextFrames` in `packages/capture/src/players.ts` does (decision #298).
