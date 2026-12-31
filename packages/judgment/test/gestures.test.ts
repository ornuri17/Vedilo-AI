// The 2.5.4 check and the 2.5.1 and 2.5.7 candidates (decision #198) on facts and probe results built
// here: each condition and each inconclusive edge. The rule isn't in kb/rules yet, so it is defined
// here, and the check isn't in CHECKS.

import { describe, expect, it } from "vitest";
import type { DeviceMotionProbe, ListenerNode, ListenersFacts, Observation, Rule } from "@ally-ai/shared";
import { CHECKS } from "../src/checks/index.ts";
import { draggingCandidates, gestureCandidates, GESTURE_CHECKS, motionActuation } from "../src/checks/gestures.ts";

const RULE: Rule = {
  id: motionActuation.ruleId, version: 1, wcag: ["2.5.4"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { pass: ["nothing listens for device motion"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["the page responds to motion"], limitations: ["test rule"], minEvidenceStrength: "dom",
};

const NONE = { devicemotion: 0, deviceorientation: 0, deviceorientationabsolute: 0 };
const NO_FRAMES = { frames: 0, read: 0, motion: NONE };
const facts = (fields: Partial<ListenersFacts> = {}): ListenersFacts => ({ motion: NONE, frameMotion: NO_FRAMES, windowTypes: [], nodes: [], nodesNotRead: 0, nodesInFrames: 0, ...fields });
const probe = (fields: Partial<DeviceMotionProbe>): DeviceMotionProbe => ({ kind: "device-motion", listeners: { ...NONE, devicemotion: 1 }, frameMotion: NO_FRAMES, outcome: "unchanged", sensorsUsed: ["accelerometer"], evidence: [{ kind: "tree_diff", uri: "memory://motion.json" } as never], ...fields });

function observation({ listeners, probes = [], url = "https://motion.test/" }: { listeners?: ListenersFacts; probes?: DeviceMotionProbe[]; url?: string } = {}): Observation {
  const after = { url, nodes: {}, order: [] };
  return { browser: { after, probes, evidence: [], ...(listeners ? { facts: { listeners } } : {}) } } as unknown as Observation;
}

const run = (...observations: Observation[]) => motionActuation.run(observations, RULE).map((entry) => ({ verdict: entry.verdict, observed: entry.observed, strength: entry.strength }));

describe("motionActuation (2.5.4)", () => {
  it("is exported, and not in CHECKS until its rule card", () => {
    expect(GESTURE_CHECKS).toEqual([motionActuation]);
    expect(CHECKS.map((check) => check.ruleId)).not.toContain(motionActuation.ruleId);
    expect(motionActuation.emits).toEqual(["pass", "inconclusive"]);
  });

  it("passes a page whose window has no motion listener, from the facts, with what it can't see", () => {
    const [entry, ...rest] = motionActuation.run([observation({ listeners: facts({ windowTypes: ["touchstart"] }) })], RULE);
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ verdict: "pass", strength: "dom", observed: "the window has no devicemotion, deviceorientation or deviceorientationabsolute listener" });
    expect(entry!.assumptions).toEqual([expect.stringContaining("Generic Sensor API"), expect.stringContaining("{ once: true }")]);
  });

  // A page doesn't pass while a frame's window listens or went unread, from the facts or from the probe.
  const NO_LISTENER = "the window has no devicemotion, deviceorientation or deviceorientationabsolute listener";
  it.each<[string, { frames: number; read: number; motion: typeof NONE }, "pass" | "inconclusive", string]>([
    ["every frame read, none listens", { frames: 2, read: 2, motion: NONE }, "pass", `${NO_LISTENER}, nor do the windows of its 2 frame(s)`],
    ["a frame listens", { frames: 2, read: 2, motion: { ...NONE, devicemotion: 1 } }, "inconclusive", `${NO_LISTENER}, but the windows of its frames have 1 devicemotion listener, and no motion was sent to them`],
    ["a frame wasn't read", { frames: 3, read: 2, motion: NONE }, "inconclusive", `${NO_LISTENER}, but 1 of its 3 frame(s) couldn't be read, so whether their windows listen isn't known`],
    ["no frame was read", { frames: 1, read: 0, motion: NONE }, "inconclusive", `${NO_LISTENER}, but 1 of its 1 frame(s) couldn't be read, so whether their windows listen isn't known`],
    ["frames listen and one wasn't read", { frames: 2, read: 1, motion: { ...NONE, deviceorientation: 2 } }, "inconclusive", `${NO_LISTENER}, but the windows of its frames have 2 deviceorientation listeners, and no motion was sent to them; 1 of its 2 frame(s) couldn't be read, so whether their windows listen isn't known`],
  ])("judges the frames' windows when the top window doesn't listen: %s", (_, frameMotion, verdict, observed) => {
    const fromFacts = motionActuation.run([observation({ listeners: facts({ frameMotion }) })], RULE);
    const fromProbe = motionActuation.run([observation({ probes: [probe({ listeners: NONE, frameMotion, outcome: "no-listener", sensorsUsed: [], evidence: [] })] })], RULE);
    for (const [entry, ...rest] of [fromFacts, fromProbe]) {
      expect(rest).toEqual([]);
      expect(entry).toMatchObject({ verdict, observed });
      expect(entry!.assumptions).toHaveLength(verdict === "pass" ? 2 : 0);
    }
  });

  it("passes from the probe when it found no listener", () => {
    expect(run(observation({ probes: [probe({ listeners: NONE, outcome: "no-listener", sensorsUsed: [], evidence: [] })] }))).toEqual([{ verdict: "pass", strength: "browser_interaction", observed: "the window has no devicemotion, deviceorientation or deviceorientationabsolute listener" }]);
  });

  it("is inconclusive when the emulated motion changed the page, and says what changed and what a person checks", () => {
    const [entry] = motionActuation.run([observation({ probes: [probe({ listeners: { devicemotion: 1, deviceorientation: 2, deviceorientationabsolute: 0 }, outcome: "changed", changes: { added: 1, removed: 1, changed: 0, liveRegions: 0, focusMoved: false, navigated: false } })] })], RULE);
    expect(entry!.verdict).toBe("inconclusive");
    expect(entry!.observed).toBe("the window has 1 devicemotion and 2 deviceorientation listeners, and shaking and tilting the device through the browser's motion sensors changed the page (in a fresh tab at its URL: 1 node(s) appeared, 1 node(s) went away, past what changed by itself while still); a person checks that the same function can be done with a control, and that responding to the motion can be turned off");
    expect(entry!.evidence).toEqual([{ kind: "tree_diff", uri: "memory://motion.json" }]);
    expect(entry!.element).toBeUndefined();
  });

  it.each<[DeviceMotionProbe["outcome"], string]>([
    ["unchanged", "the window has 1 devicemotion listener, but shaking and tilting the device through the browser's motion sensors changed nothing the tree shows; another motion, or one after some input, may still operate something"],
    ["not-delivered", "the window has 1 devicemotion listener, but the page loaded again at its URL started no motion sensor, so the motion couldn't be sent (a listener added after some input isn't there on load)"],
    ["not-loaded", "the window has 1 devicemotion listener, but the page couldn't be loaded again at its URL in a fresh tab, so no motion was sent"],
  ])("is inconclusive when the probe's outcome is %s", (outcome, observed) => {
    expect(run(observation({ probes: [probe({ outcome })] }))).toEqual([{ verdict: "inconclusive", strength: "browser_interaction", observed }]);
  });

  it("is inconclusive when the facts show a listener and no probe ran", () => {
    expect(run(observation({ listeners: facts({ motion: { ...NONE, deviceorientationabsolute: 1 } }) }))).toEqual([
      { verdict: "inconclusive", strength: "dom", observed: "the window has 1 deviceorientationabsolute listener, and no device-motion probe ran on this page to see what motion does" },
    ]);
  });

  it("judges each page once: the probe over the facts, and the first probe of a page", () => {
    const changed = probe({ outcome: "changed", changes: { added: 0, removed: 0, changed: 1, liveRegions: 0, focusMoved: false, navigated: true } });
    const results = run(
      observation({ listeners: facts({ motion: { ...NONE, devicemotion: 1 } }) }),
      observation({ probes: [changed] }),
      observation({ probes: [probe({ outcome: "unchanged" })] }),
      observation({ listeners: facts(), url: "https://motion.test/other" }),
    );
    expect(results.map((entry) => entry.verdict)).toEqual(["inconclusive", "pass"]);
    expect(results[0]!.observed).toContain("(in a fresh tab at its URL: the page navigated, 1 node(s) changed, past");
  });

  it("gives nothing on a run with neither facts nor probe", () => {
    expect(run(observation())).toEqual([]);
  });
});

const node = (fields: Partial<ListenerNode>): ListenerNode => ({ target: "element", key: "k", role: "generic", types: [], draggable: false, ...fields });

describe("gestureCandidates (2.5.1) and draggingCandidates (2.5.7)", () => {
  const listeners = facts({
    windowTypes: ["pointerdown", "pointermove"],
    nodes: [
      node({ target: "document", key: undefined, role: undefined, types: ["wheel", "touchstart"] }),
      node({ key: "map", role: "application", types: ["touchstart", "touchmove", "gesturechange", "wheel"] }),
      node({ key: "card", role: "listitem", draggable: true }),
      node({ key: undefined, role: undefined, near: "slides", types: ["pointerdown", "pointermove"] }),
      node({ key: "drop", role: "region", types: ["dragover", "drop"] }),
      node({ key: "save", role: "button", types: ["pointerdown", "pointerup"] }),
      node({ key: "hover", role: "img", types: ["mousemove"] }),
    ],
  });

  it("lists multi-touch, gesture-event and path listeners, elements first, more reasons first", () => {
    expect(gestureCandidates(listeners)).toEqual([
      { index: 1, target: "element", key: "map", role: "application", reasons: ["touch", "gesture-events", "path"] },
      { index: 3, target: "element", near: "slides", reasons: ["path"] },
      { target: "window", reasons: ["path"] },
      { index: 0, target: "document", reasons: ["touch"] },
    ]);
  });

  it("lists draggable elements, drag and drop listeners and pointer-move listeners", () => {
    expect(draggingCandidates(listeners)).toEqual([
      { index: 1, target: "element", key: "map", role: "application", reasons: ["pointer-move"] },
      { index: 2, target: "element", key: "card", role: "listitem", reasons: ["draggable"] },
      { index: 3, target: "element", near: "slides", reasons: ["pointer-move"] },
      { index: 4, target: "element", key: "drop", role: "region", reasons: ["drag-events"] },
      { index: 6, target: "element", key: "hover", role: "img", reasons: ["pointer-move"] },
      { target: "window", reasons: ["pointer-move"] },
    ]);
  });

  it("never lists a press-only control, and cuts to max", () => {
    expect(gestureCandidates(facts({ nodes: [node({ types: ["pointerdown", "pointerup", "pointercancel"] })] }))).toEqual([]);
    expect(draggingCandidates(listeners, 2).map((candidate) => candidate.key)).toEqual(["map", "card"]);
  });

  it("are candidates, never verdicts: a draggable element and a multi-touch listener give the check nothing but its pass", () => {
    const withCandidates = facts({ nodes: [node({ draggable: true }), node({ types: ["touchstart", "touchmove"] })] });
    expect(gestureCandidates(withCandidates)).toHaveLength(1);
    expect(draggingCandidates(withCandidates)).toHaveLength(2);
    expect(run(observation({ listeners: withCandidates })).map((entry) => entry.verdict)).toEqual(["pass"]);
  });
});
