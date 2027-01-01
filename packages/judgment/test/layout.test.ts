// The 1.4.10 and 1.3.4 checks on hand-built reflow and orientation probes (decision #143). The
// tests define a rule of their own, so a change to the wording in kb/rules/layout/ doesn't move them;
// the checks are in CHECKS since issue #187.

import { describe, expect, it } from "vitest";
import { RUN_STATES, type LayoutOverflow, type ProbeResult, type Rule } from "@vedilo/shared";
import { CHECKS, orientation, reflow, SCREEN_CHECKS } from "../src/index.ts";
import { fakeObservation, fakeSnapshot } from "./fakes.ts";

const rule = (id: string, wcag: string): Rule => ({
  id,
  version: 1,
  wcag: [wcag],
  appliesWhen: ["any view"],
  preconditions: ["the page was put in the state and back"],
  requiredEvidence: {
    confirmed_failure: ["content past the page's edge, or a page that turns itself"],
    suspected_failure: ["content lost, or past an edge that may be allowed"],
    pass: ["nothing past an edge and nothing lost, in the state tested"],
  },
  acceptedImplementations: [],
  notThisRule: [],
  inconclusiveWhen: ["the state wasn't reached", "a new control may show what went"],
  limitations: ["test rule"],
  minEvidenceStrength: "browser_interaction",
});
const REFLOW_RULE = rule("rule.layout.reflow", "1.4.10");
const ORIENTATION_RULE = rule("rule.layout.orientation", "1.3.4");

type ReflowProbe = Extract<ProbeResult, { kind: "reflow" }>;
type OrientationProbe = Extract<ProbeResult, { kind: "orientation" }>;
const EVIDENCE = [{ kind: "tree_diff" as const, ref: "run/tree_diff/f-s1-reflow-small-320.json" }];
const VIEW = fakeSnapshot([
  { key: "nav", role: "navigation" },
  { key: "pricing", role: "link", name: "Pricing", parent: "nav" },
  { key: "text", role: "StaticText", name: "A line of text" },
]);
const common = { runLayout: { width: 1280, height: 800 }, reached: true, problems: [], lost: [], addedControls: [], evidence: EVIDENCE };
const reflowProbe = (over: Partial<ReflowProbe> = {}): ReflowProbe => ({ kind: "reflow", state: RUN_STATES["small-320"], documentWidth: 320, viewportWidth: 320, overflow: [], allowedOverflow: 0, offscreen: 0, ...common, ...over });
const orientationProbe = (over: Partial<OrientationProbe> = {}): OrientationProbe => ({ kind: "orientation", state: RUN_STATES.portrait, rotation: { from: 0, to: 0 }, sameWidth: { width: 800, height: 500 }, ...common, ...over });
const past = (key: string, role: string, name: string, where: LayoutOverflow["where"], extra: Partial<LayoutOverflow> = {}): LayoutOverflow => ({ key, role, name, where, past: 580, preformatted: false, ...extra });
const observe = (...probes: ProbeResult[]) => fakeObservation({ scenario: "initial-state", after: VIEW, probes });
const runReflow = (probe: ReflowProbe) => reflow.run([observe(probe)], REFLOW_RULE);
const runOrientation = (probe: OrientationProbe) => orientation.run([observe(probe)], ORIENTATION_RULE);

describe("the screen checks", () => {
  it("are in CHECKS, since their rules are in kb/rules (issue #187)", () => {
    expect(SCREEN_CHECKS.map((check) => check.ruleId)).toEqual(["rule.layout.reflow", "rule.layout.orientation"]);
    for (const check of SCREEN_CHECKS) expect(CHECKS).toContain(check);
  });

  it("read only their own probe kind", () => {
    expect(reflow.run([observe(orientationProbe())], REFLOW_RULE)).toEqual([]);
    expect(orientation.run([observe(reflowProbe())], ORIENTATION_RULE)).toEqual([]);
  });
});

describe("rule.layout.reflow check", () => {
  it("confirms text past the page's edge when the page scrolls sideways, carrying the 320 state", () => {
    const [result, ...rest] = runReflow(reflowProbe({ documentWidth: 908, overflow: [past("text", "StaticText", "A line of text", "page")] }));
    expect(rest).toEqual([]);
    expect(result).toMatchObject({ verdict: "confirmed_failure", criteria: ["1.4.10"], strength: "browser_interaction", evidence: EVIDENCE, state: RUN_STATES["small-320"], element: { key: "text" } });
    expect(result!.observed).toBe(`at 320 pixels wide the page is 908 px wide in a 320 px view and scrolls sideways; content past its edge: StaticText "A line of text" by 580 px`);
  });

  it("only suspects controls or preformatted text past the edge, which may need two dimensions", () => {
    const [result] = runReflow(reflowProbe({ documentWidth: 700, overflow: [past("go", "button", "Go", "page"), past("code", "StaticText", "npm install", "page", { preformatted: true })] }));
    expect(result).toMatchObject({ verdict: "suspected_failure", state: RUN_STATES["small-320"] });
    expect(result!.element).toBeUndefined(); // the 320 key isn't in the view
    expect(result!.observed).toMatch(/only controls or preformatted text/);
  });

  it("suspects content the page hides past its edge, content past the edge of a fixed box, and content scrolling in a box of its own", () => {
    const results = runReflow(reflowProbe({ overflow: [past("text", "StaticText", "A line of text", "clipped"), past("bar", "link", "Help", "fixed"), past("t2", "StaticText", "Wide", "region", { regionKey: "box" })] }));
    expect(results.map((entry) => entry.verdict)).toEqual(["suspected_failure", "suspected_failure", "suspected_failure"]);
    expect(results[0]!.observed).toBe(`at 320 pixels wide content is past the page's edge, where the page hides what overflows sideways, so it can't be scrolled to: StaticText "A line of text" by 580 px; no new control appeared that could show it`);
    expect(results[1]!.observed).toMatch(/^at 320 pixels wide content is past the view's edge in a box fixed to the view, so it can't be scrolled to: link "Help" by 580 px; no new control/);
    expect(results[2]!.observed).toMatch(/in a box of its own that isn't a table, image, map or toolbar/);
  });

  it("is inconclusive, as for lost content, about content past an edge it can't be scrolled to when a new control may show it", () => {
    const menu = { addedControls: [{ key: "menu", role: "button", name: "Menu" }] };
    const results = runReflow(reflowProbe({ ...menu, overflow: [past("pricing", "link", "Pricing", "clipped"), past("about", "link", "About", "fixed")] }));
    expect(results.map((entry) => entry.verdict)).toEqual(["inconclusive", "inconclusive"]);
    for (const entry of results) expect(entry.observed).toMatch(/; 1 new control appeared \(button "Menu"\), which may show it, and the probe doesn't open it$/);
    // The same content lost from the tree gets the same verdict.
    expect(runReflow(reflowProbe({ ...menu, lost: ["pricing"] })).map((entry) => entry.verdict)).toEqual(["inconclusive"]);
    // Content the page scrolls sideways to is past the edge whatever a new control does.
    expect(runReflow(reflowProbe({ ...menu, documentWidth: 900, overflow: [past("text", "StaticText", "A line of text", "page")] }))[0]!.verdict).toBe("confirmed_failure");
  });

  it("suspects lost content when no new control appeared, naming it from the view", () => {
    const [result] = runReflow(reflowProbe({ lost: ["nav", "text"] }));
    expect(result).toMatchObject({ verdict: "suspected_failure", element: { key: "nav" }, state: RUN_STATES["small-320"] });
    expect(result!.observed).toBe(`2 pieces of content shown at 1280 by 800 pixels are gone from the page or out of view at 320 pixels wide: navigation "", StaticText "A line of text"; no new control appeared that could show them`);
  });

  it("is inconclusive about lost content when a new control may show it", () => {
    const [result] = runReflow(reflowProbe({ lost: ["pricing"], addedControls: [{ key: "menu", role: "button", name: "Menu" }] }));
    expect(result!.verdict).toBe("inconclusive");
    expect(result!.observed).toMatch(/1 new control appeared \(button "Menu"\), which may show it, and the probe doesn't open it$/);
  });

  it("is inconclusive when the page couldn't be put at 320, never a pass", () => {
    const [result, ...rest] = runReflow(reflowProbe({ reached: false, problems: ["the page lays out at 400 by 568 pixels, not 320 by 568"] }));
    expect(rest).toEqual([]);
    expect(result).toMatchObject({ verdict: "inconclusive", state: RUN_STATES["small-320"] });
    expect(result!.observed).toBe("the page couldn't be put in small-320: 320 by 568 pixels: the page lays out at 400 by 568 pixels, not 320 by 568");
  });

  it("passes a page with nothing past an edge, saying what a table or image held", () => {
    const [clean] = runReflow(reflowProbe());
    expect(clean).toMatchObject({ verdict: "pass", state: RUN_STATES["small-320"] });
    expect(clean!.observed).toBe("at 320 pixels wide nothing is past the page's edge or lost from the page");
    const [table] = runReflow(reflowProbe({ allowedOverflow: 3 }));
    expect(table!.verdict).toBe("pass");
    expect(table!.observed).toMatch(/; 3 pieces of content past an edge are in a table, image, map or toolbar$/);
    const [drawer] = runReflow(reflowProbe({ offscreen: 2 }));
    expect(drawer!.verdict).toBe("pass");
    expect(drawer!.observed).toMatch(/; 2 pieces of content are parked outside the view, as a closed drawer is, which is no overflow$/);
  });

  it("gives every failure its own result, and no pass beside them", () => {
    const results = runReflow(reflowProbe({ overflow: [past("text", "StaticText", "A line of text", "page")], lost: ["nav"] }));
    expect(results.map((entry) => entry.verdict)).toEqual(["confirmed_failure", "suspected_failure"]);
  });
});

describe("rule.layout.orientation check", () => {
  it("confirms a page that turns itself a quarter turn in portrait only, carrying the portrait state", () => {
    const [result] = runOrientation(orientationProbe({ rotation: { from: 0, to: 90 } }));
    expect(result).toMatchObject({ verdict: "confirmed_failure", criteria: ["1.3.4"], state: RUN_STATES.portrait });
    expect(result!.observed).toBe("in portrait (800 by 1280 pixels) the page turns itself 90 degrees, so it shows landscape on a portrait screen; in its own orientation it turns 0 degrees");
  });

  it("doesn't count a turn the page has in both orientations, or a small one", () => {
    expect(runOrientation(orientationProbe({ rotation: { from: 90, to: 90 } }))[0]!.verdict).toBe("pass");
    expect(runOrientation(orientationProbe({ rotation: { from: 0, to: 15 } }))[0]!.verdict).toBe("pass");
  });

  it("suspects content gone in portrait, and is inconclusive when a new control may show it", () => {
    const [locked] = runOrientation(orientationProbe({ lost: ["text"] }));
    expect(locked).toMatchObject({ verdict: "suspected_failure", element: { key: "text" }, state: RUN_STATES.portrait });
    expect(locked!.observed).toMatch(/^1 piece of content shown at 1280 by 800 pixels and at 800 by 500 pixels \(the same width in its own orientation\) is gone from the page or out of view in portrait \(800 by 1280 pixels\): StaticText "A line of text"/);
    expect(runOrientation(orientationProbe({ lost: ["text"], addedControls: [{ key: "more", role: "button", name: "More" }] }))[0]!.verdict).toBe("inconclusive");
  });

  it("names landscape when the run was in portrait", () => {
    const [result] = runOrientation(orientationProbe({ state: RUN_STATES["desktop-1280"], runLayout: { width: 800, height: 1280 }, sameWidth: { width: 1280, height: 2048 } }));
    expect(result!.observed).toBe("in landscape (1280 by 800 pixels) the page shows the content it shows at 800 by 1280 pixels and at 1280 by 2048 pixels (the same width in its own orientation), and doesn't turn itself");
  });

  it("is inconclusive when the page couldn't be put in portrait", () => {
    const [result] = runOrientation(orientationProbe({ reached: false, problems: ["the page lays out at 1280 by 800 pixels, not 800 by 1280"] }));
    expect(result).toMatchObject({ verdict: "inconclusive", state: RUN_STATES.portrait });
  });
});

describe("rule.layout.reflow pass on a wide page", () => {
  it("says the page is wider than the view when only empty space is past the edge", () => {
    const [result] = runReflow(reflowProbe({ documentWidth: 908 }));
    expect(result!.verdict).toBe("pass");
    expect(result!.observed).toMatch(/; the page is 908 px wide, but none of its text, controls or images is past the edge$/);
  });
});
