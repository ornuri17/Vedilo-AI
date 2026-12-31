// The 2.5.2 pointer-cancel check (decision #196) on hand-built probe results. Its rule isn't in
// kb/rules yet, so the test defines it here, and the check is kept out of CHECKS.

import { describe, expect, it } from "vitest";
import type { PointerCancelProbe, PointerCancelTarget, Rule } from "@ally-ai/shared";
import { CHECKS } from "../src/index.ts";
import { POINTER_CANCEL_CHECKS, pointerCancellation, targetVerdict } from "../src/checks/pointer-cancel.ts";
import { fakeObservation, fakeSnapshot } from "./fakes.ts";

const RULE: Rule = {
  id: "rule.pointer.cancellation", version: 1, wcag: ["2.5.2"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { suspected_failure: ["the press acts on the down event and moving off doesn't cancel it"], pass: ["the press acts on release, or the release undoes it"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["the change can't be tied to the press"], limitations: ["test rule"], minEvidenceStrength: "browser_interaction",
};

const EVIDENCE = [{ kind: "tree_diff" as const, ref: "run/tree_diff/f-s1-pointer-cancel-1-pressed.json" }, { kind: "tree_diff" as const, ref: "run/tree_diff/f-s1-pointer-cancel-1-released.json" }];
const QUIET = { nodes: 0, context: false };
const target = (over: Partial<PointerCancelTarget> = {}): PointerCancelTarget => ({ key: "send", role: "button", name: "Send", onPress: [], afterRelease: [], evidence: [], ...over });
const DOWN = target({ onPress: ["content"], afterRelease: ["content"], repeated: true, evidence: EVIDENCE });
const probe = (over: Partial<PointerCancelProbe> = {}): PointerCancelProbe => ({ kind: "pointer-cancel", key: "main", targets: [], skipped: [], notTried: 0, changedAlone: QUIET, evidence: [], ...over });
const snapshot = fakeSnapshot([{ key: "main", role: "main" }, { key: "send", role: "button", name: "Send", parent: "main" }, { key: "save", role: "button", name: "Save", parent: "main" }]);
const run = (...probes: PointerCancelProbe[]) => pointerCancellation.run([fakeObservation({ scenario: "initial-state", after: snapshot, probes })], RULE);
const verdicts = (...probes: PointerCancelProbe[]) => run(...probes).map((entry) => entry.verdict);

describe("each target's verdict", () => {
  it("reports an action that runs on the down event and stays after moving off and releasing (F101)", () => {
    const judged = targetVerdict(DOWN, QUIET);
    expect(judged).toEqual({ verdict: "suspected_failure", observed: `pressing the pointer down on button "Send" changed the page's content before release, and the page's content stayed changed once the pointer moved off it and was released there: the action runs on the down event and moving off doesn't cancel it` });
    expect(targetVerdict(target({ onPress: ["new-document"], afterRelease: ["new-document"], repeated: true }), QUIET).verdict).toBe("suspected_failure");
  });

  it("passes a target that does nothing on press, and one whose release undoes the press", () => {
    expect(targetVerdict(target(), QUIET)).toEqual({ verdict: "pass" });
    expect(targetVerdict(target({ onPress: ["content"] }), QUIET)).toEqual({ verdict: "pass" });
  });

  it("is inconclusive when the change didn't happen again on the second press", () => {
    for (const repeated of [false, undefined]) {
      const judged = targetVerdict({ ...DOWN, repeated }, QUIET);
      expect(judged.verdict).toBe("inconclusive");
      expect("observed" in judged && judged.observed).toMatch(/made again from the page put back, didn't do it again$/);
    }
  });

  it("is inconclusive when the page changed by itself, its content or its context", () => {
    for (const changedAlone of [{ nodes: 2, context: false }, { nodes: 0, context: true }]) {
      const judged = targetVerdict(DOWN, changedAlone);
      expect(judged.verdict).toBe("inconclusive");
      expect("observed" in judged && judged.observed).toMatch(/changed by itself with no input/);
    }
    // A pass doesn't rest on the page being still: what changed by itself is left out of the comparisons.
    expect(targetVerdict(target(), { nodes: 2, context: true }).verdict).toBe("pass");
  });

  it("is inconclusive when something changed only after the release off the target", () => {
    const judged = targetVerdict(target({ afterRelease: ["submitted"] }), QUIET);
    expect(judged.verdict).toBe("inconclusive");
    expect("observed" in judged && judged.observed).toMatch(/a form submission had changed, but nothing changed on the press itself/);
  });
});

describe("rule.pointer.cancellation check", () => {
  it("gives one result per reported target, with its evidence and element, and one pass for the rest", () => {
    const results = run(probe({ targets: [DOWN, target({ key: "save", name: "Save" })] }));
    expect(results.map((entry) => entry.verdict)).toEqual(["suspected_failure", "pass"]);
    expect(results[0]).toMatchObject({ ruleId: "rule.pointer.cancellation", ruleVersion: 1, criteria: ["2.5.2"], strength: "browser_interaction", element: { key: "send" }, evidence: EVIDENCE });
    expect(results[0]!.assumptions).toEqual(["The press isn't essential to the function, and what it does can't be undone by other means; neither is tested."]);
    expect(results[1]!.observed).toBe("1 target(s) did nothing on the pointer's press that stayed once it moved off and was released there");
  });

  it("says what wasn't tested, in one inconclusive: skipped targets and those past the limit, never a pass", () => {
    const skipped: PointerCancelProbe["skipped"] = [
      { key: "del", role: "button", name: "Delete account", reason: "consequence" },
      { key: "under", role: "link", name: "Help", reason: "no-point" },
      { key: "in", role: "button", name: "Inside", reason: "no-rest-point" },
      { key: "old", role: "button", name: "Old", reason: "gone" },
    ];
    const results = run(probe({ skipped, notTried: 3 }));
    expect(results.map((entry) => entry.verdict)).toEqual(["inconclusive"]);
    expect(results[0]!.observed).toBe(`not tested: button "Delete account" would pay or delete, so it wasn't pressed; link "Help" had no point on top where the pointer could land; button "Inside" had nowhere off it to release the pointer over nothing interactive; button "Old" was gone from the page when its turn came; 3 target(s) past the probe's limit weren't pressed`);
    expect(results[0]!.element).toBeUndefined();
  });

  it("gives nothing for a probe with no target, and judges every probe of every observation", () => {
    expect(verdicts(probe())).toEqual([]);
    expect(verdicts(probe({ targets: [target()] }), probe({ targets: [DOWN] }))).toEqual(["pass", "suspected_failure"]);
  });

  it("is exported on its own and not in CHECKS", () => {
    expect(POINTER_CANCEL_CHECKS).toEqual([pointerCancellation]);
    expect(CHECKS).not.toContain(pointerCancellation);
    expect(CHECKS.map((check) => check.ruleId)).not.toContain("rule.pointer.cancellation");
  });
});
