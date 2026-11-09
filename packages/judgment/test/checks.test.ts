// Pure unit tests of the checks on hand-built observations: the check contract, and the cases a
// browser page can't produce on demand (a screenshot comparison that couldn't be made, a missing
// clipboard).

import { describe, expect, it } from "vitest";
import type { FieldStyle, ProbeResult } from "@ally-ai/shared";
import { CHECKS, judge, NOT_TESTED } from "../src/index.ts";
import { pasteAllowed } from "../src/checks/auth.ts";
import { focusOrder, focusVisible } from "../src/checks/focus.ts";
import { actedKey, erroredFields } from "../src/checks/util.ts";
import { fakeObservation, fakeSnapshot, rules, severity } from "./fakes.ts";

describe("the check contract", () => {
  it("has exactly one check or not-tested entry for the latest version of every rule", () => {
    const covered = [...CHECKS.map((check) => check.ruleId), ...NOT_TESTED.map((entry) => entry.ruleId)].sort();
    const latest = [...new Set(rules.all().map((rule) => rule.id))].sort();
    expect(covered).toEqual(latest);
    for (const check of CHECKS) expect(check.ruleVersion, check.ruleId).toBe(rules.latest(check.ruleId)!.version);
  });

  it("emits only verdicts its rule defines, plus inconclusive", () => {
    for (const check of CHECKS) {
      const rule = rules.get(check.ruleId, check.ruleVersion)!;
      const allowed = new Set([...Object.keys(rule.requiredEvidence), "inconclusive"]);
      for (const verdict of check.emits) expect(allowed.has(verdict), `${check.ruleId} emits ${verdict}`).toBe(true);
    }
  });
});

const STYLE = { outlineStyle: "none", outlineWidth: "0px", outlineColor: "rgb(0, 0, 0)", outlineOffset: "0px", boxShadow: "none", borderColor: "rgb(0, 0, 0)", borderWidth: "1px", backgroundColor: "rgb(255, 255, 255)", textDecoration: "none" };
const RING = { ...STYLE, outlineStyle: "solid", outlineWidth: "2px" };
const SHOTS = [{ kind: "screenshot" as const, ref: "focus-a-focused.png" }, { kind: "screenshot" as const, ref: "focus-a-unfocused.png" }];

function focusObservation(styleChanged: boolean, screenshotChanged: boolean | null) {
  const snapshot = fakeSnapshot([{ key: "a", role: "button", name: "Save", bounds: { x: 0, y: 0, width: 80, height: 30 } }]);
  const probe: ProbeResult = { kind: "focus-style", key: "a", unfocused: STYLE, focused: styleChanged ? RING : STYLE, styleChanged, screenshotChanged, evidence: SHOTS };
  return fakeObservation({ scenario: "keyboard-traversal", after: snapshot, probes: [probe] });
}

describe("rule.focus.visible on comparisons that couldn't be made (condition 3)", () => {
  it("is inconclusive, never a pass, when the screenshots couldn't be compared", () => {
    for (const styleChanged of [true, false]) {
      const results = focusVisible.run([focusObservation(styleChanged, null)], rules.get("rule.focus.visible", 1)!);
      expect(results.map((result) => result.verdict)).toEqual(["inconclusive"]);
    }
  });

  it("stays inconclusive through judgment: the finding and its coverage entry", () => {
    const { findings, coverage } = judge({ runId: "run_test", observations: [focusObservation(true, null)], checks: [focusVisible], rules, severity });
    expect(findings.map((finding) => finding.verdict)).toEqual(["inconclusive"]);
    expect(coverage.find((entry) => entry.ruleId === "rule.focus.visible")?.outcome).toBe("inconclusive");
  });

  it("is inconclusive when only one of style and screenshot changed", () => {
    const rule = rules.get("rule.focus.visible", 1)!;
    expect(focusVisible.run([focusObservation(true, false)], rule).map((result) => result.verdict)).toEqual(["inconclusive"]);
    expect(focusVisible.run([focusObservation(false, true)], rule).map((result) => result.verdict)).toEqual(["inconclusive"]);
  });

  it("suspects no change in either, and passes a change in both", () => {
    const rule = rules.get("rule.focus.visible", 1)!;
    expect(focusVisible.run([focusObservation(false, false)], rule).map((result) => result.verdict)).toEqual(["suspected_failure"]);
    expect(focusVisible.run([focusObservation(true, true)], rule).map((result) => result.verdict)).toEqual(["pass"]);
  });
});

describe("rule.auth.paste-allowed without a clipboard", () => {
  it("is inconclusive", () => {
    const snapshot = fakeSnapshot([{ key: "pw", role: "textbox", name: "Password", dom: { tag: "input", attributes: { type: "password" }, pointerCursor: false, clickSignals: [], fixedOrSticky: false }, bounds: { x: 0, y: 0, width: 200, height: 30 } }]);
    const observation = fakeObservation({ scenario: "fill-form", after: snapshot, probes: [{ kind: "paste", key: "pw", clipboardAvailable: false, pasted: false }] });
    expect(pasteAllowed.run([observation], rules.get("rule.auth.paste-allowed", 1)!).map((result) => result.verdict)).toEqual(["inconclusive"]);
  });
});

describe("visual error marking (PR B plan, decision 2)", () => {
  const plain: FieldStyle = { borderColor: "rgb(120, 120, 120)", borderWidth: "1px", borderStyle: "solid", outlineStyle: "none", outlineWidth: "0px", outlineColor: "rgb(0, 0, 0)", boxShadow: "none", backgroundColor: "rgb(255, 255, 255)" };
  const field = (key: string, name: string) => ({ key, role: "textbox", name, bounds: { x: 0, y: 0, width: 200, height: 30 } });
  const styleProbe = (key: string, after: Partial<FieldStyle>, validAfter: boolean | null, requiredEmptyAfter: boolean): ProbeResult => ({
    kind: "field-style", key, before: plain, after: { ...plain, ...after }, focusedBefore: false, focusedAfter: false, validAfter, requiredEmptyAfter,
  });

  it("counts a restyled field only when it is invalid by its own constraints, and ignores outline and box-shadow", () => {
    const snapshot = fakeSnapshot([field("valid", "Work email"), field("empty", "Full name"), field("bad", "Backup email"), field("ring", "Company"), field("aria", "Phone")]);
    snapshot.nodes.aria!.states.invalid = true;
    const observation = fakeObservation({
      scenario: "empty-submit",
      after: snapshot,
      probes: [
        styleProbe("valid", { borderColor: "rgb(0, 150, 0)" }, true, false), // green border on a valid field
        styleProbe("empty", { borderColor: "rgb(200, 0, 0)" }, false, true),
        styleProbe("bad", { backgroundColor: "rgb(255, 230, 230)" }, false, false),
        styleProbe("ring", { outlineStyle: "solid", boxShadow: "rgb(200, 0, 0) 0px 0px 0px 2px" }, false, true), // outline only
      ],
    });
    expect(erroredFields(observation)).toEqual([
      { key: "empty", via: "visual" },
      { key: "bad", via: "visual" },
      { key: "aria", via: "aria-invalid" },
    ]);
  });
});

describe("the element acted on", () => {
  const before = fakeSnapshot([
    { key: "field", role: "textbox", name: "Full name", bounds: { x: 0, y: 0, width: 200, height: 30 } },
    { key: "go", role: "generic", name: "", text: "Create account", bounds: { x: 0, y: 40, width: 120, height: 30 } },
  ]);
  const step = (probes: ProbeResult[]) =>
    fakeObservation({
      scenario: "empty-submit",
      before,
      after: before,
      probes,
    });
  const withDiff = (probes: ProbeResult[]) => {
    const observation = step(probes);
    observation.browser.diff = { added: [], removed: [], changed: [], focus: { from: "field", to: "root" }, liveRegionChanges: [] };
    return observation;
  };

  it("is the activation that performed the step: a failed Enter in a field followed by the pointer is the pointer's", () => {
    const fallback: ProbeResult[] = [
      { kind: "activation", key: "go", via: "implicit-submit", stateChanged: false, field: "field" },
      { kind: "activation", key: "go", via: "pointer", stateChanged: true },
    ];
    expect(actedKey(step(fallback))).toBeUndefined();
    // Where a click leaves focus is the pointer's doing, so focus order has nothing to judge.
    expect(focusOrder.run([withDiff(fallback)], rules.get("rule.focus.order", 1)!)).toEqual([]);
    expect(actedKey(step([{ kind: "activation", key: "go", via: "implicit-submit", stateChanged: true, field: "field" }]))).toBe("field");
    expect(actedKey(step([{ kind: "activation", key: "go", via: "keyboard", stateChanged: true }]))).toBe("go");
  });
});
