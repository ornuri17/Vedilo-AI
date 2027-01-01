# @vedilo/judgment

The deterministic half of judgment (architecture brief, "Judgment"; decision 0006). It turns a run's observations into findings and coverage. It never decides what counts as a failure: each check implements one versioned rule from `kb/rules/`, and every finding goes through `validateFinding` before it leaves.

```ts
import { CHECKS, NOT_TESTED, judge } from "@vedilo/judgment";
const { findings, coverage, results } = judge({ runId, observations, checks: CHECKS, rules, severity, notTested: NOT_TESTED });
```

- **A check** (`src/checks/`) declares the rule id and version it implements and the verdicts it may emit. `judge` throws if a check emits a verdict it didn't declare, cites a criterion outside its rule, or emits a failure verdict its rule doesn't define. A unit test checks every check's declared verdicts against its rule's `requiredEvidence`.
- **Applies or not.** When a rule's `appliesWhen` or `preconditions` don't hold, the check returns nothing. When they hold but the evidence doesn't settle the verdict, it returns `inconclusive`, never a guess.
- **Folding, coverage, severity and validation** are in `src/judge.ts` and decision 0006.
- **The model port** (`src/model/`, decision 0010) is how the LLM pass asks a model: a synchronous port with record and replay, a request key, cassettes under `cassettes/`, a ledger and a guard (`kb/guards/model`). `VEDILO_JUDGMENT_MODEL` is `replay` (default, never spawns), `record` or `off`. `npm run judge:record -w @vedilo/judgment -- --requests <log>` records the requests a fixture run logged (`VEDILO_JUDGMENT_REQUEST_LOG`); `--repeat <n>` measures stability and `--check` diffs live answers against the cassettes.
- **A check that asks a model** (`usesModel: true`) builds items and calls `askStep` (`src/model/check.ts`, decision 0012): one port call per step, the model's words mapped in code to pass, suspected and inconclusive, never confirmed, a fixed confidence, and the model id, prompt version and cassette key in `assumptions`. `judge` gives it a port through `JudgeInput.model` (default: the env port). Tests on inline pages use `MODEL_FREE_CHECKS`.
- **Not tested.** Every rule has a check now, so `NOT_TESTED` is empty. A rule added before its check goes there and is reported as `not_tested` coverage.

## The checks against their rules

Each check file comments every `requiredEvidence` line where the code tests it. Below, *pass*, *confirmed*, *suspected* and *inconclusive* mean the check's verdict, and the rule text is quoted where it settles a choice.

### forms

| Rule (v1 unless noted) | Applies to | Verdicts |
| --- | --- | --- |
| `label-present` (1.3.1, 3.3.2) | Visible, enabled text inputs, selects, checkboxes and radios, once per run. | **Confirmed** when the name comes from nothing, a placeholder or a title. **Pass** for a `<label>` or `aria-labelledby`. `aria-label` passes only when the visible text just before or after the input in the tree repeats it (the accepted implementation), otherwise **inconclusive**. Any other name source is **inconclusive**. |
| `instructions-reachable` (1.3.1, 3.3.2) | Fields with an accessible description. | **Pass** only. Instruction text that isn't associated can't be attributed to an input deterministically, so the rule doesn't apply to it until milestone 4. |
| `error-described-in-text` (3.3.1) | Each field a submit left in error. | **Pass** when text identifies the field: its description, errormessage or name changed, text placed right after it in the reading stream or naming it, or a summary link pointing to its id. **Confirmed** when the submit added no text at all. **Suspected** when text was added but none identifies the field. |
| `error-associated` (1.3.1) | Fields in error with visible error text attributed to them by position or wording. | **Pass** when that text is in the field's description or errormessage, or a summary link moves focus to the field. **Confirmed** otherwise. **Inconclusive** when the submit added text that can't be attributed to one field. |
| `error-suggestion` (3.3.3), model | Each field in error whose error text the step added and `attributedField` attributes to that one field; other text doesn't apply. | One call per step asks whether the text says what to enter or how to correct it. **Pass** for `meets`, **suspected** for `does_not_meet` (the most a semantic judgment gives), **inconclusive** for `cannot_tell`, a `meets` for a shared name where one element is a link whose target is not recorded, a replay miss or any invalid answer. Decision 0012. |
| `input-purpose` (1.3.5) | Text-entry fields whose purpose is recognisable from their type and label (`src/checks/purpose.ts`, from WCAG 2.2 section 7's input purposes), never from `autocomplete`, which is what's being judged. | **Pass** when the autocomplete field token is one the purpose accepts. **Confirmed** for no token, `off`, or the wrong token. **Inconclusive** when type and label disagree. No recognisable purpose: the rule doesn't apply. |
| `redundant-entry` (3.3.7) | A step that removed or added fields, which makes it a later step of the same process. | **Suspected** when a later field asks for the purpose of an earlier filled one, is empty and nothing offers the earlier value. **Pass** when it is pre-filled or offered, or when nothing is asked again. Passwords are excluded, so confirming a new password doesn't count. A later field with the same label in the same place keeps the earlier field's semantic key, so it shows up as that field's value being emptied, and is treated as asked again. |

**A field in error** (PR B plan, decision 2) is one that is `aria-invalid`, or one that is marked visually *and* invalid by its own constraints. Marked visually means its border colour, width or style, or its background, changed during the submit. Invalid means `validity.valid` is false, or it is required and empty. Outline and box-shadow are ignored because they double as focus indicators. A valid field that gets a green border after submit is never in error; a check test pins this. Results that rest on visual marking carry the assumption and a confidence of 0.7.

### controls

| Rule (v1 unless noted) | Applies to | Verdicts |
| --- | --- | --- |
| `accessible-name` (4.1.2) | Visible, enabled elements with an interactive role, once per run. A generic element presented as a control is `role-exposed`'s concern. | **Confirmed** when the name is empty. **Pass** otherwise, since placeholder and title names are accepted. |
| `role-exposed` (4.1.2) | `roleExposedCandidates`: a non-interactive role with a click signal or a pointer cursor, outside any native control, and holding no controls (an element that holds controls is a container that delegates events, such as a framework's root). | **Confirmed** when a real pointer click changes the page (confidence 0.95 with a click signal, 0.8 with only a pointer cursor). **Suspected** when it has a click signal but the click changes nothing observable. **Pass** for an element with a click signal that exposes an interactive role. **Inconclusive** for a candidate with a click signal that was never clicked. |

### keyboard

| Rule (v1 unless noted) | Applies to | Verdicts |
| --- | --- | --- |
| `operable` (2.1.1) | Each element a step had to reach by keyboard: every field filled, and every submit control. | **Pass** for a native control reached with Tab whose Enter changed the page (a change in a field's appearance counts). **Inconclusive** for a custom control reached by keyboard, because pass needs keyboard and pointer to be compared, and for a native one whose Enter changed nothing. When Tab can't reach the target: if Enter in a field completed the step, the target isn't needed and the rule doesn't apply. **Confirmed** when only the pointer performs the step, and for a required field Tab can't reach. Both carry `blocksKeyboardCompletion`, which escalates severity to critical. **Inconclusive** when the pointer doesn't change the page either. |
| `no-trap` (2.1.2) | Each dialog a button opened, after the trap probe. | **Pass** when Tab, Shift+Tab, Escape, or Enter or Space on a control inside moves focus out or closes it. **Confirmed** when nothing does and no visible text inside names another key (escalated to critical). **Inconclusive** when such text exists, or when focus wasn't inside to begin with. |

### focus

| Rule (v1 unless noted) | Applies to | Verdicts |
| --- | --- | --- |
| `order` (2.4.3) | The tab sequence, and focus after a keyboard action on a submit or dialog opener. Where a pointer click leaves focus is the pointer's doing, so steps the pointer performed are left out. Results are page-wide. | Sequence: **suspected** when a positive-tabindex stop is reached before a stop earlier in the page, or when landmarks are first reached in a different order from the page's (the footer before the form). **Inconclusive** when a stop has no on-screen position. **Pass** otherwise. After an action: **suspected** when focus falls to the document because the action removed the focused element. **Pass** when focus stays on the control acted on, moves to the first field in error, or moves into content the action added (an error summary, a dialog). **Inconclusive** for any other destination, since judging whether it is "unrelated to the action" is semantic. |
| `visible` (2.4.7) | Each focus-style probe from the traversal. | **Suspected** when neither the computed style nor the screenshot changed. **Pass** when both changed. **Inconclusive** when only one changed, or when the screenshots couldn't be compared (`screenshotChanged: null`). Null is no evidence either way and is never a pass; a unit test runs it through `judge` and checks the finding and the coverage entry. |
| `not-obscured` (2.4.11) | Each obscured probe from the traversal of a freshly loaded view, so no overlay was opened by the user, when the view shows fixed or sticky content. The overlay's own controls are skipped. | **Confirmed** when every sampled point is covered and the cover is opaque. **Inconclusive** when it is fully covered by something translucent. **Pass** when any point isn't covered. |

### reading, auth and status

| Rule (v1 unless noted) | Applies to | Verdicts |
| --- | --- | --- |
| `reading.meaningful-sequence` (1.3.2) | Each control's description, errormessage, `aria-labelledby` label, and a native label read apart from it, once per pair. | **Suspected** when that text is read after a control (its own, or the action after it) but shown above it on screen. **Pass** otherwise. **Inconclusive** when a position is missing. |
| `auth.paste-allowed` (3.3.8) | Password and one-time-code inputs, by type, label or autocomplete token. | **Pass** when pasted text appears. **Suspected** when paste leaves the input unchanged. **Inconclusive** without a clipboard. |
| `status.message-announced` v2 (4.1.3) | Submit steps. A message is the visible text the step added or changed, grouped by the outermost content the step added around it, or by its container when only the text is new. Results are page-wide. | See below. |

**Status messages, operationally** (decisions 0006 and 0008). Each message gets the first verdict that applies:

1. **Pass** when focus moved to the message or into it, or to a control whose description holds it. These are the rule's pass evidence, and 4.1.3 covers only messages not given focus.
2. **Pass** for every other message in an update that moved focus this way. For example, an error summary takes focus while unlinked inline errors appear: the update is announced by the focus move. Focus on the first field in error, whose description holds its error, is the rule's accepted implementation and passes the same way.
3. **Pass** for a message inside a live region or status-like role that existed before the message.
4. **Pass** for error text attributed to a field the update left in error, when another message in the same update changed inside a live region that existed before it. An example is an alert counting the errors beside inline errors (v2, decision 0008).
5. **Inconclusive** where the rule doesn't decide:
   - **The live region was added in the same step as its message.** The pass line wants the message inside a live region "when it changes", and its accepted implementation wants a container that exists before the message.
   - **Another message in the same update changed inside a live region, and this one didn't, and it isn't error text for a field in error** (what remains of decision 1 of the PR B plan). The rule doesn't say whether that update is one message or several.
   - **The submit replaced the form's fields with new ones.** The rule doesn't say whether a new view's text is a status message.
   - **No message appeared** within the settle budget, even after the retry. This is the rule's own `inconclusiveWhen`.
6. **Suspected** otherwise: no live region or status-like role is around the message, and focus didn't move to it or to a control it describes.

The per-criterion inconclusive rates are in `benchmarks/m2/README.md`. v2's citation is in decision 0008. The new-view case is still open.

### labels

| Rule (v1 unless noted) | Applies to | Verdicts |
| --- | --- | --- |
| `labels.descriptive` (2.4.6), model | Every named control and heading, in the first view the run sees it visible in, grouped by name: one item per name, with every element that has it (role, tag, type, name source, form, link target, nearest heading). A link target other than a fragment is "not recorded" (capture drops it). Options and unnamed controls are left out, and so is anything in a CAPTCHA's challenge (`guard.auth-walls`). | One call per view with new names asks whether each name describes its topic or purpose, with elements that share it doing the same thing. No list of vague names in code. One result per name, so one finding per shared-name group. **Pass** for `meets`, **suspected** for `does_not_meet`, **inconclusive** for `cannot_tell`, a `meets` for a shared name where one element is a link whose target is not recorded, a replay miss, an invalid answer, or a view above the guard's questions or bytes per call. Decision 0013. |

### hover

| Rule (v1 unless noted) | Applies to | Verdicts |
| --- | --- | --- |
| `hover.content-on-hover` (1.4.13) | Each `hover-content` probe result: content that appeared when the pointer moved onto an element or Tab focused it (capture's `hover.ts`, decision 0041). | **Suspected** when the content went by itself with the pointer or focus left in place, went when the pointer moved onto it, or wasn't hidden by Escape while it covers other content. **Inconclusive** when it stayed once the pointer left (nothing ties it to the element), when Escape didn't hide content that covers nothing, or when a condition couldn't be tested. **Pass** when it stayed, stayed with the pointer on it (pointer only) and Escape hid it. Never confirmed: the cap is suspected. Decision #145. |

### widgets and tables

| Rule (v1 unless noted) | Applies to | Verdicts |
| --- | --- | --- |
| `keyboard.widget-keys` (2.1.1) | Each `widget-keys` probe result: a tab list, listbox, ARIA combobox or menu button reached with Tab, its navigation keys pressed (capture's `widgets.ts`, decision 0059). | **Suspected** when Tab goes round the page without reaching the widget, or some of its items are neither Tab stops nor reached by its keys. **Inconclusive** when the Tab walk hit its cap, focus couldn't be put back on the widget, an opener opened nothing, or a combobox's arrows reached none of its options. **Pass** when every item is reached. Never confirmed: the probe presses the common keys only. |
| `focus.dialog` (2.4.3) | Each `dialog-focus` probe result: a dialog Enter opened from its opener, then Escape (capture's `dialog.ts`). | **Suspected** when focus stayed outside the modal dialog, or Escape closed it and focus didn't go back to the opener. **Inconclusive** for a dialog that isn't modal, or one Escape doesn't close. **Pass** otherwise. The cap is suspected. |
| `controls.state-exposed` (4.1.2) | Each `widget-keys` result for a listbox, or a combobox or menu button whose popup opened. | **Suspected** when the opener exposes no expanded true while open, still expanded true once Escape closed it, or the keys restyled items with none exposed as current. **Inconclusive** when the keys changed nothing. **Pass** otherwise. Never confirmed: the probe presses the common keys only. |
| `tables.structure` (1.3.1) | Each element with an explicit role of table, grid or treegrid, once per run. | **Confirmed** when a row holds content outside cell, gridcell, columnheader and rowheader roles. **Inconclusive** with no rows. **Pass** otherwise. |

All four are in `CHECKS` since their rules are in `kb/rules` (issue #161).

| Rule | Judges | Verdicts |
| --- | --- | --- |
| `flash.three-flashes` (2.3.1) | Each `flash-record` probe result: the view recorded for 1 s, or 10 s when something changed, with its general and red flashes counted per second (capture's `screencast.ts` and `flash-math.ts`, decision #102). | **Confirmed** when more than three general or red flashes in one second flash together over more than a quarter of a 341 by 256 px field. **Inconclusive** when parts of the view flash that often over that much of a field but not together, as moving content does. **Pass** otherwise, which judge() turns into not tested with the window recorded, because 2.3.1 is a no-pass criterion (decision 0054). In `CHECKS` since its rule is in `kb/rules` (issue #173). |
| `media.*` (1.2.1 to 1.2.5) | Each audio and video element in the view facts' `media` group (capture's `media.ts`, decision #172), read by the `view-facts` probe that every initial-state flow runs: whether it has sound and a picture, its text tracks, and the links, buttons and ARIA references near it. One check per rule: `alternative-present` (1.2.1), `captions-present` (1.2.2), `description-or-alternative` (1.2.3 and 1.2.5), `audio-description` (1.2.5 alone) and `live-captions` (1.2.4). | **Suspected** when nothing near the element may lead to what the rule asks for, one per element. **Inconclusive** for a candidate near it, sound or picture unknown, subtitles only or a decorative look, folded to one per page. **Pass** for a captions or descriptions track, which judge() turns into not tested, needing a person, because the criteria are no-pass (decision 0054); 1.2.1 has no pass. In `CHECKS` since their rules are in `kb/rules` (issue #179). |
| `timing.meta-refresh` (2.2.1) | The view facts' `refresh` group (capture's `refresh.ts`, decision #172), read by the `view-facts` probe: the meta refresh the browser acts on, its delay, and whether it redirects or reloads. | **Confirmed** for a delay above 0 and below 20 hours, a redirect (W3C failure F40) or a reload (F41). **Pass** for a delay of 0 or of 20 hours or more, which judge() turns into not tested, needing a person, because 2.2.1 is a no-pass criterion (decision 0054). Nothing on a page with no meta refresh. In `CHECKS` since its rule is in `kb/rules` (issue #180). |
| `timing.page-timer` (2.2.1) | Each `clock-advance` probe result (capture's `clock.ts`, decision #103), the last step of every initial-state flow: the page loaded again with a fake clock and its own timers moved forward up to 20 hours, stopping at the first navigation, dialog, alert or cleared field. | **Suspected** for a navigation, or a dialog the model reads as out of time with no way to extend (one question per step, prompt `page-timer-1`). **Inconclusive** with no model answer, or when only a field was emptied. **Pass** when nothing changed in 20 hours, or for a dialog that offers more time or isn't about time, with the reason that the probe stopped there; judge() turns it into not tested, needing a person. In `CHECKS` since its rule is in `kb/rules` (issue #180). |
| `forms.error-prevention` (3.3.4) | Each `consequence` probe result (executor's `consequence.ts`, decision #104): the buttons, links and menu items on a view whose name gets a pay or delete floor from the risk guard, and the submit of a form with a card field, with their form, its checkboxes and their `aria-haspopup`, read once per view state and never pressed. | **Suspected** when the model, asked once per tagged view on the names and roles as quoted data (prompt `error-prevention-1`), says a control commits money, a legal agreement or a change to stored data with no review, confirmation checkbox or undo shown. **Inconclusive** with no model answer, on cannot tell, or when `aria-haspopup` couldn't be read. **Pass** when every control opens a popup or is in a form with a checkbox (no question asked), or when the model says nothing is committed or a review is shown, with what was seen; judge() turns it into not tested, needing a person, because 3.3.4 is a no-pass criterion. In `CHECKS` since its rule is in `kb/rules` (issue #181). |

## Tests

- `test/*.browser.test.ts`: every check on small inline pages written from its rule, never from fixtures, driven through the real capture probes and observation builders. Every verdict a check can emit is covered, and every page's observations are also judged with all the checks, so `validateFinding` runs on every finding.
- `test/checks.test.ts`: the check contract, the null focus comparison, mixed focus evidence, a missing clipboard, visual error marking, and which activation counts as the one acted on.
- `test/model/check.test.ts`, `test/error-suggestion.browser.test.ts` and `test/descriptive.browser.test.ts`: the seam and the 3.3.3 and 2.4.6 checks with a fake provider, each with an injection test. `test/model/cassette-files.test.ts` checks every committed cassette; `test/cassette-coverage.browser.test.ts` pins which checks ask a model to the benchmark's `MODEL_JUDGED_RULES`. A cassette the fixtures need and the repository lacks (or holds stale) fails the fixture suite's own run, which names it (decision #239).
- `test/judge.test.ts`: folding, coverage, severity escalation, stable ids and contract violations.
