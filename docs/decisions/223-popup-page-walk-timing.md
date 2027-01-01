# The tab walk presses a Tab again that the page never got, and fails when the page crashes

Date: 2026-12-31 · Status: Agent-decided (engineer, issue #223). Feature H (#70), the tab walk of decisions #96, #207 and #219. Not a change to any rule, check, fixture, spec row or timing.

**The cause.** Two, both in the walk (`keyboardTraversal`), not in the test's page.

- **Chromium drops a key press made while the page opens a window.** The page gets no keydown and focus doesn't move, but `page.keyboard.press` returns as usual. Shown on this card, outside the walk: a page whose 0 ms timer opens a window right as Tab is sent lost that Tab 46 times in 50, on an idle machine. "A page that opens popups by itself" opens one every second from load, so under load one of the walk's Tabs sometimes comes at that moment. The walk then took the dropped Tab for one that left focus where it was. On the second Tab that is the first stop again, so the walk ended there as if it had gone round (`{Before}` against `{Before, Opens, Last}`). In a replay's `returnFocus`, the same Tab twice looks like going round, so the replay gave `not-replayed`. Which Tab was dropped, if any, depended on when the interval fired, so the two walks differed.
- **A CDP call on a crashed page never gets an answer.** Playwright's own page calls fail with "Target crashed", but a call on a CDP session of that page (`cdpSession`, which the walk and the watch use for nearly every read) waits for ever. Running 8 copies at a time with 6 busy loops in this container (3 GiB) sometimes runs out of memory, and the system kills a renderer. On main, one such batch of 8 runs ended with 9 kills, and all 8 hit the test's 300 s limit. These are the timeouts the card saw.

**Decision.**

- **Every Tab of the walk is checked to have reached the page** (`pressTab` in `probes.ts`, `ContextWatch.keyLost` in `context.ts`). After each press the watch's in-page log is read, in one call: when no trusted keydown came to the top document since the mark taken before the press, no element got focus, and focus was inside no frame either at the mark or now, the page never got the key, and it is pressed again, at most 3 times in all. A frame's document gets the keys, and a Tab from a frame's last element out to the browser's own UI leaves the top document with no keydown, no focus event and focus on the body, just like a dropped key. So a Tab pressed with focus inside a frame (iframe, object or embed, of any origin) is never pressed again: the mark records whether focus was in one, read in the same call as its counts. This covers the walk's own Tabs, the replay's Tab, and the Tabs of the replay's `returnFocus`, which now takes the press to make (`focus.ts`; its other callers press as before). A page that saw nothing of the first press has nothing to undo, so pressing again is the same as pressing once.
- **The shared CDP session fails once its page crashes** (`cdpSession` in `cdp.ts`): each call races the page's `crash` event, listened to from before the session is made. A walk on a crashed page now fails at once with "Target crashed", as Playwright's own calls do.
- **The test's page is not changed.** Its timer still starts at load, so the case still covers a page that acts alone at any time in the walk. Starting the page's timers with the walk (as in #214) would have hidden the dropped Tab, which any real page with a timer that opens windows can cause.

**Why.** A key the page never got is not something the page did, so it must not shape the walk. Only the page's own log can tell that the key never came: the press itself returns the same either way. A walk that waits on an answer that can't come is a bug in the walk, not a slow test.

**How it holds.**

- `inputs.browser.test.ts`, new case "makes a Tab again that the page never got…": before every other Tab the page's own 0 ms timer is started, so a window opens as the key is sent. Both walks must give `Before`, `Middle`, `Last`, each with one record `[true, true]`, and the test checks that Tabs were dropped. On main it fails every time (no stops at all: the first Tab is dropped).
- `frame-traversal.browser.test.ts`, new case "presses no Tab again that went from inside a frame…": a link then a frame, a frame alone, a link then two frames, a link, a frame and a link, and a link then a frame of another origin. Each walk must go all the way round with the same stops and as many Tabs as with the re-press turned off (4, 3, 6, 5 and 4). With the frame checked only after the press, as in the PR's first version, a frame alone took 89 Tabs and didn't go round.
- New case "fails at once when the page crashes during the walk…": the third Tab crashes the page first. The walk must fail with "Target crashed" within 30 s. On main it waits until the test's limit.
- "A page that opens popups by itself", run alone 24 times, 8 at a time with 6 busy loops on 4 cores: 24 of 24 passed, 18 to 22 s each, with no new kills for lack of memory. Main, the same way, is in the PR.
- `npm run fixtures:run` on main and on this branch gives the same `results.json` for every fixture, once the run folder is renamed out. The only differences are 2 lines of the flash probe's measured text (2.3.1: flash count and start time), which come from the clock and differ between any two runs (decision #219).
- The case still compares both walks on every unfocused sample and expects `["page-acts-alone"]` from the replayed walk; no case is dropped or loosened.

**What it doesn't cover.**

- A key dropped while focus is inside a frame is not pressed again: the top document can't tell it from one that left for the browser's UI.
- A page whose own window listener, put on before the walk's, stops every keydown and prevents Tab's move. The walk can't tell that from a dropped key and presses up to 3 times; before, it pressed once and also saw focus stay.
- The watch counts new pages as the larger of Playwright's popup events and the page's `Page.windowOpen` events. A popup opened just before the watch starts can make the first count one ahead for the whole walk, so a later single popup is seen only when its (late) popup event comes. Not seen on this card; noted as debt.
- Capture's other CDP sessions (made with `newCDPSession` in `states.ts`, `frames.ts`, `layout.ts` and others) can still wait on a crashed page.
