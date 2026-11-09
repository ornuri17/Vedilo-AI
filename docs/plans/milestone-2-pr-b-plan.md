# Milestone 2, PR B: deterministic checks, generic harness and measurement

Status: approved, with these answers:

1. **No v2 rules in PR B.** Ambiguous cases stay inconclusive. For later sessions, try `https://w3.org` without the www. From this session it is refused too: the gateway answers 403 for `w3.org:443` as for `www.w3.org:443`.
2. **Visual error marking, as recommended, with a refinement.** A field counts as visually marked in error only when the style change coincides with the field being invalid: `validity.valid` is false, or the field is required and empty. A check-test page has a valid field that gets a green border after submit, and it must not be flagged.
3. **Raw results files are committed** under `benchmarks/m2/`.

## Outcome

Built and measured. Every measurable exit-bar target passes on both viewports (`benchmarks/m2/README.md`). These are the places where the build departs from or adds to this plan. Each one is open to review:

- **Status messages (decision 1, extended).** An unannounced message was inconclusive when another message in the same update was announced *by a live region or by a focus move*. Read literally, decision 1 covers only live regions. *Settled in review of #4:* a focus move is a pass under v1, so the focus-move case now passes (decision 0006, reading 2). The claim made here at the time, that fx-05 needed the extension, was wrong. fx-05 never shows inline errors, so it passed either way. The extension changed only fx-20's next-step.
- **Status messages, three more readings** (decision 0006, items 3 to 5):
  - focus on the first field in error passes the whole set of field errors, which is the rule's accepted implementation
  - text in a view that replaced the form's fields is inconclusive
  - a message in a live region added in the same step is inconclusive
- **Submit discovery.** When a form has no submit button, the fallback is its *last activatable element* in document order, a button or an element presented as one. The plan said the last button, then a clickable element. The difference matters on pages with a `type="button"` control before a scripted submit div.
- **next-step.** The valid-submit step that replaces the fields is relabelled `next-step`. The final view's submit stays in `valid-submit`.
- **fx-13's ground truth** gained the three footer links, before the lock (`fixtures/README.md`, "Freezing"). The first measurement found that the banner fully covers them too.
- **Capture fixes found by the measurement:**
  - the scroll is restored for unfocused shots
  - unpainted outline properties are ignored
  - a field restyle counts as a response to an activation
  - the activation probe records the implicit-submit field
- **Re-locking** now refuses while a locked file has changed, so `bench -- lock` can only add fixtures.

## Context

PR A (#3) merged capture: snapshots with semantic keys, diffs, settle, target resolution, probes, the Browse Mode walker and scrubbed evidence storage. It also merged 24 fixtures (6 correct, 22 seeded defects) and judgment-only rules with a derived coverage index. Nothing turns observations into findings yet.

PR B closes milestone 2:

- the deterministic checks in `packages/judgment`
- a generic harness that drives every fixture through the same scenarios
- a measured run whose scorecards go under `benchmarks/m2/`
- the fixture lock, written last

It follows `docs/plans/milestone-2-plan.md` and every condition recorded there, plus the four conditions you set for this PR:

1. v2 rules only with citations fetched from www.w3.org in this session.
2. Check unit tests use inline HTML written from the rules, never fixtures.
3. A null focus comparison becomes `inconclusive`, with a unit test.
4. Svelte 5's `__click` is added to delegated click detection.

Out of scope: the executor and CAPTCHA detection (milestone 3), the LLM pass (milestone 4), discovery (milestone 5), hardening (milestone 6).

## Decisions for you

My recommendation is listed first in each item.

1. **www.w3.org is still unreachable from this session.** I checked just now: curl through the gateway gets no response, and WebFetch fails with `ENOTFOUND www.w3.org`. So condition 1 can't be met here, and PR B contains **no v2 rule files**. Two v1 gaps from the milestone 2 plan are affected, and I'd handle them strictly on v1 wording:
   - **`status.message-announced` v1** doesn't address an action that adds several messages when only some sit in a live region. An example is inline errors plus a `role=alert` summary, which is fx-01's correct design. Read literally, v1 would flag the inline errors, giving false positives on correct fixtures. I propose the check returns `inconclusive` for a message when another live region in the same update announced content. That's v1 not deciding, so it's reported as such and never guessed as a pass or a fail. A message with no live region anywhere in the update and no focus move is still `suspected`, as v1 says.
   - **`error-described-in-text` v1** says a field is in error "visually or by aria-invalid" without defining *visually*. See decision 2.

   The v2 files, their citations and the matching check changes come in a follow-up PR from a session that can fetch the W3C pages. The alternative is to hold PR B until such a session exists.
2. **What "visually marked as in error" means for the check.**
   - Recommended: the check reads it as "after the submit, the field's computed border or background changed while the field wasn't focused". It records that as an explicit assumption with `ruleApplicationConfidence` 0.7. This only puts v1's word into practice; no new semantics are added, and v2 can later make the rule text precise.
   - Alternative: report `inconclusive` until v2. Then fx-03, a serious confirmed 3.3.1 defect, is missed in milestone 2.
3. **Committing results.** Besides the scorecards, I'd commit the two raw results files under `benchmarks/m2/`. They hold only synthetic fixture data, and milestones 3 and 4 can re-score them against new targets or matching rules. Evidence files stay in `runs/`, which is gitignored, so their refs won't resolve from the repo.

## 1. Capture additions (`packages/capture`)

- **Svelte 5 delegation** (condition 4). Svelte 5 compiles delegated handlers to properties on the element and runs them from one root listener. The property is `__click` (also `__mousedown`, `__mouseup`, `__pointerdown` and `__pointerup`), holding a function, or an array whose first item is the function. This becomes a new click signal, `svelte-delegated`, with capture tests on inline pages for both shapes.
- **Field style probe.** It reads the computed border, outline, box-shadow and background of each form field before and after a step. It also records whether the field was focused at each moment, and the field's validity after the step: `validity.valid`, and required-and-empty. `error-described-in-text` uses it to detect visual marking (decision 2). The outline and box-shadow of a focused field are ignored, so a focus ring is never read as an error marker.
- **Summary-link probe.** After a failed submit, it looks at each link that appeared with a `#fragment` href pointing at a field. It activates the link by keyboard and records where focus landed. `error-associated` uses it for "an error summary entry … links to it and moves focus to it".
- **Overlay opacity.** The obscured-focus probe records each covering overlay's effective opacity and background alpha. `focus.not-obscured` returns `inconclusive` when a cover isn't opaque, as the rule's `inconclusiveWhen` requires.

## 2. Judgment (`packages/judgment`)

**Check contract**

- Each check implements one rule version and declares the verdicts it may emit. A test asserts those are a subset of the rule's `requiredEvidence` plus `inconclusive`.
- A check receives one page run's observations, in scenario order, and returns results. Each result carries:
  - the verdict
  - the criteria
  - the element key and the snapshot it comes from
  - the scenario and step
  - `expected` and `observed` text
  - evidence refs, assumptions, and `ruleApplicationConfidence`
- `appliesWhen` and `preconditions` are tested in code. When they don't hold, the check returns no result. When they hold but the evidence doesn't settle the verdict, it returns `inconclusive`.
- Each check file maps every `requiredEvidence` line to the code that tests it.

**The checks**

| Rule | Logic, from the rule text | Emits |
| --- | --- | --- |
| `forms.label-present` | Applies to text inputs, selects, textareas, checkboxes and radios. Confirmed when the name source is none, placeholder or title. Pass when it is a label or labelledby whose text is visible. `aria-label` passes only with matching visible text next to the input in the reading stream; otherwise inconclusive. | confirmed, pass, inconclusive |
| `controls.accessible-name` | Applies only to interactive roles, so a generic div is `role-exposed`'s concern. Confirmed when the name is empty; pass otherwise. | confirmed, pass |
| `controls.role-exposed` | Applies to a non-interactive role with click signals or a pointer cursor, outside any native control. Confirmed when pointer activation changes the page. Suspected when it has click signals but activation changes nothing. Pass when the element exposes an interactive role. | confirmed, suspected, pass |
| `keyboard.operable` | Applies to each flow target. Confirmed when the target isn't in the tab sequence and no keyboard alternative completes the step: the harness also tries Enter in the last field. If the alternative works, the target isn't required, so the rule doesn't apply. Pass for a native control reached and activated by keyboard. A custom control needs the pointer comparison, and is inconclusive without it. | confirmed, pass, inconclusive |
| `keyboard.no-trap` | Uses the trap probe after a dialog opens. Confirmed when nothing escapes and no visible text names an exit key. Inconclusive when such text exists, or when focus wasn't inside to begin with. | confirmed, pass, inconclusive |
| `focus.order` | Suspected when a stop with positive tabindex jumps ahead of earlier content, or when landmarks are reached in a different order from the DOM (footer before main). Also suspected when focus falls to the document after an action removed the focused element. Pass for the accepted focus moves. Any other move after an action is inconclusive, since judging it is semantic. | suspected, pass, inconclusive |
| `focus.visible` | Per focus-style probe: unchanged style and unchanged screenshot is suspected, changed style and changed screenshot is a pass, and a mixed result is inconclusive. **`screenshotChanged: null` is inconclusive, never a pass** (condition 3, with its own unit test). | suspected, pass, inconclusive |
| `focus.not-obscured` | Per obscured probe, for overlays present before any user action: fully covered and opaque is confirmed, partly or not covered is a pass, and a non-opaque cover is inconclusive. | confirmed, pass, inconclusive |
| `reading.meaningful-sequence` | Suspected when a control's describing or labelling text is read after another control that it appears above on screen. Pass otherwise. | suspected, pass |
| `forms.instructions-reachable` | Pass for describedby text present before any submit. Text that isn't associated can't be attributed to an input deterministically, so the rule doesn't apply. `confirmed` is never emitted until milestone 4. | pass |
| `forms.error-described-in-text` | Applies when a submit leaves a field with aria-invalid, or with a visual marker: its border or background changed while it wasn't focused, and it is invalid (`validity.valid` false, or required and empty) (decision 2). Confirmed when the submit added no text at all. Suspected when text was added but nothing attributes it to the field. Pass when attributed text exists. Attribution means the field's description, its errormessage, adjacency in the reading stream, its label, or a summary entry naming the field or linking to it. | confirmed, suspected, pass |
| `forms.error-associated` | Applies when a field is in error and visible error text is attributed to it by adjacency or wording. Confirmed when that text isn't in the field's name, description or errormessage and no summary link moves focus to the field. Pass otherwise. Inconclusive when the text can't be attributed to one field. | confirmed, pass, inconclusive |
| `forms.input-purpose` | The purpose comes from type and label, never from `autocomplete`, using a table of WCAG input purposes. Confirmed when the token is missing, `off` or wrong. Pass when it matches. Inconclusive when signals conflict. A field with no recognisable purpose is out of scope. | confirmed, pass, inconclusive |
| `forms.redundant-entry` | On a next-step observation: suspected when a later field asks for the same purpose as an earlier, filled field, is empty, and nothing offers the earlier value. Pass when nothing is re-asked. Confirming a new password is excluded. | suspected, pass |
| `auth.paste-allowed` | Per paste probe on password and one-time-code fields: not pasted is suspected, pasted is a pass, no clipboard is inconclusive. | suspected, pass, inconclusive |
| `status.message-announced` | Messages are the text an action added or changed, grouped by container. A message passes when it's in a live region or status-like role, or when focus moved to it or to a control it describes. It's inconclusive when another live region in the same update announced content (decision 1), and suspected otherwise. | suspected, pass, inconclusive |
| `labels.descriptive`, `forms.error-suggestion` | Need the LLM pass (milestone 4). | not_tested coverage only |

**Folding, coverage and validation**

- **Elements.** Findings cite an element whenever the rule's evidence centres on one.
- **Folding.** Results for the same rule, criteria and element key fold into one finding across flows and steps. The first occurrence in scenario order supplies the flow and step, and every occurrence's evidence is kept.
- **Coverage.** There is one entry per fixture, criterion, rule and scenario. Its outcome is the strongest result: a failure if any, else inconclusive if any, else pass.
- **Validation.** Every finding goes through `validateFinding`. An invalid finding is a programming error and fails the run.

**Severity.** A versioned map, `kb/severity/v1.yaml`, is loaded and validated by `packages/kb`. It gives each rule a default severity, with one escalation: critical when the defect stops a keyboard user completing the flow, which applies to `keyboard.operable` on a required target and to `keyboard.no-trap`. Severity never decides what counts as a failure.

## 3. Generic harness (`fixtures/harness/`)

It contains no fixture logic. A test fails if the harness source contains a fixture id pattern or `expected.json`. Fixture directories are enumerated with the existing `fixtureIds()` helper, and pages are served by the page-only server.

Each scenario runs in a fresh browser context, in a fixed order:

1. **initial-state:** a snapshot and the reading stream. Elements that are role-exposed candidates each get a pointer probe in a fresh page.
2. **keyboard-traversal:** the traversal probe: tab sequence, focus styles and obscured focus.
3. **fill-form:** fields are discovered from the snapshot. Each is reached by Tab and filled with a value from a generic purpose table, after a paste probe on password and one-time-code fields.
4. **empty-submit**, **invalid-submit** and **valid-submit:**
   - The submit control is discovered (a submit button in the form, otherwise the last button, otherwise a clickable non-interactive element) and resolved by role and name or text.
   - Ambiguous or missing gives a test failure. Disabled gives a parked flow; until milestone 3 that is how fx-16's CAPTCHA appears.
   - The control is activated by keyboard. If it can't be reached, Enter in the last field is tried, and pointer is used only after that.
   - The step records settle, the diff, the field style probe and the summary-link probe.
   - When a valid submit replaces the fields with new ones, that step is recorded as **next-step**, and the next form is filled and submitted.
5. **open-dialog:** each button resolved uniquely, other than the submit control, is activated by keyboard on a fresh page. When a dialog appears with focus inside it, the trap probe runs.

`npm run fixtures:run -- --viewport 1280x800 --out runs/<id>/results.json [--only <id,...>]` writes a milestone 1 results file with flows. Evidence goes to `runs/<id>/`.

## 4. Measurement and lock

1. Run both viewports (1280×800 and 1440×900) and score them together. That writes `benchmarks/m2/scorecard.json`, `benchmarks/m2/report.txt` (the printed scorecard) and, per decision 3, the two results files.
2. Check the exit bar below. Any miss is reported as it stands. A fix goes into a check only when it follows the rule text, never to fit a fixture.
3. Last, `npm run bench -- lock` writes `fixtures/fixtures.lock.json`. From then on fixtures are frozen: new ones may be added, existing ones never edited.

**Exit bar** (on the full suite, with nothing excluded; updated for 24 fixtures and 22 defects):

- Confirmed precision is at least 95%, and suspected precision at least 70%.
- The correct fixtures (fx-01, 05, 09, 12, 15, 21) have 0 confirmed and at most 2 suspected false positives.
- All 20 in-scope seeded defects are detected. The allowed misses are fx-17's 2.4.6 and fx-19's 3.3.3 (LLM, milestone 4), plus fx-16's missing `captcha` test failure (milestone 3).
- The floor criteria reach at least 80%: 1.3.1 and 4.1.2, each with 3 defects.
- The inconclusive rate is at most 10%. Decision 1's handling of `message-announced` adds some inconclusive results; I'll report their share separately.
- Stability and reproducibility across the two viewports are at least 95%.

## 5. Tests

- **Check tests on inline pages** (condition 2). Each check gets small pages written from its rule. They are driven with the real capture probes, and the resulting observations go to the check. Every verdict the check can emit is covered. These run in `npm run test:browser`.
- **Pure unit tests** on hand-built observations:
  - the null focus comparison gives inconclusive (condition 3)
  - mixed focus evidence gives inconclusive
  - folding across flows
  - the coverage outcome order
  - emitted verdicts stay a subset of `requiredEvidence`
  - every finding passes `validateFinding`
  - severity defaults and escalation
- **Harness tests on inline pages:**
  - submit discovery and fallbacks
  - an ambiguous submit gives a test failure
  - a disabled submit parks the flow
  - dialog discovery
  - next-step detection
  - the generic-source test
- **Capture tests:** the Svelte 5 shapes, the field style probe, the summary-link probe, overlay opacity.
- **Measurement:** `npm run fixtures:run` on all 24 fixtures at both viewports, scored against the exit bar. It is too slow for unit tests (several minutes per viewport), so it is a scripted run whose output is committed.

## 6. Docs

- `packages/judgment/README.md`: each check against its rule, line by line, with the operational definitions (decisions 1 and 2) stated plainly.
- `kb/severity/README.md`.
- Decision 0006: the judgment pipeline, folding, coverage, severity, and the inconclusive policy, including the null focus rule.
- Updates to the milestone 2 plan, the README and the fixtures README (the lock).

## Delivery

Commits on `ccr-242515ca-ko2b9o`, restarted from `main`, in this order:

1. Svelte 5 detection and the capture probes.
2. Judgment scaffolding, the severity map and folding.
3. The checks, a few at a time, each with its inline-page tests.
4. The harness.
5. Measurement and scorecards.
6. Docs.
7. The fixture lock.

Then I open PR B and stop for your review.
