// The speech check (decision #275) on hand-built speech-check results and media facts. Its rules come
// with card L12, so the test defines one here, and the check is kept out of CHECKS.

import { describe, expect, it } from "vitest";
import { SPEECH_NOT_TESTED_REASONS, type MediaElementFacts, type Observation, type Rule, type SpeechElement, type SpeechProbe } from "@vedilo/shared";
import { CHECKS } from "../src/index.ts";
import { SPEECH_CHECKS, speechText, speechVerdict } from "../src/checks/speech.ts";
import { fakeObservation, fakeSnapshot } from "./fakes.ts";

const RULE: Rule = {
  id: "rule.media.speech-text", version: 1, wcag: ["1.2.1", "1.2.2"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { suspected_failure: ["the media's audio holds speech and it has no captions or text alternative"], pass: ["speech in media has captions or a text alternative"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["the audio wasn't transcribed"], limitations: ["test rule"], minEvidenceStrength: "browser_interaction",
};

const EVIDENCE = [{ kind: "tree_diff" as const, ref: "run/tree_diff/f-s1-speech.json" }];
const SPOKE: SpeechElement = { tag: "video", index: 0, key: "clip", control: { key: "clip", kind: "own-controls" }, playedMs: 1200, durationMs: 4800, transcribedMs: 4800, speech: "found", words: 14, firstWordMs: 0, lastWordMs: 4460 };
const media = (over: Partial<MediaElementFacts> = {}): MediaElementFacts => ({
  tag: "video", index: 0, key: "clip", controls: true, autoplay: false, muted: false, loop: false, hidden: false, noSource: false, stream: false, live: false, hasAudio: true, hasVideo: true,
  tracks: [], section: "body", nearby: [], nearbyNotRead: 0, describedBy: [], details: [], ...over,
});
const VIEW = fakeSnapshot([{ key: "clip", role: "video", name: "" }]);

/** A page with the speech-check result and, unless `facts` is null, the media facts in a view-facts observation before it. */
function page(elements: SpeechElement[], facts: MediaElementFacts[] | null = [media()]): Observation[] {
  const probe: SpeechProbe = { kind: "speech", elements, evidence: EVIDENCE };
  const speech = fakeObservation({ scenario: "initial-state", after: VIEW, probes: [probe] });
  if (facts === null) return [speech];
  const viewFacts = fakeObservation({ scenario: "initial-state", after: VIEW });
  viewFacts.browser.facts = { page: { title: "T", hasTitleElement: true, lang: "en", xmlLang: null, media: [], skipLinks: [], linkCount: 0 }, media: { elements: facts, elementsNotRead: 0 } };
  return [viewFacts, speech];
}
const run = (observations: Observation[]) => speechText.run(observations, RULE);

describe("the check's place", () => {
  it("is exported on its own and not in CHECKS", () => {
    expect(SPEECH_CHECKS).toEqual([speechText]);
    expect(CHECKS).not.toContain(speechText);
    expect(CHECKS.map((check) => check.ruleId)).not.toContain(speechText.ruleId);
    expect(speechText.emits).not.toContain("pass");
  });
});

describe("speech with nothing for it", () => {
  it("is suspected when speech was found and there is no caption track and nothing near it, with the probe's evidence", () => {
    const [result, ...rest] = run(page([SPOKE]));
    expect(rest).toEqual([]);
    expect(result).toMatchObject({ ruleId: "rule.media.speech-text", ruleVersion: 1, criteria: ["1.2.1", "1.2.2"], verdict: "suspected_failure", strength: "browser_interaction", element: { key: "clip" }, evidence: EVIDENCE });
    expect(result!.observed).toBe("the page's 1st video element holds speech: 14 word(s) from 0.0 s to 4.5 s in 4.8 s of its audio, and it has no caption or subtitle track and nothing near it that may lead to a text alternative");
  });

  it("finds the element by its place when it has no key (an audio element without controls)", () => {
    const element: SpeechElement = { ...SPOKE, tag: "audio", key: undefined, control: undefined };
    delete element.key;
    const [result] = run(page([element], [media({ tag: "audio", key: undefined, hasVideo: false })]));
    expect(result!.verdict).toBe("suspected_failure");
    expect(result!.element).toBeUndefined();
  });

  it("is inconclusive when a link, a button or an ARIA reference near it may lead to a text alternative", () => {
    for (const facts of [media({ nearby: [{ key: "transcript" }] }), media({ nearbyNotRead: 2 }), media({ describedBy: [{ key: "note" }] }), media({ details: [{}] })]) {
      const [result] = run(page([SPOKE], [facts]));
      expect(result!.verdict).toBe("inconclusive");
      expect(result!.observed).toMatch(/may lead to a text alternative, which code can't tell$/);
    }
    expect(run(page([SPOKE], [media({ section: "figure", nearby: [{ key: "t" }] })]))[0]!.observed).toContain("1 link(s) or button(s) in its <figure>");
  });

  it("says nothing when the element has a caption or subtitle track: comparing them is for later", () => {
    for (const kind of ["captions", "subtitles"] as const) expect(run(page([SPOKE], [media({ tracks: [{ kind, srclang: "en", labelled: true, empty: false }] })]))).toEqual([]);
    // An empty track or a descriptions track isn't text for the speech.
    expect(run(page([SPOKE], [media({ tracks: [{ kind: "captions", srclang: "en", labelled: true, empty: true }, { kind: "descriptions", srclang: "en", labelled: true, empty: false }] })]))[0]!.verdict).toBe("suspected_failure");
  });

  it("is inconclusive when the page's media facts weren't read", () => {
    const [result] = run(page([SPOKE], null));
    expect(result).toMatchObject({ verdict: "inconclusive" });
    expect(result!.observed).toMatch(/the media facts weren't read on this page/);
  });
});

describe("what the probe couldn't settle", () => {
  it("is inconclusive for every reason the probe didn't transcribe, naming it, and never a pass", () => {
    for (const notTested of SPEECH_NOT_TESTED_REASONS) {
      const judged = speechVerdict({ tag: "audio", index: 1, playedMs: 0, durationMs: null, notTested }, media());
      expect(judged!.verdict).toBe("inconclusive");
      expect(judged!.observed).toMatch(/^the page's 2nd audio element wasn't checked for speech: .+/);
    }
    expect(speechVerdict({ tag: "audio", index: 0, playedMs: 900, durationMs: 3000, notTested: "no-recorded-transcript" }, media())!.observed).toBe(
      "the page's 1st audio element wasn't checked for speech: no transcript is recorded for its audio, and whisper-cli wasn't there to make one",
    );
  });

  it("is inconclusive for words the model wasn't sure of, and for no speech in a part when the rest wasn't transcribed", () => {
    const unclear = speechVerdict({ ...SPOKE, speech: "unclear", words: undefined }, media());
    expect(unclear).toEqual({ verdict: "inconclusive", observed: "in 4.8 s of its audio, the page's 1st video element held only words the speech model wasn't sure of, as music or noise gives, so whether it holds speech is unknown" });
    const part = speechVerdict({ tag: "video", index: 0, playedMs: 2000, durationMs: 95_000, transcribedMs: 60_000, partial: true, speech: "none" }, media());
    expect(part).toEqual({ verdict: "inconclusive", observed: "the page's 1st video element held no speech in 60.0 s of its audio (the first part only: the rest is past the probe's length cap), and the rest wasn't transcribed" });
  });

  it("says nothing of media with no speech in the whole of it", () => {
    expect(run(page([{ tag: "video", index: 0, key: "clip", playedMs: 1000, durationMs: 3000, transcribedMs: 3000, speech: "none" }]))).toEqual([]);
  });

  it("still reports speech found in a part, since speech is there", () => {
    expect(run(page([{ ...SPOKE, partial: true, transcribedMs: 60_000 }]))[0]!.verdict).toBe("suspected_failure");
  });
});
