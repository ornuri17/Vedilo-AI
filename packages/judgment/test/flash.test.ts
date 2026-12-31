// The 2.3.1 check on hand-built flashes probes (decision #102), with its rule from kb/rules and in
// CHECKS (decision 173-flash-rule).

import { describe, expect, it } from "vitest";
import { validateCoverageEntry, validateFinding, type FlashSummary, type ProbeResult } from "@ally-ai/shared";
import { CHECKS, FLASH_CHECKS, judge, threeFlashes } from "../src/index.ts";
import { fakeObservation, fakeSnapshot, rules, severity } from "./fakes.ts";

const RULE = rules.latest("rule.flash.three-flashes")!;

type FlashesProbe = Extract<ProbeResult, { kind: "flashes" }>;
/** Flashes whose parts flash together: the per-part and the together counts agree. */
const together = (worstPerSecond: number, area: number, peakAtMs?: number): FlashSummary => ({ worstPerSecond, area, together: { perSecond: worstPerSecond, area }, ...(peakAtMs !== undefined ? { peakAtMs } : {}) });
/** Parts that flash out of step, as moving content does: nothing flashes together. */
const apart = (worstPerSecond: number, area: number, peakAtMs?: number): FlashSummary => ({ worstPerSecond, area, together: { perSecond: 0, area: 0 }, ...(peakAtMs !== undefined ? { peakAtMs } : {}) });
const PEAK = [{ kind: "screenshot" as const, ref: "run/screenshot/f-s1-flash-peak-1.png" }, { kind: "screenshot" as const, ref: "run/screenshot/f-s1-flash-peak-2.png" }];
const probe = (over: Partial<FlashesProbe> = {}): FlashesProbe => ({
  kind: "flashes", windowMs: 10_012, frames: 420, stopped: "limit", viewport: { width: 1280, height: 800 },
  general: apart(0, 0), red: apart(0, 0), evidence: [], ...over,
});
const observe = (...probes: FlashesProbe[]) => fakeObservation({ scenario: "initial-state", after: fakeSnapshot([]), probes });
const run = (...probes: FlashesProbe[]) => threeFlashes.run([observe(...probes)], RULE);

describe("rule.flash.three-flashes check", () => {
  it("confirms 4 general flashes a second over more than a quarter of the field, citing the peak frames", () => {
    const [result] = run(probe({ general: together(4, 0.2501, 1200), evidence: PEAK }));
    expect(result).toMatchObject({ verdict: "confirmed_failure", criteria: ["2.3.1"], strength: "browser_interaction", evidence: PEAK });
    expect(result!.element).toBeUndefined();
    expect(result!.observed).toBe("recorded the view for 10 s: 4 general flashes in one second, together over 25% of a 341 by 256 px field, 1.2 s in");
  });

  it("confirms red flashes on their own", () => {
    const [result] = run(probe({ red: together(5, 1, 0) }));
    expect(result!.verdict).toBe("confirmed_failure");
    expect(result!.observed).toMatch(/: 5 red flashes in one second, together over 100% of a 341 by 256 px field, 0\.0 s in$/);
  });

  it("names both kinds when both breach", () => {
    const [result] = run(probe({ general: together(6, 0.5, 100), red: together(4, 0.3, 200) }));
    expect(result!.observed).toMatch(/6 general flashes .*; 4 red flashes /);
  });

  it("confirms on the together count, which may be below the count of the busiest part", () => {
    const [result] = run(probe({ general: { worstPerSecond: 7, area: 0.9, together: { perSecond: 4, area: 0.3 }, peakAtMs: 500 } }));
    expect(result!.verdict).toBe("confirmed_failure");
    expect(result!.observed).toMatch(/: 4 general flashes in one second, together over 30% of a 341 by 256 px field, 0\.5 s in$/);
  });

  it("is inconclusive when parts flash over the threshold but not together, as scrolling text does, and says a person must look", () => {
    const [result] = run(probe({ general: apart(6, 0.9766, 300) }));
    expect(result).toMatchObject({ verdict: "inconclusive", criteria: ["2.3.1"], strength: "browser_interaction" });
    expect(result!.observed).toBe(
      "recorded the view for 10 s: parts of the view had up to 6 general flashes in one second, over 98% of a 341 by 256 px field, 0.3 s in, but not together; " +
        "the screen's brightness over that area didn't flash with them, which is what moving content such as scrolling text or a pan does; whether a flash hides in it needs a person to watch the page",
    );
  });

  it("is inconclusive when the parts flash together on a quarter of the field or less but apart over more", () => {
    const [result] = run(probe({ red: { worstPerSecond: 5, area: 0.6, together: { perSecond: 5, area: 0.25 }, peakAtMs: 0 } }));
    expect(result!.verdict).toBe("inconclusive");
    expect(result!.observed).toMatch(/up to 5 red flashes in one second, over 60% of a 341 by 256 px field, 0\.0 s in, but not together/);
  });

  it("confirms one kind that flashes together even when the other only flashes apart", () => {
    const [result] = run(probe({ general: apart(6, 1), red: together(4, 0.5, 0) }));
    expect(result!.verdict).toBe("confirmed_failure");
    expect(result!.observed).toMatch(/: 4 red flashes in one second, together over 50%/);
    expect(result!.observed).not.toMatch(/general/);
  });

  it("passes 3 flashes a second over the whole field: the count is at the threshold, not above it", () => {
    const [result] = run(probe({ general: together(3, 0, 0) }));
    expect(result!.verdict).toBe("pass");
    expect(result!.observed).toBe("recorded the view for 10 s: at most 3 general and 0 red flashes in any one second");
  });

  it("passes many flashes on a quarter of the field or less, and says the area", () => {
    const [result] = run(probe({ general: together(6, 0.25, 0) }));
    expect(result!.verdict).toBe("pass");
    expect(result!.observed).toMatch(/at most 6 general and 0 red flashes in any one second; general flashes covered at most 25% of a 341 by 256 px field$/);
  });

  it("is inconclusive when the frames came too late or too far apart to count, whatever the counts under the threshold (#222)", () => {
    for (const counts of [{}, { red: together(3, 1, 0) }, { general: together(6, 0.25, 0) }]) {
      const [result] = run(probe({ stopped: "unclear", frames: 21, ...counts }));
      expect(result!.verdict).toBe("inconclusive");
      expect(result!.observed).toMatch(/^recorded the view for 10 s: counted at most \d general and \d red flashes in any one second, but the browser sent its frames too late or too far apart to tell whether any one second had more than three flashes, so the counts may be below the page's; a person needs to watch the page/);
    }
    // A breach counted from late frames stands: they only lower a count.
    expect(run(probe({ stopped: "unclear", red: together(4, 1, 0) }))[0]!.verdict).toBe("confirmed_failure");
  });

  it("says a still view stopped half a second after its first frame, and a view that sent no frame", () => {
    const [still] = run(probe({ stopped: "static", windowMs: 530, frames: 1 }));
    expect(still).toMatchObject({ verdict: "pass", observed: "nothing on screen changed in the 0.5 s after the first frame of recording the view: at most 0 general and 0 red flashes in any one second" });
    const [blank] = run(probe({ stopped: "static", windowMs: 10_004, frames: 0 }));
    expect(blank).toMatchObject({ verdict: "pass", observed: "no frame of the view came in 10 s of recording: at most 0 general and 0 red flashes in any one second" });
  });

  // Decision 241-flash-reason-text: the window and frame count are measured, so a busy machine
  // changes them (fx-01 gave 0.5 s in one run and 0.6 s in the next). The text must not.
  it("gives the same text for the same verdict whatever window and frame count the machine measured", () => {
    const cases: { name: string; over: Partial<FlashesProbe> }[] = [
      { name: "still view", over: { stopped: "static", frames: 1 } },
      { name: "still view, two frames of one picture", over: { stopped: "static", frames: 2 } },
      { name: "no frame", over: { stopped: "static", frames: 0 } },
      { name: "clean recording", over: { general: together(3, 1, 0) } },
      { name: "frames too late to count (#222)", over: { stopped: "unclear" } },
      { name: "no frame by the limit (#222)", over: { stopped: "unclear", frames: 0 } },
      { name: "flashes apart", over: { general: apart(6, 1, 300) } },
      { name: "flashes together", over: { general: together(5, 1, 200) } },
    ];
    const windows = [501, 549, 551, 649, 1_020, 9_999, 10_000, 10_049, 10_051, 10_499, 10_600];
    const frameCounts = [1, 2, 60, 420, 601];
    for (const { name, over } of cases) {
      const texts = new Set<string>();
      for (const windowMs of windows) {
        for (const frames of over.frames === undefined ? frameCounts : [over.frames]) {
          for (const result of run(probe({ ...over, windowMs, frames }))) texts.add(`${result.verdict}: ${result.observed}`);
        }
      }
      expect([name, texts.size]).toEqual([name, 1]);
    }
  });

  it("judges each recording, and nothing without one", () => {
    expect(run(probe(), probe({ general: together(8, 1, 0) })).map((result) => result.verdict)).toEqual(["pass", "confirmed_failure"]);
    expect(run(probe({ general: apart(8, 1) })).map((result) => result.verdict)).toEqual(["inconclusive"]);
    expect(threeFlashes.run([fakeObservation({ scenario: "initial-state", after: fakeSnapshot([]) })], RULE)).toEqual([]);
  });

  it("reads a clean recording as not tested with its window, never pass, and a breach as a critical confirmed finding", () => {
    const judged = (...probes: FlashesProbe[]) => judge({ runId: "run_flash", observations: [observe(...probes)], checks: FLASH_CHECKS, rules, severity });
    const clean = judged(probe({ general: together(3, 1, 0) }));
    expect(clean.findings).toEqual([]);
    expect(clean.results.map((result) => result.verdict)).toEqual(["pass"]);
    expect(clean.coverage).toEqual([
      expect.objectContaining({
        wcag: "2.3.1",
        ruleId: "rule.flash.three-flashes",
        outcome: "not_tested",
        reasonCode: "needs_person",
        reason: "recorded the view for 10 s: at most 3 general and 0 red flashes in any one second",
      }),
    ]);
    expect(clean.coverage.every((entry) => validateCoverageEntry(entry, rules).ok)).toBe(true);
    const breach = judged(probe({ general: together(5, 1, 0), evidence: PEAK }));
    expect(breach.findings).toHaveLength(1);
    expect(breach.findings[0]).toMatchObject({ verdict: "confirmed_failure", wcag: ["2.3.1"], severity: "critical", evidenceStrength: "browser_interaction", rule: { id: "rule.flash.three-flashes", version: 1 } });
    expect(validateFinding(breach.findings[0]!, rules).ok).toBe(true);
    expect(breach.coverage.map((entry) => entry.outcome)).toEqual(["confirmed_failure"]);
  });
});

describe("registration", () => {
  it("is in CHECKS, with its rule in kb/rules", () => {
    expect(FLASH_CHECKS).toEqual([threeFlashes]);
    for (const check of FLASH_CHECKS) expect(CHECKS).toContain(check);
    expect(rules.get(threeFlashes.ruleId, threeFlashes.ruleVersion)?.wcag).toEqual(["2.3.1"]);
  });
});
