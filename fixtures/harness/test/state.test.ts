// --state in the harness (issue #146): a named state or a refusal, and a page measured out of its
// state is a StateNotReachedError, which the CLI turns into one environment_error test failure.

import { describe, expect, it } from "vitest";
import type { Page } from "playwright";
import { RUN_STATES, type RunState } from "@ally-ai/shared";
import type { StateCheck } from "@ally-ai/capture";
import { enterState, ENTER_STATE_FLOW, stateArg, stateFailureEntry, StateNotReachedError } from "../src/state.ts";

const measured = (reached: boolean, problems: string[] = []) => async (): Promise<StateCheck> => ({ reached, measured: { innerWidth: 320, innerHeight: 568, devicePixelRatio: 1 }, problems });
// A size-only state never touches the page before measuring, so no browser is needed.
const page = {} as Page;

describe("--state", () => {
  it("takes a named state and refuses any other", () => {
    expect(stateArg("small-320")).toBe(RUN_STATES["small-320"]);
    expect(() => stateArg("phone")).toThrow(/--state must be one of desktop-1280, .*small-320/);
    expect(() => stateArg("toString")).toThrow(/--state must be one of/);
  });

  it("enters a size-only state when the page measures in it", async () => {
    await expect(enterState(page, RUN_STATES["small-320"], measured(true))).resolves.toBeUndefined();
  });

  it("throws StateNotReachedError, with the measurement, when the page isn't in the state", async () => {
    const state: RunState = RUN_STATES["small-320"];
    const error = await enterState(page, state, measured(false, ["the page lays out at 980 by 568 pixels, not 320 by 568"])).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(StateNotReachedError);
    expect((error as StateNotReachedError).message).toBe("the page didn't enter the small-320 state: the page lays out at 980 by 568 pixels, not 320 by 568");
    expect((error as StateNotReachedError).check.reached).toBe(false);
  });

  it("reports such a page as one environment_error test failure and nothing judged", () => {
    const error = new StateNotReachedError(RUN_STATES["text-spacing"], { reached: false, measured: { innerWidth: 1280, innerHeight: 800, devicePixelRatio: 1 }, problems: ["3 of 40 text samples kept their own spacing"] });
    const evidence = [{ kind: "computed_style" as const, ref: "run/computed_style/state-check.json" }];
    expect(stateFailureEntry("page-a", "run", error, evidence)).toEqual({
      fixture: "page-a",
      flows: [{ flowId: ENTER_STATE_FLOW, scenario: "initial-state", status: "test_failure" }],
      findings: [],
      testFailures: [{ runId: "run", flowId: ENTER_STATE_FLOW, stepId: "s0", reason: "environment_error", detail: error.message, evidence }],
      coverage: [],
    });
  });
});
