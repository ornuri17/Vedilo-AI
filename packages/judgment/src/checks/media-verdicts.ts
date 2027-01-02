// The 1.2.x checks that combine the speech and frame answers (decision #285), over the speech-check
// probe (#275), the media-frames probe and its model questions (#272) and the media facts (#172).
// Their rules are version 2 of the #179 rules (decision #286), and CHECKS holds them as MEDIA_V2_CHECKS:
// each is the media facts' judging of v1 (media.ts) together with the speech half below.
//
// - 1.2.2 (speechCaptions): a video whose audio holds speech, with no caption or subtitle track,
//   nothing near it that may turn captions on, no passage of the view's text that holds its speech
//   (it may be a media alternative for that text, which 1.2.2 exempts), and frames sampled over that
//   speech in which the model sees no burned-in captions, fails for the part played. Any other case
//   is inconclusive or nothing.
// - 1.2.1 (speechTranscript): audio-only media whose audio holds speech fails only when nothing on
//   the page may be its transcript or text alternative: nothing near it, no ARIA reference or text
//   track, no node of the view that mentions a transcript, no control of the view that hides content
//   until used (collapsed, or a tab list), and no three words of its speech in a row
//   in the view's text. Any candidate is inconclusive.
// - 1.2.3 and 1.2.5 (descriptionOrAlternativeSeen, audioDescriptionSeen): the media checks of #179 as
//   they are, with the model's "shown, never said" flag added to a suspected finding's assumptions and
//   evidence. The verdict never changes.
// - 1.2.4 is unchanged: live media can't be played again, so it isn't sampled.
//
// The failure verdict is the strongest one the rule defines, confirmed or suspected, so the caps are
// the rule files' (verdictsFromRule); judge refuses any other. The speech halves never give a pass.
//
// In a v2 check the fold keeps the stronger of the two halves' verdicts on an element, with one
// exception: evidence that contradicts the media facts' suspicion (the model sees captions burned into
// the picture; the page's text holds the speech's words) drops the facts' suspected failure of that
// element, so it reads inconclusive. Other speech inconclusives (a partial play, frames missing) leave
// the facts' suspected failure standing, since its evidence still holds.
//
// The frames reach the model from memory only: capture holds them by the stored record of the
// element (heldMediaFrames). A result read back from a file has none, so its question is never asked
// and the check is inconclusive. One question per element per model port, however many checks ask.

import { heldMediaFrames, heldTranscript } from "@vedilo/capture";
import { ruleDefinesVerdict, type A11yNode, type A11ySnapshot, type EvidenceRef, type MediaElementFacts, type Observation, type Rule, type SampledVideo, type SpeechElement } from "@vedilo/shared";
import { probesOf } from "../judge.ts";
import type { ModelPort } from "../model/types.ts";
import type { Check, CheckResult, RunContext } from "../types.ts";
import { askMediaFrames, type MediaFramesOutcome, type MediaFramesRule } from "./media-frames.ts";
import { liveCaptions, MEDIA_FACTS_V2 } from "./media.ts";
import { mediaFor, nameOf, seconds } from "./speech.ts";
import { factsPagesOf, result } from "./util.ts";

/**
 * The rule every frame question is keyed and stored under (its cassette folder): the 1.2.2 rule,
 * whichever check asks first, so each element is asked once.
 */
export const MEDIA_FRAMES_RULE: MediaFramesRule = { ruleId: "rule.media.captions-present", ruleVersion: 2 };

/** Words in a node that may name a transcript or a text version of media (English; other pages are inconclusive). */
const TRANSCRIPT_WORDS = /\b(transcripts?|transcribed|transcription|script|text (version|alternative)|read along|lyrics|captions?|subtitles?)\b/i;
/** How many words of the speech in a row, found in the view's text, make a candidate. */
const RUN_WORDS = 3;
/**
 * The share of the speech's words that a passage of the view's text may miss, add or change and
 * still hold the speech (1.2.2's media alternative for text): the speech model mishears a word or
 * two, and writes a number or a name its own way.
 */
const PASSAGE_MISSES = 0.2;

/** overrules: the evidence contradicts the media facts' suspected failure of the element, which the v2 check drops. */
type Judged = { verdict: "failure" | "inconclusive"; observed: string; assumptions?: string[]; evidence?: EvidenceRef[]; overrules?: true } | null;

interface Speaking {
  observation: Observation;
  element: SpeechElement;
  evidence: EvidenceRef[];
}

interface Sampled {
  video: SampledVideo;
  evidence: EvidenceRef[];
}

/** One page of the run: its media facts and the observation they came from, the latest speech and frames result of each element. */
interface MediaPage {
  facts?: { observation: Observation; elements: MediaElementFacts[] };
  speech: Speaking[];
  frames: Sampled[];
}

const elementId = (element: { tag: string; index: number; key?: string }) => (element.key !== undefined ? `key:${element.key}` : `${element.tag}:${element.index}`);

function pagesOf(observations: Observation[]): Map<string, MediaPage> {
  const pages = new Map<string, MediaPage>();
  const pageOf = (url: string) => pages.get(url) ?? pages.set(url, { speech: [], frames: [] }).get(url)!;
  for (const { observation, facts } of factsPagesOf(observations, "media")) pageOf(observation.browser.after.url).facts = { observation, elements: facts.elements };
  const speech = new Map<string, Map<string, Speaking>>();
  const frames = new Map<string, Map<string, Sampled>>();
  for (const observation of observations) {
    const url = observation.browser.after.url;
    for (const probe of probesOf(observation, "speech")) for (const element of probe.elements) (speech.get(url) ?? speech.set(url, new Map()).get(url)!).set(elementId(element), { observation, element, evidence: probe.evidence });
    for (const probe of probesOf(observation, "media-frames")) for (const video of probe.elements) (frames.get(url) ?? frames.set(url, new Map()).get(url)!).set(elementId(video), { video, evidence: probe.evidence });
  }
  for (const [url, entries] of speech) pageOf(url).speech = [...entries.values()];
  for (const [url, entries] of frames) pageOf(url).frames = [...entries.values()];
  return pages;
}

function framesFor(page: MediaPage, element: { tag: string; index: number; key?: string }): Sampled | undefined {
  return page.frames.find((entry) => (element.key !== undefined && entry.video.key !== undefined ? entry.video.key === element.key : entry.video.index === element.index));
}

/** The answers asked so far, per model port, so each element is asked once in a run. */
const answered = new WeakMap<ModelPort, WeakMap<SampledVideo, MediaFramesOutcome>>();

/** The frame answers for a sampled element, or why there are none. */
function framesAnswer(video: SampledVideo, context: RunContext | undefined): MediaFramesOutcome | { none: string } {
  if (video.notSampled) return { none: `no frame was sampled: ${video.notSampled === "past-limit" ? "it is past the probe's cap on video elements" : video.notSampled === "live" ? "it is live" : "it has no source"}` };
  if (video.frames.length === 0) return { none: `no frame was sampled (the sampler stopped: ${video.stop ?? "unknown"})` };
  const frames = heldMediaFrames(video);
  if (!frames) return { none: "its frames aren't in memory (the run's result was read back, not taken in this process), so the model was not asked" };
  if (!context) return { none: "no model port was given, so the model was not asked" };
  const port = context.model();
  const seen = answered.get(port) ?? answered.set(port, new WeakMap()).get(port)!;
  const known = seen.get(video);
  if (known) return known;
  const outcome = askMediaFrames(port, MEDIA_FRAMES_RULE, { ...(video.key === undefined ? {} : { key: video.key }), tag: video.tag, hasAudio: video.sound, frames: [...frames] });
  seen.set(video, outcome);
  return outcome;
}

const at = (video: SampledVideo) => video.frames.map((frame) => String(frame.timeSec)).join(", ");

/** What near the element may lead to captions or a text alternative: its section's links and buttons, other than the control that started it, and its ARIA references. */
function nearby(media: MediaElementFacts, control: string | undefined): string[] {
  const actions = media.nearby.filter((entry) => entry.key !== undefined && entry.key !== control).length + media.nearbyNotRead;
  return [
    ...(actions > 0 ? [`${actions} link(s) or button(s) in its ${media.section === "body" ? "page" : media.section.startsWith("role=") ? `${media.section.slice(5)} section` : `<${media.section}>`} other than the control that started it`] : []),
    ...(media.describedBy.length > 0 ? ["an aria-describedby target"] : []),
    ...(media.details.length > 0 ? ["an aria-details target"] : []),
  ];
}

const heard = (element: SpeechElement) => `${element.words} word(s) from ${seconds(element.firstWordMs ?? 0)} to ${seconds(element.lastWordMs ?? 0)}`;
const DECORATIVE = "the author hides it from assistive technology, so it may be decorative";

/** 1.2.2 on one element whose audio holds speech. */
function judgeCaptions(speaking: Speaking, page: MediaPage, context: RunContext | undefined): Judged {
  const { element } = speaking;
  const name = nameOf(element, page.facts?.elements);
  const media = page.facts ? mediaFor(page.facts.elements, element) : undefined;
  const found = `${name} holds speech (${heard(element)})`;
  if (!media) return { verdict: "inconclusive", observed: `${found}; the media facts weren't read on this page, so whether it has captions is unknown` };
  if (media.tag !== "video" || media.hasVideo === false) return null; // audio-only: 1.2.1's
  if (media.hasVideo === "unknown") return { verdict: "inconclusive", observed: `${found}; whether it has a picture is unknown (its metadata hadn't loaded)` };
  const tracks = media.tracks.filter((track) => track.kind === "captions" || track.kind === "subtitles");
  if (tracks.some((track) => !track.empty)) return null; // captions are there: whether they match the speech is a later check
  if (tracks.length > 0) return { verdict: "inconclusive", observed: `${found}; its caption or subtitle track has no cues yet, and may load them later` };
  const near = nearby(media, element.control?.key);
  if (near.length > 0) return { verdict: "inconclusive", observed: `${found} and has no caption or subtitle track; ${near.join(", ")} may turn captions on or lead to a captioned version, which code can't tell` };
  if (media.hidden) return { verdict: "inconclusive", observed: `${found}; ${DECORATIVE}` };
  if (element.partial) return { verdict: "inconclusive", observed: `${found} in the first ${seconds(element.transcribedMs ?? 0)} of its audio, the part played and transcribed; the rest wasn't, and whether it is captioned is left to a person` };
  const transcript = heldTranscript(element);
  if (transcript === undefined) return { verdict: "inconclusive", observed: `${found} and has no caption or subtitle track; its transcript isn't in memory (the run's result was read back), so code couldn't tell whether the page's text holds its speech, as a video that is a media alternative for text does` };
  if (textHoldsPassage(page.facts!.observation.browser.after, transcript)) return { verdict: "inconclusive", observed: `${found} and has no caption or subtitle track; the page's text holds its speech, so it may be a media alternative for that text, which needs no captions`, overrules: true };
  const sampled = framesFor(page, element);
  if (!sampled) return { verdict: "inconclusive", observed: `${found} and has no caption or subtitle track; no frame of it was sampled, so whether captions are burned into its picture is unknown` };
  const { video } = sampled;
  if (video.times !== "speech") return { verdict: "inconclusive", observed: `${found}; its frames weren't sampled over its speech, so they may miss the captions` };
  if (video.stop !== "done" || (video.dropped ?? 0) > 0) return { verdict: "inconclusive", observed: `${found}; not every frame over its speech was sampled (${video.stop !== "done" ? `the sampler stopped: ${video.stop}` : `${video.dropped} frame(s) over the size cap`}), so the frames may miss the captions` };
  const answer = framesAnswer(video, context);
  if ("none" in answer) return { verdict: "inconclusive", observed: `${found} and has no caption or subtitle track; ${answer.none}` };
  const value = answer.captionsInPicture.value;
  if (value === "yes") return { verdict: "inconclusive", observed: `${found}; the model sees captions burned into its picture, and whether they follow the speech needs a person`, assumptions: answer.assumptions, evidence: sampled.evidence, overrules: true };
  if (value === "inconclusive") return { verdict: "inconclusive", observed: `${found} and has no caption or subtitle track; whether captions are burned into its picture is unknown: ${answer.captionsInPicture.reason}`, assumptions: answer.assumptions, evidence: sampled.evidence };
  return {
    verdict: "failure",
    observed: `for the part played, ${seconds(0)} to ${seconds(element.transcribedMs ?? 0)} of its audio, ${name} holds speech (${heard(element)}), has no caption or subtitle track and nothing near it that may turn captions on, the page's text holds no passage of that speech, and the model sees no captions burned into its picture in ${video.frames.length} frame(s) sampled over that speech (at ${at(video)} s)`,
    assumptions: [
      ...answer.assumptions,
      "the speech model's words are taken as showing that speech exists",
      "captions that the page draws over the video with its own script, outside the video's picture, aren't in the frames",
    ],
    evidence: sampled.evidence,
  };
}

/** The words of a text, lower-cased, letters and digits only. */
const wordsOf = (text: string) => text.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** The view's words in reading order: each node's name, description and text. */
const viewWords = (snapshot: A11ySnapshot) =>
  snapshot.order.flatMap((key) => {
    const node = snapshot.nodes[key]!;
    return wordsOf(`${node.name} ${node.description} ${node.text ?? ""}`);
  });

/**
 * Whether one passage of the view's text holds the transcript: the fewest word edits (a word
 * missed, added or changed) that turn the transcript into some run of the view's words is at most
 * PASSAGE_MISSES of its words. Words quoted here and there, or one phrase of it, are far more edits.
 * Approximate substring matching (Sellers), one row of the view's words at a time.
 */
export function textHoldsPassage(snapshot: A11ySnapshot, transcript: string): boolean {
  const spoken = wordsOf(transcript);
  if (spoken.length === 0) return false;
  const view = viewWords(snapshot);
  const allowed = Math.floor(spoken.length * PASSAGE_MISSES);
  // edits[j]: the fewest edits that turn the spoken words so far into a run of the view's words ending at j.
  let edits = new Array<number>(view.length + 1).fill(0);
  for (let i = 1; i <= spoken.length; i += 1) {
    const next = new Array<number>(view.length + 1);
    next[0] = i;
    for (let j = 1; j <= view.length; j += 1) next[j] = Math.min(edits[j - 1]! + (spoken[i - 1] === view[j - 1] ? 0 : 1), edits[j]! + 1, next[j - 1]! + 1);
    edits = next;
  }
  return edits.some((count) => count <= allowed);
}

/** Whether the view's text holds RUN_WORDS words in a row of the transcript (all of it when shorter). */
function textHoldsSpeech(snapshot: A11ySnapshot, transcript: string): boolean {
  const spoken = wordsOf(transcript);
  const size = Math.min(RUN_WORDS, spoken.length);
  if (size === 0) return false;
  const page = viewWords(snapshot);
  const runs = new Set<string>();
  for (let index = 0; index + size <= page.length; index += 1) runs.add(page.slice(index, index + size).join(" "));
  for (let index = 0; index + size <= spoken.length; index += 1) if (runs.has(spoken.slice(index, index + size).join(" "))) return true;
  return false;
}

/**
 * A control anywhere in the view that shows content the page holds but keeps out of the tree until
 * it is used, whatever its label says: a collapsed disclosure or any control with
 * aria-expanded="false" (expanded false), or a tab of a tab list with two or more, which hides the
 * panels of the tabs not selected. Such content may be a transcript that code can't read.
 */
function hidingControl(snapshot: A11ySnapshot): A11yNode | undefined {
  const nodes = snapshot.order.map((key) => snapshot.nodes[key]!);
  const tabs = nodes.filter((node) => node.role === "tab");
  return nodes.find((node) => node.states.expanded === false) ?? (tabs.length >= 2 ? tabs[0] : undefined);
}

/** 1.2.1 on one element whose audio holds speech. */
function judgeTranscript(speaking: Speaking, page: MediaPage): Judged {
  const { element } = speaking;
  const name = nameOf(element, page.facts?.elements);
  const found = `${name} holds speech (${heard(element)})`;
  if (!page.facts) return element.tag === "audio" ? { verdict: "inconclusive", observed: `${found}; the media facts weren't read on this page, so whether it has a text alternative is unknown` } : null;
  const media = mediaFor(page.facts.elements, element);
  if (!media) return { verdict: "inconclusive", observed: `${found}; its media facts weren't read, so whether it has a text alternative is unknown` };
  if (media.tag === "video" && media.hasVideo !== false) return null; // a picture with sound: 1.2.2, 1.2.3 and 1.2.5
  const near = [...nearby(media, element.control?.key), ...(media.tracks.length > 0 ? [`${media.tracks.length} text track(s)`] : [])];
  if (near.length > 0) return { verdict: "inconclusive", observed: `${found}; ${near.join(", ")} may lead to a transcript, which code can't tell` };
  if (media.hidden) return { verdict: "inconclusive", observed: `${found}; ${DECORATIVE}` };
  const view = page.facts.observation.browser.after;
  const lang = page.facts.observation.browser.facts?.page.lang ?? null;
  if (!lang || !/^en\b/i.test(lang)) return { verdict: "inconclusive", observed: `${found}; the page isn't marked as English, and code looks for a transcript's name in English only` };
  const mention = view.order.map((key) => view.nodes[key]!).find((node) => TRANSCRIPT_WORDS.test(`${node.name} ${node.description} ${node.text ?? ""}`));
  if (mention) return { verdict: "inconclusive", observed: `${found}; a ${mention.role} on the page mentions a transcript, captions or a text version, which may be its alternative` };
  const hiding = hidingControl(view);
  if (hiding) return { verdict: "inconclusive", observed: `${found}; ${hiding.role === "tab" ? "a tab list on the page hides the panels of the tabs not selected" : `a collapsed ${hiding.role} on the page hides content until it is used`}, which may be its transcript and which code can't read` };
  const transcript = heldTranscript(element);
  if (transcript === undefined) return { verdict: "inconclusive", observed: `${found}; its transcript isn't in memory (the run's result was read back), so code couldn't look for its words in the page's text` };
  if (textHoldsSpeech(view, transcript)) return { verdict: "inconclusive", observed: `${found}; the page's text holds words of its speech, which may be its transcript`, overrules: true };
  return {
    verdict: "failure",
    observed: `for the part played, ${seconds(0)} to ${seconds(element.transcribedMs ?? 0)} of its audio, ${found}, and no transcript or text alternative is on the page: nothing near it (no other link or button in its section, no aria-describedby or aria-details target, no text track), nothing on the page mentions a transcript, no collapsed control or tab list hides content, and the page's text holds no ${RUN_WORDS} words in a row of its speech`,
    assumptions: ["the speech model's words are taken as the speech's words", "a transcript on another page that nothing here leads to isn't seen", "content that a control shows without stating it (no aria-expanded, no tab) isn't seen"],
  };
}

/** The speech halves' results whose evidence contradicts the media facts' suspected failure of the same element. */
const overruling = new WeakSet<CheckResult>();

/** A check over each element the speech probe found speech in, with the strongest failure verdict the rule defines. */
function speechCheck(ruleId: string, ruleVersion: number, criteria: string[], judgeOne: (speaking: Speaking, page: MediaPage, context: RunContext | undefined) => Judged, usesModel: boolean): Check {
  return {
    ruleId,
    ruleVersion,
    emits: ["confirmed_failure", "suspected_failure", "inconclusive"],
    verdictsFromRule: true,
    ...(usesModel ? { usesModel: true, modelOver: ["media-frames"] as const } : {}),
    run(observations, rule: Rule, context) {
      const failure = ruleDefinesVerdict(rule, "confirmed_failure") ? "confirmed_failure" : "suspected_failure";
      const out: CheckResult[] = [];
      for (const page of pagesOf(observations).values()) {
        for (const speaking of page.speech) {
          if (speaking.element.notTested || speaking.element.speech !== "found") continue; // speechText names these
          const judged = judgeOne(speaking, page, context);
          if (!judged) continue;
          const found = result(this, rule, {
              observation: speaking.observation,
              criteria,
              strength: "browser_interaction",
              verdict: judged.verdict === "failure" ? failure : "inconclusive",
              observed: judged.observed,
              evidence: [...speaking.evidence, ...(judged.evidence ?? [])],
              assumptions: judged.assumptions ?? [],
              ...(speaking.element.key !== undefined ? { element: { key: speaking.element.key } } : {}),
            });
          if (judged.overrules) overruling.add(found);
          out.push(found);
        }
      }
      return out;
    },
  };
}

/** The speech half of rule.media.captions-present v2 (1.2.2): a video whose audio holds speech has captions. */
export const speechCaptions = speechCheck("rule.media.captions-present", 2, ["1.2.2"], judgeCaptions, true);
/** The speech half of rule.media.alternative-present v2 (1.2.1): audio-only media whose audio holds speech has a transcript. */
export const speechTranscript = speechCheck("rule.media.alternative-present", 2, ["1.2.1"], (speaking, page) => judgeTranscript(speaking, page), false);

/**
 * A v2 rule's check: the media facts' half and the speech half, both under the rule's id and version
 * 2. The media facts' suspected failure of an element is dropped when the speech half's evidence
 * contradicts it (overrules); otherwise both results stand and the fold keeps the stronger.
 */
export function withSpeech(facts: Check, speech: Check): Check {
  if (facts.ruleId !== speech.ruleId || facts.ruleVersion !== speech.ruleVersion) throw new Error(`${facts.ruleId} v${facts.ruleVersion} and ${speech.ruleId} v${speech.ruleVersion} are not one rule`);
  return {
    ruleId: facts.ruleId,
    ruleVersion: facts.ruleVersion,
    emits: [...new Set([...speech.emits, ...facts.emits])],
    verdictsFromRule: true,
    ...(speech.usesModel ? { usesModel: true, modelOver: ["media-frames"] as const } : {}),
    run(observations, rule, context) {
      const heard = speech.run(observations, rule, context);
      const contradicted = new Set(heard.filter((found) => overruling.has(found) && found.element).map((found) => found.element!.key));
      const kept = facts.run(observations, rule, context).filter((found) => !(found.verdict === "suspected_failure" && found.element && contradicted.has(found.element.key)));
      return [...kept, ...heard];
    },
  };
}

/**
 * The check `base` as it is, with the model's "shown, never said" flag added to each suspected
 * finding about a video whose frames were sampled. The verdict is the base check's.
 */
export function withShownNeverSaid(base: Check): Check {
  return {
    ...base,
    usesModel: true,
    modelOver: ["media-frames"],
    modelFlagsOnly: true,
    run(observations, rule, context) {
      const pages = pagesOf(observations);
      return base.run(observations, rule, context).map((found) => {
        if (found.verdict !== "suspected_failure" || !found.element) return found;
        const page = pages.get(found.observation.browser.after.url);
        const sampled = page?.frames.find((entry) => entry.video.key === found.element!.key);
        if (!sampled) return found;
        const answer = framesAnswer(sampled.video, context);
        if ("none" in answer || answer.shownNeverSaid.value !== "yes") return found;
        return {
          ...found,
          assumptions: [...found.assumptions, `the model sees information in its frames (at ${at(sampled.video)} s) that only the picture gives, which a description or an alternative would have to carry`, ...answer.assumptions],
          evidence: [...found.evidence, ...sampled.evidence],
        };
      });
    },
  };
}

/** rule.media.description-or-alternative v2 (1.2.3 and 1.2.5): v1's judging, with the frames' flag. */
export const descriptionOrAlternativeSeen = withShownNeverSaid(MEDIA_FACTS_V2.descriptionOrAlternative);
/** rule.media.audio-description v2 (1.2.5): v1's judging, with the frames' flag. */
export const audioDescriptionSeen = withShownNeverSaid(MEDIA_FACTS_V2.audioDescription);

/** The speech halves and the flagged checks, as #285 built them, for tests that run one on its own. */
export const MEDIA_VERDICT_CHECKS: Check[] = [speechTranscript, speechCaptions, descriptionOrAlternativeSeen, audioDescriptionSeen];

/** rule.media.alternative-present v2 (1.2.1). */
export const alternativePresentV2 = withSpeech(MEDIA_FACTS_V2.alternativePresent, speechTranscript);
/** rule.media.captions-present v2 (1.2.2). */
export const captionsPresentV2 = withSpeech(MEDIA_FACTS_V2.captionsPresent, speechCaptions);

/** The 1.2.x checks in CHECKS since #286, in #179's order: 1.2.1, 1.2.2, 1.2.3 and 1.2.5, 1.2.5, 1.2.4. */
export const MEDIA_V2_CHECKS: Check[] = [alternativePresentV2, captionsPresentV2, descriptionOrAlternativeSeen, audioDescriptionSeen, liveCaptions];
