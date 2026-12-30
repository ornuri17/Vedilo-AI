// The 1.4.13 check on hand-built hover-content probes, judged against its rule in kb/rules.

import { describe, expect, it } from "vitest";
import type { SeverityMap } from "@ally-ai/kb";
import type { ProbeResult } from "@ally-ai/shared";
import { CHECKS, contentOnHover, judge } from "../src/index.ts";
import { fakeObservation, fakeSnapshot, rules } from "./fakes.ts";

const RULE = rules.get("rule.hover.content-on-hover", 1)!;

type HoverProbe = Extract<ProbeResult, { kind: "hover-content" }>;
const BOX = { x: 10, y: 40, width: 200, height: 30 };
const probe = (over: Partial<HoverProbe> = {}): HoverProbe => ({
  kind: "hover-content", key: "help", via: "pointer", content: ["tip"], bounds: BOX, coversOther: true, reproduced: true,
  persistent: true, hoverable: true, dismissible: true, waitedMs: 2000, evidence: [{ kind: "tree_diff", ref: "run/tree_diff/f-s1-hover-content-1.json" }], ...over,
});
const snapshot = fakeSnapshot([{ key: "help", role: "button", name: "Help", bounds: { x: 10, y: 10, width: 60, height: 30 } }]);
const observe = (...probes: HoverProbe[]) => fakeObservation({ scenario: "initial-state", after: snapshot, probes });
const verdicts = (...probes: HoverProbe[]) => contentOnHover.run([observe(...probes)], RULE).map((result) => result.verdict);

describe("rule.hover.content-on-hover check", () => {
  it("passes content that stays, can be hovered and is dismissed with Escape, by pointer and by focus", () => {
    expect(verdicts(probe(), probe({ via: "focus", hoverable: null }))).toEqual(["pass", "pass"]);
  });

  it("suspects content Escape can't dismiss when it covers other content", () => {
    const [result] = contentOnHover.run([observe(probe({ dismissible: false }))], RULE);
    expect(result).toMatchObject({ verdict: "suspected_failure", criteria: ["1.4.13"], strength: "browser_interaction", element: { key: "help" } });
    expect(result!.observed).toMatch(/Escape didn't dismiss it/);
    expect(result!.evidence).toEqual(probe().evidence);
  });

  it("is inconclusive for content Escape can't dismiss that covers nothing, which the criterion allows", () => {
    expect(verdicts(probe({ dismissible: false, coversOther: false }))).toEqual(["inconclusive"]);
  });

  it("suspects content that vanishes when the pointer moves onto it", () => {
    expect(verdicts(probe({ hoverable: false }))).toEqual(["suspected_failure"]);
  });

  it("suspects content that disappears by itself, whatever the untested conditions", () => {
    const [result] = contentOnHover.run([observe(probe({ persistent: false, hoverable: null, dismissible: null }))], RULE);
    expect(result!.verdict).toBe("suspected_failure");
    expect(result!.observed).toMatch(/went away by itself within 2000 ms/);
  });

  it("is inconclusive when a condition couldn't be tested, never a pass", () => {
    expect(verdicts(probe({ hoverable: null }))).toEqual(["inconclusive"]);
    expect(verdicts(probe({ dismissible: null }))).toEqual(["inconclusive"]);
    expect(verdicts(probe({ persistent: null, hoverable: null, dismissible: null }))).toEqual(["inconclusive"]);
  });

  it("is inconclusive for content the probe couldn't show came from the element, whatever the conditions say", () => {
    const [result] = contentOnHover.run([observe(probe({ reproduced: false, persistent: null, hoverable: null, dismissible: null }))], RULE);
    expect(result).toMatchObject({ verdict: "inconclusive" });
    expect(result!.observed).toMatch(/stayed once the pointer left/);
    // Even a probe result that claims a failed condition: without the reproduction, it isn't evidence.
    expect(verdicts(probe({ reproduced: false, persistent: false }), probe({ reproduced: false }))).toEqual(["inconclusive", "inconclusive"]);
  });

  it("says nothing about a trigger the observation's view doesn't hold", () => {
    expect(verdicts(probe({ key: "gone" }))).toEqual([]);
  });

  it("keeps judge()'s contract with its rule: passes are coverage, a failure is a valid suspected 1.4.13 finding", () => {
    const severity: SeverityMap = { version: 1, severityFor: () => "moderate" };
    const run = (...probes: HoverProbe[]) => judge({ runId: "run_hover", observations: [observe(...probes)], checks: [contentOnHover], rules, severity });
    const passed = run(probe(), probe({ via: "focus", hoverable: null }));
    expect(passed.findings).toEqual([]);
    expect(passed.results.map((result) => result.verdict)).toEqual(["pass", "pass"]);
    expect(passed.coverage).toEqual([expect.objectContaining({ wcag: "1.4.13", ruleId: RULE.id, outcome: "pass" })]);
    const failed = run(probe({ hoverable: false }));
    expect(failed.findings.map((finding) => [finding.verdict, finding.wcag, finding.evidenceStrength, finding.rule])).toEqual([["suspected_failure", ["1.4.13"], "browser_interaction", { id: RULE.id, version: 1 }]]);
    expect(failed.findings[0]!.limitations).toEqual(RULE.limitations);
  });
});

describe("registration", () => {
  it("is in CHECKS, with its rule in kb/rules", () => {
    expect(CHECKS).toContain(contentOnHover);
    expect(rules.has(contentOnHover.ruleId)).toBe(true);
    // The rule's cap is suspected: it defines no confirmed evidence, so the check can't confirm.
    expect(Object.keys(RULE.requiredEvidence).sort()).toEqual(["pass", "suspected_failure"]);
  });
});
