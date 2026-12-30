# A change-of-context record, an input-change probe, and their checks for 3.2.1 and 3.2.2

Date: 2026-12-30 · Status: Agent-decided (tech lead on #70, "Card 5"; engineer, issue #96, the choices marked as the engineer's). Feature H (#70), card 5. The rule files, the spec rows, the fixtures, the planner's step (`input-change` in `fill-form`), the `NEEDS` entries and the registration in `CHECKS` are card 9, which Or merges.

**Decision.**

- **A record of a change of context.** `ContextChange` in `packages/shared/src/observation.ts`. It goes on a Tab stop (`stops[].contextChange`) and on each change of the new probe, and only when something happened, so a result where nothing happened has exactly the fields it had before.
- **The watch.** `packages/capture/src/context.ts` records four things:
  - the URL changed, and whether a new document loaded;
  - a new page or popup opened;
  - focus moved without a key press;
  - a form was submitted.
- **The tab sequence.** The tab-sequence probe watches each stop until the next Tab.
- **A new probe.** `input-change` (risk `submit`) in `packages/capture/src/inputs.ts`. It changes each select, radio group and checkbox by keyboard, records what that did, and puts the value back.
- **The checks.** `packages/judgment/src/checks/context.ts` exports `CONTEXT_CHECKS`: `rule.context.on-focus` (3.2.1) and `rule.context.on-input` (3.2.2). They aren't in `CHECKS`, because `judge()` throws for a check whose rule isn't loaded. Both emit at most suspected, the cap the tech lead proposed on #70.
- **In audit.** `inputs` is an opt-in probe, with the `Need` value `inputs` and the `PROBE_REASONS.noInputControl` line.

## Choices from the plan (tech lead)

- The record is optional and set only when a change happened, so the fixtures' results stay byte-identical.
- The tab-sequence edit stays small. The probe's result is unchanged when nothing happened.
- `input-change` carries submit risk, so the executor's guards (auth wall, risk) apply before it runs. In `audit` it stays opt-in.
- No model call. Text inputs aren't changed.

## The engineer's choices

- **"Steps" means the probe's changes.** The card puts `contextChange` "on Tab stops and steps". It is on each change the input-change probe makes, not on every executor step. Watching every step's action would touch every observation builder, and the card keeps text inputs out.
- **How the watch sees each part.** It is put on before the key and read after it.
  - URL and new document: from Playwright's request events. A navigation request of the main frame is a new document. A URL the page changes itself (a fragment, the history API) is `newDocument: false`. No URL is kept, only whether it stayed on the same origin.
  - Popups: from Playwright's `popup` event. The watch closes each popup it sees.
  - Focus and submits: two listeners on `window`, `focus` and `submit`, in the capture phase. They push to a log the probe holds as a remote object, so no global is set and nothing is dispatched. They use `focus`, not `focusin`, because a page's own `onfocus` runs before `focusin` fires. Only `focus` in the capture phase logs the element Tab landed on before a handler moves focus on.
  - A form submitted: a submit event, or a main-frame navigation that posts. `form.submit()` fires no submit event, so a form sent that way by GET shows only as a new document.
- **Focus moved without a key press.** The element focus is to stay on depends on the key:
  - after Tab, or an arrow in a radio group, it is the first element focused after the key;
  - after Space or a select's arrow, it is the control itself.

  Focus that went somewhere else afterwards is recorded, from that element to where it went: the root's key when it went to the document, null when the element isn't in the tree. It counts both when a handler moves focus inside the key press and when it moves focus a moment later. Focus that moves into the element it landed on isn't a change: a container that passes focus to its first child keeps it inside.
- **Where the tab sequence checks.** It checks each stop right before the next Tab, after the stop's own reads. The tab sequence adds no wait, so its timing and results don't change. One cost: a page that moves focus later than those reads take is seen at the next stop. The cap at suspected covers that.
- **Focus sent to the document on landing.** A field that blurs itself on focus leaves focus on the document. The walk used to read that as Tab leaving the page and stopped. When the log shows that a Tab put focus on an element, that element is now a stop with the change, and the walk goes on.
- **A Tab that loads a new document.** Chromium holds the key press until the new document is in. By the time the probe can read focus, the old page and its log are gone, so the change can't be tied to the field that had focus. It goes on the sequence as `lastPressChange`, and the walk ends there. The 3.2.1 check reports it for the page and names the stop before it. If the probe did read focus first, the change goes on that stop. Either way it is recorded once, and the walk stops, since the rest would be on another page.
- **The input-change probe.**
  - Each select (a `<select>`), radio group and checkbox, native or ARIA, that is visible and enabled in the top document is reached with Tab.
  - It is changed with one key:
    - Space on a checkbox;
    - ArrowDown on a select, or ArrowUp when the select is on its last enabled option;
    - ArrowDown on a radio group, from the radio Tab lands on, which is the checked one.
  - It waits 300 ms and reads what changed. Then it reaches the changed control again by Tab, presses the opposite key, and checks that the value is back.
  - At the end it puts focus back by Tab and restores the scroll position. Then it checks every field's value digest, every control's checked state or selected options, focus and scroll.
  - A page that isn't back throws `the input-change probe couldn't put the page back: ...`, and the executor records `environment_error`.
  - Each change of context gets the tree after the change as evidence (`<flow>-<step>-input-change-<n>.json`).
- **Nothing that can't be put back.** A value no key can put back is never changed. It is listed in `skipped` as `cannot-put-back`:
  - a radio group with nothing checked (no key unchecks a radio);
  - a select on a disabled option, on none, or with more than one selected;
  - a select with no other option to move to;
  - a checkbox in the mixed state.

  Other reasons in `skipped`:
  - `not-reached`: Tab doesn't reach the control;
  - `cap`: the control is past the cap of 20 (a radio group counts once);
  - `stopped`: a change loaded a new document first.
- **A change that loads a new document.** The page is gone, so nothing is put back. The probe records the change and stops there with `navigated: true`. It doesn't throw: the change of context is the finding, not an environment error. In `audit`, a probe that navigates still fails the call, as for every probe, because the view is gone.
- **The verdicts.**
  - **3.2.1, a stop with a change of context:** focus moved, a page opened, a new document, or a submit. The result is suspected, on the element Tab put focus on.
  - **3.2.2, a control whose change changed the context:** suspected when the control has no description. When it has one (`aria-describedby`, or one on its radio group or group), it is inconclusive: 3.2.2 allows a change the user was told of beforehand, and the check can't read what a description says.
  - **A URL changed with no new document:** inconclusive, since nothing says whether the page's meaning changed with it.
  - **3.2.1 with nothing found:** inconclusive when the walk hit its cap, Tab reached nothing, the in-page watch couldn't be put on (`contextNotWatched`), or focus went into a frame, whose controls the watch doesn't see. Otherwise a pass for that walk.
  - **3.2.2 with nothing found:** inconclusive when any control was skipped, a key changed nothing, the watch wasn't whole, or a new document loaded before any change. A view with no select, radio group or checkbox gets no result, because the rule doesn't apply there. `audit` lists the rule as not tested, with why. Otherwise a pass.
  - No result is stronger than suspected. A timer can move focus while the probe is at a stop, and the probe can't read a warning that the page gives in its own text.
- **Names and limits.**
  - The rule ids are `rule.context.on-focus` and `rule.context.on-input`, version 1. Card 9 writes their files under those ids.
  - Not recorded: a native `alert()` on focus or on change. Playwright dismisses it, and the card's list doesn't name it.
  - Not recorded either: a modal dialog that opens in the page. It is content, not a new view.
  - Frames: controls inside a frame aren't changed, and focus moves inside one aren't seen.

## The 43 fixtures

The card says 29, but the suite has 43 now. Over all 43 at 1280 by 800 (`packages/capture/test/inputs.browser.test.ts`):

- No Tab stop records a change of context, and no tab sequence has a new field.
- The input-change probe runs on every page and puts each one back. On the 29 pages with a checkbox it changes that checkbox and finds no change of context. The 14 pages without one (fx-20, fx-23, fx-25, fx-26, fx-34 to fx-43) have nothing to change. No control is skipped.

The fixture harness gives identical `results.json` on main and on this branch for fx-01, fx-30 and fx-37, apart from run ids and times. No plan uses `input-change` yet (the planner is card 9's), so no fixture result or snapshot changes.
