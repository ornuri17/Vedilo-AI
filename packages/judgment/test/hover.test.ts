// The 1.4.13 check on hand-built hover-content probes. Its rule isn't in kb/rules yet, so the tests
// define one here, and the check is exported but kept out of CHECKS.

import { describe, expect, it } from "vitest";
import { createRegistry, type SeverityMap } from "@ally-ai/kb";
import type { ProbeResult, Rule } from "@ally-ai/shared";
import { CHECKS, contentOnHover, judge } from "../src/index.ts";
import { fakeObservation, fakeSnapshot, rules } from "./fakes.ts";

const RULE: Rule = {
  id: "rule.hover.content-on-hover",
  version: 1,
  wcag: ["1.4.13"],
  appliesWhen: ["content appears when the pointer moves onto an element or the element receives keyboard focus"],
  preconditions: ["the content is drawn by the page, not a browser title tooltip"],
  requiredEvidence: {
    suspected_failure: ["the content went away by itself, went away when the pointer moved onto it, or Escape didn't dismiss content that covers other content"],
    pass: ["the content stays, stays with the pointer on it, and Escape dismisses it"],
  },
  acceptedImplementations: [],
  notThisRule: [],
  inconclusiveWhen: ["a condition couldn't be tested"],
  limitations: ["test rule"],
  minEvidenceStrength: "browser_interaction",
};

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

  it("keeps judge()'s contract with the rule loaded; a finding waits for 1.4.13 in the spec's scope", () => {
    const registry = createRegistry([...rules.all(), RULE]);
    const severity: SeverityMap = { version: 1, severityFor: () => "moderate" };
    const run = (...probes: HoverProbe[]) => judge({ runId: "run_hover", observations: [observe(...probes)], checks: [contentOnHover], rules: registry, severity });
    const passed = run(probe(), probe({ via: "focus", hoverable: null }));
    expect(passed.findings).toEqual([]);
    expect(passed.results.map((result) => result.verdict)).toEqual(["pass", "pass"]);
    expect(passed.coverage).toEqual([expect.objectContaining({ wcag: "1.4.13", ruleId: RULE.id, outcome: "pass" })]);
    // The spec row for 1.4.13 (shared/src/scope.ts) comes with the rule, in its own card.
    expect(() => run(probe({ hoverable: false }))).toThrow(/WCAG_OUT_OF_SCOPE 1\.4\.13/);
  });
});

describe("registration", () => {
  it("is not in CHECKS while kb/rules has no rule for it, because judge() would throw", () => {
    expect(CHECKS).not.toContain(contentOnHover);
    expect(rules.has(contentOnHover.ruleId)).toBe(false);
    expect(() => judge({ runId: "run_hover", observations: [], checks: [contentOnHover], rules, severity: { version: 1, severityFor: () => "moderate" } })).toThrow(/the rule doesn't exist/);
  });
});
