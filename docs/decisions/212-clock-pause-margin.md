# The clock probe pauses again when its first pause target is already behind the page's clock

Date: 2026-12-31 · Status: Agent-decided (engineer, issue #212). Feature H (#70), the clock-advance probe of decision #103. Not a change to any rule, check, fixture, spec row or other timing.

**Decision.** After the 1 s baseline, `advanceClock` pauses the fake clock with `pauseAhead`:

- **First try, as before.** `clock.pauseAt(Date.now() + 250 ms)`, with the target taken in Node. When the command reaches the page within the margin, nothing changes.
- **One retry, on "Cannot fast-forward to the past" only.** That error means the command came after the page's flowing clock had passed the target. Playwright's in-page `pauseAt` pauses the clock before it fast-forwards, so the failed call has already stopped the clock in every frame. The probe then takes a new target, `Date.now() + 250 ms`, and pauses once more.
- **No third try.** Any other error, or a second failure, is thrown as before, and the probe fails rather than guess.

**Why the retry can't be late.** The fake clock was installed at Node's `Date.now()` and runs at real speed from when the install reached the page, so it is never ahead of the real clock. Once the failed call paused it, it no longer moves. A target taken after the failure is ahead of the real time at the failure, so it is ahead of the paused clock however long the second command takes to arrive. A frame that loads in between replays Playwright's log, which is paused at the first target, and that is behind the second one too.

**Options not taken.**

- *Read the page's `Date.now()` and add a margin.* The clock still flows between the read and the pause, so a slow command still finds the target behind it. The window is smaller, not closed. It also trusts a value the page can override.
- *A larger margin.* It only moves the limit, and the jump fast-forwards the page's timers by more on every run.
- *Retry with new targets until one holds.* While the clock flows, each try races the same way. The retry above holds because the clock is stopped.

**What guards it.** `clock.browser.test.ts` holds every pause back 500 ms in Node after its target is taken. The first pause fails and the second holds, and the probe gives the same results as without the delay. If a Playwright upgrade stops pausing before it throws, that test fails.
