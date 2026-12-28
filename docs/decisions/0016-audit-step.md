# 0016 — `auditStep(page, act)`: judge an action the team's own test performs

Date: 2026-12-28 · Status: Agent-decided (engineer, issue #32, feature A card 3 of 5; technical plan in #22, "Card 3")

**Decision.** `auditStep(page, act, options?)` records the view, runs the team's `act` once, records the view after the step settles, and judges the step. Each call is one flow (`audit-<n>`), with the new scenario `team-step`, and it is added to the test's report folder like an `audit` call. `act`'s error passes through unchanged and nothing is recorded. Where focus went after the step (2.4.3) is judged only with `via: "keyboard"`. An error-summary link is pressed only when `probes` includes `"keyboard"`, and an unfollowed link is never a confirmed failure.

## Choices

- **The builder** is `observeStep` in `packages/capture/src/observe.ts`, next to `observeActivation`. It reuses `captureStep`, `fieldStates` and `fieldStyleProbes`. Two parts of `observeActivation` are now helpers both builders share: the field-restyle response (`respondedFields`) and finding error-summary links (`summaryLinks`). `observeActivation`'s output is unchanged.
- **Nothing recorded for a step that throws.** `observeStep` takes a `contextFor()` callback that it calls only after `act` returns. A step that throws therefore takes no flow id and no step id and stores no evidence, and the session's call count doesn't move. `captureStep` now stops the settle watcher (`disarmSettle`, new in `settle.ts`) before it rethrows the error of an `act` that threw. Before this, a throwing action left a MutationObserver and a `focusin` listener on the page. The harness's actions never throw there, so its behavior is unchanged.
- **`act` always runs exactly once.** If the page can't be captured before the step (a browser other than Chromium, a closed page, a capture error), `auditStep` still runs `act`, so the team's test goes on as written, and returns an `environment_error` TestFailure. If `act` then throws, its error passes through. A missing test name throws before `act`, like `audit`.
- **`via`.** The activation probe records the element that had focus before `act`.
  - With `via: "keyboard"` and something focused, it records `via: "keyboard"` on that element, and the observation's target is that element. The caller vouches that it acted there.
  - Otherwise (unknown, `"pointer"`, or `"keyboard"` with focus on the document) it records the new `via: "external"`. `actedKey` returns undefined for it, as it does for `pointer`.
  - `via: "pointer"` sets the step's action type to `pointer` and nothing else. It is not recorded as a pointer probe, because the harness records a pointer probe only when its own keyboard attempt failed, and judgment reads it that way.
- **2.4.3.** `rule.focus.order`'s need is now `keyboard-focus`, met by a step recorded via keyboard. Card 4's keyboard probe must meet it too, since the Tab sequence is the rule's other half. Without it the rule is `not_tested` with the reason "needs focus moved by keyboard: the opt-in keyboard probe, or auditStep with via: "keyboard" from a focused element". `audit(page)` gives that reason too now, instead of the keyboard probe's.
- **Status messages and focus.** For an `external` step, `message-announced` treats focus as moved only when it ends somewhere other than where it was before the step (`diff.focus.from`), not "anywhere at all", which is what an undefined `actedKey` gave. So focus that stayed on the button is not read as a move to a control whose description holds the message. Keyboard steps compare with the element acted on, as before.
- **2.1.1 stays `not_tested`.** `keyboard.operable` needs a target reached with Tab and then activated. auditStep doesn't know how the team's test focused the element (Tab, or `locator.focus()`), so recording "reached with Tab" would be a guess. Its need is the new `tab-reach`, which nothing meets yet: "needs the target reached with Tab and then activated, which audit doesn't do". The plan expected `via: "keyboard"` to cover it. This narrows that.
- **Error-summary links.** Pressing Enter on a link is input, so in `auditStep` it is off unless `probes` includes `"keyboard"`. With it off, each link the step added that points at a field is recorded as a `summary-link` probe with `skipped: true` (an optional field added to the shared probe type). `error-associated` gives a field in error no verdict when its text isn't in the field's description and its only possible pass is a skipped link. That means not run, never a confirmed failure. auditStep then lists `error-associated` as `not_tested` with the reason "an error summary links to a field in error, and following the link needs the opt-in keyboard probe…". The harness never records a skipped link, so its verdicts are unchanged.
- **`error-described-in-text`** runs in auditStep: it needs `step`, which a step meets. So do `error-associated`, `redundant-entry` and `message-announced`. `error-suggestion` stays `not_tested` (model).
- **The view rules run too**, on the view after the step, since the step meets `view`. Each call is judged on its own observation, as for `audit`.
- **The `team-step` scenario** is `TEAM_STEP` in `packages/shared/src/scenarios.ts`, with the type `ObservedScenario = Scenario | "team-step"`. It is kept out of `SCENARIOS`, which plans and `expected.json` entries name. Adding it there would let a fixture expect a scenario no plan carries out. It would also break the typecheck of the harness's planner (`Record<Scenario, …>` under `fixtures/`, which this card can't edit). Observations, coverage entries and the report already take any scenario string. `AuditResult.flow.scenario` is now an `ObservedScenario`.
- **The executor's trace** never sees `external`. `focusOf` in `executor/src/run.ts` skips it, so the trace's `focus.method` type is unchanged.

## Every use of `SUBMIT_SCENARIOS` (`team-step` added)

`SUBMIT_SCENARIOS` is used directly in one place and through `submitAttempts` (a submit scenario with an activation recorded) in four checks. A team step is judged as a submit attempt. So auditStep is for actions that submit or advance a form, and the README (card 5) should say so. On any existing input nothing changes, because no harness, executor or fixture observation has the scenario `team-step`. The parity test shows this, and so does the benchmark below.

| Use | What a team step gets | Note |
| --- | --- | --- |
| `focus.ts` `focusOrder`, the "focus after an action" half | Judged when the step was recorded via keyboard. An `external` step has no `actedKey`, so it gets no result | Matches the card: 2.4.3 is `not_tested` unless `via: "keyboard"` |
| `forms.ts` `errorDescribedInText` (via `submitAttempts`) | Judged as after a submit: fields the step left in error, and the text that describes them | A step that marks no field gives no result |
| `forms.ts` `errorAssociated` (via `submitAttempts`) | Judged as after a submit, plus the skipped-link case above | Same |
| `status.ts` `messageAnnounced` (via `submitAttempts`) | Text the step added or changed is judged as a status message | The precision risk of a team step. The rule's assumption "text that appears after a submit reports its result" is wrong for an action that isn't a submit, such as opening a menu with new text. The finding is `suspected` (confidence 0.7) and never confirmed. It is why auditStep is documented for submits |
| `error-suggestion.ts` `errorSuggestion` (via `submitAttempts`) | Not run: it asks a model, and auditStep has no model | Would be judged as a submit if card 6 adds the model |

## How it is tested

- `packages/audit/test/parity.browser.test.ts` now has two halves, and the harness runs once per fixture for both.
  - The first half is card 1's view parity, unchanged.
  - The second half reruns the harness's empty, invalid and valid submit on every fixture where it went by keyboard. The page is filled the way the harness fills it and the submit control is focused with Tab. Then `auditStep(page, () => page.keyboard.press("Enter"), { via: "keyboard", probes: ["keyboard"] })`. Its findings and coverage outcomes for the step rules (`focus.order`, `error-associated`, `error-described-in-text`, `redundant-entry`, `message-announced`) equal the harness's for that submit step, judged alone.
  - A valid submit that moves to the next view is recorded by the harness under `<flow>/next-step`, so the harness step is looked up by flow.
  - No fixture is edited.
- The same file covers fx-05: an error summary whose links move focus to their fields, with the probe off. No field is confirmed as failing `error-associated`, the rule is `not_tested` with the link reason, and `error-described-in-text` passes.
- `packages/audit/test/step.browser.test.ts`, on inline pages:
  - An `act` that throws passes its own error (or non-Error value) through, records no call, writes nothing to the folder, and leaves no settle watcher running. The next call is `audit-1`.
  - `act` runs once.
  - 2.4.3 is `not_tested` for an unknown step, a pointer step, and a keyboard step with nothing focused, and judged (pass) for a keyboard step from the focused button.
  - With the probe off, summary links that don't move focus aren't pressed and aren't confirmed. With `probes: ["keyboard"]` they are pressed and confirmed.
  - 2.1.1 is `not_tested` with its reason.
- `packages/judgment/test/checks.test.ts`, on hand-built observations:
  - `actedKey` and `focusOrder` on an `external` team step.
  - `message-announced` doesn't pass a message because focus "moved" to the button it stayed on.
  - `error-associated` gives no verdict for a skipped link, and still confirms or passes a followed one.
- `needs.test.ts` checks the new reasons.
- The benchmark: `npm run fixtures:run` at 1280×800 and 1440×900, scored against `benchmarks/m3/scorecard.json`. 0 regressions, every target passes, and `fixtures/` and `fixtures/fixtures.lock.json` are unchanged.

## Not done

The keyboard and paste probes, focus restore and screenshots (card 4). The README and CLI (card 5). A model pass for `error-suggestion` (card 6).
