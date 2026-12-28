# 0017 — `audit(page, { probes })`: opt-in keyboard and paste probes, focus restore, screenshots off

Date: 2026-12-28 · Status: Agent-decided (engineer, issue #33, feature A card 4 of 5; technical plan in #22, "Card 4")

**Decision.** `audit(page)` takes `probes: ["keyboard"]`, `probes: ["paste"]` or both. Without `probes` nothing changes: no input is sent. Each probe runs only after the view has been recorded as it was. After each probe, focus goes back by Tab only and the scroll position is restored. `result.probes` says whether focus, scroll and field values were put back, and the result's message says so when one wasn't. Screenshots stay out of the report folder unless `screenshots: true` is set.

## Choices

- **Keyboard probe.**
  - `observeTraversal`, as the harness uses it, gives focus order (2.4.3), focus visible (2.4.7) and focus not obscured (2.4.11).
  - Then the trap probe (2.1.2) runs on each modal dialog that is already open: a `dialog` or `alertdialog` with the modal state and a box on screen (`openModalDialogs`, outermost only). It runs through the new builder `observeOpenDialog`. If focus isn't inside the dialog, Tab first moves it to the dialog's first control.
  - The trap probe presses Tab, Shift+Tab and Escape, then Enter and Space on the controls it reached. So Escape may close the dialog, and Enter or Space may press a control in it. This is in the `probes` doc comment and in `audit/src/probes.ts`. The README (card 5) should say it too.
  - As in `observeDialog`, the observation's view is the dialog as the probe found it. The check needs the dialog in that view, and a dialog closed by Escape would otherwise give no verdict.
  - With no open modal dialog, `no-trap` is `not_tested` with "needs a modal dialog that is open when audit is called…". It is never left out silently.
  - A dialog that was open when audit was called but closed during an earlier probe (another dialog's Escape) also makes `no-trap` `not_tested`, with "…closed during an earlier probe, before its trap probe could run". Agent-decided, engineer, PR #43 round 1 (reviewer's nit).
  - The keyboard probe meets the `keyboard` and `keyboard-focus` needs.
- **2.1.1 stays `not_tested`** with the existing `tab-reach` reason, "needs the target reached with Tab and then activated, which audit doesn't do". The card proposed "needs a step with via keyboard". But decision 0016 found that `auditStep` with `via: "keyboard"` doesn't meet 2.1.1 either, because it can't know how the test focused the element. That reason would send a team to a step that still leaves 2.1.1 untested.
- **Paste probe.**
  - It runs on password and one-time-code fields only. They are chosen by the rule's own applicability, `pasteApplies`. It is now exported from `judgment/src/checks/auth.ts` and the check uses it too, so the two can't drift apart. Pasting into other fields would only add side effects, because the check judges none of them.
  - A field is probed only when it is empty. Emptiness is read in the page by `fieldValueFacts`, which returns `empty` and a short digest, never the value.
  - `observePaste` runs `pasteProbe`, which does Ctrl+A, Backspace, then paste. Once focus is confirmed on the field, it does Ctrl+A and Backspace again, so the field is empty as before. The clipboard keeps the probe's text. It isn't restored, because that would mean reading the team's clipboard.
  - A field with a value makes the rule `not_tested` with "…runs only on empty fields because it would delete the value", even when another field was probed (the same pattern as 0016's unfollowed links). With no such field at all, the reason is "no empty password or one-time-code field in the view to paste into".
  - **A field Tab can't reach is `inconclusive`, never a suspected failure.** Agent-decided, engineer, PR #43 round 1. The reviewer found that a password field with `tabindex="-1"`, or behind a scripted modal that keeps Tab inside, came out as a suspected 3.3.8 failure: `pasteProbe` never focused it, so it never pasted, and the check read "not pasted" as "paste refused". The paste probe result now has `reached`, and the check (`checks/auth.ts`) answers `inconclusive` with "Tab couldn't reach … so nothing was pasted into it" when it is false. The rule's required evidence for either verdict is a paste that happened, so this needs no new rule version. It is fixed in the check, not in audit, so the harness's `fill-view` paste probe gets the same fix. Inconclusive rather than `not_tested`: the field was found and tried, and the coverage entry keeps it visible. The full fixture suite at both viewports has 0 regressions.
- **Putting the page back.**
  - Focus: `returnFocus` (in `capture/src/focus.ts`) presses Tab until the element that had focus before, or the document, has it again. It stops after one full round. An element Tab can't reach, such as one with `tabindex="-1"` or one a probe removed, gives `focusRestored: false`. It never falls back to `element.focus()` (CLAUDE.md: act through `page.keyboard`).
  - Scroll: `window.scrollTo` with `behavior: "instant"`, the measurement step the traversal already used, which moves no focus. Only the window's scroll is restored, not that of inner scroll containers.
  - Field values: digests of every field before the first probe and after the last are compared, and `fieldsRestored` is false if any differs. A probe can't undo what the page itself does on blur, such as showing a validation error. It only reports values.
  - `result.probes` is `{ ran, focusRestored, scrollRestored, fieldsRestored }`. When one is false, the message ends with "The probes couldn't put back focus." (or the scroll position, or the fields' values).
- **Judging.** View rules are judged on the view observation only. Probe rules are judged on the probes' observations only (scenarios `keyboard-traversal`, `open-dialog` and `fill-form`, as in the harness). So a view rule never sees a page a probe changed. The two results are concatenated. Rule ids differ, so no finding or coverage entry collides.
- **Navigation during a probe.** Enter on a link in a dialog can navigate. The `framenavigated` watch now covers the probes too, and such a call is an `environment_error` TestFailure that says a key the probe pressed may have followed a link.
- **Probe names** are checked before anything else, so a typo throws (`unknown probe "keybaord"`) before the report folder is touched. `auditStep`'s `probes` stays `"keyboard"` only (follow summary links). Its type is now `Extract<ViewProbe, "keyboard">`.
- **Screenshots.**
  - The store each call gets is wrapped by `screenshotGate` (`audit/src/scrub.ts`). With screenshots off, which is the default, its new optional `accepts("screenshot")` returns false. `keyboardTraversal` asks before storing a shot. It still takes and compares the shots in memory, so focus-visible verdicts don't change, but no PNG is written and no finding cites one.
  - A screenshot stored without asking is refused with an error rather than dropped behind a fake reference. A reference to a file that was never written would break "every finding cites evidence that exists".
  - The harness's stores have no `accepts`, so the harness is unchanged.
- **Shared plumbing.** `fieldStates` and the new `fieldValueFacts` share one helper (`perField`) instead of two copies of the CDP code.

## How it is tested

- `packages/audit/test/probes.browser.test.ts`, on inline pages:
  - A form with an onblur validator, a field with a value, a typed password, an empty one-time-code field, a sticky header, and scroll and focus set by the test. After the keyboard probe, focus, scroll and every value equal what they were. Focus order, focus visible and not-obscured have outcomes. `no-trap` is `not_tested` with the dialog reason, and 2.1.1 with its reason.
  - Focus on the document is put back on the document.
  - A native modal `<dialog>` that is already open, with its own onblur validator and fields, under both probes. The dialog stays open, focus returns to the button that had it, values and scroll are unchanged, `no-trap` passes, and paste reaches only the empty code field.
  - A scripted modal that closes on Escape and removes the focused button gives `no-trap` a pass, `focusRestored: false`, and the message names it.
  - Paste: it reaches only empty password and one-time-code fields (paste events recorded by the page). Fields with a value get no paste event and keep their value, and the rule is `not_tested` with its reason.
  - The report folder: with both probes on, there is no PNG and no screenshot folder, and the typed password appears in no file. With `screenshots: true`, focus PNGs are written.
  - An unknown probe name throws.
- `packages/audit/test/probes.test.ts`: probe names, the gate and the restore sentence.
- Card 1's event-recording test (no `probes`, no input) still passes unchanged.
- `npm run typecheck`, `npm test`, `npm run test:browser` and `npm run bench -- validate` pass. `npm run fixtures:run` at 1280×800 and 1440×900, scored against `benchmarks/m3/scorecard.json`, gives every target PASS with 0 regressions. `fixtures/` is unchanged.

## Not done

The CLI and README (card 5). Blurring screenshots (milestone 6). The trap probe on widgets other than an open modal dialog, and restoring inner scroll containers or the clipboard.
