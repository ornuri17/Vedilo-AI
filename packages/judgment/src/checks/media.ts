// Checks over the media alternatives in the view facts (decision #172), one per media rule of card L8:
// 1.2.1 alternative present, 1.2.2 captions present, 1.2.3 and 1.2.5 description or alternative,
// 1.2.5 audio description and 1.2.4 live captions (#179). Since #286 only 1.2.4 is in CHECKS as it is:
// the other four are version 2 there, this judging plus the speech and frame answers (media-verdicts.ts).
//
// Code sees only what is absent, never whether an alternative is good, so a failure is at most
// suspected. Each element is judged on its own:
// - It has no source, or the rule's content (sound, picture, prerecorded or live) doesn't apply: no verdict.
// - Whether it has sound or a picture is unknown: inconclusive.
// - A track the rule asks for (captions, descriptions) is present: pass, which the no-pass criteria
//   turn into "needs a person".
// - A candidate near it (a link or button in its section, an aria-describedby or aria-details target)
//   may lead to the alternative, or it may be decorative: inconclusive.
// - Nothing at all: suspected, one per element.
// Inconclusives and passes are folded to one result per page, naming how many and the first.

import type { MediaElementFacts, MediaTrackFacts } from "@vedilo/shared";
import type { Check, CheckResult, ResultVerdict } from "../types.ts";
import { factsPagesOf, ordinal, result } from "./util.ts";

/** Kleene's three values: what code knows about a fact the browser may not tell. */
type Known = boolean | "unknown";
const not = (value: Known): Known => (value === "unknown" ? value : !value);
const and = (...values: Known[]): Known => (values.includes(false) ? false : values.includes("unknown") ? "unknown" : true);
const or = (...values: Known[]): Known => (values.includes(true) ? true : values.includes("unknown") ? "unknown" : false);

type Judged = { verdict: Exclude<ResultVerdict, "confirmed_failure">; observed: string; assumptions?: string[] } | null;

interface Judging {
  media: MediaElementFacts;
  /** "the page's 1st video element" */
  name: string;
}

const sound = (media: MediaElementFacts): Known => media.hasAudio;
const picture = (media: MediaElementFacts): Known => (media.tag === "audio" ? false : media.hasVideo);

/** Why sound or picture is unknown, for an inconclusive. */
function unknownWhy(media: MediaElementFacts): string {
  const parts = [
    ...(sound(media) === "unknown" ? ["whether it has sound is unknown (Chromium lists a file's audio tracks only with its AudioVideoTracks feature and once metadata has loaded, and no audio had been decoded)"] : []),
    ...(picture(media) === "unknown" ? ["whether it has a picture is unknown (its metadata hadn't loaded)"] : []),
  ];
  return parts.join("; ");
}

const usable = (media: MediaElementFacts, kind: MediaTrackFacts["kind"]) => media.tracks.filter((track) => !track.empty && track.kind === kind).length;
const where = (media: MediaElementFacts) =>
  media.section === "body" ? "on the page" : media.section.startsWith("role=") ? `in its ${media.section.slice(5)} landmark or section` : `in its <${media.section}>`;
const actionsNear = (media: MediaElementFacts) => media.nearby.filter((entry) => entry.key !== undefined).length + media.nearbyNotRead;

/** What near the element may lead to an alternative: its section's links and buttons and its ARIA references (and, when asked, its text tracks). */
function candidates(media: MediaElementFacts, { actions = true, references = true, textTracks = false } = {}): string[] {
  const count = actionsNear(media);
  const tracks = usable(media, "captions") + usable(media, "subtitles") + usable(media, "descriptions");
  return [
    ...(actions && count > 0 ? [`${count} link(s) or button(s) ${where(media)}`] : []),
    ...(references && media.describedBy.length > 0 ? ["an aria-describedby target"] : []),
    ...(references && media.details.length > 0 ? ["an aria-details target"] : []),
    ...(textTracks && tracks > 0 ? [`${tracks} text track(s)`] : []),
  ];
}

/** Why the element may be decorative, which makes a would-be failure inconclusive, or null. */
function decorative(media: MediaElementFacts): string | null {
  if (media.hidden) return "the author hides it from assistive technology, so it may be decorative";
  if (media.autoplay && media.muted && media.loop && !media.controls) return "it plays muted on a loop with no controls, so it may be decorative";
  return null;
}

const nothingNear = (media: MediaElementFacts) => `no link or button ${where(media)} and no aria-describedby or aria-details target`;

/** Inconclusive for a candidate or a decorative look, or null when there is neither. */
function openFor(media: MediaElementFacts, name: string, found: string[], leadsTo: string): Judged {
  if (found.length > 0) return { verdict: "inconclusive", observed: `${name}: ${found.join(", ")} may lead to ${leadsTo}, which code can't tell` };
  const why = decorative(media);
  return why ? { verdict: "inconclusive", observed: `${name}: ${why}` } : null;
}

/** 1.2.1: prerecorded audio-only or video-only content has an alternative. */
function judgeAlternative({ media, name }: Judging): Judged {
  if (media.live || media.noSource) return null;
  const audioOnly = and(sound(media), not(picture(media)));
  const videoOnly = and(not(sound(media)), picture(media));
  const applies = or(audioOnly, videoOnly);
  if (applies === false) return null;
  if (applies === "unknown") return { verdict: "inconclusive", observed: `${name}: ${unknownWhy(media)}, so whether it is audio-only or video-only is unknown` };
  const what = audioOnly === true ? "prerecorded audio with no picture" : "prerecorded video with no sound";
  const leadsTo = audioOnly === true ? "a transcript" : "a text or audio alternative";
  const open = openFor(media, `${name} plays ${what}`, candidates(media, { textTracks: true }), leadsTo);
  if (open) return open;
  return {
    verdict: "suspected_failure",
    observed: `${name} plays ${what}, and nothing near it may lead to ${leadsTo}: ${nothingNear(media)}, and no text track`,
    assumptions: ["an alternative on another page, or one offered in a way code can't see, isn't seen", "media that is itself an alternative for text on the page needs none"],
  };
}

/** Synchronized media (a picture with sound), prerecorded or live: true, false or unknown. */
const synchronized = (media: MediaElementFacts): Known => and(sound(media), picture(media));

/** 1.2.2 (prerecorded) and 1.2.4 (live): synchronized media has captions. */
function judgeCaptions({ media, name }: Judging, live: boolean): Judged {
  if (media.noSource || media.live !== live) return null;
  const applies = synchronized(media);
  if (applies === false) return null;
  const what = live ? "a live stream with sound and a picture" : "prerecorded video with sound";
  if (usable(media, "captions") > 0) return { verdict: "pass", observed: `${name} has a captions track` };
  if (applies === "unknown") return { verdict: "inconclusive", observed: `${name}: ${unknownWhy(media)}, so whether it needs captions is unknown` };
  if (usable(media, "subtitles") > 0) return { verdict: "inconclusive", observed: `${name} plays ${what} and has only subtitles tracks, which may hold the dialogue alone and not the other sounds` };
  const open = openFor(media, `${name} plays ${what} with no captions track`, candidates(media), live ? "a way to turn captions on or a captioned version" : "captions or a captioned version");
  if (open) return open;
  return {
    verdict: "suspected_failure",
    observed: `${name} plays ${what} with no captions track, and nothing near it may lead to captions: ${nothingNear(media)}`,
    assumptions: live
      ? ["captions a player draws from its own data, or burned into the picture, aren't seen", "1.2.4 is about broadcasts: a two-way call isn't meant to be covered"]
      : ["captions burned into the picture, or drawn by a player from its own data, aren't seen", "media that is itself an alternative for text on the page needs none"],
  };
}

/** 1.2.3 and 1.2.5: prerecorded synchronized media has an audio description or a media alternative, neither present here. */
function judgeDescriptionOrAlternative({ media, name }: Judging): Judged {
  if (media.live || media.noSource) return null;
  const applies = synchronized(media);
  if (applies === false) return null;
  if (usable(media, "descriptions") > 0) return { verdict: "pass", observed: `${name} has a descriptions track` };
  if (applies === "unknown") return { verdict: "inconclusive", observed: `${name}: ${unknownWhy(media)}, so whether it needs a description is unknown` };
  const open = openFor(media, `${name} plays prerecorded video with sound and has no descriptions track`, candidates(media), "an audio description, a described version or a media alternative");
  if (open) return open;
  return {
    verdict: "suspected_failure",
    observed: `${name} plays prerecorded video with sound and has no descriptions track, and nothing near it may lead to an audio description or a media alternative: ${nothingNear(media)}`,
    assumptions: ["a video whose sound already says all it shows needs no description", "a description mixed into its own soundtrack isn't seen"],
  };
}

/**
 * 1.2.5 alone: an alternative may be present, but no audio description is. With nothing near the
 * element at all, rule.media.description-or-alternative reports it, so one defect gives one finding.
 */
function judgeAudioDescription({ media, name }: Judging): Judged {
  if (media.live || media.noSource) return null;
  const applies = synchronized(media);
  if (applies === false) return null;
  if (usable(media, "descriptions") > 0) return { verdict: "pass", observed: `${name} has a descriptions track` };
  if (applies === "unknown") return { verdict: "inconclusive", observed: `${name}: ${unknownWhy(media)}, so whether it needs an audio description is unknown` };
  if (candidates(media).length === 0) return null;
  // A link or button may lead to a described version, or turn description on.
  const open = openFor(media, `${name} plays prerecorded video with sound and has no descriptions track`, candidates(media, { references: false }), "a described version or a way to turn description on");
  if (open) return open;
  // Only text tied by an ARIA reference: a text alternative, which isn't an audio description.
  const references = candidates(media, { actions: false }).join(" and ");
  return {
    verdict: "suspected_failure",
    observed: `${name} plays prerecorded video with sound and has ${references}, which is text, not an audio description, and no descriptions track and no link or button ${where(media)} that may lead to a described version`,
    assumptions: ["a video whose sound already says all it shows needs no description", "a description mixed into its own soundtrack isn't seen"],
  };
}

/** Runs `judgeOne` on every media element of every page: a failure per element, the rest folded to one result per page. */
function mediaCheck(check: Check, judgeOne: (judging: Judging) => Judged): Check {
  return {
    ...check,
    run(observations, rule) {
      const out: CheckResult[] = [];
      for (const { observation, facts: media } of factsPagesOf(observations, "media")) {
        const counts: Record<string, number> = {};
        const open: string[] = [];
        const met: string[] = [];
        for (const element of media.elements) {
          counts[element.tag] = (counts[element.tag] ?? 0) + 1;
          const judged = judgeOne({ media: element, name: `the page's ${ordinal(counts[element.tag]!)} ${element.tag} element` });
          if (!judged) continue;
          if (judged.verdict === "inconclusive") open.push(judged.observed);
          else if (judged.verdict === "pass") met.push(judged.observed);
          else out.push(result(check, rule, { observation, strength: "dom", verdict: judged.verdict, observed: judged.observed, assumptions: judged.assumptions ?? [], ...(element.key ? { element: { key: element.key } } : {}) }));
        }
        const unsettled = [
          ...(open.length > 0 ? [open.length === 1 ? open[0]! : `${open.length} media elements need a person; the first, ${open[0]!}`] : []),
          ...(media.elementsNotRead > 0 ? [`${media.elementsNotRead} audio or video element(s) past the probe's limit weren't read`] : []),
        ];
        if (unsettled.length > 0) out.push(result(check, rule, { observation, strength: "dom", verdict: "inconclusive", observed: unsettled.join("; ") }));
        if (met.length > 0) out.push(result(check, rule, { observation, strength: "dom", verdict: "pass", observed: met.length === 1 ? met[0]! : `${met.length} media elements have what is asked; the first, ${met[0]!}` }));
      }
      return out;
    },
  };
}

const base = (ruleId: string, emits: ResultVerdict[], ruleVersion = 1): Check => ({ ruleId, ruleVersion, emits, run: () => [] });

/** rule.media.alternative-present v1 (1.2.1): prerecorded audio-only and video-only content has an alternative. */
export const alternativePresent = mediaCheck(base("rule.media.alternative-present", ["suspected_failure", "inconclusive"]), judgeAlternative);
/** rule.media.captions-present v1 (1.2.2): prerecorded synchronized media has captions. */
export const captionsPresent = mediaCheck(base("rule.media.captions-present", ["suspected_failure", "pass", "inconclusive"]), (judging) => judgeCaptions(judging, false));
/** rule.media.description-or-alternative v1 (1.2.3 and 1.2.5): prerecorded synchronized media has an audio description or a media alternative. */
export const descriptionOrAlternative = mediaCheck(base("rule.media.description-or-alternative", ["suspected_failure", "pass", "inconclusive"]), judgeDescriptionOrAlternative);
/** rule.media.audio-description v1 (1.2.5): prerecorded synchronized media with an alternative still has an audio description. */
export const audioDescription = mediaCheck(base("rule.media.audio-description", ["suspected_failure", "pass", "inconclusive"]), judgeAudioDescription);
/** rule.media.live-captions v1 (1.2.4): live synchronized media has captions. */
export const liveCaptions = mediaCheck(base("rule.media.live-captions", ["suspected_failure", "pass", "inconclusive"]), (judging) => judgeCaptions(judging, true));

export const MEDIA_CHECKS: Check[] = [alternativePresent, captionsPresent, descriptionOrAlternative, audioDescription, liveCaptions];

/**
 * The same judging over the media facts under each rule's version 2 (decision #286), for the v2
 * checks of media-verdicts.ts, which add what the speech and frame answers show. Not in CHECKS alone.
 */
export const MEDIA_FACTS_V2 = {
  alternativePresent: mediaCheck(base("rule.media.alternative-present", ["suspected_failure", "inconclusive"], 2), judgeAlternative),
  captionsPresent: mediaCheck(base("rule.media.captions-present", ["suspected_failure", "pass", "inconclusive"], 2), (judging) => judgeCaptions(judging, false)),
  descriptionOrAlternative: mediaCheck(base("rule.media.description-or-alternative", ["suspected_failure", "pass", "inconclusive"], 2), judgeDescriptionOrAlternative),
  audioDescription: mediaCheck(base("rule.media.audio-description", ["suspected_failure", "pass", "inconclusive"], 2), judgeAudioDescription),
};
