// The 2.2.2 check (decision #195) on hand-built motion-watch results and media facts. Its rule isn't
// in kb/rules yet, so the test defines it here, and the check is kept out of CHECKS.

import { describe, expect, it } from "vitest";
import type { MediaElementFacts, MediaFacts, MotionAnimation, MotionMarquee, MotionRegion, MotionWatchProbe, Observation, Rule } from "@ally-ai/shared";
import { CHECKS } from "../src/index.ts";
import { MOTION_CHECKS, pauseStopHide } from "../src/checks/motion.ts";
import { fakeObservation, fakeSnapshot } from "./fakes.ts";

const RULE: Rule = {
  id: "rule.motion.pause-stop-hide", version: 1, wcag: ["2.2.2"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { suspected_failure: ["content moves or updates by itself for more than 5 s with no control near"], pass: ["it can be paused, stopped or hidden"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["a control is near"], limitations: ["test rule"], minEvidenceStrength: "browser_interaction",
};

const animation = (overrides: Partial<MotionAnimation> = {}): MotionAnimation => ({
  key: "spinner", type: "css-animation", name: "spin", properties: ["transform"], infinite: true, remainingMs: null, visible: true, stillRunning: true, section: "main", controls: 0, ...overrides,
});
const marquee = (overrides: Partial<MotionMarquee> = {}): MotionMarquee => ({ key: "ticker", visible: true, moving: true, moved: true, section: "body", controls: 0, ...overrides });
const region = (overrides: Partial<MotionRegion> = {}): MotionRegion => ({
  key: "slides", role: "paragraph", name: "", changes: 5, changedInReads: [3, 5, 7, 9, 11], changedAtMs: [1_500, 2_500, 3_500, 4_500, 5_500], texts: ["Slide 1", "Slide 2", "Slide 3"], visible: true, section: "section", controls: 0, ...overrides,
});
const watch = (overrides: Partial<MotionWatchProbe> = {}): MotionWatchProbe => ({
  kind: "motion-watch", windowMs: 5_520, reads: 12, animations: [], animationsNotRead: 0, marquees: [], marqueesNotRead: 0, regions: [], regionsNotRead: 0, evidence: [{ kind: "tree_diff", ref: "run/tree_diff/f-s1-motion.json" }], ...overrides,
});

const VIEW = fakeSnapshot([
  { key: "spinner", role: "img", name: "Loading" },
  { key: "ticker", role: "marquee", name: "" },
  { key: "slides", role: "paragraph", name: "" },
  { key: "video", role: "video", name: "" },
]);

function watched(probe: MotionWatchProbe, { scenario = "initial-state", url }: { scenario?: string; url?: string } = {}): Observation {
  return fakeObservation({ scenario, after: url ? { ...VIEW, url } : VIEW, probes: [probe] });
}
const run = (...observations: Observation[]) => pauseStopHide.run(observations, RULE);
const verdicts = (...observations: Observation[]) => run(...observations).map((entry) => entry.verdict);

describe("the check's place", () => {
  it("is exported on its own and not in CHECKS", () => {
    expect(MOTION_CHECKS).toEqual([pauseStopHide]);
    expect(CHECKS).not.toContain(pauseStopHide);
    expect(CHECKS.map((check) => check.ruleId)).not.toContain("rule.motion.pause-stop-hide");
  });
});

describe("animations", () => {
  it("reports an infinite animation still running with no control in its section, citing the probe and the element", () => {
    const [entry, ...rest] = run(watched(watch({ animations: [animation()] })));
    expect(rest).toEqual([]);
    expect(entry!.verdict).toBe("suspected_failure");
    expect(entry!.observed).toBe('a CSS animation "spin" (transform) that repeats forever was still running at the end of a watch of more than 5 s with no input, with no control in its <main> to pause, stop or hide it');
    expect(entry!.element?.key).toBe("spinner");
    expect(entry!.evidence.map((ref) => ref.ref)).toEqual(["run/tree_diff/f-s1-motion.json"]);
    expect(entry!.strength).toBe("browser_interaction");
  });

  it("reports a long one with the time it had left, on a pseudo-element", () => {
    const [entry] = run(watched(watch({ animations: [animation({ infinite: false, remainingMs: 7_800, pseudoElement: "::after", type: "web-animation", name: "" })] })));
    expect(entry!.observed).toMatch(/^an animation the page started with script \(transform\) on its ::after that had more than 5 s left was still running/);
  });

  it("gives nothing for one that stopped, isn't drawn or whose keyframes change nothing", () => {
    const quiet = [animation({ stillRunning: false }), animation({ visible: false, hiddenBy: "opacity", key: "faded" }), animation({ visible: false, hiddenBy: "clip", key: "collapsed" }), animation({ properties: [], key: "empty" })];
    expect(verdicts(watched(watch({ animations: quiet })))).toEqual([]);
  });

  it("is inconclusive for one under a clip-path the watch can't measure", () => {
    const [entry, ...rest] = run(watched(watch({ animations: [animation({ clipUnread: true })], marquees: [marquee({ clipUnread: true })] })));
    expect([entry!.verdict, ...rest.map((other) => other.verdict)]).toEqual(["inconclusive", "inconclusive"]);
    expect(entry!.observed).toMatch(/: it is under a clip-path the watch can't measure, so whether it is drawn is unknown$/);
  });

  it("is inconclusive with a control in its section", () => {
    const [entry] = run(watched(watch({ animations: [animation({ controls: 2, section: "role=region" })] })));
    expect(entry!.verdict).toBe("inconclusive");
    expect(entry!.observed).toMatch(/, with 2 controls in its region section; whether one pauses, stops or hides it can't be told$/);
  });

  it("judges several animations on one element once", () => {
    expect(verdicts(watched(watch({ animations: [animation(), animation({ name: "fade", properties: ["opacity"] }), animation({ key: undefined }), animation({ key: undefined })] })))).toEqual(["suspected_failure", "suspected_failure", "suspected_failure"]);
  });
});

describe("marquees and text", () => {
  it("reports a marquee still scrolling, and gives nothing for one that stopped or isn't shown", () => {
    const [entry, ...rest] = run(watched(watch({ marquees: [marquee(), marquee({ moving: false }), marquee({ visible: false })] })));
    expect(rest).toEqual([]);
    expect(entry!.observed).toBe("a marquee was still scrolling at the end of a watch of more than 5 s with no input, with no control on the page (it is in no section) to pause, stop or hide it");
  });

  it("reports text that changed in two or more intervals, and is inconclusive for one change", () => {
    const results = run(watched(watch({ regions: [region(), region({ key: "status", changes: 1, changedInReads: [2], changedAtMs: [1_000], texts: ["Loading…", "Ready"] })] })));
    expect(results.map((entry) => entry.verdict)).toEqual(["suspected_failure", "inconclusive"]);
    expect(results[0]!.observed).toBe("the text of a paragraph kept changing by itself to the end of a watch of more than 5 s with no input, with no control in its <section> to pause, stop or hide it");
    expect(results[1]!.observed).toMatch(/changed by itself once during a watch of more than 5 s with no input: content that updates more slowly than the watch can see twice, or a page that finished loading$/);
    expect(results[1]!.element).toBeUndefined();
  });

  // Reads every 0.5 s over 5.5 s: 12 reads, numbered 0 to 11. A change at t s shows in the first read at or after t.
  const readsFor = (times: number[]) => [...new Set(times.map((time) => Math.ceil(time / 0.5)))].filter((read) => read >= 1 && read <= 11);
  const rotation = (every: number) => readsFor(Array.from({ length: Math.floor(5.5 / every) }, (_, index) => (index + 1) * every));
  it.each([
    ["a rotation every 0.5 s", rotation(0.5), "suspected_failure"],
    ["a rotation every 1 s", rotation(1), "suspected_failure"],
    ["a rotation every 2 s", rotation(2), "suspected_failure"],
    ["a rotation every 2.5 s", rotation(2.5), "suspected_failure"],
    ["a rotation every 2.75 s", rotation(2.75), "suspected_failure"],
    ["a rotation every 2.5 s that started late (1 s, 3.5 s)", readsFor([1, 3.5]), "suspected_failure"],
    ["two steps over by 1.5 s (0.8 s, 1.6 s)", readsFor([0.8, 1.6]), "inconclusive"],
    ["three steps over by 1.5 s", readsFor([0.4, 0.9, 1.4]), "inconclusive"],
    ["two steps over by 3 s (0.5 s, 3 s)", readsFor([0.5, 3]), "inconclusive"],
    ["three steps over by 3 s", readsFor([1, 2, 3]), "inconclusive"],
    ["one change", readsFor([0.3]), "inconclusive"],
  ] as const)("%s", (_, changedInReads, verdict) => {
    const [entry] = run(watched(watch({ regions: [region({ changes: changedInReads.length, changedInReads: [...changedInReads], changedAtMs: changedInReads.map((read) => read * 500) })] })));
    expect(entry!.verdict).toBe(verdict);
    if (verdict === "inconclusive" && changedInReads.length >= 2) expect(entry!.observed).toMatch(/changed by itself more than once and then stayed the same, .*: a page that loaded in steps, or content that updates at uneven times$/);
  });

  it("gives nothing for text that isn't shown", () => {
    expect(verdicts(watched(watch({ regions: [region({ visible: false })] })))).toEqual([]);
  });
});

describe("what the watch can't settle", () => {
  it("is inconclusive, not suspected, after the flow acted", () => {
    const [entry] = run(watched(watch({ animations: [animation()] }), { scenario: "fill-form" }));
    expect(entry!.verdict).toBe("inconclusive");
    expect(entry!.observed).toMatch(/the flow acted before the watch, so whether it started by itself is unknown$/);
  });

  it("is inconclusive once for what was past the limits", () => {
    const results = run(watched(watch({ animationsNotRead: 3, marqueesNotRead: 1 })));
    expect(results.map((entry) => [entry.verdict, entry.observed])).toEqual([
      ["inconclusive", "3 long or infinite animations, 1 marquee past the watch's limits weren't read, so whether they move by themselves with no control near is unknown"],
    ]);
  });

  it("judges each page once, and a second page on its own", () => {
    const probe = watch({ animations: [animation()] });
    expect(verdicts(watched(probe), watched(probe), watched(probe, { url: "https://other.test/" }))).toEqual(["suspected_failure", "suspected_failure"]);
  });

  it("gives nothing when nothing moved", () => {
    expect(verdicts(watched(watch()))).toEqual([]);
  });
});

describe("videos, from the media facts", () => {
  const playing: MediaFacts = { tag: "video", autoplay: true, paused: false, muted: true, volume: 1, loop: true, duration: 4, stream: false, controls: false, currentTime: 1, ended: false, readyState: 4, played: 1 };
  const element = (overrides: Partial<MediaElementFacts> = {}): MediaElementFacts => ({
    tag: "video", index: 0, key: "video", controls: false, autoplay: true, muted: true, loop: true, hidden: false, noSource: false, stream: false, live: false,
    hasAudio: false, hasVideo: true, tracks: [], section: "figure", nearby: [], nearbyNotRead: 0, describedBy: [], details: [], ...overrides,
  });
  function facts(elements: MediaElementFacts[], playback: MediaFacts[] = [playing], scenario = "initial-state"): Observation {
    const observation = fakeObservation({ scenario, after: VIEW });
    observation.browser.facts = { page: { title: "T", hasTitleElement: true, lang: "en", xmlLang: null, media: playback, skipLinks: [], linkCount: 0 }, media: { elements, elementsNotRead: 0 } };
    return observation;
  }

  it("reports a muted video that plays and loops by itself with no controls, also after the flow acted", () => {
    const [entry, ...rest] = run(facts([element()]));
    expect(rest).toEqual([]);
    expect(entry!.verdict).toBe("suspected_failure");
    expect(entry!.observed).toBe("the page's 1st video element (muted) plays by itself on a loop without the browser's controls, with no control in its <figure> to pause, stop or hide it");
    expect(entry!.element?.key).toBe("video");
    expect(entry!.strength).toBe("dom");
    expect(verdicts(facts([element()], [playing], "fill-form"))).toEqual(["suspected_failure"]);
  });

  it("is inconclusive with a link or button in its section, or when whether it has a picture is unknown", () => {
    expect(run(facts([element({ nearby: [{ key: "pause" }] })]))[0]!.observed).toMatch(/with 1 control in its <figure>; whether one pauses, stops or hides it can't be told$/);
    expect(run(facts([element({ nearby: [], nearbyNotRead: 12 })])).map((entry) => entry.verdict)).toEqual(["inconclusive"]);
    expect(run(facts([element({ hasVideo: "unknown" })]))[0]!.observed).toMatch(/: whether it has a picture is unknown \(its metadata hadn't loaded\)$/);
  });

  it("gives nothing for a video with controls, not looping, not autoplaying, paused, ended, with no source or no picture, or for audio", () => {
    const quiet = [
      facts([element({ controls: true })]),
      facts([element({ loop: false })]),
      facts([element({ autoplay: false })]),
      facts([element()], [{ ...playing, paused: true }]),
      facts([element()], [{ ...playing, ended: true }]),
      facts([element({ noSource: true })]),
      facts([element({ hasVideo: false })]),
      facts([element({ tag: "audio" })], [{ ...playing, tag: "audio" }]),
      facts([element()], []),
    ];
    expect(quiet.map((observation) => verdicts(observation))).toEqual(quiet.map(() => []));
  });
});
