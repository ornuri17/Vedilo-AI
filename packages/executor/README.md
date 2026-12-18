# @ally-ai/executor

The constrained executor (milestone 3; decision 0009). `runPlan(plan, approval, deps)` runs every flow of an approved, validated plan. It returns observations, test failures, flow records and a trace per step, and judges nothing.

## The step loop

For each flow, in a fresh browser context:

1. **Budgets.** Steps, wall time and LLM calls (`kb/guards/budgets`). The LLM budget is 0 in milestone 3. Wall time is checked before each step, so one step can run past `maxWallMs` by up to its settle and retry budget.
2. **Preconditions** on the live view.
3. **Auth walls**, before any step that types or submits, judged on the stricter of the declared risk and the risk the action carries (typing is `type`, activating is `submit`). These are CAPTCHA services' loaders and widgets, text asking for a CAPTCHA's test, or a password page on another origin (`kb/guards/auth-walls`). Steps that only read the view still run.
4. **Target resolution** by role and accessible name. Exactly one visible, enabled match is required:
   - none is `target_not_found`
   - more than one is `ambiguous_target`
   - matches that are all disabled park the flow

   View-level steps (`fill-view`, `submit-view`) find their targets on the live view with `packages/discovery`, and the trace lists them.
5. **Risk.** The strictest of three classes must be allowed for the flow: the plan's declared class, the class the action carries, and the class inferred from the activated control's name (`kb/guards/risk`). `delete` and `pay` never are. `validatePlan` also rejects a step declared below its action's class.
6. **Act** through capture's observation builders. Focus is moved by Tab and confirmed on the target's semantic key before Enter. The pointer is used only when the step sets `pointerFallback`.
7. **Settle**, within the step's budget and a retry capped by the budgets guard.
8. **Postconditions**, recorded in the trace and never a finding.
9. **Next view.** A submit that replaces the view's fields is recorded under the `next-step` scenario, and the flow's `onNewView` steps follow.
10. **Loop check** after every activation. The same state fingerprint (URL plus a hash of the visible semantic keys) seen `loop.maxRepeats` times stops the flow as `budget_exceeded`.

Before any flow runs, the approval must bind to the plan's hash, and every fingerprinted target must still resolve to its approved key. Otherwise the plan is refused, or every flow ends as `site_changed`. An approval of kind `fixture` is accepted only for pages on a loopback address, where the fixture server runs.

## Outcomes

| Outcome | Flow status | Counted as a finding |
| --- | --- | --- |
| Reached its stop condition | `completed` | no; judgment reads the observations |
| A guard or resolution stopped it, or the environment failed | `test_failure`, with a `TestFailure` that cites the last view and the step's trace | never |
| Disabled target, or a dependency didn't complete | `parked` | never |

## Traces

`TraceStep` (`packages/shared/src/trace.ts`) records the step's intent, target and resolution, focus, the planned action (value sources only, never values), declared, inferred and effective risk, every guard decision with its version, pre- and postconditions, settle, evidence, deviation, outcome, timings and deterministic reasons. Each trace is written through the evidence store, so it is scrubbed, as `trace_step/<flow>-<step>-<planStep>-trace.json`. Its ref is added to the step's observation, so every finding cites the trace of the steps behind it.

## Trusted input

The executor sends no input of its own, and evaluates no page code. Capture's builders send input through `page.keyboard` and `page.mouse` only. `test/trusted-input.test.ts` fails the build if either package dispatches events, calls `element.click()` or `element.focus()`, or types through locator helpers.
