# The character-keys test starts the own-popup timer as the probe's settle ends, not at the load

Date: 2027-01-01 · Status: Agent-decided (engineer, issue #276; pm filed the card)

**Decision.** In `packages/capture/test/character-keys.browser.test.ts`, the test "never credits a key with a popup the page opens by itself" no longer opens the `once` popup 6.5 s after the load. The page defines `window.startTimers`, which opens the popup 2 s after it runs. The test's opener runs it (`startingTimers`) the first time the probe touches the page once the page has been the probe's for `settleMs` (2.5 s, `CHARACTER_KEY_DEFAULTS.settleMs`). The probe waits with no key until the page is that old and reads the page only in steps of a window each, so that first touch is in the settle's last step or in the first step of the watch with no key. The popup then falls about 2 s into the 7 s watch, however late the settle ends.

The test also forces a late settle: the opener can hand the page to the probe `lateMs` after its load. The `once` cases run with the page handed over at once, 3.5 s late and 7.5 s late, so the settle ends 2.5, 6 and 10 s after the load, each with Playwright's popup report on time and held back 6 s. The `every` cases (a popup every 1.5 s from the load) are unchanged. `packages/capture/src/` is unchanged: the probe, `watchMs` and the settle are as they were.

**Why.** The timer counted from the load and the watch starts only once the page has settled, so on a busy CI machine a settle about 4 s late put the popup before the watch, and the test failed with `ownChanges: []` (CI of PR #273). Same pattern as the motion tests of PR #214 (`packages/capture/test/motion.browser.test.ts` and its judgment twin): a page timer a probe must see starts with the probe's watch (`startTimers`). The probe has no hook for that moment, and the card keeps the probe unchanged, so the test's wrapper of the page finds the moment from the probe's own least age. What is left to chance is only the rest of one settle step after the touch (a tree read), which has 2 s, no longer the whole settle's lateness.

Why not the other ways:
- **A longer watch or a later timer.** That moves the limit (4 s late) and keeps it; the card rules out changing `watchMs`.
- **A hook in the probe** (a callback as the watch starts). It would be a test-only option in the probe's API, and the wrapper needs none.

**Tested.** With the old timer (6.5 s from the load) the new cases fail at 7.5 s late, both holds, with `ownChanges: []`, the CI failure. With `startTimers` all eight cases pass. The repeat run the card asks for (50 runs, 4 copies at once, under CPU load) is reported on the PR for card #276.
