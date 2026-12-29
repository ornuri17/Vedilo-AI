// The 2.3.1 check on hand-built flashes probes (decision #102). Its rule isn't in kb/rules yet, so
// the tests define one here, and the check is exported but kept out of CHECKS.

import { describe, expect, it } from "vitest";
import { createRegistry, type SeverityMap } from "@ally-ai/kb";
import type { ProbeResult, Rule } from "@ally-ai/shared";
import { CHECKS, FLASH_CHECKS, judge, threeFlashes } from "../src/index.ts";
import { fakeObservation, fakeSnapshot, rules } from "./fakes.ts";

const RULE: Rule = {
  id: "rule.flash.three-flashes",
  version: 1,
  wcag: ["2.3.1"],
  appliesWhen: ["the view changes on screen"],
  preconditions: ["the view was recorded"],
  requiredEvidence: {
    confirmed_failure: ["more than three general or red flashes in one second over more than a quarter of a 341 by 256 px field"],
    pass: ["no more than three flashes in any second, or flashes on no more than a quarter of the field, for the recorded window"],
  },
  acceptedImplementations: [],
  notThisRule: [],
  inconclusiveWhen: [],
  limitations: ["test rule"],
  minEvidenceStrength: "browser_interaction",
};

type FlashesProbe = Extract<ProbeResult, { kind: "flashes" }>;
const PEAK = [{ kind: "screenshot" as const, ref: "run/screenshot/f-s1-flash-peak-1.png" }, { kind: "screenshot" as const, ref: "run/screenshot/f-s1-flash-peak-2.png" }];
const probe = (over: Partial<FlashesProbe> = {}): FlashesProbe => ({
  kind: "flashes", windowMs: 10_012, frames: 420, stopped: "limit", viewport: { width: 1280, height: 800 },
  general: { worstPerSecond: 0, area: 0 }, red: { worstPerSecond: 0, area: 0 }, evidence: [], ...over,
});
const observe = (...probes: FlashesProbe[]) => fakeObservation({ scenario: "initial-state", after: fakeSnapshot([]), probes });
const run = (...probes: FlashesProbe[]) => threeFlashes.run([observe(...probes)], RULE);

describe("rule.flash.three-flashes check", () => {
  it("confirms 4 general flashes a second over more than a quarter of the field, citing the peak frames", () => {
    const [result] = run(probe({ general: { worstPerSecond: 4, area: 0.2501, peakAtMs: 1200 }, evidence: PEAK }));
    expect(result).toMatchObject({ verdict: "confirmed_failure", criteria: ["2.3.1"], strength: "browser_interaction", evidence: PEAK });
    expect(result!.element).toBeUndefined();
    expect(result!.observed).toBe("recorded the view for 10.0 s (420 frames): 4 general flashes in one second, over 25% of a 341 by 256 px field, 1.2 s in");
  });

  it("confirms red flashes on their own", () => {
    const [result] = run(probe({ red: { worstPerSecond: 5, area: 1, peakAtMs: 0 } }));
    expect(result!.verdict).toBe("confirmed_failure");
    expect(result!.observed).toMatch(/: 5 red flashes in one second, over 100% of a 341 by 256 px field, 0\.0 s in$/);
  });

  it("names both kinds when both breach", () => {
    const [result] = run(probe({ general: { worstPerSecond: 6, area: 0.5, peakAtMs: 100 }, red: { worstPerSecond: 4, area: 0.3, peakAtMs: 200 } }));
    expect(result!.observed).toMatch(/6 general flashes .*; 4 red flashes /);
  });

  it("passes 3 flashes a second over the whole field: the count is at the threshold, not above it", () => {
    const [result] = run(probe({ general: { worstPerSecond: 3, area: 0, peakAtMs: 0 } }));
    expect(result!.verdict).toBe("pass");
    expect(result!.observed).toBe("recorded the view for 10.0 s (420 frames): at most 3 general and 0 red flashes in any one second");
  });

  it("passes many flashes on a quarter of the field or less, and says the area", () => {
    const [result] = run(probe({ general: { worstPerSecond: 6, area: 0.25, peakAtMs: 0 } }));
    expect(result!.verdict).toBe("pass");
    expect(result!.observed).toMatch(/at most 6 general and 0 red flashes in any one second; general flashes covered at most 25% of a 341 by 256 px field$/);
  });

  it("says a still view stopped after a second", () => {
    const [result] = run(probe({ stopped: "static", windowMs: 1003, frames: 1 }));
    expect(result).toMatchObject({ verdict: "pass", observed: "nothing on screen changed in the first 1.0 s of recording the view: at most 0 general and 0 red flashes in any one second" });
  });

  it("judges each recording, and nothing without one", () => {
    expect(run(probe(), probe({ general: { worstPerSecond: 8, area: 1, peakAtMs: 0 } })).map((result) => result.verdict)).toEqual(["pass", "confirmed_failure"]);
    expect(threeFlashes.run([fakeObservation({ scenario: "initial-state", after: fakeSnapshot([]) })], RULE)).toEqual([]);
  });

  it("keeps judge()'s contract with the rule loaded; a finding waits for 2.3.1 in the spec's scope", () => {
    const registry = createRegistry([...rules.all(), RULE]);
    const severity: SeverityMap = { version: 1, severityFor: () => "serious" };
    const judged = (...probes: FlashesProbe[]) => judge({ runId: "run_flash", observations: [observe(...probes)], checks: FLASH_CHECKS, rules: registry, severity });
    const passed = judged(probe());
    expect(passed.findings).toEqual([]);
    expect(passed.results.map((result) => result.verdict)).toEqual(["pass"]);
    // The spec row for 2.3.1 (shared/src/scope.ts) comes with the rule, in its own card.
    expect(() => judged(probe({ general: { worstPerSecond: 5, area: 1, peakAtMs: 0 } }))).toThrow(/WCAG_OUT_OF_SCOPE 2\.3\.1/);
  });
});

describe("registration", () => {
  it("is not in CHECKS while kb/rules has no rule for it, because judge() would throw", () => {
    expect(FLASH_CHECKS).toEqual([threeFlashes]);
    for (const check of FLASH_CHECKS) expect(CHECKS).not.toContain(check);
    expect(rules.has(threeFlashes.ruleId)).toBe(false);
    expect(() => judge({ runId: "run_flash", observations: [], checks: FLASH_CHECKS, rules, severity: { version: 1, severityFor: () => "serious" } })).toThrow(/the rule doesn't exist/);
  });
});
