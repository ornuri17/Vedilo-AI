# Rules for 3.2.1 On Focus and 3.2.2 On Input, and their fixtures

Date: 2027-01-02 · Status: Agent-decided (tech lead on #70, "Card 9"; engineer, issue #203, the choices marked as the engineer's). Feature H (#70), wave 1. Protected paths change (rules, criteria list, spec, scope, patterns, fixtures), so Or merges.

**Decision.** The change-of-context checks of decision #96 now judge pages:

- Two rules, both version 1: `kb/rules/context/on-focus` (`rule.context.on-focus`, 3.2.1) and `kb/rules/context/on-input` (`rule.context.on-input`, 3.2.2). Each has `requiredEvidence`, `acceptedImplementations`, `notThisRule`, `inconclusiveWhen`, `limitations` and `minEvidenceStrength: browser_interaction`. `context` is a new rule area.
- The two criteria join `PHASE1_CRITERIA` and the spec's WCAG scope, capped at Suspected. The criteria list (v12) names their rules, both `vediloCan: settle`. The spec's run protocol says what the Tab walk and the new `input-change` step do.
- `CONTEXT_CHECKS` is in `CHECKS`.
- Plans:
  - 3.2.1 joins the keyboard-traversal expectations. Its `tab-sequence` step (`s1`) already watches each stop (decision #96), so no step is added.
  - The fill-form flow gets a second step, `s2`, the `input-change` probe (risk `submit`), and 3.2.2 joins its expectations.
  - Both changes are in the reference planner, in discovery, in `kb/patterns/views/any-view.md` (v12) and in `forms/signup.md` and `forms/login.md` (v2), so the parity test still holds.
- In `audit`, 3.2.1 needs `keyboard` and 3.2.2 needs `inputs`, the opt-in probe that decision #96 added. Both probes stay opt-in.
- Severity: `serious` for both. A change of context a user didn't ask for can lose their place, or send a half-filled form.
- Fixtures fx-83 to fx-85.

## Caps (a rule may lower the card's cap, never raise it)

| Criterion | Card proposed | Cap | Why |
| --- | --- | --- | --- |
| 3.2.1 On Focus | Suspected | **Suspected** | The probe can't tell whether the page told the user of the change beforehand, or whether the user expects it. A new document can't be made again to tie it to the press. So the rule defines no confirmed evidence, and the check emits at most suspected (decision #96). |
| 3.2.2 On Input | Suspected | **Suspected** | The probe can't read a warning the page gives in its own text, so a control with a description is inconclusive and one without is at most suspected. A new document can't be made again either. |

The ledger shows both as settled, with "Strongest verdict: suspected".

## The engineer's choices

- **The input-change step comes after the fill.** `s2` runs after `fill-view` has filled the fields and probed paste. That way `s1`'s observation and its 2.1.1 and 3.3.8 results are the same as before on every page. A change that loads a new document then ends the flow at its last step, and no later step of the flow runs on another page. The probe still puts every value back (decision #96). `fill-view` leaves selects, radios and comboboxes as they are, so the probe finds them as the page set them.
- **The fill-form intent stays in `signup.md` and `login.md`.** Discovery plans fill-form only from the matched form entry, as the reference planner does. Moving it to an entry every view gets would plan a fill on views that get none today.
- **Fixture bases.** Each page is fx-01 plus one change (fx-84 for fx-85). The self-check takes the change out and gets fx-01 back byte for byte. It uses plain Playwright for the facts: the windows the context opens, the main frame's navigation requests, a mark on `window` that shows whether a new document loaded, and `document.activeElement`. It doesn't use capture's watch or the checks.
  - fx-83: a `focus` listener on the Password field opens a window, `window.open("", "_blank", ...)`, and writes a Password tips heading and text into it.
    - It opens a window because the card allows "moves focus or opens a new view". A field that moved focus away on focus couldn't be typed in, which would also seed a 2.1.1 failure. With the window, focus stays on the field, so it can still be typed in, and 3.2.1 is the page's only defect.
    - The window is `about:blank`, since the fixture server serves only `index.html`.
    - It opens on every focus, so the walk's replay sees it again (decision #96).
  - fx-84: a form of its own before the sign-up form's status region, with a labelled Plan select (Free, Team, Business). A `change` listener calls `form.submit()`, so an arrow key loads `index.html?plan=team` with no button pressed (3.2.2, suspected, no description).
    - The select has a form of its own so that the submit sends no sign-up field in the URL. The probe keeps no URL, but a password in a query string shouldn't be a habit of the fixtures.
    - Plan is not a WCAG input purpose, so 1.3.5 doesn't apply. The select is styled like the text fields (a 3.62:1 border, about 46 px tall), so 1.4.11 and 2.5.8 pass it.
  - fx-85 (correct): fx-84 with no `change` listener and an Apply plan submit button after the select (G80). The choice is sent only when the button is pressed.
    - Apply plan is another button, so it gets an open-dialog and a dialog-focus flow. Its press loads the page again, no dialog opens, and both flows complete with no finding.
- **Recorded answers.** fx-84 and fx-85 add names the 2.4.6 model pass is asked about. Their two answers were recorded with `record_answers`, and every question came back `meets`. fx-83 adds no name to the page, so it asks fx-01's questions.
- **Tests that used test rules.** `context.test.ts` and `context.browser.test.ts` keep their own rule objects, so a later rule version doesn't move them. A new registration test judges a hand-built observation with the kb rules and the severity map. The audit test of the `inputs` probe now also checks that 3.2.2 passes with the probe and is not tested without it.

## The frozen fixtures

Before the rules were registered, the Tab walk and the input-change probe ran over every page at 1280 by 800 (`packages/capture/test/inputs.browser.test.ts`). Then both checks, with the kb rules, ran over every page at 1280 and at 1440, with identical verdicts at both sizes.

- No frozen page changes the context on focus or on input.
- Each page with a checkbox has it changed and put back, and no control is skipped.
- Two frozen pages give a new inconclusive, both for 3.2.1: fx-34 and fx-35, whose form is in a frame. The watch doesn't see focus moves in a frame, and the rule says so.
- Those two pages have no select, radio group or checkbox in the top document, so 3.2.2 gives them no result.

No frozen fixture fails a new rule (decision 0007). The only new failing verdicts are on fx-83 (3.2.1) and fx-84 (3.2.2).

## Review of PR 302 (the engineer's choices)

- **A native modal dialog.** A dialog opened with `showModal()` makes the page behind it inert, so the tree captured with it open leaves those elements out, and Tab can't leave it.
  - The walk keeps its tree from before such a dialog. A change and its stop are cited in it when the view no longer has them: the tab-sequence probe's `behindModal`.
  - Tying a change into such a dialog to the stop. Round 2 replaced the first approach, which took a dialog that opened again after Escape for the change made again, so a repeating page timer read suspected.
    - The watch notes a focus event that fires while another element's focus or focusin event is still being dispatched. Only that element's own handlers can cause that, since no timer runs inside a dispatch. Such a move counts at once.
    - Otherwise the walk presses Escape, which gives focus back to the element that had it when the dialog opened, and Shift+Tab right after, which takes focus off the element. A handler's pending timer may open the dialog once more; it then gives focus back to where focus was. Then the Tab press is made again as for any change.
    - The 2.5 s wait then runs with the dialog closed and focus off the element. So a page timer that opens it again, one-shot or repeating, shows itself there.
    - Escape and Shift+Tab were chosen because they are the keys a person uses, and trusted key presses.
    - A handler that opens the dialog from a timer of a few milliseconds races the probe's Shift+Tab. When the timer wins, the dialog is never closed with focus off the element, and the change reads inconclusive (not replayed). When Shift+Tab wins, the replay ties the dialog to the field and it reads suspected, which is true. Either way it is never a pass. Under load (PR 302 CI), a 0 ms timer read inconclusive in 5 of 6 runs and a 10 ms one in 3 of 6. Handlers 25 ms or more later read suspected in every run.
  - A walk that ends with a modal dialog the page opened during it still open (`endedInModal`) is never a pass: it is inconclusive, saying the walk was cut short.
    - Round 3: this asks whether any `:modal` element that wasn't open when the watch started is open, in the document or an open shadow root, not where focus is. The page behind an open modal is inert wherever focus is, so focus on the document (after Tab left a dialog with nothing more to focus, or the page blurred it) counted as a finished walk before.
    - Tested with the watch itself, with focus in the dialog, on the document, in a dialog with nothing to focus, and in a shadow root; the old focus-only check reads false on the document cases. Also on pages of 12 fields with a guard and a cookie banner's guards, a modal at 0.6 to 2.5 s, focus left in it or blurred: none passes.
  - Pages tried:
    - a load timer at 0.5, 1 and 2 s gives an inconclusive on the stop;
    - a timer that opens the dialog again whenever it is closed, every 250 ms to 2 s, is never suspected, and the walk is no pass;
    - a field's focus opening the dialog at once, or 50 to 200 ms later, is suspected on that field;
    - a 0 or 10 ms timer is suspected or inconclusive, never a pass, and a dialog that Escape can't close is inconclusive.
  - The input-change probe closes such a dialog with Escape at these points: at the start of each control, after a change, after putting a value back and after the replay.
    - So a change that opens one is judged like any other, and the page is put back.
    - A dialog Escape can't close leaves the page not put back, a test failure.
    - Pages tried: a select, a checkbox and a radio group whose change opens one at once and 100 ms later (suspected), and a page timer opening one while the probe runs (never suspected).
- **A cancelled submit.** The watch keeps each submit event and reads `defaultPrevented` when the window closes. A submit the page let happen is `submitted` ("a form was sent"), as before. One the page prevented, with no form sent, is `submitHandled`: on its own it is inconclusive in both checks, never suspected.
  - Pages tried: a select, a checkbox and a radio group that call `requestSubmit()` on a form that prevents it, and a field whose focus does. Without `preventDefault()`, the select is still suspected.
  - The pointer-cancel probe (2.5.2) counts both as a submission, as it did before, since its finding is the function a pointer press completes, not a change of context.
- **A key press that loads a new page.** `captureStep` notes a main-frame navigation request from the action onwards. When one comes, the step stops waiting for the old document's signal, waits for the new document to commit and be complete, and reads its tree with the settle signal `navigation`. Tried with server answers after 0 ms to 2 s. The dialog probes then find no dialog, as on fx-85's Apply plan button, instead of an `environment_error` from the old document going mid-read.
