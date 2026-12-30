// The run state a harness run tests every page in (--state, issue #146). A page opens in the
// state's size and zoom (contextOptionsFor), gets the rest of the state applied (applyState, for
// zoom and text spacing), and is then measured (stateReached). A page that isn't in the state when
// measured is a test failure for that page, never a finding: nothing captured there would say
// what the page does in the state.

import type { Page } from "playwright";
import { applyState, stateReached, type StateCheck } from "@ally-ai/capture";
import { runState, RUN_STATE_IDS, type RunState, type TestFailure } from "@ally-ai/shared";

/** The named state for --state; throws, naming the known ids, for any other value. */
export function stateArg(id: string): RunState {
  const state = runState(id);
  if (!state) throw new Error(`--state must be one of ${RUN_STATE_IDS.join(", ")}, not ${id}`);
  return state;
}

/** Thrown by `enterState` when the page measures out of the state. */
export class StateNotReachedError extends Error {
  readonly state: RunState;
  readonly check: StateCheck;
  constructor(state: RunState, check: StateCheck) {
    super(`the page didn't enter the ${state.id} state: ${check.problems.join("; ")}`);
    this.name = "StateNotReachedError";
    this.state = state;
    this.check = check;
  }
}

/**
 * Puts a page opened with `contextOptionsFor(state)` fully into the state and checks it got there.
 * Only zoom and text spacing need `applyState`: a size alone is set by the context.
 */
export async function enterState(page: Page, state: RunState, measure: (page: Page, state: RunState) => Promise<StateCheck> = stateReached): Promise<void> {
  if (state.zoom !== undefined || state.textSpacing) await applyState(page, state);
  const check = await measure(page, state);
  if (!check.reached) throw new StateNotReachedError(state, check);
}

/** The flow a page that never entered the state reports its test failure on. */
export const ENTER_STATE_FLOW = "enter-state";

/** A results entry for a page that couldn't enter the state: one environment_error test failure and nothing judged. */
export function stateFailureEntry(fixture: string, runId: string, error: StateNotReachedError, evidence: TestFailure["evidence"]) {
  const testFailure: TestFailure = { runId, flowId: ENTER_STATE_FLOW, stepId: "s0", reason: "environment_error", detail: error.message, evidence };
  return {
    fixture,
    flows: [{ flowId: ENTER_STATE_FLOW, scenario: "initial-state" as const, status: "test_failure" as const }],
    findings: [],
    testFailures: [testFailure],
    coverage: [],
  };
}
