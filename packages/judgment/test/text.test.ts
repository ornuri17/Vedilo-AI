// The 1.4.4 and 1.4.12 checks on hand-built text-resize and text-spacing probes (decision #144).
// The tests define their rules here, so a change to a rule file doesn't change them; the checks are
// in CHECKS since their rules are in kb/rules (issue #188).

import { describe, expect, it } from "vitest";
import { RUN_STATES, type ProbeResult, type Rule, type TextClip, type TextComparison } from "@vedilo/shared";
import { CHECKS, TEXT_CHECKS, textResize, textSpacing } from "../src/index.ts";
import { fakeObservation, fakeSnapshot } from "./fakes.ts";

const rule = (id: string, wcag: string): Rule => ({
  id,
  version: 1,
  wcag: [wcag],
  appliesWhen: ["any view with text"],
  preconditions: ["the page was put in the state and back"],
  requiredEvidence: {
    suspected_failure: ["text cut off or overlapping in the state and not in the run's layout"],
    pass: ["no text cut off or overlapping, in the state tested"],
  },
  acceptedImplementations: [],
  notThisRule: [],
  inconclusiveWhen: ["the state wasn't reached", "text couldn't be compared"],
  limitations: ["test rule"],
  minEvidenceStrength: "browser_interaction",
});
const RESIZE_RULE = rule("rule.text.resize", "1.4.4");
const SPACING_RULE = rule("rule.text.spacing", "1.4.12");

type ResizeProbe = Extract<ProbeResult, { kind: "text-resize" }>;
type SpacingProbe = Extract<ProbeResult, { kind: "text-spacing" }>;
const EVIDENCE = [{ kind: "tree_diff" as const, ref: "run/tree_diff/f-s1-text-resize-zoom-200.json" }];
const VIEW = fakeSnapshot([
  { key: "plan", role: "StaticText", name: "Basic plan" },
  { key: "price", role: "StaticText", name: "Ten dollars" },
]);
const common: Omit<TextComparison, "state"> = { runLayout: { width: 1280, height: 800 }, reached: true, problems: [], compared: 12, clipped: [], overlaps: [], hidden: 0, unsteady: 0, notCompared: 0, evidence: EVIDENCE };
const resizeProbe = (over: Partial<ResizeProbe> = {}): ResizeProbe => ({ kind: "text-resize", state: RUN_STATES["zoom-200"], ...common, ...over });
const spacingProbe = (over: Partial<SpacingProbe> = {}): SpacingProbe => ({ kind: "text-spacing", state: RUN_STATES["text-spacing"], ...common, ...over });
const cut = (key: string, name: string, by: TextClip["by"] = "box"): TextClip => ({ key, role: "StaticText", name, hiddenShare: 0.4, by });
const observe = (...probes: ProbeResult[]) => fakeObservation({ scenario: "initial-state", after: VIEW, probes });
const runResize = (probe: ResizeProbe) => textResize.run([observe(probe)], RESIZE_RULE);
const runSpacing = (probe: SpacingProbe) => textSpacing.run([observe(probe)], SPACING_RULE);

describe("the text checks", () => {
  it("are in CHECKS, since their rules are in kb/rules (issue #188)", () => {
    expect(TEXT_CHECKS.map((check) => check.ruleId)).toEqual(["rule.text.resize", "rule.text.spacing"]);
    for (const check of TEXT_CHECKS) expect(CHECKS).toContain(check);
  });

  it("never emit more than suspected", () => {
    for (const check of TEXT_CHECKS) expect(check.emits).toEqual(["suspected_failure", "inconclusive", "pass"]);
  });

  it("read only their own probe kind", () => {
    expect(textResize.run([observe(spacingProbe())], RESIZE_RULE)).toEqual([]);
    expect(textSpacing.run([observe(resizeProbe())], SPACING_RULE)).toEqual([]);
  });
});

describe("rule.text.resize check", () => {
  it("suspects text cut off at 200%, naming it from the view and carrying the zoom-200 state", () => {
    const [result, ...rest] = runResize(resizeProbe({ clipped: [cut("price", "Ten dollars"), cut("gone", "Footer note", "view")] }));
    expect(rest).toEqual([]);
    expect(result).toMatchObject({ verdict: "suspected_failure", criteria: ["1.4.4"], strength: "browser_interaction", evidence: EVIDENCE, state: RUN_STATES["zoom-200"], element: { key: "price" } });
    expect(result!.observed).toBe(`at 200% zoom 2 texts are cut off that are shown whole at 100%: StaticText "Ten dollars" (40% hidden, by a box that hides its overflow), StaticText "Footer note" (40% hidden, by the view's edge)`);
  });

  it("suspects texts that overlap at 200%", () => {
    const [result] = runResize(resizeProbe({ overlaps: [{ first: { key: "plan", role: "StaticText", name: "Basic plan" }, second: { key: "price", role: "StaticText", name: "Ten dollars" }, area: 120 }] }));
    expect(result).toMatchObject({ verdict: "suspected_failure", element: { key: "plan" }, state: RUN_STATES["zoom-200"] });
    expect(result!.observed).toBe(`at 200% zoom 1 pair of texts overlap that don't at 100%: StaticText "Basic plan" and StaticText "Ten dollars" (120 square px)`);
  });

  it("gives each condition its own result, and no pass beside them", () => {
    const results = runResize(resizeProbe({ clipped: [cut("price", "Ten dollars")], overlaps: [{ first: { key: "plan", role: "StaticText", name: "Basic plan" }, second: { key: "price", role: "StaticText", name: "Ten dollars" }, area: 80 }], notCompared: 3 }));
    expect(results.map((entry) => entry.verdict)).toEqual(["suspected_failure", "suspected_failure"]);
  });

  it("is inconclusive, never a failure or a pass, when 200% of the run's window is under 320 CSS px wide (issue #188)", () => {
    // A small-320 run at 200% is 160 CSS px wide; a 639 px window is 320 once rounded up, 638 is not.
    const cases: [number, number, "inconclusive" | "suspected_failure" | "pass"][] = [
      [320, 0, "inconclusive"], [320, 1, "inconclusive"], [480, 1, "inconclusive"], [638, 1, "inconclusive"],
      [640, 1, "suspected_failure"], [640, 0, "pass"], [1280, 1, "suspected_failure"], [1440, 0, "pass"],
    ];
    for (const [width, clipped, verdict] of cases) {
      const state = { ...RUN_STATES["zoom-200"], viewport: { width, height: 568 } };
      const results = runResize(resizeProbe({ state, clipped: clipped ? [cut("price", "Ten dollars")] : [] }));
      expect(results.map((entry) => entry.verdict), `${width} px, ${clipped} cut off`).toEqual([verdict]);
      if (verdict === "inconclusive") expect(results[0]!.observed).toBe(`at 200% zoom this ${width} px window lays the page out ${Math.round(width / 2)} CSS px wide, narrower than the 320 CSS px WCAG asks content to work at (1.4.10), so what is cut off there isn't measured against the rule; it is tested in a desktop window`);
    }
  });

  it("judges the 1.4.12 spacing in a small window too, since it has no zoom", () => {
    const state = { ...RUN_STATES["text-spacing"], viewport: { width: 320, height: 568 } };
    expect(runSpacing(spacingProbe({ state, clipped: [cut("price", "Ten dollars")] })).map((entry) => entry.verdict)).toEqual(["suspected_failure"]);
  });

  it("is inconclusive when the zoom didn't take, never a pass", () => {
    const [result, ...rest] = runResize(resizeProbe({ reached: false, compared: 0, problems: ["the device pixel ratio is 1, not the zoom of 2"] }));
    expect(rest).toEqual([]);
    expect(result).toMatchObject({ verdict: "inconclusive", state: RUN_STATES["zoom-200"] });
    expect(result!.observed).toBe("the page couldn't be put in zoom-200: 1280 by 800 pixels at 200% zoom: the device pixel ratio is 1, not the zoom of 2");
  });

  it("is inconclusive, not a pass, when text couldn't be compared, wasn't shown at 200%, or there was none", () => {
    const [replaced] = runResize(resizeProbe({ notCompared: 2 }));
    expect(replaced).toMatchObject({ verdict: "inconclusive" });
    expect(replaced!.observed).toBe("at 200% zoom no text the probe compared is cut off or overlaps, but 2 texts couldn't be compared (the page replaced them during the probe, or they are past the probe's cap)");
    const [hidden] = runResize(resizeProbe({ hidden: 1 }));
    expect(hidden).toMatchObject({ verdict: "inconclusive" });
    expect(hidden!.observed).toMatch(/1 text shown at 100% isn't shown at 200% zoom, and the probe can't tell whether it is still reachable$/);
    const [none] = runResize(resizeProbe({ compared: 0 }));
    expect(none!.observed).toMatch(/but the page has no text the probe could measure$/);
  });

  it("passes text that wraps and grows, for the zoom-200 state, saying what it didn't count", () => {
    const [clean] = runResize(resizeProbe());
    expect(clean).toMatchObject({ verdict: "pass", state: RUN_STATES["zoom-200"] });
    expect(clean!.element).toBeUndefined();
    expect(clean!.observed).toBe("at 200% zoom none of the page's 12 texts is cut off or overlaps another");
    expect(runResize(resizeProbe({ unsteady: 1 }))[0]!.observed).toMatch(/; 1 text that changed on its own wasn't counted$/);
  });
});

describe("rule.text.spacing check", () => {
  it("suspects text cut off under the spacing, carrying the text-spacing state", () => {
    const [result] = runSpacing(spacingProbe({ clipped: [cut("price", "Ten dollars")] }));
    expect(result).toMatchObject({ verdict: "suspected_failure", criteria: ["1.4.12"], state: RUN_STATES["text-spacing"], element: { key: "price" } });
    expect(result!.observed).toBe(`with the 1.4.12 text spacing 1 text is cut off that is shown whole with the page's own spacing: StaticText "Ten dollars" (40% hidden, by a box that hides its overflow)`);
  });

  it("is inconclusive when the page's own spacing wins", () => {
    const [result] = runSpacing(spacingProbe({ reached: false, compared: 0, problems: ["3 of 12 text samples kept their own spacing"] }));
    expect(result).toMatchObject({ verdict: "inconclusive", state: RUN_STATES["text-spacing"] });
    expect(result!.observed).toMatch(/^the page couldn't be put in text-spacing: .*: 3 of 12 text samples kept their own spacing$/);
  });

  it("passes text that takes the spacing", () => {
    const [clean] = runSpacing(spacingProbe());
    expect(clean).toMatchObject({ verdict: "pass", criteria: ["1.4.12"], state: RUN_STATES["text-spacing"] });
    expect(clean!.observed).toBe("with the 1.4.12 text spacing none of the page's 12 texts is cut off or overlaps another");
  });
});
