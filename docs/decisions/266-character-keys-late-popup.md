# The character-keys probe counts a popup by the page's own Page.windowOpen too, through the helper watchContext uses

Date: 2026-12-31 · Status: Agent-decided (engineer, issue #266)

**Decision.** Pages opened are counted by one function, `watchOpenedPages(page, cdp)` in `packages/capture/src/cdp.ts`, which both `watchContext` (decision #96) and the character-keys probe's `PageEvents` use. It counts them two ways: Playwright's `popup` event (which still closes each popup) and the CDP event `Page.windowOpen` on the page's own session (`cdpSession(page)`, with `Page.enable` after the listener). The count is the larger of the two. Each window of the probe (a key's wait, a watch with no key, a settle step) makes a call to the page on that session (`flush`, a `Runtime.evaluate` of `0`) before it reads the count; `watchContext`'s log reads are such calls too. So a popup is in the window in which the page opened it, however late Playwright reports it, and a late `popup` event adds nothing to a later window. The waits (`waitMs` and the others) are unchanged.

**One function, not two copies.** This bug was there because `watchContext` got the `Page.windowOpen` count (decision #96) and the probe's own copy of the popup counting didn't (review of PR #267). A later change to how opened pages are counted, such as a popup opened by a cross-origin frame, whose `Page.windowOpen` goes to that frame's session, is made once, in `watchOpenedPages`.

**Why.** On PR #255 CI gave the test "reports a key that opens a popup" only `[a]`: the `popup` event for x came after x's 250 ms wait. Playwright sends that event only once the new page is set up, which on a busy machine can take hundreds of milliseconds. A popup reported late landed in the confirming press's watch with no key, or in the next key's wait, so it was either the page's own change or another key's. `Page.windowOpen` is sent by the page while `window.open` (or a link or form that opens a window) runs, and the reply to a later call on the same session comes after it, so the window it is read in can't be the wrong one.

Why not the card's other ideas:
- **Mark `window.open` calls in the page.** It changes a page global, and the probe's page functions only read. It would also miss a window opened by a link with `target="_blank"` or a form.
- **Wait for a popup that is pending.** Nothing in Playwright says one is pending before its event; a wait would have to be long enough for the slowest machine, and the card rules out a longer wait.

**Tested** (`packages/capture/test/character-keys.browser.test.ts`). The test wraps the fresh page so each `popup` event reaches the probe late (`holdingPopups`):
- x opens a page by `window.open`, by `window.open` with `noopener`, and by a page script clicking a `target="_blank"` link, with the event held back 300 ms, 1 s and 3 s (12 times the key's wait). x is credited with one popup in all nine. A `window.open` into `_self` is a navigation and no popup.
- A timer opens a popup once, in the watch with no key (made 7 s long in this test, so that the popup is in it also when the page settles seconds late, as on CI), or every 1.5 s, with the event on time or held back 6 s, past the watch into the keys' waits. Each time the popup is in `ownChanges`, and no key is credited or left unconfirmed.
- Both tests fail on the code before this change, and the existing popup-and-alert test still gives `[a: native alert, x: popup]`.
