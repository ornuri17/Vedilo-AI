// rule.media.speech-text v1 (decisions #275 and #286), over the speech-check probe and the media facts
// of #172: what the speech test itself settles, for 1.2.1 and 1.2.2. For each element the probe tried:
// - It has no sound, no source or is live: nothing here (no speech to test; live media is 1.2.4's).
// - It has a caption or subtitle track: nothing here. Whether the captions say what is spoken is a person's.
// - Not tested (no transcript recorded, not started, too large...), words the model isn't sure of,
//   or no speech in a part when the rest wasn't transcribed: inconclusive, naming why.
// - No speech in the whole of it: nothing here.
// - Speech found in media whose picture the media facts know: nothing here. rule.media.captions-present
//   v2 (a picture, 1.2.2) or rule.media.alternative-present v2 (none, 1.2.1) judges it, so one defect
//   gives one finding (media-verdicts.ts).
// - Speech found where the media facts weren't read, or don't know whether it has a picture:
//   inconclusive when something near it may lead to a text alternative or the facts are missing, and
//   suspected, under both criteria, when nothing is near it. Never confirmed: the alternative may be
//   elsewhere on the page.
// Each result names the criterion the element is under: 1.2.2 for a picture, 1.2.1 for none, both
// when that is unknown. It never gives a pass.

import type { MediaElementFacts, SpeechElement, SpeechNotTestedReason } from "@vedilo/shared";
import { probesOf } from "../judge.ts";
import type { Check, CheckResult } from "../types.ts";
import { factsPagesOf, ordinal, result } from "./util.ts";

const NOT_TESTED_WORDS: Record<SpeechNotTestedReason, string> = {
  "no-sound": "the media facts say it has no sound",
  "no-source": "it has no source to play",
  live: "it is live, and the probe doesn't record live media",
  "not-a-file": "its source isn't a file the browser fetched whole (a MediaSource or a blob)",
  "no-control": "no control Vedilo can reach starts it (no native controls, and no button named Play near it)",
  "control-leaves-page": "every button named Play near it submits a form or is in a link, and the probe presses none",
  "not-reached": "Tab didn't reach its control, so no key was pressed",
  "autoplay-blocked": "the browser's autoplay policy refused to play it after Space on its control",
  "not-started": "Space on its control, with focus on it, didn't start it",
  "media-error": "the browser couldn't load or decode it",
  "no-response": "the browser's copy of the file couldn't be read whole",
  "too-large": "the file is over the probe's size cap",
  "bad-data-url": "its data: URL doesn't decode",
  "not-decoded": "ffmpeg found no audio it could read in it",
  "no-recorded-transcript": "no transcript is recorded for its audio, and whisper-cli wasn't there to make one",
  "transcriber-failed": "ffmpeg or whisper-cli failed or ran out of time on it",
  "past-limit": "it is past the probe's cap on media elements",
};

export const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
/**
 * "the page's 2nd audio element": counted among the page's elements of its tag, as the media checks
 * name it, when the page's media facts are given. Without them, index counts audio and video together.
 */
export function nameOf(element: Pick<SpeechElement, "tag" | "index">, all?: readonly Pick<MediaElementFacts, "tag" | "index">[]): string {
  if (!all || !all.some((entry) => entry.index === element.index && entry.tag === element.tag)) return `the page's ${ordinal(element.index + 1)} audio or video element (<${element.tag}>)`;
  return `the page's ${ordinal(all.filter((entry) => entry.tag === element.tag && entry.index <= element.index).length)} ${element.tag} element`;
}
const usableTracks = (media: MediaElementFacts) => media.tracks.filter((track) => !track.empty && (track.kind === "captions" || track.kind === "subtitles")).length;

/** What near the element may lead to a text alternative. */
function nearby(media: MediaElementFacts): string[] {
  const actions = media.nearby.filter((entry) => entry.key !== undefined).length + media.nearbyNotRead;
  return [
    ...(actions > 0 ? [`${actions} link(s) or button(s) in its ${media.section === "body" ? "page" : media.section.startsWith("role=") ? `${media.section.slice(5)} section` : `<${media.section}>`}`] : []),
    ...(media.describedBy.length > 0 ? ["an aria-describedby target"] : []),
    ...(media.details.length > 0 ? ["an aria-details target"] : []),
  ];
}

type Judged = { verdict: "suspected_failure" | "inconclusive"; observed: string } | null;

/** Reasons the probe gives for media a speech test doesn't apply to. */
const NOT_FOR_SPEECH_TEXT = new Set<SpeechNotTestedReason>(["no-sound", "no-source", "live"]);

/** The criteria an element is under: 1.2.1 with no picture, 1.2.2 with one, both when the media facts don't tell. */
export function speechCriteria(element: Pick<SpeechElement, "tag">, media: MediaElementFacts | undefined): string[] {
  if (element.tag === "audio" || media?.hasVideo === false) return ["1.2.1"];
  return media?.hasVideo === true ? ["1.2.2"] : ["1.2.1", "1.2.2"];
}

/** The verdict on one element the probe tried, given its media facts (undefined when none were read). */
export function speechVerdict(element: SpeechElement, media: MediaElementFacts | undefined, all?: readonly MediaElementFacts[]): Judged {
  const name = nameOf(element, all);
  if (element.notTested && NOT_FOR_SPEECH_TEXT.has(element.notTested)) return null;
  if (media && usableTracks(media) > 0) return null;
  if (element.notTested) return { verdict: "inconclusive", observed: `${name} wasn't checked for speech: ${NOT_TESTED_WORDS[element.notTested]}` };
  const heard = `${seconds(element.transcribedMs ?? 0)} of its audio${element.partial ? " (the first part only: the rest is past the probe's length cap)" : ""}`;
  if (element.speech === "unclear") return { verdict: "inconclusive", observed: `in ${heard}, ${name} held only words the speech model wasn't sure of, as music or noise gives, so whether it holds speech is unknown` };
  if (element.speech !== "found") return element.partial ? { verdict: "inconclusive", observed: `${name} held no speech in ${heard}, and the rest wasn't transcribed` } : null;
  const found = `${name} holds speech: ${element.words} word(s) from ${seconds(element.firstWordMs ?? 0)} to ${seconds(element.lastWordMs ?? 0)} in ${heard}`;
  if (!media) return { verdict: "inconclusive", observed: `${found}; the media facts weren't read on this page, so whether it has captions or a text alternative is unknown` };
  if (speechCriteria(element, media).length === 1) return null; // the 1.2.1 or 1.2.2 rule judges it
  const near = nearby(media);
  if (near.length > 0) return { verdict: "inconclusive", observed: `${found}, and it has no caption or subtitle track; ${near.join(", ")} may lead to a text alternative, which code can't tell` };
  return { verdict: "suspected_failure", observed: `${found}, and it has no caption or subtitle track and nothing near it that may lead to a text alternative; whether it has a picture is unknown, so it fails 1.2.2 if it has one and 1.2.1 if not` };
}

/** The media facts of one element among a page's: by key, else by its place in the page. */
export function mediaFor(media: MediaElementFacts[], element: Pick<SpeechElement, "tag" | "index" | "key">): MediaElementFacts | undefined {
  return (element.key !== undefined ? media.find((entry) => entry.key === element.key) : undefined) ?? media.find((entry) => entry.index === element.index && entry.tag === element.tag);
}

/** The media facts of the element, from the first observation of its page that read them. */
function factsFor(pages: Map<string, MediaElementFacts[]>, url: string, element: SpeechElement): MediaElementFacts | undefined {
  const media = pages.get(url);
  return media ? mediaFor(media, element) : undefined;
}

/** rule.media.speech-text v1: media whose audio holds speech has captions or a text alternative. At most suspected. */
export const speechText: Check = {
  ruleId: "rule.media.speech-text",
  ruleVersion: 1,
  emits: ["suspected_failure", "inconclusive"],
  run(observations, rule) {
    const pages = new Map(factsPagesOf(observations, "media").map(({ observation, facts }) => [observation.browser.after.url, facts.elements]));
    const out: CheckResult[] = [];
    for (const observation of observations) {
      for (const probe of probesOf(observation, "speech")) {
        for (const element of probe.elements) {
          const media = factsFor(pages, observation.browser.after.url, element);
          const judged = speechVerdict(element, media, pages.get(observation.browser.after.url));
          if (!judged) continue;
          out.push(
            result(this, rule, {
              observation,
              strength: "browser_interaction",
              criteria: speechCriteria(element, media),
              verdict: judged.verdict,
              observed: judged.observed,
              evidence: probe.evidence,
              ...(element.key !== undefined ? { element: { key: element.key } } : {}),
              ...(judged.verdict === "suspected_failure" ? { assumptions: ["The speech model's words are taken as showing that speech exists; their text isn't compared with anything yet."] } : {}),
            }),
          );
        }
      }
    }
    return out;
  },
};

export const SPEECH_CHECKS: Check[] = [speechText];
