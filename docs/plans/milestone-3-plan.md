# Milestone 3: Constrained executor, build plan

Status: approved as is on 2026-12-17, with every recommendation under "Decisions for you". Items marked **(guess)** were assumptions when the plan was written; the approval accepts them. PR #5 merged the same day, so the comparison baseline is main after #5.

## Outcome, PR A

Built: the plan schema and `validatePlan`, approval with fingerprint, the `kb/guards/` files and loader, fx-25 and fx-26 with self-checks, the reference planner, and decision 0009. The harness still runs the scenarios itself, so scoring doesn't change until PR B. These are the places where PR A departs from or adds to this plan. Each one is open to review:

- **View-level steps** (`fill-view`, `submit-view`, and a flow's `onNewView`). Step 2 of a sign-up only exists after step 1 is submitted, so a plan written from the first view can't name its targets. Their targets are resolved on the live view by generic discovery. Or chose this option on 2026-12-17 (decision 0009, "View-level steps").
- **`packages/discovery`** now holds the view discovery and the generated values, moved from the harness. The executor needs them at run time. The generic-source test now covers the harness, discovery and the executor.
- **fx-25 and fx-26 are `seeded`, not `correct`.** `validate` keeps test failures off correct fixtures, as with fx-16. Neither lists a defect, so any finding on them counts as a false positive. The suite has 26 fixtures, 6 of them correct.
- **Auth-wall phrases are narrower than decision 5's examples.** "Verify you are human" and "I'm not a robot" aren't in any page this session could fetch, so they're left out. The patterns cite WCAG Understanding 3.3.8's object-recognition and transcription tests, plus the providers' documented loaders and widget classes. Those were fetched with WebFetch; `curl` is still refused for w3.org.
- **Plan size counts `onNewView` steps** toward `maxStepsPerFlow`.

## Outcome, PR B

Built and measured. The executor runs every benchmark page through the reference planner's plans under guards. On both viewports there are 0 regressions against main after #5, all 8 expected test failures are observed with none unexpected, and flow completion is 100% (`benchmarks/m3/README.md`). Decision 0009's "Executor (PR B)" section lists where the build departs from this plan. In short:

- guard stops are `test_failure`, not `parked`
- auth walls are checked only before steps that type or submit
- focus is moved by Tab only, because a full cycle reaches everything
- input stays in capture's builders, behind the executor's gates
- every step's observation is kept
- there is one trace file per step
- planning submits whenever a view has fields or a submit control. A page with no form gets no submit flows, where the milestone 2 harness reported three `target_not_found`.

## Context

Milestone 2 gave the agent eyes and deterministic judgment: capture, semantic keys, diffs, settle, probes, the Browse Mode walker and the checks. A reference harness under `fixtures/harness/` drives every fixture through the same generic scenarios. It stands in for the executor and discovery, and every measurable exit-bar target passes on both viewports (`benchmarks/m2/README.md`).

Milestone 3 replaces the harness's control loop with the real executor. The architecture brief defines it as the plan schema with risk classes and pre- and postconditions, unique target resolution, focus establishment, trusted input, settle budgets, guards and traces. At the end, every fixture run goes through an approved plan, the executor runs it step by step under guards, and each step leaves a scrubbed trace. Judgment and the benchmark score the result as before.

The core invariant holds throughout. The executor decides how to carry out a step and when to stop. It never decides what counts as an accessibility failure. It emits observations, test failures and traces, and never findings. Every expectation in a plan points at a versioned rule in `kb/rules/`, and only judgment applies it.

Out of scope:

- the LLM pass and any LLM call from the executor (milestone 4). The executor's LLM budget is 0 in this milestone.
- discovery, classification and the approval page (milestone 5)
- egress limits, the parallel queue, disposable identities and inboxes, checkpoint resume and escalation cards (milestone 6)
- Postgres and S3 storage. Traces use the local evidence store (milestone 6).
- NVDA (phase 2)

## Dependency on PR #5

PR #5 (focus move passes 4.1.3, decision 0007) merged on 2026-12-17. It changed the 4.1.3 numbers that milestone 3 must not regress. Milestone 3 compares against main as it stands after #5, re-measured once, and those scorecards become `benchmarks/m3/baseline-before.json`.

## Decisions for you

My recommendation comes first in each item. Approve the plan as it stands, or name the ones you want changed.

1. **Where plans come from until discovery.** Discovery arrives in milestone 5. Until then the harness becomes a **reference planner**: the same generic discovery it uses today (fields, submit control, dialog openers), but its output is a `Plan` document, not actions. The executor runs that plan. The planner stays test code under `fixtures/harness/` and keeps milestone 2 condition 1: no fixture ids, no `expected.json`. The alternative, hand-written plans per fixture, would put fixture knowledge into plans, so I don't recommend it.
2. **Expectations name rules, not checks.** The brief's example step uses `"check": "focus-on"`. I propose `expect` entries name a rule id and version, like `{ "rule": { "id": "rule.focus.order", "version": 1 }, "wcag": "2.4.3", "target": …, "source": … }`. Plan validation rejects a rule version that doesn't exist. This keeps "what counts as a failure" inside `kb/rules/` even in the plan.
3. **Deviation tiers in this milestone. (guess)** Without an LLM, the executor can't judge whether a reworded label or a cookie banner is in scope.
   - **Tier 0** covers only what role-and-name resolution already absorbs: an element that moved, or a view that re-rendered with the same semantic keys.
   - **Tier 1** is not built. Handling a banner or an extra question needs the LLM, so it moves to milestone 4 or 5.
   - **Everything else is tier 2.** The flow is parked with a reason.
   - The executor **never dismisses an overlay on its own**. In fx-13 the sticky banner *is* the defect, and dismissing it would hide it.
4. **Risk is declared and also inferred, and the stricter one wins. (guess)** The plan declares each step's risk class. The executor also infers a floor from the action and target in code:
   - typing is `type`
   - activating a control that submits a form is `submit`
   - a control whose name matches a word in a versioned list is `account_change`, `outbound_message`, `delete` or `pay`. The list lives in `kb/guards/risk/v1.yaml`, for example "delete", "remove", "invite", "send", "pay", "purchase", "subscribe".

   If the stricter class isn't allowed for the flow, the step doesn't run. That is a `blocked_risk_class` test failure, and the flow is parked. The word list is a guard, not a rule: it can only stop a flow, never produce a finding.
5. **Auth wall detection is deterministic and versioned. (guess)** CAPTCHA and SSO stop the flow. The signals live in `kb/guards/auth-walls/v1.yaml`:
   - frames or scripts from the public CAPTCHA providers' documented hosts
   - a named group, region or dialog whose name matches a challenge phrase, such as "verify you are human" or "I'm not a robot"
   - a navigation to another origin that shows a password field (SSO)

   This gives fx-16 its missing `captcha` test failure. The phrase list risks fitting fx-16, so it's tested on inline pages written from the providers' documentation, and on a second challenge style that isn't fx-16's. The documentation must be fetched in the session. The W3C pages couldn't be fetched in milestone 2, so if provider pages are blocked too, I'll stop and ask rather than cite from memory.
6. **Two new fixtures, written before executor code**, as in milestone 2's condition 3. Both are correct pages with no product defects. Each expects one test failure.
   - **fx-25:** the valid submit leads to an "Invite your team" step whose primary button sends invites. Expected: `blocked_risk_class` (outbound message). Earlier steps still produce observations, and nothing on the page is flagged.
   - **fx-26 (guess):** a two-step form whose "Next" on step 2 returns to step 1 with the fields cleared, forever. Expected: the loop guard stops it as `budget_exceeded`.

   This makes 26 fixtures, 8 of them correct. I'd keep the existing `TestFailure.reason` set rather than add `loop_detected`, since a new reason changes the spec's schema. The trace and `detail` still say it was a loop.
7. **Parking without checkpoints.** A parked flow records its reason, the step and the trace, and its dependents are parked with it. Checkpoints (Playwright storage state) wait for milestone 6. Storage state holds cookies, and the scrubbing rule says cookies are masked before anything is persisted. So checkpoints need the restricted raw-evidence store that milestone 6 builds.
8. **Starting budgets. (guess)** These are per flow, in a versioned `kb/guards/budgets/v1.yaml`, and the plan may only lower them:
   - 20 steps and 120 s wall time
   - 0 LLM calls
   - a loop stop after the same state fingerprint is seen 3 times
   - a settle retry capped at 3× the step's budget

## 1. Plan schema (`packages/shared`)

Following the brief's "Plan schema", with the changes in decisions 2 and 4:

- **`Plan`**: `planId`, `target` (url, classification, confidence), `flows`, `createdAt` and `source`. `source` is `reference-planner` in this milestone and `discovery` from milestone 5.
- **`PlanFlow`**:
  - `id`, `scenario` (the milestone 1 vocabulary) and `goal` in plain language
  - `dependsOn`, `allowedSensitiveActions`
  - `stop`, the condition that ends the flow as completed, such as "after step s3", "a view with no form fields" or "a dialog is open"
  - `steps`
- **`PlanStep`**:
  - `id`, `intent`
  - `target`: a `TargetRef` by role and name, or role and text. Never a selector.
  - `action`: one of
    - `keyboard` with keys
    - `type` with a `value`
    - `pointer`, only when the step requires it
    - `probe`, naming a milestone 2 probe: tab sequence, focus styles, obscured focus, trap, paste, pointer activation or browse walk
  - `value`: a source, never a literal secret. It is either `{ generated: purpose, variant: "valid" | "invalid" | "empty" }`, which fixtures use, or `{ secretRef: id }` for a customer's test account from milestone 6.
  - `risk`: read, type, submit, account_change, outbound_message, delete or pay
  - `pre` and `post` (section 3)
  - `settleBudgetMs`, and optionally `retryBudgetMs`
  - `pointerFallback` (section 4)
  - `expect`: rule references (decision 2)
- **`PlanApproval`**: the plan's hash, who approved it, when, and the **target fingerprint**: the role and name of every plan target as resolved on the initial view at approval time. Fixture runs record an approval of kind `fixture`. The executor refuses a plan without an approval whose hash matches.
- **`validatePlan(plan, rules)`**, a strict zod schema plus checks in code. The codes:
  - `DUPLICATE_ID`: flow and step ids must be unique
  - `DEPENDENCY_CYCLE`, `UNKNOWN_DEPENDENCY`
  - `UNKNOWN_RULE_VERSION`: every `expect` names a rule version that exists
  - `WCAG_NOT_IN_RULE`: the criterion must be one of the rule's
  - `RISK_NOT_ALLOWED`: a step's risk beyond read, type and submit must be named in its flow's `allowedSensitiveActions`. `pay` and `delete` are refused outright during the POC, per the spec's `never` list.
  - `LITERAL_SECRET`: typed values must come from a value source
  - `NO_STOP_CONDITION`
  - `SELECTOR_IN_TARGET`: a target name that looks like a CSS or XPath selector is rejected **(guess, a cheap safeguard)**
  - `PLAN_TOO_LARGE`: flows and steps are capped by the budgets file

## 2. Executor (`packages/executor`)

`runFlow(plan, approval, flowId, deps)` returns `{ flow: FlowRecord, observations, testFailures, trace }`. `deps` carries the browser, the evidence store, the rule and guard lookups, the environment and the budgets. Each flow gets a fresh browser context, as in milestone 2. Flows run one after another in this milestone; the parallel queue is milestone 6.

**Step loop**, per the brief:

1. **Guards before acting** (section 5). If any guard stops the step, it ends as a test failure or a parked flow, and nothing is sent to the page.
2. **Check preconditions** on a fresh snapshot.
3. **Resolve the target** with `resolveTarget` from capture. Exactly one visible, enabled match is required.
   - none is `target_not_found`
   - more than one is `ambiguous_target`
   - matches that are all disabled park the flow, as in milestone 2
4. **Establish focus** (section 4).
5. **Act** through the actuator, the only path to input (section 4).
6. **Settle** with the step's budget, and retry once with the retry budget on timeout.
7. **Snapshot, screenshot, diff and reading stream.** These form the step's `Observation`, the same contract as milestone 2, so judgment is unchanged.
8. **Check postconditions** and record the result in the trace.
9. **Write the trace step.**

The milestone 2 probes keep their code. They become `probe` actions run by the same loop, so they get the same guards and traces.

## 3. Pre- and postconditions

A closed vocabulary of predicates over snapshots, all decided in code:

- `target-resolves(ref)`
- `focus-on(ref)`
- `view-has(ref)`
- `fields-replaced`: the next-step test from milestone 2
- `dialog-open`
- `same-origin`
- `value-set(ref)`: the field's value is non-empty, read from the tree with the value itself scrubbed

How a result is used **(guess)**:

- **A precondition that fails** stops the flow. If the previous step's postcondition also failed, the product is the likely cause. The flow then ends `completed`, with its stop reason in the trace, and judgment decides from the observations whether that is a finding. This matches the spec's definition: "completed: reached its stop condition, even if a finding stopped it". Otherwise it's a tier 2 deviation: the flow is parked as `site_changed`.
- **A postcondition that fails** is never a finding by itself. It is recorded in the trace, and the observation goes to judgment like any other.

## 4. Focus establishment and trusted input

- **The actuator** is a capability object built for each flow from its approved risk classes. It exposes only `press(keys)`, `type(text)` and `click(key)`.
  - Each method checks that focus is on the resolved target, or for `click`, that the target's box is hit-testable.
  - Each refuses a risk class the flow isn't allowed.
  - Step code gets the actuator, not the Playwright `page`.
  - All input goes through `page.keyboard` and `page.mouse`, which CDP delivers as trusted input.
- **Focus establishment.**
  - Tab forward from the current focus, up to the length of the tab cycle, until focus lands on the target's semantic key. If it doesn't, try Shift+Tab.
  - Never call `element.focus()` from a page script. That would hide whether the target can be reached by keyboard, which is under test.
  - The trace records the method, the number of key presses and where focus landed.
- **Unreachable by keyboard.** The step uses the pointer only when `pointerFallback` is true. The reference planner sets it for submits, so the flow can go on, as the milestone 2 harness does for fx-06. The observation records `via: "pointer"`, and `keyboard.operable` judges it as today.
- **A static test** fails the build if `packages/executor` calls `dispatchEvent`, `.click()`, `.focus()` or `page.evaluate` with input-like code. Capture's read-only observers are exempt and listed in the test.

## 5. Guards

Each guard has a versioned definition under `kb/guards/` and a code implementation in `packages/executor/src/guards/`. A guard can stop a step or park a flow, and records which version decided. It can never produce a finding. `kb/guards/README.md` says so, and the loader refuses any guard file with verdict fields.

| Guard | Signal | Outcome |
| --- | --- | --- |
| Risk class | declared and inferred risk (decision 4) | `blocked_risk_class`, flow parked |
| Auth wall | CAPTCHA and SSO signals (decision 5) | `captcha` or `sso`, flow parked |
| Material change | the initial view's target fingerprint differs from the approval's | `site_changed`, approval void, all flows of the plan parked |
| Loop | the same fingerprint (URL plus a hash of the tree's semantic keys) seen N times | `budget_exceeded`, with "loop" in the detail |
| Budgets | steps, wall time, LLM calls, settle retries | `budget_exceeded` |
| Ambiguity | resolution returns more than one match | `ambiguous_target` |

Guards run in a fixed order, cheapest first. The first one that stops a step decides the reason.

## 6. Traces

- **`TraceStep`** in `packages/shared`:
  - flow, step and intent
  - the target ref, the resolution (key, tree path, how many matched)
  - focus establishment (method, presses, landed)
  - the action, with values scrubbed
  - declared and inferred risk, and which risk classes were allowed
  - each guard's id, version and result
  - pre- and postcondition results
  - the settle result
  - evidence refs: before and after snapshots, screenshot, diff
  - the deviation tier and reason
  - timings
  - `reasoning`: in this milestone, the deterministic reasons for each decision, such as "resolved by role and name, 1 match"
- **Storage.** `runs/<runId>/trace/<flowId>.jsonl`, through the existing evidence store and scrubber. A test writes a trace from a flow that types an email, a password and a one-time code, and checks that none of them survive serialization.
- **Each observation cites its trace step** with an evidence ref of kind `trace_step`. That gives every finding a reproducible trace, as the brief's success criteria ask.

## 7. Running it on the fixtures

- `npm run fixtures:run` keeps its interface. Internally it runs planner, approval, executor, judgment, then the results file.
- The run server still serves pages only.
- The milestone exit runs both viewports and scores them together, as in milestone 2.

## 8. Exit bar for milestone 3

Scored on the full suite with the milestone 1 runner. Nothing is excluded.

- **Zero regressions** against `benchmarks/m3/baseline-before.json`. Every defect detected before is still detected with the same verdict, and no new false positive appears.
- Every suite target that passed in milestone 2 still passes.
- **Expected test failures:** all observed on both viewports, with no unexpected ones. That means fx-16 `captcha`, fx-17 `ambiguous_target`, fx-25 `blocked_risk_class` and fx-26 `budget_exceeded`.
- **No findings on fx-25 or fx-26.**
- **fx-26's test failure comes from the loop guard.** Its `detail` must start with "loop", and its trace must carry the budgets guard's id and version. The harness's old step cap would report the same reason without any loop guard (added after the plan review on PR #6).
- **Every observation cites a trace step**, and every trace step validates against the schema.
- **Flow completion** is at least 90%, counting the four expected test failures as correct.
- **The planner and executor static tests pass:** no fixture knowledge, and no synthetic input.

## 9. Tests

- **shared:** `validatePlan`, each code with a passing and a failing plan.
- **executor, on inline pages, never fixtures:**
  - resolution outcomes
  - focus establishment, forward, backward and unreachable
  - the actuator refusing a disallowed risk and refusing to act when focus is elsewhere
  - each guard firing and not firing
  - pre- and postconditions
  - the loop fingerprint across a whole re-render
  - trace scrubbing
- **Guards on inline pages** written from provider documentation: the auth-wall signals, including a challenge style that isn't fx-16's.
- **Integration:** the full suite at both viewports against section 8.
- **Fixture self-checks** for fx-25 and fx-26, and `bench validate`.

## 10. Docs

- **Decision 0009:** the plan schema, why expectations name rules, the deterministic tier scheme, guards as versioned files that can't produce findings, and the deferral of checkpoints. (0007 and 0008 came with PR #5.)
- `packages/executor/README.md`, and `kb/guards/README.md` with the guard file format.
- The brief's plan schema example updated to rule references, with a note pointing at 0009.
- README updates.

## Delivery

Two PRs, so the plan contract can be reviewed before the executor builds on it:

1. **PR A, plan and guards.**
   - the plan types, `validatePlan`, approval and fingerprint
   - the `kb/guards/` files, their loader and tests
   - the reference planner emitting plans, with the harness still running them, so nothing changes in scoring yet
   - fx-25 and fx-26 with self-checks
   - decision 0009
2. **PR B, executor.**
   - the step loop, actuator, focus establishment, guards and traces
   - the harness's control loop removed
   - the milestone 3 scorecards in `benchmarks/m3/`
   - the fixture lock extended to fx-25 and fx-26
   - docs

Each PR passes typecheck, unit tests, fixture self-checks and `bench validate`. I commit as I go on `claude/project-thread-3nl6ku`. I'll ask before pushing, and stop for your review rather than merging.
