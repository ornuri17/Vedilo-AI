# A flash recording whose frames can't count says so

Date: 2026-12-31 · Status: Agent-decided (engineer, issue #222). Feature H (#70), the flash probe of decision #102 and its rule (decision 173-flash-rule). Not a change to any rule, threshold, fixture or spec row.

**Decision.** The flash-record probe gets a third `stopped` value, `unclear`. It means the recording's frames came too late or too far apart to tell whether any one second had more than three flashes over more than a quarter of a field, so its counts may be below the page's. The 2.3.1 check reads it as inconclusive, for a person to watch, unless the counts already breach, which stands: late or lost frames only lower a count. A view is no longer taken for still just because no second frame came within 0.5 s. The browser must also show that it is quick: the page's main thread answers within 250 ms, and the screencast, started again, sends the same picture within 250 ms. If either is slow, the probe waits again, up to the 10 s limit.

## What went wrong

`screencast.browser.test.ts` records every fixture page, four at a time in one browser. On #212's run, fx-47 (four red flashes a second) counted "1 to 3". Here it failed the same way with only two copies of the test at once and no busy loops: 3 of 4 runs counted three red flashes. The frames show the cause. fx-47's recording had gaps of 0.3 to 1.1 s, starting just as fx-44, fx-45 and fx-46 stopped recording beside it. Then fx-44 (a slow fade, 85 to 112 distinct pictures) was decoded in the same browser, and the next pages were loaded and their contexts opened and closed. When each frame decode was skipped, the gaps moved to the page loads instead. Whatever else the browser does stalls the screencast.

A second's count then loses flashes in two ways:

- **The slack.** A second counts its flashes only when they fit with twice the longest gap between frames added (decision 173-flash-rule, against late frames that would add a flash). fx-47's eight changes take 0.875 s, so one gap of over about 60 ms in the second drops it to three. Every second of a recording under load has such a gap.
- **Lost states.** A state shorter than a gap is never seen. fx-47 shows each state for 125 ms.

Neither can be fixed from the frames. Tightening the slack to the gaps at the second's two ends counted fx-47 five times and fx-45 six times on these recordings: the timestamps are off by more than the gaps, as decision 173-flash-rule found on CI. A long-run count (pigeonhole over many seconds) needs nearly every state seen. With the card's load (8 copies, 6 busy loops), the screencast sent about 2 frames a second, or only its first frame, and the page was then taken for still.

## The engineer's choices

- **Say it can't tell, rather than count better.** The card allowed either: the probe must not lose the flash, or must say so. No way of counting the frames we get is right under any load, so the probe says so.
- **When the frames can't count a cell** (`steadiness` in `flash-math.ts`): the cell must have at least eight changes, as many as one second over the threshold has. Then it can't be counted if either:
  - it changes at over **3.5 flashes a second**, measured only over the frames that came at most **125 ms** apart (one change every 125 ms is four flashes a second), where each state was seen. A stall's time and the changes in it are both left out, and so is the short gap just after a stall, which is often stamped early. This rate holds up under load where one second's count doesn't: on the 29 recordings below, fx-46 (three a second) measured 2.9 to 3.4 when told, and fx-47 (four) measured 3.6 to 4.3. 3.5 sits halfway between three and four.
  - over half its time from first change to last fell in gaps over 125 ms.

  Where a cell's frames came only on its changes (it never shows a state twice, so the slack is 0), a gap is the time between two changes, not a lost frame. Its rate is then its changes over its whole span, and it is never sparse. So a JavaScript timer that flashes three times a second, with frames 167 ms apart, is told.
- **Only when it could matter** (`cannotTell`): no kind breaches, together or apart. The cells that can't be counted cover more than a quarter of a field. Or the page was slow to answer at the end, the recording spent over half its time in gaps over 125 ms, and cells with two changes or more cover over a quarter of a field. That last case is frames evenly about half a second apart that all differ, which look like frames sent only on changes. fx-48, six flashes a second on a tenth of a field, can't breach at any count, so it is never unclear, though under load it may count three or fewer.
- **"Slow" is timed on the page's main thread and on the screencast itself, not with a screenshot.** The still check first asked for a one-pixel screenshot and timed it. But a screenshot makes the screencast send a frame of its own, and still pages then counted a flash (frames A, B, A). Under load, a quick screenshot also came while fx-45's main thread hadn't drawn a frame in over a second. So the probe first times `Runtime.getHeapUsage`, which runs no script and draws nothing, on the thread where the page's animations and timers run. On an idle machine it answers in 1 to 20 ms, and with four recordings at once in up to 130 ms. That alone wasn't enough: at 8 copies at once, the main thread answered quickly while the screencast sent nothing for over a second, and fx-45 to fx-48 were each taken for still at least once. So the probe then stops the screencast and starts it again, which always sends a frame of the screen as it is, and times that frame. If it shows the same picture, it isn't kept, so a still view still has one frame. If it differs, it is a change and is kept. Over 250 ms for either is slow: a view that changes over three times a second changes within 167 ms of the wait's start, and its frame comes within the 0.5 s wait. Every still page pays both once, a few ms when idle. A moving view pays them once at the limit, to decide whether frames far apart were the page or the machine. A moving view with only one picture by then (its renderer drew nothing new) is unclear when the browser was slow.
- **The rule doesn't change.** `kb/rules/` is protected, and an unclear recording is the core invariant's "evidence is insufficient", not a new failure condition. The rule's limitation that late or lost frames undercount still holds, and the result now says when that happened. The rule's preconditions say the probe records "for 0.5 s after its first frame when nothing changed". That is still the wait on a page that answers, and it may be longer under load.
- **The test** (`screencast.browser.test.ts`) keeps every page's expected side of three: fx-45 over 3, fx-46 1 to 3, fx-47 over 3, every other page no flash. It now also checks that no page counts more than it makes. A page whose probe says `unclear` passes, with its counts still at most the page's. fx-48 is checked only to be at most six, because its side doesn't decide its verdict. A second test feeds the comparison counts on the wrong side (fx-47 at 3, fx-46 at 4, fx-45 at 3, a flash on fx-01, fx-48 at 7, an over-count marked unclear) and checks that each one fails.
- **Recorded timings for the unit test.** `test/data/flash-timings-222.json` holds the 29 recordings of fx-45 to fx-47 from the runs with two copies at once. 11 of their 12 fx-47 recordings counted three red flashes or fewer. Each one is now unclear, the fx-46 ones from runs with no busy loops are told, and the 15 recordings of decision 173-flash-rule are all told as before.

## What the harness measured

All runs are of `screencast.browser.test.ts -t "only the 2.3.1"` alone, N copies started at once, with B loops of `while :; do :; done` running for the whole run on this 4-core machine with its 3 GiB memory cap.

| Load | Code | Passed | What failed |
| --- | --- | --- | --- |
| 2 copies, no loops | main | 1 of 4 | fx-47 counted "1 to 3" (3 of 4), as on #212 |
| 2 copies, 2 loops | main | 3 of 6 | fx-47 and fx-48 counted low |
| 8 copies, 6 loops (the card's load) | main | 0 of 8 | flash pages taken for still (one frame) or counted at about 2 frames a second |
| 4 copies, 6 loops | this PR | **24 of 24** | none: fx-47 counted 4 in 15 and was unclear in 9 (it counted 3), fx-46 counted 3 in 23 (2 in 3), unclear in 1, fx-45 4 or 5 in all, no OOM kill |
| 8 copies, 6 loops | this PR | 4 of 8 | only `page.goto` timing out at 30 s while the test opened a fixture, with 1 OOM kill; no count on the wrong side of three, no flash page taken for still |

**Why 4 copies and not 8.** At 8 copies the container's 3 GiB memory cap kills processes (20 OOM kills in one round of an earlier version, 1 per round now). Pages then crash, and page loads time out, which no probe can fix. The test now gives a fixture page 120 s to load, as loading is not what it checks; that change has not yet run 24 times at 8 copies. Where the 8-copy runs got as far as the probe, every page was right or unclear. The 4-copy run used the code before the screencast restart was added. That change only makes a view taken for still rarer. The last code passed the screencast test file alone (14 of 14) and one 8-copy round as in the table.

## What this leaves open

- A page that flashes in bursts, on average 3.5 a second or fewer, can still count three while frames come late, and pass. Only a better timestamp could fix that: Chromium's screencast stamps frames late, and up to 300 ms off on CI.
- The fixture suite on CI records eight pages at once. When fx-47 counts three there, it now reads inconclusive instead of not tested. Before, it was a missed defect.
