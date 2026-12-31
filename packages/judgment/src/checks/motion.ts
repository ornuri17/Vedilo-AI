// The check for rule.motion.pause-stop-hide v1 (2.2.2 Pause, Stop, Hide; decision #195, wave 2 card 5),
// over the motion-watch probe and the media facts. It is exported as MOTION_CHECKS but is not in
// CHECKS: judge() throws for a check whose rule isn't loaded, and the rule file lands in its own card,
// which also adds it to checks/index.ts.
//
// Moving or self-updating content that starts by itself, still runs after 5 s and has no control in
// its section is suspected. Code can't tell whether a control pauses it, so content with any control
// in its section is inconclusive, and so is what can't be settled:
// - an animation (CSS, transition or Web Animation) on a drawn target that was infinite or had more
//   than 5 s left at the start of the 5.5 s watch, still ran at its end, and whose keyframes change a
//   property. A target made transparent or clipped away by itself or an ancestor isn't drawn; one under
//   a clip-path the probe can't measure is inconclusive;
// - a drawn marquee whose text still moved in the watch's last second;
// - a region whose text was still changing by itself at the end of the watch: it changed in two or more
//   of the half-second reads, and its last change came sooner before the end than the longest wait
//   between two of its changes. Text that changed once, or more often but stopped early, is
//   inconclusive: a rotation slower than the watch can see twice, or a page that loaded in steps;
// - a video that plays by itself (autoplay, playing) on a loop, without the browser's controls, from
//   the media facts. Without a picture it doesn't move; whether it has one unknown is inconclusive.
// A watch after the flow acted (any scenario but initial-state) can't show the motion started by
// itself, so what it would report is inconclusive. Nothing seen gives nothing: the probe doesn't see
// canvas, SVG animation, animated images or motion in frames, so it never passes the page.

import type { MediaElementFacts, MediaFacts, MotionSection, MotionWatchProbe, Observation } from "@ally-ai/shared";
import { probesOf } from "../judge.ts";
import type { Check, CheckResult } from "../types.ts";
import { factsPagesOf, ordinal, result } from "./util.ts";

interface Moving {
  /** "a CSS animation \"spin\" (transform) that repeats forever" */
  what: string;
  /** "was still running after 5.5 s of watching with no input" */
  how: string;
  key?: string;
  place: MotionSection;
  /** Inconclusive whatever its section, with this reason. */
  open?: string;
}

/**
 * What the watch saw, in words that stay the same from run to run: the measured times and texts vary
 * with the page's timers, so they stay in the probe's evidence and a result reads the same each time.
 */
const WATCHED = {
  running: "was still running at the end of a watch of more than 5 s with no input",
  scrolling: "was still scrolling at the end of a watch of more than 5 s with no input",
  updating: "kept changing by itself to the end of a watch of more than 5 s with no input",
  stopped: "changed by itself more than once and then stayed the same, during a watch of more than 5 s with no input",
  once: "changed by itself once during a watch of more than 5 s with no input",
} as const;

/** Why a moving thing that may not be drawn is inconclusive. */
const CLIP_UNREAD = "it is under a clip-path the watch can't measure, so whether it is drawn is unknown";

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const sectionWords = (place: MotionSection) => (place.section === "body" ? "on the page (it is in no section)" : place.section.startsWith("role=") ? `in its ${place.section.slice(5)} section` : `in its <${place.section}>`);

const TYPE_WORDS = { "css-animation": "a CSS animation", "css-transition": "a CSS transition", "web-animation": "an animation the page started with script" } as const;

function animationsOf(probe: MotionWatchProbe): Moving[] {
  const out: Moving[] = [];
  const seen = new Set<string>();
  for (const animation of probe.animations) {
    // Not drawn, not running, or keyframes that change nothing: nothing a user sees moves.
    if (!animation.visible || !animation.stillRunning || animation.properties.length === 0) continue;
    // Several animations on one element are one moving thing.
    const id = animation.key === undefined ? undefined : `${animation.key}${animation.pseudoElement ?? ""}`;
    if (id !== undefined && seen.has(id)) continue;
    if (id !== undefined) seen.add(id);
    const named = animation.name ? ` "${animation.name}"` : "";
    const properties = ` (${animation.properties.join(", ")})`;
    const on = animation.pseudoElement ? ` on its ${animation.pseudoElement}` : "";
    const length = animation.infinite ? "repeats forever" : "had more than 5 s left";
    out.push({ what: `${TYPE_WORDS[animation.type]}${named}${properties}${on} that ${length}`, how: WATCHED.running, key: animation.key, place: animation, ...(animation.clipUnread ? { open: CLIP_UNREAD } : {}) });
  }
  return out;
}

function marqueesOf(probe: MotionWatchProbe): Moving[] {
  return probe.marquees
    .filter((marquee) => marquee.visible && marquee.moving)
    .map((marquee) => ({ what: "a marquee", how: WATCHED.scrolling, key: marquee.key, place: marquee, ...(marquee.clipUnread ? { open: CLIP_UNREAD } : {}) }));
}

/**
 * The text was still updating at the end of the watch: it changed in two or more reads, and fewer
 * reads have gone by since its last change than in the longest wait between two of its changes. So a
 * rotation every 0.5 s to 2.75 s is still updating, and a page that loaded in steps early isn't.
 */
export function stillUpdating(changedInReads: number[], reads: number): boolean {
  if (changedInReads.length < 2) return false;
  const longestWait = Math.max(...changedInReads.slice(1).map((read, index) => read - changedInReads[index]!));
  return reads - 1 - changedInReads.at(-1)! < longestWait;
}

function regionsOf(probe: MotionWatchProbe): Moving[] {
  return probe.regions
    .filter((region) => region.visible)
    .map((region) => {
      const named = region.name ? ` "${region.name}"` : "";
      const what = region.role === "RootWebArea" ? "the page's text" : `the text of a ${region.role}${named}`;
      const base = { what, key: region.key, place: region };
      if (stillUpdating(region.changedInReads, probe.reads)) return { ...base, how: WATCHED.updating };
      if (region.changes >= 2) return { ...base, how: WATCHED.stopped, open: "a page that loaded in steps, or content that updates at uneven times" };
      return { ...base, how: WATCHED.once, open: "content that updates more slowly than the watch can see twice, or a page that finished loading" };
    });
}

/** The page's audio and video playback states, by element index. */
const playbackOf = (observation: Observation): MediaFacts[] => observation.browser.facts?.page.media ?? [];

/** A video that plays by itself on a loop without the browser's controls, as a moving thing; null when it isn't one. */
function videoOf(element: MediaElementFacts, playback: MediaFacts | undefined): Moving | null {
  if (element.tag !== "video" || element.noSource || !element.autoplay || !element.loop || element.controls || element.hasVideo === false) return null;
  if (!playback || playback.paused || playback.ended) return null;
  const nearby = element.nearby.filter((entry) => entry.key !== undefined).length + element.nearbyNotRead;
  const sound = element.muted ? "muted" : "with sound";
  const place: MotionSection = { section: element.section, controls: nearby };
  const what = `the page's ${ordinal(element.index + 1)} video element (${sound})`;
  const how = "plays by itself on a loop without the browser's controls";
  if (element.hasVideo === "unknown") return { what, how, key: element.key, place, open: "whether it has a picture is unknown (its metadata hadn't loaded)" };
  return { what, how, key: element.key, place };
}

/** rule.motion.pause-stop-hide v1 (2.2.2). */
export const pauseStopHide: Check = {
  ruleId: "rule.motion.pause-stop-hide",
  ruleVersion: 1,
  emits: ["suspected_failure", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    const judge = (observation: Observation, moving: Moving, strength: "browser_interaction" | "dom", evidence = observation.browser.evidence) => {
      const element = moving.key !== undefined && observation.browser.after.nodes[moving.key] ? { element: { key: moving.key } } : {};
      const base = { observation, evidence, strength, ...element };
      const subject = `${moving.what} ${moving.how}`;
      if (moving.open) {
        out.push(result(this, rule, { ...base, verdict: "inconclusive", confidence: 0.5, observed: `${subject}: ${moving.open}` }));
      } else if (moving.place.controls > 0) {
        out.push(result(this, rule, { ...base, verdict: "inconclusive", confidence: 0.5, observed: `${subject}, with ${plural(moving.place.controls, "control")} ${sectionWords(moving.place)}; whether one pauses, stops or hides it can't be told` }));
      } else if (strength === "browser_interaction" && observation.context.scenario !== "initial-state") {
        out.push(result(this, rule, { ...base, verdict: "inconclusive", confidence: 0.5, observed: `${subject}, with no control ${sectionWords(moving.place)}: the flow acted before the watch, so whether it started by itself is unknown` }));
      } else {
        out.push(result(this, rule, { ...base, verdict: "suspected_failure", confidence: 0.7, observed: `${subject}, with no control ${sectionWords(moving.place)} to pause, stop or hide it`, assumptions: ["it isn't essential to the activity", "no mechanism outside its section (a site setting, a key) pauses it"] }));
      }
    };

    // Each page is watched once: the first motion-watch on its URL.
    const watched = new Set<string>();
    for (const observation of observations) {
      for (const probe of probesOf(observation, "motion-watch")) {
        const url = observation.browser.after.url;
        if (watched.has(url)) continue;
        watched.add(url);
        for (const moving of [...animationsOf(probe), ...marqueesOf(probe), ...regionsOf(probe)]) judge(observation, moving, "browser_interaction", probe.evidence);
        const notRead = [
          ...(probe.animationsNotRead > 0 ? [plural(probe.animationsNotRead, "long or infinite animation")] : []),
          ...(probe.marqueesNotRead > 0 ? [plural(probe.marqueesNotRead, "marquee")] : []),
          ...(probe.regionsNotRead > 0 ? [plural(probe.regionsNotRead, "region whose text changed")] : []),
        ];
        if (notRead.length > 0) {
          out.push(result(this, rule, { observation, evidence: probe.evidence, strength: "browser_interaction", verdict: "inconclusive", confidence: 0.5, observed: `${notRead.join(", ")} past the watch's limits weren't read, so whether they move by themselves with no control near is unknown` }));
        }
      }
    }

    for (const { observation, facts } of factsPagesOf(observations, "media")) {
      const playback = playbackOf(observation);
      for (const element of facts.elements) {
        const moving = videoOf(element, playback[element.index]);
        if (moving) judge(observation, moving, "dom");
      }
    }
    return out;
  },
};

export const MOTION_CHECKS: Check[] = [pauseStopHide];
