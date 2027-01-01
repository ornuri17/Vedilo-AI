// The contrast math and the 1.4.3 and 1.4.11 checks (decision #94) on hand-built colour facts. The unit
// tests judge with rules defined here, so a later rule version doesn't move them; the registration test
// reads kb/rules (#202).

import { describe, expect, it } from "vitest";
import type { BoundaryFacts, ColorFacts, Observation, Rgba, Rule, TextColorFacts } from "@vedilo/shared";
import { CHECKS, judge } from "../src/index.ts";
import { contrastRatio, formatRatio, hex, isLargeText, luminanceRatio, meetsRatio, relativeLuminance, requiredTextRatio } from "../src/checks/contrast-math.ts";
import { CONTRAST_CHECKS, nonTextContrast, textContrast } from "../src/checks/contrast.ts";
import type { Check } from "../src/types.ts";
import { fakeObservation, fakeSnapshot, rules, severity } from "./fakes.ts";

const rule = (id: string, wcag: string, failure: "suspected_failure" | "confirmed_failure"): Rule => ({
  id, version: 1, wcag: [wcag], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { [failure]: ["the colours show the defect"], pass: ["the colours meet the ratio"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["the background is unknown"], limitations: ["test rule"], minEvidenceStrength: "dom",
});
const RULES = [rule("rule.contrast.text-minimum", "1.4.3", "confirmed_failure"), rule("rule.contrast.non-text", "1.4.11", "suspected_failure")];
const ruleOf = (check: Check) => RULES.find((candidate) => candidate.id === check.ruleId)!;

const grey = (channel: number): Rgba => ({ r: channel, g: channel, b: channel, a: 1 });
const WHITE = grey(255);
const BLACK = grey(0);

/** The grey channel (not rounded) whose luminance against white gives exactly `ratio`. */
function greyAt(ratio: number): number {
  const luminance = 1.05 / ratio - 0.05;
  const value = luminance <= 0.0031308 ? luminance * 12.92 : 1.055 * luminance ** (1 / 2.4) - 0.055;
  return value * 255;
}

const text = (overrides: Partial<TextColorFacts> = {}): TextColorFacts => ({
  key: "t1", kind: "text", text: "Hello", color: BLACK, opacity: 1, fontSizePx: 16, fontWeight: 400, disabled: false,
  backgroundKnown: true, painted: BLACK, background: WHITE, ...overrides,
});
const field = (overrides: Partial<BoundaryFacts> = {}): BoundaryFacts => ({
  key: "f1", kind: "field", role: "textbox", disabled: false, nativeAppearance: true, hasText: false, shadow: false,
  edges: (["top", "right", "bottom", "left"] as const).map((side) => ({ side, widthPx: 1, painted: grey(118) })),
  fill: WHITE, adjacent: WHITE, backgroundKnown: true, ...overrides,
});
const unknownText = (reason: "gradient" | "image" | "overlap" | "filter", key: string) => text({ key, backgroundKnown: false, unknown: [reason], painted: undefined, background: undefined });

const VIEW = fakeSnapshot([{ key: "t1", role: "StaticText", name: "Hello" }, { key: "f1", role: "textbox", name: "Email" }]);
function observe(colors: Partial<ColorFacts>, url?: string): Observation {
  const after = url ? { ...VIEW, url } : VIEW;
  const observation = fakeObservation({ scenario: "initial-state", after });
  observation.browser.facts = {
    page: { title: "T", hasTitleElement: true, lang: "en", xmlLang: null, media: [], skipLinks: [], linkCount: 0 },
    colors: { texts: [], textsNotRead: 0, hiddenTexts: 0, boundaries: [], boundariesNotRead: 0, ...colors },
  };
  return observation;
}
const run = (check: Check, ...observations: Observation[]) => check.run(observations, ruleOf(check));
const verdicts = (check: Check, ...observations: Observation[]) => run(check, ...observations).map((entry) => entry.verdict);

describe("contrast math", () => {
  it("gives the known ratios", () => {
    expect(contrastRatio(BLACK, WHITE)).toBeCloseTo(21, 10);
    expect(contrastRatio(WHITE, BLACK)).toBeCloseTo(21, 10);
    expect(contrastRatio(grey(118), grey(118))).toBe(1);
    expect(relativeLuminance(WHITE)).toBeCloseTo(1, 12);
    expect(relativeLuminance(BLACK)).toBe(0);
    // #767676 on white is the darkest-that-passes grey everyone quotes; #777777 fails.
    expect(contrastRatio(grey(0x76), WHITE)).toBeCloseTo(4.54, 2);
    expect(contrastRatio(grey(0x77), WHITE)).toBeCloseTo(4.48, 2);
    // Pure colours on white: red 4.00, blue 8.59, green 1.37.
    expect(contrastRatio({ r: 255, g: 0, b: 0 }, WHITE)).toBeCloseTo(4.0, 2);
    expect(contrastRatio({ r: 0, g: 0, b: 255 }, WHITE)).toBeCloseTo(8.59, 2);
    expect(contrastRatio({ r: 0, g: 255, b: 0 }, WHITE)).toBeCloseTo(1.37, 2);
    // The linear part of the sRGB curve, below the 0.04045 threshold.
    expect(relativeLuminance(grey(10))).toBeCloseTo(10 / 255 / 12.92, 12);
  });

  it("passes exactly 4.5:1 and 3:1, and fails just under them, with no rounding", () => {
    expect(luminanceRatio(1, 1.05 / 4.5 - 0.05)).toBeCloseTo(4.5, 12);
    expect(meetsRatio(contrastRatio(grey(greyAt(4.5)), WHITE), 4.5)).toBe(true);
    expect(meetsRatio(contrastRatio(grey(greyAt(4.499)), WHITE), 4.5)).toBe(false);
    expect(meetsRatio(contrastRatio(grey(greyAt(3)), WHITE), 3)).toBe(true);
    expect(meetsRatio(contrastRatio(grey(greyAt(2.999)), WHITE), 3)).toBe(false);
    expect(meetsRatio(contrastRatio(grey(0x77), WHITE), 4.5)).toBe(false);
  });

  it("tells large text by 18 pt, or 14 pt and bold", () => {
    expect(isLargeText(24, 400)).toBe(true);
    expect(isLargeText(23.9, 400)).toBe(false);
    expect(isLargeText((14 * 4) / 3, 700)).toBe(true);
    expect(isLargeText(18.6, 700)).toBe(false);
    expect(isLargeText(20, 600)).toBe(false);
    expect(requiredTextRatio(16, 400)).toBe(4.5);
    expect(requiredTextRatio(24, 400)).toBe(3);
  });

  it("writes a ratio cut, never rounded up, and a colour as hex", () => {
    expect(formatRatio(4.499)).toBe("4.49:1");
    expect(formatRatio(contrastRatio(grey(greyAt(4.5)), WHITE))).toBe("4.50:1");
    expect(formatRatio(21)).toBe("21.00:1");
    expect(hex({ r: 117.5, g: 0, b: 255 })).toBe("#7600ff");
  });
});

describe("rule.contrast.text-minimum (1.4.3)", () => {
  it("confirms grey hint text at 2.8:1, and passes large text just over 3:1 and normal text at 4.5:1", () => {
    const hint = text({ key: "hint", text: "At least 8 characters", fontSizePx: 14, painted: grey(greyAt(2.8)) });
    const results = run(textContrast, observe({ texts: [hint] }));
    expect(results.map((entry) => entry.verdict)).toEqual(["confirmed_failure"]);
    expect(results[0]!.observed).toBe('text "At least 8 characters" is painted #9a9a9a on #ffffff: 2.80:1, under the 4.5:1 normal text, 14 px at weight 400 needs');
    expect(results[0]!.element?.key).toBe("hint");
    const large = text({ fontSizePx: 24, painted: grey(greyAt(3.01)) });
    const largeBold = text({ fontSizePx: 18.67, fontWeight: 700, painted: grey(greyAt(3.01)) });
    const normal = text({ painted: grey(greyAt(4.5)) });
    expect(verdicts(textContrast, observe({ texts: [large, largeBold, normal] }))).toEqual(["pass"]);
    expect(run(textContrast, observe({ texts: [large, largeBold, normal] }))[0]!.observed).toBe("3 text(s) meet 4.5:1, or 3:1 for large text");
    // The same large-text colour at a normal size fails.
    expect(verdicts(textContrast, observe({ texts: [text({ fontSizePx: 16, painted: grey(greyAt(3.01)) })] }))).toEqual(["confirmed_failure"]);
  });

  it("gives one inconclusive per page for every unknown background, never a pass or a failure for them", () => {
    const texts = [unknownText("gradient", "a"), unknownText("image", "b"), unknownText("overlap", "c"), unknownText("filter", "d"), unknownText("gradient", "e")];
    const results = run(textContrast, observe({ texts }));
    expect(results.map((entry) => entry.verdict)).toEqual(["inconclusive"]);
    expect(results[0]!.observed).toBe(`the background of 5 text(s) couldn't be worked out from computed styles (1 with a filter, 2 with a gradient, 1 with a background image, 1 with another element painting there); the first is text "Hello"`);
    expect(results[0]!.element).toBeUndefined();
    // Known text on the same page is still judged.
    expect(verdicts(textContrast, observe({ texts: [...texts, text({ key: "x", painted: grey(200) }), text()] }))).toEqual(["confirmed_failure", "inconclusive", "pass"]);
    expect(verdicts(textContrast, observe({ texts: [text()], textsNotRead: 12 }))).toEqual(["inconclusive", "pass"]);
  });

  it("exempts disabled controls, and folds an element's text nodes into its worst one", () => {
    expect(verdicts(textContrast, observe({ texts: [text({ disabled: true, painted: grey(200) })] }))).toEqual([]);
    const results = run(textContrast, observe({ texts: [text({ painted: grey(160) }), text({ painted: grey(200), text: "World" }), text({ kind: "placeholder", painted: grey(170), text: "you@example" })] }));
    expect(results.map((entry) => [entry.verdict, entry.observed.split(" is painted")[0]])).toEqual([
      ["confirmed_failure", 'text "World"'],
      ["confirmed_failure", 'placeholder "you@example"'],
    ]);
  });

  it("names the opacity and a field value that is never kept", () => {
    const [faded] = run(textContrast, observe({ texts: [text({ kind: "value", text: "", opacity: 0.4, painted: grey(153) })] }));
    expect(faded!.observed).toMatch(/^a field's shown value is painted #999999 \(with opacity 0\.4\) on #ffffff: 2\.84:1/);
  });

  it("judges nothing without colour facts, and each page once per run", () => {
    expect(verdicts(textContrast, fakeObservation({ scenario: "initial-state", after: VIEW }))).toEqual([]);
    const bad = observe({ texts: [text({ painted: grey(200) })] });
    expect(verdicts(textContrast, observe({ texts: [text()] }), bad)).toEqual(["pass"]);
    expect(verdicts(textContrast, observe({ texts: [text()] }), observe({ texts: [text({ painted: grey(200) })] }, "https://test.invalid/next"))).toEqual(["pass", "confirmed_failure"]);
  });
});

describe("rule.contrast.non-text (1.4.11)", () => {
  it("suspects a low-contrast field border, and passes a 3:1 border, outline or fill", () => {
    const low = field({ edges: [{ side: "bottom", widthPx: 1, painted: grey(0xcc) }] });
    const results = run(nonTextContrast, observe({ boundaries: [low] }));
    expect(results.map((entry) => entry.verdict)).toEqual(["suspected_failure"]);
    expect(results[0]!.observed).toBe("the textbox's boundary: its strongest border (bottom, #cccccc) is 1.60:1 and its background #ffffff is 1.00:1 against the #ffffff around it, under 3:1");
    expect(results[0]!.element?.key).toBe("f1");
    expect(verdicts(nonTextContrast, observe({ boundaries: [field({ edges: [] })] }))).toEqual(["suspected_failure"]);
    expect(verdicts(nonTextContrast, observe({ boundaries: [field()] }))).toEqual(["pass"]);
    expect(verdicts(nonTextContrast, observe({ boundaries: [field({ edges: [{ side: "outline", widthPx: 2, painted: grey(greyAt(3)) }] })] }))).toEqual(["pass"]);
    expect(verdicts(nonTextContrast, observe({ boundaries: [field({ edges: [], fill: grey(greyAt(3)) })] }))).toEqual(["pass"]);
    // A 0.5 px hairline isn't a boundary.
    expect(verdicts(nonTextContrast, observe({ boundaries: [field({ edges: [{ side: "top", widthPx: 0.5, painted: BLACK }] })] }))).toEqual(["suspected_failure"]);
  });

  it("leaves out disabled controls, native checkboxes and buttons with text", () => {
    const none = { edges: [], fill: WHITE };
    expect(verdicts(nonTextContrast, observe({ boundaries: [
      field({ ...none, disabled: true }),
      field({ ...none, role: "checkbox", nativeAppearance: true }),
      field({ ...none, kind: "button", role: "button", hasText: true }),
    ] }))).toEqual([]);
    // A checkbox the author drew (appearance: none) is judged.
    expect(verdicts(nonTextContrast, observe({ boundaries: [field({ ...none, role: "checkbox", nativeAppearance: false })] }))).toEqual(["suspected_failure"]);
  });

  it("folds unknown backgrounds, shadows and icon-only buttons with no boundary into one inconclusive per page", () => {
    const boundaries = [
      field({ key: "a", backgroundKnown: false, unknown: ["gradient"], edges: [], fill: undefined, adjacent: undefined }),
      field({ key: "b", edges: [], shadow: true }),
      field({ key: "c", kind: "button", role: "button", edges: [], fill: grey(240) }),
      field({ key: "d", kind: "button", role: "button", edges: [], fill: BLACK }),
    ];
    const results = run(nonTextContrast, observe({ boundaries }));
    expect(results.map((entry) => entry.verdict)).toEqual(["inconclusive", "pass"]);
    expect(results[0]!.observed).toBe("the boundary of 3 control(s) couldn't be measured from computed styles (1 with a gradient), or is drawn by a shadow or identified by an icon");
    expect(verdicts(nonTextContrast, observe({ boundaries: [field()], boundariesNotRead: 4 }))).toEqual(["inconclusive", "pass"]);
  });
});

describe("CONTRAST_CHECKS", () => {
  it("holds the two checks, both in CHECKS, each with its rule in kb/rules for the same criterion (#202)", () => {
    expect(CONTRAST_CHECKS.map((check) => check.ruleId)).toEqual(RULES.map((theRule) => theRule.id));
    for (const check of CONTRAST_CHECKS) {
      expect(CHECKS).toContain(check);
      expect(rules.latest(check.ruleId)).toMatchObject({ version: check.ruleVersion, wcag: ruleOf(check).wcag });
    }
    const faint = field({ nativeAppearance: false, edges: (["top", "right", "bottom", "left"] as const).map((side) => ({ side, widthPx: 1, painted: grey(196) })) });
    const judged = judge({ runId: "run_contrast", observations: [observe({ texts: [text({ painted: grey(154) })], boundaries: [faint] })], checks: CONTRAST_CHECKS, rules, severity });
    expect(judged.findings.map((finding) => [finding.rule.id, finding.verdict, finding.wcag, finding.element?.name])).toEqual([
      ["rule.contrast.text-minimum", "confirmed_failure", ["1.4.3"], "Hello"],
      ["rule.contrast.non-text", "suspected_failure", ["1.4.11"], "Email"],
    ]);
  });

  it("returns only verdicts each check emits, on the observation's evidence, with no model", () => {
    const observation = observe({ texts: [text({ painted: grey(200) }), unknownText("image", "u"), text()], boundaries: [field({ edges: [] }), field({ key: "g" })] });
    for (const check of CONTRAST_CHECKS) {
      expect(check.usesModel).toBeUndefined();
      for (const entry of run(check, observation)) {
        expect(check.emits).toContain(entry.verdict);
        expect(entry.observation.browser.evidence.length).toBeGreaterThan(0);
        expect(entry.strength).toBe("dom");
      }
    }
  });
});
