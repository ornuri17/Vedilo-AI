// The media checks (decision #172) on hand-built facts, under rules the tests define. Since #286 CHECKS
// holds version 2 of four of them (media-verdicts.ts), which runs the same judging; 1.2.4 is v1.

import { describe, expect, it } from "vitest";
import type { MediaAlternativesFacts, MediaElementFacts, Observation, Rule } from "@vedilo/shared";
import { CHECKS } from "../src/index.ts";
import { alternativePresent, audioDescription, captionsPresent, descriptionOrAlternative, liveCaptions, MEDIA_CHECKS, MEDIA_FACTS_V2 } from "../src/checks/media.ts";
import type { Check } from "../src/types.ts";
import { fakeObservation, fakeSnapshot } from "./fakes.ts";

const WCAG: Record<string, string[]> = {
  "rule.media.alternative-present": ["1.2.1"],
  "rule.media.captions-present": ["1.2.2"],
  "rule.media.description-or-alternative": ["1.2.3", "1.2.5"],
  "rule.media.audio-description": ["1.2.5"],
  "rule.media.live-captions": ["1.2.4"],
};
const ruleOf = (check: Check): Rule => ({
  id: check.ruleId, version: 1, wcag: WCAG[check.ruleId]!, appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { suspected_failure: ["nothing near the media stands for its content"], pass: ["the track is present"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["a candidate is near it"], limitations: ["test rule"], minEvidenceStrength: "dom",
});

const SNAPSHOT = fakeSnapshot([{ key: "main", role: "main", name: "" }, { key: "video", role: "Video", name: "", parent: "main" }]);

/** A video with sound and a picture, no tracks and nothing near it: the case every prerecorded video rule suspects. */
const media = (over: Partial<MediaElementFacts> = {}): MediaElementFacts => ({
  tag: "video", index: 0, key: "video", controls: true, autoplay: false, muted: false, loop: false, hidden: false, noSource: false, stream: false, live: false,
  hasAudio: true, hasVideo: true, tracks: [], section: "figure", nearby: [], nearbyNotRead: 0, describedBy: [], details: [], ...over,
});
const AUDIO = (over: Partial<MediaElementFacts> = {}) => media({ tag: "audio", hasVideo: false, key: undefined, controls: false, ...over });
const LIVE = (over: Partial<MediaElementFacts> = {}) => media({ live: true, stream: true, ...over });
const captions = { kind: "captions", srclang: "en", labelled: true, empty: false } as const;
const subtitles = { kind: "subtitles", srclang: "en", labelled: true, empty: false } as const;
const descriptions = { kind: "descriptions", srclang: "en", labelled: true, empty: false } as const;

function observe(elements: MediaElementFacts[], over: Partial<MediaAlternativesFacts> = {}, url?: string): Observation {
  const observation = fakeObservation({ scenario: "initial-state", after: url ? { ...SNAPSHOT, url } : SNAPSHOT });
  observation.browser.facts = { page: { title: "T", hasTitleElement: true, lang: "en", xmlLang: null, media: [], skipLinks: [], linkCount: 0 }, media: { elements, elementsNotRead: 0, ...over } };
  return observation;
}
const run = (check: Check, ...observations: Observation[]) => check.run(observations, ruleOf(check));
const verdicts = (check: Check, ...elements: MediaElementFacts[]) => run(check, observe(elements)).map((entry) => entry.verdict);
const observed = (check: Check, ...elements: MediaElementFacts[]) => run(check, observe(elements)).map((entry) => entry.observed);

describe("the media checks", () => {
  it("are in CHECKS as v2 (1.2.4 as v1), run the same judging there, and judge nothing without media facts", () => {
    expect(MEDIA_CHECKS.map((check) => check.ruleId)).toEqual(Object.keys(WCAG));
    expect(CHECKS).toContain(liveCaptions);
    for (const check of [alternativePresent, captionsPresent, descriptionOrAlternative, audioDescription]) expect(CHECKS.find((entry) => entry.ruleId === check.ruleId)!.ruleVersion).toBe(2);
    const sample = observe([media(), AUDIO(), media({ tracks: [captions] })]);
    for (const [name, v2] of Object.entries(MEDIA_FACTS_V2)) {
      const v1 = { alternativePresent, captionsPresent, descriptionOrAlternative, audioDescription }[name as keyof typeof MEDIA_FACTS_V2];
      expect(v2.run([sample], ruleOf(v2)).map(({ ruleVersion, ...rest }) => [ruleVersion, rest])).toEqual(v1.run([sample], ruleOf(v1)).map(({ ruleVersion, ...rest }) => [ruleVersion + 1, rest]));
    }
    for (const check of MEDIA_CHECKS) {
      expect(check.emits).not.toContain("confirmed_failure");
      expect(run(check, fakeObservation({ scenario: "initial-state", after: SNAPSHOT }))).toEqual([]);
      expect(run(check, observe([]))).toEqual([]);
    }
  });

  it("judge each page once per run, and give no verdict for media with nothing to play", () => {
    for (const check of [captionsPresent, descriptionOrAlternative]) {
      expect(run(check, observe([media()]), observe([media()])).map((entry) => entry.verdict)).toEqual(["suspected_failure"]);
      expect(run(check, observe([media()]), observe([media()], {}, "https://other.test/")).map((entry) => entry.verdict)).toEqual(["suspected_failure", "suspected_failure"]);
    }
    for (const check of MEDIA_CHECKS) expect(verdicts(check, media({ noSource: true }), AUDIO({ noSource: true }), LIVE({ noSource: true }))).toEqual([]);
  });

  it("make a page's unread media elements inconclusive", () => {
    for (const check of MEDIA_CHECKS) expect(run(check, observe([], { elementsNotRead: 3 })).map((entry) => [entry.verdict, entry.observed])).toEqual([["inconclusive", "3 audio or video element(s) past the probe's limit weren't read"]]);
  });

  it("fold inconclusives and passes to one result per page, and keep one failure per element", () => {
    const near = { nearby: [{ key: "link" }] };
    const results = run(captionsPresent, observe([media(near), media({ ...near, index: 1 }), media({ index: 2, tracks: [captions] }), media({ index: 3, tracks: [captions] }), media({ index: 4 }), media({ index: 5 })]));
    expect(results.map((entry) => entry.verdict)).toEqual(["suspected_failure", "suspected_failure", "inconclusive", "pass"]);
    expect(results[2]!.observed).toMatch(/^2 media elements need a person; the first, the page's 1st video element/);
    expect(results[3]!.observed).toMatch(/^2 media elements have what is asked; the first, the page's 3rd video element has a captions track/);
    expect(results[0]!.observed).toMatch(/^the page's 5th video element/);
    expect(results[0]!.element?.key).toBe("video");
    expect(results[0]!.assumptions.length).toBeGreaterThan(0);
  });
});

describe("rule.media.alternative-present (1.2.1)", () => {
  it("suspects audio with nothing near it, and prerecorded video with no sound", () => {
    expect(verdicts(alternativePresent, AUDIO())).toEqual(["suspected_failure"]);
    expect(observed(alternativePresent, AUDIO())[0]).toMatch(/1st audio element plays prerecorded audio with no picture, and nothing near it may lead to a transcript: no link or button in its <figure>/);
    expect(verdicts(alternativePresent, media({ hasAudio: false }))).toEqual(["suspected_failure"]);
    expect(observed(alternativePresent, media({ hasAudio: false, section: "body" }))[0]).toMatch(/video with no sound.*no link or button on the page/);
    expect(observed(alternativePresent, media({ hasAudio: false, section: "role=region" }))[0]).toMatch(/no link or button in its region landmark or section/);
    // A sound file in a video element is audio-only too.
    expect(verdicts(alternativePresent, media({ hasVideo: false }))).toEqual(["suspected_failure"]);
  });

  it("is inconclusive with a transcript link, a describedby or details target, or a text track near it", () => {
    expect(verdicts(alternativePresent, AUDIO({ nearby: [{ key: "transcript" }] }))).toEqual(["inconclusive"]);
    expect(observed(alternativePresent, AUDIO({ nearby: [{ key: "transcript" }] }))[0]).toMatch(/1 link\(s\) or button\(s\) in its <figure> may lead to a transcript/);
    expect(verdicts(alternativePresent, AUDIO({ nearbyNotRead: 4 }))).toEqual(["inconclusive"]);
    expect(verdicts(alternativePresent, AUDIO({ describedBy: [{}] }))).toEqual(["inconclusive"]);
    expect(verdicts(alternativePresent, media({ hasAudio: false, details: [{ key: "more" }] }))).toEqual(["inconclusive"]);
    expect(verdicts(alternativePresent, media({ hasAudio: false, tracks: [descriptions] }))).toEqual(["inconclusive"]);
  });

  it("doesn't count a link outside the tree or an empty track", () => {
    expect(verdicts(alternativePresent, AUDIO({ nearby: [{}], tracks: [{ ...captions, empty: true }] }))).toEqual(["suspected_failure"]);
  });

  it("is inconclusive when the sound or the picture is unknown, or when it may be decorative", () => {
    expect(verdicts(alternativePresent, AUDIO({ hasAudio: "unknown" }))).toEqual(["inconclusive"]);
    expect(observed(alternativePresent, AUDIO({ hasAudio: "unknown" }))[0]).toMatch(/whether it has sound is unknown/);
    expect(verdicts(alternativePresent, media({ hasAudio: "unknown" }))).toEqual(["inconclusive"]);
    expect(verdicts(alternativePresent, media({ hasVideo: "unknown" }))).toEqual(["inconclusive"]);
    expect(observed(alternativePresent, media({ hasVideo: "unknown" }))[0]).toMatch(/whether it has a picture is unknown/);
    expect(verdicts(alternativePresent, media({ hasAudio: false, autoplay: true, muted: true, loop: true, controls: false }))).toEqual(["inconclusive"]);
    expect(verdicts(alternativePresent, media({ hasAudio: false, hidden: true }))).toEqual(["inconclusive"]);
    // Muted on a loop but with controls: someone can play it with sound, so it isn't taken as decorative.
    expect(verdicts(alternativePresent, media({ hasAudio: false, autoplay: true, muted: true, loop: true, controls: true }))).toEqual(["suspected_failure"]);
  });

  it("gives no verdict for synchronized, silent or live media", () => {
    expect(verdicts(alternativePresent, media(), AUDIO({ hasAudio: false }), media({ hasAudio: false, hasVideo: false }), LIVE(), LIVE({ tag: "audio", hasVideo: false }))).toEqual([]);
  });
});

describe("rule.media.captions-present (1.2.2)", () => {
  it("suspects prerecorded video with sound, no captions track and nothing near it", () => {
    expect(verdicts(captionsPresent, media())).toEqual(["suspected_failure"]);
    expect(observed(captionsPresent, media())[0]).toMatch(/plays prerecorded video with sound with no captions track, and nothing near it may lead to captions/);
  });

  it("passes a captions track, even with the sound unknown", () => {
    expect(verdicts(captionsPresent, media({ tracks: [captions] }))).toEqual(["pass"]);
    expect(verdicts(captionsPresent, media({ hasAudio: "unknown", tracks: [captions] }))).toEqual(["pass"]);
  });

  it("is inconclusive with only subtitles, an unknown sound, a candidate near it or a decorative look", () => {
    expect(observed(captionsPresent, media({ tracks: [subtitles] }))[0]).toMatch(/only subtitles tracks/);
    expect(verdicts(captionsPresent, media({ hasAudio: "unknown" }))).toEqual(["inconclusive"]);
    expect(verdicts(captionsPresent, media({ nearby: [{ key: "cc" }] }))).toEqual(["inconclusive"]);
    expect(verdicts(captionsPresent, media({ describedBy: [{ key: "about" }] }))).toEqual(["inconclusive"]);
    expect(verdicts(captionsPresent, media({ autoplay: true, muted: true, loop: true, controls: false }))).toEqual(["inconclusive"]);
    // An empty captions track gives no captions.
    expect(verdicts(captionsPresent, media({ tracks: [{ ...captions, empty: true }] }))).toEqual(["suspected_failure"]);
  });

  it("gives no verdict for audio, video with no sound, or a live stream", () => {
    expect(verdicts(captionsPresent, AUDIO(), media({ hasAudio: false }), media({ hasVideo: false }), LIVE())).toEqual([]);
  });
});

describe("rule.media.description-or-alternative (1.2.3 and 1.2.5)", () => {
  it("suspects prerecorded video with sound with no descriptions track and nothing near it; captions don't count", () => {
    expect(verdicts(descriptionOrAlternative, media())).toEqual(["suspected_failure"]);
    expect(verdicts(descriptionOrAlternative, media({ tracks: [captions] }))).toEqual(["suspected_failure"]);
    expect(run(descriptionOrAlternative, observe([media()]))[0]!.criteria).toEqual(["1.2.3", "1.2.5"]);
  });

  it("passes a descriptions track, and is inconclusive with a candidate or an unknown sound", () => {
    expect(verdicts(descriptionOrAlternative, media({ tracks: [descriptions] }))).toEqual(["pass"]);
    expect(verdicts(descriptionOrAlternative, media({ nearby: [{ key: "described" }] }))).toEqual(["inconclusive"]);
    expect(verdicts(descriptionOrAlternative, media({ details: [{ key: "transcript" }] }))).toEqual(["inconclusive"]);
    expect(verdicts(descriptionOrAlternative, media({ hasAudio: "unknown" }))).toEqual(["inconclusive"]);
  });

  it("gives no verdict for audio, video with no sound, or a live stream", () => {
    expect(verdicts(descriptionOrAlternative, AUDIO(), media({ hasAudio: false }), LIVE())).toEqual([]);
  });
});

describe("rule.media.audio-description (1.2.5)", () => {
  it("gives no verdict when nothing is near the video: description-or-alternative reports that one defect", () => {
    expect(verdicts(audioDescription, media())).toEqual([]);
    expect(verdicts(descriptionOrAlternative, media())).toEqual(["suspected_failure"]);
  });

  it("suspects a video whose only alternative is text tied by aria-describedby or aria-details", () => {
    expect(verdicts(audioDescription, media({ describedBy: [{ key: "transcript" }] }))).toEqual(["suspected_failure"]);
    expect(observed(audioDescription, media({ details: [{}] }))[0]).toMatch(/has an aria-details target, which is text, not an audio description/);
    // The same video is only inconclusive for 1.2.3, where the text may be the media alternative: one finding.
    expect(verdicts(descriptionOrAlternative, media({ describedBy: [{ key: "transcript" }] }))).toEqual(["inconclusive"]);
  });

  it("is inconclusive with a link or button near it, which may lead to a described version, or a decorative look", () => {
    expect(verdicts(audioDescription, media({ nearby: [{ key: "described" }], describedBy: [{ key: "transcript" }] }))).toEqual(["inconclusive"]);
    expect(verdicts(audioDescription, media({ describedBy: [{ key: "transcript" }], hidden: true }))).toEqual(["inconclusive"]);
  });

  it("passes a descriptions track, and is inconclusive with an unknown sound", () => {
    expect(verdicts(audioDescription, media({ tracks: [descriptions] }))).toEqual(["pass"]);
    expect(verdicts(audioDescription, media({ hasAudio: "unknown" }))).toEqual(["inconclusive"]);
  });
});

describe("rule.media.live-captions (1.2.4)", () => {
  it("suspects a live stream with sound and a picture, no captions track and nothing near it", () => {
    expect(verdicts(liveCaptions, LIVE())).toEqual(["suspected_failure"]);
    expect(observed(liveCaptions, LIVE())[0]).toMatch(/plays a live stream with sound and a picture with no captions track/);
    // Live by an infinite duration, not a stream.
    expect(verdicts(liveCaptions, media({ live: true }))).toEqual(["suspected_failure"]);
  });

  it("passes a captions track, and is inconclusive with subtitles, a caption control near it or an unknown sound", () => {
    expect(verdicts(liveCaptions, LIVE({ tracks: [captions] }))).toEqual(["pass"]);
    expect(verdicts(liveCaptions, LIVE({ tracks: [subtitles] }))).toEqual(["inconclusive"]);
    expect(verdicts(liveCaptions, LIVE({ nearby: [{ key: "cc" }] }))).toEqual(["inconclusive"]);
    expect(verdicts(liveCaptions, media({ live: true, hasAudio: "unknown" }))).toEqual(["inconclusive"]);
  });

  it("gives no verdict for a stream with no sound, live audio, or prerecorded media", () => {
    expect(verdicts(liveCaptions, LIVE({ hasAudio: false }), LIVE({ tag: "audio", hasVideo: false }), media(), AUDIO())).toEqual([]);
  });
});
