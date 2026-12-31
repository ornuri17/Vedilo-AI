# A tab-walk stop is where Tab put focus, read in the page

Date: 2026-12-31 · Status: Agent-decided (engineer, issue #219). Feature H (#70), the tab walk of decisions #96 and #207. Not a change to any rule, check, fixture, spec row or timing.

**The cause.** The walk (`keyboardTraversal`) named each stop after the element that had focus when it read `document.activeElement` through CDP, after the Tab press returned. A field whose `onfocus` moves focus on with `setTimeout(…, 0)` races that read:

- On an idle machine the timer fires first, so the stop is the timer's target ("Last"). The field Tab landed on ("Moves") gets no stop, only the `from` of the change.
- On a busy machine the read sometimes comes first, so the stop is "Moves". Its focused sample is then often taken after focus has already gone on, so its style and screenshot are those of an unfocused button.

Reproduced on this card: the case run alone, 24 times, with 6 busy loops and 8 copies at a time on 4 cores, failed once. The plain walk recorded the stops `Before, Last`, with focus-style records `Before [true, true]` and `Last [true, true]`. The replayed walk recorded `Before, Moves`, with `Moves [false, true]`: a focused sample that wasn't focused. The replay changed nothing here. Each walk races the timer on its own, and the test compares two walks, so it showed up as a replay bug. A walk with a sample like that could also have given a false 2.4.7 failure on Moves.

**Decision.**

- **The stop comes from the page's own order of events.** The watch's in-page log (decision #96) gains a `focusin` listener on window, in the bubble phase, so it runs after the page's own focus and focusin handlers. It pushes the event's target only if that element still has focus at that moment. Each keydown entry also notes how long that list was. `ContextWatch.heldAfterKey(mark)` gives the first element pushed after the Tab's key went down. That element is the stop.
- **A move made at once is the key's, a move made later is the stop's change.** A handler that moves focus while the focus is being handed over (`onfocus="other.focus()"`, a focus guard) leaves the first element without focus by the time its focusin is handled. So the stop is where focus went, as before (Chromium doesn't even send the first element a focusin). A timer, even one of 0 ms, runs only after both events, so the stop is the field Tab landed on, whenever the timer fires. This was already the record for timers of 100 and 200 ms, and now 0 ms gets it too. The change keeps `from` = that field, as decision #207 has it.
- **When no element is pushed, the walk reads focus as before.** That covers focus on the document, focus inside a frame, a page that stops `focusin`, and a page without the in-page log. Where focus is now (`now.active`) still decides whether the pending stop is unfocused yet, which element is masked out of its comparison, and whether the walk goes on from where the replay left focus.
- **A focused sample counts only while the stop has focus.** The walk reads the log's focus count and the focused element right after the press, and again after the stop's focused shot. If the stop didn't have focus at both reads, or a focus event came in between, the walk keeps no focused shot. The record's `screenshotChanged` is then `null`, and the existing check gives `inconclusive` ("couldn't be compared", the rule's `inconclusiveWhen` for screenshots not captured in both states). It never gives a pass or a failure from two unfocused samples. On an idle machine, the 0 ms case now always ends this way, because the stop lost focus before it could be sampled.

**Why.** Only the page sees its timers and its focus events in their true order (decision #207). A read made from the probe's side can always land before or after a timer, so no wait or retry there makes it the same on every machine. Reading in the page which element kept focus through its own focus handlers gives the same answer every time, and so the same record in both walks.

**How it holds.**

- `inputs.browser.test.ts`: the cases "focus moved on after 0, 100 and 200 ms" now also name their stops (`Before`, `Moves`), and "focus moved on at once" names `Before`, `Last`. Both walks are still compared on every unfocused sample.
- A new case moves focus from the page right after the Tab that lands on Moves, before the walk reads it. This is what a 0 ms timer does on an idle machine, but here it happens every time. The stop must be Moves, with no focused comparison.
- Both of these fail on the code before this change. A replay changed to take the stop's unfocused sample while the stop has focus again still fails the test ("a popup on focus").
- No fixture page moves focus from a timer during the walk, so the fixtures' results are byte-identical.

**What it doesn't cover.** If the Tab's own element hands focus to the document at once, and a timer then focuses another element before the walk reads the log, that element is taken for the stop. Before this change the same page raced the read too. The obscured probe (2.4.11) is still measured on the stop as it is when the walk reaches it, also when a timer has moved focus (and maybe the scroll) by then.
