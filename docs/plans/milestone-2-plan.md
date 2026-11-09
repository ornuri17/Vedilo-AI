# Milestone 2: Capture and deterministic checks, build plan

Status: approved with the conditions below, which override the rest of this plan where they differ. Built in PR A (#3, capture) and PR B (checks, harness, measurement and the fixture lock; see `milestone-2-pr-b-plan.md`, "Outcome"). Condition 2's v2 rules are deferred: no session so far could fetch W3C pages.

## Conditions of approval

1. **Generic harness.** The harness runs the same generic scenarios on every fixture, with targets discovered from the page. It never reads `expected.json` and has no per-fixture logic. A test enforces both by failing if the harness source mentions a fixture id or `expected.json`.
2. **Grounded rule changes.** Every v2 rule cites a WCAG Understanding document or technique as its justification, never a fixture. Check unit tests use inline HTML written from the rules, never fixture pages.
3. **Fixtures first.** fx-21 to fx-23 are written before any check code.
4. **Lock at the end.** The fixture lock is written at the end of milestone 2, with scorecards under `benchmarks/m2/`.
6. **From the PR A review:**
   - Clickable detection handles delegated events (React-style root listeners), records which signal identified each element, and is exercised by fx-24, written before the fix.
   - A focus-style result that is "not comparable" becomes `inconclusive` in judgment, never `pass`, enforced by a judgment unit test in PR B.
   - v2 rules cite only W3C pages actually fetched in this session.
5. **Judgment-only rule files.** `fixtures` is removed from the rule format, so published versions stay fully immutable. This is a one-time migration of the 18 v1 files; their judgment fields are unchanged. `validate` generates the rule-to-fixture index from `expected.json` as `kb/rules/coverage.json`, which is committed and checked for staleness. Every rule must be exercised by at least one fixture. The spec's rule format, `kb/rules/README.md` and 0004 are updated to match.

## Context

Milestone 1 gave us the oracle: the verdict and evidence contract, 18 versioned rules, 20 fixtures with `expected.json`, and a runner that scores a results file. Nothing produces results yet.

Milestone 2 builds the first half of the agent's eyes and judgment. The architecture brief defines it as `ChromeTreeProvider`, the observation contract, semantic node keys, tree-diff and focus checks, and the Browse Mode walker, all measured on the fixtures. At the end, a fixture run produces a real results file. The milestone 1 runner scores it, and we learn how far deterministic checks alone get us on the benchmark.

Out of scope:

- the plan schema and the executor: step loop, risk classes, guards, parking (milestone 3)
- the LLM pass and the remaining merge rules (milestone 4)
- discovery (milestone 5)
- egress limits and screenshot blurring (milestone 6)
- NVDA (phase 2)
- the nightly latency and jitter variations, and CI

## Decisions for you

My recommendation is listed first in each item. Approve the plan as it stands, or name the ones you want changed.

1. **Who decides what to do on each fixture.** The agent's real decisions (discovery and the executor) arrive in milestones 3 and 5. Until then, a reference harness under `fixtures/harness/` drives each fixture through the standard scenarios using generic capture probes and records observations. It is test code like the self-checks, so it may know fixture specifics. It never says what is a defect; only rules and checks decide that. Milestone 3's executor replaces it. The alternative, building the step loop now, would pull milestone 3 forward.
2. **Where a finding's severity comes from.** `Finding.severity` is required, but the rule format has no severity. I propose a versioned map, `kb/severity/v1.yaml`, giving each rule a default severity. It escalates to critical when the defect stops a keyboard user from completing the flow. Severity doesn't decide what counts as a failure, so the core invariant is untouched. The alternative is adding a field to the rule format, which needs a new version of all 18 rules.
3. **What milestone 2 won't produce.**
   - 2.4.6 and 3.3.3 need the LLM pass, so those checks report `not_tested` until milestone 4. That leaves fx-17's 2.4.6 and fx-19's 3.3.3 defects missed.
   - CAPTCHA detection is an executor guard, so fx-16's expected `captcha` test failure stays missing until milestone 3.
   - fx-17's `ambiguous_target` test failure **is** produced, because resolving targets uniquely is part of capture.
   - So some full-suite targets will still fail at the end of milestone 2. The exit bar below says which.
4. **Rule refinements become new rule versions.** Implementing a rule in code will expose gaps in its wording. I expect at least two:
   - `rule.status.message-announced`: in fx-01, the inline errors have no live region, but the `role=alert` summary announces them. The rule should treat everything one action produces as one update.
   - `rule.forms.error-described-in-text`: the rule needs to define "visually marked as in error".

   Each refinement comes as a `v2.yaml` file in the PR for your review. I won't bend a check to fit a fixture, and nothing auto-merges.
5. **New fixtures for SPA re-renders** (the follow-up recorded in 0004):
   - fx-21, correct: the form re-renders all of its DOM on every validation.
   - fx-22, seeded: the same form, with the error text not tied to its field (1.3.1 confirmed).
   - fx-23, seeded: a step change re-renders the view and drops focus to the document body (2.4.3 suspected).

   This brings the suite to 23 fixtures and 20 seeded defects. 1.3.1 gets its third defect, so the per-criterion recall floor starts to apply to it. The new fixtures are added, not edited into existing ones, and get self-checks.
6. **Baseline and lock.** I recommend neither at the end of milestone 2. The spec records the baseline from the first full nightly run, and fixtures may still need corrections once real capture runs over them. Instead, the milestone 2 scorecards are committed under `benchmarks/m2/` as a reference for comparisons in milestones 3 and 4.

## 1. Observation contract (`packages/shared`)

New types, following the brief's "Capture" section and observation contract:

- **`A11yNode`**:
  - `key` (semantic key), `role`, `name`, `description`
  - `text`, recorded for unnamed nodes that can be a finding's element. Milestone 1 matching identifies those by role and text.
  - `nameSource`: label, labelledby, aria-label, contents, placeholder, title or none
  - states: focused, focusable, disabled, invalid, required, checked, expanded, busy, modal
  - live-region info: politeness, atomic, root
  - relations: labelledBy, describedBy, errorMessage, controls
  - DOM facts from an allow-list: tag, `type`, `autocomplete`, `tabindex`, `href` fragment, pointer cursor, click listener
  - `bounds`, `parent`, `children` and `treePath`
- **`A11ySnapshot`**: url, time, viewport, focused key, nodes by key, and DOM order.
- **`TreeDiff`**: nodes added, removed and changed (name, description, states, text), plus focus from → to and changes inside live regions.
- **`ReadingItem`**: one entry of the Browse Mode stream. It is text, a control, a heading or a landmark boundary, with its bounds.
- **`Observation`**, one per step:
  - context: flow, step, scenario, intent, action, target, time
  - browser evidence: the before and after snapshots, the diff, the reading stream, the settle result, the probe results and evidence refs
  - assistive-technology evidence: empty in phase 1, defined now
  - environment: browser version, viewport, locale, time zone, feature flags

## 2. Capture (`packages/capture`)

- **`CaptureProvider` and `ChromeTreeProvider`**, using the interface from the brief:
  - `snapshot(page)` reads `Accessibility.getFullAXTree` over CDP.
  - It drops ignored nodes, reparenting their children.
  - It adds DOM facts and bounds in one batched pass over the nodes' `backendDOMNodeId`s.
  - It does not use `page.accessibility`, which is deprecated.
- **Semantic keys.** A key is a hash of:
  - the node's role
  - its normalized name, or its text when it has no name
  - the roles and names of its structural ancestors (landmarks, form, dialog, group)
  - its index among siblings with the same role and name

  Indexing within a role and name means inserting an error paragraph doesn't change a textbox's key. A whole-DOM re-render (fx-21 to fx-23) leaves every unchanged node with the same key.
- **`diffSnapshots(before, after)`** compares two snapshots by key.
- **`settle(page, { budgetMs, retryBudgetMs })`**, per the brief's step loop:
  - It waits for the step's own signal and never for network idle. The signal is a change to aria-live, aria-invalid, aria-busy or role=alert content, or a focus change. It is watched with an injected MutationObserver, which only reads.
  - It stops as soon as the signal arrives.
  - On timeout it retries once with the longer budget, and reports which happened. fx-15 needs the retry.
- **Generic probes**, the measurements the checks need. Each is an agnostic function with no fixture knowledge, and all input goes through `page.keyboard` or Playwright's pointer.
  - **Tab sequence:** Tab until focus cycles, recording each focused key and its bounds.
  - **Focus styles:** the computed outline, box-shadow, border and background with an element unfocused and focused, plus a screenshot diff of its box including the outline area.
  - **Obscured focus:** hit testing over the focused element's box against fixed and sticky content.
  - **Trap:** Tab, Shift+Tab and Escape up to a cycle limit, then Enter on each control reached inside the component.
  - **Paste:** write known text to the clipboard, press Ctrl or Cmd+V, and compare the value.
  - **Pointer activation:** click the element and diff the state before and after.
- **Unique target resolution** by role and name, or role and text when there's no name. Zero matches is `target_not_found`; two or more is `ambiguous_target`, which gives fx-17 its test failure.
- **Evidence store and scrubbing.** A `LocalEvidenceStore` writes to `runs/<runId>/`, which is gitignored. `EvidenceRef.ref` is the storage key. Before anything is written, a scrubber masks password values, email addresses, digit runs that look like one-time codes, and token-like strings in snapshots, diffs and logs. Screenshot blurring is milestone 6.

## 3. Browse Mode walker (`packages/capture`)

- It flattens a snapshot into a reading stream in DOM order: text leaves, focusable controls with their names and descriptions, and landmark boundaries.
- It skips generic and presentational wrappers and hidden nodes.
- It never announces text twice, so a button's own text is not a separate item.
- It also builds the quick-navigation lists for headings, landmarks and form fields (NVDA's H, D and F keys).
- Every item carries bounds, so checks can compare reading order with visual order.

## 4. Deterministic checks (`packages/judgment`)

Each check implements exactly one rule version and declares the verdicts it can emit, which must be a subset of that rule's `requiredEvidence` (a test enforces this). A check applies the rule's `appliesWhen` and `preconditions` in code. When those conditions or the evidence aren't established, the result is inconclusive. Each check's file maps every `requiredEvidence` line to the code that tests it.

| Rule | Evidence the check uses | Verdicts | Strength |
| --- | --- | --- | --- |
| `forms.label-present` | name source per input, and whether the label is visible | confirmed, pass | dom |
| `controls.accessible-name` | empty names on interactive roles | confirmed, pass | dom |
| `controls.role-exposed` | a non-interactive role with a click listener or pointer cursor, plus the pointer activation result | confirmed, suspected, pass | browser_interaction |
| `keyboard.operable` | a target missing from the tab sequence, or keyboard and pointer activation producing different results | confirmed, pass | browser_interaction |
| `keyboard.no-trap` | the trap probe | confirmed, pass | browser_interaction |
| `focus.order` | positive tabindex, tab order against visual order, and where focus lands after each action | suspected, pass | browser_interaction |
| `focus.visible` | the focus styles probe, per focused control | suspected, pass | browser_interaction |
| `focus.not-obscured` | the obscured focus probe, per focused control | confirmed, pass | browser_interaction |
| `reading.meaningful-sequence` | where described or labelling text falls in the stream against its position on screen | suspected, pass | dom |
| `forms.instructions-reachable` | describedby, or adjacency in the stream. Text that isn't associated is `inconclusive` until the LLM can tell whether it's an instruction | pass, inconclusive | dom |
| `forms.error-described-in-text` | an error state (aria-invalid or a visual marker as defined in v2), and the text added by the submit | confirmed, suspected, pass | browser_interaction |
| `forms.error-associated` | the error text's position and its relations to the field, or summary links pointing at the field | confirmed, pass | browser_interaction |
| `forms.input-purpose` | a table mapping type and label to purpose, checked against `autocomplete`. An unclear purpose is inconclusive | confirmed, pass, inconclusive | dom |
| `forms.redundant-entry` | the same purpose requested again, empty, at a later step | suspected, pass | browser_interaction |
| `auth.paste-allowed` | the paste probe on password fields | suspected, pass | browser_interaction |
| `status.message-announced` | text added by an action, against live regions and focus (v2) | suspected, pass | dom |
| `labels.descriptive`, `forms.error-suggestion` | none until milestone 4 | not_tested | none |

**Merge, deterministic part.** Within a run, results for the same rule and element key are folded into one finding across flows and steps, keeping every evidence ref. This is the brief's "same component, same state, judged once". Without it, a field in error in both the empty and invalid submit flows would count as a duplicate against precision. Every finding goes through `validateFinding` before it leaves judgment.

## 5. Running it on the fixtures

- **Harness** (`fixtures/harness/`). It is generic (condition 1): the same scenarios on every page, with targets discovered from the snapshot.
  - It finds the form's fields, values for them by purpose, the submit control, and any dialog openers. It expresses each target by role and name, or role and text when there's no name, and resolves it uniquely, as an executor would. That is how fx-17 produces `ambiguous_target`.
  - Each target is acted on by keyboard. Pointer is used only when keyboard can't reach the target.
  - Judgment turns the observations into a results file in the milestone 1 format, with flows.
  - The scenarios are initial-state, keyboard-traversal, fill-form with the paste probe, empty-submit, invalid-submit and valid-submit.
  - open-dialog runs whenever activating a button opens a dialog.
  - next-step runs whenever a submit replaces the fields with new ones.
- **A server that serves pages only.** Runs use a static server that serves fixture pages and nothing else, never `expected.json` or the harness. The milestone 1 self-check server serves every file, so the agent could otherwise fetch the answers.
- **Commands:**
  - `npm run fixtures:run -- --viewport 1280x800 --out runs/<id>/results.json` runs the harness.
  - `npm run bench -- score …` scores the result, as before.
  - The milestone exit runs both viewports, 1280×800 and 1440×900, and scores them together for stability and reproducibility.

## 6. Exit bar for milestone 2

This is scored on the full suite with the milestone 1 runner. Nothing is excluded from scoring; the expected misses are just listed. The bar:

- Confirmed precision is at least 95%, and suspected precision at least 70%.
- The correct fixtures (fx-01, 05, 09, 12, 15, 21) have 0 confirmed and at most 2 suspected false positives.
- All 18 seeded defects in milestone 2's scope are detected. The only allowed misses are fx-17's 2.4.6 and fx-19's 3.3.3, plus fx-16's missing captcha test failure.
- 1.3.1, now held to the per-criterion recall floor, reaches at least 80%.
- The inconclusive rate is at most 10%.
- Stability and reproducibility across the two viewport runs are at least 95%.
- On the SPA re-render fixtures, every unchanged node keeps its semantic key, and diffs show only real changes.

There is a risk of overfitting checks to the 23 fixtures. These guard against it: checks are written from the rule text and its accepted implementations, the SPA fixtures are written before the checks are tuned, and each check gets unit tests on small inline pages that aren't fixtures.

## 7. Tests

- **capture:**
  - normalization on small inline pages
  - semantic key stability (sibling insertion, whole re-render, a renamed node)
  - diff contents
  - settle timing, with and without the retry
  - target resolution, including zero and ambiguous matches
  - each probe
  - the scrubber
- **walker:** no double announcements, hidden and inert content skipped, landmark boundaries, quick-navigation lists.
- **judgment:**
  - each check against hand-built observations, for every verdict it can emit
  - verdicts stay a subset of the rule's `requiredEvidence`
  - folding across flows
  - every emitted finding passes `validateFinding`
- **Integration:** the harness on all 23 fixtures at both viewports, checked against the exit bar in section 6.
- **Fixture self-checks** for fx-21 to fx-23, plus a test that the run server refuses `expected.json`.

## 8. Docs

- Decision 0005: the observation contract, semantic keys, settle, the probes, and why the harness stands in for discovery and the executor until milestones 3 and 5.
- A mapping from each check to its rule in `packages/judgment/README.md`.
- The severity map's format in `kb/severity/README.md`.
- README updates.

## Delivery

Two PRs, so the capture layer can be reviewed before judgment builds on it:

1. **PR A, capture.** The shared observation types, `ChromeTreeProvider`, semantic keys, diff, settle, probes, target resolution, the walker, the evidence store and scrubber, fixtures fx-21 to fx-23 with self-checks, the page-only run server, and decision 0005.
2. **PR B, judgment and measurement.** The deterministic checks and folding, the severity map, rule v2 files for your review, the harness and its reference flows, the milestone 2 scorecards in `benchmarks/m2/`, and docs.

Each PR passes typecheck, unit tests, fixture self-checks and `bench validate`. I commit as I go and push to `ccr-242515ca-ko2b9o`. I'll open each PR and stop for your review rather than merging on my own.
