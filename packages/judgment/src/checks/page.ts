// Checks over the view facts (decision #93): the page's title (2.4.2), the language on <html>
// (3.1.1), audio that plays on its own (1.4.2) and a way past a block of links (2.4.1). They are
// exported as PAGE_CHECKS but are not in CHECKS: judge() throws for a check whose rule isn't
// loaded, and the rule files land in their own card. Each check reads only observations that carry
// facts (the view-facts probe, or audit's view), and judges each page (its URL) once per run.

import type { MediaFacts, Observation, PageFacts } from "@vedilo/shared";
import type { Check, CheckResult } from "../types.ts";
import { factsPagesOf, ordinal, result, streamOf } from "./util.ts";

/** The first observation with facts for each page of the run, in run order. */
const pagesOf = (observations: Observation[]): { observation: Observation; page: PageFacts }[] => factsPagesOf(observations, "page").map(({ observation, facts }) => ({ observation, page: facts }));

/** rule.page.title v1 (2.4.2): the page has a title that isn't blank. Whether it describes the page is a person's question. */
export const pageTitle: Check = {
  ruleId: "rule.page.title",
  ruleVersion: 1,
  emits: ["confirmed_failure", "pass"],
  run(observations, rule) {
    return pagesOf(observations).map(({ observation, page }) =>
      result(this, rule, {
        observation,
        strength: "dom",
        verdict: page.title === "" ? "confirmed_failure" : "pass",
        observed: page.title !== "" ? `the page's title is "${page.title}"` : page.hasTitleElement ? "the page's <title> element is empty" : "the page has no <title> element",
      }),
    );
  },
};

// The 3.1.1 tag test (decision #293). Every Confirmed verdict comes from the code's own grammar and
// lists, so it is the same on every machine: the platform's language data (ICU) may only move a tag
// the lists don't know from inconclusive to pass, never to a failure.

/** ISO 639-1 codes, with the deprecated ones the language subtag registry still holds (iw, in, ji, jw, mo, sh). */
const TWO_LETTER_LANGUAGES = new Set(
  ("aa ab ae af ak am an ar as av ay az ba be bg bh bi bm bn bo br bs ca ce ch co cr cs cu cv cy da de dv dz ee el en eo es et eu " +
    "fa ff fi fj fo fr fy ga gd gl gn gu gv ha he hi ho hr ht hu hy hz ia id ie ig ii ik in io is it iu iw ja ji jv jw ka kg ki kj kk " +
    "kl km kn ko kr ks ku kv kw ky la lb lg li ln lo lt lu lv mg mh mi mk ml mn mo mr ms mt my na nb nd ne ng nl nn no nr nv ny oc oj om " +
    "or os pa pi pl ps pt qu rm rn ro ru rw sa sc sd se sg sh si sk sl sm sn so sq sr ss st su sv sw ta te tg th ti tk tl tn to tr ts " +
    "tt tw ty ug uk ur uz ve vi vo wa wo xh yi yo za zh zu").split(" "),
);

/** RFC 5646's grandfathered tags, irregular and regular, which its grammar for other tags doesn't cover. */
const GRANDFATHERED_TAGS = new Set([
  "en-gb-oed", "i-ami", "i-bnn", "i-default", "i-enochian", "i-hak", "i-klingon", "i-lux", "i-mingo", "i-navajo", "i-pwn", "i-tao", "i-tay",
  "i-tsu", "sgn-be-fr", "sgn-be-nl", "sgn-ch-de",
  "art-lojban", "cel-gaulish", "no-bok", "no-nyn", "zh-guoyu", "zh-hakka", "zh-min", "zh-min-nan", "zh-xiang",
]);

/**
 * RFC 5646's langtag, lower-cased: language (2 or 3 letters with up to three extlangs, or 4 to 8
 * letters, which the caller turns down), script, region, variants, extensions, private use.
 */
const LANGTAG = new RegExp(
  "^(?<language>[a-z]{2,3}(?:-[a-z]{3}){0,3}|[a-z]{4,8})" +
    "(?:-[a-z]{4})?" +
    "(?:-(?:[a-z]{2}|[0-9]{3}))?" +
    "(?<variants>(?:-(?:[a-z0-9]{5,8}|[0-9][a-z0-9]{3}))*)" +
    "(?<extensions>(?:-[0-9a-wyz](?:-[a-z0-9]{2,8})+)*)" +
    "(?:-x(?:-[a-z0-9]{1,8})+)?$",
);
/** A tag of private use only, which RFC 5646 allows on its own. */
const PRIVATE_USE_TAG = /^x(?:-[a-z0-9]{1,8})+$/;

/** A well-formed tag that says no language: undetermined, multiple, uncoded, none, private use (qaa-qtz, x-...). */
function namesNoLanguage(tag: string): boolean {
  const lower = tag.trim().toLowerCase();
  const language = lower.split("-")[0]!;
  return PRIVATE_USE_TAG.test(lower) || ["und", "mul", "mis", "zxx"].includes(language) || (language >= "qaa" && language <= "qtz");
}

const hasRepeat = (subtags: string[]) => new Set(subtags).size !== subtags.length;

export type LanguageTagStatus = "valid" | "unverified" | "invalid";

/**
 * A lang value (trimmed, any letter case) under RFC 5646 and the code's own lists, with no use of the
 * platform's language data:
 * - invalid: not well formed (`en_US`, `en-`, `en--US`, a subtag over 8 characters, `x-` alone, a
 *   repeated variant or extension singleton), a 4 to 8 letter primary language (`english`), which the
 *   registry has none of, or a two-letter primary that isn't an ISO 639-1 code (`xx`);
 * - valid: a grandfathered tag (`i-klingon`), or a well-formed one with a listed two-letter primary
 *   (`en-US`, `zh-yue`);
 * - unverified: well formed with a three-letter primary (`apc`, `und`), or private use only (`x-klingon`).
 */
export function languageTagStatus(tag: string): LanguageTagStatus {
  const lower = tag.trim().toLowerCase();
  if (GRANDFATHERED_TAGS.has(lower)) return "valid";
  if (PRIVATE_USE_TAG.test(lower)) return "unverified";
  const match = LANGTAG.exec(lower);
  if (!match) return "invalid";
  const { language, variants, extensions } = match.groups!;
  const primary = language!.split("-")[0]!;
  const singletons = extensions!.split("-").filter((subtag) => subtag.length === 1);
  if (hasRepeat(variants!.split("-").filter(Boolean)) || hasRepeat(singletons)) return "invalid";
  if (primary.length === 2) return TWO_LETTER_LANGUAGES.has(primary) ? "valid" : "invalid";
  return primary.length === 3 ? "unverified" : "invalid";
}

/** True unless the tag is invalid: the 3.1.2 check reads an unverified tag as valid too. */
export function isValidLanguageTag(tag: string): boolean {
  return languageTagStatus(tag) !== "invalid";
}

/**
 * The platform's English name for a tag's primary language, or null when it has none, the tag names
 * no language, or the platform's data fails. Built on each call, so a test can replace Intl.
 */
function platformLanguageName(tag: string): string | null {
  if (namesNoLanguage(tag)) return null;
  try {
    return new Intl.DisplayNames(["en"], { type: "language", fallback: "none" }).of(tag.trim().toLowerCase().split("-")[0]!) ?? null;
  } catch {
    return null;
  }
}

/** An unverified tag: a pass when the platform names its language, otherwise a person's question. */
function unverifiedTag(lang: string): { verdict: CheckResult["verdict"]; observed: string } {
  const name = platformLanguageName(lang);
  if (name !== null) return { verdict: "pass", observed: `<html> has lang="${lang}", a well-formed language tag the platform's language data names (${name})` };
  const why = namesNoLanguage(lang)
    ? "that doesn't name a language (undetermined, multiple, none or private use), so whether it gives the page's language"
    : "whose language isn't in the code's list or the platform's language data, so whether it is a registered language";
  return { verdict: "inconclusive", observed: `<html> has lang="${lang}", a well-formed tag ${why} needs a person` };
}

/** rule.page.language v1 (3.1.1): <html> has a `lang` attribute holding a valid language tag. */
export const pageLanguage: Check = {
  ruleId: "rule.page.language",
  ruleVersion: 1,
  emits: ["confirmed_failure", "pass", "inconclusive"],
  run(observations, rule) {
    return pagesOf(observations).map(({ observation, page }) => {
      const lang = page.lang?.trim() ?? "";
      const xmlNote = page.xmlLang !== null ? `; it has xml:lang="${page.xmlLang}", which an HTML page's language doesn't come from` : "";
      const status = languageTagStatus(lang);
      let verdict: CheckResult["verdict"] = "pass";
      let observed = `<html> has lang="${lang}", a valid language tag`;
      if (page.lang === null) [verdict, observed] = ["confirmed_failure", `<html> has no lang attribute${xmlNote}`];
      else if (lang === "") [verdict, observed] = ["confirmed_failure", `<html> has an empty lang attribute${xmlNote}`];
      else if (status === "invalid") [verdict, observed] = ["confirmed_failure", `<html> has lang="${lang}", which isn't a valid language tag`];
      else if (status === "unverified") ({ verdict, observed } = unverifiedTag(lang));
      return result(this, rule, { observation, strength: "dom", verdict, observed });
    });
  },
};

/** Words in the name of a control the page may draw itself to pause, stop or mute its sound. */
const SOUND_CONTROL = /\b(pause|stop|mute|unmute|sound|audio|volume|play)\b/i;
const CONTROL_ROLES = new Set(["button", "switch", "checkbox", "slider", "togglebutton"]);

const withSound = (state: { paused: boolean; ended: boolean; muted: boolean; volume: number }) => !state.paused && !state.ended && !state.muted && state.volume > 0;

/** 1.4.2 applies to sound that plays for more than this many seconds. */
export const SOUND_LIMIT_S = 3;

type AudioVerdict = { verdict: CheckResult["verdict"]; observed: string };

/** Sound that lasted more than 3 s, or loops: met only by a control to pause, stop or turn it down. */
function lastingVerdict(media: MediaFacts, ownControl: boolean, how: string): AudioVerdict {
  if (media.controls) return { verdict: "pass", observed: `${how}, with the browser's controls to pause it or turn it down` };
  if (ownControl) return { verdict: "inconclusive", observed: `${how} with no browser controls, but the page has a control whose name suggests it pauses or mutes sound` };
  return { verdict: "confirmed_failure", observed: `${how}, with no control to pause, stop or mute it` };
}

const seconds = (value: number) => `${value.toFixed(1)} s`;

/**
 * The verdict on one media element, or null when it doesn't play on its own (1.4.2 doesn't apply).
 * How long the sound lasted is the time it played in total (`played`), not only the 3 s after the
 * first read: a read comes at any time after load. A pass needs the element to have stopped or gone
 * quiet with 3 s or less played in total. Time played after it was muted can't be told from time
 * played with sound, so a sound muted between the reads passes only if the whole total is 3 s or less.
 */
function audioVerdict(media: MediaFacts, ownControl: boolean): AudioVerdict | null {
  if (!withSound(media)) {
    const played = media.played;
    const total = seconds(played);
    if (!media.paused && !media.ended) return { verdict: "pass", observed: "plays with its sound muted" };
    if (!media.autoplay) return null;
    if (media.muted || media.volume === 0) return { verdict: "pass", observed: "autoplays with its sound muted" };
    // Autoplay that hasn't played: the browser's autoplay policy may have blocked it, or it is still loading.
    if (played === 0) {
      const why = media.readyState < 3 ? "hadn't loaded enough to start when it was read" : media.ended ? "had ended with no time played recorded, so how long its sound lasted is unknown" : "wasn't playing: the browser may have blocked its sound";
      return { verdict: "inconclusive", observed: `autoplays, but ${why}` };
    }
    if (played > SOUND_LIMIT_S) return lastingVerdict(media, ownControl, `autoplayed with sound for ${total} before it stopped`);
    // `played` holds a loop's timeline once, however many times it went round, so it can't show how long a loop played.
    if (media.loop) return { verdict: "inconclusive", observed: `autoplayed on a loop and had stopped when it was read, so how long its sound lasted is unknown (its ${total} timeline played at least once)` };
    return { verdict: "pass", observed: `autoplayed with sound for ${total} in all, and had stopped when it was read` };
  }
  if (media.played > SOUND_LIMIT_S) return lastingVerdict(media, ownControl, `plays with sound for more than 3 s (${seconds(media.played)} played when it was read)`);
  const later = media.later;
  if (!later) return { verdict: "inconclusive", observed: `was playing with sound (${seconds(media.played)} played), but couldn't be read again 3 s later` };
  if (withSound(later) && later.currentTime > media.currentTime) return lastingVerdict(media, ownControl, "plays with sound for more than 3 s");
  if (media.loop) return lastingVerdict(media, ownControl, "plays with sound on a loop");
  if (withSound(later)) return { verdict: "inconclusive", observed: `was still playing with sound 3 s later, but its time hadn't moved on (${seconds(later.played)} played)` };
  if (later.paused || later.ended) {
    if (later.played > SOUND_LIMIT_S) return lastingVerdict(media, ownControl, `played with sound for ${seconds(later.played)} before it stopped`);
    return { verdict: "pass", observed: `played with sound for ${seconds(later.played)} in all, then stopped` };
  }
  // Muted or turned down while still playing: the time with sound is somewhere between the two totals.
  if (later.played <= SOUND_LIMIT_S) return { verdict: "pass", observed: `played for ${seconds(later.played)} in all, and was muted or turned down by then` };
  return { verdict: "inconclusive", observed: `was muted or turned down after between ${seconds(media.played)} and ${seconds(later.played)} of play, so whether its sound lasted more than 3 s is unknown` };
}

/** rule.media.audio-control v1 (1.4.2): audio that plays on its own for more than 3 s can be paused, stopped or turned down. */
export const audioControl: Check = {
  ruleId: "rule.media.audio-control",
  ruleVersion: 1,
  emits: ["confirmed_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const { observation, page } of pagesOf(observations)) {
      const nodes = Object.values(observation.browser.after.nodes);
      const ownControl = nodes.some((node) => CONTROL_ROLES.has(node.role) && SOUND_CONTROL.test(node.name));
      const counts: Record<string, number> = {};
      for (const media of page.media) {
        counts[media.tag] = (counts[media.tag] ?? 0) + 1;
        const judged = audioVerdict(media, ownControl);
        if (!judged) continue;
        out.push(result(this, rule, { observation, strength: "browser_interaction", verdict: judged.verdict, observed: `the page's ${ordinal(counts[media.tag]!)} ${media.tag} element ${judged.observed}` }));
      }
    }
    return out;
  },
};

/** How many links in a row before the page's content make a block a keyboard user needs a way past. */
export const LINK_BLOCK = 5;
const BLOCK_LANDMARKS = new Set(["navigation", "banner"]);
const HAS_WORD = /[\p{L}\p{N}]/u;

/**
 * The links at the start of the reading stream, before the first text or control that isn't a link.
 * Inside a navigation or banner landmark only links count and other text is passed over; elsewhere
 * text with no letter or digit (a separator) is passed over. `rest` is whether anything follows.
 */
function leadingLinks(observation: Observation): { links: string[]; rest: boolean } {
  const links: string[] = [];
  const open: string[] = [];
  for (const item of streamOf(observation).items) {
    if (item.kind === "landmark-start") {
      open.push(item.role);
      continue;
    }
    if (item.kind === "landmark-end") {
      open.pop();
      continue;
    }
    if (item.kind === "control" && item.role === "link") {
      links.push(item.key);
      continue;
    }
    const inBlock = open.some((role) => BLOCK_LANDMARKS.has(role));
    if (item.kind === "text" && (inBlock || !HAS_WORD.test(item.text))) continue;
    return { links, rest: true };
  }
  return { links, rest: false };
}

/**
 * rule.page.bypass-blocks v1 (2.4.1): a block of links before the content has a way past it: a skip
 * link to an element that exists, a main landmark or headings. One view can't tell whether the
 * links repeat on other pages, so a failure is at most suspected.
 */
export const bypassBlocks: Check = {
  ruleId: "rule.page.bypass-blocks",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass", "inconclusive"],
  run(observations, rule) {
    return pagesOf(observations).map(({ observation, page }) => {
      const base = { observation, strength: "dom" as const };
      const push = (verdict: CheckResult["verdict"], observed: string, element?: string) => result(this, rule, { ...base, verdict, observed, ...(element ? { element: { key: element } } : {}) });
      const snapshot = observation.browser.after;
      const stream = streamOf(observation);
      if (Object.values(snapshot.nodes).some((node) => node.role === "main")) return push("pass", "the page has a main landmark to move to");
      if (stream.headings.length > 0) return push("pass", `the page has ${stream.headings.length} heading(s) to move by`);
      const { links, rest } = leadingLinks(observation);
      if (links.length < LINK_BLOCK) return push("pass", `the page's content starts after ${links.length} link(s), fewer than a block of ${LINK_BLOCK}`);
      const skip = page.skipLinks.find((link) => link.targetExists && link.linkIndex < links.length);
      if (skip) return push("pass", `a link to #${skip.fragment} ("${skip.text}") skips the ${links.length} links before the content`);
      if (!rest) return push("inconclusive", `the page holds only ${links.length} links and no other content, so they may be its content and not a block to bypass`);
      const broken = page.skipLinks.find((link) => link.linkIndex < links.length && !link.targetExists);
      const note = broken ? `; the in-page link to #${broken.fragment} points to no element` : "";
      return push("suspected_failure", `${links.length} links come before the page's content, with no skip link, main landmark or heading to move past them${note}`, links[0]);
    });
  },
};

export const PAGE_CHECKS: Check[] = [pageTitle, pageLanguage, audioControl, bypassBlocks];
