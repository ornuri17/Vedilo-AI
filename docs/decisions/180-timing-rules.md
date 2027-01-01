# Rules for 2.2.1 Timing Adjustable, the clock step in every plan, and fixtures fx-53 to fx-58

Date: 2026-12-31 · Status: Agent-decided (tech lead on #76, "Card L7"; engineer, issue #180, the choices marked as the engineer's). Feature L (#76). Protected paths change (rules, criteria list, spec, scope, pattern, fixtures), so Or merges.

**Decision.** The meta refresh check of decision #172 and the clock probe and timer check of decision #103 now judge pages:

- Two rules in `kb/rules/timing/`, both version 1:
  - `meta-refresh`: Confirmed. A meta refresh with a delay above 0 and below 20 hours that redirects (W3C failure F40) or reloads (F41). A delay of 0 is no time limit, and 20 hours or more is the criterion's exception. The "essential or real-time" exception is in its `limitations`.
  - `page-timer`: defines only `suspected_failure`, which is how it lowers the cap. The cap lives per criterion in `scope.ts`, and 2.2.1's stays Confirmed for the meta refresh. Server timers aren't seen.
- 2.2.1 joins `PHASE1_CRITERIA` with cap Confirmed and `noPass`, and the spec gets its row. The criteria list (v6) names both rules, so the ledger shows 2.2.1 as flagged only, with its person's reason.
- `REFRESH_CHECKS` and `TIMING_CHECKS` are in `CHECKS`. In `audit`, the meta refresh rule needs only the view. The timer rule stays in `NOT_OFFERED` (decision #103), so `audit` lists it as not tested with its reason.
- Every initial-state flow ends with step `s5`, `clock-advance`, in the reference planner, in discovery and in `kb/patterns/views/any-view.md` (v6), which the parity test needs.
- Fixtures fx-53 to fx-58, and three recorded answers for the timer check's question (`record_answers`, 3 calls).

## Choices from the card (tech lead)

- The rule ids are decision #172's and #103's, and the caps are #76's.
- Fixtures: a meta redirect after 300 s (fx-53, Confirmed), a meta reload after 600 s (fx-54, Confirmed), a script redirect after 2 minutes (fx-55, Suspected), a "your session has ended" dialog after 15 minutes with no extend control (fx-56, Suspected), and two correct alternatives: the warning with an extend button (fx-57) and a newsletter dialog (fx-58).

## The engineer's choices

- **A clean probe, and a dialog the model reads as fine, are passes with a reason.** Decision #103's check gave nothing for both. Its reviewer's point on PR #175 was left for this card: a newsletter or chat dialog that comes before a real time limit stops the probe, and nothing showed that 2.2.1 wasn't really tested. Now the check gives `pass` in both cases, and since 2.2.1 is no-pass, `judge()` reports it as not tested, needing a person, with what the probe saw as the reason (decision 0054). After a dialog the reason ends "the probe stops at the first change, so a time limit after it wasn't reached". So the ledger and the report say what was and wasn't seen, and no verdict changes. The probe itself is unchanged: going on past such a dialog needs the model's answer inside the probe, or a probe that keeps every change to 20 hours, which is its own card.
- **The clock step is `s5`, after `view-facts`.** It is added last, so no existing step id changes. It reads the page under test once more at its end, and its fresh page is closed. On fx-01 at desktop-1280 the page took 21.5 s here with the step; the step itself takes about 7 s on a page with no timer (decision #103). The fixture suite runs each state's pages in order, so this adds about 7 s a page, a few minutes per state against its 15-minute step limit.
- **fx-58's dialog comes after 3 minutes, not 30 s.** The card asks both for a newsletter dialog after 30 s and for delays long enough that none fires in a normal run. Here, an initial-state flow reads the same page for about 15 to 20 s (the hover probe, the flash recording, the view facts, then the clock step, whose last act is reading the page under test again), and CI is slower. A dialog that appeared during a flow would add names and a modal for the other rules to judge, and could change their verdicts from run to run. 3 minutes is above the card's own 2-minute script redirect, and what the fixture tests (a dialog not about time gives no finding) doesn't depend on the delay.
- **Fixture bases.** Each is fx-01 plus one change, so its other expected results are fx-01's:
  - fx-53 and fx-54 add one `meta` to the head. The redirect goes to `signed-out.html`, a page the fixture server doesn't have, which no normal run reaches.
  - fx-55 adds a `setTimeout` to the script.
  - fx-56 to fx-58 add a hidden modal dialog after the terms dialog, in its markup and styles, and a `setTimeout` that shows it, makes the page behind it inert and focuses its first button. A hidden dialog isn't in the tree, so no normal run sees a new name, and the 2.4.6 model pass asks fx-01's questions.
  - fx-56 is an alertdialog, Your session has ended, whose one button, Sign in again, reloads. Signing in again after the time ran out is not extending it (the check's prompt says so).
  - fx-57 is an alertdialog, Your session is about to end, at 15 minutes, saying the sign-out comes in 10. Stay signed in closes it and starts the 15 minutes again. Unanswered, the page goes to `signed-out.html` at 25 minutes. The probe's checkpoint after 15 minutes is 20, so it sees the warning, not the sign-out (decision #103's limit: a warning and its expiry between two checkpoints are seen as the later state only).
  - fx-58 is a dialog, Get planning tips, with Subscribe and No thanks.
- **Expected results.** The defects have `page` scope, as the probe's results cite no element. fx-53 also expects page-timer's pass (the fake clock doesn't move a meta refresh, so the probe sees nothing change), and fx-57 and fx-58 expect page-timer's pass, each reading not tested.
- **Severity.** `serious` for both rules: a time limit the user can't control can end a task they can't finish in time.
- **Self-checks** run each page's own script under Playwright's fake clock, installed before the page loads (plain Playwright, not capture's clock probe). Nothing changes in the first 115 s of any of the six. fx-53's and fx-54's head holds exactly the one meta refresh, and their own timers change nothing in 20 hours. fx-55 navigates to `signed-out.html` at 2 minutes and not before. fx-56's dialog shows at 15 minutes, focuses its one control and makes the page inert. fx-57's Stay signed in (pressed with Enter) closes the warning and starts the timer again, and unanswered the page signs out 10 minutes after the warning; at 20 minutes the warning still shows. fx-58's dialog shows at 3 minutes, Escape closes it, and nothing else comes in 20 hours. The Tab sequence of each is fx-01's. The checks keep 5 s of fake time from each timer, since the fake clock flows at real speed from its install until the first fast-forward. The meta refreshes are read from the markup only: the browser's refresh timer isn't the page's clock, and waiting 300 s isn't a self-check.
- **What is kept.** No URL: the meta refresh keeps its delay, kind and whether it stays on the page's origin, and a test reads that `signed-out` appears nowhere in fx-53's facts or results. The clock record keeps a dialog's name, text and controls, scrubbed, as decision #103 chose, and a finding's `observed` quotes the dialog's name (or its first 80 characters) and the model's reason, as every model check quotes the names it judged. Both are scrubbed of secrets, emails and codes before anything is stored.

## Results on the new fixtures (desktop-1280, here)

| Fixture | 2.2.1 |
| --- | --- |
| fx-53 | Confirmed, `meta-refresh`: a redirect after 300 s (F40); `page-timer` not tested |
| fx-54 | Confirmed, `meta-refresh`: a reload after 600 s (F41); `page-timer` not tested |
| fx-55 | Suspected, `page-timer`: navigated at the 5-minute checkpoint |
| fx-56 | Suspected, `page-timer`: the model read the dialog as out of time with no way to extend |
| fx-57 | No finding; `page-timer` not tested, the model read the warning as offering to extend |
| fx-58 | No finding; `page-timer` not tested, the model read the dialog as not about time, and the reason says the probe stopped there |

The clock probe runs every one of the 58 fixture pages to its end without a failure, and only fx-55 to fx-58 change (`clock.browser.test.ts`).

## Limits

- Server timers, and a signed-in session's expiry with a test account, are not seen (wave 5, not approved). The criterion stays Suspected for timers even then.
- Whether a limit is essential or part of a real-time event is a person's.
- The probe still stops at its first change. A time limit after a dialog not about time is not reached; the coverage reason now says so.
- Only the page a flow starts on is measured (decision #103).
- An HTTP `Refresh` header and a meta refresh in a frame aren't read (decision #172).
