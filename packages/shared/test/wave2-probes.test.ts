// The wave 2 probe names (decision #190): validatePlan applies each one's risk floor, and
// pointer-cancel, which presses the pointer on its target, needs a target like the other probes
// that activate one.

import { describe, expect, it } from "vitest";
import { actionRiskFloor, activatesTarget, PROBES, validatePlan, type Plan, type PlanStep, type ProbeName, type RiskClass, type RuleLookup } from "../src/index.ts";

const rules: RuleLookup = { get: () => undefined, has: () => false };
const TARGET = { role: "button", name: "Save" };

function issues(probe: ProbeName, risk: RiskClass, target = activatesTarget(probe)): string[] {
  const step: PlanStep = { id: "s1", intent: `run ${probe}`, action: { type: "probe", probe }, risk, pre: [], post: [], settleBudgetMs: 500, expect: [], ...(target ? { target: TARGET } : {}) };
  const plan: Plan = {
    format: "ally-ai.plan/v1",
    planId: "plan_wave2",
    target: { url: "http://localhost/page", classification: "form", confidence: 1 },
    source: "reference-planner",
    createdAt: "2026-12-30T00:00:00Z",
    flows: [{ id: "f", scenario: "initial-state", goal: "probe the view", dependsOn: [], allowedSensitiveActions: [], stop: { kind: "all-steps" }, steps: [step] }],
  };
  const result = validatePlan(plan, rules);
  return result.ok ? [] : result.issues.map((issue) => issue.code);
}

const FLOORS: [ProbeName, RiskClass][] = [
  ["motion-watch", "read"],
  ["character-keys", "submit"],
  ["pointer-cancel", "submit"],
  ["device-motion", "submit"],
];

describe("the wave 2 probes", () => {
  it.each(FLOORS)("%s is a plan probe with risk floor %s", (probe, floor) => {
    expect(PROBES).toContain(probe);
    expect(actionRiskFloor({ type: "probe", probe })).toBe(floor);
    expect(issues(probe, floor)).toEqual([]);
  });

  it.each(FLOORS.filter(([, floor]) => floor === "submit"))("validatePlan rejects %s declared below %s", (probe) => {
    expect(issues(probe, "read")).toEqual(["RISK_BELOW_ACTION"]);
    expect(issues(probe, "type")).toEqual(["RISK_BELOW_ACTION"]);
  });

  it("only pointer-cancel activates its target, and so needs one", () => {
    expect(FLOORS.map(([probe]) => activatesTarget(probe))).toEqual([false, false, true, false]);
    expect(issues("pointer-cancel", "submit", false)).toEqual(["TARGET_REQUIRED"]);
    expect(issues("character-keys", "submit", false)).toEqual([]);
  });

  it("speech-check (decision #275) only starts media: a read with no target", () => {
    expect(PROBES).toContain("speech-check");
    expect(actionRiskFloor({ type: "probe", probe: "speech-check" })).toBe("read");
    expect(activatesTarget("speech-check")).toBe(false);
    expect(issues("speech-check", "read")).toEqual([]);
  });

  it("media-frames (decision #285) only pauses, seeks and draws the media: a read with no target", () => {
    expect(PROBES.at(-1)).toBe("media-frames");
    expect(actionRiskFloor({ type: "probe", probe: "media-frames" })).toBe("read");
    expect(activatesTarget("media-frames")).toBe(false);
    expect(issues("media-frames", "read")).toEqual([]);
  });

  it("leaves the risk floors of the probes before it as they were", () => {
    const floors = Object.fromEntries(PROBES.slice(0, PROBES.indexOf("motion-watch")).map((probe) => [probe, actionRiskFloor({ type: "probe", probe })]));
    expect(floors).toEqual({
      "tab-sequence": "read", trap: "submit", paste: "type", "pointer-activation": "submit", "browse-walk": "read", "hover-content": "read", "widget-keys": "read",
      "dialog-focus": "submit", "view-facts": "read", "flash-record": "read", reflow: "read", orientation: "read", "clock-advance": "read", "text-resize": "read",
      "text-spacing": "read", "input-change": "submit",
    });
  });
});
