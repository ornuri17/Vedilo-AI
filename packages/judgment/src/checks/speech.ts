// Speech with no text for it (decision #275), over the speech-check probe and the media facts of
// #172: the evidence the 1.2.1, 1.2.2 and 1.2.4 rules of card L12 will read. For each element the
// probe tried:
// - Speech found, no caption or subtitle track, and nothing near it that may lead to a text
//   alternative (a link or button in its section, an aria-describedby or aria-details target):
//   suspected, one per element. The alternative may be elsewhere on the page, so never confirmed.
// - Speech found, and something near it may lead to a text alternative: inconclusive.
// - Speech found and a caption or subtitle track: nothing here. Whether the captions match the speech
//   is for the check that compares them, later.
// - Not tested (no transcript recorded, not started, too large...), words the model isn't sure of,
//   or no speech in a part when the rest wasn't transcribed: inconclusive, naming why.
// - No speech in the whole of it: nothing here.
// It never gives a pass. Exported on its own and not in CHECKS: its rules come with card L12.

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
export const nameOf = (element: Pick<SpeechElement, "tag" | "index">) => `the page's ${ordinal(element.index + 1)} ${element.tag} element`;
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

/** The verdict on one element the probe tried, given its media facts (undefined when none were read). */
export function speechVerdict(element: SpeechElement, media: MediaElementFacts | undefined): Judged {
  const name = nameOf(element);
  if (element.notTested) return { verdict: "inconclusive", observed: `${name} wasn't checked for speech: ${NOT_TESTED_WORDS[element.notTested]}` };
  const heard = `${seconds(element.transcribedMs ?? 0)} of its audio${element.partial ? " (the first part only: the rest is past the probe's length cap)" : ""}`;
  if (element.speech === "unclear") return { verdict: "inconclusive", observed: `in ${heard}, ${name} held only words the speech model wasn't sure of, as music or noise gives, so whether it holds speech is unknown` };
  if (element.speech !== "found") return element.partial ? { verdict: "inconclusive", observed: `${name} held no speech in ${heard}, and the rest wasn't transcribed` } : null;
  const found = `${name} holds speech: ${element.words} word(s) from ${seconds(element.firstWordMs ?? 0)} to ${seconds(element.lastWordMs ?? 0)} in ${heard}`;
  if (!media) return { verdict: "inconclusive", observed: `${found}; the media facts weren't read on this page, so whether it has captions or a text alternative is unknown` };
  if (usableTracks(media) > 0) return null;
  const near = nearby(media);
  if (near.length > 0) return { verdict: "inconclusive", observed: `${found}, and it has no caption or subtitle track; ${near.join(", ")} may lead to a text alternative, which code can't tell` };
  return { verdict: "suspected_failure", observed: `${found}, and it has no caption or subtitle track and nothing near it that may lead to a text alternative` };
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

/**
 * rule.media.speech-text v1 (card L12 writes it): media whose audio holds speech has captions or a
 * text alternative. At most suspected: an alternative may be elsewhere on the page.
 */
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
          const judged = speechVerdict(element, factsFor(pages, observation.browser.after.url, element));
          if (!judged) continue;
          out.push(
            result(this, rule, {
              observation,
              strength: "browser_interaction",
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
