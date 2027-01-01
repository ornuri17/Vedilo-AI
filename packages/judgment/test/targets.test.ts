// The 2.5.8 geometry and check (decision #95) on hand-built control facts. The unit tests judge with a
// rule defined here, so a later rule version doesn't move them; the registration test reads kb/rules (#202).

import { describe, expect, it } from "vitest";
import type { A11yNode, Bounds, ControlFacts, ControlsFacts, Observation, Rule } from "@vedilo/shared";
import { CHECKS, judge } from "../src/index.ts";
import { circleIntersectsRect, spacingConflicts, TARGET_CHECKS, targetSize, undersized } from "../src/checks/targets.ts";
import { fakeObservation, fakeSnapshot, rules, severity } from "./fakes.ts";

const RULE: Rule = {
  id: "rule.targets.minimum-size", version: 1, wcag: ["2.5.8"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { suspected_failure: ["the bounds show the defect"], pass: ["the target is 24 px or spaced"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["an exception may apply"], limitations: ["test rule"], minEvidenceStrength: "dom",
};

const box = (x: number, y: number, width = 16, height = width): Bounds => ({ x, y, width, height });

type Spec = { key: string; bounds: Bounds; role?: string; name?: string; tag?: string; parent?: string; disabled?: boolean } & Partial<Omit<ControlFacts, "key" | "role">>;
function observe(specs: Spec[], extra: Partial<ControlsFacts> = {}, nodes: (Partial<A11yNode> & { key: string; role: string })[] = []): Observation {
  const after = fakeSnapshot([
    ...nodes,
    ...specs.map(({ key, bounds, role = "button", name = key, tag = "button", parent, disabled }) => ({
      key, role, name, bounds, ...(parent ? { parent } : {}), states: disabled ? { disabled: true as const } : {},
      dom: { tag, attributes: {}, pointerCursor: false, clickSignals: [], fixedOrSticky: false },
    })),
  ]);
  const observation = fakeObservation({ scenario: "initial-state", after });
  const controls = specs.map(({ key, role = "button", shown = true, inline = false, sizedBy = "author", pseudoHitArea = false, label }): ControlFacts => ({ key, role, shown, inline, sizedBy, pseudoHitArea, ...(label ? { label } : {}) }));
  observation.browser.facts = { page: { title: "T", hasTitleElement: true, lang: "en", xmlLang: null, media: [], skipLinks: [], linkCount: 0 }, controls: { controls, controlsNotRead: 0, ...extra } };
  return observation;
}
const run = (...observations: Observation[]) => targetSize.run(observations, RULE);
const verdicts = (...observations: Observation[]) => run(...observations).map((entry) => entry.verdict);

describe("2.5.8 geometry", () => {
  it("tells an undersized box, with layout's 1/64 px of slack", () => {
    expect(undersized(box(0, 0, 24))).toBe(false);
    expect(undersized(box(0, 0, 24 - 1 / 128))).toBe(false);
    expect(undersized(box(0, 0, 23.9))).toBe(true);
    expect(undersized(box(0, 0, 100, 20))).toBe(true);
  });

  it("intersects a circle with a rectangle, and touching isn't intersecting", () => {
    expect(circleIntersectsRect({ x: 0, y: 0 }, 12, box(11, -5, 10))).toBe(true);
    expect(circleIntersectsRect({ x: 0, y: 0 }, 12, box(12, -5, 10))).toBe(false);
    // A corner: the nearest point is (9, 9), 12.73 px away.
    expect(circleIntersectsRect({ x: 0, y: 0 }, 12, box(9, 9, 10))).toBe(false);
    expect(circleIntersectsRect({ x: 0, y: 0 }, 12, box(8, 8, 10))).toBe(true);
    // The centre inside the rectangle.
    expect(circleIntersectsRect({ x: 5, y: 5 }, 12, box(0, 0, 10))).toBe(true);
  });

  it("finds the targets a 24 px circle meets: another undersized target's circle, or any target's box", () => {
    // 16 px boxes side by side: centres 16 px apart.
    expect(spacingConflicts([box(0, 0), box(16, 0)], 0)).toEqual([1]);
    // 8 px apart: centres 24 px apart, the circles touch and don't intersect.
    expect(spacingConflicts([box(0, 0), box(24, 0)], 0)).toEqual([]);
    expect(spacingConflicts([box(0, 0), box(23.5, 0)], 0)).toEqual([1]);
    // A large neighbour counts by its box: 8 - 12 px from the centre would intersect, 12 px doesn't.
    expect(spacingConflicts([box(0, 0), box(20, -20, 40, 60)], 0)).toEqual([]);
    expect(spacingConflicts([box(0, 0), box(19, -20, 40, 60)], 0)).toEqual([1]);
    // Only the undersized one's circle is drawn: a large target 10 px from a small one's centre is a conflict for the small one.
    expect(spacingConflicts([box(0, 0, 40), box(-10, 42)], 1)).toEqual([0]);
    // A box wider than its circle (30 by 10) still counts by its box.
    expect(spacingConflicts([box(0, 0), box(-20, 20, 60, 10)], 0)).toEqual([1]);
    expect(spacingConflicts([box(0, 0), box(16, 0)], 0, () => true)).toEqual([]);
  });
});

describe("rule.targets.minimum-size (2.5.8)", () => {
  it("reports adjacent 16 px icon buttons, and passes the same buttons spaced 8 px apart", () => {
    const results = run(observe([{ key: "bold", bounds: box(0, 0) }, { key: "italic", bounds: box(16, 0) }, { key: "underline", bounds: box(32, 0) }]));
    expect(results.map((entry) => [entry.verdict, entry.element?.key])).toEqual([
      ["suspected_failure", "bold"], ["suspected_failure", "italic"], ["suspected_failure", "underline"],
    ]);
    expect(results[1]!.observed).toBe('button "italic" is 16 by 16 px, under 24 by 24, and a 24 px circle on it meets 2 other target(s), the first button "bold"');
    const spaced = run(observe([{ key: "bold", bounds: box(0, 0) }, { key: "italic", bounds: box(24, 0) }, { key: "underline", bounds: box(48, 0) }]));
    expect(spaced.map((entry) => [entry.verdict, entry.observed])).toEqual([["pass", "3 target(s) are 24 by 24 px or spaced so a 24 px circle meets no other"]]);
  });

  it("exempts a target in a sentence and one the browser sizes, and a native select's options, and passes them", () => {
    const observation = observe([
      { key: "terms", role: "link", tag: "a", bounds: box(0, 0, 40, 14), inline: true },
      { key: "privacy", role: "link", tag: "a", bounds: box(44, 0, 40, 14), inline: true },
      { key: "tick", role: "checkbox", tag: "input", bounds: box(0, 30, 13), sizedBy: "browser" },
      { key: "tock", role: "checkbox", tag: "input", bounds: box(14, 30, 13), sizedBy: "browser" },
      { key: "one", role: "option", tag: "option", bounds: box(0, 60, 100, 18) },
      { key: "two", role: "option", tag: "option", bounds: box(0, 78, 100, 18) },
    ]);
    expect(run(observation).map((entry) => [entry.verdict, entry.observed])).toEqual([["pass", "6 target(s) in a sentence or sized by the browser are exempt"]]);
    const withLarge = run(observe([{ key: "terms", role: "link", tag: "a", bounds: box(0, 0, 40, 14), inline: true }, { key: "go", bounds: box(0, 100, 80, 40) }]));
    expect(withLarge.map((entry) => entry.observed)).toEqual(["1 target(s) are 24 by 24 px or spaced so a 24 px circle meets no other; 1 in a sentence or sized by the browser are exempt"]);
  });

  it("counts an exempt target against its undersized neighbours", () => {
    const results = run(observe([{ key: "tick", role: "checkbox", tag: "input", bounds: box(0, 0, 13), sizedBy: "browser" }, { key: "help", bounds: box(14, 0) }]));
    expect(results.map((entry) => [entry.verdict, entry.element?.key])).toEqual([["suspected_failure", "help"], ["pass", undefined]]);
  });

  it("gives one inconclusive per page when an exception may apply: essential, equivalent, a pseudo-element's hit area or a label element", () => {
    const tight = (key: string, x: number, extra: Partial<Spec> = {}): Spec => ({ key, bounds: box(x, 0), ...extra });
    const results = run(observe(
      [
        tight("pin", 0, { role: "link", tag: "a", parent: "map" }),
        tight("pin2", 16, { role: "link", tag: "a", parent: "map" }),
        tight("close", 100, { name: "Close" }),
        tight("x", 116),
        { key: "close-big", name: "Close", bounds: box(0, 300, 80, 40) },
        tight("wide", 200, { pseudoHitArea: true }),
        tight("near", 216, { pseudoHitArea: true }),
        tight("agree", 400, { role: "checkbox", tag: "input", label: { from: "label", text: "I agree", cut: false, hidden: false, clipped: false, image: false, generated: false } }),
        tight("more", 416),
      ],
      {},
      [{ key: "map", role: "application", name: "Map" }],
    ));
    expect(results.map((entry) => [entry.verdict, entry.element?.key])).toEqual([
      ["suspected_failure", "x"], ["suspected_failure", "more"], ["inconclusive", undefined], ["pass", undefined],
    ]);
    expect(results[2]!.observed).toBe('6 undersized target(s) too close to others may still meet 2.5.8; the first, link "pin" at 16 by 16 px: its size may be essential (an image map area or inside an application)');
  });

  it("leaves out hidden and disabled controls, and nested ones aren't counted against each other", () => {
    expect(verdicts(observe([{ key: "a", bounds: box(0, 0) }, { key: "b", bounds: box(16, 0), shown: false }]))).toEqual(["pass"]);
    expect(verdicts(observe([{ key: "a", bounds: box(0, 0) }, { key: "b", bounds: box(16, 0), disabled: true }]))).toEqual(["pass"]);
    // A 16 px button inside a large clickable card.
    expect(verdicts(observe([{ key: "card", role: "link", tag: "a", bounds: box(0, 0, 300, 200) }, { key: "fav", bounds: box(10, 10), parent: "card" }]))).toEqual(["pass"]);
  });

  it("judges each page once, in its first observation with control facts, and names the controls not read", () => {
    const first = observe([{ key: "a", bounds: box(0, 0) }, { key: "b", bounds: box(16, 0) }]);
    const again = observe([{ key: "a", bounds: box(0, 0) }]);
    expect(verdicts(first, again)).toEqual(["suspected_failure", "suspected_failure"]);
    const capped = run(observe([{ key: "a", bounds: box(0, 0, 40) }], { controlsNotRead: 7 }));
    expect(capped.map((entry) => [entry.verdict, entry.observed])).toEqual([
      ["inconclusive", "7 control(s) past the probe's limit weren't read"],
      ["pass", "1 target(s) are 24 by 24 px or spaced so a 24 px circle meets no other"],
    ]);
    const noFacts = fakeObservation({ scenario: "initial-state", after: fakeSnapshot([]) });
    expect(verdicts(noFacts)).toEqual([]);
  });
});

describe("TARGET_CHECKS", () => {
  it("holds the check, in CHECKS, with its rule in kb/rules for the same criterion (#202)", () => {
    expect(TARGET_CHECKS).toEqual([targetSize]);
    expect(CHECKS).toContain(targetSize);
    expect(rules.latest(targetSize.ruleId)).toMatchObject({ version: targetSize.ruleVersion, wcag: RULE.wcag });
    expect(targetSize.usesModel).toBeUndefined();
    const judged = judge({ runId: "run_targets", observations: [observe([{ key: "a", bounds: box(0, 0) }, { key: "b", bounds: box(20, 0) }])], checks: TARGET_CHECKS, rules, severity });
    expect(judged.findings.map((finding) => [finding.rule.id, finding.verdict, finding.wcag, finding.element?.name])).toEqual([
      ["rule.targets.minimum-size", "suspected_failure", ["2.5.8"], "a"],
      ["rule.targets.minimum-size", "suspected_failure", ["2.5.8"], "b"],
    ]);
  });
});
