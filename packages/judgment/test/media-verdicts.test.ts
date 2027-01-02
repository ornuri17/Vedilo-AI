// The 1.2.x checks over the speech and frame answers (decisions #285 and #286), on hand-built
// speech-check and media-frames results, media facts, frames held in memory and a fake provider. The
// test defines its own rules, with and without confirmed evidence, so each cap is tested either way;
// the kb rules and the checks in CHECKS are tested at the end.

import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { holdMediaFrames, holdTranscript, MAX_FRAME_ELEMENTS, MEDIA_FRAME_LIMITS, type MediaFrame } from "@vedilo/capture";
import type { A11ySnapshot, MediaElementFacts, Observation, Rule, RuleLookup, SampledVideo, SpeechElement } from "@vedilo/shared";
import { CassetteStore, CHECKS, createModelPort, judge, MEDIA_FRAMES_QUESTION_IDS, requestLogLine, type Check, type ModelPort, type ModelRequest, type RunContext } from "../src/index.ts";
import { alternativePresentV2, audioDescriptionSeen, captionsPresentV2, descriptionOrAlternativeSeen, MEDIA_FRAMES_RULE, MEDIA_VERDICT_CHECKS, speechCaptions, speechTranscript } from "../src/checks/media-verdicts.ts";
import { speechText } from "../src/checks/speech.ts";
import { audioDescription, descriptionOrAlternative, MEDIA_FACTS_V2 } from "../src/checks/media.ts";
import { fakeObservation, fakeSnapshot, rules as kbRules, severity } from "./fakes.ts";
import { fakeProvider, LIMITS, noiseJpegFrame, pngFrame } from "./model/helpers.ts";

const rule = (id: string, wcag: string[], confirmed: boolean, version = 2): Rule => ({
  id, version, wcag, appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: {
    ...(confirmed ? { confirmed_failure: ["speech was found and nothing stands for it"] } : {}),
    suspected_failure: ["speech was found and no alternative was seen"],
    pass: ["speech has captions or a text alternative"],
  },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["test rule"], limitations: ["test rule"], minEvidenceStrength: "browser_interaction",
});
const CAPTIONS_CONFIRMED = rule("rule.media.captions-present", ["1.2.2"], true);
const CAPTIONS_SUSPECTED = rule("rule.media.captions-present", ["1.2.2"], false);
const TRANSCRIPT_CONFIRMED = rule("rule.media.alternative-present", ["1.2.1"], true);
const TRANSCRIPT_SUSPECTED = rule("rule.media.alternative-present", ["1.2.1"], false);
const DESCRIPTION = { ...rule("rule.media.description-or-alternative", ["1.2.3", "1.2.5"], false) };
const AUDIO_DESCRIPTION = { ...rule("rule.media.audio-description", ["1.2.5"], false) };

const SPEECH_EVIDENCE = [{ kind: "tree_diff" as const, ref: "run/tree_diff/f-s2-speech.json" }];
const FRAMES_EVIDENCE = [{ kind: "tree_diff" as const, ref: "run/tree_diff/f-s3-media-frames.json" }];
const TRANSCRIPT = "welcome to the quarterly update from the planning team";

const spoke = (over: Partial<SpeechElement> = {}): SpeechElement => ({
  tag: "video", index: 0, key: "clip", control: { key: "clip", kind: "own-controls" }, playedMs: 1200, durationMs: 4800, transcribedMs: 4800, speech: "found", words: 9, firstWordMs: 400, lastWordMs: 4400, ...over,
});
const media = (over: Partial<MediaElementFacts> = {}): MediaElementFacts => ({
  tag: "video", index: 0, key: "clip", controls: true, autoplay: false, muted: false, loop: false, hidden: false, noSource: false, stream: false, live: false, hasAudio: true, hasVideo: true,
  tracks: [], section: "body", nearby: [], nearbyNotRead: 0, describedBy: [], details: [], ...over,
});
const FRAMES = [0.4, 1.2, 2, 2.8, 3.6, 4.4].map((time, index) => ({ ...pngFrame(`f${index + 1}`, time, [index * 30, 0, 0]), width: 8, height: 8 }) as unknown as MediaFrame);
const refs = FRAMES.map((frame) => ({ id: frame.id, timeSec: frame.timeSec, mediaType: "image/jpeg" as const, bytes: 1, sha256: "0".repeat(64) }));
const sampled = (over: Partial<SampledVideo> = {}): SampledVideo => ({ tag: "video", index: 0, key: "clip", sound: true, times: "speech", speechFromMs: 400, speechToMs: 4400, frames: refs, stop: "done", dropped: 0, ...over });

interface PageSpec {
  speech?: SpeechElement[];
  facts?: MediaElementFacts[] | null;
  videos?: SampledVideo[] | null;
  /** Hold frames in memory for the videos (default true). */
  held?: boolean;
  view?: A11ySnapshot;
  lang?: string | null;
  transcript?: string | null;
}

const VIEW = fakeSnapshot([{ key: "clip", role: "video", name: "" }, { key: "intro", role: "StaticText", name: "Our latest news, in a short clip." }]);

/** A page: view facts, then a speech-check step, then a media-frames step, all of one view. */
function page({ speech = [spoke()], facts = [media()], videos = [sampled()], held = true, view = VIEW, lang = "en", transcript = TRANSCRIPT }: PageSpec = {}): Observation[] {
  const observations: Observation[] = [];
  if (facts !== null) {
    const viewFacts = fakeObservation({ scenario: "initial-state", after: view });
    viewFacts.browser.facts = { page: { title: "T", hasTitleElement: true, lang, xmlLang: null, media: [], skipLinks: [], linkCount: 0 }, media: { elements: facts, elementsNotRead: 0 } };
    observations.push(viewFacts);
  }
  for (const element of speech) if (transcript !== null) holdTranscript(element, transcript);
  observations.push(fakeObservation({ scenario: "initial-state", after: view, probes: [{ kind: "speech", elements: speech, evidence: SPEECH_EVIDENCE }] }));
  if (videos !== null) {
    if (held) for (const video of videos) holdMediaFrames(video, FRAMES);
    observations.push(fakeObservation({ scenario: "initial-state", after: view, probes: [{ kind: "media-frames", elements: videos, evidence: FRAMES_EVIDENCE }] }));
  }
  return observations;
}

const { captions, shown } = MEDIA_FRAMES_QUESTION_IDS;
const answer = (captionsVerdict: string, shownVerdict = "meets") => ({ answers: [{ id: captions, verdict: captionsVerdict, reason: "captions reason" }, { id: shown, verdict: shownVerdict, reason: "shown reason" }] });

/** A run context over a recording port with a fake provider that gives `answers` in turn. */
function model(...answers: unknown[]): { context: RunContext; provider: ReturnType<typeof fakeProvider> } {
  const provider = fakeProvider(answers);
  const port = createModelPort({ mode: "record", limits: LIMITS, provider, cassettes: new CassetteStore(mkdtempSync(join(tmpdir(), "vedilo-media-verdicts-"))) });
  return { context: { model: () => port }, provider };
}
const replayMiss = (): RunContext => {
  const port: ModelPort = createModelPort({ mode: "replay", limits: LIMITS, cassettes: new CassetteStore(mkdtempSync(join(tmpdir(), "vedilo-media-verdicts-miss-"))) });
  return { model: () => port };
};

describe("the checks' place", () => {
  it("are the speech halves of the v2 rules, not in CHECKS alone, and the flagged ones give what their base check gives", () => {
    expect(MEDIA_VERDICT_CHECKS).toEqual([speechTranscript, speechCaptions, descriptionOrAlternativeSeen, audioDescriptionSeen]);
    for (const check of [speechTranscript, speechCaptions]) expect(CHECKS).not.toContain(check);
    for (const check of [descriptionOrAlternativeSeen, audioDescriptionSeen]) expect(CHECKS).toContain(check);
    for (const check of [speechTranscript, speechCaptions]) expect(check.emits).not.toContain("pass");
    expect(descriptionOrAlternativeSeen.emits).toEqual(descriptionOrAlternative.emits);
    expect(audioDescriptionSeen.emits).toEqual(audioDescription.emits);
    expect([speechTranscript, speechCaptions, descriptionOrAlternativeSeen, audioDescriptionSeen].map((check) => `${check.ruleId}@${check.ruleVersion}`)).toEqual([
      "rule.media.alternative-present@2", "rule.media.captions-present@2", "rule.media.description-or-alternative@2", "rule.media.audio-description@2",
    ]);
    expect([speechCaptions.verdictsFromRule, speechTranscript.verdictsFromRule]).toEqual([true, true]);
    // The model can change 1.2.2's verdict, so the benchmark scores it as model-judged; it only flags 1.2.3 and 1.2.5.
    expect([speechCaptions.modelFlagsOnly, captionsPresentV2.modelFlagsOnly]).toEqual([undefined, undefined]);
    expect(MEDIA_FRAMES_RULE).toEqual({ ruleId: speechCaptions.ruleId, ruleVersion: speechCaptions.ruleVersion });
  });
});

describe("1.2.2: speech, no track and no captions in the picture", () => {
  it("is confirmed when the rule defines it, for the part played, with the seconds, the frames and the model's assumptions", () => {
    const { context, provider } = model(answer("does_not_meet"));
    const [result, ...rest] = speechCaptions.run(page(), CAPTIONS_CONFIRMED, context);
    expect(rest).toEqual([]);
    expect(provider.prompts).toHaveLength(1);
    expect(provider.images[0]).toHaveLength(FRAMES.length);
    expect(result).toMatchObject({ ruleId: "rule.media.captions-present", ruleVersion: 2, criteria: ["1.2.2"], verdict: "confirmed_failure", strength: "browser_interaction", element: { key: "clip" } });
    expect(result!.observed).toBe(
      "for the part played, 0.0 s to 4.8 s of its audio, the page's 1st video element holds speech (9 word(s) from 0.4 s to 4.4 s), has no caption or subtitle track and nothing near it that may turn captions on, the page's text holds no passage of that speech, and the model sees no captions burned into its picture in 6 frame(s) sampled over that speech (at 0.4, 1.2, 2, 2.8, 3.6, 4.4 s)",
    );
    expect(result!.evidence).toEqual([...SPEECH_EVIDENCE, ...FRAMES_EVIDENCE]);
    expect(result!.assumptions).toContainEqual(expect.stringMatching(/^cassette [0-9a-f]{64}$/));
    expect(result!.assumptions).toContainEqual(expect.stringContaining("captions that the page draws over the video"));
    expect(JSON.stringify(result)).not.toContain("quarterly");
  });

  it("is suspected when the rule defines only that", () => {
    const { context } = model(answer("does_not_meet"));
    expect(speechCaptions.run(page(), CAPTIONS_SUSPECTED, context).map((result) => result.verdict)).toEqual(["suspected_failure"]);
  });

  it("counts the Play button that started it as no alternative, and any other control near it as one", () => {
    const play = { key: "play", role: "button", kind: "button" } as unknown as MediaElementFacts["nearby"][number];
    const cc = { key: "cc", role: "button", kind: "button" } as unknown as MediaElementFacts["nearby"][number];
    const started = spoke({ control: { key: "play", kind: "play-button" } });
    expect(speechCaptions.run(page({ speech: [started], facts: [media({ nearby: [play] })] }), CAPTIONS_CONFIRMED, model(answer("does_not_meet")).context).map((result) => result.verdict)).toEqual(["confirmed_failure"]);
    const [near] = speechCaptions.run(page({ speech: [spoke({ control: { key: "play", kind: "play-button" } })], facts: [media({ nearby: [play, cc] })] }), CAPTIONS_CONFIRMED, model(answer("does_not_meet")).context);
    expect(near).toMatchObject({ verdict: "inconclusive", observed: expect.stringContaining("1 link(s) or button(s) in its page other than the control that started it") });
  });

  it("never gives a confirmed result for captions in the picture, a track, a nearby alternative, a partial play, a replay miss or frames that may miss the speech", () => {
    const cases: [string, Observation[], RunContext][] = [
      ["captions in the picture", page(), model(answer("meets")).context],
      ["the model can't tell", page(), model(answer("cannot_tell")).context],
      ["an answer that breaks the schema", page(), model({ answers: [] }).context],
      ["a replay miss", page(), replayMiss()],
      ["an empty captions track", page({ facts: [media({ tracks: [{ kind: "captions", empty: true } as MediaElementFacts["tracks"][number]] })] }), model(answer("does_not_meet")).context],
      ["an aria-describedby target", page({ facts: [media({ describedBy: [{ role: "paragraph" } as MediaElementFacts["describedBy"][number]] })] }), model(answer("does_not_meet")).context],
      ["links past the facts' limit", page({ facts: [media({ nearbyNotRead: 2 })] }), model(answer("does_not_meet")).context],
      ["hidden from assistive technology", page({ facts: [media({ hidden: true })] }), model(answer("does_not_meet")).context],
      ["a partial play", page({ speech: [spoke({ partial: true, transcribedMs: 60_000, durationMs: 90_000 })] }), model(answer("does_not_meet")).context],
      ["frames at fixed intervals", page({ videos: [sampled({ times: "interval" })] }), model(answer("does_not_meet")).context],
      ["a sampler that stopped", page({ videos: [sampled({ stop: "timeout" })] }), model(answer("does_not_meet")).context],
      ["a frame over the size cap", page({ videos: [sampled({ dropped: 1 })] }), model(answer("does_not_meet")).context],
      ["no frame sampled", page({ videos: [sampled({ frames: [], stop: "cross_origin" })] }), model(answer("does_not_meet")).context],
      ["frames not in memory", page({ held: false }), model(answer("does_not_meet")).context],
      ["a transcript not in memory", page({ transcript: null }), model(answer("does_not_meet")).context],
      ["no media-frames step", page({ videos: null }), model(answer("does_not_meet")).context],
      ["no media facts", page({ facts: null }), model(answer("does_not_meet")).context],
      ["a picture not known", page({ facts: [media({ hasVideo: "unknown" })] }), model(answer("does_not_meet")).context],
    ];
    for (const [label, observations, context] of cases) {
      const verdicts = speechCaptions.run(observations, CAPTIONS_CONFIRMED, context).map((result) => result.verdict);
      expect({ label, verdicts }).toEqual({ label, verdicts: ["inconclusive"] });
    }
  });

  it("says nothing when captions are there, no speech was found, it wasn't tested or it has no picture", () => {
    const cases: [string, Observation[]][] = [
      ["a captions track", page({ facts: [media({ tracks: [{ kind: "captions", empty: false } as MediaElementFacts["tracks"][number]] })] })],
      ["a subtitles track", page({ facts: [media({ tracks: [{ kind: "subtitles", empty: false } as MediaElementFacts["tracks"][number]] })] })],
      ["no speech", page({ speech: [spoke({ speech: "none", words: undefined, firstWordMs: undefined, lastWordMs: undefined })] })],
      ["not tested", page({ speech: [{ tag: "video", index: 0, key: "clip", playedMs: 0, durationMs: null, notTested: "no-recorded-transcript" }] })],
      ["audio only", page({ facts: [media({ hasVideo: false })] })],
    ];
    for (const [label, observations] of cases) {
      const { context, provider } = model(answer("does_not_meet"));
      expect({ label, results: speechCaptions.run(observations, CAPTIONS_CONFIRMED, context) }).toEqual({ label, results: [] });
      expect({ label, calls: provider.prompts.length }).toEqual({ label, calls: 0 });
    }
  });

  it("asks nothing when it can't use the answer", () => {
    for (const observations of [page({ videos: [sampled({ times: "interval" })] }), page({ held: false }), page({ speech: [spoke({ partial: true })] })]) {
      const { context, provider } = model(answer("does_not_meet"));
      speechCaptions.run(observations, CAPTIONS_CONFIRMED, context);
      expect(provider.prompts).toEqual([]);
    }
  });
});

describe("1.2.2: a video that may be a media alternative for text", () => {
  // fx-86's speech, and a sign-up page around it that quotes one phrase of it.
  const SPOKEN = "Welcome to the planner. Create your account to share calendars with your team.";
  const SIGN_UP = [
    { key: "h1", role: "heading", name: "Create your account" },
    { key: "lead", role: "StaticText", name: "Start planning with your team in minutes." },
    { key: "name", role: "textbox", name: "Full name" },
    { key: "email", role: "textbox", name: "Work email" },
    { key: "submit", role: "button", name: "Create account" },
  ];
  const LONG = Array.from({ length: 15 }, (_, index) => `Step ${index + 1} of the tour shows how the team board keeps every shared calendar in one place.`).join(" ");
  const longWords = LONG.split(" ");
  // One word in ten of the long speech changed, as a speech model mishears them.
  const misheard = longWords.map((word, index) => (index % 10 === 5 ? "uh" : word)).join(" ");
  const around = (...nodes: { key: string; role: string; name: string }[]) => fakeSnapshot([...SIGN_UP, { key: "clip", role: "video", name: "" }, ...nodes]);
  const before = (...nodes: { key: string; role: string; name: string }[]) => fakeSnapshot([...nodes, { key: "clip", role: "video", name: "" }, ...SIGN_UP]);
  const verdictFor = (view: A11ySnapshot, transcript: string) => speechCaptions.run(page({ view, transcript }), CAPTIONS_CONFIRMED, model(answer("does_not_meet")).context).map((result) => result.verdict);

  it("is inconclusive when a passage of the page's text holds the speech, wherever it is and however it is labelled, and stays confirmed when the page quotes only words or a phrase of it", () => {
    const cases: [string, A11ySnapshot, string, string][] = [
      ["fx-86: the heading quotes one phrase", around(), SPOKEN, "confirmed_failure"],
      ["only one short phrase quoted elsewhere", around({ key: "tip", role: "StaticText", name: "Share calendars with your team from the board." }), SPOKEN, "confirmed_failure"],
      ["every word on the page, but scattered", around({ key: "a", role: "StaticText", name: "Welcome. Your team planner." }, { key: "b", role: "StaticText", name: "To share the calendars, create an account with us." }), SPOKEN, "confirmed_failure"],
      ["half of a long speech on the page", around({ key: "half", role: "StaticText", name: longWords.slice(0, Math.floor(longWords.length / 2)).join(" ") }), LONG, "confirmed_failure"],
      ["the paragraph before the video", before({ key: "alt", role: "StaticText", name: SPOKEN }), SPOKEN, "inconclusive"],
      ["the paragraph after the video", around({ key: "alt", role: "StaticText", name: SPOKEN }), SPOKEN, "inconclusive"],
      ["elsewhere, in the footer", fakeSnapshot([{ key: "clip", role: "video", name: "" }, ...SIGN_UP, { key: "foot", role: "contentinfo", name: "" }, { key: "alt", role: "StaticText", name: `About us. ${SPOKEN}` }]), SPOKEN, "inconclusive"],
      ["labelled by a figcaption", around({ key: "alt", role: "StaticText", name: SPOKEN }, { key: "cap", role: "figcaption", name: "The text above as a video, for people who prefer to listen." }), SPOKEN, "inconclusive"],
      ["under a heading", before({ key: "h2", role: "heading", name: "About the planner" }, { key: "alt", role: "StaticText", name: SPOKEN }), SPOKEN, "inconclusive"],
      ["split over two nodes, with a link inside", around({ key: "a", role: "StaticText", name: "Welcome to the planner." }, { key: "b", role: "link", name: "Create your account" }, { key: "c", role: "StaticText", name: "to share calendars with your team." }), SPOKEN, "inconclusive"],
      ["two words misheard of 13", around({ key: "alt", role: "StaticText", name: "Welcome to the planner. Create an account to share calendar with your team." }), SPOKEN, "inconclusive"],
      ["a number written as a word and different punctuation", around({ key: "alt", role: "StaticText", name: "Welcome to the planner! Create your account — to share calendars with your team" }), SPOKEN, "inconclusive"],
      ["a long speech, one word in ten misheard", around({ key: "alt", role: "StaticText", name: LONG }), misheard, "inconclusive"],
    ];
    for (const [label, view, transcript, expected] of cases) expect({ label, verdicts: verdictFor(view, transcript) }).toEqual({ label, verdicts: [expected] });
  });

  it("says why, asks the model nothing, and drops the media facts' suspected 1.2.2 as captions seen in the picture do", () => {
    const { context, provider } = model(answer("does_not_meet"));
    const [result] = speechCaptions.run(page({ view: around({ key: "alt", role: "StaticText", name: SPOKEN }), transcript: SPOKEN }), CAPTIONS_CONFIRMED, context);
    expect(result).toMatchObject({ verdict: "inconclusive", observed: expect.stringContaining("the page's text holds its speech, so it may be a media alternative for that text") });
    expect(result!.observed).not.toContain("calendars");
    expect(provider.prompts).toEqual([]);
    const judged = judge({ runId: "run_test", observations: page({ view: around({ key: "alt", role: "StaticText", name: SPOKEN }), transcript: SPOKEN }), checks: CHECKS, rules: kbRules, severity, model: model(answer("does_not_meet")).context.model() });
    expect(judged.findings.filter((finding) => finding.rule.id === "rule.media.captions-present").map((finding) => finding.verdict)).toEqual(["inconclusive"]);
  });
});

describe("1.2.1: audio-only media with speech", () => {
  const AUDIO_SPEECH = spoke({ tag: "audio", key: "player", control: { key: "player", kind: "own-controls" } });
  const AUDIO = media({ tag: "audio", key: "player", hasVideo: false });
  const audioPage = (over: PageSpec = {}) => page({ speech: [{ ...AUDIO_SPEECH }], facts: [AUDIO], videos: null, ...over });
  const view = (...nodes: Parameters<typeof fakeSnapshot>[0]) => fakeSnapshot([{ key: "player", role: "audio", name: "" }, ...nodes]);

  it("is confirmed when the rule defines it and nothing on the page may be its transcript, and suspected when the rule defines only that", () => {
    const [result, ...rest] = speechTranscript.run(audioPage(), TRANSCRIPT_CONFIRMED);
    expect(rest).toEqual([]);
    expect(result).toMatchObject({ ruleId: "rule.media.alternative-present", ruleVersion: 2, criteria: ["1.2.1"], verdict: "confirmed_failure", element: { key: "player" }, evidence: SPEECH_EVIDENCE });
    expect(result!.observed).toContain("no transcript or text alternative is on the page");
    expect(JSON.stringify(result)).not.toContain("quarterly");
    expect(speechTranscript.run(audioPage(), TRANSCRIPT_SUSPECTED).map((found) => found.verdict)).toEqual(["suspected_failure"]);
  });

  it("is inconclusive for any candidate, near it or anywhere in the view, and when it can't look", () => {
    const cases: [string, Observation[]][] = [
      ["a link near it", audioPage({ facts: [{ ...AUDIO, nearby: [{ key: "more" } as MediaElementFacts["nearby"][number]] }] })],
      ["an aria-details target", audioPage({ facts: [{ ...AUDIO, details: [{ role: "region" } as MediaElementFacts["details"][number]] }] })],
      ["a text track", audioPage({ facts: [{ ...AUDIO, tracks: [{ kind: "metadata", empty: false } as MediaElementFacts["tracks"][number]] }] })],
      ["a transcript link elsewhere on the page", audioPage({ view: view({ key: "far", role: "link", name: "Read the transcript" }) })],
      ["a heading that names the text version", audioPage({ view: view({ key: "h", role: "heading", name: "Text version" }) })],
      ["the speech's words in the page's text", audioPage({ view: view({ key: "p", role: "StaticText", name: "Welcome to the quarterly update, everyone." }) })],
      ["a collapsed disclosure anywhere, whatever its label", audioPage({ view: view({ key: "sum", role: "DisclosureTriangle", name: "Read it", states: { expanded: false } }) })],
      ["a button with aria-expanded=false anywhere", audioPage({ view: view({ key: "more", role: "button", name: "More", states: { focusable: true, expanded: false } }) })],
      ["a tab list anywhere", audioPage({ view: view({ key: "t1", role: "tab", name: "Listen" }, { key: "t2", role: "tab", name: "Words" }) })],
      ["a page not marked as English", audioPage({ lang: "fr" })],
      ["a page with no language", audioPage({ lang: null })],
      ["a transcript not in memory", audioPage({ transcript: null })],
      ["hidden from assistive technology", audioPage({ facts: [{ ...AUDIO, hidden: true }] })],
      ["no media facts", audioPage({ facts: null })],
    ];
    for (const [label, observations] of cases) {
      const verdicts = speechTranscript.run(observations, TRANSCRIPT_CONFIRMED).map((found) => found.verdict);
      expect({ label, verdicts }).toEqual({ label, verdicts: ["inconclusive"] });
    }
  });

  it("looks for three words of the speech in a row, not for common words alone", () => {
    const unrelated = audioPage({ view: view({ key: "p", role: "StaticText", name: "From the team: the update is out." }) });
    expect(speechTranscript.run(unrelated, TRANSCRIPT_CONFIRMED).map((found) => found.verdict)).toEqual(["confirmed_failure"]);
    const across = audioPage({ view: view({ key: "a", role: "StaticText", name: "the planning" }, { key: "b", role: "StaticText", name: "team" }) });
    expect(speechTranscript.run(across, TRANSCRIPT_CONFIRMED).map((found) => found.verdict)).toEqual(["inconclusive"]);
  });

  it("counts an open disclosure, an expanded control or a lone tab as hiding nothing", () => {
    const cases: [string, Observation[]][] = [
      ["an open disclosure", audioPage({ view: view({ key: "sum", role: "DisclosureTriangle", name: "Notes", states: { expanded: true } }) })],
      ["an expanded button", audioPage({ view: view({ key: "menu", role: "button", name: "Menu", states: { expanded: true } }) })],
      ["one tab", audioPage({ view: view({ key: "t1", role: "tab", name: "Listen" }) })],
    ];
    for (const [label, observations] of cases) {
      const verdicts = speechTranscript.run(observations, TRANSCRIPT_CONFIRMED).map((found) => found.verdict);
      expect({ label, verdicts }).toEqual({ label, verdicts: ["confirmed_failure"] });
    }
  });

  it("leaves a video with a picture to 1.2.2, and says nothing without speech", () => {
    expect(speechTranscript.run(page(), TRANSCRIPT_CONFIRMED)).toEqual([]);
    expect(speechTranscript.run(audioPage({ speech: [{ ...AUDIO_SPEECH, speech: "none" }] }), TRANSCRIPT_CONFIRMED)).toEqual([]);
    // A video element with no picture is audio-only.
    const noPicture = page({ facts: [media({ hasVideo: false })], videos: null });
    expect(speechTranscript.run(noPicture, TRANSCRIPT_CONFIRMED).map((found) => found.verdict)).toEqual(["confirmed_failure"]);
  });
});

describe("1.2.3 and 1.2.5: the shown-never-said flag", () => {
  const cases: [string, Check, Check, Rule][] = [
    ["1.2.3 and 1.2.5", descriptionOrAlternativeSeen, MEDIA_FACTS_V2.descriptionOrAlternative, DESCRIPTION],
    ["1.2.5", audioDescriptionSeen, MEDIA_FACTS_V2.audioDescription, AUDIO_DESCRIPTION],
  ];
  // audio-description judges only an element with a candidate; a describedby target is text, not a description.
  const factsFor = (check: Check) => (check === audioDescriptionSeen ? [media({ describedBy: [{ role: "paragraph" } as MediaElementFacts["describedBy"][number]] })] : [media()]);

  it("adds the flag to the suspected finding's assumptions and evidence, and keeps its verdict", () => {
    for (const [label, seen, base, rule] of cases) {
      const observations = page({ facts: factsFor(seen) });
      const plain = base.run(observations, rule);
      expect({ label, verdicts: plain.map((found) => found.verdict) }).toEqual({ label, verdicts: ["suspected_failure"] });
      expect({ label, flagsOnly: seen.modelFlagsOnly }).toEqual({ label, flagsOnly: true });
      const [flagged] = seen.run(observations, rule, model(answer("does_not_meet", "does_not_meet")).context);
      expect(flagged!.verdict).toBe("suspected_failure");
      expect(flagged!.observed).toBe(plain[0]!.observed);
      expect(flagged!.assumptions).toEqual(expect.arrayContaining([...plain[0]!.assumptions, expect.stringContaining("only the picture gives")]));
      expect(flagged!.evidence).toEqual([...plain[0]!.evidence, ...FRAMES_EVIDENCE]);
    }
  });

  it("changes nothing when the model sees nothing of the kind, can't tell or isn't asked", () => {
    for (const [, seen, base, rule] of cases) {
      const observations = page({ facts: factsFor(seen) });
      const plain = base.run(observations, rule);
      expect(seen.run(observations, rule, model(answer("does_not_meet", "meets")).context)).toEqual(plain);
      expect(seen.run(observations, rule, model(answer("does_not_meet", "cannot_tell")).context)).toEqual(plain);
      expect(seen.run(observations, rule, replayMiss())).toEqual(plain);
      const notHeld = page({ facts: factsFor(seen), held: false });
      const { context, provider } = model();
      expect(seen.run(notHeld, rule, context)).toEqual(base.run(notHeld, rule));
      expect(provider.prompts).toEqual([]);
    }
  });

  it("asks once per element, however many checks read the answer", () => {
    const observations = page();
    const { context, provider } = model(answer("does_not_meet", "does_not_meet"));
    speechCaptions.run(observations, CAPTIONS_CONFIRMED, context);
    descriptionOrAlternativeSeen.run(observations, DESCRIPTION, context);
    audioDescriptionSeen.run(observations, AUDIO_DESCRIPTION, context);
    expect(provider.prompts).toHaveLength(1);
  });
});

describe("judge and a check that takes its verdicts from the rule", () => {
  const lookup = (rule: Rule): RuleLookup => ({ get: (id, version) => (id === rule.id && version === rule.version ? rule : undefined), has: (id) => id === rule.id });
  const judgeWith = (check: Check, rule: Rule) => judge({ runId: "run_test", observations: page(), checks: [check], rules: lookup(rule), severity: { severityFor: () => "serious" } as never, model: model(answer("does_not_meet")).context.model() });

  it("lets it run under a rule that defines only suspected, and gives suspected", () => {
    expect(judgeWith(speechCaptions, CAPTIONS_SUSPECTED).findings.map((finding) => finding.verdict)).toEqual(["suspected_failure"]);
  });

  it("refuses a result whose failure verdict the rule doesn't define", () => {
    const rogue: Check = { ...speechCaptions, run: (observations, rule, context) => speechCaptions.run(observations, CAPTIONS_CONFIRMED, context).map((found) => ({ ...found, ruleId: rule.id })) };
    expect(() => judgeWith(rogue, CAPTIONS_SUSPECTED)).toThrow(/confirmed_failure, which the rule doesn't define/);
  });

  it("refuses such a check under a rule that defines none of its failure verdicts", () => {
    const none: Rule = { ...CAPTIONS_SUSPECTED, requiredEvidence: { pass: ["x"] } };
    expect(() => judgeWith(speechCaptions, none)).toThrow(/defines none of/);
  });
});

describe("the size of a task", () => {
  it("sends the largest frames a probe keeps in one call per element, and 40 such calls with their answers stay under agentd's 16 MiB", () => {
    const largest = Array.from({ length: MEDIA_FRAME_LIMITS.maxFramesPerCall }, (_, index) => ({ ...noiseJpegFrame(`f${index + 1}`, index * 0.5, MEDIA_FRAME_LIMITS.maxFrameBytes, index + 7), width: 512, height: 288 }) as MediaFrame);
    const video = sampled({ frames: largest.map((frame) => ({ id: frame.id, timeSec: frame.timeSec, mediaType: "image/jpeg", bytes: MEDIA_FRAME_LIMITS.maxFrameBytes, sha256: "0".repeat(64) })) });
    const observations = page({ videos: [video], held: false });
    holdMediaFrames(video, largest);
    const requests: ModelRequest[] = [];
    const cassettes = new CassetteStore(mkdtempSync(join(tmpdir(), "vedilo-media-verdicts-size-")));
    const longest = { answers: [captions, shown].map((id) => ({ id, verdict: "does_not_meet", reason: "r".repeat(400) })) };
    const inner = createModelPort({ mode: "record", limits: LIMITS, provider: fakeProvider([longest]), cassettes });
    const port: ModelPort = { ...inner, ask: (request) => (requests.push(request), inner.ask(request)) };
    for (const check of MEDIA_VERDICT_CHECKS) check.run(observations, check === speechCaptions ? CAPTIONS_CONFIRMED : check === speechTranscript ? TRANSCRIPT_CONFIRMED : check === audioDescriptionSeen ? AUDIO_DESCRIPTION : DESCRIPTION, { model: () => port });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.frames).toHaveLength(MEDIA_FRAME_LIMITS.maxFramesPerCall);
    // Only the tag, the sound and the frame count go with the pictures: no page text.
    expect(requests[0]!.input).toEqual({ media: { tag: "video", sound: true, frames: MEDIA_FRAME_LIMITS.maxFramesPerCall } });
    const logBytes = Buffer.byteLength(`${requestLogLine(requests[0]!)}\n`);
    const answerBytes = readdirSync(cassettes.dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).reduce((sum, entry) => sum + readFileSync(join(entry.parentPath, entry.name)).length, 0);
    expect(answerBytes).toBeGreaterThan(0);
    expect(40 * (logBytes + answerBytes)).toBeLessThan(16 * 1024 * 1024);
    // A view asks at most one call per sampled element.
    expect(MAX_FRAME_ELEMENTS).toBe(3);
  });
});

describe("the v2 rules in CHECKS, with the kb rules (decision #286)", () => {
  const v2 = (id: string) => kbRules.get(id, 2)!;
  const judgeAll = (observations: Observation[], context: RunContext) => judge({ runId: "run_test", observations, checks: CHECKS, rules: kbRules, severity, model: context.model() });
  const media12 = (judgment: ReturnType<typeof judgeAll>) => judgment.findings.filter((finding) => finding.wcag.some((criterion) => criterion.startsWith("1.2.")));
  const verdicts = (judgment: ReturnType<typeof judgeAll>) => media12(judgment).map((finding) => `${finding.rule.id}@${finding.rule.version} ${finding.wcag.join("+")} ${finding.verdict}`).sort();

  it("registers the v2 checks and 1.2.4's v1, each against its kb rule, and not speech-text yet (it comes with fx-86)", () => {
    const registered = CHECKS.filter((check) => check.ruleId.startsWith("rule.media.") && check.ruleId !== "rule.media.audio-control").map((check) => `${check.ruleId}@${check.ruleVersion}`);
    expect(registered).toEqual([
      "rule.media.alternative-present@2", "rule.media.captions-present@2", "rule.media.description-or-alternative@2", "rule.media.audio-description@2", "rule.media.live-captions@1",
    ]);
    expect(CHECKS).toEqual(expect.arrayContaining([alternativePresentV2, captionsPresentV2, descriptionOrAlternativeSeen, audioDescriptionSeen]));
    expect(CHECKS).not.toContain(speechText);
    expect(Object.keys(v2("rule.media.captions-present").requiredEvidence)).toEqual(["confirmed_failure", "suspected_failure", "pass"]);
    expect(Object.keys(v2("rule.media.alternative-present").requiredEvidence)).toEqual(["confirmed_failure", "suspected_failure", "pass"]);
    for (const id of ["rule.media.description-or-alternative", "rule.media.audio-description"]) expect(v2(id).requiredEvidence.confirmed_failure).toBeUndefined();
    expect(kbRules.latest("rule.media.speech-text")).toBeUndefined();
    expect(kbRules.latest("rule.media.live-captions")!.version).toBe(1);
  });

  it("gives one confirmed 1.2.2 finding for the video, where the media facts alone gave suspected, and keeps 1.2.3 and 1.2.5 suspected", () => {
    const judged = judgeAll(page(), model(answer("does_not_meet")).context);
    expect(verdicts(judged)).toEqual(["rule.media.captions-present@2 1.2.2 confirmed_failure", "rule.media.description-or-alternative@2 1.2.3+1.2.5 suspected_failure"]);
    const [captionsFinding] = media12(judged);
    expect(captionsFinding!.observed).toMatch(/^for the part played/);
  });

  it("drops the media facts' suspected 1.2.2 when the model sees captions in the picture, and keeps it for a partial play or frames not in memory", () => {
    expect(verdicts(judgeAll(page(), model(answer("meets")).context))).toEqual(["rule.media.captions-present@2 1.2.2 inconclusive", "rule.media.description-or-alternative@2 1.2.3+1.2.5 suspected_failure"]);
    const captions = (judged: ReturnType<typeof judgeAll>) => judged.findings.filter((finding) => finding.rule.id === "rule.media.captions-present").map((finding) => finding.verdict);
    expect(captions(judgeAll(page(), model(answer("meets")).context))).toEqual(["inconclusive"]);
    expect(captions(judgeAll(page({ speech: [spoke({ partial: true })] }), model(answer("does_not_meet")).context))).toEqual(["suspected_failure"]);
    expect(captions(judgeAll(page({ held: false }), model().context))).toEqual(["suspected_failure"]);
    expect(captions(judgeAll(page(), replayMiss()))).toEqual(["suspected_failure"]);
  });

  it("confirms 1.2.1 for audio with speech and no transcript, and drops the media facts' suspected 1.2.1 when the page's text holds the speech's words", () => {
    const audioSpeech = spoke({ tag: "audio", key: "player", control: { key: "player", kind: "own-controls" } });
    const audioFacts = media({ tag: "audio", key: "player", hasVideo: false });
    const view = (...nodes: Parameters<typeof fakeSnapshot>[0]) => fakeSnapshot([{ key: "player", role: "audio", name: "" }, ...nodes]);
    const alone = page({ speech: [audioSpeech], facts: [audioFacts], videos: null, view: view() });
    expect(verdicts(judgeAll(alone, model().context))).toEqual(["rule.media.alternative-present@2 1.2.1 confirmed_failure"]);
    const words = page({ speech: [{ ...audioSpeech }], facts: [audioFacts], videos: null, view: view({ key: "p", role: "StaticText", name: "Welcome to the quarterly update, in words." }) });
    expect(judgeAll(words, model().context).findings.filter((finding) => finding.wcag.includes("1.2.1")).map((finding) => finding.verdict)).toEqual(["inconclusive"]);
  });

  it("never reads pass on 1.2.1 to 1.2.5: a captioned, described video and its speech read not_tested", () => {
    const tracks = [{ kind: "captions", empty: false }, { kind: "descriptions", empty: false }] as MediaElementFacts["tracks"];
    const judged = judgeAll(page({ facts: [media({ tracks })] }), model(answer("does_not_meet")).context);
    expect(media12(judged)).toEqual([]);
    const media12Coverage = judged.coverage.filter((entry) => entry.wcag.startsWith("1.2."));
    expect(media12Coverage.length).toBeGreaterThan(0);
    expect(media12Coverage.filter((entry) => entry.outcome === "pass")).toEqual([]);
  });

  it("says nothing from speech-text for an element the v2 rules judge, and names a speech test that couldn't run", () => {
    const rule = { ...CAPTIONS_SUSPECTED, id: "rule.media.speech-text", version: 1, wcag: ["1.2.1", "1.2.2"] };
    expect(speechText.run(page(), rule)).toEqual([]);
    const blocked = speechText.run(page({ speech: [{ tag: "video", index: 0, key: "clip", playedMs: 0, durationMs: null, notTested: "no-control" }] }), rule);
    expect(blocked.map((found) => [found.verdict, found.criteria])).toEqual([["inconclusive", ["1.2.2"]]]);
  });
});
